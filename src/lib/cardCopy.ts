import { Card, BoardType } from '../types'
import type { CardItem } from '../hooks/useCardItems'

/**
 * O que viaja quando um card é duplicado, e o que fica para trás.
 *
 * Doani duplica um card para pedir a mesma peça à DEQI **e** à Sconcept. Então
 * a cópia é a **especificação**, não o histórico: tudo que descreve a peça vai
 * junto, e tudo que é resultado de um fornecedor ter trabalhado nela fica.
 *
 * A lista mora aqui, e não dentro do botão, porque escrita à mão lá ela já
 * ficou desatualizada duas vezes: os códigos de material entraram na 041 e
 * ninguém lembrou de acrescentá-los (está comentado no próprio arquivo), e
 * `size`, `logo_positions`, `tags`, o cliente e o vendedor nunca foram postos.
 * Uma coluna nova em `cards` agora tem um só lugar para ser decidida, e
 * `scripts/check-card-copy.ts` falha quando aparece uma que ninguém classificou.
 */

/** Descreve a peça: vai junto. */
export const COPIED_FIELDS = [
  'title', 'description', 'priority',
  'client_name', 'client_id', 'collection', 'size', 'quantity',
  'outside_material', 'inside_material',
  'outside_material_code', 'inside_material_code',
  'logo_color', 'logo_technique', 'logo_positions',
  'logo_technique_outside', 'logo_technique_inside',
  'logo_text_outside', 'logo_text_inside',
  'logo_color_outside', 'logo_color_inside',
  'reference_code', 'supplier_ref', 'tags',
  'project_manager_id', 'salesperson_id', 'salesperson_name', 'salesperson_ref_id',
  // O que o cliente paga é da peça e do cliente, não do fornecedor: a mesma
  // caixa vale o mesmo em reais venha ela da DEQI ou da Sconcept.
  'value_brl',
  'deadline',
] as const

/**
 * Fica para trás, com o motivo de cada um.
 *
 * `value_usd` é a única saída do grupo de preço: nada sobre o que **se paga**
 * viaja, porque é exatamente o que ainda se vai perguntar ao outro fornecedor.
 * Hoje a coluna está nula nos 48 pedidos abertos, então ninguém perde nada.
 */
export const DROPPED_FIELDS = [
  'id', 'created_at', 'created_by', 'updated_at',   // a cópia é uma linha nova
  'ref_number', 'ref_root', 'source_card_id',       // allocate_card_ref decide
  'board', 'status', 'archived',                    // vêm por argumento
  'supplier_id',                                    // o ponto inteiro: quem escolhe é o diálogo
  'value_usd',                                      // preço de compra: não viaja
  'pi_number', 'sales_order', 'purchase_order',     // documentos de um pedido que existiu
  'delivery_date', 'delivery_date_promised',
  'delivery_date_changed_at', 'delivery_date_change_reason',
  'order_confirmed_at', 'sample_approved_at',       // relógios que esta peça ainda não começou
  'shipped_at', 'arrived_at',
  'client_approved_at', 'client_approved_by',       // a assinatura é daquele card, não desta cópia
  'status_since', 'sla_notified_at',
] as const

export type CardInsert = Omit<Card, 'id' | 'created_at' | 'updated_at' | 'created_by'>

/**
 * A linha nova, pronta para `useCreateCard`.
 *
 * `status` é o mesmo da origem de propósito: a cópia é outra cotação da mesma
 * peça, na mesma coluna, não um recomeço.
 */
export function cardCopyPayload(
  card: Card,
  opts: { board: BoardType; supplierId?: string | null },
): CardInsert {
  const out: Record<string, unknown> = {
    board: opts.board,
    status: card.status,
    archived: false,
  }
  const source = card as unknown as Record<string, unknown>
  for (const f of COPIED_FIELDS) {
    const v = source[f]
    if (v !== undefined && v !== null) out[f] = v
  }
  out.title = `${card.title ?? ''} (copy)`
  // Vazio é "não escolhi", não "sem fornecedor": o seletor usa string vazia
  // para a opção "o mesmo deste card", e o diálogo nem aparece para um login
  // de fornecedor, que tem um só. Um `??` aqui deixaria passar a string vazia
  // e a cópia nasceria invisível para as duas contas — por isso o `||`.
  out.supplier_id = opts.supplierId || card.supplier_id || undefined
  return out as CardInsert
}

/** Um item copiado: a especificação inteira, sem o preço de compra. */
export type ItemInsert = Omit<CardItem, 'id' | 'created_at' | 'sale_price_brl'>

/**
 * Os itens da cópia, na mesma ordem.
 *
 * `unit_price_usd` fica de fora — é o que o outro fornecedor vai responder.
 * `file_url` é copiado em vez de reenviado: é o mesmo desenho, e duplicar o
 * arquivo no bucket só criaria um segundo caminho para a mesma imagem.
 */
export function itemCopyRows(items: CardItem[], cardId: string): ItemInsert[] {
  return items
    .slice()
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((item, i) => {
      const row: Record<string, unknown> = {
        card_id: cardId,
        quantity: item.quantity ?? 0,
        sort_order: i,
      }
      for (const f of ['reference_code', 'collection', 'description', 'outside_color',
        'inside_color', 'size', 'notes', 'erp_code', 'destination',
        'file_url', 'file_name'] as const) {
        const v = item[f]
        if (v !== undefined && v !== null) row[f] = v
      }
      return row as ItemInsert
    })
}

/**
 * O preço de venda de cada item, que viaja pela mesma razão que `value_brl`.
 *
 * Volta emparelhado com o índice porque `card_item_pricing` tem a sua própria
 * tabela e a sua própria policy (migração 025): as linhas só podem ser escritas
 * depois que os itens existirem e devolverem os ids novos.
 */
export function pricingCopyRows(
  items: CardItem[],
  newIds: string[],
): { item_id: string; sale_price_brl: number }[] {
  const ordered = items.slice().sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
  const out: { item_id: string; sale_price_brl: number }[] = []
  ordered.forEach((item, i) => {
    const id = newIds[i]
    if (id && item.sale_price_brl != null) {
      out.push({ item_id: id, sale_price_brl: item.sale_price_brl })
    }
  })
  return out
}
