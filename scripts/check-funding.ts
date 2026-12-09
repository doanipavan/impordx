// O numerário: as três colunas de preço e as duas pernas do pagamento.
//
//   node_modules/.bin/jiti scripts/check-funding.ts
//
// Quatro perguntas:
//
//   1. A conta fecha contra um papel de verdade. O acertos do ORD-2026-10121,
//      de 22/11/2026, diz US$ 593,00 pelo banco e US$ 2.760,11 na China, que
//      somam US$ 3.353,11, e instrui ¥ 18.409,93 à taxa 6,67. Os quatro
//      números saem daqui, lidos do banco, sem nenhum deles estar gravado.
//   2. A comissão é do fornecedor. Zero na DEQI muda o resultado inteiro, e
//      é por isso que ela não pode morar dentro do preço.
//   3. Mercadoria já paga não é ignorada: ela custa, paga comissão, e o que a
//      proforma declara por ela vira crédito contra a perna da China. Ignorar
//      em vez de creditar erraria o acertos em US$ 264,00.
//   4. Nenhum dos dois fornecedores lê nada disto. É a pergunta que importa:
//      as três tabelas são separadas justamente porque RLS filtra linha e não
//      coluna, e aqui isso é provado com os logins de verdade, numa transação
//      desfeita no fim.

import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { fundingTotals, fundingProblems, FundingItem } from '../src/lib/funding'
import {
  greeting, fundingSubject, fundingBody, fundingMailto, usd, cny,
} from '../src/lib/fundingEmail'

const { Client } = createRequire(join(homedir(), '.rdx-dbtool/db.mjs'))('pg')

let bad = 0
function check(label: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}: ${JSON.stringify(got)}${ok ? '' : ` (esperado ${JSON.stringify(want)})`}`)
}

const RUIYI = 'f052b5d2-ed1a-46e8-b70a-2e011ad9e159'

// ---------------------------------------------------------------------------
// A aritmética, sem banco
// ---------------------------------------------------------------------------

const item = (o: Partial<FundingItem>): FundingItem =>
  ({ quantity: 1, unit_price_usd: 0, bank_price_usd: 0, prepaid: false, ...o })

const simples = fundingTotals({
  items: [item({ quantity: 4000, unit_price_usd: 0.80, bank_price_usd: 0.40 })],
  commissionRate: 0.10,
})
// O PO 002744, que é o acertos mais simples que existe: sem bandeja, sem frete.
check('PO 002744 · banco', simples.bank, 1600)
check('PO 002744 · China', simples.china, 1920)
check('PO 002744 · total', simples.total, 3520)

const semComissao = fundingTotals({
  items: [item({ quantity: 4000, unit_price_usd: 0.80, bank_price_usd: 0.40 })],
  commissionRate: 0,
})
check('o mesmo pedido na DEQI, sem comissão, tira US$ 320 da China',
  semComissao.china, 1600)
check('e o banco não muda — ele é a proforma, não um percentual',
  semComissao.bank, simples.bank)

// Mercadoria já paga: custa, paga comissão, e o que o banco paga por ela é
// creditado. Ignorá-la daria 100 + 10 = 110; creditá-la dá 110 − 40 = 70.
const comPrepago = fundingTotals({
  items: [
    item({ quantity: 100, unit_price_usd: 2.00, bank_price_usd: 1.00 }),
    item({ quantity: 100, unit_price_usd: 1.00, bank_price_usd: 0.40, prepaid: true }),
  ],
  commissionRate: 0.10,
})
check('já paga entra no original', comPrepago.original, 300)
check('e na comissão', comPrepago.commission, 30)
check('mas não na China pelo preço', comPrepago.chinaFromItems, 100)
check('e o que o banco paga por ela é creditado', comPrepago.prepaidCredit, 40)
check('China = 100 + 30 − 40', comPrepago.china, 90)

// Sem taxa não há instrução: o pagamento na China é em yuan.
check('sem taxa, não há valor em yuan', comPrepago.chinaCny, null)
check('e isso é um problema dito antes do email',
  fundingProblems({ items: comPrepago ? [] : [], commissionRate: 0.1 }, comPrepago)
    .some(p => p.kind === 'no-fx-rate'), true)

check('item sem preço de proforma é apontado',
  fundingProblems({ items: [item({ bank_price_usd: null })], commissionRate: 0 },
    fundingTotals({ items: [item({ bank_price_usd: null })], commissionRate: 0 }))
    .some(p => p.kind === 'no-bank-price'), true)

// ---------------------------------------------------------------------------
// O email
// ---------------------------------------------------------------------------

// São Paulo, não o relógio de quem abriu a tela. A madrugada é o caso que
// pegou: 00:30 abrindo com "Bom dia" entrega sozinho que foi uma máquina.
const emSp = (iso: string) => greeting(new Date(iso))
check('03:30 em SP é boa noite', emSp('2026-12-09T06:30:00Z'), 'Boa noite')
check('09:00 em SP é bom dia', emSp('2026-12-09T12:00:00Z'), 'Bom dia')
check('15:00 em SP é boa tarde', emSp('2026-12-09T18:00:00Z'), 'Boa tarde')
check('21:00 em SP é boa noite', emSp('2026-12-10T00:00:00Z'), 'Boa noite')

check('o assunto no formato que o financeiro conhece',
  fundingSubject('002739', 'REDANTEX - RUIYI'),
  'RDX: SOLICITAÇÃO DE NUMERÁRIO – PEDIDO DE COMPRA: 002739 – REDANTEX - RUIYI')
check('sem pedido de compra o assunto não inventa um',
  fundingSubject(null, 'x').includes('PEDIDO DE COMPRA: —'), true)

// Vírgula decimal e ponto de milhar, independente do navegador.
check('formato do dólar', usd(2760.11), 'US$ 2.760,11')
check('formato do yuan', cny(18409.93), '¥ 18.409,93')

const corpoDeTeste = fundingBody({
  totals: fundingTotals({
    items: [item({ quantity: 4000, unit_price_usd: 0.80, bank_price_usd: 0.40 })],
    commissionRate: 0.10, fxRateCny: 6.67,
  }),
  supplier: 'Sconcept', signature: 'Doani Pavan',
  now: new Date('2026-12-09T12:00:00Z'),
})
check('o corpo abre cumprimentando a Val', corpoDeTeste.startsWith('Val, Bom dia!'), true)
check('e assina só com o primeiro nome', corpoDeTeste.trim().endsWith('\nDoani'), true)
check('a linha do yuan aparece quando há taxa',
  corpoDeTeste.includes('China em RMB = ¥ 12.806,40'), true)
check('sem taxa, não há linha de yuan',
  fundingBody({
    totals: fundingTotals({
      items: [item({ quantity: 4000, unit_price_usd: 0.80, bank_price_usd: 0.40 })],
      commissionRate: 0.10,
    }),
    now: new Date('2026-12-09T12:00:00Z'),
  }).includes('RMB'), false)

// URLSearchParams escreve espaço como "+", que alguns clientes mostram
// literalmente no corpo. Só %20 atravessa todos eles.
const link = fundingMailto({
  totals: fundingTotals({ items: [], commissionRate: 0 }),
  po: '002739', product: 'REDANTEX - RUIYI',
  now: new Date('2026-12-09T12:00:00Z'),
})
check('o mailto não deixa "+" no lugar de espaço', link.includes('+'), false)
check('e leva os destinatários certos',
  link.startsWith('mailto:financeiro@redantex.com.br?'), true)

// ---------------------------------------------------------------------------
// Contra o banco de dados, e contra o papel
// ---------------------------------------------------------------------------

async function main() {
  const db = new Client({
    connectionString: readFileSync(join(homedir(), '.rdx-db-url'), 'utf8').trim(),
  })
  await db.connect()
  try {
    const { rows: itens } = await db.query(`
      select i.quantity, i.unit_price_usd::float8 as unit_price_usd,
             f.bank_price_usd::float8 as bank_price_usd, f.prepaid
        from card_items i
        left join card_item_funding f on f.item_id = i.id
       where i.card_id = $1 order by i.sort_order`, [RUIYI])

    const { rows: [cfg] } = await db.query(`
      select sp.commission_rate::float8 as rate, cf.fx_rate_cny::float8 as fx,
             cf.extra_usd::float8 as extra
        from cards c
        join supplier_payment sp on sp.supplier_id = c.supplier_id
        left join card_funding cf on cf.card_id = c.id
       where c.id = $1`, [RUIYI])

    check('o card tem as 27 linhas', itens.length, 27)
    check('e a comissão vem do fornecedor', cfg.rate, 0.1)

    const t = fundingTotals({
      items: itens as FundingItem[],
      commissionRate: cfg.rate,
      extraUsd: cfg.extra ?? 0,
      fxRateCny: cfg.fx,
    })

    check('ORD-2026-10121 · original', t.original, 4211.11)
    check('ORD-2026-10121 · comissão de 10%', t.commission, 421.11)
    check('ORD-2026-10121 · acerto por câmbio (banco)', t.bank, 593)
    check('ORD-2026-10121 · acerto na China', t.china, 2760.11)
    check('ORD-2026-10121 · numerário total', t.total, 3353.11)
    check('ORD-2026-10121 · a instrução em yuan', t.chinaCny, 18409.93)
    check('e nenhum problema a apontar',
      fundingProblems({ items: itens as FundingItem[], commissionRate: cfg.rate,
        fxRateCny: cfg.fx }, t), [])

    // Trocar a comissão muda a China e não muda o banco. Se o dia em que o
    // Carlos renegociar os 10% exigir mexer em 27 preços, a regra está no
    // lugar errado.
    const semAgente = fundingTotals({
      items: itens as FundingItem[], commissionRate: 0, fxRateCny: cfg.fx })
    check('a mesma carga sem agente: banco igual', semAgente.bank, t.bank)
    check('e a China cai exatamente a comissão',
      Math.round((t.china - semAgente.china) * 100) / 100, 421.11)

    // -----------------------------------------------------------------------
    // O fornecedor não vê nada disto
    // -----------------------------------------------------------------------
    await db.query('begin')

    const comoUsuario = async (uid: string, sql: string, args: unknown[] = []) => {
      await db.query(`select set_config('request.jwt.claims',
        json_build_object('sub', $1::text)::text, true)`, [uid])
      await db.query("select set_config('role', 'authenticated', true)")
      await db.query('set local role authenticated')
      const r = await db.query(sql, args)
      await db.query('reset role')
      return r.rows
    }

    const { rows: logins } = await db.query(`
      select u.id, s.short_name from users u
      left join suppliers s on s.id = u.supplier_id where u.role = 'viewer'`)
    check('há login de fornecedor para testar', logins.length > 0, true)

    for (const l of logins) {
      for (const tabela of ['supplier_payment', 'card_item_funding', 'card_funding']) {
        const v = await comoUsuario(l.id, `select count(*)::int as n from ${tabela}`)
        check(`${l.short_name ?? l.id} não lê ${tabela}`, v[0].n, 0)
      }
      // E a comissão não vaza pelo caminho que a tela usa: o fornecedor
      // lendo a própria linha em `suppliers`.
      const s = await comoUsuario(l.id, `
        select coalesce((select count(*)::int from supplier_payment p
                          where p.supplier_id = s.id), 0) as n
          from suppliers s`)
      check(`${l.short_name ?? l.id} não vê a comissão pelo próprio fornecedor`,
        s.every((r: { n: number }) => r.n === 0), true)
    }

    const { rows: [redantex] } = await db.query(
      "select id from users where role in ('admin','member') limit 1")
    const r = await comoUsuario(redantex.id,
      'select count(*)::int as n from card_item_funding where item_id in (select id from card_items where card_id = $1)',
      [RUIYI])
    check('a Redantex lê as 27 linhas normalmente', r[0].n, 27)

    await db.query('rollback')
  } finally {
    await db.end()
  }

  console.log(bad === 0 ? '\nok — tudo passou' : `\n${bad} falha(s)`)
  process.exit(bad === 0 ? 0 : 1)
}

main()
