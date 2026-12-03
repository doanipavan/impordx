import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { supabase } from '../lib/supabase'
import { Card, BoardType, CardStatus } from '../types'
import { useAuth } from './useAuth'
import { askShipping } from './useShippingPrompt'

const CARDS_QUERY = (board: BoardType) => ['cards', board]

export function useCards(board: BoardType) {
  const qc = useQueryClient()

  const query = useQuery({
    queryKey: CARDS_QUERY(board),
    queryFn: async () => {
      const { data, error } = await supabase
        .from('cards')
        .select(`
          *,
          supplier:suppliers(id, name, short_name),
          salesperson:users!cards_salesperson_id_fkey(id, full_name, email, avatar_url, role, created_at),
          project_manager:users!cards_project_manager_id_fkey(id, full_name, email, avatar_url, role, created_at),
          comments:comments(count),
          attachments:attachments(count),
          shipping:card_shipping(etd, eta, vessel, booking, note, updated_at)
        `)
        .eq('board', board)
        .order('created_at', { ascending: false })

      if (error) throw error
      return (data ?? []).map((c: Record<string, unknown>) => ({
        ...c,
        comments_count: (c.comments as Array<{ count: number }>)?.[0]?.count ?? 0,
        attachments_count: (c.attachments as Array<{ count: number }>)?.[0]?.count ?? 0,
      })) as Card[]
    },
  })

  // Realtime subscription. Two components can read the same board at once —
  // the Orders timeline sits above the board that renders the same cards — and
  // subscribing twice to one channel name is what took the page white before
  // (see 4042d96, same failure on notifications). First mount owns the channel.
  useEffect(() => {
    const channelName = `cards:${board}`
    const existing = supabase.getChannels().find(c => c.topic === `realtime:${channelName}`)
    if (existing) return

    const channel = supabase
      .channel(channelName)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cards', filter: `board=eq.${board}` },
        () => { qc.invalidateQueries({ queryKey: CARDS_QUERY(board) }) }
      )
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [board, qc])

  return query
}

export function useCard(id?: string) {
  return useQuery({
    queryKey: ['card', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('cards')
        .select(`
          *,
          supplier:suppliers(id, name, short_name),
          salesperson:users!cards_salesperson_id_fkey(id, full_name, email, avatar_url, role, created_at),
          project_manager:users!cards_project_manager_id_fkey(id, full_name, email, avatar_url, role, created_at),
          shipping:card_shipping(etd, eta, vessel, booking, note, updated_at)
        `)
        .eq('id', id)
        .single()
      if (error) throw error
      return data as Card
    },
    enabled: !!id,
  })
}

// The order clock runs on São Paulo calendar days, not the viewer's clock.
function todayInSaoPaulo(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())
}

export function useCreateCard() {
  const qc = useQueryClient()
  const { user } = useAuth()

  return useMutation({
    mutationFn: async (card: Omit<Card, 'id' | 'created_at' | 'updated_at' | 'created_by'>) => {
      const { source_card_id, ...rest } = card

      // Allocated server-side: the sequence makes it collision-free, and a card
      // generated from another inherits that family's number (see 005 migration).
      const { data: ref, error: refError } = await supabase
        .rpc('allocate_card_ref', {
          p_board: card.board,
          p_source_card_id: source_card_id ?? null,
        })
        .single<{ ref_number: string; ref_root: string }>()
      if (refError) throw refError

      const { data, error } = await supabase
        .from('cards')
        .insert({
          ...rest,
          created_by: user!.id,
          ref_number: ref.ref_number,
          ref_root: ref.ref_root,
          source_card_id: source_card_id ?? null,
          // The clock is stamped by the database when the PI is approved,
          // not when the card is created (see migration 021).
        })
        .select()
        .single()
      if (error) throw error
      return data as Card
    },
    onSuccess: async (card) => {
      qc.invalidateQueries({ queryKey: CARDS_QUERY(card.board as BoardType) })
      // Log creation
      await supabase.from('activity_logs').insert({
        card_id: card.id,
        user_id: card.created_by,
        action: 'created',
        new_value: card.title,
      })
    },
  })
}

export function useUpdateCard() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async ({ id, ...updates }: Partial<Card> & { id: string }) => {
      const { data, error } = await supabase
        .from('cards')
        .update({ ...updates, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select()
        .single()
      if (error) throw error
      return data as Card
    },
    onSuccess: async (card) => {
      qc.invalidateQueries({ queryKey: CARDS_QUERY(card.board as BoardType) })
      qc.invalidateQueries({ queryKey: ['card', card.id] })
      qc.invalidateQueries({ queryKey: ['activity', card.id] })
      const uid = (await supabase.auth.getUser()).data.user?.id ?? ''
      await supabase.from('activity_logs').insert({ card_id: card.id, user_id: uid, action: 'updated' })
    },
  })
}

export function useMoveCard() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async ({ id, status, board }: { id: string; status: CardStatus; board: BoardType }) => {
      const { error } = await supabase
        .from('cards')
        .update({ status, updated_at: new Date().toISOString() })
        .eq('id', id)
      if (error) throw error

      // Log activity
      await supabase.from('activity_logs').insert({
        card_id: id,
        user_id: (await supabase.auth.getUser()).data.user!.id,
        action: 'moved',
        new_value: status,
      })
    },
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: CARDS_QUERY(vars.board) })
      qc.invalidateQueries({ queryKey: ['card', vars.id] })
      qc.invalidateQueries({ queryKey: ['activity', vars.id] })
      // Embarcou: é agora que o despachante sabe a data, e é agora que a
      // pergunta vale. Pedido depois do movimento, e não antes, porque um
      // campo obrigatório no meio de um arrastar de card pararia o trabalho
      // para esperar um número que às vezes ainda não chegou. Quem fecha sem
      // responder fica com a marca de ETA faltando na régua.
      if (vars.status === 'Shipped') askShipping(vars.id)
    },
  })
}

/**
 * ETD e ETA de um pedido.
 *
 * `upsert` porque a linha de `card_shipping` nasce no primeiro salvamento: não
 * há porque criar uma linha vazia para todo card que entra no quadro.
 */
export function useSaveShipping() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async ({ id, etd, eta, vessel, booking, note }: {
      id: string
      etd?: string | null
      eta?: string | null
      vessel?: string | null
      booking?: string | null
      note?: string | null
    }) => {
      const user = (await supabase.auth.getUser()).data.user
      const { error } = await supabase.from('card_shipping').upsert({
        card_id: id,
        // String vazia de um input de data vira null, senão o banco recusa.
        etd: etd || null,
        eta: eta || null,
        vessel: vessel || null,
        booking: booking || null,
        note: note || null,
        updated_by: user?.id ?? null,
      }, { onConflict: 'card_id' })
      if (error) throw error

      // `activity_logs` tem só action/old_value/new_value — não há coluna
      // `field`, e mandá-la fazia o PostgREST recusar a linha inteira. As
      // datas já estavam salvas quando isso estourava, então a tela dava erro
      // sobre um salvamento que tinha dado certo, e não recarregava.
      //
      // O histórico é secundário ao salvamento: se ele falhar, as datas
      // continuam gravadas e a tela continua certa. Mesma escolha dos
      // gatilhos de notificação, que engolem o próprio erro de propósito.
      const { error: logErr } = await supabase.from('activity_logs').insert({
        card_id: id,
        user_id: user!.id,
        action: 'updated',
        new_value: 'Shipping dates — ' +
          ([eta ? `ETA ${eta}` : null, etd ? `ETD ${etd}` : null]
            .filter(Boolean).join(' · ') || 'cleared'),
      })
      if (logErr) console.error('Shipping dates saved, history line failed:', logErr)
    },
    onSuccess: (_d, vars) => {
      // O mês de chegada muda com a ETA, então o quadro, a régua e o painel de
      // vendas precisam reler. Invalidar os três boards é mais barato que
      // descobrir em qual deles o card está.
      for (const b of ['quotes', 'samples', 'orders'] as BoardType[]) {
        qc.invalidateQueries({ queryKey: CARDS_QUERY(b) })
      }
      qc.invalidateQueries({ queryKey: ['card', vars.id] })
      qc.invalidateQueries({ queryKey: ['activity', vars.id] })
      qc.invalidateQueries({ queryKey: ['sales-orders'] })
    },
  })
}

// Promoting a quote or sample moves the card itself onto the Orders board
// rather than copying it, so the approved artwork, the conversation and the
// history stay attached to the piece the factory is about to produce.
export function usePromoteToOrder() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async ({ id, fromBoard }: { id: string; fromBoard: BoardType }) => {
      // Re-number under the Orders prefix, keeping the family key. Passing the
      // card as its own source is what makes it inherit its own ref_root.
      const { data: ref, error: refError } = await supabase
        .rpc('allocate_card_ref', { p_board: 'orders', p_source_card_id: id })
        .single<{ ref_number: string; ref_root: string }>()
      if (refError) throw refError

      const { data, error } = await supabase
        .from('cards')
        .update({
          board: 'orders',
          // Intake first: an order starts with Redantex's own purchasing.
          status: 'Purchasing',
          ref_number: ref.ref_number,
          ref_root: ref.ref_root,
          updated_at: new Date().toISOString(),
        })
        .eq('id', id)
        .select()
        .single()
      if (error) throw error

      const uid = (await supabase.auth.getUser()).data.user?.id ?? ''
      await supabase.from('activity_logs').insert({
        card_id: id, user_id: uid, action: 'promoted_to_order',
        old_value: fromBoard, new_value: ref.ref_number,
      })

      return data as Card
    },
    onSuccess: (_d, vars) => {
      // Both boards change: the card leaves one and arrives on the other.
      qc.invalidateQueries({ queryKey: CARDS_QUERY(vars.fromBoard) })
      qc.invalidateQueries({ queryKey: CARDS_QUERY('orders') })
      qc.invalidateQueries({ queryKey: ['card', vars.id] })
      qc.invalidateQueries({ queryKey: ['activity', vars.id] })
    },
  })
}

// O mesmo movimento, uma casa antes: uma cotação confirmada vira amostra.
// Move o próprio card, como a promoção para Orders — a conversa, os arquivos e
// o histórico continuam colados na peça, e a referência mantém a família
// (QUO-2026-10079 → SMP-2026-10079).
//
// Desde 21/set isto deixou de ser opcional na prática: um pedido só chega a
// PI Requested com uma amostra aprovada como arquivo, e a amostra nasce aqui.
export function usePromoteToSample() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async ({ id }: { id: string }) => {
      const { data: ref, error: refError } = await supabase
        .rpc('allocate_card_ref', { p_board: 'samples', p_source_card_id: id })
        .single<{ ref_number: string; ref_root: string }>()
      if (refError) throw refError

      const { data, error } = await supabase
        .from('cards')
        .update({
          board: 'samples',
          // A amostra começa do começo: pedida, ainda não em preparação.
          status: 'Requested',
          ref_number: ref.ref_number,
          ref_root: ref.ref_root,
          updated_at: new Date().toISOString(),
        })
        .eq('id', id)
        .select()
        .single()
      if (error) throw error

      const uid = (await supabase.auth.getUser()).data.user?.id ?? ''
      await supabase.from('activity_logs').insert({
        card_id: id, user_id: uid, action: 'generated_sample',
        old_value: 'quotes', new_value: ref.ref_number,
      })

      return data as Card
    },
    onSuccess: (_d, vars) => {
      // Os dois quadros mudam: o card sai de um e chega no outro.
      qc.invalidateQueries({ queryKey: CARDS_QUERY('quotes') })
      qc.invalidateQueries({ queryKey: CARDS_QUERY('samples') })
      qc.invalidateQueries({ queryKey: ['card', vars.id] })
      qc.invalidateQueries({ queryKey: ['activity', vars.id] })
    },
  })
}

// The way back. Promotion moved the card and left no return, so a card sent to
// Orders by mistake was stuck there. The permission lives in the database, not
// here: the button being hidden is a courtesy, the function is the rule.
export function useReturnToSamples() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await supabase
        .rpc('return_order_to_samples', { p_card: id })
        .single<Card>()
      if (error) throw error
      return data
    },
    onSuccess: (_d, id) => {
      qc.invalidateQueries({ queryKey: CARDS_QUERY('orders') })
      qc.invalidateQueries({ queryKey: CARDS_QUERY('samples') })
      qc.invalidateQueries({ queryKey: ['card', id] })
      qc.invalidateQueries({ queryKey: ['activity', id] })
    },
  })
}

// PI number and delivery date are DEQI's to supply, but DEQI is the `viewer`
// role and RLS blocks them from updating cards. This function is the narrow
// opening: those two columns, on an order, and nothing else.
export function useSetDeliveryInfo() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async ({ cardId, piNumber, deliveryDate, changeReason }: {
      cardId: string; piNumber: string; deliveryDate: string; changeReason?: string
    }) => {
      const { error } = await supabase.rpc('set_order_delivery_info', {
        p_card_id: cardId,
        p_pi_number: piNumber || null,
        p_delivery_date: deliveryDate || null,
        // Only read by the trigger when the date actually moves off a committed
        // one; sending it on a first save is harmless and gets cleared there.
        p_change_reason: changeReason?.trim() || null,
      })
      if (error) throw error
    },
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: CARDS_QUERY('orders') })
      qc.invalidateQueries({ queryKey: ['card', vars.cardId] })
    },
  })
}

export function useDeleteCard() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async ({ id, board }: { id: string; board: BoardType }) => {
      const { error } = await supabase.from('cards').delete().eq('id', id)
      if (error) throw error
      return board
    },
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: CARDS_QUERY(vars.board) })
    },
  })
}
