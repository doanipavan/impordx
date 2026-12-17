import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { Loader2, ShieldAlert } from 'lucide-react'
import { useAuth } from '../hooks/useAuth'
import { useDisputes } from '../hooks/useDisputes'
import { cn, formatDate, supplierAccent } from '../lib/utils'
import { Dispute, DISPUTE_STATUS_COLORS } from '../types'

/**
 * Disputes — the quality problems, across every order.
 *
 * A view, not a board: the cards listed here are still sitting in Orders or
 * Samples with their PI, their balance and their arrival date. Moving them out
 * would drop them from the Timeline, from Finance and from the daily panorama,
 * which is how an order of R$ 95.600 once disappeared from the Sales panel.
 *
 * Both sides read this screen. A supplier gets its own disputes and only its
 * own, because the row filter is the card's — nothing here has to remember to
 * filter. What is held back from them is the client's name, as everywhere else.
 */

const usd = (v: number) =>
  'US$ ' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export function DisputesPage() {
  const { user } = useAuth()
  const { data: disputes = [], isLoading } = useDisputes()
  const isRedantex = user?.role === 'admin' || user?.role === 'member'

  const { abertas, fechadas, totals } = useMemo(() => {
    const abertas = disputes.filter(d => d.status === 'Open' || d.status === 'Agreed')
    const fechadas = disputes.filter(d => d.status === 'Resolved' || d.status === 'Dropped')
    return {
      abertas, fechadas,
      totals: {
        pecas: abertas.reduce((s, d) => s + (d.quantity ?? 0), 0),
        credito: disputes.reduce((s, d) => s + Number(d.credit_usd ?? 0), 0),
        reenvio: abertas.filter(d => d.replacement_qty != null).length,
      },
    }
  }, [disputes])

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="px-6 py-4 border-b border-border bg-card shrink-0">
        <h1 className="text-lg font-semibold">Disputes</h1>
        <p className="text-xs text-muted-foreground mt-0.5">
          Quality problems, what was agreed and whether it was honoured
        </p>
      </div>

      <div className="flex-1 overflow-auto px-4 py-4 scrollbar-thin space-y-5">
        {isLoading ? (
          <div className="flex items-center justify-center h-40">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : disputes.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-48 gap-2 text-muted-foreground">
            <ShieldAlert className="h-6 w-6" />
            <p className="text-sm">No quality disputes.</p>
            <p className="text-xs">
              One is opened from inside the card it is about — the card stays on its board.
            </p>
          </div>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <Tile label="Open disputes" value={String(abertas.length)} />
              <Tile label="Pieces affected" value={totals.pecas ? String(totals.pecas) : '—'} />
              <Tile label="Credit agreed" value={totals.credito ? usd(totals.credito) : '—'}
                hint={totals.reenvio ? `${totals.reenvio} awaiting replacement` : undefined} />
            </div>

            {abertas.length > 0 && (
              <Section title="Open" rows={abertas} showClient={isRedantex} />
            )}
            {fechadas.length > 0 && (
              <Section title="Closed" rows={fechadas} showClient={isRedantex} />
            )}
          </>
        )}
      </div>
    </div>
  )
}

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="text-lg font-semibold tabular-nums leading-tight">{value}</p>
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  )
}

function Section({ title, rows, showClient }: {
  title: string
  rows: Dispute[]
  showClient: boolean
}) {
  return (
    <div>
      <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {title} <span className="tabular-nums">({rows.length})</span>
      </p>
      <div className="rounded-lg border border-border bg-card divide-y divide-border">
        {rows.map(d => <Row key={d.id} dispute={d} showClient={showClient} />)}
      </div>
    </div>
  )
}

function Row({ dispute: d, showClient }: { dispute: Dispute; showClient: boolean }) {
  const card = d.card
  const accent = supplierAccent(card?.supplier?.short_name)
  const alvo = card ? `/${card.board}/${card.ref_number ?? card.id}` : null

  const corpo = (
    <div className={cn('flex items-start gap-3 px-3 py-2.5 border-l-2', accent.edge)}>
      <span className={cn('mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium',
        DISPUTE_STATUS_COLORS[d.status])}>
        {d.status}
      </span>

      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">
          {card?.ref_number && <span className="mr-1.5 text-muted-foreground tabular-nums">{card.ref_number}</span>}
          {card?.title ?? 'Card removed'}
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground line-clamp-2">{d.problem}</p>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          {d.quantity != null && <>{d.quantity} pcs · </>}
          {showClient && card?.client_name && <>{card.client_name} · </>}
          opened {formatDate(d.opened_at)}
        </p>
      </div>

      <div className="shrink-0 text-right text-xs tabular-nums">
        {d.credit_usd != null && <p className="font-medium">{usd(Number(d.credit_usd))}</p>}
        {d.replacement_qty != null && (
          <p className="text-muted-foreground">{d.replacement_qty} pcs remade</p>
        )}
        {d.replacement_eta && (
          <p className="text-muted-foreground">by {formatDate(d.replacement_eta)}</p>
        )}
        {d.credit_usd == null && d.replacement_qty == null && (
          <p className="text-muted-foreground">no agreement</p>
        )}
      </div>
    </div>
  )

  // Deleting a card takes its disputes with it, so a missing embed should not
  // happen — but a row that cannot be opened is still shown rather than hidden,
  // because a dispute that vanishes silently is the bug this screen exists for.
  return alvo
    ? <Link to={alvo} className="block hover:bg-accent/50 transition-colors">{corpo}</Link>
    : <div className="opacity-70">{corpo}</div>
}
