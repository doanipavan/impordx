// A disputa de qualidade: quem abre, quem responde, e quem nem sabe que existe.
//
//   node_modules/.bin/jiti scripts/check-disputes.ts
//
// A disputa é o primeiro lugar do hub onde os dois lados escrevem no mesmo
// registro, e é por isso que ela precisa de prova. O painel dentro do card
// esconde os botões de quem é `viewer`, e isso é conveniência — esconder campo
// não protege nada, como `value_brl` já ensinou. Quem decide é a política de
// `disputes`, e é ela que este script prova, com os logins de verdade, numa
// transação desfeita no fim.
//
// Sete perguntas no banco:
//
//   1. A Redantex abre.
//   2. O fornecedor não abre — e a recusa LEVANTA 42501, que chega ao
//      navegador como "new row violates row-level security policy" se o hook
//      não traduzir.
//   3. O fornecedor não muda o acordo — e essa recusa vem VAZIA, sem erro, que
//      é a metade perigosa: sem checar `!data` a tela diria que salvou.
//   4. O fornecedor lê a disputa do pedido dele.
//   5. E não lê a do pedido de outro fornecedor — nem sabe que existe.
//   6. O fornecedor RESPONDE no fio. Sem isso a disputa não serve para nada.
//   7. A mensagem da disputa não cai no fio do card: os dois moram na mesma
//      tabela, separados por `dispute_id`, e é esse filtro que a tela aplica.
//
// E duas perguntas puras, sem banco: a cor dos quatro estados, e a garantia de
// que nada em real entrou na tabela. A segunda é a que importa a longo prazo —
// no dia em que alguém quiser registrar o que o problema custou à Redantex, o
// lugar é tabela própria com política própria, como o preço de venda por item
// em 025. Uma coluna `custo_brl` aqui seria lida inteira pelo fornecedor.

import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { DISPUTE_STATUS_COLORS, DisputeStatus } from '../src/types'

const { Client } = createRequire(join(homedir(), '.rdx-dbtool/db.mjs'))('pg')

let bad = 0
function check(label: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}: ${JSON.stringify(got)}${ok ? '' : ` (esperado ${JSON.stringify(want)})`}`)
}

// --------------------------------------------------------------------------
// A cor: três famílias, as mesmas do hub inteiro
// --------------------------------------------------------------------------
const ESTADOS: DisputeStatus[] = ['Open', 'Agreed', 'Resolved', 'Dropped']
check('todo estado tem cor', ESTADOS.filter((s) => !DISPUTE_STATUS_COLORS[s]), [])
check('em curso é âmbar',
  [DISPUTE_STATUS_COLORS.Open, DISPUTE_STATUS_COLORS.Agreed].map((c) => c.includes('amber')),
  [true, true])
check('cumprida é verde', DISPUTE_STATUS_COLORS.Resolved.includes('green'), true)
check('encerrada sem custo é neutra', DISPUTE_STATUS_COLORS.Dropped.includes('slate'), true)
// Vermelho é "Overdue" no vocabulário do hub. Uma disputa em negociação é
// trabalho correndo, não alarme — se virar vermelha, passa a competir com o
// atraso de entrega pelo mesmo significado.
check('nenhum estado usa vermelho',
  ESTADOS.filter((s) => /red|rose/.test(DISPUTE_STATUS_COLORS[s])), [])

async function main() {
  const url = readFileSync(join(homedir(), '.rdx-db-url'), 'utf8').trim()
  const db = new Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
  await db.connect()

  // ------------------------------------------------------------------------
  // Nada em real na tabela
  // ------------------------------------------------------------------------
  const { rows: colunas } = await db.query(`
    select column_name from information_schema.columns
     where table_name = 'disputes'`)
  const emReal = colunas
    .map((c: { column_name: string }) => c.column_name)
    .filter((n: string) => /brl|real|margem|margin/i.test(n))
  check('nenhuma coluna em real na tabela que o fornecedor lê', emReal, [])

  const { rows: [antes] } = await db.query('select count(*)::int as n from disputes')

  await db.query('begin')

  // Cada tentativa corre no seu próprio savepoint: a recusa que levanta erro
  // aborta a transação inteira, e sem isso a primeira derrubaria as seguintes.
  let n = 0
  const comoUsuario = async (uid: string, sql: string, args: unknown[] = []) => {
    const sp = `p${++n}`
    await db.query(`savepoint ${sp}`)
    await db.query(`select set_config('request.jwt.claims',
      json_build_object('sub', $1::text)::text, true)`, [uid])
    await db.query("select set_config('role', 'authenticated', true)")
    await db.query('set local role authenticated')
    try {
      const r = await db.query(sql, args)
      await db.query('reset role')
      await db.query(`release savepoint ${sp}`)
      return { rows: r.rows, erro: null as string | null }
    } catch (err) {
      await db.query(`rollback to savepoint ${sp}`)
      await db.query('reset role')
      return { rows: [], erro: (err as { code?: string }).code ?? 'erro' }
    }
  }

  // Os logins de verdade: a Redantex, e dois fornecedores diferentes. São dois
  // de propósito — com um só, "o fornecedor lê a sua" e "não lê a do outro"
  // seriam a mesma pergunta.
  const { rows: contas } = await db.query(`
    select u.id, u.role, s.short_name
      from users u left join suppliers s on s.id = u.supplier_id
     where u.role in ('admin', 'viewer') and (u.role = 'admin' or u.supplier_id is not null)
     order by u.role`)
  const redantex = contas.find((c: { role: string }) => c.role === 'admin')?.id
  const fornecedores = contas.filter((c: { role: string }) => c.role === 'viewer')
  check('há um login Redantex e pelo menos dois de fornecedor',
    [Boolean(redantex), fornecedores.length >= 2], [true, true])

  // Um pedido de cada fornecedor. O do segundo pode não existir — eles foram
  // cadastrados em 17 dez 2026 e ainda não têm pedido — e aí a pergunta 5 se
  // responde pelo lado de quem não tem nenhum card, que serve igual.
  const dono = fornecedores[0]
  const outro = fornecedores[1]
  const { rows: [card] } = await db.query(`
    select c.id, c.title from cards c
     where c.supplier_id = (select supplier_id from users where id = $1)
       and coalesce(c.archived, false) = false
     order by c.created_at desc limit 1`, [dono.id])
  check('o fornecedor dono tem um pedido para a disputa cair em cima',
    Boolean(card), true)

  // 1. A Redantex abre
  const aberta = await comoUsuario(redantex!, `
    insert into disputes (card_id, problem, quantity, opened_by)
    values ($1, 'Teste: logo torto em parte da tiragem', 200, $2)
    returning id, status`, [card.id, redantex])
  check('Redantex abre a disputa', aberta.rows.length, 1)
  check('e ela nasce em Open', aberta.rows[0]?.status, 'Open')
  const disputaId = aberta.rows[0]?.id

  // 2. O fornecedor não abre
  const tentativa = await comoUsuario(dono.id, `
    insert into disputes (card_id, problem) values ($1, 'Teste do fornecedor')
    returning id`, [card.id])
  check('o fornecedor não abre disputa', tentativa.rows.length, 0)
  check('e a recusa do insert é um erro de política', tentativa.erro, '42501')

  // 3. O fornecedor não escreve o acordo
  const mexida = await comoUsuario(dono.id, `
    update disputes set credit_usd = 9999, status = 'Resolved'
     where id = $1 returning id`, [disputaId])
  check('o fornecedor não muda o acordo', mexida.rows.length, 0)
  check('e a recusa do update vem vazia, sem erro', mexida.erro, null)

  // 4. O fornecedor lê a sua
  const leitura = await comoUsuario(dono.id,
    'select count(*)::int as n from disputes where id = $1', [disputaId])
  check('o fornecedor lê a disputa do pedido dele', leitura.rows[0]?.n, 1)

  // 5. E não lê a de outro fornecedor
  const vizinho = await comoUsuario(outro.id,
    'select count(*)::int as n from disputes where id = $1', [disputaId])
  check('o outro fornecedor não vê que ela existe', vizinho.rows[0]?.n, 0)

  // 6. O fornecedor responde no fio — é para isso que a disputa existe
  const resposta = await comoUsuario(dono.id, `
    insert into comments (card_id, user_id, body, dispute_id)
    values ($1, $2, 'Teste: vamos refazer as 200 peças', $3)
    returning id`, [card.id, dono.id, disputaId])
  check('o fornecedor responde na disputa', resposta.rows.length, 1)

  // 7. E a resposta não aparece no fio do card
  const fioDoCard = await comoUsuario(redantex!, `
    select count(*)::int as n from comments
     where card_id = $1 and dispute_id is null and body like 'Teste:%'`, [card.id])
  check('a mensagem da disputa fica fora do fio do card', fioDoCard.rows[0]?.n, 0)
  const fioDaDisputa = await comoUsuario(redantex!, `
    select count(*)::int as n from comments where dispute_id = $1`, [disputaId])
  check('e dentro do fio da disputa', fioDaDisputa.rows[0]?.n, 1)

  // Apagar o card leva a disputa junto — o mesmo que já acontece com comentário
  // e anexo. Vale saber: é por isso que a tela de disputas não precisa tratar
  // card ausente como regra, e por que arquivar continua sendo melhor que
  // apagar quando há uma reclamação registrada.
  const apagado = await comoUsuario(redantex!,
    'delete from cards where id = $1 returning id', [card.id])
  if (apagado.rows.length) {
    const { rows: [sobrou] } = await db.query(
      'select count(*)::int as n from disputes where id = $1', [disputaId])
    check('apagar o card leva a disputa junto', sobrou.n, 0)
  } else {
    console.log('ok    (o card não pôde ser apagado nesta conta — cascata não testada)')
  }

  await db.query('rollback')

  const { rows: [depois] } = await db.query('select count(*)::int as n from disputes')
  check('a tabela ficou como estava', depois.n, antes.n)

  await db.end()
  console.log(bad ? `\n${bad} falha(s).` : '\nTudo certo.')
  process.exit(bad ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
