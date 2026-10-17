-- =====================================================================
-- ARABESK CRM — esquema inicial no Supabase
-- ---------------------------------------------------------------------
-- Princípios:
--  * Toda tabela tem RLS. Nenhum dado sai do banco sem um funcionário
--    ativo autenticado, e cada escrita passa pela mesma matriz de
--    permissões que a tela usa (tela × ação).
--  * Senhas ficam no Supabase Auth (bcrypt). Nada de hash no navegador.
--  * Funcionários só são criados/alterados pelas funções do servidor
--    (Netlify), que usam a chave secreta — o navegador não escreve em
--    "staff", então ninguém consegue se promover a Administrador.
--  * Regras que não podem depender da boa vontade do navegador ficam
--    aqui: conflito de agenda, check-in com desconto de aula, saldo do
--    plano e auditoria.
-- =====================================================================

create schema if not exists app;
revoke all on schema app from public, anon;
grant usage on schema app to authenticated, service_role;

-- ---------------------------------------------------------------------
-- Utilidades
-- ---------------------------------------------------------------------
create or replace function app.novo_id() returns text
language sql volatile set search_path = '' as $$
  select replace(gen_random_uuid()::text, '-', '')
$$;

create or replace function app.numero(v text) returns numeric
language sql immutable set search_path = '' as $$
  select case when v ~ '^\s*-?\d+(\.\d+)?\s*$' then trim(v)::numeric end
$$;

-- Requisição feita com a chave secreta (scripts de importação/manutenção)?
create or replace function app.eh_servico() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
    '') = 'service_role'
$$;

create or replace function app.hhmm_para_min(v text) returns int
language sql immutable set search_path = '' as $$
  select case when v ~ '^\d{1,2}:\d{2}'
              then split_part(v, ':', 1)::int * 60 + substr(split_part(v, ':', 2), 1, 2)::int end
$$;

-- ---------------------------------------------------------------------
-- Auditoria (LGPD): quem mudou o quê e quando. Fica no esquema "app",
-- que não é exposto pela API — só se consulta pelo painel do Supabase.
-- ---------------------------------------------------------------------
create table app.audit_log (
  id          bigint generated always as identity primary key,
  em          timestamptz not null default now(),
  tabela      text not null,
  registro_id text,
  operacao    text not null,
  usuario     uuid,
  antes       jsonb,
  depois      jsonb
);
create index audit_log_em_idx on app.audit_log (em desc);
create index audit_log_registro_idx on app.audit_log (tabela, registro_id);
revoke all on app.audit_log from public, anon, authenticated;

create or replace function app.auditar() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_antes  jsonb;
  v_depois jsonb;
begin
  if tg_op <> 'INSERT' then v_antes := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then v_depois := to_jsonb(new); end if;
  insert into app.audit_log (tabela, registro_id, operacao, usuario, antes, depois)
  values (tg_table_name,
          coalesce(v_depois->>'id', v_depois->>'chave', v_antes->>'id', v_antes->>'chave'),
          tg_op, auth.uid(), v_antes, v_depois);
  return null;
end $$;

-- Carimbo de data/autor. Também tira um eventual "id" de dentro do JSON,
-- para a coluna id ser a única fonte da verdade.
create or replace function app.carimbar() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.created_by := auth.uid();
  else
    new.created_at := old.created_at;
    new.created_by := old.created_by;
  end if;
  if new.data ? 'id' then new.data := new.data - 'id'; end if;
  return new;
end $$;

-- ---------------------------------------------------------------------
-- Funcionários
-- ---------------------------------------------------------------------
create table public.staff (
  id           text primary key check (length(id) between 1 and 100),
  auth_user_id uuid unique references auth.users (id) on delete set null,
  cpf          text not null unique check (cpf ~ '^\d{11}$'),
  role         text not null check (role in ('Administrador','Recepção','Financeiro','Profissional de Saúde')),
  active       boolean not null default true,
  data         jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  created_by   uuid,
  updated_by   uuid
);

-- ---------------------------------------------------------------------
-- Configurações da clínica (objetos, não listas)
-- ---------------------------------------------------------------------
create table public.app_config (
  chave      text primary key
             check (chave in ('clinicSettings','whatsappSettings','pilatesSettings','permissions')),
  valor      jsonb not null default '{}'::jsonb check (jsonb_typeof(valor) = 'object'),
  updated_at timestamptz not null default now(),
  updated_by uuid
);

-- ---------------------------------------------------------------------
-- Demais tabelas. Todas têm o mesmo formato: id + documento JSON.
-- O front-end já trabalha com objetos livres (camelCase); guardá-los
-- como jsonb preserva todos os campos sem um mapeamento coluna a coluna
-- que quebraria a cada campo novo.
-- ---------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array[
    'clients','rooms','services','appointments','ledger','payment_methods',
    'accounts','commissions','receivables','payables','leads','packages',
    'pilates_plans','pilates_classes','pilates_contracts',
    'client_assessments','student_plans','checkins','timeline'
  ] loop
    execute format($f$
      create table public.%I (
        id         text primary key check (length(id) between 1 and 100),
        data       jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now(),
        created_by uuid,
        updated_by uuid
      )$f$, t);
  end loop;
end $$;

-- Carimbo, auditoria e RLS em todas as tabelas de dados
do $$
declare
  t text;
begin
  foreach t in array array[
    'staff','clients','rooms','services','appointments','ledger','payment_methods',
    'accounts','commissions','receivables','payables','leads','packages',
    'pilates_plans','pilates_classes','pilates_contracts',
    'client_assessments','student_plans','checkins','timeline'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create trigger a_carimbar before insert or update on public.%I
                    for each row execute function app.carimbar()', t);
    execute format('create trigger z_auditar after insert or update or delete on public.%I
                    for each row execute function app.auditar()', t);
  end loop;
end $$;

alter table public.app_config enable row level security;
create trigger z_auditar after insert or update or delete on public.app_config
  for each row execute function app.auditar();

create index appointments_data_idx on public.appointments ((data->>'date'));
create index checkins_cliente_idx  on public.checkins ((data->>'clientId'));
create index checkins_plano_idx    on public.checkins ((data->>'planoAlunoId'));
create index timeline_cliente_idx  on public.timeline ((data->>'clientId'));

-- ---------------------------------------------------------------------
-- Permissões (espelha DEFAULT_PERMISSIONS do front-end)
-- ---------------------------------------------------------------------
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

-- Funcionário logado e ativo (ou null)
create or replace function app.staff_atual() returns public.staff
language sql stable security definer set search_path = '' as $$
  select s.* from public.staff s
   where s.auth_user_id = auth.uid() and s.active
   limit 1
$$;

create or replace function app.eh_funcionario() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff s where s.auth_user_id = auth.uid() and s.active)
$$;

-- Mesma regra de hasPermission() no navegador: tela ausente da matriz
-- salva cai no padrão do perfil; lista vazia gravada continua bloqueando.
create or replace function app.has_perm(p_tela text, p_acao text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_role   text;
  v_custom jsonb;
  v_regras jsonb;
begin
  select s.role into v_role from public.staff s
   where s.auth_user_id = auth.uid() and s.active limit 1;
  if v_role is null then return false; end if;
  if v_role = 'Administrador' then return true; end if;

  select c.valor -> v_role into v_custom from public.app_config c where c.chave = 'permissions';
  if v_custom is not null and jsonb_typeof(v_custom) = 'object' and v_custom ? p_tela then
    v_regras := v_custom -> p_tela;
  else
    v_regras := app.permissoes_padrao() -> v_role -> p_tela;
  end if;
  return coalesce(jsonb_typeof(v_regras) = 'array' and v_regras ? p_acao, false);
end $$;

create or replace function app.pode(p_telas text[], p_acao text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from unnest(p_telas) t where app.has_perm(t, p_acao))
$$;

-- p_telas null = qualquer funcionário ativo pode ler
create or replace function app.pode_ler(p_telas text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select case when p_telas is null then app.eh_funcionario() else app.pode(p_telas, 'ver') end
$$;

revoke all on all functions in schema app from public, anon;
grant execute on function app.has_perm(text,text), app.pode(text[],text), app.pode_ler(text[]),
                          app.eh_funcionario(), app.staff_atual(), app.numero(text),
                          app.hhmm_para_min(text), app.novo_id(), app.eh_servico()
  to authenticated, service_role;

-- ---------------------------------------------------------------------
-- Políticas RLS
-- ---------------------------------------------------------------------
create or replace function app.criar_politicas(p_tabela text, p_escrita text[], p_leitura text[])
returns void language plpgsql set search_path = '' as $$
begin
  execute format('create policy ler on public.%I for select to authenticated
                  using ((select app.pode_ler(%L::text[])))', p_tabela, p_leitura);
  if p_escrita is null then return; end if;
  execute format('create policy criar on public.%I for insert to authenticated
                  with check ((select app.pode(%L::text[], ''criar'')))', p_tabela, p_escrita);
  execute format('create policy editar on public.%I for update to authenticated
                  using ((select app.pode(%L::text[], ''editar'')))
                  with check ((select app.pode(%L::text[], ''editar'')))', p_tabela, p_escrita, p_escrita);
  execute format('create policy excluir on public.%I for delete to authenticated
                  using ((select app.pode(%L::text[], ''excluir'')))', p_tabela, p_escrita);
end $$;
revoke all on function app.criar_politicas(text,text[],text[]) from public, anon, authenticated;

select app.criar_politicas('clients',           array['clientes'],            null);
select app.criar_politicas('rooms',             array['salas'],               null);
-- Planos de Pilates viram serviços automaticamente, então quem cuida do
-- Pilates também escreve em services.
select app.criar_politicas('services',          array['servicos','pilates'],  null);
select app.criar_politicas('appointments',      array['calendario'],          null);
select app.criar_politicas('ledger',            array['financeiro'],          array['financeiro','painel']);
select app.criar_politicas('payment_methods',   array['financeiro'],          array['financeiro','painel']);
select app.criar_politicas('accounts',          array['financeiro'],          array['financeiro','painel']);
select app.criar_politicas('commissions',       array['financeiro'],          array['financeiro','painel']);
select app.criar_politicas('receivables',       array['financeiro'],          array['financeiro','painel']);
select app.criar_politicas('payables',          array['financeiro'],          array['financeiro','painel']);
select app.criar_politicas('packages',          array['financeiro'],          array['financeiro','painel']);
select app.criar_politicas('leads',             array['comercial'],           array['comercial','painel']);
select app.criar_politicas('pilates_plans',     array['pilates'],             null);
select app.criar_politicas('pilates_classes',   array['pilates'],             null);
select app.criar_politicas('pilates_contracts', array['pilates'],             null);
select app.criar_politicas('student_plans',     array['pilates'],             null);
-- Check-in só entra pela função registrar_checkin (que desconta a aula)
select app.criar_politicas('checkins',          null,                         null);
-- Funcionários só pelas funções do servidor
select app.criar_politicas('staff',             null,                         null);

-- Dado clínico: leitura restrita a quem vê Clientes ou Pilates.
-- A ficha grava avaliação com "editar" de Clientes, por isso o insert
-- aceita editar ou criar.
create policy ler on public.client_assessments for select to authenticated
  using ((select app.pode(array['clientes','pilates'], 'ver')));
create policy criar on public.client_assessments for insert to authenticated
  with check ((select app.pode(array['clientes'], 'editar')) or (select app.pode(array['clientes'], 'criar')));
create policy editar on public.client_assessments for update to authenticated
  using ((select app.pode(array['clientes'], 'editar')))
  with check ((select app.pode(array['clientes'], 'editar')));
create policy excluir on public.client_assessments for delete to authenticated
  using ((select app.pode(array['clientes'], 'excluir')));

create policy ler on public.timeline for select to authenticated
  using ((select app.pode(array['clientes','pilates'], 'ver')));
create policy criar on public.timeline for insert to authenticated
  with check ((select app.pode(array['clientes'], 'editar')) or (select app.pode(array['clientes','pilates'], 'criar')));
create policy editar on public.timeline for update to authenticated
  using ((select app.pode(array['clientes','pilates'], 'editar')))
  with check ((select app.pode(array['clientes','pilates'], 'editar')));
create policy excluir on public.timeline for delete to authenticated
  using ((select app.pode(array['clientes','pilates'], 'excluir')));

create policy ler on public.app_config for select to authenticated
  using ((select app.eh_funcionario()));

-- ---------------------------------------------------------------------
-- Privilégios de tabela (defesa em profundidade, além do RLS)
-- ---------------------------------------------------------------------
revoke all on all tables in schema public from anon;
revoke truncate, references, trigger on all tables in schema public from authenticated;
revoke insert, update, delete on public.staff, public.app_config, public.checkins from authenticated;

-- ---------------------------------------------------------------------
-- Regra de agenda: conflito de profissional, cliente e sala.
-- O navegador já valida, mas duas recepcionistas marcando ao mesmo tempo
-- passariam pelas duas validações. Aqui o lock por dia serializa.
-- ---------------------------------------------------------------------
create or replace function app.validar_agendamento() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_status text := coalesce(new.data->>'status', 'agendado');
  v_ini    int;
  v_fim    int;
  v_buf    int;
  v_cfg    jsonb;
  v_rot    text;
  c        record;
begin
  if v_status = 'cancelado' then return new; end if;
  -- Importação da planilha antiga (chave secreta) traz o histórico como
  -- está, inclusive sobreposições antigas. O navegador nunca passa aqui.
  if app.eh_servico() then return new; end if;

  -- Atualização que não mexe em horário/recursos/status não revalida:
  -- marcar "lembrete enviado" não pode falhar por um conflito antigo.
  if tg_op = 'UPDATE'
     and (old.data->>'date')     is not distinct from (new.data->>'date')
     and (old.data->>'start')    is not distinct from (new.data->>'start')
     and (old.data->>'duration') is not distinct from (new.data->>'duration')
     and (old.data->>'staffId')  is not distinct from (new.data->>'staffId')
     and (old.data->>'clientId') is not distinct from (new.data->>'clientId')
     and (old.data->>'roomId')   is not distinct from (new.data->>'roomId')
     and coalesce(old.data->>'status','agendado') = v_status then
    return new;
  end if;

  v_ini := app.hhmm_para_min(new.data->>'start');
  if v_ini is null or coalesce(new.data->>'date','') !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'Agendamento com data ou horário inválido.' using errcode = '22023';
  end if;
  v_fim := v_ini + coalesce(app.numero(new.data->>'duration'), 0)::int;
  if v_fim <= v_ini then
    raise exception 'A duração do atendimento precisa ser maior que zero.' using errcode = '22023';
  end if;

  select valor into v_cfg from public.app_config where chave = 'clinicSettings';
  v_cfg := coalesce(v_cfg, '{}'::jsonb);
  v_buf := coalesce(app.numero(v_cfg->>'buffer'), 0)::int;

  perform pg_advisory_xact_lock(hashtext('agenda:' || (new.data->>'date')));

  for c in
    select a.data from public.appointments a
     where a.id <> new.id
       and a.data->>'date' = new.data->>'date'
       and coalesce(a.data->>'status','agendado') in ('agendado','confirmado','atendimento','concluido')
       and app.hhmm_para_min(a.data->>'start') is not null
       and (v_ini - v_buf) < app.hhmm_para_min(a.data->>'start') + coalesce(app.numero(a.data->>'duration'),0)::int
       and app.hhmm_para_min(a.data->>'start') < (v_fim + v_buf)
  loop
    v_rot := null;
    if coalesce(v_cfg->'blockStaff', 'true'::jsonb) <> 'false'::jsonb
       and c.data->>'staffId' = new.data->>'staffId' then v_rot := 'Profissional';
    elsif coalesce(v_cfg->'blockClient', 'true'::jsonb) <> 'false'::jsonb
       and c.data->>'clientId' = new.data->>'clientId' then v_rot := 'Cliente';
    elsif coalesce(v_cfg->'blockRoom', 'true'::jsonb) <> 'false'::jsonb
       and coalesce(c.data->>'roomId','') <> '' and c.data->>'roomId' = new.data->>'roomId' then v_rot := 'Sala';
    end if;
    if v_rot is not null then
      raise exception '% indisponível: já existe atendimento às % neste dia (outra pessoa pode ter acabado de marcar).',
        v_rot, c.data->>'start' using errcode = '23P01';
    end if;
  end loop;
  return new;
end $$;

create trigger b_validar_agendamento before insert or update on public.appointments
  for each row execute function app.validar_agendamento();

-- ---------------------------------------------------------------------
-- Saldo do plano: derivado dos check-ins, nunca contador manual.
-- Um navegador com dado velho não consegue sobrescrever o saldo.
-- ---------------------------------------------------------------------
create or replace function app.recalcular_saldo_plano() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.data := jsonb_set(new.data, '{aulasUtilizadas}', to_jsonb((
    select count(*) from public.checkins k
     where k.data->>'planoAlunoId' = new.id
       and k.data->'consumiuAula' = 'true'::jsonb)));
  return new;
end $$;

create trigger b_recalcular_saldo before insert or update on public.student_plans
  for each row execute function app.recalcular_saldo_plano();

create or replace function app.checkin_mudou() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.student_plans set updated_at = now()
   where id in (case when tg_op <> 'INSERT' then old.data->>'planoAlunoId' end,
                case when tg_op <> 'DELETE' then new.data->>'planoAlunoId' end);
  return null;
end $$;

create trigger y_checkin_mudou after insert or update or delete on public.checkins
  for each row execute function app.checkin_mudou();

-- ---------------------------------------------------------------------
-- RPCs expostas ao navegador
-- ---------------------------------------------------------------------

-- Tela inicial: existe algum funcionário? (decide entre login e primeiro acesso)
create or replace function public.estado_inicial() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('temFuncionarios', exists (select 1 from public.staff))
$$;

-- Usada pelas funções do servidor para checar a permissão de quem chamou
create or replace function public.tenho_permissao(p_tela text, p_acao text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.has_perm(p_tela, p_acao)
$$;

create or replace function public.salvar_config(p_chave text, p_valor jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if p_chave not in ('clinicSettings','whatsappSettings','pilatesSettings','permissions') then
    raise exception 'Configuração desconhecida.' using errcode = '22023';
  end if;
  if p_valor is null or jsonb_typeof(p_valor) <> 'object' then
    raise exception 'Valor de configuração inválido.' using errcode = '22023';
  end if;
  if p_chave = 'permissions' then
    if (app.staff_atual()).role is distinct from 'Administrador' then
      raise exception 'Apenas o administrador altera permissões.' using errcode = '42501';
    end if;
  elsif not app.has_perm('configuracoes', 'editar') then
    raise exception 'Seu perfil não pode alterar configurações.' using errcode = '42501';
  end if;

  insert into public.app_config (chave, valor, updated_by)
  values (p_chave, p_valor, auth.uid())
  on conflict (chave) do update set valor = excluded.valor, updated_at = now(), updated_by = auth.uid();
  return p_valor;
end $$;

-- Check-in: valida, impede duplicidade, decide se desconta aula pela
-- regra da clínica e registra o evento na linha do tempo — tudo numa
-- transação só.
create or replace function public.registrar_checkin(dados jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_eu      public.staff := app.staff_atual();
  v_cliente text := nullif(trim(coalesce(dados->>'clientId','')), '');
  v_dia     text := left(coalesce(dados->>'data',''), 10);
  v_hora    text := coalesce(dados->>'hora', '');
  v_sit     text := dados->>'situacao';
  v_plano   text := nullif(coalesce(dados->>'planoAlunoId',''), '');
  v_mod     text := left(coalesce(nullif(dados->>'modalidade',''), 'Pilates'), 60);
  v_obs     text := left(coalesce(dados->>'observacoes',''), 2000);
  v_cfg     jsonb;
  v_consome boolean := false;
  v_id      text := app.novo_id();
  v_tl_id   text := app.novo_id();
  v_ck      jsonb;
  v_tl      jsonb;
  v_pl      jsonb;
  v_rotulo  text;
begin
  if v_eu.id is null or not app.has_perm('pilates', 'criar') then
    raise exception 'Seu perfil não pode registrar check-in.' using errcode = '42501';
  end if;
  if v_sit is null or v_sit not in ('presente','falta_justificada','falta_sem_aviso','reposicao') then
    raise exception 'Situação de check-in inválida.' using errcode = '22023';
  end if;
  if v_dia !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'Data do check-in inválida.' using errcode = '22023';
  end if;
  if v_hora <> '' and v_hora !~ '^\d{2}:\d{2}$' then
    raise exception 'Horário do check-in inválido.' using errcode = '22023';
  end if;
  if v_cliente is null or not exists (select 1 from public.clients where id = v_cliente) then
    raise exception 'Aluno não encontrado.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('checkin:' || v_cliente || '|' || v_dia || '|' || v_hora));
  if exists (select 1 from public.checkins k
              where k.data->>'clientId' = v_cliente
                and left(k.data->>'data', 10) = v_dia
                and coalesce(k.data->>'hora','') = v_hora) then
    return jsonb_build_object('sucesso', false, 'erro', 'Este aluno já tem registro neste dia e horário.');
  end if;

  if v_plano is not null then
    if not exists (select 1 from public.student_plans p
                    where p.id = v_plano and p.data->>'clientId' = v_cliente) then
      raise exception 'O plano informado não pertence a este aluno.' using errcode = '22023';
    end if;
    select valor into v_cfg from public.app_config where chave = 'pilatesSettings';
    v_cfg := coalesce(v_cfg, '{}'::jsonb);
    v_consome := case v_sit
      when 'presente'          then coalesce(v_cfg->'consomePresente',         'true'::jsonb)  <> 'false'::jsonb
      when 'falta_sem_aviso'   then coalesce(v_cfg->'consomeFaltaSemAviso',    'true'::jsonb)  <> 'false'::jsonb
      when 'falta_justificada' then coalesce(v_cfg->'consomeFaltaJustificada', 'false'::jsonb) =  'true'::jsonb
      when 'reposicao'         then coalesce(v_cfg->'consomeReposicao',        'false'::jsonb) =  'true'::jsonb
    end;
  end if;

  v_ck := jsonb_build_object(
    'clientId', v_cliente, 'planoAlunoId', coalesce(v_plano, ''),
    'appointmentId', left(coalesce(dados->>'appointmentId',''), 100),
    'data', v_dia, 'hora', v_hora,
    'staffId', left(coalesce(dados->>'staffId',''), 100),
    'modalidade', v_mod, 'situacao', v_sit,
    'origem', left(coalesce(nullif(dados->>'origem',''), 'manual'), 30),
    'observacoes', v_obs, 'consumiuAula', v_consome,
    'registradoPor', v_eu.id, 'registradoEm', now());
  insert into public.checkins (id, data) values (v_id, v_ck);

  v_rotulo := case v_sit
    when 'presente' then 'Presente' when 'falta_justificada' then 'Falta justificada'
    when 'falta_sem_aviso' then 'Falta sem aviso' else 'Reposição' end;
  v_tl := jsonb_build_object(
    'clientId', v_cliente, 'data', v_dia, 'hora', v_hora, 'tipo', 'aula_pilates',
    'staffId', v_ck->>'staffId', 'titulo', v_rotulo || ' · ' || v_mod,
    'descricao', v_obs, 'referenciaId', v_id, 'criadoEm', now());
  insert into public.timeline (id, data) values (v_tl_id, v_tl);

  if v_plano is not null then
    select p.data || jsonb_build_object('id', p.id) into v_pl from public.student_plans p where p.id = v_plano;
  end if;

  return jsonb_build_object(
    'sucesso',  true,
    'checkin',  v_ck || jsonb_build_object('id', v_id),
    'timeline', v_tl || jsonb_build_object('id', v_tl_id),
    'plano',    v_pl,
    'saldo',    case when v_pl is null then null
                     else jsonb_build_object('aulasUtilizadas', v_pl->'aulasUtilizadas') end);
end $$;

-- Primeiro administrador: só a função do servidor (chave secreta) chama,
-- e só funciona enquanto não houver nenhum funcionário.
create or replace function public.registrar_primeiro_admin(
  p_auth_user uuid, p_id text, p_cpf text, p_data jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  lock table public.staff in share row exclusive mode;
  if exists (select 1 from public.staff) then
    raise exception 'Já existe funcionário cadastrado.' using errcode = '42501';
  end if;
  insert into public.staff (id, auth_user_id, cpf, role, active, data)
  values (p_id, p_auth_user, p_cpf, 'Administrador', true, coalesce(p_data, '{}'::jsonb));
end $$;

revoke all on function public.estado_inicial(), public.tenho_permissao(text,text),
                       public.salvar_config(text,jsonb), public.registrar_checkin(jsonb),
                       public.registrar_primeiro_admin(uuid,text,text,jsonb)
  from public, anon, authenticated;
grant execute on function public.estado_inicial() to anon, authenticated;
grant execute on function public.tenho_permissao(text,text), public.salvar_config(text,jsonb),
                          public.registrar_checkin(jsonb)
  to authenticated;
grant execute on function public.registrar_primeiro_admin(uuid,text,text,jsonb) to service_role;

-- ---------------------------------------------------------------------
-- Tempo real: outras estações veem as mudanças sem recarregar.
-- (O Realtime respeita o RLS de cada usuário.)
-- ---------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table
      public.staff, public.app_config, public.clients, public.rooms, public.services,
      public.appointments, public.ledger, public.payment_methods, public.accounts,
      public.commissions, public.receivables, public.payables, public.leads, public.packages,
      public.pilates_plans, public.pilates_classes, public.pilates_contracts,
      public.client_assessments, public.student_plans, public.checkins, public.timeline;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Anexos (fotos posturais, exames): bucket privado, links assinados.
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('anexos', 'anexos', false, 20971520, array[
  'image/jpeg','image/png','image/webp','image/heic','image/heif','application/pdf',
  'application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy "anexos: ler" on storage.objects for select to authenticated
  using (bucket_id = 'anexos' and (select app.pode(array['clientes','pilates'], 'ver')));
create policy "anexos: enviar" on storage.objects for insert to authenticated
  with check (bucket_id = 'anexos'
              and (select app.pode(array['clientes'], 'editar'))
              and exists (select 1 from public.clients c where c.id = (storage.foldername(name))[1]));
create policy "anexos: excluir" on storage.objects for delete to authenticated
  using (bucket_id = 'anexos' and (select app.pode(array['clientes'], 'editar')));
