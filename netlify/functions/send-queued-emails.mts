import type { Config } from '@netlify/functions'
import { clientEmail, cardToEmailInput } from '../lib/clientEmail.mjs'
import { recordRun } from '../lib/jobRuns.mjs'

/**
 * Esvazia a fila de emails do cliente.
 *
 * O gatilho do banco anota; esta função envia. A separação existe porque um
 * gatilho roda dentro da transação que move o card: se o provedor de email
 * estiver fora do ar, arrastar um pedido no quadro passaria a falhar. Aqui o
 * pior caso é o email sair quinze minutos depois.
 *
 * Duas decisões que valem mais que o resto, porque isto chega a cliente:
 *
 *   **A linha é reservada antes do envio, não depois.** Se o envio desse
 *   certo e a marcação falhasse, a próxima rodada mandaria de novo — e um
 *   email repetido para um cliente é pior do que um email perdido. Então a
 *   linha é marcada como enviada primeiro, com um filtro que só pega quem
 *   ainda está pendente: duas execuções simultâneas não disputam a mesma.
 *
 *   **O estado é reconferido na hora de enviar.** Entre a anotação e o envio
 *   podem passar quinze minutos, e nesse intervalo o card pode ter sido
 *   arquivado, dado como perdido, ou o endereço do cliente pode ter sido
 *   apagado — que é como alguém diz "pare de escrever para ele".
 *
 * Variáveis de ambiente (no Netlify, nunca no repositório):
 *   SUPABASE_URL · SUPABASE_SERVICE_ROLE_KEY · RESEND_API_KEY
 *   CLIENT_FROM — remetente; na falta dele, cai em SUMMARY_FROM
 */

const BATCH = 25
const MAX_ATTEMPTS = 3
// Aviso velho é ruído. Se a fila ficou parada — pelo freio puxado, por uma
// função quebrada, por um fim de semana — não se despeja na caixa do cliente
// uma pilha de novidades de três dias atrás quando as coisas voltam.
const STALE_DAYS = 3

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing environment variable ${name}`)
  return value
}

function db(path: string, init: RequestInit = {}) {
  const url = required('SUPABASE_URL')
  const key = required('SUPABASE_SERVICE_ROLE_KEY')
  return fetch(`${url}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  })
}

interface OutboxRow {
  id: string
  card_id: string | null
  client_name: string | null
  to_email: string
  kind: string
  attempts: number
  created_at: string
  /** Cópia para quem pediu ver antes. Nunca vai para o cliente. */
  preview: boolean
}

/** Erro que não adianta tentar de novo: o mundo mudou, não a rede. */
class Settled extends Error {}

/** O dia de hoje em São Paulo, como `YYYY-MM-DD`. */
function todayInSaoPaulo(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date())
}

const CARD_FIELDS = [
  'ref_number', 'status', 'archived',
  'sample_approved_at', 'order_confirmed_at', 'status_since',
  'delivery_date', 'shipped_at', 'arrived_at',
  // A ETA do despachante manda na data que o cliente ouve. Mora em
  // `card_shipping`, fora de `cards`, porque o fornecedor lê a linha dele
  // inteira — e esta função usa a chave de serviço, então a vê normalmente.
  'shipping:card_shipping(etd,eta)',
  'sold_by:salespeople!cards_salesperson_ref_id_fkey(name,email)',
  'salesperson:users!cards_salesperson_id_fkey(full_name,email,role)',
  'client:clients(name,email,bounced_at)',
  'card_items(size,quantity,sort_order)',
].join(',')

async function loadCard(cardId: string) {
  const res = await db(`cards?id=eq.${cardId}&select=${encodeURIComponent(CARD_FIELDS)}`)
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${await res.text()}`)
  return (await res.json())?.[0] ?? null
}

async function patchRow(id: string, patch: Record<string, unknown>, onlyIfPending = false) {
  const filter = onlyIfPending ? '&status=eq.pending' : ''
  const res = await db(`email_outbox?id=eq.${id}${filter}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(patch),
  })
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${await res.text()}`)
  return (await res.json()) as unknown[]
}

async function send(row: OutboxRow): Promise<'sent' | 'skipped'> {
  if (!row.card_id) throw new Settled('o card foi apagado antes de o email sair')

  const idade = (Date.now() - new Date(row.created_at).getTime()) / 86_400_000
  if (idade > STALE_DAYS) {
    throw new Settled(`ficou ${Math.floor(idade)} dias na fila e perdeu a validade`)
  }

  const card = await loadCard(row.card_id)
  if (!card) throw new Settled('o card não existe mais')
  if (card.archived) throw new Settled('o card foi arquivado')
  if (card.status === 'Lost') throw new Settled('o pedido foi dado como perdido')

  // Prévia vai para quem pediu, e o endereço foi gravado pela função que a
  // criou a partir de `auth.uid()` — não é escolha de ninguém. O email do
  // cliente nem é consultado: uma prévia existe justamente para o caso de o
  // cliente ainda não ter endereço.
  //
  // Para o aviso de verdade, o endereço de agora manda sobre o que foi
  // anotado: apagar o email do cliente é a forma de dizer "pare de escrever
  // para ele", e corrigir um erro de digitação tem que valer para o que ainda
  // não saiu.
  const destino = row.preview
    ? String(row.to_email ?? '').trim()
    : String(card.client?.email ?? '').trim()
  if (!destino) {
    throw new Settled(row.preview
      ? 'quem pediu a prévia não tem endereço'
      : 'o cliente não tem mais endereço cadastrado')
  }

  // Endereço que devolveu de vez não é tentado de novo. Sem isto, o lembrete
  // de quinze dias escreveria para uma caixa inexistente para sempre, e a
  // fila encheria de falhas idênticas que ninguém leria.
  if (!row.preview && card.client?.bounced_at) {
    throw new Settled('o endereço do cliente devolveu e precisa ser corrigido')
  }

  const puro = row.preview ? row.kind.slice('preview:'.length) : row.kind
  const stage = puro.startsWith('stage:') ? puro.slice('stage:'.length) : puro

  const mail = clientEmail(cardToEmailInput(card, {
    stage,
    client: card.client?.name ?? row.client_name ?? 'cliente',
    today: todayInSaoPaulo(),
  }))

  // Reserva a linha antes de enviar. Se outra execução já a pegou, o PATCH
  // não devolve nada e esta aqui desiste sem mandar.
  const claimed = await patchRow(row.id, {
    status: 'sent',
    sent_at: new Date().toISOString(),
    attempts: (row.attempts ?? 0) + 1,
    subject: mail.subject,
    // Gravado agora, com o email. Previsão muda; o que foi dito, não.
    summary: mail.resumo,
    error: null,
  }, true)
  if (claimed.length === 0) return 'skipped'

  const from = process.env.CLIENT_FROM || required('SUMMARY_FROM')
  // Cópia só para quem é da Redantex. O fornecedor nunca entra num email de
  // cliente — veria o endereço dele e a relação comercial inteira.
  //
  // O cadastro de vendedores (056) não precisa de verificação de papel: só a
  // Redantex escreve nele, e nenhuma conta da DEQI tem linha lá. O login
  // continua atrás, com a verificação que já tinha, para os cards antigos.
  const sales = card.salesperson
  const salesEmail = String(card.sold_by?.email ?? '').trim()
    || (sales?.role === 'admin' || sales?.role === 'member' ? sales.email : null)

  // Sem vendedor com endereço, a resposta do cliente ia para o remetente —
  // uma caixa de envio que ninguém lê. Agora cai no escritório. Nunca entra
  // em cópia: o cliente não precisa ver a lista interna; é só o destino de
  // quem aperta "responder".
  const reserva = (process.env.CLIENT_REPLY_FALLBACK
    || 'exportacao@redantex.com.br,sac@redantex.com.br')
    .split(',').map((e) => e.trim()).filter(Boolean)
  const responder = salesEmail ? [salesEmail] : reserva

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${required('RESEND_API_KEY')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: [destino],
      ...(salesEmail && !row.preview ? { cc: [salesEmail] } : {}),
      // A promessa do rodapé — "responda este email e ele vai direto para
      // Patrick" — só é verdade por causa desta linha. Sem vendedor, o
      // rodapé diz "seu contato" e a resposta vai para o escritório.
      reply_to: responder,
      // A prévia se identifica no assunto: achada depois na caixa de entrada,
      // ninguém a confunde com um aviso que o cliente também recebeu.
      subject: row.preview ? `[prévia] ${mail.subject}` : mail.subject,
      html: mail.html,
      text: mail.text,
    }),
  })

  // O id do provedor é a única forma de casar com os eventos que chegam
  // depois — entrega, devolução, reclamação. Sem ele, "enviado" seria o fim
  // da história, como foi até agora.
  if (res.ok) {
    const corpo = await res.json().catch(() => null)
    const id = (corpo as { id?: string } | null)?.id
    if (id) await patchRow(row.id, { provider_id: id }).catch(() => {})
  }

  if (!res.ok) {
    // A reserva precisa voltar atrás, senão a linha fica como enviada sem
    // ter saído. 4xx da Resend é endereço ou conteúdo: não melhora tentando.
    const detail = `Resend ${res.status}: ${(await res.text()).slice(0, 400)}`
    const fatal = res.status >= 400 && res.status < 500 && res.status !== 429
    const attempts = (row.attempts ?? 0) + 1
    await patchRow(row.id, {
      status: fatal || attempts >= MAX_ATTEMPTS ? 'failed' : 'pending',
      sent_at: null,
      error: detail,
    })
    throw new Error(detail)
  }

  return 'sent'
}

/** O freio de emergência. Lido a cada execução, para virar sem deploy. */
async function enabled(): Promise<boolean> {
  const res = await db('app_flags?key=eq.client_emails&select=enabled')
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${await res.text()}`)
  const row = (await res.json())?.[0]
  // Linha sumida é interruptor quebrado, e interruptor quebrado fica
  // desligado: o custo de não mandar é um aviso atrasado; o de mandar sem
  // poder é um email que não devia ter saído.
  return row?.enabled === true
}

export default async () => {
  let nota = 'did not finish'
  let ok = false
  try {
    return await rodar((n) => { nota = n; ok = true })
  } catch (err) {
    nota = `failed: ${(err as Error)?.message ?? String(err)}`.slice(0, 300)
    throw err
  } finally {
    await recordRun({ job: 'send-queued-emails', note: nota, ok })
  }
}

async function rodar(anotar: (nota: string) => void) {
  if (!await enabled()) {
    anotar('paused — nothing sent')
    return new Response(JSON.stringify({ paused: true }), {
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const res = await db(
    `email_outbox?status=eq.pending&attempts=lt.${MAX_ATTEMPTS}&order=created_at.asc&limit=${BATCH}` +
    '&select=id,card_id,client_name,to_email,kind,attempts,created_at,preview')
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${await res.text()}`)

  const rows: OutboxRow[] = await res.json()
  let sent = 0, skipped = 0
  const failed: string[] = []

  for (const row of rows) {
    try {
      if (await send(row) === 'sent') sent++; else skipped++
    } catch (err) {
      const message = (err as Error)?.message ?? String(err)
      failed.push(`${row.id} (${row.kind}): ${message}`)
      // Um mundo que mudou não é falha de rede: encerra a linha de vez, com
      // o motivo legível na tabela.
      if (err instanceof Settled) {
        await patchRow(row.id, {
          status: 'failed', attempts: MAX_ATTEMPTS, sent_at: null, error: message,
        }).catch(() => {})
      }
      // Os outros casos já se marcaram dentro de `send`.
    }
  }

  if (failed.length) console.error('Outbox:', failed)

  // "Fila vazia" é o resultado normal de quase toda rodada, e precisa ser
  // distinguível de "a rotina não rodou" na tela de Settings.
  anotar(rows.length === 0
    ? 'queue empty'
    : `${sent} sent · ${skipped} already claimed · ${failed.length} failed`)

  return new Response(JSON.stringify({ picked: rows.length, sent, skipped, failed: failed.length }), {
    headers: { 'Content-Type': 'application/json' },
  })
}

// De quinze em quinze minutos. Uma mudança de etapa é notícia do dia, não do
// minuto — e esperar um pouco é o preço de o quadro nunca depender do email.
export const config: Config = {
  schedule: '*/15 * * * *',
}
