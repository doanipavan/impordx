/**
 * O email de solicitação de numerário ao financeiro.
 *
 * **Este texto é português de propósito, e é a exceção de sempre.** A interface
 * do hub é inglesa inteira; o que *sai* do hub para brasileiros — o aviso ao
 * cliente, a página de aprovação, o painel de vendas — é português. Este email
 * vai para o financeiro da Redantex. Os rótulos da tela que o monta continuam
 * em inglês; só o corpo é que não.
 *
 * Pelo mesmo motivo os valores são formatados à mão, em vez de `Intl`: o email
 * precisa de "US$ 2.760,11" (ponto de milhar, vírgula decimal) independente de
 * onde o navegador que o gerou acha que está.
 *
 * Os dois números vêm de `funding.ts`, que os calcula a cada leitura. Aqui não
 * se soma nada — este arquivo só escreve.
 */

import type { FundingTotals } from './funding'

/** Para quem vai. Mudou o time do financeiro? É aqui, numa linha. */
export const FUNDING_TO = ['financeiro@redantex.com.br']
export const FUNDING_CC = [
  'administrativo@redantex.com.br',
  'marcus@redantex.com.br',
]
/** Quem é cumprimentado na primeira linha. */
export const FUNDING_GREET_NAME = 'Val'

/** Os dados bancários do fornecedor, como estão em `supplier_payment`. */
export interface PaymentProfile {
  bank_currency?: string | null
  bank_beneficiary?: string | null
  bank_name?: string | null
  bank_address?: string | null
  bank_swift?: string | null
  bank_account?: string | null
  china_currency?: string | null
  china_beneficiary?: string | null
  china_bank?: string | null
  china_account?: string | null
}

export interface FundingEmailInput {
  /** O número do pedido de compra, como vai no assunto. */
  po?: string | null
  /** "ESTOJOS PRIVATE", "EXPOSITORES RUIYI" — a palavra de quem escreve. */
  product?: string | null
  /** Nome do fornecedor; sai em caixa alta, como ele sempre escreveu. */
  supplier?: string | null
  /** O número da proforma, que é o que identifica a transferência. */
  piNumber?: string | null
  totals: FundingTotals
  payment?: PaymentProfile | null
  /** Primeiro nome de quem assina. */
  signature?: string | null
  /** Só para teste: o instante que decide bom dia / boa tarde / boa noite. */
  now?: Date
}

function milhar(value: number, casas = 2): string {
  const [inteiro, decimal] = Math.abs(value).toFixed(casas).split('.')
  const comPontos = inteiro.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  return `${value < 0 ? '-' : ''}${comPontos}${decimal ? `,${decimal}` : ''}`
}

/** `1600` → `US$ 1.600,00`. Sem `Intl`, ver o cabeçalho. */
export function usd(value: number): string {
  return `US$ ${milhar(value)}`
}

/** `18409.93` → `¥ 18.409,93`. */
export function cny(value: number): string {
  return `¥ ${milhar(value)}`
}

/**
 * Bom dia, boa tarde ou boa noite — em São Paulo, não no relógio de quem abriu
 * a tela. `hourCycle: 'h23'` e não `hour12: false`, que devolve "24" à
 * meia-noite em alguns locales e transformaria 00:30 em boa noite por engano
 * só em parte dos navegadores.
 */
export function greeting(now: Date = new Date()): string {
  const hora = Number(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo', hour: 'numeric', hourCycle: 'h23',
  }).format(now))
  // A madrugada é noite, não manhã: um email mandado 00:30 abrindo com "Bom
  // dia" entrega sozinho que foi uma máquina que escreveu.
  if (hora < 5) return 'Boa noite'
  if (hora < 12) return 'Bom dia'
  if (hora < 18) return 'Boa tarde'
  return 'Boa noite'
}

/** O assunto, no formato que o financeiro já conhece. Travessão, não hífen. */
export function fundingSubject(po?: string | null, product?: string | null): string {
  const partes = ['RDX: SOLICITAÇÃO DE NUMERÁRIO']
  partes.push(`PEDIDO DE COMPRA: ${(po || '').trim() || '—'}`)
  const nome = (product || '').trim()
  if (nome) partes.push(nome.toUpperCase())
  return partes.join(' – ')
}

/**
 * O corpo. As duas linhas do meio são as que o Doani sempre escreveu; o que
 * vem depois delas é o que hoje é copiado à mão de dentro de um PDF.
 *
 * O valor em yuan não é enfeite: a perna da China é instruída em RMB, e
 * converter na hora do email é onde o erro de câmbio nasce. A taxa vai escrita
 * ao lado para que o financeiro possa conferir em vez de confiar.
 */
export function fundingBody(input: FundingEmailInput): string {
  const { totals, payment } = input
  const forn = (input.supplier || '').trim().toUpperCase() || 'o fornecedor'
  const quem = (input.signature || '').trim().split(' ')[0] || ''
  const pi = (input.piNumber || '').trim()

  const linhas: string[] = [
    `${FUNDING_GREET_NAME}, ${greeting(input.now)}!`,
    '',
    `Solicito numerário para a ${forn} - conforme dados em anexo e do assunto deste email.`,
    '',
    `Banco = proforma = ${usd(totals.bank)}`,
    `China = acertos = ${usd(totals.china)}`,
  ]

  if (totals.chinaCny != null) {
    linhas.push(`China em RMB = ${cny(totals.chinaCny)}`)
  }

  if (payment?.bank_account && totals.bank > 0) {
    linhas.push('', `TRANSFERÊNCIA BANCÁRIA — ${usd(totals.bank)}`)
    if (pi) linhas.push(`Proforma: ${pi}`)
    if (payment.bank_beneficiary) linhas.push(`Beneficiário: ${payment.bank_beneficiary}`)
    if (payment.bank_name) linhas.push(`Banco: ${payment.bank_name}`)
    if (payment.bank_address) linhas.push(`Endereço: ${payment.bank_address}`)
    if (payment.bank_swift) linhas.push(`SWIFT: ${payment.bank_swift}`)
    linhas.push(`Conta (${payment.bank_currency || 'USD'}): ${payment.bank_account}`)
  }

  if (payment?.china_account && totals.china > 0) {
    linhas.push('', `PAGAMENTO NA CHINA — ${totals.chinaCny != null
      ? cny(totals.chinaCny) : usd(totals.china)}`)
    if (payment.china_beneficiary) linhas.push(`Beneficiário: ${payment.china_beneficiary}`)
    if (payment.china_bank) linhas.push(`Banco: ${payment.china_bank}`)
    linhas.push(`Conta (${payment.china_currency || 'CNY'}): ${payment.china_account}`)
  }

  linhas.push(
    '',
    'Favor, confirmar por aqui quando as transferências se confirmarem.',
    '',
    'Grato',
    '',
    quem,
  )
  return linhas.join('\n')
}

export function fundingEmail(input: FundingEmailInput) {
  return {
    to: FUNDING_TO,
    cc: FUNDING_CC,
    subject: fundingSubject(input.po, input.product),
    body: fundingBody(input),
    total: input.totals.total,
  }
}

/** `mailto:` com destinatários, assunto e corpo. Anexo não cabe num mailto. */
export function fundingMailto(input: FundingEmailInput): string {
  const { to, cc, subject, body } = fundingEmail(input)
  const q = new URLSearchParams({ cc: cc.join(','), subject, body })
  // URLSearchParams escreve espaço como "+", que alguns clientes de email
  // mostram literalmente no corpo. Só %20 atravessa todos eles.
  return `mailto:${to.join(',')}?${q.toString().replace(/\+/g, '%20')}`
}

/**
 * O que falta no card para o email sair inteiro — separado de
 * `fundingProblems` em `funding.ts`, que olha os números. Aqui é só texto:
 * assunto sem pedido de compra, fornecedor sem conta cadastrada.
 */
export function emailProblems(input: {
  po?: string | null
  product?: string | null
  payment?: PaymentProfile | null
  totals: FundingTotals
}): string[] {
  const out: string[] = []
  if (!(input.po || '').trim()) out.push('No purchase order on this card — the subject line needs it.')
  if (!(input.product || '').trim()) out.push('No product name yet — it goes at the end of the subject.')
  if (input.totals.bank > 0 && !input.payment?.bank_account) {
    out.push('This supplier has no bank account on file — add it in Settings.')
  }
  if (input.totals.china > 0 && !input.payment?.china_account) {
    out.push('This supplier has no China account on file — add it in Settings.')
  }
  return out
}
