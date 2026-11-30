// Os gatilhos que decidem o que chega ao cliente.
//
//   node_modules/.bin/jiti scripts/check-client-notices.ts
//
// O que se verifica aqui não é formatação de email — é **quando** o hub
// resolve escrever para um cliente. Errar isso não quebra nada: manda uma
// mensagem a mais, ou de menos, para alguém que paga a conta. Foi assim que o
// aviso de data passou semanas anunciando mudanças que o cliente não via.

import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { LOGISTICS_TARGET_DAYS } from '../src/lib/utils'

const { Client } = createRequire(join(homedir(), '.rdx-dbtool/db.mjs'))('pg')

let bad = 0
function check(label: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}: ${JSON.stringify(got)}${ok ? '' : ` (esperado ${JSON.stringify(want)})`}`)
}

async function main() {
  const url = readFileSync(join(homedir(), '.rdx-db-url'), 'utf8').trim()
  const db = new Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
  await db.connect()

  // -------------------------------------------------------------------------
  // A trava dos 50 dias
  // -------------------------------------------------------------------------
  // `arrival_band` precisa dos 50 dias para saber em que terço de mês a
  // chegada cai, e a meta mora em `LOGISTICS_TARGET_DAYS`, no código. São
  // duas cópias do mesmo número em linguagens diferentes; esta é a trava.
  const { rows: [fn] } = await db.query(
    "select prosrc as src from pg_proc where proname = 'arrival_band'")
  const naFuncao = [...String(fn.src).matchAll(/p_ready \+ (\d+)/g)].map((m) => Number(m[1]))
  check('a função usa um número só', [...new Set(naFuncao)].length, 1)
  check('e é a meta de logística do código', naFuncao[0], LOGISTICS_TARGET_DAYS)

  // -------------------------------------------------------------------------
  // A faixa: o que o cliente lê
  // -------------------------------------------------------------------------
  const banda = async (d: string) =>
    (await db.query('select arrival_band($1::date) as b', [d])).rows[0].b

  // Os casos reais que motivaram a mudança: seis e sete dias de atraso que
  // não mudavam uma palavra do que o cliente lia.
  check('+6 dias dentro da mesma faixa',
    await banda('2026-11-25') === await banda('2026-12-01'), true)
  check('+7 dias ainda na mesma faixa',
    await banda('2026-11-14') === await banda('2026-11-21'), true)
  // E o contrário: um dia só pode mudar tudo, quando cruza o fim de um terço.
  check('+1 dia que cruza a faixa',
    await banda('2026-11-21') === await banda('2026-11-22'), false)
  check('+7 dias cruzando a faixa',
    await banda('2026-11-25') === await banda('2026-12-02'), false)
  check('sem data da fábrica não há faixa', await banda(null as never), null)

  // -------------------------------------------------------------------------
  // O gatilho, num card de verdade, desfeito no fim
  // -------------------------------------------------------------------------
  await db.query('begin')
  await db.query(`select set_config('request.jwt.claims',
    json_build_object('sub', (select id::text from users where role='admin' limit 1))::text, true)`)

  // Um card com cliente que tem email — sem isso nada é enfileirado, e o
  // teste passaria por engano.
  const { rows: [alvo] } = await db.query(`
    select c.ref_number, c.id from cards c join clients cl on cl.id = c.client_id
     where c.board = 'orders' and not c.archived
       -- Qualquer etapa de que o cliente pode ouvir falar: fixar em 'Placed'
       -- fazia o teste quebrar sozinho quando alguém movia o quadro.
       and c.status in ('Placed', 'In Production', 'Ready to Ship', 'Collected', 'Shipped')
       and btrim(coalesce(cl.email,'')) <> '' and c.delivery_date is not null
     limit 1`)
  check('há um card com cliente avisável', !!alvo?.id, true)

  // Conta a diferença, não o total: a fila é de produção e já tem avisos de
  // verdade. Um teste que exige fila vazia quebra sozinho no dia em que o
  // sistema começa a funcionar — que é o dia em que ele mais precisa passar.
  const total = async () => (await db.query(
    "select count(*)::int as n from email_outbox where card_id = $1 and kind = 'date-change'",
    [alvo.id])).rows[0].n
  const partida = await total()
  const naFila = async () => (await total()) - partida

  // `guard_delivery_date` exige um motivo junto da data nova — a fábrica
  // sempre explica, e o hub não deixa remarcar em silêncio.
  const remarcar = (dias: number) => db.query(
    `update cards set delivery_date = delivery_date + ($2::int),
            delivery_date_change_reason = 'conferência automática'
      where id = $1`, [alvo.id, dias])

  // Os saltos saem da data real do card, não de números fixos. Quantos dias
  // cabem dentro da mesma faixa depende de onde a data cai no terço do mês:
  // fixar "seis dias" fazia o teste passar por coincidência e quebrar quando
  // o card escolhido mudava.
  const { rows: [saltos] } = await db.query(`
    select max(k) filter (where arrival_band(delivery_date) = arrival_band(delivery_date + k)) as fica,
           min(k) filter (where arrival_band(delivery_date) <> arrival_band(delivery_date + k)) as sai
      from cards, generate_series(1, 40) as k
     where id = $1`, [alvo.id])
  check('há um salto que fica na faixa', saltos.fica > 0, true)
  check('e um que sai dela', saltos.sai > 0, true)

  await remarcar(saltos.fica)
  check(`${saltos.fica} dias dentro da faixa não escrevem ao cliente`, await naFila(), 0)

  await remarcar(saltos.sai - saltos.fica + 1)
  check('cruzar a faixa escreve, uma vez', await naFila(), 1)

  // Segunda remarcação com o aviso ainda na fila: continua um email, porque
  // ele relê o card na hora de enviar e sai com a data mais recente.
  await remarcar(40)
  check('a segunda remarcação não vira um segundo email', await naFila(), 1)

  await db.query('rollback')

  // Nada do teste sobreviveu.
  const { rows: [sobrou] } = await db.query(
    "select count(*)::int as n from email_outbox where card_id = $1 and kind = 'date-change'",
    [alvo.id])
  check('a fila ficou como estava', sobrou.n, partida)

  // -------------------------------------------------------------------------
  // Quem nunca pode receber
  // -------------------------------------------------------------------------
  // Estas três já foram conferência de texto: liam o código-fonte da função
  // atrás das frases certas. Passaram a falhar quando as travas mudaram de
  // função sem mudar de efeito — o teste estava medindo onde a regra mora, e
  // não se ela vale. Agora é o comportamento, num card de verdade, desfeito
  // no fim.
  await db.query('begin')
  await db.query(`select set_config('request.jwt.claims',
    json_build_object('sub', (select id::text from users where role='admin' limit 1))::text, true)`)

  const fila = async (id: string) => (await db.query(
    "select count(*)::int as n from email_outbox where card_id = $1 and kind = 'date-change'",
    [id])).rows[0].n

  // Cliente sem email: apagar o email do cliente deste card e remarcar.
  const { rows: [semEmail] } = await db.query(`
    select c.id, c.client_id from cards c join clients cl on cl.id = c.client_id
     where c.board = 'orders' and not c.archived and c.delivery_date is not null
       and c.status in ('Placed','In Production','Ready to Ship','Collected','Shipped')
       and btrim(coalesce(cl.email,'')) <> '' limit 1`)
  if (semEmail?.id) {
    const antesDisso = await fila(semEmail.id)
    await db.query('update clients set email = null where id = $1', [semEmail.client_id])
    await db.query(`update cards set delivery_date = delivery_date + 45,
             delivery_date_change_reason = 'conferência automática' where id = $1`, [semEmail.id])
    check('cliente sem email nunca entra na fila', await fila(semEmail.id), antesDisso)
  }

  // Antes de Placed: o cliente nunca ouviu falar em data nenhuma.
  const { rows: [cedo] } = await db.query(`
    select c.id from cards c join clients cl on cl.id = c.client_id
     where c.board = 'orders' and not c.archived and c.delivery_date is not null
       and btrim(coalesce(cl.email,'')) <> '' limit 1`)
  if (cedo?.id) {
    // Um card novo em etapa anterior a Placed, em vez de empurrar um
    // existente para trás: os portões de etapa não deixam voltar, e desligar
    // o portão exigiria ser dono da tabela — além de testar o portão errado.
    const { rows: [novo] } = await db.query(`
      insert into cards (board, status, title, priority, created_by, client_id,
                         client_name, delivery_date, supplier_id)
      select 'orders', 'Purchasing', 'conferência automática', 'medium', created_by,
             client_id, client_name, current_date + 60, supplier_id
        from cards where id = $1
      returning id`, [cedo.id])
    await db.query(`update cards set delivery_date = delivery_date + 45,
             delivery_date_change_reason = 'conferência automática' where id = $1`, [novo.id])
    check('e um pedido antes de Placed também não', await fila(novo.id), 0)
  }

  await db.query('rollback')

  // Esta continua sendo leitura de código, e de propósito: o que se afirma é
  // que a função engole o próprio erro, e um aviso que falha em silêncio não
  // deixa rastro nenhum para um teste de comportamento observar.
  const { rows: fontes } = await db.query(`
    select prosrc as src from pg_proc
     where proname in ('enqueue_client_date_change', 'enqueue_client_notice',
                       'enqueue_on_shipping_change')`)
  check('as três portas do aviso engolem o próprio erro',
    fontes.filter((f: { src: string }) => String(f.src).includes('exception when others then')).length,
    fontes.length)

  // -------------------------------------------------------------------------
  // Todo cliente novo existe, em vez de ficar só como texto
  // -------------------------------------------------------------------------
  // A tabela de clientes foi semeada uma vez e ninguém cuidou do dia
  // seguinte: card novo com nome novo ficava sem vínculo, e sem vínculo não
  // há onde guardar o email. O cliente nascia impossível de avisar, e o
  // defeito crescia um cliente por vez, sem dar sinal.
  await db.query('begin')
  await db.query(`select set_config('request.jwt.claims',
    json_build_object('sub', (select id::text from users where role='admin' limit 1))::text, true)`)

  const { rows: [modelo] } = await db.query(
    "select * from cards where board = 'orders' limit 1")
  const criar = async (nome: string) => (await db.query(`
    insert into cards (board, status, title, priority, client_name, created_by, supplier_id,
                       ref_number, ref_root)
    values ('quotes', 'Requested', 'teste de vínculo', 'medium', $1, $2, $3,
            'TST-' || substr(md5(random()::text), 1, 8), 'tst')
    returning client_id`, [nome, modelo.created_by, modelo.supplier_id])).rows[0].client_id

  const inedito = `ZZ Cliente Novo ${Math.floor(Math.random() * 1e6)}`
  const id1 = await criar(inedito)
  check('card com nome novo nasce vinculado', !!id1, true)

  // O mesmo nome não cria um segundo cliente — é o índice único por nome, e
  // é o que impede o cadastro de virar uma lista de grafias.
  const id2 = await criar(inedito.toUpperCase())
  check('o mesmo nome em outra caixa reusa o cliente', id2, id1)

  const { rows: [quantos] } = await db.query(
    'select count(*)::int as n from clients where upper(btrim(name)) = upper($1)', [inedito])
  check('e não duplica a linha', quantos.n, 1)

  // Cliente que já existe é reusado, não recriado.
  const { rows: [velho] } = await db.query(
    "select id, name from clients where btrim(coalesce(email,'')) <> '' limit 1")
  check('nome que já existe aponta para a linha existente', await criar(velho.name), velho.id)

  await db.query('rollback')

  const { rows: [restou] } = await db.query(
    "select count(*)::int as n from clients where name like 'ZZ Cliente Novo%'")
  check('o teste não deixou cliente para trás', restou.n, 0)

  // E, depois do conserto, nenhum card ficou órfão.
  const { rows: [orfaos] } = await db.query(`
    select count(*)::int as n from cards
     where client_id is null and btrim(coalesce(client_name, '')) <> ''`)
  check('nenhum card com nome de cliente sem vínculo', orfaos.n, 0)

  // -------------------------------------------------------------------------
  // A prévia: quem pediu recebe, o cliente nunca
  // -------------------------------------------------------------------------
  await db.query('begin')
  await db.query(`select set_config('request.jwt.claims',
    json_build_object('sub', (select id::text from users where role='admin' limit 1))::text, true)`)

  const { rows: [eu] } = await db.query(
    "select email from users where role = 'admin' limit 1")
  const { rows: [qualquer] } = await db.query(
    "select id from cards where board = 'orders' and not archived limit 1")

  const { rows: [p] } = await db.query(
    "select preview_queue($1, 'stage:Placed') as para", [qualquer.id])
  // O destinatário não é parâmetro da função: sai de auth.uid(). É o que
  // impede isto de virar um jeito de mandar o email de um cliente, com nome,
  // valor e prazo dentro, para um endereço escolhido por quem chamou.
  check('a prévia vai para quem pediu', p.para, eu.email)

  const { rows: [linha] } = await db.query(
    `select kind, to_email, preview from email_outbox
      where card_id = $1 and preview order by created_at desc limit 1`, [qualquer.id])
  check('marcada como prévia', linha.preview, true)
  check('com o tipo prefixado', linha.kind, 'preview:stage:Placed')
  check('e endereçada a mim', linha.to_email, eu.email)

  await db.query("select preview_queue($1, 'stage:Placed')", [qualquer.id])
  const { rows: [duas] } = await db.query(
    'select count(*)::int as n from email_outbox where card_id = $1 and preview', [qualquer.id])
  // Duas prévias da mesma etapa podem coexistir: o índice que impede o aviso
  // repetido vale para `stage:%`, e prévia não é aviso.
  check('duas prévias da mesma etapa convivem', duas.n, 2)

  // A exceção esperada aborta a transação inteira em Postgres, então vai
  // dentro de um savepoint — senão tudo depois dela falha por tabela.
  let recusou = ''
  await db.query('savepoint tentativa')
  try {
    await db.query("select preview_queue($1, 'stage:Inventado')", [qualquer.id])
  } catch (err) {
    recusou = (err as Error).message
    await db.query('rollback to savepoint tentativa')
  }
  check('tipo desconhecido é recusado', recusou.includes('Unknown notice kind'), true)

  // -------------------------------------------------------------------------
  // O alcance de quem entrou tarde
  // -------------------------------------------------------------------------
  const { rows: [cli] } = await db.query(`
    select cl.id, count(*)::int as pedidos
      from clients cl join cards c on c.client_id = cl.id
     where btrim(coalesce(cl.email,'')) <> '' and c.board = 'orders' and not c.archived
       and c.status in ('Placed','In Production','Ready to Ship','Collected','Shipped')
     group by cl.id limit 1`)
  const { rows: [alcance] } = await db.query('select client_catchup($1) as n', [cli.id])
  check('alcança um pedido por card', alcance.n, cli.pedidos)

  const { rows: [tipo] } = await db.query(
    `select kind, preview from email_outbox
      where client_id = $1 and not preview order by created_at desc limit 1`, [cli.id])
  // Usa o lembrete, que é exatamente "onde seu pedido está", em vez de
  // inventar um aviso novo para dizer a mesma coisa.
  check('o alcance usa o lembrete', tipo.kind, 'reminder')
  check('e não é prévia', tipo.preview, false)

  const { rows: [denovo] } = await db.query('select client_catchup($1) as n', [cli.id])
  check('chamar de novo não duplica', denovo.n, 0)

  // -------------------------------------------------------------------------
  // O lembrete automático não confunde prévia com aviso
  // -------------------------------------------------------------------------
  await db.query('rollback')
  await db.query('begin')
  await db.query(`select set_config('request.jwt.claims',
    json_build_object('sub', (select id::text from users where role='admin' limit 1))::text, true)`)

  const vencidos = async () =>
    (await db.query('select count(*)::int as n from orders_needing_reminder(15)')).rows[0].n
  const antesDaPrevia = await vencidos()
  const { rows: [umVencido] } = await db.query(
    'select card_id from orders_needing_reminder(15) limit 1')
  if (umVencido) {
    await db.query("select preview_queue($1, 'reminder')", [umVencido.card_id])
    // Um cliente que recebeu só uma prévia — que nem foi para ele — continua
    // em silêncio há quinze dias.
    check('prévia não cala o lembrete do cliente', await vencidos(), antesDaPrevia)
  }
  await db.query('rollback')

  const { rows: [limpo] } = await db.query('select count(*)::int as n from email_outbox where preview')
  check('nenhuma prévia sobreviveu ao teste', limpo.n, 0)

  await db.end()
  console.log(bad === 0 ? '\nTudo certo.\n' : `\n${bad} falha(s).\n`)
  process.exit(bad === 0 ? 0 : 1)
}
main()
