// O numerário: quanto sai pelo banco, quanto é acertado na China, e por quê.
//
// Três preços por peça, que são o que os dois papéis do fornecedor já dizem:
//
//   ORIGINAL  o preço negociado          `card_items.unit_price_usd`
//   BANCO     o que a proforma declara   `card_item_funding.bank_price_usd`
//   CHINA     a diferença                calculado aqui, nunca gravado
//
// Nada disto é somado no banco de dados. É a mesma razão do prazo de entrega:
// a regra já mudou três vezes num dia, e um total gravado continuaria
// respondendo com a regra morta em todo card antigo. Toda tela que mostra
// numerário — o card, o email da Valéria, o painel — chama esta função.
//
// A comissão é do fornecedor, não do preço. O Carlos é agente da Sconcept e
// cobra 10% sobre o ORIGINAL de tudo, inclusive sobre mercadoria já paga; a
// DEQI é a própria fábrica, sem agente, e a taxa dela é zero. Embutida no
// preço, a comissão apareceria nos 73 cards da DEQI onde não existe.
//
// `prepaid` é a mercadoria comprada à vista fora deste acerto — as bandejas de
// Guangzhou e Yiwu, marcadas "Pago" no acertos de 22/11. Ela custa, e paga
// comissão, mas não entra de novo no numerário. E como a proforma continua
// declarando essas peças, o que o banco paga por elas vira crédito contra a
// perna da China: é por isso que o crédito é subtraído em vez de simplesmente
// ignorado.

export interface FundingItem {
  quantity: number
  /** ORIGINAL — o preço negociado, em dólar. */
  unit_price_usd: number | null
  /** BANCO — o preço unitário da proforma, em dólar. */
  bank_price_usd: number | null
  /** Mercadoria já paga fora deste acerto. */
  prepaid: boolean
}

export interface FundingInput {
  items: FundingItem[]
  /** 0.10 na Sconcept, 0 na DEQI. Vem de `supplier_payment.commission_rate`. */
  commissionRate: number
  /** O que não é de nenhuma peça: frete entre fábricas, viagem. Entra na China. */
  extraUsd?: number
  /** A taxa combinada naquele acerto, não a de hoje. */
  fxRateCny?: number | null
}

export interface FundingTotals {
  /** O que a mercadoria custou, sem comissão. */
  original: number
  /** A transferência bancária: o total da proforma. */
  bank: number
  commission: number
  /** A parte do preço que não vai na fatura, só das peças ainda não pagas. */
  chinaFromItems: number
  /** O que o banco paga por mercadoria já quitada, descontado da China. */
  prepaidCredit: number
  extra: number
  /** O pagamento local, em dólar. */
  china: number
  /** O mesmo, em yuan — que é a moeda em que a instrução de fato chega. */
  chinaCny: number | null
  /** Banco + China: o numerário a pedir. */
  total: number
}

function cents(value: number): number {
  return Math.round(value * 100) / 100
}

export function fundingTotals(input: FundingInput): FundingTotals {
  const { items, commissionRate, extraUsd = 0, fxRateCny = null } = input

  let original = 0
  let bank = 0
  let chinaFromItems = 0
  let prepaidCredit = 0

  for (const item of items) {
    const qty = item.quantity ?? 0
    const unit = item.unit_price_usd ?? 0
    // Sem preço de proforma, a peça ainda custa: ela entra no ORIGINAL e na
    // comissão. Só não entra na divisão, porque não há divisão a fazer.
    const bankUnit = item.bank_price_usd ?? 0

    original += qty * unit
    bank += qty * bankUnit
    if (item.prepaid) prepaidCredit += qty * bankUnit
    else chinaFromItems += qty * (unit - bankUnit)
  }

  // Cada parcela é arredondada antes de somar, e não depois: estes números vão
  // impressos num email lado a lado, e uma soma que não fecha na tela é lida
  // como erro mesmo quando a diferença é meio centavo.
  const roundedOriginal = cents(original)
  const roundedBank = cents(bank)
  const commission = cents(original * commissionRate)
  const roundedFromItems = cents(chinaFromItems)
  const roundedCredit = cents(prepaidCredit)
  const extra = cents(extraUsd)

  const china = cents(roundedFromItems + commission - roundedCredit + extra)

  return {
    original: roundedOriginal,
    bank: roundedBank,
    commission,
    chinaFromItems: roundedFromItems,
    prepaidCredit: roundedCredit,
    extra,
    china,
    chinaCny: fxRateCny ? cents(china * fxRateCny) : null,
    total: cents(roundedBank + china),
  }
}

export interface FundingProblem {
  kind: 'no-bank-price' | 'no-fx-rate' | 'negative-china' | 'no-original'
  message: string
}

// O que impede o pedido de numerário de sair, dito antes do email e não
// depois. Em 22/11 um acertos foi enviado dizendo "Acerto por câmbio: US$
// 593,00" e, três linhas abaixo, "Valor da PI: US$ 1.186,00" — sobra da versão
// de 13/11. Ninguém percebeu por dezesseis dias.
export function fundingProblems(
  input: FundingInput,
  totals: FundingTotals,
): FundingProblem[] {
  const problems: FundingProblem[] = []

  const semBanco = input.items.filter(i => i.bank_price_usd == null).length
  if (semBanco > 0) {
    problems.push({
      kind: 'no-bank-price',
      message: semBanco === 1
        ? '1 item sem preço de proforma — a parte do banco está incompleta.'
        : `${semBanco} itens sem preço de proforma — a parte do banco está incompleta.`,
    })
  }

  const semOriginal = input.items.filter(i => i.unit_price_usd == null).length
  if (semOriginal > 0) {
    problems.push({
      kind: 'no-original',
      message: semOriginal === 1
        ? '1 item sem preço de compra — ele não entra na comissão.'
        : `${semOriginal} itens sem preço de compra — eles não entram na comissão.`,
    })
  }

  if (totals.china > 0 && !input.fxRateCny) {
    problems.push({
      kind: 'no-fx-rate',
      message: 'Sem a taxa do câmbio não dá para instruir o pagamento na China, que é em yuan.',
    })
  }

  if (totals.china < 0) {
    problems.push({
      kind: 'negative-china',
      message: 'A China ficou negativa: a proforma declara mais do que a mercadoria ainda a pagar.',
    })
  }

  return problems
}
