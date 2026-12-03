-- =============================================================================
-- Soft Anestesia — Migração 0038: confirmação de consulta por WhatsApp e
-- contagem de uso dos botões
-- =============================================================================
-- 1) whatsapp_mensagens — registro das mensagens de confirmação enviadas pela
--    função `whatsapp` (Edge Function) e da resposta do paciente.
--      * Só a função grava (service role). O app LÊ, por RLS, apenas as linhas
--        das clínicas do usuário (app.org_ids()): nada passa de um ambiente
--        para outro.
--      * Não guarda texto clínico: guarda a referência do compromisso, o
--        token opaco do botão, o estado e a resposta (confirmar/remarcar/
--        cancelar). O telefone fica só como os 4 últimos dígitos.
-- 2) ui_uso_botoes — contagem diária de cliques por ação do sistema (ex.:
--    "financeiro.editar"), por usuário e clínica. Sem argumentos, sem dado de
--    paciente: só o nome da ação e quantas vezes.
--      * Grava só pela função app_registrar_uso_botoes, que confere que a
--        pessoa é da clínica e que o nome da ação é um identificador simples.
--      * Lê só o programador, pela prog_uso_botoes.
-- Cria duas tabelas e quatro funções; não altera dado, tabela ou permissão
-- existente.
-- =============================================================================

create table if not exists public.whatsapp_mensagens (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations(id) on delete cascade,
  agenda_ref       text not null check (length(agenda_ref) between 1 and 120),
  token            text not null unique check (token ~ '^[A-Za-z0-9_-]{16,64}$'),
  tipo             text not null default 'confirmacao' check (tipo in ('confirmacao')),
  telefone_final   text check (telefone_final is null or telefone_final ~ '^[0-9]{4}$'),
  wa_message_id    text,
  estado           text not null default 'enviada'
                   check (estado in ('enviada', 'entregue', 'lida', 'falhou', 'respondida')),
  resposta         text check (resposta is null or resposta in ('confirmar', 'remarcar', 'cancelar')),
  erro             text check (erro is null or length(erro) <= 300),
  enviada_por      uuid references auth.users(id),
  created_at       timestamptz not null default now(),
  respondida_em    timestamptz,
  aplicada_em      timestamptz
);
create index if not exists ix_whatsapp_mensagens_org on public.whatsapp_mensagens(organization_id, created_at desc);
create index if not exists ix_whatsapp_mensagens_agenda on public.whatsapp_mensagens(organization_id, agenda_ref);
create index if not exists ix_whatsapp_mensagens_wamid on public.whatsapp_mensagens(wa_message_id);

alter table public.whatsapp_mensagens enable row level security;
revoke all on table public.whatsapp_mensagens from public, anon, authenticated;
grant select on table public.whatsapp_mensagens to authenticated;
drop policy if exists whatsapp_mensagens_sel on public.whatsapp_mensagens;
create policy whatsapp_mensagens_sel on public.whatsapp_mensagens
  for select to authenticated
  using (organization_id in (select app.org_ids()));

-- o app marca que já aplicou a resposta na agenda (só esse campo, só da clínica)
create or replace function public.app_whatsapp_resposta_aplicada(p_id uuid)
returns boolean
language plpgsql security definer volatile
set search_path = pg_catalog, public, app, auth
as $fn$
begin
  if auth.uid() is null then
    raise exception 'Entre na nuvem.' using errcode = 'insufficient_privilege';
  end if;
  update public.whatsapp_mensagens m
     set aplicada_em = coalesce(m.aplicada_em, now())
   where m.id = p_id
     and m.organization_id in (select app.org_ids());
  return found;
end
$fn$;
revoke all on function public.app_whatsapp_resposta_aplicada(uuid) from public, anon, authenticated;
grant execute on function public.app_whatsapp_resposta_aplicada(uuid) to authenticated;

create table if not exists public.ui_uso_botoes (
  organization_id  uuid not null references public.organizations(id) on delete cascade,
  user_id          uuid not null references auth.users(id) on delete cascade,
  dia              date not null,
  acao             text not null check (acao ~ '^[A-Za-z_][A-Za-z0-9_.]{0,79}$'),
  vezes            integer not null default 0 check (vezes >= 0),
  primary key (organization_id, user_id, dia, acao)
);
alter table public.ui_uso_botoes enable row level security;
revoke all on table public.ui_uso_botoes from public, anon, authenticated;

create or replace function public.app_registrar_uso_botoes(p_org uuid, p_itens jsonb)
returns integer
language plpgsql security definer volatile
set search_path = pg_catalog, public, app, auth
as $fn$
declare
  v_n integer := 0;
  v_item jsonb;
  v_acao text;
  v_dia date;
  v_vezes integer;
begin
  if auth.uid() is null or p_org is null or not exists (select 1 from app.org_ids() o where o = p_org) then
    raise exception 'Clínica inválida para esta conta.' using errcode = 'insufficient_privilege';
  end if;
  if jsonb_typeof(p_itens) is distinct from 'array' or jsonb_array_length(p_itens) > 500 then
    raise exception 'Lote inválido.' using errcode = 'invalid_parameter_value';
  end if;
  for v_item in select * from jsonb_array_elements(p_itens) loop
    v_acao := v_item->>'acao';
    v_dia := nullif(v_item->>'dia', '')::date;
    v_vezes := least(greatest(coalesce((v_item->>'vezes')::integer, 0), 0), 10000);
    if v_acao is null or v_acao !~ '^[A-Za-z_][A-Za-z0-9_.]{0,79}$' or v_dia is null
       or v_dia < current_date - 31 or v_dia > current_date + 1 or v_vezes = 0 then
      continue;
    end if;
    insert into public.ui_uso_botoes as u (organization_id, user_id, dia, acao, vezes)
    values (p_org, auth.uid(), v_dia, v_acao, v_vezes)
    on conflict (organization_id, user_id, dia, acao)
    do update set vezes = least(u.vezes + excluded.vezes, 1000000);
    v_n := v_n + 1;
  end loop;
  return v_n;
end
$fn$;
revoke all on function public.app_registrar_uso_botoes(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.app_registrar_uso_botoes(uuid, jsonb) to authenticated;

create or replace function public.prog_uso_botoes(p_dias integer default 30)
returns table(organization_id uuid, acao text, vezes bigint, usuarios bigint, ultimo_dia date)
language plpgsql security definer stable
set search_path = pg_catalog, public, app, auth
as $fn$
#variable_conflict use_column
begin
  if auth.uid() is null or not app.eh_programador() then
    raise exception 'Apenas o programador pode ver o uso dos botões.'
      using errcode = 'insufficient_privilege';
  end if;
  return query
  select u.organization_id, u.acao, sum(u.vezes)::bigint, count(distinct u.user_id)::bigint, max(u.dia)
    from public.ui_uso_botoes u
   where u.dia >= current_date - least(greatest(coalesce(p_dias, 30), 1), 365)
   group by u.organization_id, u.acao;
end
$fn$;
revoke all on function public.prog_uso_botoes(integer) from public, anon, authenticated;
grant execute on function public.prog_uso_botoes(integer) to authenticated;
