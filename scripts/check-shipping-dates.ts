// ETD e ETA: o terceiro degrau da régua.
//
//   node_modules/.bin/jiti scripts/check-shipping-dates.ts
//   TZ=Asia/Shanghai node_modules/.bin/jiti scripts/check-shipping-dates.ts
//   TZ=Pacific/Auckland node_modules/.bin/jiti scripts/check-shipping-dates.ts
//
// Quatro perguntas:
//
//   1. A ETA manda na previsão e no plano, e nenhum degrau apaga o de baixo —
//      `plannedReady` continua sendo o dia 60, senão quem atrasa move a
//      própria régua e nunca está atrasado.
//   2. O fornecedor NÃO lê `card_shipping`. Esta é a que importa: ETD e ETA
//      não são colunas de `cards` justamente porque RLS filtra linha e não
//      coluna, e aqui isso é provado com os dois logins de verdade, numa
//      transação desfeita no fim.
//   3. O hub e o email do cliente respondem a mesma chegada. São dois
//      arquivos que não podem se importar — um é do navegador, o outro de uma
//      função do Netlify — e já aconteceu de duas telas guardarem cada uma o
//      seu "+120".
//   4. O aviso ao cliente dispara quando a ETA muda de faixa, e só então.
//
// Sob Xangai e Auckland também: tudo aqui é dia de calendário, e um dia a
// mais na virada muda a faixa inteira.

import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { orderSchedule, LOGISTICS_TARGET_DAYS, ORDER_LEG_DAYS } from '../src/lib/utils'
import { Card } from '../src/types'

const { Client } = createRequire(join(homedir(), '.rdx-dbtool/db.mjs'))('pg')

let bad = 0
function check(label: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}: ${JSON.stringify(got)}${ok ? '' : ` (esperado ${JSON.stringify(want)})`}`)
}

const DEQI = { id: 'd', name: 'DEQI', short_name: 'DEQI' }
function card(o: Partial<Card>): Card {
  return {
    id: 'x', board: 'orders', status: 'Shipped', title: 'x', priority: 'medium',
    created_by: 'x', created_at: '', updated_at: '', supplier_id: 'd', supplier: DEQI,
    ...o,
  } as Card
}

// ---------------------------------------------------------------------------
// Os três degraus
// ---------------------------------------------------------------------------

const ancora = '2026-10-07'

const soPlano = orderSchedule(card({ sample_approved_at: ancora }))!
check('sem nada: plano', soPlano.arrivalKind, 'plan')
check('e a chegada é a âncora + 120', soPlano.arrival, '2027-02-04')

const comFornecedor = orderSchedule(card({
  sample_approved_at: ancora, delivery_date: '2026-11-25',
}))!
check('com a data do fornecedor: previsão', comFornecedor.arrivalKind, 'forecast')
check('e a chegada é a data dele + 50', comFornecedor.arrival, '2027-01-14')

const comEta = orderSchedule(card({
  sample_approved_at: ancora, delivery_date: '2026-11-25',
  shipping: [{ eta: '2027-01-29' }],
}))!
check('com ETA: é ETA', comEta.arrivalKind, 'eta')
check('e a chegada é a ETA, não a conta', comEta.arrival, '2027-01-29')

// A forma em que a API entrega o embarque, que não é a que este teste
// escrevia acima.
//
// `card_id` é a chave primária de `card_shipping`, então o PostgREST resolve a
// relação como **um-para-um** e manda um objeto, não um array de um elemento.
// O hub todo lia `shipping[0]`, encontrava `undefined`, e a ETA de 8/dez do
// ORD-2026-10086 ficou gravada no banco e invisível em todas as telas — com
// este arquivo passando, porque ele falava SQL e nunca viu a forma da API.
// Daqui em diante as duas formas são exercidas, e o teste de isolamento mais
// abaixo confere a chave primária que decide qual delas é a real.
const etaObjeto = orderSchedule(card({
  sample_approved_at: ancora, delivery_date: '2026-11-25',
  shipping: { eta: '2027-01-29' },
}))!
check('a ETA como objeto (a forma da API) é lida', etaObjeto.arrivalKind, 'eta')
check('e dá a mesma chegada da forma em lista', etaObjeto.arrival, comEta.arrival)
check('embarque vazio não inventa ETA',
  orderSchedule(card({ sample_approved_at: ancora, shipping: {} }))!.arrivalKind, 'plan')
check('sem a linha de embarque (login do fornecedor), também não',
  orderSchedule(card({ sample_approved_at: ancora, shipping: null }))!.arrivalKind, 'plan')

// O degrau de cima não apaga o de baixo. Se apagasse, um fornecedor que
// atrasa moveria a régua contra a qual ele próprio é medido.
check('o dia 60 do plano sobrevive à ETA',
  comEta.plannedReady, comFornecedor.plannedReady)
check('e a data do fornecedor continua sendo a de ficar pronto',
  comEta.ready, '2026-11-25')
check('o dia 60 é mesmo âncora + 60',
  comEta.plannedReady,
  new Date(Date.UTC(2026, 9, 7) + ORDER_LEG_DAYS * 86_400_000).toISOString().slice(0, 10))

// ETA sem o fornecedor ter dado data: acontece quando a fábrica entrega sem
// nunca ter prometido dia.
const etaSozinha = orderSchedule(card({
  sample_approved_at: ancora, shipping: [{ eta: '2027-01-29' }],
}))!
check('ETA sem data do fornecedor ainda manda', etaSozinha.arrivalKind, 'eta')
check('e o pronto cai no plano', etaSozinha.readyKind, 'plan')

// Chegou de verdade: `arrivedAt` é outro campo e não disputa com a ETA.
const chegou = orderSchedule(card({
  sample_approved_at: ancora, shipping: [{ eta: '2027-01-29' }], arrived_at: '2027-01-26',
}))!
check('chegou: o dia real fica guardado', chegou.arrivedAt, '2027-01-26')
check('e a ETA continua sendo a da régua', chegou.arrival, '2027-01-29')

// Lista vazia é o que um login de fornecedor recebe do PostgREST.
const comoFornecedorVe = orderSchedule(card({
  sample_approved_at: ancora, delivery_date: '2026-11-25', shipping: [],
}))!
check('lista vazia cai na previsão', comoFornecedorVe.arrivalKind, 'forecast')
check('e o fornecedor lê a mesma data de antes',
  comoFornecedorVe.arrival, comFornecedor.arrival)

// ---------------------------------------------------------------------------
// O hub e o email do cliente
// ---------------------------------------------------------------------------

async function main() {
  const { arrivalDay, DEFAULT_LOGISTICS_DAYS, DEFAULT_PLAN_DAYS } =
    await import('../netlify/lib/clientEmail.mjs')

  check('a cópia dos 50 dias no email não envelheceu',
    DEFAULT_LOGISTICS_DAYS, LOGISTICS_TARGET_DAYS)
  check('e a dos 120 também não', DEFAULT_PLAN_DAYS, ORDER_LEG_DAYS * 2)

  for (const caso of [
    { nome: 'plano', c: soPlano, o: { planFrom: ancora } },
    { nome: 'previsão', c: comFornecedor, o: { planFrom: ancora, readyOn: '2026-11-25' } },
    { nome: 'ETA', c: comEta, o: { planFrom: ancora, readyOn: '2026-11-25', etaOn: '2027-01-29' } },
    { nome: 'ETA sem data do fornecedor', c: etaSozinha, o: { planFrom: ancora, etaOn: '2027-01-29' } },
  ]) {
    check(`o email e o hub concordam na chegada — ${caso.nome}`,
      arrivalDay(caso.o), caso.c.arrival)
  }

  // E a ordem: chegou > ETA > previsão > plano.
  check('chegou manda até na ETA',
    arrivalDay({ planFrom: ancora, readyOn: '2026-11-25', etaOn: '2027-01-29', arrivedOn: '2027-01-26' }),
    '2027-01-26')

  // O email lê o card cru do PostgREST, com a mesma relação um-para-um, e
  // tem a sua própria cópia da leitura. Se ela indexar `[0]`, o cliente
  // recebe a faixa da conta com a ETA gravada ao lado.
  const { cardToEmailInput } = await import('../netlify/lib/clientEmail.mjs')
  for (const [forma, embarque] of [
    ['objeto (a forma da API)', { eta: '2027-01-29', etd: '2026-12-05' }],
    ['lista', [{ eta: '2027-01-29', etd: '2026-12-05' }]],
  ] as const) {
    const entrada = cardToEmailInput(
      { sample_approved_at: ancora, delivery_date: '2026-11-25', shipping: embarque },
      { today: '2026-11-30' })
    check(`o email lê a ETA vinda como ${forma}`, entrada.etaOn, '2027-01-29')
    check(`e a ETD também — ${forma}`, entrada.etdOn, '2026-12-05')
  }

  // -------------------------------------------------------------------------
  // O banco
  // -------------------------------------------------------------------------
  const url = readFileSync(join(homedir(), '.rdx-db-url'), 'utf8').trim()
  const db = new Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
  await db.connect()

  // A faixa de dez dias, em SQL e no app, sobre os mesmos dias.
  // `d::text`, não `d::date`: o driver devolve `date` como instante à
  // meia-noite local, e sob Xangai esse instante é o dia anterior em UTC. Doze
  // dos cento e vinte discordavam, e a culpa era desta linha. Mesma pedra em
  // que `check-timeline-groups` tropeçou um dia antes.
  const { rows: faixas } = await db.query(`
    select d::text as dia, band_of_day(d::date) as sql_band
      from generate_series('2026-11-01'::date, '2027-02-28'::date, '1 day') as d`)
  const noApp = (ymd: string) => {
    const dia = Number(ymd.slice(8, 10))
    return `${ymd.slice(0, 7)}-${dia <= 10 ? '1' : dia <= 20 ? '2' : '3'}`
  }
  const discordam = faixas.filter(
    (f: { dia: string; sql_band: string }) => noApp(f.dia) !== f.sql_band)
  check('a faixa do SQL e a do app concordam em 120 dias seguidos', discordam.length, 0)

  // `arrival_band` tem de continuar respondendo o que respondia: há teste que
  // a compara com `LOGISTICS_TARGET_DAYS`, e mudá-la aqui calaria essa trava.
  const { rows: [compat] } = await db.query(
    `select arrival_band('2026-11-25'::date) as antiga,
            band_of_day(('2026-11-25'::date + $1::int)) as nova`, [LOGISTICS_TARGET_DAYS])
  check('arrival_band continua sendo a faixa da data + 50', compat.antiga, compat.nova)

  // -------------------------------------------------------------------------
  // O fornecedor não vê, e isso é o banco quem decide
  // -------------------------------------------------------------------------
  // Quantas linhas de embarque existem de verdade, para conferir no fim que a
  // transação não deixou nem levou nenhuma. Era um `0` fixo aqui, e virou
  // falha no dia em que a primeira ETA de verdade foi gravada.
  const { rows: [antes] } = await db.query('select count(*)::int as n from card_shipping')

  await db.query('begin')

  const { rows: [alvo] } = await db.query(`
    select c.id, c.supplier_id from cards c
     where c.board = 'orders' and not c.archived and c.supplier_id is not null limit 1`)
  await db.query(
    'insert into card_shipping (card_id, etd, eta) values ($1, current_date, current_date + 40)',
    [alvo.id])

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
    select u.id, u.role, u.supplier_id, s.short_name
      from users u left join suppliers s on s.id = u.supplier_id
     where u.role = 'viewer'`)
  check('há login de fornecedor para testar', logins.length > 0, true)

  for (const l of logins) {
    const vistas = await comoUsuario(l.id,
      'select count(*)::int as n from card_shipping')
    check(`${l.short_name ?? l.id} não lê nenhuma linha de embarque`, vistas[0].n, 0)
  }

  const { rows: [redantex] } = await db.query(
    "select id from users where role in ('admin','member') limit 1")
  const comoRedantex = await comoUsuario(redantex.id,
    'select count(*)::int as n from card_shipping where card_id = $1', [alvo.id])
  check('a Redantex lê a linha normalmente', comoRedantex[0].n, 1)

  // E o caminho que a tela usa de verdade: o card com a relação aninhada.
  for (const l of logins) {
    const aninhado = await comoUsuario(l.id, `
      select coalesce((select count(*)::int from card_shipping s where s.card_id = c.id), 0) as n
        from cards c where c.id = $1`, [alvo.id])
    check(`${l.short_name ?? l.id} também não vê pelo card`, aninhado[0]?.n ?? 0, 0)
  }

  // -------------------------------------------------------------------------
  // O aviso ao cliente dispara na mudança de faixa da ETA
  // -------------------------------------------------------------------------
  const { rows: [avisavel] } = await db.query(`
    select c.id from cards c join clients cl on cl.id = c.client_id
     where c.board = 'orders' and not c.archived
       and c.status in ('Placed','In Production','Ready to Ship','Collected','Shipped')
       and btrim(coalesce(cl.email,'')) <> '' and c.delivery_date is not null
     limit 1`)
  check('há card avisável para o teste da ETA', !!avisavel?.id, true)

  if (avisavel?.id) {
    await db.query(`select set_config('request.jwt.claims',
      json_build_object('sub', (select id::text from users where role='admin' limit 1))::text, true)`)
    const fila = async () => (await db.query(
      "select count(*)::int as n from email_outbox where card_id = $1 and kind = 'date-change'",
      [avisavel.id])).rows[0].n
    const partida = await fila()

    // A primeira ETA, na mesma faixa da previsão: não é notícia.
    await db.query(`insert into card_shipping (card_id, eta)
      select $1, delivery_date + $2::int from cards where id = $1`,
      [avisavel.id, LOGISTICS_TARGET_DAYS])
    check('ETA na mesma faixa da previsão não escreve', (await fila()) - partida, 0)

    // Agora uma ETA que muda a faixa.
    await db.query(
      'update card_shipping set eta = eta + 25 where card_id = $1', [avisavel.id])
    check('ETA que muda de faixa escreve, uma vez', (await fila()) - partida, 1)

    // Com ETA no card, mexer na data do fornecedor não é mais notícia para o
    // cliente: não é ela que ele ouve.
    await db.query('delete from email_outbox where card_id = $1 and status = $2',
      [avisavel.id, 'pending'])
    const semPendente = await fila()
    await db.query(`update cards set delivery_date = delivery_date + 45,
             delivery_date_change_reason = 'conferência automática' where id = $1`, [avisavel.id])
    check('com ETA, mexer na data do fornecedor não escreve ao cliente',
      (await fila()) - semPendente, 0)

    // E `card_client_day` responde a ETA, não a conta.
    const { rows: [dia] } = await db.query(
      'select card_client_day($1) as d, (select eta from card_shipping where card_id = $1) as eta',
      [avisavel.id])
    check('card_client_day devolve a ETA',
      new Date(dia.d).toISOString().slice(0, 10),
      new Date(dia.eta).toISOString().slice(0, 10))
  }

  await db.query('rollback')

  // Nada sobreviveu.
  const { rows: [sobra] } = await db.query('select count(*)::int as n from card_shipping')
  check('a tabela ficou como estava', sobra.n, antes.n)

  // A chave que decide a forma da resposta.
  //
  // O PostgREST olha se a coluna da chave estrangeira é única. Sendo `card_id`
  // a chave primária, a relação é um-para-um e vem um objeto. Se alguém trocar
  // isto por uma chave composta ou soltar a restrição, a API passa a mandar
  // uma lista — `shipmentOf` aguenta as duas, e este check é o aviso de que a
  // forma mudou.
  const { rows: [chave] } = await db.query(`
    select string_agg(a.attname, ',' order by k.ord) as cols
      from pg_constraint c
      join unnest(c.conkey) with ordinality as k(attnum, ord) on true
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
     where c.conrelid = 'card_shipping'::regclass and c.contype = 'p'`)
  check('card_id é a chave primária (por isso vem objeto)', chave.cols, 'card_id')

  await db.end()
  console.log(bad === 0 ? '\nTudo certo.\n' : `\n${bad} falha(s).\n`)
  process.exit(bad === 0 ? 0 : 1)
}
main()
