-- =============================================================================
-- 0040 — Portal: acesso da função e identidade da clínica; migração do legado:
--        "vale a última edição"
-- =============================================================================
-- 1) As funções do servidor (portal, whatsapp) usam o papel service_role. A
--    0033 tirou desse papel o acesso automático a tabelas NOVAS, e as do
--    portal (0039) e a whatsapp_mensagens (0038) nasceram sem ele: o portal
--    lia "sem configuração" e mostrava "agendamento pausado". Concede só o
--    que cada função usa. (O dono já aplicou isto à mão em 08/12; repetir não
--    muda nada.)
-- 2) portal_config.logo — o logo da clínica (o mesmo da impressão daquele
--    ambiente) para o topo do portal. Imagem pequena em data URL (PNG, JPEG ou
--    WEBP, até ~150 KB). Grava só app_portal_identidade.
-- 3) prog_legacy_resolver_recentes — na migração do acervo legado, quando o
--    destino na nuvem já existe com conteúdo diferente (target_hash_conflict),
--    vale a ÚLTIMA EDIÇÃO: se o registro antigo foi alterado depois do que está
--    na nuvem, ele substitui o conteúdo (a nuvem guarda a versão anterior no
--    histórico de versões); se a nuvem é mais nova, ela fica. Nunca mexe em
--    destino finalizado, excluído, ou quando a finalização diverge — esses
--    ficam como estão e o motivo é registrado. Só o programador executa, em
--    lotes de até 250, com evento auditado por linha.
-- Não altera dado existente fora do que o programador pedir no item 3.
-- =============================================================================

-- 1) acesso das funções do servidor --------------------------------------------
grant select, insert, update on table
  public.portal_config, public.portal_pedidos, public.portal_documentos
  to service_role;
grant select, insert, update, delete on table
  public.portal_sessoes, public.portal_tentativas
  to service_role;
do $grant$
begin
  if to_regclass('public.whatsapp_mensagens') is not null then
    execute 'grant select, insert, update on table public.whatsapp_mensagens to service_role';
  end if;
end
$grant$;

-- 2) identidade da clínica no portal -------------------------------------------
alter table public.portal_config
  add column if not exists logo text;
do $ck$
begin
  if not exists (select 1 from pg_constraint where conname = 'ck_portal_config_logo') then
    alter table public.portal_config add constraint ck_portal_config_logo check (
      logo is null or (length(logo) <= 200000 and logo ~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$')
    );
  end if;
end
$ck$;

create or replace function public.app_portal_identidade(p_org uuid, p_nome text, p_logo text)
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
  if p_nome is not null and length(p_nome) > 120 then
    raise exception 'Nome muito longo.' using errcode = 'invalid_parameter_value';
  end if;
  insert into public.portal_config as c (organization_id, nome_exibicao, logo, updated_at, updated_by)
  values (p_org, nullif(btrim(coalesce(p_nome, '')), ''), nullif(p_logo, ''), now(), auth.uid())
  on conflict (organization_id) do update
     set nome_exibicao = coalesce(nullif(btrim(coalesce(p_nome, '')), ''), c.nome_exibicao),
         logo = nullif(p_logo, ''),
         updated_at = now(), updated_by = auth.uid();
  return true;
end
$fn$;
revoke all on function public.app_portal_identidade(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.app_portal_identidade(uuid, text, text) to authenticated;

-- 3) migração do legado: vale a última edição ------------------------------------
create or replace function public.prog_legacy_resolver_recentes(p_registry_ids uuid[])
returns jsonb
language plpgsql security definer volatile
set search_path = pg_catalog, public, app, auth
as $fn$
declare
  v_requested integer;
  v_run uuid;
  r public.legacy_document_registry%rowtype;
  v_src jsonb; v_src_hash text; v_src_upd timestamptz;
  v_tgt_upd timestamptz; v_tgt_del timestamptz; v_tgt_fin timestamptz;
  v_ver integer;
  v_code text;
  v_sobre integer := 0; v_mant integer := 0; v_ign integer := 0;
  v_clin text[] := array['preanesthetic_assessments','consultations','anesthesia_records',
    'recovery_records','risk_assessments','consents','prescriptions','documents'];
begin
  if auth.uid() is null or not app.eh_programador() then
    raise exception 'legacy_programmer_required' using errcode = '42501';
  end if;
  if to_regclass('public.documentos') is null then
    raise exception 'A tabela legada documentos não existe.' using errcode = 'undefined_table';
  end if;
  select count(distinct x) into v_requested from unnest(coalesce(p_registry_ids, '{}'::uuid[])) x;
  if v_requested not between 1 and 250 or
     (select count(*) from public.legacy_document_registry where id = any(p_registry_ids)) <> v_requested then
    raise exception 'legacy_registry_selection_invalid' using errcode = '22023';
  end if;

  insert into public.legacy_migration_runs(operation, programmer_id, requested_count, filters)
  values ('copy', auth.uid(), v_requested, jsonb_build_object('modo', 'ultima_edicao'))
  returning id into v_run;

  for r in
    select * from public.legacy_document_registry
     where id = any(p_registry_ids)
     order by id
     for update
  loop
    if r.status <> 'target_conflict' or r.target_id is null or r.organization_id is null
       or r.target_table is null or coalesce(r.last_error_code, '') <> 'target_hash_conflict' then
      v_ign := v_ign + 1;
      continue;
    end if;
    perform app.legacy_assert_provenance(r.id, r.organization_id);

    v_src := null; v_src_hash := null; v_src_upd := null;
    execute
      'select coalesce(dados::jsonb, ''{}''::jsonb), '
      '       app.legacy_json_hash(coalesce(dados::jsonb, ''{}''::jsonb)), '
      '       atualizado_em::timestamptz '
      '  from public.documentos '
      ' where user_id::text = $1::text and modulo::text = $2 and doc_id::text = $3 '
      ' limit 1'
      into v_src, v_src_hash, v_src_upd
      using r.source_user_id, r.source_module, r.source_doc_id;
    if v_src_hash is null or v_src_hash <> r.source_hash then
      v_ign := v_ign + 1;   -- origem sumiu ou mudou: a cópia comum registra isso
      continue;
    end if;

    v_tgt_upd := null; v_tgt_del := null; v_tgt_fin := null;
    execute format('select updated_at, deleted_at from public.%I where id = $1 and organization_id = $2 for update',
                   r.target_table)
      into v_tgt_upd, v_tgt_del using r.target_id, r.organization_id;
    if r.target_table = any(v_clin) then
      execute format('select finalized_at from public.%I where id = $1', r.target_table)
        into v_tgt_fin using r.target_id;
    end if;

    v_code := case
      when v_tgt_upd is null then 'kept_target_missing'
      when v_tgt_del is not null then 'kept_target_deleted'
      when v_tgt_fin is not null then 'kept_target_finalized'
      when r.target_table = any(v_clin) and app.legacy_is_finalized(v_src) then 'kept_finalization_mismatch'
      when v_src_upd is null or v_src_upd <= v_tgt_upd then 'kept_target_newer'
      else null end;

    if v_code is not null then
      update public.legacy_document_registry
         set last_error_code = v_code, last_error_at = clock_timestamp()
       where id = r.id;
      insert into public.legacy_migration_events(
        registry_id, run_id, programmer_id, action, previous_status, new_status, organization_id, metadata
      ) values (
        r.id, v_run, auth.uid(), 'copy_blocked', r.status, r.status, r.organization_id,
        jsonb_build_object('error_code', v_code, 'modo', 'ultima_edicao', 'target_table', r.target_table)
      );
      v_mant := v_mant + 1;
      continue;
    end if;

    -- a origem é mais nova: substitui o conteúdo (versão e data sobem pelos
    -- gatilhos da tabela; a versão anterior fica no histórico da nuvem)
    execute format('update public.%I set data = $1 where id = $2 and organization_id = $3 and deleted_at is null returning version',
                   r.target_table)
      into v_ver using v_src, r.target_id, r.organization_id;
    if v_ver is null then
      v_ign := v_ign + 1;
      continue;
    end if;
    update public.legacy_document_registry
       set status = 'copied', target_hash = v_src_hash, target_version = v_ver,
           target_created = false, copied_by = auth.uid(), copied_at = clock_timestamp(),
           last_error_code = null, last_error_at = null
     where id = r.id;
    insert into public.legacy_migration_events(
      registry_id, run_id, programmer_id, action, previous_status, new_status, organization_id, metadata
    ) values (
      r.id, v_run, auth.uid(), 'copy', r.status, 'copied', r.organization_id,
      jsonb_build_object('modo', 'ultima_edicao', 'target_table', r.target_table, 'target_version', v_ver)
    );
    v_sobre := v_sobre + 1;
  end loop;

  update public.legacy_migration_runs
     set status = case when v_mant > 0 then 'completed_with_blocks' else 'completed' end,
         succeeded_count = v_sobre, blocked_count = v_mant, failed_count = 0,
         report = jsonb_build_object('sobrescritos', v_sobre, 'mantidos', v_mant, 'ignorados', v_ign),
         finished_at = clock_timestamp()
   where id = v_run;
  return jsonb_build_object('run_id', v_run, 'sobrescritos', v_sobre, 'mantidos', v_mant, 'ignorados', v_ign);
end
$fn$;
revoke all on function public.prog_legacy_resolver_recentes(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.prog_legacy_resolver_recentes(uuid[]) to authenticated;
