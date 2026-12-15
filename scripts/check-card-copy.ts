// Duplicar um card: o que viaja e o que fica.
//
//   node_modules/.bin/jiti scripts/check-card-copy.ts
//
// Três perguntas:
//
//   1. Os itens vão junto. Era o bug: a duplicação copiava 22 colunas escritas
//      à mão e parava, então um card de 27 linhas abria vazio e parecia que a
//      cópia tinha dado certo.
//   2. O preço de compra NÃO vai junto. Doani duplica para pedir a mesma peça
//      à DEQI e à Sconcept; o preço é exatamente o que ainda vai perguntar, e
//      o da DEQI colado no card da Sconcept vira número errado no numerário.
//      O preço de **venda** vai, porque é do cliente e não do fornecedor.
//   3. **Nenhuma coluna de `cards` fica sem classificação.** Esta é a que
//      importa: a lista à mão já ficou desatualizada duas vezes — os códigos
//      de material entraram na 041 e ninguém os acrescentou, e `size`, `tags`,
//      `logo_positions`, o cliente e o vendedor nunca foram postos. O teste lê
//      `information_schema` e falha quando aparece uma coluna que ninguém pôs
//      em COPIED_FIELDS nem em DROPPED_FIELDS, em vez de esperar alguém notar
//      que um campo sumiu na cópia.

import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import {
  cardCopyPayload, itemCopyRows, pricingCopyRows, COPIED_FIELDS, DROPPED_FIELDS,
} from '../src/lib/cardCopy'
import { Card } from '../src/types'
import type { CardItem } from '../src/hooks/useCardItems'

const { Client } = createRequire(join(homedir(), '.rdx-dbtool/db.mjs'))('pg')

let bad = 0
function check(label: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}: ${JSON.stringify(got)}${ok ? '' : ` (esperado ${JSON.stringify(want)})`}`)
}

const origem = {
  id: 'velho', board: 'quotes', status: 'Quoted', title: 'Caixa 8x8 rígida',
  priority: 'high', created_by: 'u', created_at: '2026-10-01', updated_at: '2026-10-02',
  ref_number: 'QUO-2026-10200', ref_root: '2026-10200',
  client_name: 'RIZZI', client_id: 'cli-1', collection: 'Natal', size: '8x8x4',
  quantity: 500, value_usd: 1200, value_brl: 59200,
  outside_material: 'Papel', inside_material: 'Veludo',
  outside_material_code: 'C738', inside_material_code: 'V112',
  logo_color: 'Dourado', logo_technique: 'Hot stamping',
  logo_positions: ['outside', 'inside'], tags: ['urgente'],
  reference_code: 'RDX-900', supplier_ref: 'DQ-55',
  salesperson_id: 'v-1', salesperson_name: 'Doani Pavan',
  supplier_id: 'deqi', deadline: '2027-02-01',
  // Tudo daqui para baixo é resultado de a DEQI ter trabalhado na peça.
  pi_number: 'PI-123', purchase_order: '002570', sales_order: 'SO-9',
  delivery_date: '2026-11-18', sample_approved_at: '2026-08-12',
  order_confirmed_at: '2026-08-20', shipped_at: '2026-12-11T00:00:00Z',
  arrived_at: '2027-01-17', client_approved_at: '2026-08-10T12:00:00Z',
  client_approved_by: 'Ana Caroline Verardi',
} as unknown as Card

const copia = cardCopyPayload(origem, { board: 'quotes', supplierId: 'sconcept' })
const c = copia as unknown as Record<string, unknown>

// ---------------------------------------------------------------------------
// 1. A especificação viaja
// ---------------------------------------------------------------------------

check('o título ganha (copy)', c.title, 'Caixa 8x8 rígida (copy)')
check('cliente', c.client_name, 'RIZZI')
check('o cliente cadastrado também', c.client_id, 'cli-1')
check('o vendedor segue junto', c.salesperson_name, 'Doani Pavan')
check('tamanho — faltava antes', c.size, '8x8x4')
check('posições do logo — faltavam antes', c.logo_positions, ['outside', 'inside'])
check('etiquetas — faltavam antes', c.tags, ['urgente'])
check('código de material de fora', c.outside_material_code, 'C738')
check('código de material de dentro', c.inside_material_code, 'V112')
check('o preço de venda do card viaja', c.value_brl, 59200)

// ---------------------------------------------------------------------------
// 2. O histórico e o preço de compra ficam
// ---------------------------------------------------------------------------

check('sem número de referência: quem decide é o banco', c.ref_number, undefined)
check('sem parentesco com a origem', c.source_card_id, undefined)
check('o preço de compra não viaja', c.value_usd, undefined)
check('sem PI', c.pi_number, undefined)
check('sem pedido de compra', c.purchase_order, undefined)
check('sem data de pronto', c.delivery_date, undefined)
check('sem a aprovação da amostra: o relógio não começou', c.sample_approved_at, undefined)
check('sem confirmação do pedido', c.order_confirmed_at, undefined)
check('sem embarque', c.shipped_at, undefined)
check('sem chegada', c.arrived_at, undefined)
// A assinatura do cliente é daquele card. Carregá-la para uma cotação nova
// seria afirmar que alguém aprovou uma arte que ainda não foi mostrada.
check('sem a assinatura do cliente', c.client_approved_at, undefined)
check('nem o nome de quem assinou', c.client_approved_by, undefined)
check('a cópia nasce fora do arquivo', c.archived, false)
check('mesma etapa da origem', c.status, 'Quoted')

// ---------------------------------------------------------------------------
// 3. O fornecedor
// ---------------------------------------------------------------------------

check('o fornecedor escolhido manda', c.supplier_id, 'sconcept')
check('sem escolha, continua o mesmo',
  (cardCopyPayload(origem, { board: 'quotes' }) as unknown as Record<string, unknown>).supplier_id,
  'deqi')
check('string vazia não vira fornecedor nulo',
  (cardCopyPayload(origem, { board: 'quotes', supplierId: '' }) as unknown as Record<string, unknown>).supplier_id,
  'deqi')

// ---------------------------------------------------------------------------
// 4. Os itens
// ---------------------------------------------------------------------------

const itens = [
  { id: 'i2', card_id: 'velho', sort_order: 1, quantity: 300, unit_price_usd: 0.78,
    sale_price_brl: 4.2, size: '35x24', description: 'Bandeja', erp_code: '0401703',
    outside_color: 'Preto', inside_color: 'Bege', notes: 'logo centralizado',
    file_url: 'https://x/y.png', file_name: 'arte.png', destination: 'client',
    created_at: '' },
  { id: 'i1', card_id: 'velho', sort_order: 0, quantity: 200, unit_price_usd: 5,
    sale_price_brl: 31, size: '8x8', description: 'Display', created_at: '' },
] as unknown as CardItem[]

const linhas = itemCopyRows(itens, 'novo')
const r = linhas as unknown as Record<string, unknown>[]

check('os dois itens vão junto', linhas.length, 2)
check('reordenados por sort_order', [r[0].description, r[1].description], ['Display', 'Bandeja'])
check('a ordem é reescrita de zero', [r[0].sort_order, r[1].sort_order], [0, 1])
check('apontam para o card novo', [r[0].card_id, r[1].card_id], ['novo', 'novo'])
check('a quantidade viaja', [r[0].quantity, r[1].quantity], [200, 300])
check('o preço de compra NÃO viaja', [r[0].unit_price_usd, r[1].unit_price_usd],
  [undefined, undefined])
check('nem o id do item antigo', [r[0].id, r[1].id], [undefined, undefined])
check('cores, código ERP e destino viajam',
  [r[1].outside_color, r[1].erp_code, r[1].destination], ['Preto', '0401703', 'client'])
check('a observação viaja', r[1].notes, 'logo centralizado')
// A arte é a mesma: duplicar o arquivo no bucket criaria um segundo caminho
// para a mesma imagem, e o bucket já tem órfãos.
check('a imagem é apontada, não reenviada', r[1].file_url, 'https://x/y.png')

const precos = pricingCopyRows(itens, ['novo-1', 'novo-2'])
check('o preço de venda viaja, emparelhado na ordem nova', precos,
  [{ item_id: 'novo-1', sale_price_brl: 31 }, { item_id: 'novo-2', sale_price_brl: 4.2 }])
// Um login de fornecedor não lê card_item_pricing, então chega sem preço de
// venda nenhum — e aí não há linha para escrever, não uma linha com zero.
check('sem preço de venda, nenhuma linha',
  pricingCopyRows([{ ...itens[0], sale_price_brl: undefined }] as CardItem[], ['a']), [])
check('item sem id novo não inventa linha', pricingCopyRows(itens, ['so-um']).length, 1)

// ---------------------------------------------------------------------------
// 5. Nenhuma coluna de `cards` fica sem classificação
// ---------------------------------------------------------------------------

async function conferirSchema() {
  const db = new Client({
    connectionString: readFileSync(join(homedir(), '.rdx-db-url'), 'utf8').trim(),
  })
  await db.connect()
  try {
    const { rows } = await db.query<{ column_name: string }>(`
      select column_name from information_schema.columns
       where table_name = 'cards' and table_schema = 'public'`)
    const classificadas = new Set<string>([...COPIED_FIELDS, ...DROPPED_FIELDS])
    const orfas = rows.map((x) => x.column_name).filter((n) => !classificadas.has(n))
    check('toda coluna de cards está em COPIED_FIELDS ou DROPPED_FIELDS', orfas, [])

    // O contrário também: um nome que não existe mais na tabela é lista velha.
    const reais = new Set(rows.map((x) => x.column_name))
    check('nenhum campo classificado sumiu da tabela',
      [...classificadas].filter((n) => !reais.has(n)), [])

    // E os itens: `card_items` é a tabela onde `file_url` já faltou de verdade
    // (está no CLAUDE.md). Escrever um nome que não existe faz o insert inteiro
    // falhar, e aí a cópia perde os itens de novo — o bug que isto conserta.
    const { rows: itemCols } = await db.query<{ column_name: string }>(`
      select column_name from information_schema.columns
       where table_name = 'card_items' and table_schema = 'public'`)
    const colunasItem = new Set(itemCols.map((x) => x.column_name))
    const escritas = new Set(Object.keys(itemCopyRows(itens, 'novo')[1] ?? {}))
    check('todo campo que a cópia escreve existe em card_items',
      [...escritas].filter((n) => !colunasItem.has(n)), [])

    const { rows: precoCols } = await db.query<{ column_name: string }>(`
      select column_name from information_schema.columns
       where table_name = 'card_item_pricing' and table_schema = 'public'`)
    const colunasPreco = new Set(precoCols.map((x) => x.column_name))
    check('e em card_item_pricing',
      Object.keys(precos[0] ?? {}).filter((n) => !colunasPreco.has(n)), [])
  } finally {
    await db.end()
  }
}

conferirSchema().then(() => {
  console.log(bad === 0 ? '\nTudo certo.' : `\n${bad} falhou(ram).`)
  process.exit(bad === 0 ? 0 : 1)
})
