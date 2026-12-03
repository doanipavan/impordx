import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Paperclip, ArrowRight } from 'lucide-react'
import { Avatar } from '../ui/avatar'
import { renderWithMentions } from '../../lib/mentions'
import { Notification, umSo } from '../../types'
import { Agrupada } from '../../lib/notificationDays'

/**
 * O que o aviso não diz, ao lado do aviso.
 *
 * «Ashley commented on "RABLÉ"» conta que algo aconteceu e nunca o quê, e a
 * resposta custava abrir o card. Desde a migração 071 a notificação guarda de
 * onde veio, então o conteúdo chega na mesma consulta e cabe num cartão.
 *
 * Aparece ao passar o mouse, ao focar pelo teclado e ao tocar num celular, que
 * não tem hover nenhum — sem isso metade dos leitores não veria a prévia
 * existir. Fecha no Esc.
 *
 * Vai ao `body` por portal porque as colunas do quadro rolam sozinhas: um
 * filho posicionado seria cortado pela borda da coluna. E por isso as
 * coordenadas são `fixed`, medidas do elemento, não herdadas.
 */

/** Quanto esperar antes de abrir. Sem isso, atravessar o quadro pisca. */
const ATRASO_ABRE = 110
const ATRASO_FECHA = 140
const FOLGA = 10

export interface Alvo { el: HTMLElement; grupo: Agrupada<Notification> }

/**
 * O que a prévia acrescenta, se acrescentar algo.
 *
 * Devolve `null` quando não há nada além do que o cartão já mostra — e aí a
 * prévia não abre. Uma caixa vazia ao passar o mouse é pior que nenhuma.
 */
export function temPrevia(g: Agrupada<Notification>): boolean {
  const n = g.head
  if (umSo(n.comment)?.body) return true
  if (umSo(n.attachment)?.filename) return true
  if (n.old_value && n.new_value) return true
  // Sem elo, ainda vale abrir quando o cartão corta o texto: a justificativa
  // do fornecedor numa mudança de data passa fácil de três linhas.
  return n.message.length > 110
}

export function NoticeHover({ alvo, onManter, onSair }: {
  alvo: Alvo | null
  /** O ponteiro entrou na prévia: cancela o fechamento, para dar para rolar
      um comentário longo sem ele sumir no meio do caminho. */
  onManter: () => void
  onSair: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

  // Mede depois de pintar e antes do navegador desenhar: medir antes daria a
  // altura do conteúdo anterior, e o cartão saltaria no lugar.
  useLayoutEffect(() => {
    if (!alvo || !ref.current) { setPos(null); return }
    const r = alvo.el.getBoundingClientRect()
    const { offsetWidth: w, offsetHeight: h } = ref.current
    let left = r.right + FOLGA
    if (left + w > window.innerWidth - 12) left = r.left - w - FOLGA   // vira para a esquerda
    if (left < 12) left = Math.max(12, Math.min(r.left, window.innerWidth - w - 12))
    let top = r.top - 6
    if (top + h > window.innerHeight - 12) top = Math.max(12, window.innerHeight - h - 12)
    setPos({ left, top })
  }, [alvo])

  useEffect(() => {
    if (!alvo) return
    const fecha = (e: KeyboardEvent) => { if (e.key === 'Escape') onSair() }
    window.addEventListener('keydown', fecha)
    // Rolar a coluna move o aviso debaixo de um cartão parado: fecha, em vez
    // de perseguir, que é mais barato e não fica errado por um quadro.
    window.addEventListener('scroll', onSair, true)
    return () => {
      window.removeEventListener('keydown', fecha)
      window.removeEventListener('scroll', onSair, true)
    }
  }, [alvo, onSair])

  if (!alvo) return null
  const n = alvo.grupo.head

  return createPortal(
    <div ref={ref} role="tooltip"
      onPointerEnter={onManter}
      onPointerLeave={() => onSair()}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, visibility: pos ? 'visible' : 'hidden' }}
      className="fixed z-50 w-[320px] max-w-[calc(100vw-24px)] rounded-xl border border-border
                 bg-popover text-popover-foreground shadow-lg animate-in fade-in-0 zoom-in-95">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-border">
        {n.actor
          ? <Avatar name={n.actor.full_name} imageUrl={n.actor.avatar_url} size="xs" />
          : <span className="h-4 w-4 rounded-full bg-muted shrink-0" />}
        <span className="text-xs font-semibold truncate">{n.actor?.full_name ?? 'RDX Hub'}</span>
        {n.card?.ref_number && (
          <span className="ml-auto text-[10.5px] font-mono text-muted-foreground shrink-0">
            {n.card.ref_number}
          </span>
        )}
      </div>
      <div className="px-3 py-2.5">
        <Corpo grupo={alvo.grupo} />
      </div>
    </div>,
    document.body,
  )
}

function Corpo({ grupo }: { grupo: Agrupada<Notification> }) {
  const n = grupo.head
  const comentario = umSo(n.comment)
  const arquivo = umSo(n.attachment)

  if (comentario?.body) {
    return (
      <p className="text-[13px] leading-relaxed whitespace-pre-wrap break-words
                    border-l-2 border-border pl-2.5 max-h-56 overflow-y-auto scrollbar-thin">
        {renderWithMentions(comentario.body)}
      </p>
    )
  }

  if (arquivo?.filename) {
    return (
      <>
        <Arquivo nome={arquivo.filename} tipo={arquivo.file_type} />
        {grupo.count > 1 && (
          <p className="text-[11px] text-muted-foreground mt-2">
            and {grupo.count - 1} more in the same upload
          </p>
        )}
      </>
    )
  }

  if (n.old_value && n.new_value) {
    return (
      <div className="flex items-center gap-2 flex-wrap text-[12.5px]">
        <span className="rounded px-2 py-0.5 bg-muted text-muted-foreground">{n.old_value}</span>
        <ArrowRight className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
        <span className="rounded px-2 py-0.5 bg-accent font-medium">{n.new_value}</span>
      </div>
    )
  }

  // Sem elo: o texto inteiro, que é exatamente o que o cartão corta.
  return <p className="text-[13px] leading-relaxed break-words">{n.message}</p>
}

function Arquivo({ nome, tipo }: { nome: string; tipo?: string | null }) {
  const ext = nome.includes('.') ? nome.split('.').pop()!.toUpperCase().slice(0, 4) : null
  return (
    <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-2.5 py-2">
      <Paperclip className="h-4 w-4 text-muted-foreground shrink-0" />
      <span className="text-[12px] break-all leading-snug">{nome}</span>
      {ext && <span className="ml-auto text-[10px] font-mono text-muted-foreground shrink-0">{ext}</span>}
      {!ext && tipo && (
        <span className="ml-auto text-[10px] font-mono text-muted-foreground shrink-0">
          {tipo.split('/').pop()?.toUpperCase().slice(0, 4)}
        </span>
      )}
    </div>
  )
}

/** O liga-desliga com os atrasos, para a página não repetir os dois timeouts. */
export function useNoticeHover() {
  const [alvo, setAlvo] = useState<Alvo | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => clearTimeout(timer.current), [])

  function abrir(el: HTMLElement, grupo: Agrupada<Notification>, jaFoco = false) {
    if (!temPrevia(grupo)) return
    clearTimeout(timer.current)
    if (jaFoco) { setAlvo({ el, grupo }); return }
    timer.current = setTimeout(() => setAlvo({ el, grupo }), ATRASO_ABRE)
  }
  function fechar(agora = false) {
    clearTimeout(timer.current)
    if (agora) setAlvo(null)
    else timer.current = setTimeout(() => setAlvo(null), ATRASO_FECHA)
  }
  /** O ponteiro entrou na prévia: cancela o fechamento pendente. Sem isso a
      prévia some no meio do caminho e um comentário longo é ilegível, porque
      há uma folga de 10px entre o aviso e a caixa. */
  function manter() { clearTimeout(timer.current) }

  return { alvo, abrir, fechar, manter }
}
