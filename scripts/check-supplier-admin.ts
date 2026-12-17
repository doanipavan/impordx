// Cadastrar fornecedor pelo Settings: quem pode, e o que o banco recusa.
//
//   node_modules/.bin/jiti scripts/check-supplier-admin.ts
//
// A tela nova (`src/components/settings/Suppliers.tsx`) esconde o formulário
// de quem não é `admin`, e isso é conveniência — esconder campo não protege
// nada, como `value_brl` já ensinou. Quem decide é a política de `suppliers`,
// e é ela que este script prova, com os logins de verdade, numa transação
// desfeita no fim.
//
// Cinco perguntas:
//
//   1. `admin` cadastra.
//   2. `member` não — e o PostgREST devolve ZERO LINHAS em vez de erro, que é
//      por que o hook checa `!data`. Sem essa checagem, cadastrar sem
//      permissão pareceria ter funcionado.
//   3. O fornecedor (`viewer`) não cadastra, e continua lendo só a si mesmo.
//   4. O nome curto é único sem olhar maiúsculas: "deqi" é recusado.
//   5. Apagar fornecedor que tem pedido é recusado pela chave estrangeira —
//      por isso a tela oferece desligar e não apagar.
//
// E duas perguntas puras, sem banco: a cor do terceiro fornecedor. Desde que
// qualquer admin pode criar, dois cadastrados no mesmo dia cairiam os dois no
// cinza de "sem fornecedor" e ficariam iguais no quadro.

import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { supplierAccent } from '../src/lib/utils'

const { Client } = createRequire(join(homedir(), '.rdx-dbtool/db.mjs'))('pg')

let bad = 0
function check(label: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}: ${JSON.stringify(got)}${ok ? '' : ` (esperado ${JSON.stringify(want)})`}`)
}

// --------------------------------------------------------------------------
// A cor
// --------------------------------------------------------------------------
check('DEQI continua azul', supplierAccent('DEQI').dot, 'bg-sky-600')
check('Sconcept continua violeta', supplierAccent('Sconcept').dot, 'bg-violet-600')
check('card sem fornecedor fica cinza', supplierAccent(null).dot, 'bg-slate-400')
check('fornecedor novo não fica cinza',
  supplierAccent('Nacional').dot === 'bg-slate-400', false)
// Dois nomes diferentes podem cair na mesma cor quando houver mais
// fornecedores que cores — estes dois não caem, e é o par que o Marcus pediu.
check('dois fornecedores novos não ficam iguais',
  supplierAccent('Fornecedor A').dot === supplierAccent('Fornecedor B').dot, false)
// A cor segue o nome, não a posição na lista: cadastrar um terceiro não pode
// repintar os dois que já estavam lá.
check('a cor não muda com maiúsculas',
  supplierAccent('nacional').dot, supplierAccent('Nacional').dot)

async function main() {
  const url = readFileSync(join(homedir(), '.rdx-db-url'), 'utf8').trim()
  const db = new Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
  await db.connect()

  const { rows: [antes] } = await db.query('select count(*)::int as n from suppliers')

  await db.query('begin')

  // Cada tentativa corre dentro do seu próprio savepoint.
  //
  // RLS recusa de dois jeitos: devolvendo zero linhas, ou levantando erro
  // (42501 na política, 23505 no índice único, 23503 na chave estrangeira).
  // Os dois contam como "não pode", e o chamador precisa saber qual foi — é a
  // diferença entre o hook ver `error` ou ver `data: null`. Mas o segundo
  // aborta a transação inteira, e sem o savepoint a primeira recusa derrubaria
  // todas as perguntas seguintes.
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

  const { rows: contas } = await db.query(`
    select role, id from users where role in ('admin', 'member', 'viewer')
     order by role`)
  const umaConta = (papel: string) => contas.find((c: { role: string }) => c.role === papel)?.id
  check('há uma conta de cada papel para testar',
    ['admin', 'member', 'viewer'].map((p) => Boolean(umaConta(p))), [true, true, true])

  // 1. admin cadastra
  const admin = await comoUsuario(umaConta('admin')!, `
    insert into suppliers (name, short_name) values ('Teste Nacional Ltda', 'TesteNac')
    returning id, short_name, active`)
  check('admin cadastra fornecedor', admin.rows.length, 1)
  check('e ele já nasce ativo', admin.rows[0]?.active, true)

  // 2. member não — e sem erro, o que é a parte perigosa
  const member = await comoUsuario(umaConta('member')!, `
    insert into suppliers (name, short_name) values ('Teste Member', 'TesteMem')
    returning id`)
  check('member não cadastra', member.rows.length, 0)
  // Insert e update recusam de jeitos diferentes, e cada um precisa do seu
  // tratamento no hook: o insert bate no WITH CHECK e LEVANTA 42501, que
  // chega ao navegador como a frase ilegível "new row violates row-level
  // security policy"; o update não encontra linha e volta VAZIO, sem erro
  // nenhum. Por isso `useCreateSupplier` traduz o código e `useUpdateSupplier`
  // também checa `!data` — sem a segunda metade, mudar um fornecedor sem
  // permissão pareceria ter funcionado.
  check('a recusa do insert é um erro de política', member.erro, '42501')

  const mudanca = await comoUsuario(umaConta('member')!, `
    update suppliers set name = 'Mexido' where short_name = 'DEQI' returning id`)
  check('member não muda fornecedor', mudanca.rows.length, 0)
  check('e a recusa do update vem vazia, sem erro', mudanca.erro, null)

  // 3. o fornecedor não cadastra e segue lendo só a si mesmo
  const viewer = await comoUsuario(umaConta('viewer')!, `
    insert into suppliers (name, short_name) values ('Teste Viewer', 'TesteVie')
    returning id`)
  check('fornecedor não cadastra fornecedor', viewer.rows.length, 0)

  const leitura = await comoUsuario(umaConta('viewer')!,
    'select count(*)::int as n from suppliers')
  check('e continua lendo uma linha só — a dele', leitura.rows[0]?.n, 1)

  // 4. nome curto único sem olhar maiúsculas
  const repetido = await comoUsuario(umaConta('admin')!, `
    insert into suppliers (name, short_name) values ('Outra DEQI', 'deqi') returning id`)
  check('"deqi" é recusado porque DEQI existe', repetido.erro, '23505')

  // 5. apagar fornecedor com pedido é recusado
  const comPedido = await db.query(
    'select supplier_id from cards where supplier_id is not null limit 1')
  const apagar = await comoUsuario(umaConta('admin')!,
    'delete from suppliers where id = $1', [comPedido.rows[0].supplier_id])
  check('apagar fornecedor com pedido é recusado', apagar.erro, '23503')

  await db.query('rollback')

  const { rows: [depois] } = await db.query('select count(*)::int as n from suppliers')
  check('a tabela ficou como estava', depois.n, antes.n)

  await db.end()
  console.log(bad === 0 ? '\nTudo certo.\n' : `\n${bad} falha(s).\n`)
  process.exit(bad === 0 ? 0 : 1)
}
main()
