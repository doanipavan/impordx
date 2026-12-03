import { Fragment } from 'react'

/**
 * A menção, de um lugar só.
 *
 * Mora inline no corpo do comentário como `@[Full Name]`, para virar pílula na
 * tela e voltar a id de usuário sem um modelo de texto rico por baixo. Saiu de
 * `CommentThread` quando a prévia da notificação passou a mostrar o mesmo
 * corpo: duas cópias do padrão seriam duas chances de uma delas desenhar
 * `@[Doani Pavan]` cru na tela.
 */
export const MENTION_PATTERN = /@\[([^\]]+)\]/g

export function renderWithMentions(text: string) {
  const parts = text.split(MENTION_PATTERN)
  // String.split with a capturing regex interleaves [text, name, text, name, ...text]
  return parts.map((part, i) =>
    i % 2 === 1
      ? <span key={i} className="font-medium text-primary bg-primary/10 rounded px-1">@{part}</span>
      : <Fragment key={i}>{part}</Fragment>
  )
}
