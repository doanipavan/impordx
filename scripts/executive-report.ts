/**
 * Gera o relatório executivo da semana em HTML, pronto para virar PDF.
 *
 *   node_modules/.bin/jiti scripts/executive-report.ts /caminho/relatorio.html
 *
 * Lê o banco direto e usa as mesmas funções que o hub desenha na tela — a
 * régua de prazos (orderRows/orderSchedule) e os totais por mês
 * (arrivalsByMonth). Se um número aqui discordar do hub, o erro está na
 * consulta, não em duas contas diferentes: não existe uma segunda conta.
 */
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { buildRow, sortRows, todayInSaoPaulo, Row, daysBetween } from '../src/lib/orderRows'
import { arrivalsByMonth, OrderItemRow } from '../src/lib/orderTotals'
import { executiveReportHtml, ExecReport, ExecAttention } from '../src/lib/executiveReport'
import { logisticsOutcome, supplierNameOf, ORDER_LEG_DAYS } from '../src/lib/utils'
import { Card } from '../src/types'

const { Client } = createRequire(join(homedir(), '.rdx-dbtool/db.mjs'))('pg')

const DAYS = 7

const fmtMonth = (ym: string) => {
  const [y, m] = ym.split('-').map(Number)
  const s = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('pt-BR', { month: 'short', year: 'numeric', timeZone: 'UTC' })
  return s.charAt(0).toUpperCase() + s.slice(1).replace('.', '')
}
const fmtDay = (d: Date) => d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', timeZone: 'UTC' })

async function main() {
  const out = process.argv[2] ?? 'relatorio-executivo.html'
  const db = new Client({
    connectionString: readFileSync(join(homedir(), '.rdx-db-url'), 'utf8').trim(),
    ssl: { rejectUnauthorized: false },
  })
  await db.connect()

  const { rows: cards } = await db.query(`
    select c.*, c.sample_approved_at::text as sample_approved_at, c.order_confirmed_at::text as order_confirmed_at,
           c.delivery_date::text as delivery_date, c.arrived_at::text as arrived_at,
           c.created_at::text as created_at, c.shipped_at::text as shipped_at,
           jsonb_build_object('id', s.id, 'name', s.name, 'short_name', s.short_name) as supplier
      from cards c left join suppliers s on s.id = c.supplier_id
     where c.board = 'orders' and not c.archived`)

  const { rows: items } = await db.query(`
    select i.card_id, i.quantity, i.unit_price_usd::float8 as unit_price_usd,
           jsonb_build_object('sale_price_brl', p.sale_price_brl) as pricing
      from card_items i
      left join card_item_pricing p on p.item_id = i.id
     where i.card_id in (select id from cards where board = 'orders' and not archived)`)

  const { rows: funnel } = await db.query(`
    select board, status, count(*)::int as n from cards
     where board in ('quotes', 'samples') and not archived group by board, status`)

  const { rows: moves } = await db.query(`
    select new_value as status, count(*)::int as n from activity_logs
     where action = 'moved' and created_at > now() - make_interval(days => $1) and new_value is not null
     group by new_value order by 2 desc`, [DAYS])

  const { rows: [created] } = await db.query(`
    select count(*)::int as n from activity_logs
     where action = 'created' and created_at > now() - make_interval(days => $1)`, [DAYS])

  const { rows: [approvals] } = await db.query(`
    select
      count(*) filter (where r.created_at > now() - make_interval(days => $1))::int as sent,
      count(*) filter (where s.decision = 'approved' and s.signed_at > now() - make_interval(days => $1))::int as approved,
      count(*) filter (where s.decision = 'changes'  and s.signed_at > now() - make_interval(days => $1))::int as changes,
      count(*) filter (where r.signed_at is null and r.revoked_at is null and r.expires_at > now())::int as waiting
    from approval_requests r left join approval_signatures s on s.request_id = r.id`, [DAYS])

  const { rows: [pay] } = await db.query(`
    select coalesce(sum(amount_usd) filter (where paid_at is null), 0)::float8 as open_usd,
           min(due_date) filter (where paid_at is null) as next_due,
           count(*)::int as n
      from card_payments`)

  await db.end()

  const today = todayInSaoPaulo()
  const rows = sortRows(
    (cards as Card[]).map(c => buildRow(c, today)).filter((r): r is Row => !!r), false)

  const open = rows.filter(r => !r.arrived)
  const overdue = open.filter(r => r.totalLeft < 0)
  const missed = rows.filter(r => r.missedPromise && !r.shipping)
  const atSea = rows.filter(r => r.shipped && !r.arrived)
  const arrived = rows.filter(r => r.arrived)
  const onTarget = arrived.filter(r => logisticsOutcome(r.card)?.onTarget).length

  const thisMonthKey = today.toISOString().slice(0, 7)
  const nextMonthKey = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1)).toISOString().slice(0, 7)
  const monthOf = (r: Row) => (r.arrivedAt ?? r.arrival).toISOString().slice(0, 7)

  const arrivals = arrivalsByMonth(cards as Card[], items as OrderItemRow[], 'all', 6)
  const months = arrivals.months.map(m => ({
    month: fmtMonth(m.key),
    orders: m.total.orders,
    pieces: m.total.pieces,
    purchaseUsd: m.total.purchaseUsd,
    saleBrl: m.total.saleBrl,
  }))

  const landingThis = open.filter(r => monthOf(r) === thisMonthKey)
  const landingNext = open.filter(r => monthOf(r) === nextMonthKey)
  const valueInFlight = arrivals.total.purchaseUsd

  // Só entra aqui o que pede decisão: estourou o prazo, ou o fornecedor já
  // prometeu além do dia 60. Uma lista de tudo não é um relatório executivo.
  const ATTENTION_MAX = 12
  const allAttention: ExecAttention[] = [
    ...overdue.map(r => ({
      client: r.card.client_name || r.card.title || '—',
      reference: r.card.ref_number ?? '—',
      supplier: supplierNameOf(r.card),
      status: r.card.status,
      days: `${Math.abs(r.totalLeft)} dias em atraso`,
      why: r.delivery ? 'passou da chegada prevista' : `passou do plano de ${ORDER_LEG_DAYS * 2} dias`,
    })),
    ...missed.filter(r => r.totalLeft >= 0).map(r => ({
      client: r.card.client_name || r.card.title || '—',
      reference: r.card.ref_number ?? '—',
      supplier: supplierNameOf(r.card),
      status: r.card.status,
      days: `${daysBetween(r.plannedReady, r.delivery!)} dias além do plano`,
      why: `fornecedor prometeu depois do dia ${ORDER_LEG_DAYS}`,
    })),
  ]

  // Pior primeiro, e a cauda vira uma linha: dezessete linhas de "1 dia além
  // do plano" enterram os dois casos que realmente pedem decisão.
  const severity = (a: ExecAttention) => Number(a.days.match(/\d+/)?.[0] ?? 0) + (a.days.includes('atraso') ? 1000 : 0)
  allAttention.sort((a, b) => severity(b) - severity(a))
  const attention = allAttention.slice(0, ATTENTION_MAX)
  const attentionHidden = Math.max(allAttention.length - attention.length, 0)

  const count = (board: string, status: string) =>
    funnel.find((f: any) => f.board === board && f.status === status)?.n ?? 0

  const movedLabels: Record<string, string> = {
    'Placed': 'pedidos colocados',
    'In Production': 'entraram em produção',
    'Ready to Ship': 'prontos para embarque',
    'Shipped': 'embarcados',
    'Arrived': 'chegaram no Brasil',
    'PI Requested': 'proformas pedidas',
    'PI Approved': 'proformas aprovadas',
    'Approved': 'amostras aprovadas',
    'Confirmed': 'cotações confirmadas',
    'Quoted': 'cotações respondidas',
  }
  const moved = [
    ...(created.n > 0 ? [{ label: 'peças novas no hub', count: created.n }] : []),
    ...moves
      .filter((m: any) => movedLabels[m.status])
      .map((m: any) => ({ label: movedLabels[m.status], count: m.n })),
  ]

  const until = today
  const since = new Date(until.getTime() - DAYS * 86_400_000)

  const report: ExecReport = {
    periodLabel: `semana de ${fmtDay(since)} a ${fmtDay(until)}`,
    generatedAt: new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo', day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
    }).format(new Date()) + ' (Brasília)',
    kpis: [
      { label: 'Pedidos em andamento', value: String(open.length), hint: `${arrived.length} já chegaram` },
      { label: 'Valor em trânsito', value: 'US$ ' + Math.round(valueInFlight).toLocaleString('pt-BR'),
        hint: 'compra, tudo que ainda não chegou' },
      { label: 'Chegam este mês', value: String(landingThis.length), hint: fmtMonth(thisMonthKey) },
      { label: 'Chegam no próximo', value: String(landingNext.length), hint: fmtMonth(nextMonthKey) },
      { label: 'Atrasados', value: String(overdue.length),
        tone: overdue.length ? 'late' : 'plain', hint: 'passaram da data prevista' },
      { label: `Fornecedor além do dia ${ORDER_LEG_DAYS}`, value: String(missed.length),
        tone: missed.length ? 'late' : 'plain', hint: 'já avisaram que vão atrasar' },
      { label: 'Embarcados', value: String(atSea.length), hint: 'no mar, a caminho' },
      { label: 'Chegaram na meta', value: arrived.length ? `${onTarget}/${arrived.length}` : '—',
        tone: arrived.length && onTarget === arrived.length ? 'ok' : 'plain',
        hint: `meta de ${50} dias` },
    ],
    months,
    moved,
    attention,
    attentionHidden,
    funnel: {
      quotes: [
        { label: 'Aguardando cotação', count: count('quotes', 'Requested') },
        { label: 'Cotadas, sem resposta', count: count('quotes', 'Quoted') },
        { label: 'Confirmadas', count: count('quotes', 'Confirmed'), note: 'viram amostra ou pedido' },
        { label: 'Declinadas', count: count('quotes', 'Declined') },
      ],
      samples: [
        { label: 'Em preparação', count: count('samples', 'In Preparation') },
        { label: 'Em revisão pela Redantex', count: count('samples', 'Under RDX Revision') },
        { label: 'Em revisão pelo fornecedor', count: count('samples', 'Under DEQI Revision') },
        { label: 'Aprovadas', count: count('samples', 'Approved'), note: 'prontas para virar pedido' },
      ],
    },
    clientApprovals: {
      sent: approvals.sent, approved: approvals.approved,
      changes: approvals.changes, waiting: approvals.waiting,
    },
    // A seção financeira só existe quando há pagamento registrado; um bloco
    // zerado faria parecer que ninguém deve nada, e não é isso que ele diz.
    payments: pay.n > 0 ? {
      dueLabel: 'parcelas em aberto',
      openUsd: pay.open_usd,
      nextDue: pay.next_due ? new Date(pay.next_due).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : undefined,
    } : undefined,
    logoDataUrl: 'data:image/webp;base64,' + readFileSync('public/logo.webp').toString('base64'),
  }

  writeFileSync(out, executiveReportHtml(report))
  console.log(`relatório escrito em ${out}`)
  console.log(`  ${open.length} pedidos em andamento · ${overdue.length} atrasados · ${missed.length} além do dia ${ORDER_LEG_DAYS}`)
  console.log(`  ${months.length} meses de chegada · ${attention.length} linhas em "precisa de decisão"`)
}

main()
