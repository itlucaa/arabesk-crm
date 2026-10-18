-- =====================================================================
-- Desfaz 20261018000000_contratos_politicas.sql
-- ---------------------------------------------------------------------
-- ATENÇÃO: apaga as políticas, o histórico de auditoria das políticas e
-- os modelos de contrato. Antes de rodar em produção, exporte as três
-- tabelas (Table Editor → Export) e os arquivos da pasta modelos/ do
-- bucket "contratos". Não rode depois que existirem contratos firmados
-- (etapa 2): eles dependem da política e do modelo.
--
-- O bucket "contratos" só é removido se estiver vazio; os arquivos não
-- são apagados por este script.
-- =====================================================================

begin;

drop policy if exists "contratos: admin envia modelo" on storage.objects;
drop policy if exists "contratos: admin lê modelo" on storage.objects;
delete from storage.buckets b
 where b.id = 'contratos' and not exists (select 1 from storage.objects o where o.bucket_id = 'contratos');

drop function if exists public.politica_catalogo();
drop function if exists public.politicas_listar();
drop function if exists public.politica_vigente(date);
drop function if exists public.politica_salvar_rascunho(text, jsonb, text, timestamptz);
drop function if exists public.politica_excluir_rascunho(text, text);
drop function if exists public.politica_publicar(text, date, jsonb, boolean);
drop function if exists public.politica_arquivar(text, text);
drop function if exists public.politica_auditoria(text);
drop function if exists public.politica_divergencias_modelo(jsonb);
drop function if exists public.modelo_registrar(text, text, text, text, jsonb, jsonb);
drop function if exists public.modelo_publicar(text, jsonb, boolean, text);
drop function if exists public.modelo_arquivar(text, text);
drop function if exists public.modelo_excluir_rascunho(text);

-- As tabelas levam junto gatilhos e políticas RLS.
drop table if exists public.contract_policy_audit;
drop table if exists public.contract_policies cascade;
drop table if exists public.contract_templates cascade;

drop function if exists app.politica_json(public.contract_policies);
drop function if exists app.estado_politica(public.contract_policies);
drop function if exists app.politica_em(date);
drop function if exists app.auditar_politica(public.contract_policies, text, jsonb, jsonb, text);
drop function if exists app.divergencias_modelo(public.contract_templates, jsonb);
drop function if exists app.modelo_vigente();
drop function if exists app.proteger_politica();
drop function if exists app.proteger_modelo();
drop function if exists app.somente_inclusao();
drop function if exists app.analisar_modelo(jsonb);
drop function if exists app.paragrafos_modelo(jsonb);
drop function if exists app.numero_do_texto(text);
drop function if exists app.validar_aprovacao(jsonb);
drop function if exists app.validar_config_politica(jsonb);
drop function if exists app.config_politica_inicial();
drop function if exists app.tokens_conhecidos();
drop function if exists app.catalogo_politica();
drop function if exists app.hoje();

-- Matriz padrão volta a não ter as telas "contratos" e "politicas".
create or replace function app.permissoes_padrao() returns jsonb
language sql immutable set search_path = '' as $$
  select '{
    "Recepção": {"calendario":["ver","criar","editar","excluir"],"clientes":["ver","criar","editar","excluir"],
                 "salas":["ver"],"servicos":["ver"],"pilates":["ver","criar","editar","excluir"],
                 "comercial":["ver","criar","editar","excluir"]},
    "Financeiro": {"painel":["ver"],"calendario":["ver"],"clientes":["ver"],"servicos":["ver"],
                   "comercial":["ver"],"financeiro":["ver","criar","editar","excluir"]},
    "Profissional de Saúde": {"calendario":["ver","editar","excluir"],"clientes":["ver"],"salas":["ver"],
                              "servicos":["ver"],"pilates":["ver"]}
  }'::jsonb
$$;

commit;
