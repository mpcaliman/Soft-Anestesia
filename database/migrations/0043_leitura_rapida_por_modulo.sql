-- 0043 — LEITURA RÁPIDA DOS REGISTROS POR MÓDULO
--
-- O problema: a policy de leitura de cada módulo chama
-- app.pode_ler_registro_modulo() LINHA POR LINHA, e cada chamada consulta
-- organization_users de novo (pode_modulo, tem_config, has_role…). Com 9,5 mil
-- lançamentos, só contar o Financeiro levava 7,3 s — e a leitura do app, que traz
-- os dados e ordena, passava do statement_timeout (8 s) do papel authenticated:
-- o banco cancelava, o app via "sem resposta" e o Financeiro não descia.
--
-- A correção: um CAMINHO RÁPIDO calculado UMA VEZ por consulta (initPlan).
-- app.orgs_leitura_total(modulo) devolve as clínicas em que o usuário atual tem
-- o módulo liberado E um papel que lê todos os registros do módulo (gestor,
-- auxiliar, financeiro, empresa; anestesiologista quando a clínica usa a
-- visibilidade "equipe", o padrão). São exatamente ramos de
-- pode_ler_registro_modulo — nunca libera o que a regra antiga negaria. Os
-- demais casos (anestesiologista com "só os próprios", cirurgião pelo
-- atendimento, compartilhamento entre clínicas) seguem pela regra antiga, igual.
--
-- Quem vê o quê não muda. Só a velocidade. Rodar duas vezes não muda nada.

create or replace function app.orgs_leitura_total(p_modulo text)
returns uuid[]
language sql stable security definer
set search_path = pg_catalog, public, app, auth
as $fn$
  select coalesce(array_agg(o.org), array[]::uuid[])
    from (
      select distinct ou.organization_id as org
        from public.organization_users ou
       where ou.user_id = auth.uid()
         and ou.ativo
    ) o
   where app.pode_modulo(o.org, p_modulo)
     and (
       app.has_role(o.org, array['gestor','auxiliar','financeiro','empresa'])
       -- anestesiologista numa clínica com visibilidade "equipe": pode_ver_registro
       -- é verdadeiro para qualquer criador, então lê todos os registros do módulo
       or (app.has_role(o.org, array['anestesiologista'])
           and app.visibilidade_registros(o.org) = 'equipe')
     )
$fn$;

revoke all on function app.orgs_leitura_total(text) from public, anon;
grant execute on function app.orgs_leitura_total(text) to authenticated;

do $block$
declare
  r record;
begin
  for r in select * from (values
    ('preanesthetic_assessments', 'pre'),
    ('consultations',             'consulta'),
    ('anesthesia_records',        'anestesia'),
    ('recovery_records',          'recuperacao'),
    ('risk_assessments',          'risco'),
    ('consents',                  'termo'),
    ('prescriptions',             'prescricao'),
    ('documents',                 'documentos'),
    ('finance_entries',           'financeiro'),
    ('quotes',                    'orcamento')
  ) as x(table_name, module_name)
  loop
    if to_regclass(format('public.%I', r.table_name)) is null then continue; end if;
    execute format('drop policy if exists %I on public.%I', r.table_name || '_sel', r.table_name);
    -- O OR avalia na ordem: o caminho rápido (um initPlan por consulta) vem
    -- primeiro; a regra antiga só roda nas linhas que ele não liberou.
    execute format(
      'create policy %I on public.%I for select to authenticated using ('
      'organization_id = any ((select app.orgs_leitura_total(%L))::uuid[]) '
      'or app.pode_ler_registro_modulo(organization_id, %L, created_by, encounter_id) '
      'or app.compartilhada_para_mim(organization_id, %L))',
      r.table_name || '_sel', r.table_name, r.module_name, r.module_name, r.module_name
    );
  end loop;

  -- Fechamentos de caixa (0027): mesma regra do Financeiro, sem compartilhamento.
  if to_regclass('public.cash_closings') is not null then
    execute 'drop policy if exists cash_closings_sel on public.cash_closings';
    execute 'create policy cash_closings_sel on public.cash_closings for select to authenticated using ('
            'organization_id = any ((select app.orgs_leitura_total(''financeiro''))::uuid[]) '
            'or app.pode_ler_registro_modulo(organization_id, ''financeiro'', created_by, encounter_id))';
  end if;
end
$block$;
