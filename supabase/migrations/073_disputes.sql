-- A disputa: onde um problema de qualidade vira registro, e não conversa solta.
--
-- O pedido chega e vem errado — o logo torto em 200 das 1.000, a cor fora do
-- Pantone, a caixa amassada. Hoje isso vira comentário no card, e seis meses
-- depois ninguém sabe se foram 20 ou 2.000 peças, nem o que ficou acordado.
--
-- Três decisões que estão no desenho desta tabela:
--
-- 1. A disputa NÃO é um quarto quadro. O card continua em Orders. Mudar o
--    `board` tiraria o pedido do Timeline, do Finance, do painel de Vendas e
--    do panorama diário — e o pedido continua real: tem PI, tem saldo, tem
--    mercadoria que chegou. Um pedido sem quadro é o buraco que já engoliu
--    R$ 95.600. A tela Disputes é uma VISÃO sobre os mesmos cards, como o
--    Finance é.
--
-- 2. O acordo é linha nova, nunca correção de preço. Baixar o
--    `unit_price_usd` do item para "consertar" o valor reescreveria a proforma
--    que já foi emitida e em cima da qual os 40% de sinal já saíram. O
--    abatimento mora aqui, como `credit_usd`, e o Finance subtrai. É a mesma
--    razão pela qual `close_card_payment` se recusa a reescrever o que já foi
--    pago.
--
-- 3. O fornecedor vê a disputa inteira. Ele negociou o abatimento — é o
--    dinheiro dele. Por isso não há nada em real aqui: real é margem, e margem
--    não entra em tabela que o fornecedor lê. Se um dia for preciso registrar
--    o que o problema custou à Redantex (frete do reenvio, desconto ao
--    cliente), isso vai para tabela própria com política própria, como o preço
--    de venda por item em 025 — não para uma coluna escondida na tela.

create table if not exists disputes (
  id              uuid primary key default uuid_generate_v4(),
  card_id         uuid not null references cards(id) on delete cascade,

  -- Qual item veio errado. Nulo quer dizer o pedido todo. Dois itens com
  -- problemas diferentes são duas disputas, não uma com lista: cada uma tem o
  -- seu acordo e fecha no seu tempo.
  -- `set null` e não `cascade`: se o item sumir do card, o que se perde é a
  -- referência, não o registro de que houve um problema.
  card_item_id    uuid references card_items(id) on delete set null,

  -- Quatro estados, três cores (as mesmas três do hub inteiro):
  --   Open     âmbar   aberta, aguardando o fornecedor
  --   Agreed   âmbar   acordo feito, crédito ou reenvio a cumprir
  --   Resolved verde   cumprido
  --   Dropped  neutro  não procedia, encerrada sem custo
  status          text not null default 'Open'
                    check (status in ('Open', 'Agreed', 'Resolved', 'Dropped')),

  problem         text not null check (char_length(btrim(problem)) > 0),

  -- Quantas peças. Sem isto a disputa não diz tamanho nenhum.
  quantity        integer check (quantity is null or quantity > 0),

  -- O acordo. Os dois valem ao mesmo tempo quando for o caso — refaz 200 peças
  -- e ainda abate 100 dólares pelo transtorno.
  credit_usd      numeric(12,2) check (credit_usd is null or credit_usd >= 0),
  replacement_qty integer check (replacement_qty is null or replacement_qty > 0),

  -- A data do reenvio é da disputa, e de propósito não mexe no relógio de
  -- entrega do card. O relógio tem dois leitores que não se importam — o do
  -- site e o dos e-mails — e foi exatamente assim que R$ 432 mil foram parar
  -- no mês errado. Quando essa data tiver que virar entrega, são as duas
  -- metades e uma linha no check do relatório.
  replacement_eta date,

  opened_by       uuid references users(id),
  opened_at       timestamptz not null default now(),
  resolved_by     uuid references users(id),
  resolved_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

comment on table disputes is
  'Um problema de qualidade num pedido, o que ficou acordado e se foi cumprido. '
  'O card não sai do quadro: a tela Disputes é uma visão, como o Finance.';

comment on column disputes.credit_usd is
  'O abatimento acordado em dólar. O Finance subtrai do saldo; o preço do item '
  'nunca é reescrito, porque a proforma já foi emitida em cima dele.';

create index if not exists disputes_card_idx on disputes(card_id);
create index if not exists disputes_open_idx on disputes(card_id)
  where status in ('Open', 'Agreed');

drop trigger if exists disputes_updated_at on disputes;
create trigger disputes_updated_at before update on disputes
  for each row execute function update_updated_at();

-- =====================================================================
-- Quem vê, quem escreve
-- =====================================================================
-- Ler: quem enxerga o card enxerga a disputa dele — é o mesmo `can_see_card`
-- que já governa comentário e anexo, então o fornecedor lê as suas e só as
-- suas, sem que nenhuma tela precise lembrar de filtrar.
--
-- Escrever: só a Redantex. O fornecedor responde no fio, não edita o registro
-- — quem reclama é quem recebeu a mercadoria. A recusa do INSERT chega ao
-- navegador como 42501; a do UPDATE chega como zero linhas e nenhum erro, e as
-- duas metades estão tratadas em useDisputes.

alter table disputes enable row level security;

drop policy if exists "Disputes follow their card" on disputes;
create policy "Disputes follow their card"
  on disputes for select to authenticated
  using (can_see_card(card_id));

drop policy if exists "Redantex opens a dispute" on disputes;
create policy "Redantex opens a dispute"
  on disputes for insert to authenticated
  with check (current_user_is_redantex() and can_see_card(card_id));

drop policy if exists "Redantex updates a dispute" on disputes;
create policy "Redantex updates a dispute"
  on disputes for update to authenticated
  using (current_user_is_redantex())
  with check (current_user_is_redantex());

drop policy if exists "Admins delete a dispute" on disputes;
create policy "Admins delete a dispute"
  on disputes for delete to authenticated
  using ((select u.role from users u where u.id = auth.uid()) = 'admin');

-- =====================================================================
-- O fio da disputa
-- =====================================================================
-- Conversa o hub já tem, e ela já segue a visibilidade do card: o fornecedor
-- já lê os comentários dos pedidos dele. Em vez de um segundo chat, a disputa
-- ganha o seu próprio fio dentro da mesma tabela — uma coluna. Menção,
-- notificação e exclusão vêm junto, prontas.
--
-- O preço disso é um filtro obrigatório: sem `dispute_id is null`, o fio do
-- card passa a mostrar as mensagens da disputa misturadas. Está em useComments.

alter table comments add column if not exists dispute_id uuid
  references disputes(id) on delete cascade;

create index if not exists comments_dispute_idx on comments(dispute_id)
  where dispute_id is not null;

comment on column comments.dispute_id is
  'Nulo é o fio do card; preenchido é o fio daquela disputa. Quem consulta o '
  'fio do card precisa filtrar por nulo, ou os dois se misturam.';

-- =====================================================================
-- A foto do defeito
-- =====================================================================
-- Disputa de qualidade sem foto não convence ninguém do outro lado. O anexo já
-- segue o card e já diz o que é (045); falta a categoria.

alter table attachments drop constraint if exists attachments_kind_check;
alter table attachments add constraint attachments_kind_check
  check (kind is null or kind in ('reference', 'sample', 'pi', 'quotation', 'defect'));

-- A mensagem de erro listava as quatro categorias pelo nome.
create or replace function attachments_keep_a_category()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
  if tg_op = 'INSERT' then
    if new.kind is null then
      raise exception 'Every upload needs a category — reference, sample, PI, quotation or defect';
    end if;
  elsif new.kind is null and old.kind is not null then
    raise exception 'A file keeps its category — change it rather than removing it';
  end if;

  -- The verdict follows the category, on arrival and on every change of it.
  if tg_op = 'INSERT' or new.kind is distinct from old.kind then
    if new.kind in ('sample', 'pi') then
      new.review_status := 'pending';
    else
      new.review_status := null;
    end if;
    new.reviewed_at := null;
    new.reviewed_by := null;
    new.review_note := null;
  end if;

  return new;
end;
$function$;

-- =====================================================================
-- Quem fica sabendo
-- =====================================================================

alter table notifications drop constraint if exists notifications_type_check;
alter table notifications add constraint notifications_type_check
  check (type = any (array[
    'comment', 'status_change', 'assignment', 'mention', 'due_soon',
    'delivery_change', 'delivery_set', 'attachment', 'payment_due',
    'client_approved', 'client_changes', 'dispute'
  ]));

-- Abrir uma disputa e fechá-la avisam os dois lados. Como os outros gatilhos
-- de notificação, engole o próprio erro: uma notificação nunca pode ser a
-- razão de uma disputa não ser registrada.
create or replace function notify_on_dispute()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
declare
  v_actor text;
  v_title text;
  v_msg   text;
begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then
    return new;
  end if;

  select u.full_name into v_actor from users u
   where u.id = coalesce(new.resolved_by, new.opened_by);
  select c.title into v_title from cards c where c.id = new.card_id;

  v_msg := case new.status
    when 'Open'     then coalesce(v_actor, 'Someone') || ' opened a quality dispute on "' || coalesce(v_title, 'a card') || '"'
    when 'Agreed'   then 'The dispute on "' || coalesce(v_title, 'a card') || '" has an agreement'
    when 'Resolved' then 'The dispute on "' || coalesce(v_title, 'a card') || '" was resolved'
    else                 'The dispute on "' || coalesce(v_title, 'a card') || '" was dropped'
  end;

  insert into notifications (user_id, card_id, actor_id, type, message)
  select distinct p, new.card_id, coalesce(new.resolved_by, new.opened_by), 'dispute', v_msg
    from (
      select c.created_by         as p from cards c where c.id = new.card_id
      union select c.salesperson_id     from cards c where c.id = new.card_id
      union select c.project_manager_id from cards c where c.id = new.card_id
      union select s.id from card_supplier_users(new.card_id) s
    ) participants
   where p is not null
     and p is distinct from coalesce(new.resolved_by, new.opened_by);

  return new;
exception when others then
  raise warning 'notify_on_dispute failed for dispute %: %', new.id, sqlerrm;
  return new;
end;
$function$;

drop trigger if exists disputes_notify on disputes;
create trigger disputes_notify after insert or update of status on disputes
  for each row execute function notify_on_dispute();

-- A mensagem do comentário dizia "commented on <card>" para toda mensagem.
-- Numa disputa isso manda a pessoa para o fio errado.
create or replace function notify_on_comment()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
declare
  v_actor text;
  v_title text;
  v_onde  text;
  v_mentioned uuid[] := '{}';
begin
  select u.full_name into v_actor from users u where u.id = new.user_id;
  select c.title into v_title from cards c where c.id = new.card_id;
  v_onde := case when new.dispute_id is null then '"' || coalesce(v_title, 'a card') || '"'
                 else 'the dispute on "' || coalesce(v_title, 'a card') || '"' end;

  select coalesce(array_agg(distinct u.id), '{}') into v_mentioned
    from users u
   where u.full_name in (select (regexp_matches(new.body, '@\[([^\]]+)\]', 'g'))[1]);

  insert into notifications (user_id, card_id, actor_id, type, message, comment_id)
  select m, new.card_id, new.user_id, 'mention',
         coalesce(v_actor,'Someone') || ' mentioned you in ' || v_onde,
         new.id
    from unnest(v_mentioned) as m where m <> new.user_id;

  insert into notifications (user_id, card_id, actor_id, type, message, comment_id)
  select distinct p, new.card_id, new.user_id, 'comment',
         coalesce(v_actor,'Someone') || ' commented on ' || v_onde,
         new.id
    from (
      select c.created_by         as p from cards c where c.id = new.card_id
      union select c.salesperson_id     from cards c where c.id = new.card_id
      union select c.project_manager_id from cards c where c.id = new.card_id
      union select cm.user_id           from comments cm where cm.card_id = new.card_id
      union select s.id from card_supplier_users(new.card_id) s
    ) participants
   where p is not null and p <> new.user_id and not (p = any(v_mentioned));

  return new;
exception when others then
  raise warning 'notify_on_comment failed for comment %: %', new.id, sqlerrm;
  return new;
end;
$function$;
