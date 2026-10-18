-- =====================================================================
-- Desfaz 20261023000000_portal_aluno_fase2.sql
-- ---------------------------------------------------------------------
-- Rode ANTES de desfazer 20261022000000_portal_aluno (ordem inversa).
--
-- ATENÇÃO: apaga feedbacks das aulas, avaliações dos alunos, solicitações
-- (remarcação/renovação/cancelamento), notificações e comunicados.
-- Exporte essas tabelas antes se precisar do histórico. O registro em
-- app.audit_log permanece.
-- As funções do portal voltam à versão da fase 1.
-- =====================================================================
begin;

drop trigger if exists z_notificar_aluno on public.appointments;
drop trigger if exists z_notificar_aluno on public.receivables;

drop function if exists public.portal_comunicado_excluir(text);
drop function if exists public.portal_comunicado_salvar(text, text, date);
drop function if exists public.portal_comunicados();
drop function if exists public.portal_solicitacao_responder(text, text, text);
drop function if exists public.portal_solicitacoes(text);
drop function if exists public.portal_avaliacoes_resumo();
drop function if exists public.aulas_app_do_cliente(text);
drop function if exists public.feedback_aula_salvar(text, text, boolean);
drop function if exists public.aluno_notificacoes_lidas();
drop function if exists public.aluno_notificacoes();
drop function if exists public.aluno_solicitacoes();
drop function if exists public.aluno_cancelar_solicitacao(text);
drop function if exists public.aluno_solicitar(text, jsonb);
drop function if exists public.aluno_avaliar_aula(text, int, text);
drop function if exists app.pode_dar_feedback();
drop function if exists app.aluno_nao_lidas(text);
drop function if exists app.instante_aula(date, text);
drop function if exists app.regras_aluno(text);
drop function if exists app.notificar_pagamento();
drop function if exists app.notificar_agenda();
drop function if exists app.data_hora_br(text, text);
drop function if exists app.notificar_aluno(text, text, text, text, text);

drop table if exists public.portal_announcements;
drop table if exists public.student_notifications;
drop table if exists public.student_requests;
drop table if exists public.class_ratings;
drop table if exists public.class_feedbacks;
alter table public.student_accounts drop column if exists notificacoes_lidas_em;

-- Configuração: tira a opção "solicitacoesPlano" (a validação da fase 1 não a conhece).
update public.app_config set valor = valor - 'solicitacoesPlano' where chave = 'studentPortalSettings';

create or replace function app.config_portal_padrao() returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'portalAtivo', true, 'novosAcessos', true, 'avaliacoes', true, 'feedbacks', true, 'remarcacoes', false,
    'pagamentosOnline', false, 'contratos', true, 'notificacoes', true,
    'urlContato', 'https://arabesk-saude.htmly.com.br/', 'whatsapp', '')
$$;

create or replace function app.validar_config_portal(p jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_opcoes constant text[] := array['portalAtivo','novosAcessos','avaliacoes','feedbacks','remarcacoes',
                                    'pagamentosOnline','contratos','notificacoes'];
  k text;
  v_zap text;
begin
  for k in select jsonb_object_keys(p) loop
    if not (k = any (v_opcoes) or k in ('urlContato', 'whatsapp')) then
      raise exception 'Opção do portal desconhecida: %.', k using errcode = '22023';
    end if;
  end loop;
  foreach k in array v_opcoes loop
    if jsonb_typeof(p -> k) is distinct from 'boolean' then
      raise exception 'A opção "%" precisa ser marcada ou desmarcada.', k using errcode = '22023';
    end if;
  end loop;
  if (p ->> 'pagamentosOnline')::boolean then
    raise exception 'Pagamentos online exigem um provedor de cobrança integrado ao CRM, que ainda não existe.' using errcode = '22023';
  end if;
  if jsonb_typeof(p -> 'urlContato') is distinct from 'string'
     or (p ->> 'urlContato') !~ '^https://[A-Za-z0-9.-]+(/[^\s"<>]*)?$' or length(p ->> 'urlContato') > 300 then
    raise exception 'Informe o endereço de contato completo, começando com https://.' using errcode = '22023';
  end if;
  if jsonb_typeof(p -> 'whatsapp') is distinct from 'string' then
    raise exception 'Número de WhatsApp inválido.' using errcode = '22023';
  end if;
  v_zap := regexp_replace(p ->> 'whatsapp', '\D', '', 'g');
  if v_zap <> '' and length(v_zap) in (10, 11) then v_zap := '55' || v_zap; end if;
  if v_zap <> '' and v_zap !~ '^55[1-9]{2}\d{8,9}$' then
    raise exception 'WhatsApp oficial: informe DDD e número (ex.: 86 99999-0000).' using errcode = '22023';
  end if;
  return p || jsonb_build_object('whatsapp', v_zap);
end $$;

-- Aulas: volta ao formato da fase 1 (sem a coluna "ref").
drop function if exists app.aluno_aulas_intervalo(text, date, date);
create function app.aluno_aulas_intervalo(p_cliente text, p_de date, p_ate date)
returns table (data date, hora text, status text, detalhe text, modalidade text, instrutor text, origem text)
language sql stable security definer set search_path = '' as $$
  with ck as (
    select left(k.data ->> 'data', 10)::date as data, coalesce(k.data ->> 'hora', '') as hora,
           case k.data ->> 'situacao' when 'presente' then 'realizada' when 'reposicao' then 'reposta' else 'falta' end as status,
           case k.data ->> 'situacao' when 'falta_justificada' then 'Falta justificada'
                                      when 'falta_sem_aviso' then 'Falta sem aviso' else null end as detalhe,
           coalesce(nullif(k.data ->> 'modalidade', ''), 'Pilates') as modalidade,
           (select s.data ->> 'name' from public.staff s where s.id = k.data ->> 'staffId') as instrutor,
           'checkin'::text as origem
      from public.checkins k
     where k.data ->> 'clientId' = p_cliente and left(k.data ->> 'data', 10) ~ '^\d{4}-\d{2}-\d{2}$'
       and left(k.data ->> 'data', 10)::date between p_de and p_ate
  ), ag as (
    select (a.data ->> 'date')::date as data, coalesce(a.data ->> 'start', '') as hora,
           case when a.data ->> 'status' = 'cancelado' then 'cancelada'
                when a.data ->> 'status' in ('concluido', 'atendimento') then 'realizada'
                when (a.data ->> 'date')::date < app.hoje() then 'sem_registro'
                else 'agendada' end as status,
           null::text as detalhe,
           coalesce((select case when sv.id like 'pilates-%' or sv.data ->> 'source' = 'pilates' then 'Pilates' else sv.data ->> 'name' end
                       from public.services sv where sv.id = a.data ->> 'serviceId'),
                    case when a.data ->> 'serviceId' like 'pilates-%' then 'Pilates' else 'Atendimento' end) as modalidade,
           (select s.data ->> 'name' from public.staff s where s.id = a.data ->> 'staffId') as instrutor,
           'agenda'::text as origem
      from public.appointments a
     where a.data ->> 'clientId' = p_cliente and coalesce(a.data ->> 'date', '') ~ '^\d{4}-\d{2}-\d{2}$'
       and (a.data ->> 'date')::date between p_de and p_ate
       and not exists (select 1 from ck where ck.data = (a.data ->> 'date')::date and ck.hora = coalesce(a.data ->> 'start', ''))
  ), turmas as (
    select t.data as tdata, greatest(app.data_ou(p.data ->> 'dataInicio', p_de), p_de, app.hoje()) as de,
           least(app.data_ou(p.data ->> 'dataFim', p_ate), p_ate) as ate
      from public.student_plans p
      cross join lateral jsonb_array_elements_text(coalesce(p.data -> 'turmas', '[]'::jsonb)) as tid(id)
      join public.pilates_classes t on t.id = tid.id
     where p.data ->> 'clientId' = p_cliente
       and lower(coalesce(p.data ->> 'status', 'ativo')) not in ('cancelado', 'encerrado', 'suspenso')
  ), fixas as (
    select d::date as data, coalesce(tu.tdata ->> 'horario', '') as hora, 'agendada'::text as status,
           nullif(tu.tdata ->> 'nome', '') as detalhe, 'Pilates'::text as modalidade, null::text as instrutor,
           'turma'::text as origem
      from turmas tu
      cross join lateral generate_series(tu.de, tu.ate, interval '1 day') as d
     where extract(dow from d)::int = any (app.dias_semana(tu.tdata ->> 'dia'))
       and not exists (select 1 from ck where ck.data = d::date and ck.hora = coalesce(tu.tdata ->> 'horario', ''))
       and not exists (select 1 from ag where ag.data = d::date and ag.hora = coalesce(tu.tdata ->> 'horario', ''))
  )
  select * from ck union all select * from ag union all select * from fixas
$$;
revoke all on function app.aluno_aulas_intervalo(text,date,date) from public, anon;

create or replace function public.aluno_aulas(p_de date, p_ate date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_id text := app.exigir_aluno();
begin
  if p_de is null or p_ate is null or p_ate < p_de or p_ate - p_de > 400 then
    raise exception 'Período inválido (máximo de 400 dias).' using errcode = '22023';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
            'data', a.data, 'hora', a.hora, 'status', a.status, 'detalhe', a.detalhe,
            'modalidade', a.modalidade, 'instrutor', a.instrutor, 'origem', a.origem)
          order by a.data, a.hora)
     from app.aluno_aulas_intervalo(v_id, p_de, p_ate) a), '[]'::jsonb);
end $$;

create or replace function public.aluno_sessao() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_id  text := app.aluno_cliente_id();
  v_cli public.clients;
  v_cfg jsonb := app.config_portal();
begin
  if v_id is null then return jsonb_build_object('ok', false); end if;
  update public.student_accounts set ultimo_acesso = now() where client_id = v_id;
  select * into v_cli from public.clients where id = v_id;
  return jsonb_build_object('ok', true, 'clienteId', v_id, 'nome', v_cli.data ->> 'name',
    'foto', nullif(v_cli.data ->> 'foto', ''), 'cor', v_cli.data ->> 'color', 'portal', v_cfg - 'novosAcessos');
end $$;

create or replace function public.aluno_resumo() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_id   text := app.exigir_aluno();
  v_pl   public.student_plans := app.aluno_plano_atual(v_id);
  v_de   date;
  v_prox jsonb;
  v_fin  jsonb := public.aluno_financeiro();
begin
  v_de := coalesce(app.data_ou(v_pl.data ->> 'dataInicio', null), date_trunc('month', app.hoje())::date);
  select jsonb_build_object('data', a.data, 'hora', a.hora, 'modalidade', a.modalidade,
                            'instrutor', a.instrutor, 'turma', case when a.origem = 'turma' then a.detalhe end)
    into v_prox
    from app.aluno_aulas_intervalo(v_id, app.hoje(), app.hoje() + 60) a
   where a.status = 'agendada'
     and (a.data > app.hoje() or a.hora = '' or a.hora >= to_char(now() at time zone 'America/Fortaleza', 'HH24:MI'))
   order by a.data, a.hora limit 1;
  return jsonb_build_object(
    'plano', case when v_pl.id is null then null else jsonb_build_object(
      'nome', coalesce(nullif(v_pl.data ->> 'nomePlano', ''), 'Plano de Pilates'),
      'situacao', app.situacao_plano(v_pl),
      'frequenciaSemanal', app.numero(v_pl.data ->> 'frequenciaSemanal'),
      'dataInicio', nullif(v_pl.data ->> 'dataInicio', ''), 'dataFim', nullif(v_pl.data ->> 'dataFim', '')) end,
    'aulas', (select jsonb_build_object(
        'desde', v_de,
        'realizadas', count(*) filter (where a.status in ('realizada', 'reposta')),
        'faltas', count(*) filter (where a.status = 'falta'),
        'reposicoes', count(*) filter (where a.status = 'reposta'),
        'previstas', coalesce(app.numero(v_pl.data ->> 'aulasContratadas'), 0))
      from app.aluno_aulas_intervalo(v_id, v_de, app.hoje()) a),
    'proximaAula', v_prox,
    'financeiro', v_fin - 'itens');
end $$;

commit;
