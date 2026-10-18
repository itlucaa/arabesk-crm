-- =====================================================================
-- ARABESK CRM — Portal do Aluno, fase 2
-- ---------------------------------------------------------------------
--  * Feedback do profissional por aula (class_feedbacks). Só aparece no
--    app se o profissional marcar "compartilhado" e o portal permitir.
--    Anotações internas da sessão (checkins.observacoes) nunca saem.
--  * Avaliação da aula pelo aluno (class_ratings): 1 a 5 estrelas e
--    comentário, uma por aula realizada (presença ou reposição), até 30 dias.
--  * Solicitações do aluno (student_requests): remarcação de aula futura
--    (respeitando antecedência e limite mensal do contrato), renovação e
--    cancelamento. Viram pedidos para a clínica aprovar ou recusar — nada
--    muda sozinho na agenda nem no contrato.
--  * Notificações (student_notifications) geradas por eventos reais:
--    horário alterado/cancelado na agenda, pagamento confirmado, resposta a
--    solicitação, novo feedback. Comunicados da clínica (portal_announcements).
--    Lembretes (próxima aula, vencimento, fim do plano) são calculados na hora.
--  * Tudo pelo mesmo princípio da fase 1: o aluno só chama funções que o
--    identificam pela sessão; as tabelas novas não têm acesso direto.
--
-- Só acrescenta. Substitui (mesma assinatura) app.config_portal_padrao,
-- app.validar_config_portal, public.aluno_sessao, public.aluno_resumo e
-- public.aluno_aulas; recria app.aluno_aulas_intervalo com uma coluna a mais.
-- Desfazer: supabase/rollback/20261023000000_portal_aluno_fase2.down.sql
-- =====================================================================

do $$
begin
  if to_regclass('public.student_accounts') is null then
    raise exception 'Rode antes a migração 20261022000000_portal_aluno.sql. Nada foi alterado.';
  end if;
  if to_regclass('public.student_requests') is not null then
    raise exception 'Esta migração (portal do aluno, fase 2) JÁ FOI APLICADA neste banco. Nada foi alterado.';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Configuração: nova opção "solicitacoesPlano" (renovação/cancelamento)
-- ---------------------------------------------------------------------
create or replace function app.config_portal_padrao() returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'portalAtivo', true,
    'novosAcessos', true,
    'avaliacoes', true,
    'feedbacks', true,
    'remarcacoes', false,
    'solicitacoesPlano', true,
    'pagamentosOnline', false,
    'contratos', true,
    'notificacoes', true,
    'urlContato', 'https://arabesk-saude.htmly.com.br/',
    'whatsapp', '')
$$;

create or replace function app.validar_config_portal(p jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_opcoes constant text[] := array['portalAtivo','novosAcessos','avaliacoes','feedbacks','remarcacoes',
                                    'solicitacoesPlano','pagamentosOnline','contratos','notificacoes'];
  k text;
  v_zap text;
begin
  -- Configuração gravada antes desta opção existir: vale o padrão.
  if not p ? 'solicitacoesPlano' then p := p || '{"solicitacoesPlano": true}'::jsonb; end if;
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

-- ---------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------
create table public.class_feedbacks (
  checkin_id    text primary key references public.checkins (id) on delete cascade,
  client_id     text not null references public.clients (id) on delete cascade,
  staff_id      text references public.staff (id) on delete set null,
  texto         text not null check (length(btrim(texto)) between 1 and 1000),
  compartilhado boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index class_feedbacks_cliente_idx on public.class_feedbacks (client_id);

create table public.class_ratings (
  checkin_id  text primary key references public.checkins (id) on delete cascade,
  client_id   text not null references public.clients (id) on delete cascade,
  nota        int not null check (nota between 1 and 5),
  comentario  text check (comentario is null or length(comentario) <= 500),
  created_at  timestamptz not null default now()
);
create index class_ratings_cliente_idx on public.class_ratings (client_id);
create index class_ratings_em_idx on public.class_ratings (created_at desc);

create table public.student_requests (
  id             text primary key default app.novo_id(),
  client_id      text not null references public.clients (id) on delete cascade,
  tipo           text not null check (tipo in ('remarcacao', 'renovacao', 'cancelamento')),
  status         text not null default 'pendente' check (status in ('pendente', 'aprovada', 'recusada', 'cancelada')),
  aula_data      date,
  aula_hora      text,
  sugestao       text check (sugestao is null or length(sugestao) <= 300),
  mensagem       text check (mensagem is null or length(mensagem) <= 1000),
  resposta       text check (resposta is null or length(resposta) <= 500),
  respondido_por text,
  respondido_em  timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  check (tipo <> 'remarcacao' or (aula_data is not null and aula_hora is not null))
);
create index student_requests_cliente_idx on public.student_requests (client_id, created_at desc);
create index student_requests_status_idx on public.student_requests (status, created_at desc);

create table public.student_notifications (
  id         bigint generated always as identity primary key,
  client_id  text not null references public.clients (id) on delete cascade,
  tipo       text not null,
  titulo     text not null,
  texto      text,
  tela       text,
  created_at timestamptz not null default now()
);
create index student_notifications_idx on public.student_notifications (client_id, created_at desc);

create table public.portal_announcements (
  id         text primary key default app.novo_id(),
  titulo     text not null check (length(btrim(titulo)) between 1 and 120),
  texto      text not null check (length(btrim(texto)) between 1 and 1000),
  expira_em  date,
  criado_por text,
  created_at timestamptz not null default now()
);

alter table public.student_accounts add column notificacoes_lidas_em timestamptz;

do $$
declare t text;
begin
  foreach t in array array['class_feedbacks','class_ratings','student_requests','student_notifications','portal_announcements'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;
-- Mudanças da equipe e do aluno ficam na auditoria geral.
create trigger z_auditar after insert or update or delete on public.class_feedbacks
  for each row execute function app.auditar();
create trigger z_auditar after insert or update or delete on public.student_requests
  for each row execute function app.auditar();
create trigger z_auditar after insert or update or delete on public.portal_announcements
  for each row execute function app.auditar();

-- ---------------------------------------------------------------------
-- Notificações geradas por eventos
-- ---------------------------------------------------------------------
-- Só para quem tem conta no portal (quem nunca teve acesso não acumula nada).
create or replace function app.notificar_aluno(p_client text, p_tipo text, p_titulo text, p_texto text, p_tela text)
returns void language sql security definer set search_path = '' as $$
  insert into public.student_notifications (client_id, tipo, titulo, texto, tela)
  select p_client, p_tipo, left(p_titulo, 140), left(p_texto, 500), p_tela
   where exists (select 1 from public.student_accounts a where a.client_id = p_client)
$$;

create or replace function app.data_hora_br(p_data text, p_hora text) returns text
language sql immutable set search_path = '' as $$
  select coalesce(to_char(app.data_ou(p_data, null), 'DD/MM'), '') || case when coalesce(p_hora, '') <> '' then ' às ' || p_hora else '' end
$$;

-- Agenda: horário trocado ou aula cancelada (de hoje em diante).
create or replace function app.notificar_agenda() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(new.data ->> 'clientId', '') = '' or new.data ->> 'clientId' is distinct from old.data ->> 'clientId' then
    return null;
  end if;
  if app.data_ou(new.data ->> 'date', '-infinity') < app.hoje() and app.data_ou(old.data ->> 'date', '-infinity') < app.hoje() then
    return null;
  end if;
  if coalesce(new.data ->> 'status', 'agendado') = 'cancelado' and coalesce(old.data ->> 'status', 'agendado') <> 'cancelado' then
    perform app.notificar_aluno(new.data ->> 'clientId', 'agenda', 'Aula cancelada',
      'A aula de ' || app.data_hora_br(old.data ->> 'date', old.data ->> 'start') || ' foi cancelada pela clínica.', 'aulas');
  elsif coalesce(new.data ->> 'status', 'agendado') <> 'cancelado'
        and ((new.data ->> 'date') is distinct from (old.data ->> 'date') or (new.data ->> 'start') is distinct from (old.data ->> 'start'))
        and app.data_ou(new.data ->> 'date', '-infinity') >= app.hoje() then
    perform app.notificar_aluno(new.data ->> 'clientId', 'agenda', 'Mudança de horário',
      'Sua aula de ' || app.data_hora_br(old.data ->> 'date', old.data ->> 'start') || ' passou para '
      || app.data_hora_br(new.data ->> 'date', new.data ->> 'start') || '.', 'aulas');
  end if;
  return null;
end $$;
create trigger z_notificar_aluno after update on public.appointments
  for each row execute function app.notificar_agenda();

-- Financeiro: parcela passou a paga.
create or replace function app.notificar_pagamento() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(new.data ->> 'clientId', '') <> ''
     and lower(coalesce(new.data ->> 'status', 'aberto')) in ('pago', 'recebido', 'quitado', 'baixado')
     and lower(coalesce(old.data ->> 'status', 'aberto')) not in ('pago', 'recebido', 'quitado', 'baixado') then
    perform app.notificar_aluno(new.data ->> 'clientId', 'pagamento', 'Pagamento confirmado',
      coalesce(nullif(new.data ->> 'description', ''), 'Mensalidade') || ' — obrigado!', 'financeiro');
  end if;
  return null;
end $$;
create trigger z_notificar_aluno after update on public.receivables
  for each row execute function app.notificar_pagamento();

-- ---------------------------------------------------------------------
-- Aulas do aluno: agora com a referência (check-in ou agendamento)
-- ---------------------------------------------------------------------
drop function if exists app.aluno_aulas_intervalo(text, date, date);
create function app.aluno_aulas_intervalo(p_cliente text, p_de date, p_ate date)
returns table (data date, hora text, status text, detalhe text, modalidade text, instrutor text, origem text, ref text)
language sql stable security definer set search_path = '' as $$
  with ck as (
    select left(k.data ->> 'data', 10)::date as data, coalesce(k.data ->> 'hora', '') as hora,
           case k.data ->> 'situacao' when 'presente' then 'realizada' when 'reposicao' then 'reposta' else 'falta' end as status,
           case k.data ->> 'situacao' when 'falta_justificada' then 'Falta justificada'
                                      when 'falta_sem_aviso' then 'Falta sem aviso' else null end as detalhe,
           coalesce(nullif(k.data ->> 'modalidade', ''), 'Pilates') as modalidade,
           (select s.data ->> 'name' from public.staff s where s.id = k.data ->> 'staffId') as instrutor,
           'checkin'::text as origem, k.id as ref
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
           'agenda'::text as origem, a.id as ref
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
           'turma'::text as origem, null::text as ref
      from turmas tu
      cross join lateral generate_series(tu.de, tu.ate, interval '1 day') as d
     where extract(dow from d)::int = any (app.dias_semana(tu.tdata ->> 'dia'))
       and not exists (select 1 from ck where ck.data = d::date and ck.hora = coalesce(tu.tdata ->> 'horario', ''))
       and not exists (select 1 from ag where ag.data = d::date and ag.hora = coalesce(tu.tdata ->> 'horario', ''))
  )
  select * from ck union all select * from ag union all select * from fixas
$$;
revoke all on function app.aluno_aulas_intervalo(text,date,date) from public, anon;

-- Regras de falta/remarcação do contrato que vale para o aluno.
create or replace function app.regras_aluno(p_cliente text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select c.policy_snapshot -> 'config' from public.contracts c
     where c.client_id = p_cliente and c.status = 'assinado'
       and c.id = coalesce((app.aluno_plano_atual(p_cliente)).data ->> 'contratoId', c.id)
     order by c.assinado_em desc nulls last limit 1), '{}'::jsonb)
$$;

-- Instante da aula no fuso da clínica.
create or replace function app.instante_aula(p_data date, p_hora text) returns timestamptz
language sql stable set search_path = '' as $$
  select (p_data + coalesce(app.hhmm_para_min(p_hora), 0) * interval '1 minute') at time zone 'America/Fortaleza'
$$;

create or replace function public.aluno_aulas(p_de date, p_ate date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_id  text := app.exigir_aluno();
  v_cfg jsonb := app.config_portal();
  v_reg jsonb := app.regras_aluno(v_id);
  v_ant numeric := coalesce(app.numero(v_reg ->> 'prazo_aviso_falta_horas'), 0);
begin
  if p_de is null or p_ate is null or p_ate < p_de or p_ate - p_de > 400 then
    raise exception 'Período inválido (máximo de 400 dias).' using errcode = '22023';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
            'data', a.data, 'hora', a.hora, 'status', a.status, 'detalhe', a.detalhe,
            'modalidade', a.modalidade, 'instrutor', a.instrutor, 'origem', a.origem,
            'ref', case when a.origem = 'checkin' then a.ref end,
            'feedback', case when a.origem = 'checkin' and (v_cfg ->> 'feedbacks')::boolean then
                          (select f.texto from public.class_feedbacks f where f.checkin_id = a.ref and f.compartilhado) end,
            'avaliacao', case when a.origem = 'checkin' then
                          (select jsonb_build_object('nota', r.nota, 'comentario', r.comentario)
                             from public.class_ratings r where r.checkin_id = a.ref) end,
            'podeAvaliar', a.origem = 'checkin' and a.status in ('realizada', 'reposta') and (v_cfg ->> 'avaliacoes')::boolean
                           and a.data >= app.hoje() - 30
                           and not exists (select 1 from public.class_ratings r where r.checkin_id = a.ref),
            'solicitacao', (select s.status from public.student_requests s
                             where s.client_id = v_id and s.tipo = 'remarcacao' and s.aula_data = a.data and s.aula_hora = a.hora
                               and s.status <> 'cancelada' order by s.created_at desc limit 1),
            'podeRemarcar', a.status = 'agendada' and (v_cfg ->> 'remarcacoes')::boolean
                            and app.instante_aula(a.data, a.hora) >= now() + v_ant * interval '1 hour')
          order by a.data, a.hora)
     from app.aluno_aulas_intervalo(v_id, p_de, p_ate) a), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- Aluno: avaliação, solicitações, notificações
-- ---------------------------------------------------------------------
create or replace function public.aluno_avaliar_aula(p_checkin text, p_nota int, p_comentario text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_id text := app.exigir_aluno();
  v_ck public.checkins;
begin
  if not (app.config_portal() ->> 'avaliacoes')::boolean then
    raise exception 'A avaliação de aulas não está disponível no momento.' using errcode = '42501';
  end if;
  select * into v_ck from public.checkins where id = p_checkin and data ->> 'clientId' = v_id;
  if v_ck.id is null or v_ck.data ->> 'situacao' not in ('presente', 'reposicao') then
    raise exception 'Só é possível avaliar uma aula realizada por você.' using errcode = '22023';
  end if;
  if app.data_ou(v_ck.data ->> 'data', '-infinity') < app.hoje() - 30 then
    raise exception 'O prazo para avaliar esta aula (30 dias) terminou.' using errcode = '22023';
  end if;
  if p_nota is null or p_nota not between 1 and 5 then
    raise exception 'Escolha de 1 a 5 estrelas.' using errcode = '22023';
  end if;
  if length(coalesce(p_comentario, '')) > 500 then
    raise exception 'O comentário pode ter no máximo 500 caracteres.' using errcode = '22023';
  end if;
  insert into public.class_ratings (checkin_id, client_id, nota, comentario)
  values (p_checkin, v_id, p_nota, nullif(btrim(coalesce(p_comentario, '')), ''))
  on conflict (checkin_id) do nothing;
  if not found then
    raise exception 'Esta aula já foi avaliada.' using errcode = '22023';
  end if;
  return jsonb_build_object('nota', p_nota);
end $$;

create or replace function public.aluno_solicitar(p_tipo text, p_dados jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_id    text := app.exigir_aluno();
  v_cfg   jsonb := app.config_portal();
  v_reg   jsonb := app.regras_aluno(v_id);
  v_dados jsonb := coalesce(p_dados, '{}'::jsonb);
  v_data  date;
  v_hora  text;
  v_ant   numeric;
  v_lim   numeric;
  v_n     int;
  v_novo  public.student_requests;
begin
  if p_tipo = 'remarcacao' then
    if not (v_cfg ->> 'remarcacoes')::boolean then
      raise exception 'As solicitações de remarcação não estão disponíveis. Fale com a recepção.' using errcode = '42501';
    end if;
    v_data := app.data_ou(v_dados ->> 'data', null);
    v_hora := coalesce(v_dados ->> 'hora', '');
    if v_data is null or not exists (select 1 from app.aluno_aulas_intervalo(v_id, v_data, v_data) a
                                       where a.status = 'agendada' and a.hora = v_hora) then
      raise exception 'Aula não encontrada na sua agenda.' using errcode = '22023';
    end if;
    v_ant := coalesce(app.numero(v_reg ->> 'prazo_aviso_falta_horas'), 0);
    if app.instante_aula(v_data, v_hora) < now() + v_ant * interval '1 hour' then
      raise exception 'Pelo seu contrato, a remarcação precisa ser pedida com pelo menos % horas de antecedência. Fale com a recepção.',
        v_ant using errcode = '22023';
    end if;
    if exists (select 1 from public.student_requests s where s.client_id = v_id and s.tipo = 'remarcacao'
                and s.aula_data = v_data and s.aula_hora = v_hora and s.status in ('pendente', 'aprovada')) then
      raise exception 'Já existe uma solicitação para esta aula.' using errcode = '22023';
    end if;
    v_lim := app.numero(v_reg ->> 'limite_remarcacoes_mes');
    if v_lim is not null then
      select count(*) into v_n from public.student_requests s
       where s.client_id = v_id and s.tipo = 'remarcacao' and s.status in ('pendente', 'aprovada')
         and date_trunc('month', s.aula_data) = date_trunc('month', v_data);
      if v_n >= v_lim then
        raise exception 'Seu contrato permite até % remarcação(ões) por mês, e esse limite já foi atingido neste mês.',
          v_lim using errcode = '22023';
      end if;
    end if;
  elsif p_tipo in ('renovacao', 'cancelamento') then
    if not (v_cfg ->> 'solicitacoesPlano')::boolean then
      raise exception 'Esta solicitação não está disponível pelo app. Fale com a recepção.' using errcode = '42501';
    end if;
    if exists (select 1 from public.student_requests s where s.client_id = v_id and s.tipo = p_tipo and s.status = 'pendente') then
      raise exception 'Você já tem uma solicitação deste tipo aguardando a clínica.' using errcode = '22023';
    end if;
  else
    raise exception 'Tipo de solicitação inválido.' using errcode = '22023';
  end if;
  if length(coalesce(v_dados ->> 'mensagem', '')) > 1000 or length(coalesce(v_dados ->> 'sugestao', '')) > 300 then
    raise exception 'Texto longo demais.' using errcode = '22023';
  end if;
  if p_tipo in ('remarcacao', 'cancelamento') and btrim(coalesce(v_dados ->> 'mensagem', '')) = '' then
    raise exception 'Conte o motivo para a clínica.' using errcode = '22023';
  end if;

  insert into public.student_requests (client_id, tipo, aula_data, aula_hora, sugestao, mensagem)
  values (v_id, p_tipo, v_data, nullif(v_hora, ''), nullif(btrim(coalesce(v_dados ->> 'sugestao', '')), ''),
          nullif(btrim(coalesce(v_dados ->> 'mensagem', '')), ''))
  returning * into v_novo;
  return jsonb_build_object('id', v_novo.id, 'status', v_novo.status);
end $$;

create or replace function public.aluno_cancelar_solicitacao(p_id text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_id text := app.exigir_aluno();
begin
  update public.student_requests set status = 'cancelada', updated_at = now()
   where id = p_id and client_id = v_id and status = 'pendente';
  if not found then raise exception 'Solicitação não encontrada ou já respondida.' using errcode = '22023'; end if;
end $$;

create or replace function public.aluno_solicitacoes() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', s.id, 'tipo', s.tipo, 'status', s.status, 'aulaData', s.aula_data, 'aulaHora', s.aula_hora,
           'sugestao', s.sugestao, 'mensagem', s.mensagem, 'resposta', s.resposta,
           'criadaEm', s.created_at, 'respondidaEm', s.respondido_em) order by s.created_at desc), '[]'::jsonb)
    from public.student_requests s
   where s.client_id = app.exigir_aluno() and s.created_at > now() - interval '180 days'
$$;

create or replace function app.aluno_nao_lidas(p_cliente text) returns int
language sql stable security definer set search_path = '' as $$
  select (select count(*) from public.student_notifications n
           where n.client_id = p_cliente and n.created_at > coalesce(a.notificacoes_lidas_em, '-infinity')
             and n.created_at > now() - interval '60 days')::int
       + (select count(*) from public.portal_announcements c
           where c.created_at > coalesce(a.notificacoes_lidas_em, '-infinity')
             and (c.expira_em is null or c.expira_em >= app.hoje()))::int
    from public.student_accounts a where a.client_id = p_cliente
$$;

create or replace function public.aluno_notificacoes() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_id    text := app.exigir_aluno();
  v_cfg   jsonb := app.config_portal();
  v_lidas timestamptz;
  v_pl    public.student_plans := app.aluno_plano_atual(v_id);
  v_lemb  jsonb := '[]'::jsonb;
  v_aula  record;
  v_parc  record;
begin
  if not (v_cfg ->> 'notificacoes')::boolean then
    return jsonb_build_object('ativo', false, 'itens', '[]'::jsonb, 'lembretes', '[]'::jsonb, 'naoLidas', 0);
  end if;
  select notificacoes_lidas_em into v_lidas from public.student_accounts where client_id = v_id;

  select * into v_aula from app.aluno_aulas_intervalo(v_id, app.hoje(), app.hoje() + 1) a
   where a.status = 'agendada' and app.instante_aula(a.data, a.hora) between now() and now() + interval '24 hours'
   order by a.data, a.hora limit 1;
  if v_aula.data is not null then
    v_lemb := v_lemb || jsonb_build_object('tipo', 'aula', 'tela', 'aulas',
      'titulo', case when v_aula.data = app.hoje() then 'Aula hoje' else 'Aula amanhã' end,
      'texto', v_aula.modalidade || coalesce(' às ' || nullif(v_aula.hora, ''), '') || coalesce(' · com ' || v_aula.instrutor, ''));
  end if;
  select * into v_parc from app.aluno_parcelas(v_id) p
   where p.status = 'vencido' or (p.status = 'aberto' and p.vencimento <= app.hoje() + 3)
   order by p.vencimento limit 1;
  if v_parc.id is not null then
    v_lemb := v_lemb || jsonb_build_object('tipo', 'vencimento', 'tela', 'financeiro',
      'titulo', case when v_parc.status = 'vencido' then 'Mensalidade em aberto' else 'Mensalidade vence em breve' end,
      'texto', 'Vencimento em ' || to_char(v_parc.vencimento, 'DD/MM') || '.');
  end if;
  if app.situacao_plano(v_pl) = 'vencendo' then
    v_lemb := v_lemb || jsonb_build_object('tipo', 'plano', 'tela', 'plano', 'titulo', 'Seu plano está terminando',
      'texto', 'Término em ' || to_char(app.data_ou(v_pl.data ->> 'dataFim', null), 'DD/MM') || '. Fale com a Arabesk para renovar.');
  end if;

  return jsonb_build_object('ativo', true, 'lembretes', v_lemb, 'naoLidas', coalesce(app.aluno_nao_lidas(v_id), 0),
    'itens', coalesce((select jsonb_agg(y.x order by y.em desc) from (
        select jsonb_build_object('tipo', n.tipo, 'titulo', n.titulo, 'texto', n.texto, 'tela', n.tela, 'em', n.created_at,
                                  'nova', n.created_at > coalesce(v_lidas, '-infinity')) as x, n.created_at as em
          from public.student_notifications n
         where n.client_id = v_id and n.created_at > now() - interval '60 days'
        union all
        select jsonb_build_object('tipo', 'comunicado', 'titulo', c.titulo, 'texto', c.texto, 'tela', null, 'em', c.created_at,
                                  'nova', c.created_at > coalesce(v_lidas, '-infinity')), c.created_at
          from public.portal_announcements c
         where c.expira_em is null or c.expira_em >= app.hoje()
        order by em desc limit 80) y), '[]'::jsonb));
end $$;

create or replace function public.aluno_notificacoes_lidas() returns void
language sql volatile security definer set search_path = '' as $$
  update public.student_accounts set notificacoes_lidas_em = now() where client_id = app.exigir_aluno()
$$;

-- Sessão e início passam a informar as notificações não lidas.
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
  -- clienteId serve só para montar a pasta da foto (clientes/<id>/); nenhuma
  -- função do portal aceita id vindo do navegador.
  return jsonb_build_object(
    'ok', true,
    'clienteId', v_id,
    'nome', v_cli.data ->> 'name',
    'foto', nullif(v_cli.data ->> 'foto', ''),
    'cor', v_cli.data ->> 'color',
    'naoLidas', case when (v_cfg ->> 'notificacoes')::boolean then coalesce(app.aluno_nao_lidas(v_id), 0) else 0 end,
    'portal', v_cfg - 'novosAcessos');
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
    'financeiro', v_fin - 'itens',
    'naoLidas', case when (app.config_portal() ->> 'notificacoes')::boolean then coalesce(app.aluno_nao_lidas(v_id), 0) else 0 end);
end $$;

-- ---------------------------------------------------------------------
-- Equipe: feedback, avaliações, solicitações e comunicados
-- ---------------------------------------------------------------------
-- Quem registra aula (Pilates: criar) ou atende (Pilates/Calendário: editar).
create or replace function app.pode_dar_feedback() returns boolean
language sql stable security definer set search_path = '' as $$
  select app.pode(array['pilates'], 'criar') or app.pode(array['pilates', 'calendario'], 'editar')
$$;

-- Texto vazio apaga o feedback. Notifica o aluno quando passa a ser
-- compartilhado (ou o texto compartilhado muda).
create or replace function public.feedback_aula_salvar(p_checkin text, p_texto text, p_compartilhado boolean) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_eu  public.staff := app.staff_atual();
  v_ck  public.checkins;
  v_ant public.class_feedbacks;
  v_txt text := btrim(coalesce(p_texto, ''));
begin
  if v_eu.id is null or not app.pode_dar_feedback() then
    raise exception 'Seu perfil não pode registrar feedback de aula.' using errcode = '42501';
  end if;
  select * into v_ck from public.checkins where id = p_checkin;
  if v_ck.id is null then raise exception 'Aula não encontrada.' using errcode = '22023'; end if;
  if length(v_txt) > 1000 then raise exception 'O feedback pode ter no máximo 1000 caracteres.' using errcode = '22023'; end if;
  select * into v_ant from public.class_feedbacks where checkin_id = p_checkin;
  if v_txt = '' then
    delete from public.class_feedbacks where checkin_id = p_checkin;
    return null;
  end if;
  insert into public.class_feedbacks (checkin_id, client_id, staff_id, texto, compartilhado)
  values (p_checkin, v_ck.data ->> 'clientId', v_eu.id, v_txt, coalesce(p_compartilhado, false))
  on conflict (checkin_id) do update set texto = excluded.texto, compartilhado = excluded.compartilhado,
         staff_id = excluded.staff_id, updated_at = now();
  if coalesce(p_compartilhado, false) and (v_ant.checkin_id is null or not v_ant.compartilhado or v_ant.texto <> v_txt) then
    perform app.notificar_aluno(v_ck.data ->> 'clientId', 'feedback', 'Novo feedback da sua aula',
      'Aula de ' || app.data_hora_br(v_ck.data ->> 'data', v_ck.data ->> 'hora') || coalesce(' · ' || (v_eu.data ->> 'name'), '') || '.', 'aulas');
  end if;
  return jsonb_build_object('texto', v_txt, 'compartilhado', coalesce(p_compartilhado, false));
end $$;

-- Feedbacks e avaliações das aulas de um cliente (Histórico da ficha).
create or replace function public.aulas_app_do_cliente(p_client_id text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not app.pode(array['clientes', 'pilates'], 'ver') then null else jsonb_build_object(
    'podeEditar', app.pode_dar_feedback(),
    'feedbacks', coalesce((select jsonb_object_agg(f.checkin_id, jsonb_build_object('texto', f.texto, 'compartilhado', f.compartilhado,
                     'profissional', (select s.data ->> 'name' from public.staff s where s.id = f.staff_id)))
                   from public.class_feedbacks f where f.client_id = p_client_id), '{}'::jsonb),
    'avaliacoes', coalesce((select jsonb_object_agg(r.checkin_id, jsonb_build_object('nota', r.nota, 'comentario', r.comentario, 'em', r.created_at))
                   from public.class_ratings r where r.client_id = p_client_id), '{}'::jsonb)) end
$$;

create or replace function public.portal_avaliacoes_resumo() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not app.pode(array['clientes', 'pilates'], 'ver') then null else jsonb_build_object(
    'media90', (select round(avg(nota)::numeric, 1) from public.class_ratings where created_at > now() - interval '90 days'),
    'total90', (select count(*) from public.class_ratings where created_at > now() - interval '90 days'),
    'recentes', coalesce((select jsonb_agg(x order by x ->> 'em' desc) from (
        select jsonb_build_object('nota', r.nota, 'comentario', r.comentario, 'em', r.created_at,
                 'clientId', r.client_id, 'aluno', c.data ->> 'name',
                 'aula', app.data_hora_br(k.data ->> 'data', k.data ->> 'hora'),
                 'profissional', (select s.data ->> 'name' from public.staff s where s.id = k.data ->> 'staffId')) as x
          from public.class_ratings r
          join public.clients c on c.id = r.client_id
          join public.checkins k on k.id = r.checkin_id
         order by r.created_at desc limit 30) y), '[]'::jsonb)) end
$$;

create or replace function public.portal_solicitacoes(p_situacao text default 'pendente') returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not app.pode(array['clientes', 'pilates'], 'ver') then null else
    coalesce((select jsonb_agg(jsonb_build_object(
             'id', s.id, 'tipo', s.tipo, 'status', s.status, 'clientId', s.client_id, 'aluno', c.data ->> 'name',
             'telefone', c.data ->> 'phone', 'aulaData', s.aula_data, 'aulaHora', s.aula_hora, 'sugestao', s.sugestao,
             'mensagem', s.mensagem, 'resposta', s.resposta, 'criadaEm', s.created_at, 'respondidaEm', s.respondido_em,
             'respondidaPor', (select st.data ->> 'name' from public.staff st where st.id = s.respondido_por))
           order by s.created_at desc)
       from public.student_requests s join public.clients c on c.id = s.client_id
      where (p_situacao = 'pendente' and s.status = 'pendente')
         or (p_situacao = 'todas' and s.created_at > now() - interval '90 days')), '[]'::jsonb) end
$$;

create or replace function public.portal_solicitacao_responder(p_id text, p_status text, p_resposta text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_eu public.staff := app.staff_atual();
  v_s  public.student_requests;
  v_rot text;
begin
  if v_eu.id is null or not (app.pode(array['pilates'], 'editar') or app.pode(array['clientes'], 'editar')) then
    raise exception 'Seu perfil não pode responder solicitações do app.' using errcode = '42501';
  end if;
  if p_status not in ('aprovada', 'recusada') then raise exception 'Resposta inválida.' using errcode = '22023'; end if;
  if length(coalesce(p_resposta, '')) > 500 then raise exception 'A resposta pode ter no máximo 500 caracteres.' using errcode = '22023'; end if;
  if p_status = 'recusada' and btrim(coalesce(p_resposta, '')) = '' then
    raise exception 'Explique ao aluno o motivo da recusa.' using errcode = '22023';
  end if;
  update public.student_requests
     set status = p_status, resposta = nullif(btrim(coalesce(p_resposta, '')), ''),
         respondido_por = v_eu.id, respondido_em = now(), updated_at = now()
   where id = p_id and status = 'pendente'
  returning * into v_s;
  if v_s.id is null then raise exception 'Solicitação não encontrada ou já respondida.' using errcode = '22023'; end if;
  v_rot := case v_s.tipo when 'remarcacao' then 'Remarcação' when 'renovacao' then 'Renovação' else 'Cancelamento' end;
  perform app.notificar_aluno(v_s.client_id, 'solicitacao',
    v_rot || case when p_status = 'aprovada' then ' aprovada' else ' recusada' end,
    case when v_s.tipo = 'remarcacao' then 'Aula de ' || app.data_hora_br(v_s.aula_data::text, v_s.aula_hora) || '. ' else '' end
      || coalesce(v_s.resposta, ''), case when v_s.tipo = 'remarcacao' then 'aulas' else 'plano' end);
  return jsonb_build_object('id', v_s.id, 'status', v_s.status);
end $$;

create or replace function public.portal_comunicados() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when (app.staff_atual()).role is distinct from 'Administrador' then null else
    coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'titulo', c.titulo, 'texto', c.texto, 'expiraEm', c.expira_em,
             'em', c.created_at, 'vigente', c.expira_em is null or c.expira_em >= app.hoje()) order by c.created_at desc)
       from public.portal_announcements c where c.created_at > now() - interval '365 days'), '[]'::jsonb) end
$$;

create or replace function public.portal_comunicado_salvar(p_titulo text, p_texto text, p_expira date) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_eu public.staff := app.staff_atual();
  v_id text;
begin
  if v_eu.role is distinct from 'Administrador' then
    raise exception 'Apenas o administrador publica comunicados no app.' using errcode = '42501';
  end if;
  if btrim(coalesce(p_titulo, '')) = '' or btrim(coalesce(p_texto, '')) = '' then
    raise exception 'Preencha o título e o texto do comunicado.' using errcode = '22023';
  end if;
  if length(p_titulo) > 120 or length(p_texto) > 1000 then
    raise exception 'Comunicado longo demais (título até 120 e texto até 1000 caracteres).' using errcode = '22023';
  end if;
  if p_expira is not null and p_expira < app.hoje() then
    raise exception 'A data final não pode estar no passado.' using errcode = '22023';
  end if;
  insert into public.portal_announcements (titulo, texto, expira_em, criado_por)
  values (btrim(p_titulo), btrim(p_texto), p_expira, v_eu.id) returning id into v_id;
  return jsonb_build_object('id', v_id);
end $$;

create or replace function public.portal_comunicado_excluir(p_id text) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if (app.staff_atual()).role is distinct from 'Administrador' then
    raise exception 'Apenas o administrador remove comunicados.' using errcode = '42501';
  end if;
  delete from public.portal_announcements where id = p_id;
end $$;

-- ---------------------------------------------------------------------
-- Privilégios
-- ---------------------------------------------------------------------
revoke all on function app.notificar_aluno(text,text,text,text,text), app.data_hora_br(text,text),
                       app.notificar_agenda(), app.notificar_pagamento(), app.regras_aluno(text),
                       app.instante_aula(date,text), app.aluno_nao_lidas(text), app.pode_dar_feedback(),
                       public.aluno_avaliar_aula(text,int,text), public.aluno_solicitar(text,jsonb),
                       public.aluno_cancelar_solicitacao(text), public.aluno_solicitacoes(),
                       public.aluno_notificacoes(), public.aluno_notificacoes_lidas(),
                       public.feedback_aula_salvar(text,text,boolean), public.aulas_app_do_cliente(text),
                       public.portal_avaliacoes_resumo(), public.portal_solicitacoes(text),
                       public.portal_solicitacao_responder(text,text,text), public.portal_comunicados(),
                       public.portal_comunicado_salvar(text,text,date), public.portal_comunicado_excluir(text)
  from public, anon;
grant execute on function public.aluno_avaliar_aula(text,int,text), public.aluno_solicitar(text,jsonb),
                          public.aluno_cancelar_solicitacao(text), public.aluno_solicitacoes(),
                          public.aluno_notificacoes(), public.aluno_notificacoes_lidas(),
                          public.feedback_aula_salvar(text,text,boolean), public.aulas_app_do_cliente(text),
                          public.portal_avaliacoes_resumo(), public.portal_solicitacoes(text),
                          public.portal_solicitacao_responder(text,text,text), public.portal_comunicados(),
                          public.portal_comunicado_salvar(text,text,date), public.portal_comunicado_excluir(text)
  to authenticated;
