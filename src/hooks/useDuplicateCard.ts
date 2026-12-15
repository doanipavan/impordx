import { useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { Card, BoardType } from '../types'
import { CardItem } from './useCardItems'
import { cardCopyPayload, itemCopyRows, pricingCopyRows } from '../lib/cardCopy'
import { useCreateCard } from './useCards'

/**
 * Duplica um card com os itens juntos.
 *
 * Até aqui o botão chamava `useCreateCard` com uma lista de colunas escrita à
 * mão e parava: a peça era copiada, as linhas de produto não. Num card de 27
 * itens isso é a cópia inteira perdida sem nenhum aviso — o card novo abre
 * vazio e parece que a duplicação funcionou.
 *
 * Os itens são lidos do banco e não das props de quem clicou: a tabela dentro
 * do card é editável, e copiar o que está na tela em vez do que está gravado
 * duplicaria uma edição que ainda não salvou.
 *
 * Nada aqui roda em transação — o PostgREST não oferece uma. Se os itens
 * falharem depois do card, o card novo fica no quadro sem eles; é por isso que
 * o erro sobe com a contagem do que entrou, em vez de ser engolido.
 */
export function useDuplicateCard() {
  const qc = useQueryClient()
  const createCard = useCreateCard()

  return useMutation({
    mutationFn: async ({ card, board, supplierId }: {
      card: Card
      board: BoardType
      supplierId?: string | null
    }) => {
      const { data: itemRows, error: readError } = await supabase
        .from('card_items')
        .select('*, pricing:card_item_pricing(sale_price_brl)')
        .eq('card_id', card.id)
        .order('sort_order', { ascending: true })
      if (readError) throw readError

      const items = (itemRows ?? []).map(({ pricing, ...item }: Record<string, any>) => ({
        ...item,
        // Um login de fornecedor não lê `card_item_pricing`, então aqui vem
        // vazio e a cópia simplesmente não leva preço de venda nenhum.
        sale_price_brl: Array.isArray(pricing)
          ? pricing[0]?.sale_price_brl ?? undefined
          : (pricing as { sale_price_brl?: number } | null)?.sale_price_brl ?? undefined,
      })) as CardItem[]

      const novo = await createCard.mutateAsync(cardCopyPayload(card, { board, supplierId }))

      let copiados = 0
      if (items.length > 0) {
        const { data: inseridos, error: itemError } = await supabase
          .from('card_items')
          .insert(itemCopyRows(items, novo.id))
          .select('id')
        if (itemError) {
          throw new Error(
            `O card ${novo.ref_number} foi criado, mas os ${items.length} itens não: ${itemError.message}`)
        }
        copiados = inseridos?.length ?? 0

        const precos = pricingCopyRows(items, (inseridos ?? []).map((r: { id: string }) => r.id))
        if (precos.length > 0) {
          // O preço de venda é uma segunda escrita pela mesma razão de sempre:
          // tabela própria, policy própria. Falhar aqui não desfaz os itens, e
          // um preço de venda ausente é visível na tela — por isso não derruba
          // a duplicação inteira, só avisa.
          const { error: priceError } = await supabase.from('card_item_pricing').insert(precos)
          if (priceError) {
            throw new Error(
              `O card ${novo.ref_number} e os ${copiados} itens foram copiados, mas o preço de venda não: ${priceError.message}`)
          }
        }
      }

      return { card: novo, items: copiados }
    },
    onSuccess: ({ card }) => {
      qc.invalidateQueries({ queryKey: ['cards', card.board] })
      qc.invalidateQueries({ queryKey: ['card_items', card.id] })
    },
  })
}
