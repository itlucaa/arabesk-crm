-- =====================================================================
-- Desfaz 20261020000000_contratos_emissao.sql
-- ---------------------------------------------------------------------
-- ATENÇÃO: apaga os contratos, a trilha de auditoria deles e o registro
-- dos arquivos. NÃO rode depois de existirem contratos reais: exporte
-- antes as tabelas contracts, contract_events e contract_files e os
-- arquivos da pasta contratos/ do bucket "contratos" (eles NÃO são
-- apagados por este script). Planos de aluno, parcelas em Contas a
-- Receber e eventos da linha do tempo criados pelas ativações ficam
-- (são dados do aluno e do financeiro); só perdem o vínculo.
-- =====================================================================
begin;

do $$
begin
  if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'contracts') then
    alter publication supabase_realtime drop table public.contracts;
  end if;
end $$;

drop function if exists public.contrato_contexto(text);
drop function if exists public.contrato_criar(text, jsonb);
drop function if exists public.contrato_registrar_pdf(text, text, text, text, int, int, text, jsonb);
drop function if exists public.contrato_anexar_via(text, text, text, text, int, text);
drop function if exists public.contrato_registrar_acesso(text, text, text);
drop function if exists public.contrato_ativar(text, text, date);
drop function if exists public.contrato_cancelar(text, text, text);
drop function if exists public.turmas_ocupacao(date, date, text);

drop table if exists public.contract_files;
drop table if exists public.contract_events;
drop table if exists public.contracts;
drop sequence if exists app.contrato_seq;

drop function if exists app.evento_contrato(text, text, public.staff, jsonb);
drop function if exists app.proteger_contrato();
drop function if exists app.ocupacao_turma(text, date, date, text);
drop function if exists app.exigir_servidor(text, text, text);
drop function if exists app.staff_pode(text, text, text);
drop function if exists app.data_ou(text, date);

-- Preços do catálogo voltam a seguir a tela "pilates".
drop trigger if exists y_espelhar_servico on public.pilates_plans;
drop function if exists app.espelhar_plano_em_servico();
drop policy if exists criar on public.pilates_plans;
drop policy if exists editar on public.pilates_plans;
drop policy if exists excluir on public.pilates_plans;
create policy criar on public.pilates_plans for insert to authenticated
  with check ((select app.pode(array['pilates'], 'criar')));
create policy editar on public.pilates_plans for update to authenticated
  using ((select app.pode(array['pilates'], 'editar')))
  with check ((select app.pode(array['pilates'], 'editar')));
create policy excluir on public.pilates_plans for delete to authenticated
  using ((select app.pode(array['pilates'], 'excluir')));

update storage.buckets set allowed_mime_types = array[
  'application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']
 where id = 'contratos';

-- Opções: sem a unidade de atendimento.
update public.app_config set valor = valor - 'unidadeAtendimento' where chave = 'contractSettings';
create or replace function app.validar_opcoes_contrato(p jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_chaves constant text[] := array['assinaturaManual','exigirViaDigitalizada','gerarParcelasReceber','envioCopia'];
  k text;
begin
  for k in select jsonb_object_keys(p) loop
    if not k = any (v_chaves) then
      raise exception 'Opção de contrato desconhecida: %.', k using errcode = '22023';
    end if;
  end loop;
  foreach k in array v_chaves loop
    if jsonb_typeof(p -> k) is distinct from 'boolean' then
      raise exception 'Opção de contrato "%" precisa ser marcada ou desmarcada.', k using errcode = '22023';
    end if;
  end loop;
  if (p ->> 'assinaturaManual')::boolean is not true then
    raise exception 'A assinatura manuscrita após a impressão é a única modalidade disponível e não pode ser desligada.'
      using errcode = '22023';
  end if;
  return p;
end $$;
revoke all on function app.validar_opcoes_contrato(jsonb) from public, anon;

-- Matriz padrão da etapa 1 (Financeiro sem a tela Pilates).
create or replace function app.permissoes_padrao() returns jsonb
language sql immutable set search_path = '' as $$
  select '{
    "Recepção": {"calendario":["ver","criar","editar","excluir"],"clientes":["ver","criar","editar","excluir"],
                 "salas":["ver"],"servicos":["ver"],"pilates":["ver","criar","editar","excluir"],
                 "comercial":["ver","criar","editar","excluir"],
                 "contratos":["ver","criar","editar"],"politicas":["ver"]},
    "Financeiro": {"painel":["ver"],"calendario":["ver"],"clientes":["ver"],"servicos":["ver"],
                   "comercial":["ver"],"financeiro":["ver","criar","editar","excluir"],
                   "contratos":["ver"],"politicas":["ver"]},
    "Profissional de Saúde": {"calendario":["ver","editar","excluir"],"clientes":["ver"],"salas":["ver"],
                              "servicos":["ver"],"pilates":["ver"]}
  }'::jsonb
$$;

commit;
