import { useState } from 'react'
import { ShieldAlert, Plus, Send, ImageOff } from 'lucide-react'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { Button } from '../ui/button'
import { Textarea } from '../ui/textarea'
import { useToast } from '../ui/toast'
import { useAuth } from '../../hooks/useAuth'
import { useCardItems } from '../../hooks/useCardItems'
import { useAttachments } from '../../hooks/useAttachments'
import { useCardDisputes, useOpenDispute, useUpdateDispute } from '../../hooks/useDisputes'
import { useDisputeComments, useAddComment } from '../../hooks/useComments'
import { cn, errorText, formatDate, formatDateTime } from '../../lib/utils'
import {
  Card, Dispute, DisputeStatus, DISPUTE_STATUS_COLORS, DISPUTE_STATUS_HINTS,
} from '../../types'

/**
 * A quality dispute, opened from the card it is about.
 *
 * The card does not go anywhere — it stays on its board, with its PI, its
 * balance and its arrival. The Disputes screen is a view over these same cards.
 *
 * The supplier sees all of this, by design: they negotiated the credit and it
 * is their money. What they cannot do is write the record — opening and
 * agreeing is Redantex's, and the database enforces it, not this component.
 */

const ESTADOS: DisputeStatus[] = ['Open', 'Agreed', 'Resolved', 'Dropped']

/** An item has no single name field — the code is what people call it by. */
function nomeDoItem(i: { reference_code?: string; description?: string; collection?: string }): string {
  return i.reference_code || i.description || i.collection || 'Item'
}

export function DisputePanel({ card }: { card: Card }) {
  const { user } = useAuth()
  const { data: disputes = [] } = useCardDisputes(card.id)
  const [open, setOpen] = useState(false)

  const redantex = user?.role === 'admin' || user?.role === 'member'
  const abertas = disputes.filter(d => d.status === 'Open' || d.status === 'Agreed').length

  // Nothing to show and nothing to open: a supplier on a clean card sees no
  // panel at all rather than an empty box inviting a claim against itself.
  if (!disputes.length && !redantex) return null

  return (
    <div className={cn('rounded-lg border bg-card', abertas > 0 && 'border-amber-300')}>
      <button
        onClick={() => setOpen(o => !o)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left"
      >
        <ShieldAlert className={cn('h-4 w-4', abertas > 0 ? 'text-amber-600' : 'text-muted-foreground')} />
        <span className="text-sm font-medium">Quality dispute</span>
        {disputes.length > 0 && (
          <span className="ml-auto text-xs text-muted-foreground">
            {abertas > 0 ? `${abertas} open` : `${disputes.length} closed`}
          </span>
        )}
      </button>

      {open && (
        <div className="space-y-3 border-t px-3 py-3">
          {disputes.length === 0 && (
            <p className="text-xs text-muted-foreground">
              Nothing wrong with this order. Opening a dispute records what came
              wrong and what was agreed — it does not move the card.
            </p>
          )}

          {disputes.map(d => (
            <DisputeBlock key={d.id} dispute={d} card={card} canEdit={!!redantex} />
          ))}

          {redantex && <OpenForm card={card} />}
        </div>
      )}
    </div>
  )
}

/** One dispute: the record, the agreement, the evidence and the thread. */
function DisputeBlock({ dispute, card, canEdit }: {
  dispute: Dispute
  card: Card
  canEdit: boolean
}) {
  const toast = useToast()
  const update = useUpdateDispute()
  const { data: items = [] } = useCardItems(card.id)
  const { data: attachments = [] } = useAttachments(card.id)

  const [credit, setCredit] = useState(dispute.credit_usd != null ? String(dispute.credit_usd) : '')
  const [qty, setQty] = useState(dispute.replacement_qty != null ? String(dispute.replacement_qty) : '')
  const [eta, setEta] = useState(dispute.replacement_eta ?? '')

  const item = items.find(i => i.id === dispute.card_item_id)
  const fotos = attachments.filter(a => a.kind === 'defect')

  const num = (s: string) => {
    const v = Number(s.replace(',', '.'))
    return s.trim() === '' || Number.isNaN(v) ? null : v
  }

  const salvar = async (campos: Parameters<typeof update.mutateAsync>[0]) => {
    try {
      await update.mutateAsync(campos)
    } catch (e) {
      toast(`Could not save: ${errorText(e)}`, 'error')
    }
  }

  return (
    <div className="rounded-md border bg-muted/20">
      <div className="flex items-start gap-2 px-3 py-2">
        <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium shrink-0',
          DISPUTE_STATUS_COLORS[dispute.status])}>
          {dispute.status}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm whitespace-pre-wrap break-words">{dispute.problem}</p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {dispute.quantity != null && <>{dispute.quantity} pcs · </>}
            {item && <>{nomeDoItem(item)} · </>}
            opened {formatDateTime(dispute.opened_at)}
            {dispute.opener?.full_name && <> by {dispute.opener.full_name}</>}
          </p>
        </div>
      </div>

      {/* The agreement. Both halves can hold at once — remake 200 pieces and
          still knock 100 dollars off for the trouble. */}
      <div className="border-t px-3 py-2">
        {canEdit ? (
          <div className="grid gap-2 sm:grid-cols-3">
            <div>
              <Label className="text-[11px]">Credit (USD)</Label>
              <Input value={credit} inputMode="decimal" placeholder="0.00"
                onChange={e => setCredit(e.target.value)}
                onBlur={() => {
                  const v = num(credit)
                  if (v !== (dispute.credit_usd ?? null)) salvar({ id: dispute.id, creditUsd: v })
                }} />
            </div>
            <div>
              <Label className="text-[11px]">Replacement (pcs)</Label>
              <Input value={qty} inputMode="numeric" placeholder="0"
                onChange={e => setQty(e.target.value)}
                onBlur={() => {
                  const v = num(qty)
                  if (v !== (dispute.replacement_qty ?? null)) salvar({ id: dispute.id, replacementQty: v })
                }} />
            </div>
            <div>
              <Label className="text-[11px]">Replacement ready by</Label>
              <Input type="date" value={eta}
                onChange={e => setEta(e.target.value)}
                onBlur={() => {
                  if ((eta || null) !== (dispute.replacement_eta ?? null)) {
                    salvar({ id: dispute.id, replacementEta: eta || null })
                  }
                }} />
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {dispute.credit_usd != null && (
              <span>Credit <strong className="tabular-nums">US$ {Number(dispute.credit_usd).toFixed(2)}</strong></span>
            )}
            {dispute.replacement_qty != null && (
              <span>Replacement <strong className="tabular-nums">{dispute.replacement_qty} pcs</strong></span>
            )}
            {dispute.replacement_eta && <span>Ready by {formatDate(dispute.replacement_eta)}</span>}
            {dispute.credit_usd == null && dispute.replacement_qty == null && (
              <span className="text-muted-foreground">No agreement recorded yet.</span>
            )}
          </div>
        )}

        {canEdit && (
          <p className="mt-1.5 text-[11px] text-muted-foreground">
            The credit is subtracted in Finance. Item prices are never rewritten —
            the proforma was issued on them and the deposit was paid from it.
          </p>
        )}
      </div>

      {/* Where it stands. Redantex moves it; the supplier reads it. */}
      {canEdit && (
        <div className="flex flex-wrap items-center gap-1.5 border-t px-3 py-2">
          {ESTADOS.map(s => (
            <button
              key={s}
              disabled={s === dispute.status || update.isPending}
              title={DISPUTE_STATUS_HINTS[s]}
              onClick={() => salvar({ id: dispute.id, status: s })}
              className={cn(
                'rounded-full border px-2.5 py-1 text-[11px] font-medium transition-all',
                s === dispute.status
                  ? cn('border-transparent', DISPUTE_STATUS_COLORS[s])
                  : 'border-border text-muted-foreground hover:bg-accent',
              )}
            >
              {s}
            </button>
          ))}
          {dispute.resolved_at && (
            <span className="ml-auto text-[11px] text-muted-foreground">
              closed {formatDateTime(dispute.resolved_at)}
            </span>
          )}
        </div>
      )}

      {/* The evidence. Photos are uploaded on the Files tab as "Defect" — the
          panel shows them rather than carrying a second uploader. */}
      <div className="border-t px-3 py-2">
        {fotos.length > 0 ? (
          <p className="text-[11px] text-muted-foreground">
            {fotos.length} defect {fotos.length === 1 ? 'photo' : 'photos'} on this card — see the Files tab.
          </p>
        ) : (
          <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <ImageOff className="h-3 w-3" />
            No photo of the problem yet. Upload one on the Files tab as “Defect”.
          </p>
        )}
      </div>

      <DisputeThread dispute={dispute} cardId={card.id} />
    </div>
  )
}

/**
 * The conversation about this dispute. Same table as the card's comments, so a
 * message here raises the same notification and reaches the supplier the same
 * way — it just lives in its own thread instead of the card's.
 */
function DisputeThread({ dispute, cardId }: { dispute: Dispute; cardId: string }) {
  const { data: messages = [] } = useDisputeComments(dispute.id)
  const add = useAddComment()
  const toast = useToast()
  const [body, setBody] = useState('')

  const enviar = async () => {
    const texto = body.trim()
    if (!texto) return
    try {
      await add.mutateAsync({ cardId, body: texto, disputeId: dispute.id })
      setBody('')
    } catch (e) {
      toast(`Could not send: ${errorText(e)}`, 'error')
    }
  }

  return (
    <div className="border-t px-3 py-2 space-y-2">
      {messages.map(m => (
        <div key={m.id} className="text-xs">
          <span className="font-medium">{m.user?.full_name ?? 'Someone'}</span>
          <span className="ml-1.5 text-[11px] text-muted-foreground">{formatDateTime(m.created_at)}</span>
          <p className="whitespace-pre-wrap break-words text-foreground/90">{m.body}</p>
        </div>
      ))}

      <div className="flex items-end gap-1.5">
        <Textarea
          rows={2}
          value={body}
          placeholder="Reply about this problem…"
          onChange={e => setBody(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); enviar() }
          }}
          className="min-h-[52px] text-xs"
        />
        <Button size="icon" variant="ghost" onClick={enviar}
          loading={add.isPending} disabled={!body.trim()} title="Send">
          <Send className="h-4 w-4" />
        </Button>
      </div>
    </div>
  )
}

/** Opening one. Redantex only — the policy refuses anyone else, loudly. */
function OpenForm({ card }: { card: Card }) {
  const toast = useToast()
  const abrir = useOpenDispute()
  const { data: items = [] } = useCardItems(card.id)

  const [showing, setShowing] = useState(false)
  const [problem, setProblem] = useState('')
  const [quantity, setQuantity] = useState('')
  const [itemId, setItemId] = useState('')

  const submit = async () => {
    if (problem.trim().length < 3) {
      toast('Say what came wrong — one line is enough', 'error')
      return
    }
    try {
      await abrir.mutateAsync({
        cardId: card.id,
        problem,
        quantity: quantity.trim() ? Number(quantity) : null,
        cardItemId: itemId || null,
      })
      setProblem(''); setQuantity(''); setItemId(''); setShowing(false)
      toast('Dispute opened — the supplier was notified', 'success')
    } catch (e) {
      toast(errorText(e) ?? 'Could not open the dispute', 'error')
    }
  }

  if (!showing) {
    return (
      <Button variant="outline" size="sm" onClick={() => setShowing(true)} className="w-full">
        <Plus className="mr-1.5 h-3.5 w-3.5" /> Open a dispute
      </Button>
    )
  }

  return (
    <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50/40 p-3">
      <div>
        <Label className="text-[11px]">What came wrong</Label>
        <Textarea rows={2} value={problem} autoFocus
          placeholder="Logo off-centre on part of the run"
          onChange={e => setProblem(e.target.value)} />
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <Label className="text-[11px]">How many pieces</Label>
          <Input value={quantity} inputMode="numeric" placeholder="200"
            onChange={e => setQuantity(e.target.value)} />
        </div>
        <div>
          <Label className="text-[11px]">Which item</Label>
          {/* A plain select: one item, or the whole order. Two items with two
              different problems are two disputes, each closing on its own. */}
          <select
            value={itemId}
            onChange={e => setItemId(e.target.value)}
            className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
          >
            <option value="">The whole order</option>
            {items.map(i => (
              <option key={i.id} value={i.id}>{nomeDoItem(i)}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="flex gap-2">
        <Button size="sm" onClick={submit} loading={abrir.isPending}>Open dispute</Button>
        <Button size="sm" variant="ghost" onClick={() => setShowing(false)}>Cancel</Button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        The card stays where it is. The supplier is notified and can reply here.
      </p>
    </div>
  )
}
