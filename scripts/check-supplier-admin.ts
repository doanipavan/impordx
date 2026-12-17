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
// A cor segue o nome, não a posição na lista: cadastrar um quinto não pode
// repintar os quatro que já estavam lá.
check('a cor não muda com maiúsculas',
  supplierAccent('nacional').dot, supplierAccent('Nacional').dot)

// Duas cores só são duas cores se dá para separá-las olhando.
//
// A conta é a distância em OKLab ×100, e o piso de 15 é o mesmo que um
// validador de paleta usa para visão normal. Foi ele que pegou o erro: DJ
// tinha nascido ciano, a 5,6 do azul da DEQI, e Noma fúcsia, a 14,0 do
// violeta da Sconcept — quatro fornecedores que no Gantt eram dois pares.
// A paleta de status (verde, âmbar, vermelho, neutro) está fora do jogo, e o
// que sobra é estreito, então isto precisa ser medido a cada cor nova.
const PISO = 15
const srgb = (v: number) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
function oklab(hex: string): [number, number, number] {
  const r = srgb(parseInt(hex.slice(1, 3), 16))
  const g = srgb(parseInt(hex.slice(3, 5), 16))
  const b = srgb(parseInt(hex.slice(5, 7), 16))
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
          1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
          0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s]
}
function distancia(a: string, b: string): number {
  const x = oklab(a), y = oklab(b)
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) * 100
}

const NOMEADOS = ['DEQI', 'Sconcept', 'DJ', 'Noma']
const perto: string[] = []
for (let i = 0; i < NOMEADOS.length; i++) {
  for (let j = i + 1; j < NOMEADOS.length; j++) {
    const d = distancia(supplierAccent(NOMEADOS[i]).stroke, supplierAccent(NOMEADOS[j]).stroke)
    if (d < PISO) perto.push(`${NOMEADOS[i]}×${NOMEADOS[j]} ${d.toFixed(1)}`)
  }
}
check('nenhum par de fornecedores abaixo do piso de 15', perto, [])
// E nenhum deles pode encostar no cinza de "card sem fornecedor", que é o
// único outro significado que uma bolinha carrega.
const noCinza = NOMEADOS.filter((n) =>
  distancia(supplierAccent(n).stroke, supplierAccent(null).stroke) < PISO)
check('nenhum encosta no cinza de "sem fornecedor"', noCinza, [])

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
