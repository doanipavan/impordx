import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { Dispute, DisputeStatus } from '../types'
import { useAuth } from './useAuth'

/**
 * Disputes — a quality problem on a card, and what was agreed about it.
 *
 * Reading is governed by the card: whoever can see the card sees its disputes,
 * so a supplier gets its own and only its own with no screen having to filter.
 * Writing is Redantex only, and the database refuses in two different shapes —
 * an INSERT raises 42501, an UPDATE returns no row at all with no error. Both
 * halves are translated here, or a member would read the raw policy text.
 */

const CAMPOS = `
  id, card_id, card_item_id, status, problem, quantity,
  credit_usd, replacement_qty, replacement_eta,
  opened_by, opened_at, resolved_by, resolved_at, created_at, updated_at,
  opener:users!disputes_opened_by_fkey(full_name),
  card:cards(id, ref_number, title, board, status, client_name, supplier:suppliers(short_name))
`

/** PostgREST hands an embed back as an object or as a list of one. */
function um<T>(v: unknown): T | null {
  return (Array.isArray(v) ? v[0] : v) as T | null
}

function normalizar(row: Record<string, unknown>): Dispute {
  const card = um<Record<string, unknown>>(row.card)
  return {
    ...(row as unknown as Dispute),
    opener: um(row.opener),
    card: card
      ? ({ ...card, supplier: um(card.supplier) } as Dispute['card'])
      : null,
  }
}

const SO_REDANTEX = 'Only Redantex can change a dispute'

/** Every dispute the account may read — the Disputes screen. */
export function useDisputes() {
  return useQuery({
    queryKey: ['disputes'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('disputes')
        .select(CAMPOS)
        .order('opened_at', { ascending: false })
      if (error) throw error
      return (data ?? []).map(d => normalizar(d as Record<string, unknown>))
    },
    staleTime: 30_000,
  })
}

/** The disputes on one card, for the panel inside it. */
export function useCardDisputes(cardId?: string) {
  return useQuery({
    queryKey: ['disputes', 'card', cardId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('disputes')
        .select(CAMPOS)
        .eq('card_id', cardId!)
        .order('opened_at', { ascending: false })
      if (error) throw error
      return (data ?? []).map(d => normalizar(d as Record<string, unknown>))
    },
    enabled: !!cardId,
  })
}

/**
 * Which cards carry an unfinished dispute. The board reads this to mark them —
 * without it a dispute is invisible until somebody opens the card, which is the
 * same as not having one.
 */
export function useOpenDisputeCards() {
  return useQuery({
    queryKey: ['disputes', 'open-cards'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('disputes')
        .select('card_id, status')
        .in('status', ['Open', 'Agreed'])
      if (error) throw error
      return new Set((data ?? []).map(d => (d as { card_id: string }).card_id))
    },
    staleTime: 60_000,
  })
}

export interface OpenDisputeInput {
  cardId: string
  problem: string
  quantity?: number | null
  cardItemId?: string | null
}

export function useOpenDispute() {
  const qc = useQueryClient()
  const { user } = useAuth()

  return useMutation({
    mutationFn: async ({ cardId, problem, quantity, cardItemId }: OpenDisputeInput) => {
      const { data, error } = await supabase
        .from('disputes')
        .insert({
          card_id: cardId,
          problem: problem.trim(),
          quantity: quantity ?? null,
          card_item_id: cardItemId || null,
          opened_by: user?.id ?? null,
        })
        .select(CAMPOS)
        .maybeSingle()

      if (error) {
        // 42501 is the policy refusing. Left raw it reaches the browser as
        // "new row violates row-level security policy for table disputes".
        throw new Error(error.code === '42501' ? 'Only Redantex can open a dispute' : error.message)
      }
      if (!data) throw new Error('Only Redantex can open a dispute')
      return normalizar(data as Record<string, unknown>)
    },
    onSuccess: (d) => {
      qc.invalidateQueries({ queryKey: ['disputes'] })
      supabase.from('activity_logs').insert({
        card_id: d.card_id, user_id: user!.id,
        action: 'updated', new_value: 'Quality dispute opened',
      })
    },
  })
}

export interface UpdateDisputeInput {
  id: string
  status?: DisputeStatus
  problem?: string
  quantity?: number | null
  creditUsd?: number | null
  replacementQty?: number | null
  replacementEta?: string | null
}

export function useUpdateDispute() {
  const qc = useQueryClient()
  const { user } = useAuth()

  return useMutation({
    mutationFn: async ({ id, ...campos }: UpdateDisputeInput) => {
      const body: Record<string, unknown> = {}
      if (campos.status !== undefined) {
        body.status = campos.status
        // Who closed it and when, stamped here rather than left to the caller:
        // a resolution with no author is a resolution nobody can ask about.
        const fechada = campos.status === 'Resolved' || campos.status === 'Dropped'
        body.resolved_at = fechada ? new Date().toISOString() : null
        body.resolved_by = fechada ? (user?.id ?? null) : null
      }
      if (campos.problem !== undefined) body.problem = campos.problem.trim()
      if (campos.quantity !== undefined) body.quantity = campos.quantity
      if (campos.creditUsd !== undefined) body.credit_usd = campos.creditUsd
      if (campos.replacementQty !== undefined) body.replacement_qty = campos.replacementQty
      if (campos.replacementEta !== undefined) body.replacement_eta = campos.replacementEta || null

      const { data, error } = await supabase
        .from('disputes')
        .update(body)
        .eq('id', id)
        .select(CAMPOS)
        .maybeSingle()

      if (error) throw new Error(error.code === '42501' ? SO_REDANTEX : error.message)
      // The UPDATE policy refuses by matching no row: no error, no data. Left
      // unchecked the screen would say saved and the value would be unchanged.
      if (!data) throw new Error(SO_REDANTEX)
      return normalizar(data as Record<string, unknown>)
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['disputes'] })
    },
  })
}
