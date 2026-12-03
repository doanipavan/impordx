-- O aviso passa a guardar de onde veio.
--
-- Hoje a notificação diz que algo aconteceu e nunca o quê: «Ashley commented
-- on "RABLÉ"». Para mostrar o conteúdo sem abrir o card, a tela precisa chegar
-- na linha que originou o aviso — e ela não era guardada em lugar nenhum.
--
-- Duas colunas e não uma `source_id` genérica, de propósito: com chave
-- estrangeira de verdade o PostgREST aninha a linha na mesma consulta, e
-- `on delete set null` resolve o comentário apagado sem deixar o aviso órfão
-- apontando para o nada.
--
-- `old_value`/`new_value` repetem a forma de `activity_logs`, que o projeto já
-- usa, e existem pela etapa: a mensagem diz para onde o card foi, nunca de
-- onde saiu, e o gatilho tem `old.status` na mão e o estava jogando fora.

alter table notifications
  add column if not exists comment_id    uuid references comments(id)    on delete set null,
  add column if not exists attachment_id uuid references attachments(id) on delete set null,
  add column if not exists old_value     text,
  add column if not exists new_value     text;

create index if not exists notifications_comment_idx
  on notifications (comment_id) where comment_id is not null;
create index if not exists notifications_attachment_idx
  on notifications (attachment_id) where attachment_id is not null;

-- ---------------------------------------------------------------------------
-- Os gatilhos passam a anotar a origem.
--
-- O resto de cada função fica exatamente como estava, `exception when others`
-- incluído: um aviso nunca pode ser o motivo de um comentário ou um upload
-- falhar, e agora menos ainda, porque há mais uma coisa que pode dar errado.
-- ---------------------------------------------------------------------------

create or replace function notify_on_comment() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
declare
  v_actor text;
  v_title text;
  v_mentioned uuid[] := '{}';
begin
  select u.full_name into v_actor from users u where u.id = new.user_id;
  select c.title into v_title from cards c where c.id = new.card_id;

  select coalesce(array_agg(distinct u.id), '{}') into v_mentioned
    from users u
   where u.full_name in (select (regexp_matches(new.body, '@\[([^\]]+)\]', 'g'))[1]);

  insert into notifications (user_id, card_id, actor_id, type, message, comment_id)
  select m, new.card_id, new.user_id, 'mention',
         coalesce(v_actor,'Someone') || ' mentioned you in "' || coalesce(v_title,'a card') || '"',
         new.id
    from unnest(v_mentioned) as m where m <> new.user_id;

  insert into notifications (user_id, card_id, actor_id, type, message, comment_id)
  select distinct p, new.card_id, new.user_id, 'comment',
         coalesce(v_actor,'Someone') || ' commented on "' || coalesce(v_title,'a card') || '"',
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

create or replace function notify_on_attachment() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
declare
  v_author text;
  v_title  text;
begin
  select u.full_name into v_author from users u where u.id = new.user_id;
  select c.title into v_title from cards c where c.id = new.card_id;

  insert into notifications (user_id, card_id, actor_id, type, message, attachment_id)
  select distinct p, new.card_id, new.user_id, 'attachment',
         coalesce(v_author,'Someone') || ' added ' || coalesce(new.filename,'a file')
           || ' to "' || coalesce(v_title,'a card') || '"',
         new.id
    from (
      select c.created_by         as p from cards c where c.id = new.card_id
      union select c.salesperson_id     from cards c where c.id = new.card_id
      union select c.project_manager_id from cards c where c.id = new.card_id
      union select cm.user_id           from comments cm where cm.card_id = new.card_id
      union select s.id from card_supplier_users(new.card_id) s
    ) participants
   where p is not null and p <> new.user_id;

  return new;
-- Engole o próprio erro, pela mesma razão dos outros dois: um aviso não pode
-- ser o motivo de um upload falhar. Uploads já falharam sozinhos o bastante.
exception when others then
  raise warning 'notify_on_attachment failed for attachment %: %', new.id, sqlerrm;
  return new;
end;
$function$;

create or replace function notify_on_status_change() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
declare
  v_actor text;
  v_actor_id uuid := auth.uid();
begin
  if new.status is not distinct from old.status then return new; end if;
  select u.full_name into v_actor from users u where u.id = v_actor_id;

  -- A etapa de onde saiu só existe aqui dentro: `cards` guarda a atual, e o
  -- histórico grava só o destino. Sem isto, nenhuma tela consegue desenhar a
  -- seta completa depois.
  insert into notifications (user_id, card_id, actor_id, type, message, old_value, new_value)
  select distinct p, new.id, v_actor_id, 'status_change',
         coalesce(v_actor,'Someone') || ' moved "' || coalesce(new.title,'a card') || '" to ' || status_label(new.status),
         status_label(old.status), status_label(new.status)
    from (
      select c.created_by         as p from cards c where c.id = new.id
      union select c.salesperson_id     from cards c where c.id = new.id
      union select c.project_manager_id from cards c where c.id = new.id
      union select cm.user_id           from comments cm where cm.card_id = new.id
      -- Purchasing e Commercial são a entrada interna da Redantex: o fornecedor
      -- não vê essas colunas no quadro dele, e avisá-lo de uma etapa que ele
      -- não consegue encontrar é ruído — e conta mais do que ele deve saber.
      union select s.id from card_supplier_users(new.id) s
             where new.status not in ('Purchasing', 'Commercial', 'Arrived')
    ) participants
   where p is not null and (v_actor_id is null or p <> v_actor_id);

  return new;
exception when others then
  raise warning 'notify_on_status_change failed for card %: %', new.id, sqlerrm;
  return new;
end;
$function$;

-- ---------------------------------------------------------------------------
-- O que já está lá.
--
-- O gatilho roda na mesma transação do comentário, então os dois carimbos de
-- tempo são idênticos — medido: 0,000 s de diferença em 1.408 avisos. O elo
-- abaixo é recuperação exata, não aproximação, e só escreve onde existe um
-- único candidato.
--
-- Os anexos enviados em lote ficam de fora: quatro arquivos no mesmo segundo
-- não dizem qual aviso é de qual, e chutar seria pior que a mensagem atual.
-- ---------------------------------------------------------------------------

update notifications n set comment_id = c.id
  from comments c
 where n.comment_id is null
   and n.type in ('comment','mention')
   and c.card_id = n.card_id and c.user_id = n.actor_id
   and c.created_at between n.created_at - interval '5 s' and n.created_at + interval '5 s'
   and 1 = (select count(*) from comments c2
             where c2.card_id = n.card_id and c2.user_id = n.actor_id
               and c2.created_at between n.created_at - interval '5 s' and n.created_at + interval '5 s');

update notifications n set attachment_id = a.id
  from attachments a
 where n.attachment_id is null
   and n.type = 'attachment'
   and a.card_id = n.card_id and a.user_id = n.actor_id
   and a.created_at between n.created_at - interval '5 s' and n.created_at + interval '5 s'
   and 1 = (select count(*) from attachments a2
             where a2.card_id = n.card_id and a2.user_id = n.actor_id
               and a2.created_at between n.created_at - interval '5 s' and n.created_at + interval '5 s');
