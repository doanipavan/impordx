-- A data de verdade do navio.
--
-- Entre embarcar e chegar são 50 dos 120 dias, e até hoje o hub não sabia nada
-- desse pedaço: calculava "data do fornecedor + 50" e mandava esse número ao
-- cliente. Um pedido que embarcou no prazo e esperou vinte dias por navio só
-- virava problema depois de já ser atraso.
--
-- ETD e ETA NÃO são colunas em `cards`, e isso não é preferência. A política
-- de SELECT de `cards` é `current_user_is_redantex() or supplier_id =
-- current_user_supplier()`: o fornecedor lê a linha dele inteira, todas as
-- colunas. RLS filtra linha, não coluna. Uma coluna `eta` em `cards` entregaria
-- a perna até o Brasil ao DEQI e à Sconcept — a mesma perna que o hub esconde
-- deles no quadro, no card e no `Arrived`. Tabela própria com política própria
-- é o caminho que `card_item_pricing` (025) já abriu.

create table if not exists card_shipping (
  card_id    uuid primary key references cards(id) on delete cascade,
  -- Dias de calendário, como toda data deste hub que vira barra ou prazo.
  -- `timestamptz` aqui voltaria um dia em São Paulo, que é o erro que este
  -- repositório já cometeu de três maneiras.
  etd        date,
  eta        date,
  vessel     text,
  booking    text,
  note       text,
  updated_by uuid references users(id),
  updated_at timestamptz not null default now()
);

comment on table card_shipping is
  'ETD/ETA do embarque. Fora de `cards` porque o fornecedor lê a linha dele '
  'inteira e a perna até o Brasil não é dele.';
comment on column card_shipping.eta is
  'Chegada informada pelo despachante. Manda mais que a previsão (data do '
  'fornecedor + 50) e que o plano (âncora + 120).';

-- O cascade aqui é deliberado e diferente do caso das assinaturas: isto é
-- logística de um card, não a prova de que alguém assinou alguma coisa. Sem o
-- card, não quer dizer nada.

alter table card_shipping enable row level security;

drop policy if exists "Redantex reads shipping" on card_shipping;
create policy "Redantex reads shipping" on card_shipping
  for select using (current_user_is_redantex());

drop policy if exists "Redantex writes shipping" on card_shipping;
create policy "Redantex writes shipping" on card_shipping
  for insert with check (current_user_is_redantex());

drop policy if exists "Redantex updates shipping" on card_shipping;
create policy "Redantex updates shipping" on card_shipping
  for update using (current_user_is_redantex())
  with check (current_user_is_redantex());

-- Sem política de DELETE: a linha some com o card, e não por engano.

-- ---------------------------------------------------------------------------
-- A régua, com o terceiro degrau
-- ---------------------------------------------------------------------------
--
-- plano      âncora + 120           (ninguém falou nada ainda)
-- previsão   data do fornecedor + 50 (o fornecedor deu dia)
-- ETA        a data do despachante   (a carga tem navio)
--
-- Cada degrau manda mais que o de baixo, e o de cima nunca apaga o de baixo:
-- `plannedReady` continua existindo para a data do fornecedor ser julgada
-- contra o dia 60, senão quem atrasa move a própria régua e nunca está
-- atrasado. O mesmo vale aqui — a ETA não apaga a previsão, só manda nela.

-- A faixa de dez dias de um dia qualquer. Era o miolo de `arrival_band`, que
-- só sabia receber a data do fornecedor.
create or replace function band_of_day(p_day date)
returns text
language sql
immutable
as $$
  select case
    when p_day is null then null
    else to_char(p_day, 'YYYY-MM') || '-' ||
         case when extract(day from p_day) <= 10 then '1'
              when extract(day from p_day) <= 20 then '2'
              else '3' end
  end
$$;

-- Mantida com a mesma assinatura e o mesmo resultado de antes: há teste que a
-- compara com `LOGISTICS_TARGET_DAYS` do app, e quebrar isso aqui silenciaria
-- justamente a trava que existe para a cópia não envelhecer.
create or replace function arrival_band(p_ready date)
returns text
language sql
immutable
as $$
  select band_of_day(p_ready + 50)
$$;

-- O dia que o cliente ouve, para um card. A ETA quando existe; senão a data do
-- fornecedor + 50. O plano de 120 dias NÃO entra aqui de propósito: ele
-- depende do relógio do fornecedor, que mora no app, e repetir essa regra em
-- SQL seria a quarta cópia dela. Sem nenhuma das duas datas não há o que
-- avisar, e a função devolve null.
create or replace function card_client_day(p_card uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(s.eta, c.delivery_date + 50)
    from cards c
    left join card_shipping s on s.card_id = c.id
   where c.id = p_card
$$;

comment on function card_client_day is
  'A data de chegada que vale para o cliente: ETA do despachante, ou a '
  'previsão a partir da data do fornecedor. `security definer` porque lê '
  'card_shipping, que o fornecedor não enxerga.';

-- ---------------------------------------------------------------------------
-- O aviso ao cliente passa a ouvir as duas datas
-- ---------------------------------------------------------------------------
--
-- Antes ele só olhava `delivery_date`. Com a ETA mandando, mexer na data do
-- fornecedor pode não mudar nada para o cliente — e mexer na ETA muda tudo.
-- As duas situações agora passam pela mesma porta.

create or replace function enqueue_client_notice(p_card uuid, p_antes date, p_depois date)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  c       cards%rowtype;
  destino text;
  nome    text;
begin
  -- Primeira data não é mudança de data: o cliente não tinha promessa nenhuma
  -- para corrigir.
  if p_antes is null or p_depois is null then return; end if;
  if band_of_day(p_antes) = band_of_day(p_depois) then return; end if;

  select * into c from cards where id = p_card;
  if not found then return; end if;
  if c.board <> 'orders' or c.archived then return; end if;

  -- Antes de Placed ele nunca ouviu falar em data nenhuma.
  if c.status not in ('Placed', 'In Production', 'Ready to Ship',
                      'Collected', 'Shipped') then
    return;
  end if;

  select btrim(cl.email), cl.name into destino, nome
    from clients cl where cl.id = c.client_id;
  if destino is null or destino = '' then return; end if;

  -- Um aviso pendente ainda não saiu e sairá com a data mais recente: a
  -- função de envio relê o card na hora. Duas remarcações na mesma tarde
  -- viram um email, não dois.
  if exists (
    select 1 from email_outbox
     where card_id = p_card and kind = 'date-change' and status = 'pending'
  ) then
    return;
  end if;

  insert into email_outbox (card_id, client_id, card_ref, client_name, to_email, kind)
  values (p_card, c.client_id, c.ref_number, nome, destino, 'date-change');
exception when others then
  -- Um aviso nunca pode ser o motivo de um card não salvar.
  raise warning 'enqueue_client_notice falhou no card %: %', p_card, sqlerrm;
end;
$$;

create or replace function enqueue_client_date_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  eta_atual date;
begin
  if new.board <> 'orders' then return new; end if;
  if new.archived then return new; end if;
  if new.delivery_date is distinct from old.delivery_date then
    select s.eta into eta_atual from card_shipping s where s.card_id = new.id;
    -- Com ETA no card, a data do fornecedor deixou de ser o que o cliente
    -- ouve. Mexer nela não é notícia para ele.
    if eta_atual is not null then return new; end if;
    perform enqueue_client_notice(new.id,
      old.delivery_date + 50, new.delivery_date + 50);
  end if;
  return new;
exception when others then
  raise warning 'enqueue_client_date_change falhou no card %: %', new.id, sqlerrm;
  return new;
end;
$$;

-- E o lado novo: a ETA mudou.
create or replace function enqueue_on_shipping_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  previsao date;
  antes    date;
begin
  select c.delivery_date + 50 into previsao from cards c where c.id = new.card_id;

  -- O que o cliente ouvia antes desta linha existir era a previsão; depois
  -- dela, era a ETA anterior.
  antes := case when tg_op = 'INSERT' then previsao else coalesce(old.eta, previsao) end;

  perform enqueue_client_notice(new.card_id, antes, coalesce(new.eta, previsao));
  return new;
exception when others then
  raise warning 'enqueue_on_shipping_change falhou no card %: %', new.card_id, sqlerrm;
  return new;
end;
$$;

drop trigger if exists trg_shipping_date_change on card_shipping;
create trigger trg_shipping_date_change
  after insert or update of eta on card_shipping
  for each row execute function enqueue_on_shipping_change();

-- Carimbo de quem mexeu, para a mesma pergunta que `delivery_date_changed_at`
-- responde do outro lado.
create or replace function stamp_shipping_update()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_stamp_shipping on card_shipping;
create trigger trg_stamp_shipping
  before update on card_shipping
  for each row execute function stamp_shipping_update();
