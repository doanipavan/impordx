import { useEffect, useState } from 'react'
import {
  Banknote, Copy, Mail, Check, AlertTriangle, Download, Loader2,
} from 'lucide-react'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { Button } from '../ui/button'
import { useToast } from '../ui/toast'
import { useAuth } from '../../hooks/useAuth'
import { useCardItems } from '../../hooks/useCardItems'
import { useAttachments, getSignedUrl } from '../../hooks/useAttachments'
import {
  useCardFunding, useItemFunding, useSupplierPayment, useSaveFunding,
} from '../../hooks/useCardFunding'
import { fundingTotals, fundingProblems, FundingItem } from '../../lib/funding'
import {
  fundingEmail, fundingMailto, emailProblems, usd, cny,
  FUNDING_TO, FUNDING_CC,
} from '../../lib/fundingEmail'
import { cn, errorText, formatDateTime } from '../../lib/utils'
import { Card, Attachment } from '../../types'

/**
 * O pedido de numerário ao financeiro, montado a partir do card.
 *
 * O email sempre foi o mesmo: o PO no assunto, o fornecedor no corpo, e duas
 * linhas — banco e China. O que mudou é que os dois números deixaram de ser
 * digitados: eles saem das três colunas de preço das peças, da comissão do
 * fornecedor e da taxa do acerto, somados a cada abertura por `funding.ts`.
 *
 * Nada do que esta tela mostra está gravado como total, e isso é a mesma razão
 * do prazo de entrega: a regra muda, e um total gravado seguiria respondendo
 * com a regra morta em todo card antigo.
 *
 * O mailto leva destinatários, assunto e corpo, **mas não os anexos**: nenhum
 * navegador permite isso, e fingir que sim é pior que dizer. Os PDFs ficam
 * logo abaixo, com botão de baixar, para serem arrastados para o email.
 *
 * Invisível para o fornecedor, e não só por este `return null`: as três
 * tabelas que alimentam a tela têm política só da Redantex, então um login da
 * DEQI ou da Sconcept lê linhas vazias mesmo chamando a API na mão.
 */
export function FundingPanel({ card }: { card: Card }) {
  const { user } = useAuth()
  const { data: items = [] } = useCardItems(card.id)
  const { data: funding } = useCardFunding(card.id)
  const { data: itemFunding = {} } = useItemFunding(card.id, items.map(i => i.id))
  const { data: payment } = useSupplierPayment(card.supplier_id)
  const { data: attachments = [] } = useAttachments(card.id)
  const save = useSaveFunding()
  const toast = useToast()

  const [open, setOpen] = useState(false)
  const [fx, setFx] = useState('')
  const [extra, setExtra] = useState('')
  const [extraNote, setExtraNote] = useState('')
  const [baixando, setBaixando] = useState<string | null>(null)

  useEffect(() => {
    setFx(funding?.fx_rate_cny != null ? String(funding.fx_rate_cny) : '')
    setExtra(funding?.extra_usd ? String(funding.extra_usd) : '')
    setExtraNote(funding?.extra_note ?? '')
  }, [card.id, funding?.updated_at]) // eslint-disable-line react-hooks/exhaustive-deps

  if (user?.role === 'viewer') return null

  const num = (s: string) => {
    const v = Number(s.replace(',', '.'))
    return s.trim() === '' || Number.isNaN(v) ? null : v
  }

  const fundingItems: FundingItem[] = items.map(i => ({
    quantity: i.quantity ?? 0,
    unit_price_usd: i.unit_price_usd ?? null,
    bank_price_usd: itemFunding[i.id]?.bank_price_usd ?? null,
    prepaid: itemFunding[i.id]?.prepaid ?? false,
  }))

  const input = {
    items: fundingItems,
    commissionRate: payment?.commission_rate ?? 0,
    extraUsd: num(extra) ?? 0,
    fxRateCny: num(fx),
  }
  const totals = fundingTotals(input)

  const mailInput = {
    po: card.purchase_order,
    product: card.title,
    supplier: card.supplier?.short_name ?? card.supplier?.name,
    piNumber: card.pi_number,
    totals,
    payment,
    signature: user?.full_name,
  }
  const mail = fundingEmail(mailInput)

  const problems = [
    ...fundingProblems(input, totals).map(p => p.message),
    ...emailProblems({ po: card.purchase_order, product: card.title, payment, totals }),
  ]

  const salvar = async (campos: Parameters<typeof save.mutateAsync>[0]) => {
    try {
      await save.mutateAsync(campos)
    } catch (e) {
      // O erro de verdade, e não um "não foi possível salvar" que não ajuda
      // ninguém a saber se foi política, rede ou número inválido.
      toast(`Could not save: ${errorText(e)}`, 'error')
    }
  }

  // Não filtra por `kind` de propósito — o acertos já foi carregado como 'pi'
  // num card e como 'reference' no seguinte, e um filtro esconderia o anexo
  // que o email justamente precisa levar.
  const pdfs = attachments.filter(a =>
    (a.file_type ?? '').includes('pdf') || (a.filename ?? '').toLowerCase().endsWith('.pdf'))

  const baixar = async (a: Attachment) => {
    setBaixando(a.id)
    try {
      // O nome real vai no link assinado: o caminho no storage é uma chave
      // gerada, e baixar "1787212201925-j7n6vx4wgr.pdf" não ajuda ninguém.
      const url = await getSignedUrl(a.file_url, 3600, a.filename)
      const link = document.createElement('a')
      link.href = url
      link.download = a.filename
      link.click()
    } catch (e) {
      toast(`Could not download: ${errorText(e)}`, 'error')
    } finally {
      setBaixando(null)
    }
  }

  const linha = (rotulo: string, valor: string, tom?: string) => (
    <div className="flex items-baseline justify-between py-0.5 text-sm">
      <span className="text-muted-foreground">{rotulo}</span>
      <span className={cn('tabular-nums', tom)}>{valor}</span>
    </div>
  )

  return (
    <div className="rounded-lg border bg-card">
      <button
        onClick={() => setOpen(o => !o)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left"
      >
        <Banknote className="h-4 w-4 text-muted-foreground" />
        <span className="text-sm font-medium">Funding request</span>
        {totals.total > 0 && (
          <span className="ml-auto text-sm tabular-nums text-muted-foreground">
            {usd(totals.total)}
          </span>
        )}
        {funding?.requested_at && (
          <span className="ml-2 rounded bg-emerald-500/10 px-1.5 py-0.5 text-[11px] text-emerald-600">
            sent
          </span>
        )}
      </button>

      {open && (
        <div className="space-y-4 border-t px-3 py-3">
          {/* A conta parcela por parcela. Um total sozinho não permite
              conferir contra o acertos do fornecedor; estas linhas permitem. */}
          <div>
            {linha('Goods (original)', usd(totals.original))}
            {payment && payment.commission_rate > 0 && linha(
              `Commission ${(payment.commission_rate * 100).toFixed(0)}%`,
              usd(totals.commission))}
            {totals.prepaidCredit > 0 && linha(
              'Credit for prepaid goods', `−${usd(totals.prepaidCredit)}`)}
            {totals.extra !== 0 && linha(extraNote || 'Extra', usd(totals.extra))}
            <div className="mt-2 border-t pt-2">
              {linha('Bank transfer', usd(totals.bank), 'font-medium')}
              {linha('Paid in China', usd(totals.china), 'font-medium')}
              {totals.chinaCny != null && linha('in RMB', cny(totals.chinaCny))}
              <div className="mt-1 border-t pt-1">
                {linha('Total', usd(totals.total), 'font-semibold')}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label htmlFor="fx" className="text-xs">FX rate (USD → CNY)</Label>
              <Input
                id="fx" value={fx} onChange={e => setFx(e.target.value)}
                onBlur={() => salvar({ cardId: card.id, fx_rate_cny: num(fx) })}
                placeholder="6.67" inputMode="decimal"
              />
            </div>
            <div>
              <Label htmlFor="extra" className="text-xs">Extra on the China leg (US$)</Label>
              <Input
                id="extra" value={extra} onChange={e => setExtra(e.target.value)}
                onBlur={() => salvar({ cardId: card.id, extra_usd: num(extra) ?? 0 })}
                placeholder="0.00" inputMode="decimal"
              />
            </div>
          </div>
          {num(extra) ? (
            <div>
              <Label htmlFor="extra-note" className="text-xs">What the extra is</Label>
              <Input
                id="extra-note" value={extraNote} onChange={e => setExtraNote(e.target.value)}
                onBlur={() => salvar({ cardId: card.id, extra_note: extraNote.trim() || null })}
                placeholder="Freight Yiwu to GZ"
              />
            </div>
          ) : null}

          {problems.length > 0 && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/5 p-2">
              {problems.map(p => (
                <div key={p} className="flex gap-2 py-0.5 text-xs text-amber-700 dark:text-amber-400">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                  <span>{p}</span>
                </div>
              ))}
            </div>
          )}

          <div className="rounded-md border bg-muted/30 p-2">
            <div className="text-[11px] uppercase tracking-wide text-muted-foreground">To</div>
            <div className="text-xs">{FUNDING_TO.join(', ')}</div>
            <div className="mt-1 text-[11px] uppercase tracking-wide text-muted-foreground">Cc</div>
            <div className="text-xs">{FUNDING_CC.join(', ')}</div>
            <div className="mt-2 text-[11px] uppercase tracking-wide text-muted-foreground">Subject</div>
            <div className="text-xs">{mail.subject}</div>
            <pre className="mt-2 whitespace-pre-wrap break-words font-sans text-xs leading-relaxed">
              {mail.body}
            </pre>
          </div>

          {pdfs.length > 0 && (
            <div>
              <div className="mb-1 text-[11px] uppercase tracking-wide text-muted-foreground">
                Attach by hand — a mailto cannot carry files
              </div>
              {pdfs.map(a => (
                <button
                  key={a.id} onClick={() => baixar(a)}
                  className="flex w-full items-center gap-2 rounded px-1 py-1 text-left text-xs hover:bg-muted"
                >
                  {baixando === a.id
                    ? <Loader2 className="h-3 w-3 animate-spin" />
                    : <Download className="h-3 w-3 text-muted-foreground" />}
                  <span className="truncate">{a.filename}</span>
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Button
              size="sm" variant="outline"
              onClick={() => {
                navigator.clipboard.writeText(`${mail.subject}\n\n${mail.body}`)
                toast('Copied', 'success')
              }}
            >
              <Copy className="mr-1 h-3 w-3" /> Copy email
            </Button>
            <a href={fundingMailto(mailInput)}
               className="inline-flex h-8 items-center rounded-md border px-3 text-xs hover:bg-muted">
              <Mail className="mr-1 h-3 w-3" /> Open in mail
            </a>
            <Button
              size="sm" variant="outline"
              onClick={() => salvar({
                cardId: card.id,
                requested_at: funding?.requested_at ? null : new Date().toISOString(),
              })}
            >
              <Check className="mr-1 h-3 w-3" />
              {funding?.requested_at ? 'Mark as not sent' : 'Mark as sent'}
            </Button>
          </div>

          {funding?.requested_at && (
            <div className="text-xs text-muted-foreground">
              Sent {formatDateTime(funding.requested_at)}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
