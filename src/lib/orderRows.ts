import { orderSchedule } from './utils'
import { Card, isRdxLeg } from '../types'

/**
 * Um pedido como uma linha na régua do tempo.
 *
 * Saiu de OrdersGantt.tsx em 19/set para que o relatório em PDF desenhe as
 * mesmas linhas, na mesma ordem e na mesma janela que a tela — e não uma
 * segunda leitura da régua, que é como dois pedidos já caíram do gráfico.
 * Nada aqui é React: só datas, contas e ordenação.
 */

export const DAY = 86_400_000

export function calendarDay(ymd?: string): Date | null {
  if (!ymd) return null
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number)
  if (!y || !m || !d) return null
  return new Date(Date.UTC(y, m - 1, d))
}

// Um instante vira o dia em que ele caiu em São Paulo. `slice(0,10)` daria o
// dia em UTC, e um card criado às 22h de Brasília nasceria "amanhã".
export function saoPauloDay(iso?: string | null): Date | null {
  if (!iso) return null
  try {
    return calendarDay(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' })
      .format(new Date(iso)))
  } catch { return null }
}

export function todayInSaoPaulo(): Date {
  return calendarDay(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date()))!
}

export function addDays(date: Date, days: number) {
  return new Date(date.getTime() + days * DAY)
}

export function daysBetween(from: Date, to: Date) {
  return Math.round((to.getTime() - from.getTime()) / DAY)
}

// ORD-2026-10014 → 10014, keeping any -R2 that marks a repeat run.
export function shortRef(ref: string) {
  return ref.replace(/^[A-Z]{3}-\d{4}-/, '')
}

export function shortDate(date: Date) {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

/**
 * A janela em que a arte esteve com o cliente, da primeira enviada à última
 * assinatura. Vem de `approval_requests`, que só a Redantex lê.
 */
export interface ArtApproval {
  /** ISO da primeira aprovação enviada. */
  sent: string
  /** ISO da última assinatura. */
  signed: string
  /** Quantas vezes foi enviada: mais de uma significa que a arte voltou. */
  rounds: number
}

export type ArtMap = Map<string, ArtApproval>

export interface Row {
  card: Card
  /** Quando a peça entrou em amostra. Null quando nunca foi uma. */
  sampleStart: Date | null
  sampleDays: number | null
  /**
   * A espera da arte. Null é "não sabemos", nunca "zero dias": o link de
   * aprovação é de setembro de 2026, e o que foi aprovado por WhatsApp antes
   * dele não deixou registro em lugar nenhum.
   */
  artStart: Date | null
  artEnd: Date | null
  artDays: number | null
  artRounds: number
  confirmed: Date
  /** Onde a perna do fornecedor termina: a data que ele deu, ou o dia 60 do plano. */
  handover: Date
  /** Onde a mercadoria chega: data dele + 50, ou o dia 120 do plano. */
  arrival: Date
  /** O dia 60 do plano, sempre — é contra ele que a data do fornecedor é julgada. */
  plannedReady: Date
  forecast: boolean   // a chegada é previsão (data do fornecedor + 50) e não plano
  /**
   * Qual das três réguas respondeu a chegada: a ETA do despachante, a
   * previsão a partir da data do fornecedor, ou o plano de 120 dias. Só a
   * primeira é medida; as outras duas são conta — e o hub nunca deve deixar
   * uma conta se passar por fato.
   */
  arrivalKind: 'eta' | 'forecast' | 'plan'
  /** Já embarcou e ninguém informou a ETA: a chegada ainda é chute. */
  etaMissing: boolean
  delivery: Date | null
  arrivedAt: Date | null
  shipping: boolean
  shipped: boolean
  arrived: boolean
  totalLeft: number
  deqiLeft: number
  missedPromise: boolean
}

export function buildRow(card: Card, today: Date, art?: ArtMap): Row | null {
  // Shared with the card panel on purpose. This used to read order_confirmed_at
  // directly, which is only stamped at PI Approved — so an order still waiting
  // on its proforma had no bar at all, however real it was.
  //
  // The rule is also the supplier's, not the hub's: DEQI counts from the sample
  // approval, Sconcept from the proforma. Reading the clock here rather than
  // assuming one is the same mistake this comment already describes, one level up.
  // Desde 14/set a régua tem duas leituras — plano (60 + 60) e previsão
  // (data do fornecedor + 50) — e as duas saem de orderSchedule. Somar os
  // dias aqui de novo seria a terceira cópia da regra, e a que ninguém testa.
  const sched = orderSchedule(card)
  const confirmed = sched ? calendarDay(sched.anchor.date) : null
  if (!sched || !confirmed) return null
  const anchor = sched.anchor

  const handover = calendarDay(sched.ready)!
  const arrival = calendarDay(sched.arrival)!
  const plannedReady = calendarDay(sched.plannedReady)!
  const delivery = calendarDay(card.delivery_date)
  const arrivedAt = calendarDay(card.arrived_at ?? undefined)
  const arrived = card.status === 'Arrived'
  const shipping = isRdxLeg(card.status)

  // A fase de amostra só existe se o relógio estiver ancorado numa aprovação de
  // amostra. Ancorado na proforma, não houve amostra a desenhar — e inventar
  // uma faixa a partir da criação do card seria desenhar outra coisa.
  const bornOn = anchor.kind === 'sample' ? saoPauloDay(card.created_at) : null
  const sampleStart = bornOn && bornOn < confirmed ? bornOn : null

  // A arte é lida como dia de calendário em São Paulo, como tudo que vira
  // barra aqui: `approval_requests` guarda instantes, e um link enviado às 22h
  // de Brasília nasceria amanhã se fosse cortado em UTC.
  const janela = art?.get(card.id)
  const artStart = saoPauloDay(janela?.sent)
  const artEnd = saoPauloDay(janela?.signed)

  return {
    card,
    sampleStart,
    sampleDays: sampleStart ? daysBetween(sampleStart, confirmed) : null,
    artStart,
    artEnd,
    artDays: artStart && artEnd ? daysBetween(artStart, artEnd) : null,
    artRounds: janela?.rounds ?? 0,
    confirmed, handover, arrival, plannedReady, delivery, arrivedAt, shipping,
    forecast: sched.arrivalKind === 'forecast',
    arrivalKind: sched.arrivalKind,
    // Só a partir de `Shipped`: em `Ready to Ship` a carga ainda não saiu e
    // não há ETA a cobrar de ninguém. Quem lê isto é a Redantex — para um
    // login de fornecedor o campo vem sempre verdadeiro, porque
    // `card_shipping` não chega até ele, e por isso a tela dele não o mostra.
    etaMissing: card.status === 'Shipped' && sched.arrivalKind !== 'eta',
    shipped: card.status === 'Shipped' || arrived,
    arrived,
    // Chegou: a barra não corre mais. O que sobra é o resultado, não a espera.
    totalLeft: arrived && arrivedAt ? daysBetween(arrivedAt, arrival) : daysBetween(today, arrival),
    deqiLeft: daysBetween(today, handover),
    // The supplier has already told us it will miss the 60 days — visible
    // before it slips. Judged against the PLAN's day 60, never against its own
    // date: otherwise a supplier who slips moves the ruler and is never late.
    missedPromise: !!delivery && delivery > plannedReady,
  }
}

/** Most urgent first; anything already shipped sinks to the bottom. */
export function sortRows(rows: Row[], deqiOnly: boolean): Row[] {
  return [...rows].sort((a, b) => {
    const aDone = deqiOnly ? a.shipping : a.shipped
    const bDone = deqiOnly ? b.shipping : b.shipped
    if (aDone !== bDone) return aDone ? 1 : -1
    return deqiOnly ? a.deqiLeft - b.deqiLeft : a.totalLeft - b.totalLeft
  })
}

export interface MonthGroup {
  /** `YYYY-MM`. */
  key: string
  /** `December 2026` — inglês, como todo o resto do hub. */
  label: string
  rows: Row[]
}

/**
 * Os pedidos em blocos, pelo mês em que a coisa acontece.
 *
 * Para a Redantex o mês é o da chegada ao Brasil; para o fornecedor é o mês
 * em que ele tem de estar pronto, porque a perna até o Brasil não é dele e
 * ele nem a vê. Agrupar pela chegada na tela dele seria agrupar por uma data
 * que ele não conhece.
 *
 * Mês vazio no meio não vira bloco. Na aba Sales os meses magros ficam, e
 * fazem falta: lá eles são colunas lado a lado e o vazio é a comparação. Aqui
 * seriam um título com nada embaixo, que numa lista vertical se lê como
 * defeito.
 *
 * A ordem dentro do bloco é a de `sortRows` — mais urgente primeiro — e não se
 * recalcula aqui.
 */
export function monthGroups(rows: Row[], deqiOnly: boolean): MonthGroup[] {
  const mes = (r: Row) => {
    const dia = deqiOnly ? r.handover : (r.arrivedAt ?? r.arrival)
    return dia.toISOString().slice(0, 7)
  }

  const by = new Map<string, Row[]>()
  for (const r of rows) {
    const k = mes(r)
    by.set(k, [...(by.get(k) ?? []), r])
  }

  return [...by.keys()].sort().map(key => ({
    key,
    label: new Date(`${key}-01T00:00:00Z`)
      .toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    rows: by.get(key)!,
  }))
}

export interface TimeWindow {
  start: Date
  end: Date
  months: Date[]
  /** Onde uma data cai na janela, em % da largura. */
  pct: (date: Date) => number
}

/** The window spans every bar on screen, padded to whole months. */
export function timeWindow(rows: Row[], today: Date, deqiOnly: boolean): TimeWindow {
  // A arte entra na conta da borda esquerda. Num pedido ancorado na proforma
  // não há faixa de amostra, e a aprovação costuma ser anterior à confirmação
  // — sem isto, a perna azul cairia fora da janela e seria cortada.
  const starts = rows.map(r => Math.min(
    (r.sampleStart ?? r.confirmed).getTime(),
    r.artStart ? r.artStart.getTime() : Infinity,
  ))
  // Delivery dates count toward the range: a date the supplier commits to
  // beyond day 120 is the one most worth seeing, and it would fall off the
  // right edge.
  const finish = (r: Row) => (deqiOnly ? r.handover : r.arrival).getTime()
  const ends = rows.flatMap(r => r.delivery ? [finish(r), r.delivery.getTime()] : [finish(r)])
  const min = new Date(Math.min(today.getTime(), ...(starts.length ? starts : [today.getTime()])))
  const max = new Date(Math.max(today.getTime(), ...(ends.length ? ends : [addDays(today, 120).getTime()])))

  const start = new Date(Date.UTC(min.getUTCFullYear(), min.getUTCMonth(), 1))
  const end = new Date(Date.UTC(max.getUTCFullYear(), max.getUTCMonth() + 1, 1))

  const months: Date[] = []
  let cur = new Date(start)
  while (cur < end) {
    months.push(new Date(cur))
    cur = new Date(Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth() + 1, 1))
  }
  const pct = (date: Date) => ((date.getTime() - start.getTime()) / (end.getTime() - start.getTime())) * 100
  return { start, end, months, pct }
}
