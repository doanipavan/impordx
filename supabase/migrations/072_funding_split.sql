-- O preço de compra deixa de ser um número só e passa a ser três: ORIGINAL,
-- BANCO e CHINA. É o que os dois papéis que o fornecedor manda já dizem, e que
-- hoje alguém lê de dois PDFs e redigita no email da Valéria.
--
--   ORIGINAL  o preço negociado de verdade            (acertos)
--   BANCO     o que a proforma declara e sai por T/T  (proforma)
--   CHINA     a diferença, acertada localmente em RMB
--
-- Os dois fornecedores dividem assim. A diferença entre eles não é a divisão,
-- é a comissão: o Carlos é agente da Sconcept e cobra 10% sobre o original; a
-- DEQI é a própria fábrica e não tem agente, então a comissão dela é 0%. Por
-- isso a comissão mora no fornecedor e não no preço: embutida no preço ela
-- apareceria nos 73 cards da DEQI, onde não existe.
--
-- A fatia do banco NÃO é um percentual guardado. Ela é o que a proforma
-- daquele pedido declara, e varia muito — 17,7% do total no ORD-2026-10121,
-- 45,5% no PO 002744, 7,7% no ORD-2026-10086. Qualquer padrão guardado estaria
-- errado em todos os três.
--
-- NADA aqui é somado e gravado. O total do banco, o da China e a comissão são
-- calculados em `src/lib/funding.ts` a cada leitura, pela mesma razão que o
-- prazo de entrega nunca foi gravado: a regra já mudou enquanto era escrita, e
-- um valor gravado continuaria respondendo com a regra morta em todo card
-- antigo.
--
-- As três tabelas são SÓ DA REDANTEX, e isso não é zelo: a política de SELECT
-- de `cards` e de `card_items` tem condição `true`, então todo autenticado lê
-- toda coluna de toda linha — RLS filtra linha, não coluna. Uma coluna
-- `bank_price_usd` em `card_items` entregaria ao fornecedor o que a Redantex
-- declara contra o que paga. E `suppliers` também não serve de casa para a
-- comissão: lá a política deixa cada fornecedor ler a própria linha, então a
-- DEQI leria a comissão dela. Mesma regra de `card_item_pricing` (025),
-- `card_shipping` (070) e `card_payments`.

-- ---------------------------------------------------------------- fornecedor

create table if not exists supplier_payment (
  supplier_id       uuid primary key references suppliers(id) on delete cascade,

  -- 0.1000 = 10%. Sobre o ORIGINAL de todas as peças, inclusive as já pagas:
  -- no ORD-2026-10121 a comissão de US$ 421,11 é 10% dos US$ 4.211,11 que
  -- incluem as bandejas compradas em GZ e Yiwu.
  commission_rate   numeric(6,4) not null default 0 check (commission_rate >= 0 and commission_rate < 1),

  -- A perna do banco: sempre em dólar, sempre uma empresa de Hong Kong.
  bank_currency     text not null default 'USD',
  bank_beneficiary  text,
  bank_name         text,
  bank_address      text,
  bank_swift        text,
  bank_account      text,

  -- A perna da China: em yuan, conta pessoal. A moeda é o motivo de existir
  -- esta metade separada — a instrução que chega na Valéria é em RMB, não em
  -- dólar, e converter à mão na hora do email é onde o erro de câmbio nasce.
  china_currency    text not null default 'CNY',
  china_beneficiary text,
  china_bank        text,
  china_account     text,

  note              text,
  updated_by        uuid references users(id),
  updated_at        timestamptz not null default now()
);

alter table supplier_payment enable row level security;

create policy "Redantex reads supplier payment"  on supplier_payment
  for select using (current_user_is_redantex());
create policy "Redantex writes supplier payment" on supplier_payment
  for all    using (current_user_is_redantex()) with check (current_user_is_redantex());

-- ---------------------------------------------------------------------- item

create table if not exists card_item_funding (
  item_id         uuid primary key references card_items(id) on delete cascade,

  -- O preço unitário da proforma. O ORIGINAL continua em
  -- `card_items.unit_price_usd`, onde sempre esteve. CHINA não é coluna: é
  -- ORIGINAL menos BANCO, e guardar uma subtração é guardar uma chance de ela
  -- discordar das duas parcelas.
  bank_price_usd  numeric(12,4),

  -- A mercadoria já foi paga fora deste acerto — as bandejas compradas à vista
  -- em Guangzhou e Yiwu, marcadas "Pago" no acertos. Ela continua custando, e
  -- continua pagando comissão, mas não entra de novo no numerário; e como a
  -- proforma ainda a declara, o que o banco paga por ela vira crédito contra a
  -- perna da China.
  prepaid         boolean not null default false,

  updated_by      uuid references users(id),
  updated_at      timestamptz not null default now()
);

alter table card_item_funding enable row level security;

create policy "Redantex reads item funding"  on card_item_funding
  for select using (current_user_is_redantex());
create policy "Redantex writes item funding" on card_item_funding
  for all    using (current_user_is_redantex()) with check (current_user_is_redantex());

-- ---------------------------------------------------------------------- card

create table if not exists card_funding (
  card_id       uuid primary key references cards(id) on delete cascade,

  -- A taxa do dia, do acertos. 6,67 no ORD-2026-10121. Guardada porque é a
  -- taxa que foi combinada naquele acerto, não a de hoje.
  fx_rate_cny   numeric(10,4),

  -- O que não é de nenhuma peça: frete entre fábricas, viagem. Entra na perna
  -- da China. Fica em zero até alguém digitar, e `extra_note` existe para que
  -- um valor sem explicação não apareça no email da Valéria.
  extra_usd     numeric(12,2) not null default 0,
  extra_note    text,

  note          text,
  requested_at  timestamptz,
  requested_by  uuid references users(id),
  updated_by    uuid references users(id),
  updated_at    timestamptz not null default now()
);

alter table card_funding enable row level security;

create policy "Redantex reads card funding"  on card_funding
  for select using (current_user_is_redantex());
create policy "Redantex writes card funding" on card_funding
  for all    using (current_user_is_redantex()) with check (current_user_is_redantex());

-- --------------------------------------------------------------------- carimbo

create or replace function stamp_funding_update() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;

create trigger supplier_payment_stamp   before update on supplier_payment
  for each row execute function stamp_funding_update();
create trigger card_item_funding_stamp  before update on card_item_funding
  for each row execute function stamp_funding_update();
create trigger card_funding_stamp       before update on card_funding
  for each row execute function stamp_funding_update();
