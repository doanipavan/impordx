import { useState } from 'react'
import { CalendarClock, FileText, Check, X, Pencil, AlertCircle } from 'lucide-react'
import { useSetDeliveryInfo, useUpdateCard } from '../../hooks/useCards'
import { useAuth } from '../../hooks/useAuth'
import { useToast } from '../ui/toast'
import { Input } from '../ui/input'
import { Button } from '../ui/button'
import { Card, isRdxLeg, shipmentOf } from '../../types'
import { CardGantt } from './CardGantt'
import { askShipping } from '../../hooks/useShippingPrompt'
import { orderClock, formatDate, cn, ORDER_LEG_DAYS, LOGISTICS_TARGET_DAYS, OrderClock, LegClock, deliverySlip } from '../../lib/utils'

// A delivery date is a calendar day, stored as a `date` and never parsed into an
// instant — that is what keeps it from sliding a day between São Paulo and DEQI.
function formatDeliveryDate(value?: string): string {
  if (!value) return '—'
  const [y, m, d] = value.split('-').map(Number)
  if (!y || !m || !d) return value
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric',
  })
}

export function OrderFulfilment({ card }: { card: Card }) {
  const { user } = useAuth()
  const setDeliveryInfo = useSetDeliveryInfo()
  const updateCard = useUpdateCard()
  const toast = useToast()

  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [pi, setPi] = useState(card.pi_number ?? '')
  const [delivery, setDelivery] = useState(card.delivery_date ?? '')
  const [salesOrder, setSalesOrder] = useState(card.sales_order ?? '')
  const [purchaseOrder, setPurchaseOrder] = useState(card.purchase_order ?? '')
  const [valueBrl, setValueBrl] = useState(card.value_brl != null ? String(card.value_brl) : '')
  const [changeReason, setChangeReason] = useState('')

  // DEQI supplies the PI and the date; the Redantex order numbers are ours.
  const isDeqi = user?.role === 'viewer'
  const waiting = !card.pi_number || !card.delivery_date
  const clock = orderClock(card)

  // Once a date is committed, changing it is a different act from setting it:
  // it needs a reason and it wakes people up. The form says so before the save
  // is attempted, rather than letting the database refuse afterwards.
  const committed = !!card.delivery_date_promised
  const movingDate = committed && !!delivery && delivery !== card.delivery_date
  const slip = deliverySlip(card)
  // Vazio para o fornecedor porque o banco não lhe entrega a linha, não
  // porque esta tela se lembrou de escondê-la.
  const embarque = shipmentOf(card)

  function startEditing() {
    setPi(card.pi_number ?? '')
    setDelivery(card.delivery_date ?? '')
    setSalesOrder(card.sales_order ?? '')
    setPurchaseOrder(card.purchase_order ?? '')
    setValueBrl(card.value_brl != null ? String(card.value_brl) : '')
    setChangeReason('')
    setEditing(true)
  }

  async function handleSave() {
    setSaving(true)
    try {
      await setDeliveryInfo.mutateAsync({
        cardId: card.id, piNumber: pi, deliveryDate: delivery, changeReason,
      })
      if (!isDeqi) {
        // Empty string rather than undefined: supabase-js drops undefined keys,
        // so clearing a number would silently leave the old one in place.
        await updateCard.mutateAsync({
          id: card.id,
          sales_order: salesOrder.trim(),
          purchase_order: purchaseOrder.trim(),
          // Kept as typed and parsed once, same reason as the unit price.
          value_brl: valueBrl.trim() ? Number(valueBrl.replace(',', '.')) : undefined,
        })
      }
      setEditing(false)
      toast('Order details saved', 'success')
    } catch (err) {
      console.error('Failed to save order details:', err)
      const detail = (err as { message?: string })?.message
      toast(detail ? `Failed to save: ${detail}` : 'Failed to save order details', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={cnBox(waiting)}>
      <div className="flex items-center gap-2 mb-3">
        <CalendarClock className={waiting ? 'h-4 w-4 text-amber-600' : 'h-4 w-4 text-primary'} />
        <p className={waiting ? 'text-sm font-semibold text-amber-900' : 'text-sm font-semibold'}>Order Details</p>
        {waiting && !editing && (
          <span className="text-[10px] font-bold text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full flex items-center gap-1">
            <AlertCircle className="h-3 w-3" /> WAITING ON SUPPLIER
          </span>
        )}
        {!editing && (
          <button onClick={startEditing}
            className="ml-auto text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 px-2 py-1 rounded hover:bg-accent">
            <Pencil className="h-3 w-3" /> Edit
          </button>
        )}
      </div>

      {clock && !editing && <OrderClockPanel clock={clock} deqiOnly={isDeqi} />}

      {/* O painel acima diz quantos dias faltam; este diz onde isso cai no
          calendário. Some ao editar, porque a régua que ele desenha é a que
          está gravada — não a que está sendo digitada. */}
      {!editing && <CardGantt card={card} />}

      {editing ? (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[10px] text-muted-foreground uppercase tracking-wide">PI Number</label>
              <Input className="h-8 text-sm font-mono" value={pi} placeholder="PI-…"
                onChange={e => setPi(e.target.value)} />
            </div>
            <div>
              {/* The label turns at the moment the act does — while the date
                  still matches, this is the same field it always was. */}
              <label className={cn('text-[10px] uppercase tracking-wide',
                movingDate ? 'text-amber-700 font-semibold' : 'text-muted-foreground')}>
                {movingDate ? 'New delivery date' : 'Delivery Date'}
              </label>
              <Input className="h-8 text-sm" type="date" value={delivery}
                onChange={e => setDelivery(e.target.value)} />
              {/* The promised date sits under the input rather than in a second
                  box: it is context for what is being typed, not a field. */}
              {committed && (
                <p className="text-[10px] text-muted-foreground mt-1">
                  Promised <strong>{formatDeliveryDate(card.delivery_date_promised)}</strong> — this never changes
                </p>
              )}
            </div>
          </div>

          {movingDate && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-2.5 space-y-1.5">
              <label className="block text-[11px] font-semibold text-amber-900">
                Why is the date moving from {formatDeliveryDate(card.delivery_date)} to {formatDeliveryDate(delivery)}?
              </label>
              <Input className="h-8 text-sm bg-white" value={changeReason} autoFocus
                placeholder="Say what happened — Redantex has to tell the client"
                onChange={e => setChangeReason(e.target.value)} />
              <p className="text-[10px] text-amber-800">
                Saving this notifies Doani, Marcus and Maira.
              </p>
            </div>
          )}

          {!isDeqi && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-[10px] text-muted-foreground uppercase tracking-wide">Sales order</label>
                <Input className="h-8 text-sm font-mono" value={salesOrder}
                  onChange={e => setSalesOrder(e.target.value)} />
              </div>
              <div>
                <label className="text-[10px] text-muted-foreground uppercase tracking-wide">Purchase order</label>
                <Input className="h-8 text-sm font-mono" value={purchaseOrder}
                  onChange={e => setPurchaseOrder(e.target.value)} />
              </div>
              <div className="col-span-2">
                <label className="text-[10px] text-muted-foreground uppercase tracking-wide">
                  Sale value (BRL)
                </label>
                <Input className="h-8 text-sm" inputMode="decimal" placeholder="0,00"
                  value={valueBrl} onChange={e => setValueBrl(e.target.value)} />
              </div>
            </div>
          )}

          <div className="flex gap-2">
            <Button size="sm" onClick={handleSave} loading={saving}
              disabled={movingDate && !changeReason.trim()}>
              <Check className="h-3.5 w-3.5" /> Save
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              <X className="h-3.5 w-3.5" /> Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-x-4 gap-y-3">
          {/* A slipped date stays visible on the card. A notification gets read
              once and marked away; the promise that was broken should still be
              on screen the next time anyone opens this order. */}
          {slip && (
            <div className="col-span-2 rounded-md border border-red-300 bg-red-50 p-2.5">
              <p className="text-xs font-semibold text-red-900 flex items-center gap-1.5">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                Delivery moved {slip.days > 0 ? `${slip.days} days later` : `${Math.abs(slip.days)} days earlier`}
              </p>
              {slip.reason && <p className="text-xs text-red-800 mt-1">{slip.reason}</p>}
            </div>
          )}
          <Field label="PI Number" mono value={card.pi_number} missing="Awaiting DEQI" />
          {/* The promise is a field of its own, always on screen once it
              exists — a banner gets read as an alert and scrolled past, while
              a labelled date is a fact the order carries for good. */}
          {committed && (
            <Field label="Promised delivery" value={formatDeliveryDate(card.delivery_date_promised)} />
          )}
          <Field label={committed ? 'Current delivery' : 'Delivery Date'}
            value={formatDeliveryDate(card.delivery_date)}
            missing={card.delivery_date ? undefined : 'Awaiting supplier'} emphasis
            alarm={!!slip} />
          {/* O embarque. Só para a Redantex, e não por escolha da tela: a
              política de `card_shipping` não entrega a linha ao fornecedor,
              então `card.shipping` já chega vazio para ele. Aparece a partir
              do momento em que a produção acabou, que é quando a pergunta
              passa a fazer sentido. */}
          {!isDeqi && isRdxLeg(card.status) && (
            <>
              <Field label="ETD — leaves" value={formatDeliveryDate(embarque?.etd ?? undefined)}
                missing={embarque?.etd ? undefined : 'not given'} />
              <Field label="ETA — lands" value={formatDeliveryDate(embarque?.eta ?? undefined)}
                missing={embarque?.eta ? undefined : 'using the forecast'}
                emphasis={!!embarque?.eta} />
              {embarque?.vessel && <Field label="Vessel" value={embarque.vessel} />}
              {embarque?.booking && <Field label="Booking / BL" mono value={embarque.booking} />}
              <button type="button" onClick={() => askShipping(card.id)}
                className="col-span-2 justify-self-start text-[11px] font-semibold text-primary
                           hover:underline mt-0.5">
                {embarque?.eta ? 'Change the shipping dates' : 'Add the shipping dates'}
              </button>
            </>
          )}
          <Field label="Sales order" mono value={card.sales_order} />
          <Field label="Purchase order" mono value={card.purchase_order} />
          {/* Margin. Withheld from the supplier — in the interface only, since
              the cards table is readable in full. See migration 021. */}
          {!isDeqi && card.value_brl != null && (
            <Field label="Sale value" value={formatBrl(card.value_brl)} emphasis />
          )}
        </div>
      )}
    </div>
  )
}

function cnBox(waiting: boolean) {
  return waiting
    ? 'rounded-lg border-2 border-amber-300 bg-amber-50/60 p-4'
    : 'rounded-lg border border-border bg-card p-4'
}

function Field({ label, value, missing, mono, emphasis, alarm }: {
  label: string
  value?: string
  missing?: string
  mono?: boolean
  emphasis?: boolean
  alarm?: boolean
}) {
  const empty = !value || value === '—'
  return (
    <div>
      <p className="text-[10px] text-muted-foreground uppercase tracking-wide flex items-center gap-1">
        {label === 'PI Number' && <FileText className="h-3 w-3" />}
        {label}
      </p>
      {empty && missing ? (
        <p className="text-sm text-amber-700 font-medium">{missing}</p>
      ) : empty ? (
        <p className="text-sm text-muted-foreground">—</p>
      ) : (
        <p className={[
          emphasis ? 'text-base font-semibold' : 'text-sm font-medium',
          mono ? 'font-mono' : '',
          alarm ? 'text-red-700' : '',
        ].join(' ')}>{value}</p>
      )}
    </div>
  )
}

// The 120-day journey as one headline number, with the two 60-day legs that
// make it up underneath — so a slip is attributable, not just visible.
function OrderClockPanel({ clock, deqiOnly }: { clock: OrderClock; deqiOnly: boolean }) {
  const { total, deqi, rdx, activeLeg } = clock
  // The supplier is accountable for the first leg only, so that is the whole
  // clock on their screen — otherwise hiding transit on the board is cosmetic.
  const headline = deqiOnly ? deqi : total
  const late = headline.daysLeft < 0

  return (
    <div className="mb-4 pb-4 border-b border-border/70">
      <div className="flex items-baseline gap-2">
        <span className={cn(
          'text-4xl font-bold tabular-nums leading-none',
          late ? 'text-red-600' : headline.daysLeft <= 14 ? 'text-amber-600' : 'text-foreground'
        )}>
          {Math.abs(headline.daysLeft)}
        </span>
        <span className={cn('text-sm font-medium', late ? 'text-red-600' : 'text-muted-foreground')}>
          {late ? 'days over' : deqiOnly ? 'days to ready' : 'days to Brazil'}
        </span>
        <span className="ml-auto text-xs text-muted-foreground">
          {/* Duas réguas: o plano (60 + 60) até o fornecedor dar uma data, e a
              meta de logística (data dele + 50) depois. O rótulo diz qual está
              valendo, senão o número troca de significado sem avisar. */}
          {deqiOnly
            ? `${ORDER_LEG_DAYS}-day target`
            : rdx.windowDays === LOGISTICS_TARGET_DAYS
              ? `supplier's date + ${LOGISTICS_TARGET_DAYS} · target`
              : `${ORDER_LEG_DAYS * 2}-day plan`}
          {' · '}{formatDate(headline.target)}
        </span>
      </div>

      {/* Where the count starts from. Without it the headline is a number with
          no argument behind it, and the fallback is invisible. */}
      <p className="text-[10px] text-muted-foreground mt-1">
        {clock.anchor === 'sample'
          ? `Counted from sample approval on ${formatDate(clock.anchorDate)}`
          : `Counted from PI approval on ${formatDate(clock.anchorDate)} — no sample approval on record`}
      </p>

      {!deqiOnly && (
        <div className="grid grid-cols-2 gap-3 mt-3">
          <LegBox label="Supplier" caption="production" leg={deqi} active={activeLeg === 'deqi'} />
          <LegBox label="RDX" caption="to Brazil" leg={rdx} active={activeLeg === 'rdx'} />
        </div>
      )}
    </div>
  )
}

function LegBox({ label, caption, leg, active }: {
  label: string
  caption: string
  leg: LegClock
  active: boolean
}) {
  const late = !leg.done && leg.daysLeft < 0
  const status = leg.done ? 'done'
    : !leg.started ? `${leg.windowDays}d — not started`
    : late ? `${Math.abs(leg.daysLeft)}d over`
    : `${leg.daysLeft}d left`

  return (
    <div className={cn(
      'rounded-md border px-3 py-2',
      active ? 'border-primary/40 bg-primary/5' : 'border-border bg-muted/30'
    )}>
      <div className="flex items-center gap-1.5">
        <span className="text-xs font-bold tracking-wide">{label}</span>
        <span className="text-[10px] text-muted-foreground">{caption}</span>
        {active && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-primary" title="Running now" />}
      </div>
      <p className={cn(
        'text-sm font-semibold mt-0.5 tabular-nums',
        leg.done ? 'text-green-700'
          : late ? 'text-red-600'
          : !leg.started ? 'text-muted-foreground'
          : leg.daysLeft <= 14 ? 'text-amber-600'
          : 'text-foreground'
      )}>
        {status}
      </p>
      <p className="text-[10px] text-muted-foreground mt-0.5">by {formatDate(leg.target)}</p>
    </div>
  )
}

function formatBrl(value: number): string {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}
