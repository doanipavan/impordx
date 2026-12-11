// O panorama diário, conferido sem banco e sem rede.
//
//   node scripts/check-daily-report.mjs
//   TZ=Asia/Shanghai node scripts/check-daily-report.mjs
//
// O que importa aqui é o bloco "mudou de mês". Ele compara o retrato de hoje
// com o de ontem, e um erro nele não aparece olhando: diria ao diretor
// comercial que R$ 16 mil saíram de dezembro quando não saíram.

import {
  dailyReport, reportRows, monthMoves, monthSpan, columns,
  mil, brl, mesNome, mesCurto, diaTexto,
} from '../netlify/lib/dailyReport.mjs'

let bad = 0
function check(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}: ${JSON.stringify(got)}${ok ? '' : ` (esperado ${JSON.stringify(want)})`}`)
}

const card = (o) => ({
  id: o.id, ref_number: o.id, status: 'Placed', archived: false,
  client_name: o.cliente ?? 'CLIENTE', value_brl: o.valor ?? 1000,
  salesperson_name: o.vendedor ?? 'Antonio',
  sample_approved_at: o.amostra ?? null,
  order_confirmed_at: o.confirmado ?? null,
  delivery_date: o.fabrica ?? null,
  arrived_at: o.chegou ?? null,
  client: o.email === undefined ? { name: o.cliente ?? 'CLIENTE', email: 'c@x.com' } : { name: 'C', email: o.email },
  ...o.extra,
})

// ---------------------------------------------------------------------------
// Dinheiro e datas
// ---------------------------------------------------------------------------

check('mil arredonda para cima', mil(697679), 'R$ 698 mil')
check('mil em valor redondo', mil(16020), 'R$ 16 mil')
check('abaixo de mil mostra o número', mil(999), 'R$ 999')
check('mil no limite', mil(1000), 'R$ 1 mil')
check('mil de zero', mil(0), 'R$ 0')
check('brl com separador', brl(1038344), 'R$ 1.038.344')
check('brl de nulo', brl(null), 'R$ 0')

check('mês por extenso', mesNome('2027-01'), 'Janeiro 2027')
check('mês curto', mesCurto('2026-12'), 'DEZ')
check('mês curto de março', mesCurto('2026-03'), 'MAR')
// Lido como instante, 9 de outubro viraria 8 em São Paulo. Aqui a string é
// fatiada e nenhum fuso entra na conta.
check('dia por extenso', diaTexto('2026-10-09'), 'sexta, 9 de outubro')
check('dia na virada do ano', diaTexto('2027-01-01'), 'sexta, 1 de janeiro')

// ---------------------------------------------------------------------------
// A faixa de meses
// ---------------------------------------------------------------------------

check('o vazio do meio aparece', monthSpan(['2026-10', '2027-01']),
  ['2026-10', '2026-11', '2026-12', '2027-01'])
check('um mês só', monthSpan(['2026-12']), ['2026-12'])
check('sem meses', monthSpan([]), [])
check('repetidos não duplicam', monthSpan(['2026-12', '2026-12']), ['2026-12'])
check('vira o ano', monthSpan(['2026-11', '2027-02']),
  ['2026-11', '2026-12', '2027-01', '2027-02'])

// ---------------------------------------------------------------------------
// As linhas
// ---------------------------------------------------------------------------

const um = reportRows([card({ id: 'a', amostra: '2026-10-07', fabrica: '2026-11-25', valor: 36480 })])
check('uma linha', um.rows.length, 1)
check('chegada é a data da fábrica mais cinquenta', um.rows[0].chegada, '2027-01-14')
check('mês da linha', um.rows[0].mes, '2027-01')

const chegou = reportRows([card({
  id: 'b', amostra: '2026-09-02', fabrica: '2026-09-02', chegou: '2026-10-20',
})])
check('chegou manda sobre a previsão', chegou.rows[0].mes, '2026-10')

// ---------------------------------------------------------------------------
// A ETA do despachante
//
// Caso real: o MICCE ficou pronto em 3 nov 2026 e a conta "pronto + 50" dava
// 23 de dezembro, mas a carga esperou 38 dias por navio e o PRESTIGE entrega
// em 17 de janeiro. Sem estes degraus o panorama de 11 dez punha R$ 432 mil
// no mês errado com a ETA já gravada no banco.
// ---------------------------------------------------------------------------

const comEta = reportRows([card({
  id: 'eta', fabrica: '2026-11-03',
  extra: { shipping: { etd: '2026-12-11', eta: '2027-01-17' } },
})])
check('a ETA manda sobre pronto mais cinquenta', comEta.rows[0].chegada, '2027-01-17')
check('e leva o mês com ela', comEta.rows[0].mes, '2027-01')

// O PostgREST devolve a relação como lista quando não reconhece a chave.
const emLista = reportRows([card({
  id: 'lista', fabrica: '2026-11-03',
  extra: { shipping: [{ etd: '2026-12-11', eta: '2027-01-17' }] },
})])
check('lista de um elemento vale o mesmo', emLista.rows[0].mes, '2027-01')

// Embarcado sem ETA não pode perder o mês: o CLAUDE.md diz que a data nunca
// bloqueia a mudança de etapa, então a conta antiga tem de continuar atrás.
const semEta = reportRows([card({
  id: 'sem', fabrica: '2026-11-03', extra: { shipping: { etd: '2026-12-11', eta: null } },
})])
check('sem ETA volta para a conta', semEta.rows[0].chegada, '2026-12-23')

// Chegou de verdade continua acima da ETA: uma é medida, a outra é previsão.
const chegouComEta = reportRows([card({
  id: 'ambos', fabrica: '2026-11-03', chegou: '2026-12-08',
  extra: { shipping: { etd: '2026-12-11', eta: '2027-01-17' } },
})])
check('chegou manda sobre a ETA', chegouComEta.rows[0].mes, '2026-12')

// O ETD não entra na conta de chegada por nada.
const soEtd = reportRows([card({
  id: 'etd', fabrica: '2026-11-03', extra: { shipping: { etd: '2026-01-11', eta: null } },
})])
check('o ETD não mexe na chegada', soEtd.rows[0].chegada, '2026-12-23')

// Pedido confirmado que nunca foi amostra: o plano conta da confirmação, como
// o quadro já fazia. Sem este degrau o pedido sairia do relatório.
const semAmostra = reportRows([card({ id: 'c', confirmado: '2026-10-08' })])
check('confirmação serve de âncora', semAmostra.rows[0].mes, '2027-02')
check('e não some do relatório', semAmostra.semRelogio, 0)

const semNada = reportRows([card({ id: 'd' })])
check('sem âncora sai da lista', semNada.rows.length, 0)
check('mas é contado à parte', semNada.semRelogio, 1)

check('perdido fica fora',
  reportRows([card({ id: 'e', fabrica: '2026-11-01', extra: { status: 'Lost' } })]).rows.length, 0)
check('arquivado fica fora',
  reportRows([card({ id: 'f', fabrica: '2026-11-01', extra: { archived: true } })]).rows.length, 0)

const ordem = reportRows([
  card({ id: 'g', cliente: 'PEQUENO', valor: 10, fabrica: '2026-11-01' }),
  card({ id: 'h', cliente: 'GRANDE', valor: 900, fabrica: '2026-11-01' }),
])
check('o maior valor em cima', ordem.rows.map((r) => r.cliente), ['GRANDE', 'PEQUENO'])

const cols = columns(reportRows([
  card({ id: 'i', valor: 100, fabrica: '2026-09-01' }),
  card({ id: 'j', valor: 200, fabrica: '2026-12-01' }),
]).rows)
check('colunas com o vazio no meio', cols.map((c) => c.key),
  ['2026-10', '2026-11', '2026-12', '2027-01'])
check('totais por coluna', cols.map((c) => c.total), [100, 0, 0, 200])

// ---------------------------------------------------------------------------
// O que mudou de mês — o bloco que não pode errar
// ---------------------------------------------------------------------------

const agora = reportRows([
  card({ id: 'x', cliente: 'MARIA DOLORES', valor: 16020, fabrica: '2026-10-11' }),
]).rows
check('o mês de hoje', agora[0].mes, '2026-11')

// Primeira manhã: sem retrato anterior não se anuncia nada. Trinta e seis
// linhas de "novo" ensinariam a ignorar o bloco no segundo dia.
check('sem retrato anterior, nenhum aviso', monthMoves(null, agora).moves, [])
check('retrato anterior vazio também não', monthMoves([], agora).moves, [])

const ontem = [{ card_id: 'x', card_ref: 'x', client_name: 'MARIA DOLORES', month: '2026-12', value_brl: 16020 }]
const mudou = monthMoves(ontem, agora)
check('uma mudança de mês', mudou.moves.length, 1)
check('de onde para onde', [mudou.moves[0].de, mudou.moves[0].para], ['2026-12', '2026-11'])
check('o tipo', mudou.moves[0].tipo, 'moveu')
check('o saldo fecha dos dois lados',
  mudou.saldo, [{ mes: '2026-11', delta: 16020 }, { mes: '2026-12', delta: -16020 }])

check('nada mudou, nada se diz', monthMoves(
  [{ card_id: 'x', client_name: 'M', month: '2026-11', value_brl: 16020 }], agora).moves, [])

const novo = monthMoves(
  [{ card_id: 'outro', client_name: 'OUTRO', month: '2026-11', value_brl: 50 }], agora)
check('pedido novo e pedido que saiu', novo.moves.map((m) => m.tipo).sort(), ['novo', 'saiu'])
check('e o saldo soma os dois', novo.saldo, [{ mes: '2026-11', delta: 16020 - 50 }])

const valor = monthMoves(
  [{ card_id: 'x', client_name: 'MARIA DOLORES', month: '2026-11', value_brl: 10000 }], agora)
check('valor mudou no mesmo mês', valor.moves[0].tipo, 'valor')
check('e o saldo é a diferença', valor.saldo, [{ mes: '2026-11', delta: 6020 }])

// Dois pedidos trocando de lugar entre os mesmos meses: as duas linhas
// aparecem, e o saldo não mostra mês nenhum porque de fato nada mudou de
// tamanho. Mostrar "+0" seria pior que não mostrar.
const troca = reportRows([
  card({ id: 'p', cliente: 'A', valor: 500, fabrica: '2026-10-11' }),
  card({ id: 'q', cliente: 'B', valor: 500, fabrica: '2026-10-25' }),
]).rows
const cruzado = monthMoves([
  { card_id: 'p', client_name: 'A', month: '2026-12', value_brl: 500 },
  { card_id: 'q', client_name: 'B', month: '2026-11', value_brl: 500 },
], troca)
check('duas linhas na troca cruzada', cruzado.moves.length, 2)
check('e saldo nenhum', cruzado.saldo, [])

// ---------------------------------------------------------------------------
// A etapa no retrato — o que faz a chegada ser notícia
// ---------------------------------------------------------------------------

// Retrato antigo, sem etapa gravada: nulo é "não sei", nunca "mudou". Sem
// isto, o primeiro email depois da migração 063 anunciaria uma mudança em
// cada um dos trinta e seis pedidos de uma vez.
check('retrato sem etapa não inventa mudança', monthMoves(
  [{ card_id: 'x', client_name: 'M', month: '2026-11', value_brl: 16020 }], agora).moves, [])

const chegada = reportRows([
  card({ id: 'q', cliente: 'QUEEN', valor: 92000, fabrica: '2026-09-02',
    chegou: '2026-10-16', extra: { status: 'Arrived' } }),
]).rows
const anunciouChegada = monthMoves(
  [{ card_id: 'q', client_name: 'QUEEN', month: '2026-10', value_brl: 92000, status: 'Shipped' }],
  chegada)
check('chegar ao Brasil é anunciado', anunciouChegada.moves[0]?.tipo, 'etapa')
check('e marcado como chegada', anunciouChegada.moves[0]?.chegou, true)
// O mês não mudou: estava previsto para outubro e chegou em outubro. Era
// exatamente por isso que a chegada passava em branco.
check('mesmo com o mês igual', chegada[0].mes, '2026-10')
check('mudar de etapa não mexe no saldo do mês', anunciouChegada.saldo, [])

const embarcou = monthMoves(
  [{ card_id: 'x', client_name: 'MARIA DOLORES', month: '2026-11', value_brl: 16020,
    status: 'Collected' }], agora)
check('e as outras etapas também', embarcou.moves[0]?.tipo, 'etapa')
check('sem marcar como chegada', embarcou.moves[0]?.chegou, false)

// Etapa e mês mudando juntos são duas notícias, não uma: a segunda é a que
// explica o saldo do mês.
const andouDuasVezes = reportRows([
  card({ id: 'x', cliente: 'MARIA DOLORES', valor: 16020, fabrica: '2026-10-11',
    extra: { status: 'In Production' } }),
]).rows
const duasCoisas = monthMoves(
  [{ card_id: 'x', client_name: 'M', month: '2026-12', value_brl: 16020, status: 'Placed' }],
  andouDuasVezes)
check('etapa e mês contam separado', duasCoisas.moves.map((m) => m.tipo), ['etapa', 'moveu'])
check('e o saldo conta só o mês',
  duasCoisas.saldo, [{ mes: '2026-11', delta: 16020 }, { mes: '2026-12', delta: -16020 }])

// ---------------------------------------------------------------------------
// O email
// ---------------------------------------------------------------------------

const cards = [
  card({ id: 'a1', cliente: 'RIZZI', valor: 59200, fabrica: '2026-10-28' }),
  card({ id: 'a2', cliente: 'MARIA DOLORES', valor: 16020, fabrica: '2026-10-11' }),
  card({ id: 'a3', cliente: 'SEM EMAIL', valor: 1000, fabrica: '2026-10-11', email: null }),
]
const quieto = dailyReport({ cards, previous: [], today: '2026-10-09' })
check('assunto sem mudança', quieto.subject, 'Panorama do dia — R$ 76.220 a caminho')
// O assunto conta o que ainda vem, não o que já desembarcou.
check('o assunto não conta o que já chegou', dailyReport({
  cards: [
    card({ id: 'v', cliente: 'VEM', valor: 1000, fabrica: '2026-10-28' }),
    card({ id: 'c', cliente: 'CHEGOU', valor: 9000, fabrica: '2026-09-02',
      chegou: '2026-10-16', extra: { status: 'Arrived' } }),
  ],
  previous: [], today: '2026-10-16',
}).subject, 'Panorama do dia — R$ 1.000 a caminho')
check('sem mudança, sem bloco âmbar', quieto.html.includes('O que mudou'), false)
check('conta quem está sem email', quieto.html.includes('1 de 3 pedidos têm cliente sem email'), true)

const agitado = dailyReport({
  cards,
  previous: [{ card_id: 'a2', client_name: 'MARIA DOLORES', month: '2026-12', value_brl: 16020 }],
  today: '2026-10-09',
})
check('assunto com mudança', agitado.subject, 'Panorama do dia — 1 pedido mudou de mês')
check('o bloco aparece', agitado.html.includes('O que mudou'), true)
check('com a direção certa', agitado.html.includes('dezembro &rarr; <b>novembro</b>'), true)
// 'a1' e 'a3' não estavam no retrato de ontem, então entram como novos — é o
// comportamento certo e o teste existe para que ninguém o "conserte".
check('os que não estavam no retrato entram como novos',
  agitado.moves.filter((m) => m.tipo === 'novo').length, 2)

// A chegada manda no assunto: é a única mudança que encerra a espera.
const comChegada = dailyReport({
  cards: [
    card({ id: 'a1', cliente: 'RIZZI', valor: 59200, fabrica: '2026-10-28' }),
    card({ id: 'q', cliente: 'QUEEN', valor: 92000, fabrica: '2026-09-02',
      chegou: '2026-10-16', extra: { status: 'Arrived' } }),
  ],
  previous: [
    { card_id: 'a1', client_name: 'RIZZI', month: '2026-12', value_brl: 59200, status: 'Placed' },
    { card_id: 'q', client_name: 'QUEEN', month: '2026-10', value_brl: 92000, status: 'Shipped' },
  ],
  today: '2026-10-16',
})
check('o assunto anuncia a chegada', comChegada.subject,
  'Panorama do dia — 1 pedido chegou ao Brasil')
check('a chegada vem em primeiro no bloco', comChegada.moves[0].cliente, 'QUEEN')
// Quem já desembarcou sai do "a caminho": contar junto inflava o número do
// topo com dinheiro que já chegou.
check('o topo separa o que chegou',
  comChegada.html.includes('R$ 59.200 em 1 pedido a caminho · R$ 92.000 já chegou'), true)
check('e sem chegada nenhuma não inventa a frase',
  quieto.html.includes('já chegou') || quieto.html.includes('já chegaram'), false)

// A largura segue o número de meses: com seis, as duas últimas colunas
// caíam para a segunda linha e o kanban deixava de ser lido de uma vez.
const largo = dailyReport({
  cards: [
    card({ id: 'm1', fabrica: '2026-09-01' }), card({ id: 'm2', fabrica: '2026-10-01' }),
    card({ id: 'm3', fabrica: '2026-11-01' }), card({ id: 'm4', fabrica: '2026-12-01' }),
    card({ id: 'm5', fabrica: '2027-01-01' }), card({ id: 'm6', fabrica: '2027-02-01' }),
  ],
  previous: [], today: '2026-11-08',
})
check('seis meses pedem largura para seis', largo.html.includes('max-width:880px'), true)
check('e a tabela continua fluida', largo.html.includes('width:100%'), true)
check('três meses não esticam além do mínimo',
  dailyReport({ cards, previous: [], today: '2026-10-09' }).html.includes('max-width:600px'), true)
// Sem teto, doze meses dariam uma tabela que não cabe em caixa de entrada
// nenhuma — aí quebrar em duas linhas é melhor que encolher a letra.
const muitos = Array.from({ length: 14 }, (_, n) => card({
  id: `x${n}`, fabrica: `2026-${String((n % 12) + 1).padStart(2, '0')}-01`,
}))
check('muitos meses param no teto',
  dailyReport({ cards: muitos, previous: [], today: '2026-11-08' }).html.includes('max-width:1180px'), true)

const texto = dailyReport({ cards, previous: [], today: '2026-10-09' }).text
check('a versão em texto traz os meses', texto.includes('Dezembro 2026'), true)
check('e os clientes', texto.includes('RIZZI — R$ 59.200'), true)
check('sem etiqueta de HTML no texto', /<[a-z/]/i.test(texto), false)

// Nome de cliente com marcação vira texto, nunca HTML.
const perigo = dailyReport({
  cards: [card({ id: 'z', cliente: '<b>A & B</b>', valor: 10, fabrica: '2026-11-01' })],
  previous: [], today: '2026-10-09',
})
check('nome escapado', perigo.html.includes('&lt;b&gt;A &amp; B&lt;/b&gt;'), true)
check('nenhuma etiqueta vazada', perigo.html.includes('<b>A & B</b>'), false)

for (const [nome, corpo] of [['html', quieto.html], ['texto', quieto.text]]) {
  check(`sem undefined no ${nome}`, corpo.includes('undefined'), false)
  check(`sem NaN no ${nome}`, corpo.includes('NaN'), false)
}
check('o email declara português', quieto.html.includes('lang="pt-BR"'), true)
check('e proíbe tradução automática', quieto.html.includes('translate="no"'), true)
// Sem flexbox nem float: nenhum dos dois sobrevive no Outlook.
check('sem flexbox', /display:\s*flex/.test(quieto.html), false)
check('sem float', /float:\s*(left|right)/.test(quieto.html), false)

console.log(bad === 0 ? `\n${'Tudo certo.'}\n` : `\n${bad} falha(s).\n`)
process.exit(bad === 0 ? 0 : 1)
