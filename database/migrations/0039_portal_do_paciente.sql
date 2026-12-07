-- =============================================================================
-- Soft Anestesia — Migração 0039: Portal do paciente
-- =============================================================================
-- Página pública (portal.html) aberta por um link GERAL da clínica, sem login.
-- Tudo o que vem de fora passa pela função `portal` (Edge Function, service
-- role), que só mostra horários LIVRES e só grava pedidos; o app da clínica
-- lê, por RLS, apenas as linhas das clínicas do usuário (app.org_ids()).
--
-- 1) portal_config — horários liberados, regras e textos da clínica.
--      * Lê: membros da clínica. Grava: app_portal_salvar_config, que exige
--        gestor ou alguém da lista de editores (escolhida pelo gestor).
--      * `restritos`: hashes de quem a clínica bloqueou para agendar
--        (app_portal_restritos); o portal recusa esse paciente antes de
--        mostrar qualquer horário.
-- 2) portal_pedidos — agendamentos feitos pelo paciente (com os dados que ele
--    informou, o aceite da LGPD e a lista dos anexos enviados).
--      * Um horário só pode ter UM pedido ativo (índice único parcial).
--      * Lista de espera: pedido sem horário (status 'espera'); a clínica
--        marca 'espera_atendida' quando encaixa o paciente.
-- 3) portal_documentos — documentos que a clínica disponibiliza ao paciente
--    (o TCLE para assinar, ou um documento só para baixar) e a trilha de
--    evidências da assinatura (hash do PDF, hash da assinatura, data e hora).
--      * O paciente chega ao documento só com CPF + data de nascimento; o
--        CPF fica guardado como hash (sha256 com a clínica), nunca aberto.
-- 4) portal_sessoes / portal_tentativas — sessão curta do paciente (token
--    guardado como hash) e contagem de tentativas para bloquear quem tenta
--    adivinhar.
-- 5) Bucket privado `portal-paciente` — PDFs, assinaturas, selfies e anexos.
--    Sem policy para usuários: só a função (service role) lê e grava; o app
--    baixa pela função, que confere a clínica.
-- Cria tabelas e funções novas; não altera dado, tabela nem permissão
-- existente.
-- =============================================================================

create table if not exists public.portal_config (
  organization_id   uuid primary key references public.organizations(id) on delete cascade,
  ativo             boolean not null default false,
  nome_exibicao     text check (nome_exibicao is null or length(nome_exibicao) <= 120),
  confirmacao       text not null default 'aprovacao' check (confirmacao in ('auto', 'aprovacao')),
  antecedencia_h    integer not null default 24 check (antecedencia_h between 0 and 720),
  janela_dias       integer not null default 60 check (janela_dias between 1 and 365),
  prazo_alteracao_h integer not null default 24 check (prazo_alteracao_h between 0 and 720),
  tipos             jsonb not null default '[]'::jsonb check (jsonb_typeof(tipos) = 'array'),
  regras            jsonb not null default '[]'::jsonb check (jsonb_typeof(regras) = 'array'),
  bloqueios         jsonb not null default '[]'::jsonb check (jsonb_typeof(bloqueios) = 'array'),
  lgpd_texto        text check (lgpd_texto is null or length(lgpd_texto) <= 6000),
  editores          uuid[] not null default '{}',
  -- pacientes com agendamento bloqueado pela clínica: só hashes (CPF ou
  -- nome + nascimento, com a clínica), nunca o dado aberto
  restritos         text[] not null default '{}'
                    check (cardinality(restritos) <= 5000 and array_to_string(restritos, ',') ~ '^([0-9a-f]{64}(,[0-9a-f]{64})*)?$'),
  updated_at        timestamptz not null default now(),
  updated_by        uuid references auth.users(id)
);

create table if not exists public.portal_pedidos (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations(id) on delete cascade,
  protocolo        text not null unique check (protocolo ~ '^[A-Z0-9]{6,12}$'),
  tipo             text not null check (length(tipo) between 1 and 40),
  inicio           timestamptz,
  fim              timestamptz check (fim > inicio),
  local            text check (local is null or length(local) <= 120),
  status           text not null default 'aguardando'
                   check (status in ('aguardando', 'confirmado', 'recusado', 'cancelado_paciente', 'cancelado_clinica', 'espera', 'espera_atendida')),
  cpf_hash         text not null check (cpf_hash ~ '^[0-9a-f]{64}$'),
  nascimento       date not null,
  paciente         jsonb not null check (jsonb_typeof(paciente) = 'object'),
  lgpd_aceite_em   timestamptz not null,
  lgpd_texto_hash  text check (lgpd_texto_hash is null or lgpd_texto_hash ~ '^[0-9a-f]{64}$'),
  anexos           jsonb not null default '[]'::jsonb check (jsonb_typeof(anexos) = 'array'),
  alteracoes       jsonb not null default '[]'::jsonb check (jsonb_typeof(alteracoes) = 'array'),
  anexo_token_hash text check (anexo_token_hash is null or anexo_token_hash ~ '^[0-9a-f]{64}$'),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  processado_em    timestamptz,
  agenda_ref       text check (agenda_ref is null or length(agenda_ref) <= 120),
  -- lista de espera: sem horário; quem tem horário tem início e fim
  constraint ck_portal_pedidos_horario check ((inicio is null) = (fim is null) and
    (inicio is not null or status in ('espera', 'espera_atendida', 'cancelado_paciente', 'cancelado_clinica')))
);
create index if not exists ix_portal_pedidos_org on public.portal_pedidos(organization_id, inicio);
create index if not exists ix_portal_pedidos_pend on public.portal_pedidos(organization_id) where processado_em is null;
create index if not exists ix_portal_pedidos_pessoa on public.portal_pedidos(organization_id, cpf_hash, nascimento);
-- um horário, um pedido ativo: a corrida entre dois pacientes termina aqui
create unique index if not exists ux_portal_pedidos_horario on public.portal_pedidos(organization_id, inicio)
  where status in ('aguardando', 'confirmado');

create table if not exists public.portal_documentos (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations(id) on delete cascade,
  tipo             text not null check (tipo in ('tcle', 'documento')),
  titulo           text not null check (length(titulo) between 1 and 120),
  ref              text check (ref is null or length(ref) <= 120),
  cpf_hash         text not null check (cpf_hash ~ '^[0-9a-f]{64}$'),
  nascimento       date not null,
  primeiro_nome    text check (primeiro_nome is null or length(primeiro_nome) <= 60),
  pdf_path         text not null check (length(pdf_path) between 1 and 300),
  pdf_hash         text not null check (pdf_hash ~ '^[0-9a-f]{64}$'),
  status           text not null default 'pendente'
                   check (status in ('pendente', 'disponivel', 'assinado', 'assinado_govbr', 'cancelado')),
  metodo           text check (metodo is null or metodo in ('soft', 'govbr')),
  assinado_path    text check (assinado_path is null or length(assinado_path) <= 300),
  evidencias       jsonb not null default '{}'::jsonb check (jsonb_typeof(evidencias) = 'object'),
  criado_por       uuid references auth.users(id),
  created_at       timestamptz not null default now(),
  assinado_em      timestamptz,
  processado_em    timestamptz
);
create index if not exists ix_portal_documentos_org on public.portal_documentos(organization_id, created_at desc);
create index if not exists ix_portal_documentos_pessoa on public.portal_documentos(organization_id, cpf_hash, nascimento);
create index if not exists ix_portal_documentos_pend on public.portal_documentos(organization_id) where processado_em is null;

create table if not exists public.portal_sessoes (
  token_hash       text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  organization_id  uuid not null references public.organizations(id) on delete cascade,
  cpf_hash         text not null check (cpf_hash ~ '^[0-9a-f]{64}$'),
  nascimento       date not null,
  expira_em        timestamptz not null
);
create index if not exists ix_portal_sessoes_expira on public.portal_sessoes(expira_em);

create table if not exists public.portal_tentativas (
  id               bigint generated always as identity primary key,
  organization_id  uuid not null references public.organizations(id) on delete cascade,
  chave            text not null check (chave ~ '^[a-z]{2,12}:[0-9a-f]{64}$'),
  falhou           boolean not null default true,
  em               timestamptz not null default now()
);
create index if not exists ix_portal_tentativas on public.portal_tentativas(organization_id, chave, em desc);

-- RLS: o app só LÊ as linhas da própria clínica; ninguém grava direto ---------
alter table public.portal_config     enable row level security;
alter table public.portal_pedidos    enable row level security;
alter table public.portal_documentos enable row level security;
alter table public.portal_sessoes    enable row level security;
alter table public.portal_tentativas enable row level security;
revoke all on table public.portal_config, public.portal_pedidos, public.portal_documentos,
  public.portal_sessoes, public.portal_tentativas from public, anon, authenticated;
grant select on table public.portal_config, public.portal_pedidos, public.portal_documentos to authenticated;

drop policy if exists portal_config_sel on public.portal_config;
create policy portal_config_sel on public.portal_config
  for select to authenticated using (organization_id in (select app.org_ids()));
drop policy if exists portal_pedidos_sel on public.portal_pedidos;
create policy portal_pedidos_sel on public.portal_pedidos
  for select to authenticated using (organization_id in (select app.org_ids()));
drop policy if exists portal_documentos_sel on public.portal_documentos;
create policy portal_documentos_sel on public.portal_documentos
  for select to authenticated using (organization_id in (select app.org_ids()));

-- quem pode mudar os horários: o gestor, ou quem o gestor pôs na lista --------
create or replace function public.app_portal_salvar_config(p_org uuid, p_cfg jsonb)
returns boolean
language plpgsql security definer volatile
set search_path = pg_catalog, public, app, auth
as $fn$
declare
  v_gestor boolean;
  v_atual  public.portal_config;
begin
  if auth.uid() is null then
    raise exception 'Entre na nuvem.' using errcode = 'insufficient_privilege';
  end if;
  if p_org is null or p_org not in (select app.org_ids()) then
    raise exception 'Você não pertence a esta clínica.' using errcode = 'insufficient_privilege';
  end if;
  if p_cfg is null or jsonb_typeof(p_cfg) <> 'object' then
    raise exception 'Configuração inválida.' using errcode = 'invalid_parameter_value';
  end if;
  v_gestor := app.has_role(p_org, array['gestor']);
  select * into v_atual from public.portal_config where organization_id = p_org;
  if not v_gestor and not (auth.uid() = any (coalesce(v_atual.editores, '{}'))) then
    raise exception 'Só o gestor ou quem ele autorizou muda os horários.' using errcode = 'insufficient_privilege';
  end if;
  insert into public.portal_config as c (organization_id, ativo, nome_exibicao, confirmacao, antecedencia_h,
      janela_dias, prazo_alteracao_h, tipos, regras, bloqueios, lgpd_texto, editores, updated_at, updated_by)
  values (p_org,
      coalesce((p_cfg->>'ativo')::boolean, false),
      nullif(p_cfg->>'nome_exibicao', ''),
      coalesce(p_cfg->>'confirmacao', 'aprovacao'),
      coalesce((p_cfg->>'antecedencia_h')::integer, 24),
      coalesce((p_cfg->>'janela_dias')::integer, 60),
      coalesce((p_cfg->>'prazo_alteracao_h')::integer, 24),
      coalesce(p_cfg->'tipos', '[]'::jsonb),
      coalesce(p_cfg->'regras', '[]'::jsonb),
      coalesce(p_cfg->'bloqueios', '[]'::jsonb),
      nullif(p_cfg->>'lgpd_texto', ''),
      -- a lista de editores só o GESTOR muda
      case when v_gestor and p_cfg ? 'editores'
           then array(select (jsonb_array_elements_text(p_cfg->'editores'))::uuid)
           else coalesce(v_atual.editores, '{}') end,
      now(), auth.uid())
  on conflict (organization_id) do update set
      ativo = excluded.ativo, nome_exibicao = excluded.nome_exibicao, confirmacao = excluded.confirmacao,
      antecedencia_h = excluded.antecedencia_h, janela_dias = excluded.janela_dias,
      prazo_alteracao_h = excluded.prazo_alteracao_h, tipos = excluded.tipos, regras = excluded.regras,
      bloqueios = excluded.bloqueios, lgpd_texto = excluded.lgpd_texto, editores = excluded.editores,
      updated_at = now(), updated_by = auth.uid();
  return true;
end
$fn$;
revoke all on function public.app_portal_salvar_config(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.app_portal_salvar_config(uuid, jsonb) to authenticated;

-- a equipe mantém a lista de quem não pode agendar pelo site (bloqueio do
-- cadastro). Só hashes; qualquer membro da clínica que agenda pode atualizar.
create or replace function public.app_portal_restritos(p_org uuid, p_hashes text[])
returns boolean
language plpgsql security definer volatile
set search_path = pg_catalog, public, app, auth
as $fn$
begin
  if auth.uid() is null then
    raise exception 'Entre na nuvem.' using errcode = 'insufficient_privilege';
  end if;
  if p_org is null or not app.has_role(p_org, array['gestor', 'anestesiologista', 'auxiliar']) then
    raise exception 'Sem permissão para esta clínica.' using errcode = 'insufficient_privilege';
  end if;
  insert into public.portal_config as c (organization_id, restritos, updated_at, updated_by)
  values (p_org, coalesce(p_hashes, '{}'), now(), auth.uid())
  on conflict (organization_id) do update set restritos = excluded.restritos, updated_at = now(), updated_by = auth.uid();
  return true;
end
$fn$;
revoke all on function public.app_portal_restritos(uuid, text[]) from public, anon, authenticated;
grant execute on function public.app_portal_restritos(uuid, text[]) to authenticated;

-- a equipe decide o pedido (confirmar / recusar / cancelar) e marca o que já
-- entrou na Agenda
create or replace function public.app_portal_pedido_decidir(p_id uuid, p_status text, p_agenda_ref text)
returns boolean
language plpgsql security definer volatile
set search_path = pg_catalog, public, app, auth
as $fn$
begin
  if auth.uid() is null then
    raise exception 'Entre na nuvem.' using errcode = 'insufficient_privilege';
  end if;
  if p_status is not null and p_status not in ('confirmado', 'recusado', 'cancelado_clinica', 'espera_atendida') then
    raise exception 'Situação inválida.' using errcode = 'invalid_parameter_value';
  end if;
  update public.portal_pedidos p
     set status = coalesce(p_status, p.status),
         agenda_ref = coalesce(nullif(p_agenda_ref, ''), p.agenda_ref),
         processado_em = now(),
         updated_at = now()
   where p.id = p_id
     and p.organization_id in (select app.org_ids());
  return found;
end
$fn$;
revoke all on function public.app_portal_pedido_decidir(uuid, text, text) from public, anon, authenticated;
grant execute on function public.app_portal_pedido_decidir(uuid, text, text) to authenticated;

create or replace function public.app_portal_documento_processado(p_id uuid)
returns boolean
language plpgsql security definer volatile
set search_path = pg_catalog, public, app, auth
as $fn$
begin
  if auth.uid() is null then
    raise exception 'Entre na nuvem.' using errcode = 'insufficient_privilege';
  end if;
  update public.portal_documentos d
     set processado_em = coalesce(d.processado_em, now())
   where d.id = p_id
     and d.organization_id in (select app.org_ids());
  return found;
end
$fn$;
revoke all on function public.app_portal_documento_processado(uuid) from public, anon, authenticated;
grant execute on function public.app_portal_documento_processado(uuid) to authenticated;

-- bucket privado: sem policy para usuários (só a função, com service role) ----
insert into storage.buckets (id, name, public)
values ('portal-paciente', 'portal-paciente', false)
on conflict (id) do nothing;
