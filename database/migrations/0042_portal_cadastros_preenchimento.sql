-- =============================================================================
-- 0042 — Portal: o paciente já conhecido não redigita o cadastro
-- =============================================================================
-- portal_cadastros — cópia MÍNIMA do cadastro da clínica para o portal
-- preencher os dados de quem digita CPF + data de nascimento já conhecidos:
-- nome, celular, plano/particular e carteirinha. Nada clínico. O CPF fica só
-- em hash (o mesmo do portal: sha256(organização:CPF)). A chave é o hash + a
-- data de nascimento.
-- Quem escreve: o sistema da clínica, por app_portal_cadastros (papéis da
-- agenda, só a própria clínica). Quem lê: só a função portal (service role),
-- que devolve ao paciente os dados PARCIALMENTE OCULTOS (celular e carteirinha
-- só com os 4 últimos dígitos) e usa o dado inteiro apenas se o paciente
-- confirmar sem corrigir. O app não lê esta tabela.
-- Cria uma tabela e uma função; não altera dado, tabela nem permissão
-- existente.
-- =============================================================================

create table if not exists public.portal_cadastros (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  cpf_hash        text not null check (cpf_hash ~ '^[0-9a-f]{64}$'),
  nascimento      date not null,
  dados           jsonb not null check (jsonb_typeof(dados) = 'object' and length(dados::text) <= 2000),
  updated_at      timestamptz not null default now(),
  primary key (organization_id, cpf_hash, nascimento)
);
alter table public.portal_cadastros enable row level security;
revoke all on table public.portal_cadastros from public, anon, authenticated;
grant select on table public.portal_cadastros to service_role;

create or replace function public.app_portal_cadastros(p_org uuid, p_upsert jsonb, p_remover jsonb)
returns integer
language plpgsql security definer volatile
set search_path = pg_catalog, public, app, auth
as $fn$
declare
  v_item jsonb;
  v_n    integer := 0;
begin
  if auth.uid() is null then
    raise exception 'Entre na nuvem.' using errcode = 'insufficient_privilege';
  end if;
  if p_org is null or not app.has_role(p_org, array['gestor', 'anestesiologista', 'auxiliar']) then
    raise exception 'Sem permissão para esta clínica.' using errcode = 'insufficient_privilege';
  end if;
  if (p_upsert is not null and (jsonb_typeof(p_upsert) <> 'array' or jsonb_array_length(p_upsert) > 500))
     or (p_remover is not null and (jsonb_typeof(p_remover) <> 'array' or jsonb_array_length(p_remover) > 500)) then
    raise exception 'Lote inválido (até 500 por vez).' using errcode = 'invalid_parameter_value';
  end if;
  for v_item in select value from jsonb_array_elements(coalesce(p_upsert, '[]'::jsonb)) loop
    if coalesce(v_item->>'h', '') !~ '^[0-9a-f]{64}$' or coalesce(v_item->>'n', '') !~ '^\d{4}-\d{2}-\d{2}$'
       or jsonb_typeof(v_item->'d') is distinct from 'object' or length((v_item->'d')::text) > 2000 then
      raise exception 'Item inválido.' using errcode = 'invalid_parameter_value';
    end if;
    insert into public.portal_cadastros as c (organization_id, cpf_hash, nascimento, dados, updated_at)
    values (p_org, v_item->>'h', (v_item->>'n')::date, v_item->'d', now())
    on conflict (organization_id, cpf_hash, nascimento) do update
       set dados = excluded.dados, updated_at = now();
    v_n := v_n + 1;
  end loop;
  for v_item in select value from jsonb_array_elements(coalesce(p_remover, '[]'::jsonb)) loop
    if coalesce(v_item->>'h', '') ~ '^[0-9a-f]{64}$' and coalesce(v_item->>'n', '') ~ '^\d{4}-\d{2}-\d{2}$' then
      delete from public.portal_cadastros
       where organization_id = p_org and cpf_hash = v_item->>'h' and nascimento = (v_item->>'n')::date;
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end
$fn$;
revoke all on function public.app_portal_cadastros(uuid, jsonb, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.app_portal_cadastros(uuid, jsonb, jsonb) to authenticated;
