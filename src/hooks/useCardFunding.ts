import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import type { PaymentProfile } from '../lib/fundingEmail'

/**
 * O numerário de um card (migração 072): a divisão por peça, a taxa do acerto
 * e os dados bancários do fornecedor.
 *
 * Consulta própria, e não um `select` pendurado em `useCards`: estas tabelas
 * são lidas ao abrir **um** card, e carregá-las para os trinta e poucos do
 * quadro seria peso em toda rolagem por causa de uma tela que quase nunca está
 * aberta. O canal de realtime de `cards` também não precisa saber delas.
 *
 * Num login de fornecedor as três consultas voltam vazias — a política cuida
 * disso no banco — e a tela inteira some, sem nenhum `if` se lembrando de
 * escondê-la.
 */

export interface CardFundingRow {
  card_id: string
  fx_rate_cny?: number | null
  extra_usd?: number | null
  extra_note?: string | null
  note?: string | null
  requested_at?: string | null
  requested_by?: string | null
  updated_at?: string
}

export interface ItemFundingRow {
  item_id: string
  bank_price_usd?: number | null
  prepaid: boolean
}

export interface SupplierPayment extends PaymentProfile {
  supplier_id: string
  commission_rate: number
  note?: string | null
}

const CARD_KEY = (cardId: string) => ['card-funding', cardId]
const ITEMS_KEY = (cardId: string) => ['card-item-funding', cardId]
const SUPPLIER_KEY = (supplierId: string) => ['supplier-payment', supplierId]

export function useCardFunding(cardId?: string) {
  return useQuery({
    queryKey: CARD_KEY(cardId ?? ''),
    queryFn: async () => {
      const { data, error } = await supabase
        .from('card_funding').select('*').eq('card_id', cardId!).maybeSingle()
      // `maybeSingle` e não `single`: a linha nasce no primeiro salvamento, e
      // não existir é o estado normal da maioria dos pedidos.
      if (error) throw error
      return (data ?? null) as CardFundingRow | null
    },
    enabled: !!cardId,
  })
}

/** A divisão de cada peça, indexada por item para a tabela casar sem procurar. */
export function useItemFunding(cardId?: string, itemIds?: string[]) {
  const ids = itemIds ?? []
  return useQuery({
    queryKey: [...ITEMS_KEY(cardId ?? ''), ids.length],
    queryFn: async () => {
      if (ids.length === 0) return {} as Record<string, ItemFundingRow>
      const { data, error } = await supabase
        .from('card_item_funding').select('*').in('item_id', ids)
      if (error) throw error
      const map: Record<string, ItemFundingRow> = {}
      for (const row of (data ?? []) as ItemFundingRow[]) map[row.item_id] = row
      return map
    },
    enabled: !!cardId && ids.length > 0,
  })
}

export function useSupplierPayment(supplierId?: string | null) {
  return useQuery({
    queryKey: SUPPLIER_KEY(supplierId ?? ''),
    queryFn: async () => {
      const { data, error } = await supabase
        .from('supplier_payment').select('*').eq('supplier_id', supplierId!).maybeSingle()
      if (error) throw error
      return (data ?? null) as SupplierPayment | null
    },
    enabled: !!supplierId,
  })
}

export function useSaveFunding() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ cardId, ...fields }: {
      cardId: string
      fx_rate_cny?: number | null
      extra_usd?: number | null
      extra_note?: string | null
      note?: string | null
      requested_at?: string | null
    }) => {
      const user = (await supabase.auth.getUser()).data.user
      const { error } = await supabase.from('card_funding').upsert({
        card_id: cardId,
        ...fields,
        // Carimbo de quem assinou o pedido, junto do carimbo de quando.
        ...(fields.requested_at ? { requested_by: user?.id ?? null } : {}),
        updated_by: user?.id ?? null,
      }, { onConflict: 'card_id' })
      if (error) throw error
    },
    onSuccess: (_d, vars) => qc.invalidateQueries({ queryKey: CARD_KEY(vars.cardId) }),
  })
}

export function useSaveItemFunding() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ itemId, ...fields }: {
      cardId: string
      itemId: string
      bank_price_usd?: number | null
      prepaid?: boolean
    }) => {
      const user = (await supabase.auth.getUser()).data.user
      const { error } = await supabase.from('card_item_funding').upsert({
        item_id: itemId, ...fields, updated_by: user?.id ?? null,
      }, { onConflict: 'item_id' })
      if (error) throw error
    },
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ITEMS_KEY(vars.cardId) })
    },
  })
}
