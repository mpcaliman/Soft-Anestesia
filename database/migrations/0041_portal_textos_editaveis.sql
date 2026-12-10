-- =============================================================================
-- 0041 — Portal: textos que o paciente lê, editáveis pela clínica
-- =============================================================================
-- portal_config.textos — as mensagens do caminho do paciente no portal
-- (boas-vindas, "Ótima escolha…", tela final, aviso do WhatsApp, dúvidas,
-- autorização de pesquisa científica), o endereço de cada local e o contato
-- da equipe. Objeto JSON só com textos curtos; vazio = o portal usa os textos
-- padrão. Grava só app_portal_textos, com a mesma regra dos horários: o gestor
-- ou quem ele autorizou (editores). A função portal (service role) só lê.
-- Acrescenta uma coluna e uma função; não altera dado, tabela nem permissão
-- existente.
-- =============================================================================

alter table public.portal_config
  add column if not exists textos jsonb not null default '{}'::jsonb;
do $ck$
begin
  if not exists (select 1 from pg_constraint where conname = 'ck_portal_config_textos') then
    alter table public.portal_config add constraint ck_portal_config_textos check (
      jsonb_typeof(textos) = 'object' and length(textos::text) <= 30000
    );
  end if;
end
$ck$;

create or replace function public.app_portal_textos(p_org uuid, p_textos jsonb)
returns boolean
language plpgsql security definer volatile
set search_path = pg_catalog, public, app, auth
as $fn$
declare
  v_gestor boolean;
  v_atual  public.portal_config;
  v_chave  text;
  v_valor  jsonb;
begin
  if auth.uid() is null then
    raise exception 'Entre na nuvem.' using errcode = 'insufficient_privilege';
  end if;
  if p_org is null or p_org not in (select app.org_ids()) then
    raise exception 'Você não pertence a esta clínica.' using errcode = 'insufficient_privilege';
  end if;
  if p_textos is null or jsonb_typeof(p_textos) <> 'object' or length(p_textos::text) > 30000 then
    raise exception 'Textos inválidos.' using errcode = 'invalid_parameter_value';
  end if;
  -- só textos (ou objetos de textos, como o endereço por local) e chaves curtas
  for v_chave, v_valor in select key, value from jsonb_each(p_textos) loop
    if length(v_chave) > 40 or v_chave !~ '^[a-z_]+$' then
      raise exception 'Chave de texto inválida.' using errcode = 'invalid_parameter_value';
    end if;
    if jsonb_typeof(v_valor) not in ('string', 'object') then
      raise exception 'Cada texto deve ser texto.' using errcode = 'invalid_parameter_value';
    end if;
  end loop;
  v_gestor := app.has_role(p_org, array['gestor']);
  select * into v_atual from public.portal_config where organization_id = p_org;
  if not v_gestor and not (auth.uid() = any (coalesce(v_atual.editores, '{}'))) then
    raise exception 'Só o gestor ou quem ele autorizou muda os textos do portal.' using errcode = 'insufficient_privilege';
  end if;
  insert into public.portal_config as c (organization_id, textos, updated_at, updated_by)
  values (p_org, p_textos, now(), auth.uid())
  on conflict (organization_id) do update
     set textos = excluded.textos, updated_at = now(), updated_by = auth.uid();
  return true;
end
$fn$;
revoke all on function public.app_portal_textos(uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.app_portal_textos(uuid, jsonb) to authenticated;
