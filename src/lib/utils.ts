import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { format, formatDistanceToNow, isAfter, parseISO } from 'date-fns'
import { isRdxLeg, shipmentOf, type CardShipping } from '../types'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function formatDate(date: string | null | undefined): string {
  if (!date) return '—'
  try {
    return format(parseISO(date), 'MMM d, yyyy')
  } catch {
    return '—'
  }
}

// Timestamps are pinned to São Paulo rather than the viewer's clock: Redantex
// and the supplier are ten-plus hours apart, and the same event rendering as
// two different times is how people end up arguing about when something landed.
const SAO_PAULO = 'America/Sao_Paulo'

export function formatDateTime(date: string | null | undefined): string {
  if (!date) return '—'
  try {
    const at = parseISO(date)
    const day = new Intl.DateTimeFormat('en-US', {
      timeZone: SAO_PAULO, month: 'short', day: 'numeric', year: 'numeric',
    }).format(at)
    const time = new Intl.DateTimeFormat('en-US', {
      timeZone: SAO_PAULO, hour: 'numeric', minute: '2-digit',
    }).format(at)
    return `${day} • ${time} BRT`
  } catch {
    return '—'
  }
}

// The history tab used to lead with "7 days ago", which answers "how long"
// but not "which day" — and a card reopened after a week is exactly when
// someone needs the actual date, not a countdown from now. Weekday first,
// because "created Monday" reads before "created Aug 25" does.
export function formatWeekdayDateTime(date: string | null | undefined): string {
  if (!date) return '—'
  try {
    const at = parseISO(date)
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone: SAO_PAULO, weekday: 'long' }).format(at)
    const day = new Intl.DateTimeFormat('en-US', {
      timeZone: SAO_PAULO, month: 'short', day: 'numeric', year: 'numeric',
    }).format(at)
    const time = new Intl.DateTimeFormat('en-US', {
      timeZone: SAO_PAULO, hour: 'numeric', minute: '2-digit',
    }).format(at)
    return `${weekday}, ${day} • ${time} BRT`
  } catch {
    return '—'
  }
}

export function formatRelative(date: string | null | undefined): string {
  if (!date) return '—'
  try {
    return formatDistanceToNow(parseISO(date), { addSuffix: true })
  } catch {
    return '—'
  }
}

// An order runs on two consecutive 60-day legs from the day the sample was
// approved: DEQI has 60 days to have it ready, then Redantex has 60 to land it
// in Brazil. 120 days, counted from that approval and from nothing else. That
// is the PLAN — what is promised before the supplier has said anything.
export const ORDER_LEG_DAYS = 60

// Once the supplier names the day the goods are ready, the shipping leg is
// measured from THAT day, and the target is 50 — Redantex's own logistics
// meta, set by Doani on 14 Sep 2026. The 60 above stays for the plan; this is
// what the forecast and the scorecard use. Two numbers on purpose: one
// measures the supplier against the plan, the other measures Redantex against
// the supplier's date. Folding them into one would lose one of the two.
export const LOGISTICS_TARGET_DAYS = 50

/**
 * A supplier's delivery rule.
 *
 * Both suppliers happen to run 60 + 60, but they start counting from different
 * events: DEQI from the day the sample was approved, Sconcept from the day the
 * proforma was approved — Sconcept quotes far more than it samples, so a sample
 * approval is not the moment anything is committed to.
 *
 * This stays in code rather than in the suppliers table, for the reason
 * migration 026 gave and 031 repeats: the rule has already changed three times
 * in one day, and a stored copy keeps answering with the dead version. It is
 * also the only version check-delivery-schedule.ts can reach.
 */
export interface SupplierClock {
  /** Which stamp starts the count. */
  anchor: 'sample' | 'proforma'
  /** Days for the supplier to have the goods ready. */
  productionDays: number
  /** Days from their hands to Brazil. */
  shippingDays: number
}

export const SUPPLIER_CLOCKS: Record<string, SupplierClock> = {
  DEQI: { anchor: 'sample', productionDays: ORDER_LEG_DAYS, shippingDays: ORDER_LEG_DAYS },
  Sconcept: { anchor: 'proforma', productionDays: ORDER_LEG_DAYS, shippingDays: ORDER_LEG_DAYS },
}

export const DEFAULT_CLOCK: SupplierClock = SUPPLIER_CLOCKS.DEQI

/**
 * A supplier's colour.
 *
 * Deliberately outside the status palette. Status colour is semantic here —
 * neutral, amber, green, and red for trouble — so a supplier painted green
 * would read as "done" on a board where green already means exactly that.
 * Blue and violet are unspoken for.
 */
export interface SupplierAccent {
  dot: string
  chip: string
  bar: string
  /** Borda esquerda de uma linha do Gantt — a identidade do fornecedor sem o nome. */
  edge: string
  stroke: string
}

const SUPPLIER_ACCENTS: Record<string, SupplierAccent> = {
  DEQI: {
    dot: 'bg-sky-600',
    chip: 'bg-sky-50 text-sky-700 border-sky-200',
    bar: 'bg-sky-500',
    edge: 'border-l-sky-500',
    stroke: '#0284c7',
  },
  Sconcept: {
    dot: 'bg-violet-600',
    chip: 'bg-violet-50 text-violet-700 border-violet-200',
    bar: 'bg-violet-500',
    edge: 'border-l-violet-500',
    stroke: '#7c3aed',
  },
  // Os dois brasileiros, 17 dez 2026. Escolhidos por medida e não por gosto:
  // a família do status come verde, âmbar, vermelho e o neutro, e do que
  // sobra quase tudo cai em cima do azul da DEQI ou do violeta da Sconcept.
  // Ciano fica a 5,6 do azul e fúcsia a 14,0 do violeta, num piso de 15 —
  // seriam dois pares, não quatro cores. Rosa e índigo escuro são os dois
  // mais distantes que restam: nenhum par abaixo de 21,9.
  DJ: {
    dot: 'bg-pink-600',
    chip: 'bg-pink-50 text-pink-700 border-pink-200',
    bar: 'bg-pink-500',
    edge: 'border-l-pink-500',
    stroke: '#db2777',
  },
  Noma: {
    dot: 'bg-indigo-900',
    chip: 'bg-indigo-50 text-indigo-800 border-indigo-200',
    bar: 'bg-indigo-800',
    edge: 'border-l-indigo-800',
    stroke: '#312e81',
  },
}

const UNKNOWN_ACCENT: SupplierAccent = {
  dot: 'bg-slate-400',
  chip: 'bg-slate-50 text-slate-600 border-slate-200',
  bar: 'bg-slate-400',
  edge: 'border-l-slate-300',
  stroke: '#94a3b8',
}

/**
 * As cores de quem veio depois dos dois primeiros.
 *
 * O cinza acima é "card sem fornecedor", e precisa continuar significando só
 * isso: desde que fornecedor pode ser criado pelo Settings, um quinto
 * cadastrado sem cor cairia no cinza e ficaria indistinguível de um card sem
 * fornecedor nenhum.
 *
 * Isto é rede, não escolha. As quatro cores de verdade estão nomeadas acima,
 * porque com a paleta de status fora do jogo sobra pouca coisa e a distância
 * entre elas precisa ser medida uma a uma — `check-supplier-admin.ts` recusa
 * qualquer par abaixo de 15. Ao cadastrar o quinto fornecedor, nomeie a cor
 * dele lá em cima e rode o teste; estas três são só para ele não nascer
 * cinza no intervalo, e duas delas encostam no azul e no violeta.
 */
const EXTRA_ACCENTS: SupplierAccent[] = [
  {
    dot: 'bg-teal-700',
    chip: 'bg-teal-50 text-teal-800 border-teal-200',
    bar: 'bg-teal-600',
    edge: 'border-l-teal-600',
    stroke: '#0f766e',
  },
  {
    dot: 'bg-fuchsia-900',
    chip: 'bg-fuchsia-50 text-fuchsia-800 border-fuchsia-200',
    bar: 'bg-fuchsia-800',
    edge: 'border-l-fuchsia-800',
    stroke: '#701a75',
  },
  {
    dot: 'bg-sky-900',
    chip: 'bg-sky-50 text-sky-900 border-sky-200',
    bar: 'bg-sky-800',
    edge: 'border-l-sky-800',
    stroke: '#0c4a6e',
  },
]

/**
 * A cor sai do nome, não da ordem da lista: ordenar por nome curto, ligar e
 * desligar ou cadastrar um terceiro não pode repintar quem já estava lá — é a
 * mesma razão pela qual a cor segue a entidade e nunca o posto dela.
 */
function extraAccent(shortName: string): SupplierAccent {
  let soma = 0
  for (const ch of shortName.toLowerCase()) soma += ch.charCodeAt(0)
  return EXTRA_ACCENTS[soma % EXTRA_ACCENTS.length]
}

export function supplierAccent(shortName?: string | null): SupplierAccent {
  if (!shortName) return UNKNOWN_ACCENT
  return SUPPLIER_ACCENTS[shortName] ?? extraAccent(shortName)
}

/** An unknown supplier reads as DEQI, which is what every card meant before 031. */
export function supplierClock(shortName?: string | null): SupplierClock {
  if (!shortName) return DEFAULT_CLOCK
  return SUPPLIER_CLOCKS[shortName] ?? DEFAULT_CLOCK
}

/** The short name to read a card's rule from, wherever the card came from. */
export function supplierNameOf(card: { supplier?: { short_name?: string } | null }): string | undefined {
  return card.supplier?.short_name
}

export function clockFor(card: { supplier?: { short_name?: string } | null }): SupplierClock {
  return supplierClock(supplierNameOf(card))
}

const MS_PER_DAY = 86_400_000

// 'YYYY-MM-DD' -> a UTC midnight instant. Day counts are done on plain calendar
// days so the number never changes with the reader's clock.
function calendarDay(ymd: string): Date | null {
  const [y, m, d] = ymd.split('-').map(Number)
  if (!y || !m || !d) return null
  return new Date(Date.UTC(y, m - 1, d))
}

function todayInSaoPaulo(): Date {
  // en-CA formats as YYYY-MM-DD.
  return calendarDay(new Intl.DateTimeFormat('en-CA', { timeZone: SAO_PAULO }).format(new Date()))!
}

// Samples get two business days per stage. Weekends are excluded; holidays
// are not, so this over-reports around Chinese New Year and Carnival until a
// holiday calendar per side exists.
export const SAMPLE_SLA_DAYS = 2

const SLA_STAGES = ['Requested', 'In Preparation', 'Under RDX Revision', 'Under DEQI Revision']

export interface SlaState {
  used: number
  limit: number
  state: 'ok' | 'due' | 'breached'
}

function businessDaysSince(iso: string): number {
  const start = calendarDay(
    new Intl.DateTimeFormat('en-CA', { timeZone: SAO_PAULO }).format(parseISO(iso)))
  if (!start) return 0
  const today = todayInSaoPaulo()

  let days = 0
  for (let d = start.getTime(); d < today.getTime(); d += MS_PER_DAY) {
    const dow = new Date(d).getUTCDay()
    if (dow !== 0 && dow !== 6) days++
  }
  return days
}

// Null where the clock does not apply: other boards, and the terminal
// statuses, where a card is finished rather than late.
export function sampleSla(card: {
  board?: string
  status?: string
  status_since?: string
}): SlaState | null {
  if (card.board !== 'samples' || !card.status || !card.status_since) return null
  if (!SLA_STAGES.includes(card.status)) return null

  const used = businessDaysSince(card.status_since)
  return {
    used,
    limit: SAMPLE_SLA_DAYS,
    state: used > SAMPLE_SLA_DAYS ? 'breached' : used === SAMPLE_SLA_DAYS ? 'due' : 'ok',
  }
}

export interface CardAge {
  days: number
  done: boolean   // shipped — the count is final
}

// A card keeps its creation date through promotion, so this is the whole
// journey from the day it was opened to the day it shipped, not the age of the
// current stage. Counted in São Paulo calendar days.
export function cardAge(createdAt?: string, shippedAt?: string | null): CardAge | null {
  if (!createdAt) return null
  const sp = (iso: string) =>
    calendarDay(new Intl.DateTimeFormat('en-CA', { timeZone: SAO_PAULO }).format(parseISO(iso)))

  const start = sp(createdAt)
  const end = shippedAt ? sp(shippedAt) : todayInSaoPaulo()
  if (!start || !end) return null

  return {
    days: Math.max(0, Math.round((end.getTime() - start.getTime()) / MS_PER_DAY)),
    done: !!shippedAt,
  }
}

export interface LegClock {
  daysLeft: number   // negative once the leg is blown
  target: string     // 'YYYY-MM-DD'
  started: boolean
  done: boolean
  /** How long this leg is meant to take: 60 on the plan, 50 once the supplier named a date. */
  windowDays: number
}

export interface OrderClock {
  activeLeg: 'deqi' | 'rdx'
  // Which date the count starts from. 'sample' is the real one; 'confirmation'
  // is the fallback for a card that reached Orders without ever being a sample.
  anchor: 'sample' | 'confirmation'
  anchorDate: string
  total: { daysLeft: number; target: string }
  deqi: LegClock
  rdx: LegClock
}

export interface DeliveryAnchor {
  date: string                        // 'YYYY-MM-DD'
  kind: 'sample' | 'confirmation'
}

/**
 * The day an order's 120 starts counting from.
 *
 * Which stamp leads depends on the supplier. For DEQI the sample approval is
 * the promise made to the client, so it wins, and a quote promoted straight to
 * Orders falls back to the stamp left at PI Approved. Sconcept counts from the
 * proforma instead, and only falls back to a sample if one happens to exist.
 *
 * Either way the fallback is never silent: `kind` reports which stamp was
 * actually used, and the panel prints it.
 *
 * Every view of the schedule must call this. The card panel and the Gantt each
 * had their own copy of the rule once, and the Gantt was still demanding
 * order_confirmed_at after the panel had moved on — so two live orders sitting
 * in PI Requested simply vanished from the chart.
 */
export function deliveryAnchor(
  card: {
    sample_approved_at?: string | null
    order_confirmed_at?: string | null
  },
  clock: SupplierClock = DEFAULT_CLOCK
): DeliveryAnchor | null {
  const sample = card.sample_approved_at
  const proforma = card.order_confirmed_at

  if (clock.anchor === 'proforma') {
    if (proforma) return { date: proforma, kind: 'confirmation' }
    if (sample) return { date: sample, kind: 'sample' }
    return null
  }

  if (sample) return { date: sample, kind: 'sample' }
  if (proforma) return { date: proforma, kind: 'confirmation' }
  return null
}

export interface OrderSchedule {
  anchor: DeliveryAnchor
  /** Day 60 of the plan. The supplier's own date is judged against this. */
  plannedReady: string
  /** Day the goods are ready: the supplier's date when given, else the plan's day 60. */
  ready: string
  readyKind: 'supplier' | 'plan'
  /**
   * Day the goods land. Three rulers, each outranking the one below:
   * the forwarder's ETA, the supplier's date + 50, the plan's day 120.
   */
  arrival: string
  arrivalKind: 'eta' | 'forecast' | 'plan'
  /** Length of the shipping window in days — 50 on a forecast, 60 on the plan. */
  shippingDays: number
  /** When the goods actually landed, if they have. */
  arrivedAt: string | null
}

/**
 * The whole schedule of an order, from one function.
 *
 * Two rules live here and both matter:
 *
 *   plan      anchor → +60 ready → +60 landed        (nothing from the supplier yet)
 *   forecast  anchor → supplier's date → +50 landed  (the supplier named a day)
 *   eta       anchor → supplier's date → the ETA     (the cargo has a ship)
 *
 * Each ruler outranks the one above it, and the ETA is the only one that is a
 * measurement rather than a promise — the other two are arithmetic. Those 50
 * days are 50 of the 120, and until migration 070 the hub answered that whole
 * stretch with a target and sent the number to the client.
 *
 * The ETA lives in `card_shipping`, which only Redantex can read, so it is
 * absent on a supplier login and this branch simply never fires for them. The
 * shipping leg stays withheld without a single line of UI remembering to hide it.
 *
 * The forecast does NOT replace the plan's day 60 — `plannedReady` is kept so
 * the supplier's date can still be measured against it. Otherwise a supplier
 * who slips just moves the whole ruler with them and is never late.
 *
 * Doani chose to keep the 120-day plan as the fallback rather than 60 + 50:
 * until the supplier speaks, the promise made to the client stands as it was.
 *
 * The Gantt, the arrivals panel, the card panel and the export all read this.
 * Each of them computing "+120" on its own is how two live orders once fell
 * off the chart while the card panel still showed them.
 */
export function orderSchedule(
  card: {
    sample_approved_at?: string | null
    order_confirmed_at?: string | null
    delivery_date?: string | null
    arrived_at?: string | null
    shipping?: CardShipping | CardShipping[] | null
    supplier?: { short_name?: string } | null
  },
  clock: SupplierClock = clockFor(card)
): OrderSchedule | null {
  const anchor = deliveryAnchor(card, clock)
  if (!anchor) return null
  const start = calendarDay(anchor.date)
  if (!start) return null

  const at = (from: Date, days: number) =>
    new Date(from.getTime() + days * MS_PER_DAY).toISOString().slice(0, 10)

  const plannedReady = at(start, clock.productionDays)
  const supplierDay = card.delivery_date ? calendarDay(card.delivery_date) : null

  // A ETA do despachante manda em tudo.
  //
  // Entre embarcar e chegar são 50 dos 120 dias, e sem ela o hub respondia
  // esse trecho inteiro com uma meta — "data do fornecedor + 50" — que é
  // promessa, não medida. Assim que a carga tem navio, existe um dia de
  // verdade, e ele vale mais que qualquer conta daqui.
  //
  // Vem vazia para um login de fornecedor, porque `card_shipping` é só da
  // Redantex. Então este ramo simplesmente não acontece na tela deles, sem
  // nenhuma condição escrita sobre papel — é o banco decidindo.
  //
  // Como nos outros degraus, o de cima não apaga o de baixo: `plannedReady`
  // continua sendo o dia 60 do plano, senão quem atrasa move a própria régua.
  const eta = shipmentOf(card)?.eta ?? null
  if (eta) {
    const backfilled = !!supplierDay && supplierDay.getTime() < start.getTime()
    return {
      anchor,
      plannedReady: backfilled ? card.delivery_date! : plannedReady,
      ready: card.delivery_date ?? plannedReady,
      readyKind: card.delivery_date ? 'supplier' : 'plan',
      arrival: eta.slice(0, 10), arrivalKind: 'eta',
      shippingDays: LOGISTICS_TARGET_DAYS,
      arrivedAt: card.arrived_at ?? null,
    }
  }

  if (supplierDay) {
    // Pedido antigo inserido hoje: o carimbo da âncora é de hoje, mas o
    // fornecedor já tinha dado uma data — anterior. Não há plano a comparar;
    // o dia 60 "do plano" seria hoje + 60, e a barra de produção teria largura
    // negativa. A perna do fornecedor colapsa na data dele e o julgamento de
    // atraso não se aplica. A previsão de chegada (data + 50) continua certa.
    const backfilled = supplierDay.getTime() < start.getTime()
    return {
      anchor, plannedReady: backfilled ? card.delivery_date! : plannedReady,
      ready: card.delivery_date!, readyKind: 'supplier',
      arrival: at(supplierDay, LOGISTICS_TARGET_DAYS), arrivalKind: 'forecast',
      shippingDays: LOGISTICS_TARGET_DAYS,
      arrivedAt: card.arrived_at ?? null,
    }
  }
  return {
    anchor, plannedReady,
    ready: plannedReady, readyKind: 'plan',
    arrival: at(start, clock.productionDays + clock.shippingDays), arrivalKind: 'plan',
    shippingDays: clock.shippingDays,
    arrivedAt: card.arrived_at ?? null,
  }
}

export interface LogisticsOutcome {
  /** Calendar days from the supplier's ready date to the day it landed. */
  days: number
  onTarget: boolean
  /** Positive when over the 50-day target. */
  over: number
}

/**
 * How the shipping leg actually went — only once the goods have landed and
 * the supplier had named a ready date. Without both there is nothing to score.
 */
export function logisticsOutcome(card: {
  delivery_date?: string | null
  arrived_at?: string | null
}): LogisticsOutcome | null {
  const ready = card.delivery_date ? calendarDay(card.delivery_date) : null
  const landed = card.arrived_at ? calendarDay(card.arrived_at) : null
  if (!ready || !landed) return null
  const days = Math.round((landed.getTime() - ready.getTime()) / MS_PER_DAY)
  return { days, onTarget: days <= LOGISTICS_TARGET_DAYS, over: Math.max(0, days - LOGISTICS_TARGET_DAYS) }
}

export interface DeliverySlip {
  promised: string   // 'YYYY-MM-DD' — the first date DEQI gave
  current: string    // 'YYYY-MM-DD' — where it stands now
  days: number       // positive when it moved later, negative when it came in
  reason?: string
}

/**
 * How far a committed delivery date has moved, or null if it hasn't.
 *
 * Shared so the board card, the order panel and anything added later read the
 * same rule from one place — the Gantt and the card panel each keeping their
 * own copy of the delivery anchor is what silently dropped two live orders
 * off the chart.
 */
export function deliverySlip(card: {
  delivery_date?: string | null
  delivery_date_promised?: string | null
  delivery_date_change_reason?: string | null
}): DeliverySlip | null {
  const promised = card.delivery_date_promised
  const current = card.delivery_date
  if (!promised || !current || promised === current) return null
  const a = calendarDay(promised)
  const b = calendarDay(current)
  if (!a || !b) return null
  return {
    promised,
    current,
    days: Math.round((b.getTime() - a.getTime()) / MS_PER_DAY),
    reason: card.delivery_date_change_reason ?? undefined,
  }
}

export function orderClock(
  card: {
    sample_approved_at?: string | null
    order_confirmed_at?: string | null
    delivery_date?: string | null
    arrived_at?: string | null
    status?: string
    supplier?: { short_name?: string } | null
  },
  clock: SupplierClock = clockFor(card)
): OrderClock | null {
  const status = card.status ?? ''
  // Um cálculo só, partilhado com o Gantt e o painel de chegadas. Esta função
  // somava os 120 por conta própria; agora só traduz a régua em "dias que
  // faltam" para o painel do card.
  const sched = orderSchedule(card, clock)
  if (!sched) return null

  const today = todayInSaoPaulo().getTime()
  const daysUntil = (ymd: string) => {
    const d = calendarDay(ymd)!
    return Math.round((d.getTime() - today) / MS_PER_DAY)
  }

  // Status is the truth about which leg is running: goods that are ready have
  // left the factory's hands even if the calendar disagrees. A lista das
  // etapas mora em `types`, com a do Gantt — duas cópias é como uma etapa
  // nova entra numa tela e esquece a outra.
  const arrived = status === 'Arrived'
  const shipping = isRdxLeg(status)

  return {
    activeLeg: shipping ? 'rdx' : 'deqi',
    anchor: sched.anchor.kind,
    anchorDate: sched.anchor.date,
    total: { daysLeft: daysUntil(sched.arrival), target: sched.arrival },
    deqi: {
      daysLeft: daysUntil(sched.ready),
      target: sched.ready,
      started: true,
      done: shipping,
      windowDays: clock.productionDays,
    },
    rdx: {
      // Before the factory hands over, shipping has its full window untouched.
      daysLeft: shipping ? daysUntil(sched.arrival) : sched.shippingDays,
      target: sched.arrival,
      started: shipping,
      done: arrived,
      windowDays: sched.shippingDays,
    },
  }
}

// What the red "Overdue" flag actually measures. On an order that is the
// delivery date DEQI committed to; the deadline it inherited from the sample
// describes a milestone that has already passed and would flag every order.
export function dueDateFor(card: { board?: string; deadline?: string; delivery_date?: string }): string | undefined {
  return card.board === 'orders' ? card.delivery_date : card.deadline
}

export function isOverdue(deadline: string | null | undefined): boolean {
  if (!deadline) return false
  try {
    return !isAfter(parseISO(deadline), new Date())
  } catch {
    return false
  }
}

export function isDueSoon(deadline: string | null | undefined, days = 7): boolean {
  if (!deadline) return false
  try {
    const d = parseISO(deadline)
    const now = new Date()
    const soon = new Date(now.getTime() + days * 24 * 60 * 60 * 1000)
    return isAfter(d, now) && !isAfter(d, soon)
  } catch {
    return false
  }
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function formatCurrency(value: number | null | undefined): string {
  if (value == null) return '—'
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(value)
}

export function getInitials(name: string): string {
  return name
    .split(' ')
    .slice(0, 2)
    .map((n) => n[0])
    .join('')
    .toUpperCase()
}

export function slugify(text: string): string {
  return text.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '')
}

export function generateId(): string {
  return crypto.randomUUID()
}

export const LOGO_TECHNIQUES = [
  'UV Spot',
  'Hot Stamping',
  'Embossing',
  'Debossing',
  'Silk Print',
  'Laser Engraving',
  'Foil Print',
]

export const LOGO_POSITIONS = ['Inside', 'Outside', 'Inside lid', 'Bottom', 'All sides']

export const OUTSIDE_MATERIALS = [
  'Paper',
  'Velvet',
  'PU Leather',
  'Suede',
  'Linen',
  'Cotton',
  'Microfiber',
  'Satin',
  'Foam',
  'EVA',
  'Custom',
]

export const INSIDE_MATERIALS = OUTSIDE_MATERIALS

export const COLLECTIONS = ['Parma', 'Capri', 'Barcelona', 'Genova', 'Trento', 'Turim', 'Monza', 'Custom']

/**
 * Collections belong to a supplier, not to Redantex.
 *
 * Parma, Capri and the rest are DEQI's catalogue, with DEQI's tooling behind
 * them. Sconcept is a quoting relationship — far more quotes than samples, and
 * nothing off a shelf — so it starts with Custom alone and free-text sizes.
 * Add a named collection here once one actually exists.
 */
const SUPPLIER_COLLECTIONS: Record<string, string[]> = {
  DEQI: COLLECTIONS,
  Sconcept: ['Custom'],
}

export function collectionsFor(supplierShortName?: string | null): string[] {
  if (!supplierShortName) return COLLECTIONS
  return SUPPLIER_COLLECTIONS[supplierShortName] ?? ['Custom']
}

// Comprimento x Largura x Altura, in cm. Rendered in the format line items
// already use, so the RFQ the supplier receives does not change shape.
function formatSize([comp, larg, alt]: readonly [number, number, number]): string {
  const br = (n: number) => String(n).replace('.', ',')
  return `${br(comp)} x ${br(larg)} x ${br(alt)} cm`
}

const PARMA_SIZES = [
  [4.6, 5.2, 3.8], [5.9, 5.9, 4.5], [7, 7, 4.5], [7, 8, 3.2], [7, 10, 3.3],
  [6, 6.5, 5.3], [7.5, 5, 3.7], [8.8, 9.1, 3.3], [9, 9, 5.2], [7.1, 9.2, 3.7],
  [22, 5.2, 2.5], [10.2, 10.2, 3.8], [10.2, 10.2, 5.6], [11, 16, 3.5],
  [16, 16, 3.5], [15.5, 11, 3.8], [19, 19.5, 3.5],
] as const

const TURIM_SIZES = [
  [5, 6, 4.5], [7.5, 6.5, 5.2], [7, 7, 3.5], [7, 10, 3.3],
  [9, 9, 3.7], [21.7, 5.5, 2.6], [11, 16, 3.8], [19, 19, 3.8],
] as const

const TRENTO_SIZES = [
  [7, 7, 4.5], [9, 9, 4.5], [20, 5.5, 4.5], [13.5, 16, 4.5],
  [10, 10, 4.5], [12, 12, 9.5], [20, 25.5, 4.5],
] as const

// A collection missing from this map keeps the free-text size field.
export const COLLECTION_SIZES: Record<string, string[]> = {
  Parma: PARMA_SIZES.map(formatSize),
  Turim: TURIM_SIZES.map(formatSize),
  Trento: TRENTO_SIZES.map(formatSize),
}

/**
 * The reason behind a failed request, ready to show.
 *
 * The stage gates say precisely what is missing — "Every item needs a purchase
 * price in USD — 2 still without one" — and every catch block was throwing that
 * away and printing "Failed to update status". People were left to guess at a
 * rule the database was already spelling out.
 */
/**
 * Duas falhas que o usuário não deve ler no original.
 *
 * `42501` é a recusa da política de segurança do Postgres. Chega como "new row
 * violates row-level security policy for table cards", que descreve a mecânica
 * e não o que a pessoa fez de errado.
 *
 * "Load failed" é o que o Safari diz quando a requisição não chegou ao
 * servidor — rede caída, aba suspensa no celular, bloqueador. Não é erro do
 * hub, e mandar alguém procurar defeito no formulário é mandá-lo para o lugar
 * errado. Carlos recebeu exatamente essa, tentando criar um card que a regra
 * nunca teria deixado passar de qualquer forma.
 */
function friendlyError(code: string | undefined, message: string): string {
  if (code === '42501' || /row-level security/i.test(message)) {
    return 'You do not have permission for this — ask Redantex to do it'
  }
  if (/^(TypeError: )?Load failed$/i.test(message.trim()) || /Failed to fetch/i.test(message)) {
    return 'The connection dropped before this could be saved — check your internet and try again'
  }
  return message
}

export function errorText(err: unknown): string | null {
  if (!err) return null
  const code = typeof err === 'object' && err && 'code' in err
    ? String((err as { code: unknown }).code)
    : undefined
  if (err instanceof Error) return err.message ? friendlyError(code, err.message) : null
  if (typeof err === 'object' && 'message' in err) {
    const m = (err as { message: unknown }).message
    return typeof m === 'string' && m ? friendlyError(code, m) : null
  }
  return typeof err === 'string' && err ? friendlyError(code, err) : null
}

// PostgREST devolve um embed um-para-um às vezes como objeto e às vezes como
// array de um elemento, dependendo de como lê as chaves. Errar o palpite
// derrubaria todo preço de venda sem dizer nada.
export function salePrice(pricing: unknown): number | undefined {
  const row = Array.isArray(pricing) ? pricing[0] : pricing
  const value = (row as { sale_price_brl?: number } | null | undefined)?.sale_price_brl
  return value == null ? undefined : Number(value)
}
