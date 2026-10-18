-- =====================================================================
-- ARABESK CRM — Portal do Aluno (app "Arabesk | Meu Pilates"), fase 1
-- ---------------------------------------------------------------------
-- Princípios:
--  * Mesmo banco, sem cadastro duplicado: o aluno é o cliente do CRM.
--  * O aluno NUNCA lê tabela nenhuma diretamente. As políticas existentes
--    só liberam dados a funcionários ativos; o portal lê por funções que
--    descobrem o aluno pela sessão (auth.uid() -> student_accounts) e
--    jamais por um id vindo do navegador. Acesso cruzado é impossível.
--  * Login do aluno separado do da equipe: e-mail técnico próprio
--    (<cpf>@aluno.<domínio>), e um aluno não é funcionário (eh_funcionario
--    falso), então não alcança nada do CRM.
--  * Primeiro acesso / nova senha: CPF + DDMM do nascimento + código de uso
--    único gerado na recepção (válido 24 h). O DDMM sozinho (366
--    combinações) nunca dá acesso. Tentativas limitadas por CPF e por IP,
--    com a mesma resposta para CPF inexistente, dado errado ou código errado.
--  * Código guardado só como hash (SHA-256 com sal). Senha fica no Supabase
--    Auth (bcrypt) e nunca passa pelo banco.
--  * Alterações administrativas do acesso ficam em app.audit_log (sem o
--    hash do código).
--
-- Só acrescenta. Substitui public.salvar_config (ganha um ramo) e
-- app.pode_ver_foto / app.pode_gerir_foto (o aluno passa a ver e trocar a
-- PRÓPRIA foto; as regras da equipe não mudam).
-- Requer 20261021000000_fotos_aniversariantes.sql.
-- Desfazer: supabase/rollback/20261022000000_portal_aluno.down.sql
-- =====================================================================

do $$
begin
  if to_regprocedure('public.listar_clientes(jsonb)') is null then
    raise exception 'Rode antes a migração 20261021000000_fotos_aniversariantes.sql. Nada foi alterado.';
  end if;
  if to_regclass('public.student_accounts') is not null then
    raise exception 'Esta migração (portal do aluno) JÁ FOI APLICADA neste banco. Nada foi alterado.';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Configuração "studentPortalSettings"
-- ---------------------------------------------------------------------
create or replace function app.config_portal_padrao() returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'portalAtivo', true,
    'novosAcessos', true,
    'avaliacoes', true,
    'feedbacks', true,
    'remarcacoes', false,
    'pagamentosOnline', false,
    'contratos', true,
    'notificacoes', true,
    'urlContato', 'https://arabesk-saude.htmly.com.br/',
    'whatsapp', '')
$$;

create or replace function app.config_portal() returns jsonb
language sql stable security definer set search_path = '' as $$
  select app.config_portal_padrao()
         || coalesce((select c.valor from public.app_config c where c.chave = 'studentPortalSettings'), '{}'::jsonb)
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
  -- Sem provedor de cobrança integrado, "Pagar agora" não tem para onde ir.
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

alter table public.app_config drop constraint if exists app_config_chave_check;
alter table public.app_config add constraint app_config_chave_check
  check (chave in ('clinicSettings','whatsappSettings','pilatesSettings','permissions','contractSettings',
                   'birthdaySettings','studentPortalSettings'));

create or replace function public.salvar_config(p_chave text, p_valor jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if p_chave not in ('clinicSettings','whatsappSettings','pilatesSettings','permissions','contractSettings',
                     'birthdaySettings','studentPortalSettings') then
    raise exception 'Configuração desconhecida.' using errcode = '22023';
  end if;
  if p_valor is null or jsonb_typeof(p_valor) <> 'object' then
    raise exception 'Valor de configuração inválido.' using errcode = '22023';
  end if;
  if p_chave = 'permissions' then
    if (app.staff_atual()).role is distinct from 'Administrador' then
      raise exception 'Apenas o administrador altera permissões.' using errcode = '42501';
    end if;
  elsif p_chave = 'contractSettings' then
    if (app.staff_atual()).role is distinct from 'Administrador' then
      raise exception 'Apenas o administrador altera as opções da contratação.' using errcode = '42501';
    end if;
    p_valor := app.validar_opcoes_contrato(p_valor);
  elsif p_chave = 'birthdaySettings' then
    if (app.staff_atual()).role is distinct from 'Administrador' then
      raise exception 'Apenas o administrador altera as configurações de aniversariantes.' using errcode = '42501';
    end if;
    p_valor := app.validar_config_aniversario(p_valor);
  elsif p_chave = 'studentPortalSettings' then
    if (app.staff_atual()).role is distinct from 'Administrador' then
      raise exception 'Apenas o administrador altera as configurações do Portal do Aluno.' using errcode = '42501';
    end if;
    p_valor := app.validar_config_portal(p_valor);
  elsif not app.has_perm('configuracoes', 'editar') then
    raise exception 'Seu perfil não pode alterar configurações.' using errcode = '42501';
  end if;

  insert into public.app_config (chave, valor, updated_by)
  values (p_chave, p_valor, auth.uid())
  on conflict (chave) do update set valor = excluded.valor, updated_at = now(), updated_by = auth.uid();
  return p_valor;
end $$;

insert into public.app_config (chave, valor)
values ('studentPortalSettings', app.config_portal_padrao())
on conflict (chave) do nothing;

-- ---------------------------------------------------------------------
-- Contas de aluno
-- ---------------------------------------------------------------------
-- Uma por cliente. status: pendente (nunca ativou) | ativo | suspenso.
-- O código de ativação/redefinição só existe como hash, por 24 h.
create table public.student_accounts (
  client_id         text primary key references public.clients (id) on delete cascade,
  auth_user_id      uuid unique references auth.users (id) on delete set null,
  status            text not null default 'pendente' check (status in ('pendente', 'ativo', 'suspenso')),
  codigo_hash       text,
  codigo_sal        text,
  codigo_expira     timestamptz,
  codigo_gerado_por text,
  codigo_gerado_em  timestamptz,
  falhas_codigo     int not null default 0,
  ativado_em        timestamptz,
  ultimo_acesso     timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
alter table public.student_accounts enable row level security;
-- Sem política: a equipe consulta por aluno_acesso_status (sem o hash) e o
-- aluno, só pelas funções do portal.
revoke all on public.student_accounts from anon, authenticated;

-- Tentativas de ativação, por CPF e por IP (ambos como hash: o registro
-- não guarda CPF nem IP em claro).
create table public.student_auth_attempts (
  id    bigint generated always as identity primary key,
  chave text not null,
  em    timestamptz not null default now(),
  ok    boolean not null default false
);
create index student_auth_attempts_idx on public.student_auth_attempts (chave, em desc);
alter table public.student_auth_attempts enable row level security;
revoke all on public.student_auth_attempts from anon, authenticated;

create or replace function app.hash_texto(v text) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(coalesce(v, ''), 'UTF8')), 'hex')
$$;

-- Registro na auditoria sem dados secretos.
create or replace function app.auditar_acesso_aluno(p_client text, p_operacao text, p_antes text, p_depois text, p_extra jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into app.audit_log (tabela, registro_id, operacao, usuario, antes, depois)
  values ('student_accounts', p_client, p_operacao, auth.uid(),
          case when p_antes is not null then jsonb_build_object('status', p_antes) end,
          jsonb_build_object('status', p_depois) || coalesce(p_extra, '{}'::jsonb))
$$;

-- Código de 8 caracteres sem letras/dígitos ambíguos (0/O, 1/I/L).
create or replace function app.novo_codigo_ativacao() returns text
language plpgsql volatile set search_path = '' as $$
declare
  v_alfa constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_out  text := '';
  b      int;
begin
  while length(v_out) < 8 loop
    b := get_byte(uuid_send(gen_random_uuid()), 0);
    if b < 248 then v_out := v_out || substr(v_alfa, (b % 31) + 1, 1); end if;
  end loop;
  return v_out;
end $$;

-- Ações da equipe (Ficha do cliente > Acesso ao app). Chamado pela função
-- /api/acesso-aluno como o próprio funcionário, que depois ajusta o login
-- no Auth (bloqueio imediato). Devolve o código só nesta resposta.
create or replace function public.aluno_acesso_alterar(p_client_id text, p_acao text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_eu    public.staff := app.staff_atual();
  v_cli   public.clients;
  v_conta public.student_accounts;
  v_cod   text;
  v_sal   text;
  v_ant   text;
begin
  if v_eu.id is null or not app.has_perm('clientes', 'editar') then
    raise exception 'Seu perfil não pode alterar o acesso do aluno.' using errcode = '42501';
  end if;
  select * into v_cli from public.clients where id = p_client_id;
  if v_cli.id is null then raise exception 'Cliente não encontrado.' using errcode = '22023'; end if;

  insert into public.student_accounts (client_id) values (p_client_id) on conflict do nothing;
  select * into v_conta from public.student_accounts where client_id = p_client_id for update;
  v_ant := v_conta.status;

  if p_acao = 'gerar_codigo' then
    if v_conta.status = 'suspenso' then
      raise exception 'O acesso está suspenso. Reative antes de gerar um código.' using errcode = '22023';
    end if;
    if regexp_replace(coalesce(v_cli.data->>'cpf', ''), '\D', '', 'g') !~ '^\d{11}$' then
      raise exception 'Cadastre o CPF do aluno (11 dígitos) antes de gerar o código.' using errcode = '22023';
    end if;
    if app.data_nascimento(v_cli.data->>'birth') is null then
      raise exception 'Cadastre a data de nascimento do aluno antes de gerar o código.' using errcode = '22023';
    end if;
    if not app.cliente_ativo(v_cli.data) then
      raise exception 'O cadastro está inativo. Só clientes ativos acessam o portal.' using errcode = '22023';
    end if;
    if exists (select 1 from public.clients c where c.id <> p_client_id
                and regexp_replace(coalesce(c.data->>'cpf', ''), '\D', '', 'g')
                    = regexp_replace(v_cli.data->>'cpf', '\D', '', 'g')) then
      raise exception 'Há outro cadastro com o mesmo CPF. Corrija a duplicidade antes de liberar o acesso.' using errcode = '22023';
    end if;
    v_cod := app.novo_codigo_ativacao();
    v_sal := replace(gen_random_uuid()::text, '-', '');
    update public.student_accounts
       set codigo_sal = v_sal, codigo_hash = app.hash_texto(v_sal || v_cod),
           codigo_expira = now() + interval '24 hours', codigo_gerado_por = v_eu.id,
           codigo_gerado_em = now(), falhas_codigo = 0, updated_at = now()
     where client_id = p_client_id;
    perform app.auditar_acesso_aluno(p_client_id, 'GERAR_CODIGO', v_ant, v_conta.status,
      jsonb_build_object('staff_id', v_eu.id, 'expira', now() + interval '24 hours'));
    return jsonb_build_object('codigo', v_cod, 'expira', now() + interval '24 hours',
                              'redefinicao', v_conta.auth_user_id is not null);
  elsif p_acao = 'suspender' then
    update public.student_accounts set status = 'suspenso', codigo_hash = null, codigo_sal = null,
           codigo_expira = null, updated_at = now() where client_id = p_client_id;
    perform app.auditar_acesso_aluno(p_client_id, 'SUSPENDER', v_ant, 'suspenso', jsonb_build_object('staff_id', v_eu.id));
  elsif p_acao = 'reativar' then
    update public.student_accounts
       set status = case when auth_user_id is null then 'pendente' else 'ativo' end, updated_at = now()
     where client_id = p_client_id returning status into v_ant;
    perform app.auditar_acesso_aluno(p_client_id, 'REATIVAR', 'suspenso', v_ant, jsonb_build_object('staff_id', v_eu.id));
  else
    raise exception 'Ação desconhecida.' using errcode = '22023';
  end if;
  select * into v_conta from public.student_accounts where client_id = p_client_id;
  return jsonb_build_object('status', v_conta.status, 'authUserId', v_conta.auth_user_id);
end $$;

-- Situação do acesso para a ficha (nunca devolve senha nem código).
create or replace function public.aluno_acesso_status(p_client_id text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not app.pode(array['clientes'], 'ver') then null else
    jsonb_build_object(
      'status', coalesce(a.status, 'pendente'),
      'ativadoEm', a.ativado_em,
      'ultimoAcesso', a.ultimo_acesso,
      'codigoPendente', a.codigo_hash is not null and a.codigo_expira > now(),
      'codigoExpira', case when a.codigo_expira > now() then a.codigo_expira end)
  end
  from (select 1) x left join public.student_accounts a on a.client_id = p_client_id
$$;

-- Resumo para o cartão de Configurações.
create or replace function public.aluno_acesso_resumo() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not app.pode(array['clientes'], 'ver') then null else
    jsonb_build_object(
      'ativos',     (select count(*) from public.student_accounts where status = 'ativo'),
      'suspensos',  (select count(*) from public.student_accounts where status = 'suspenso'),
      'aguardando', (select count(*) from public.student_accounts
                      where status = 'pendente' and codigo_hash is not null and codigo_expira > now()))
  end
$$;

-- ---------------------------------------------------------------------
-- Ativação (somente a função do servidor, com a chave secreta)
-- ---------------------------------------------------------------------
-- Conta a tentativa e decide. Resposta idêntica para CPF inexistente, data
-- errada, código errado, vencido ou cadastro inativo — não dá para descobrir
-- quem tem cadastro. Limites: 5 falhas por CPF e 20 por IP a cada 15 min.
create or replace function public.aluno_ativacao_validar(p_cpf text, p_ddmm text, p_codigo text, p_ip_hash text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_cpf   text := regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g');
  v_kcpf  text := 'cpf:' || app.hash_texto('cpf|' || regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g'));
  v_kip   text := 'ip:' || coalesce(nullif(p_ip_hash, ''), 'desconhecido');
  v_cfg   jsonb := app.config_portal();
  v_cli   public.clients;
  v_n     int;
  v_conta public.student_accounts;
  v_ok    boolean := false;
begin
  if not app.eh_servico() then
    raise exception 'Operação permitida só pelo servidor.' using errcode = '42501';
  end if;
  delete from public.student_auth_attempts where em < now() - interval '1 day';

  if (select count(*) from public.student_auth_attempts where chave = v_kcpf and not ok and em > now() - interval '15 minutes') >= 5
     or (select count(*) from public.student_auth_attempts where chave = v_kip and not ok and em > now() - interval '15 minutes') >= 20 then
    return jsonb_build_object('ok', false, 'motivo', 'limite');
  end if;

  if not (v_cfg ->> 'portalAtivo')::boolean then
    return jsonb_build_object('ok', false, 'motivo', 'portal_desativado');
  end if;

  if v_cpf ~ '^\d{11}$' and coalesce(p_ddmm, '') ~ '^\d{4}$' and length(coalesce(p_codigo, '')) between 6 and 12 then
    select count(*) into v_n from public.clients c
     where regexp_replace(coalesce(c.data->>'cpf', ''), '\D', '', 'g') = v_cpf;
    if v_n = 1 then
      select c.* into v_cli from public.clients c
       where regexp_replace(coalesce(c.data->>'cpf', ''), '\D', '', 'g') = v_cpf;
      select * into v_conta from public.student_accounts where client_id = v_cli.id for update;
      if v_conta.client_id is not null and v_conta.status <> 'suspenso'
         and v_conta.codigo_hash is not null and v_conta.codigo_expira > now() then
        if v_conta.codigo_hash = app.hash_texto(v_conta.codigo_sal || upper(btrim(p_codigo)))
           and to_char(app.data_nascimento(v_cli.data->>'birth'), 'DDMM') = p_ddmm
           and app.cliente_ativo(v_cli.data)
           and (v_conta.auth_user_id is not null or (v_cfg ->> 'novosAcessos')::boolean) then
          v_ok := true;
        else
          -- Código chutado várias vezes deixa de valer: a recepção gera outro.
          update public.student_accounts
             set falhas_codigo = falhas_codigo + 1,
                 codigo_hash = case when falhas_codigo + 1 >= 5 then null else codigo_hash end,
                 updated_at = now()
           where client_id = v_conta.client_id;
        end if;
      end if;
    end if;
  end if;

  insert into public.student_auth_attempts (chave, ok) values (v_kcpf, v_ok), (v_kip, v_ok);
  if not v_ok then return jsonb_build_object('ok', false, 'motivo', 'invalido'); end if;
  return jsonb_build_object('ok', true, 'clientId', v_cli.id, 'authUserId', v_conta.auth_user_id,
                            'nome', v_cli.data->>'name');
end $$;

-- Depois que o login foi criado/atualizado no Auth: consome o código
-- (uma vez só) e ativa. Se o código já foi usado, devolve falso e a função
-- do servidor desfaz o login recém-criado.
create or replace function public.aluno_ativacao_concluir(p_client_id text, p_auth_user uuid) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_ant text;
begin
  if not app.eh_servico() then
    raise exception 'Operação permitida só pelo servidor.' using errcode = '42501';
  end if;
  select status into v_ant from public.student_accounts where client_id = p_client_id for update;
  update public.student_accounts
     set auth_user_id = p_auth_user, status = 'ativo', codigo_hash = null, codigo_sal = null,
         codigo_expira = null, falhas_codigo = 0, ativado_em = coalesce(ativado_em, now()), updated_at = now()
   where client_id = p_client_id and codigo_hash is not null and codigo_expira > now() and status <> 'suspenso';
  if not found then return false; end if;
  perform app.auditar_acesso_aluno(p_client_id, 'ATIVAR', v_ant, 'ativo', jsonb_build_object('origem', 'portal'));
  return true;
end $$;

-- Configuração visível na tela de login (sem sessão): só o necessário.
create or replace function public.portal_publico() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('portalAtivo', (c ->> 'portalAtivo')::boolean,
                            'urlContato', c ->> 'urlContato', 'whatsapp', c ->> 'whatsapp')
    from (select app.config_portal() as c) x
$$;

-- ---------------------------------------------------------------------
-- Sessão do aluno
-- ---------------------------------------------------------------------
-- Cliente do aluno logado, se o acesso estiver valendo (conta ativa,
-- cadastro ativo e portal ligado). Null em qualquer outro caso.
create or replace function app.aluno_cliente_id() returns text
language sql stable security definer set search_path = '' as $$
  select a.client_id
    from public.student_accounts a
    join public.clients c on c.id = a.client_id
   where auth.uid() is not null and a.auth_user_id = auth.uid() and a.status = 'ativo'
     and app.cliente_ativo(c.data)
     and (app.config_portal() ->> 'portalAtivo')::boolean
$$;

create or replace function app.exigir_aluno() returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v text := app.aluno_cliente_id();
begin
  if v is null then
    raise exception 'Seu acesso ao portal está indisponível. Fale com a recepção da Arabesk.' using errcode = '42501';
  end if;
  return v;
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
  -- clienteId serve só para montar a pasta da foto (clientes/<id>/); nenhuma
  -- função do portal aceita id vindo do navegador.
  return jsonb_build_object(
    'ok', true,
    'clienteId', v_id,
    'nome', v_cli.data ->> 'name',
    'foto', nullif(v_cli.data ->> 'foto', ''),
    'cor', v_cli.data ->> 'color',
    'portal', v_cfg - 'novosAcessos');
end $$;

-- ---------------------------------------------------------------------
-- Leituras do portal (sempre do aluno da sessão)
-- ---------------------------------------------------------------------
-- Dia(s) da semana de uma turma a partir do texto livre ("Segunda",
-- "Seg e Qua", "sábado"): 0 = domingo … 6 = sábado.
create or replace function app.dias_semana(v text) returns int[]
language sql immutable set search_path = '' as $$
  select coalesce(array_agg(distinct case m[1]
           when 'dom' then 0 when 'seg' then 1 when 'ter' then 2 when 'qua' then 3
           when 'qui' then 4 when 'sex' then 5 when 'sab' then 6 end), '{}')
    from regexp_matches(app.sem_acento(v), '(dom|seg|ter|qua|qui|sex|sab)', 'g') as m
$$;

-- Plano mais recente do aluno que ainda vale (ou o último, se nenhum vale).
create or replace function app.aluno_plano_atual(p_cliente text) returns public.student_plans
language sql stable security definer set search_path = '' as $$
  select p.* from public.student_plans p
   where p.data ->> 'clientId' = p_cliente
   order by (lower(coalesce(p.data ->> 'status', 'ativo')) not in ('cancelado', 'encerrado')
             and (coalesce(p.data ->> 'dataFim', '') = '' or left(p.data ->> 'dataFim', 10) >= to_char(app.hoje(), 'YYYY-MM-DD'))) desc,
            coalesce(p.data ->> 'dataInicio', '') desc
   limit 1
$$;

create or replace function app.situacao_plano(p public.student_plans) returns text
language sql stable set search_path = '' as $$
  select case
    when p.id is null then null
    when lower(coalesce(p.data ->> 'status', 'ativo')) = 'suspenso' then 'suspenso'
    when lower(coalesce(p.data ->> 'status', 'ativo')) in ('cancelado', 'encerrado') then 'encerrado'
    when coalesce(p.data ->> 'dataFim', '') <> '' and left(p.data ->> 'dataFim', 10) < to_char(app.hoje(), 'YYYY-MM-DD') then 'encerrado'
    when coalesce(p.data ->> 'dataFim', '') <> ''
         and app.data_ou(p.data ->> 'dataFim', 'infinity') - app.hoje()
             <= coalesce(app.numero((select c.valor ->> 'diasVencimento' from public.app_config c where c.chave = 'pilatesSettings')), 7)
         then 'vencendo'
    else 'ativo'
  end
$$;

-- Aulas do aluno num intervalo: check-ins (o que aconteceu), agendamentos
-- da agenda e, para o futuro, os horários fixos das turmas do plano.
-- status: realizada | falta | reposta | agendada | cancelada | sem_registro
create or replace function app.aluno_aulas_intervalo(p_cliente text, p_de date, p_ate date)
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
                -- Passou e ninguém registrou presença: não se afirma que aconteceu.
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

-- Mensalidades do aluno (Contas a Receber).
create or replace function app.aluno_parcelas(p_cliente text)
returns table (id text, vencimento date, descricao text, valor numeric, status text, pago_em text)
language sql stable security definer set search_path = '' as $$
  select r.id, app.data_ou(r.data ->> 'date', null) as vencimento,
         coalesce(nullif(r.data ->> 'description', ''), 'Mensalidade') as descricao,
         coalesce(app.numero(r.data ->> 'value'), 0) as valor,
         case when lower(coalesce(r.data ->> 'status', 'aberto')) in ('pago', 'recebido', 'quitado', 'baixado') then 'pago'
              when lower(coalesce(r.data ->> 'status', 'aberto')) = 'cancelado' then 'cancelado'
              when app.data_ou(r.data ->> 'date', 'infinity') < app.hoje() then 'vencido'
              else 'aberto' end as status,
         nullif(left(coalesce(r.data ->> 'paidAt', ''), 10), '') as pago_em
    from public.receivables r
   where r.data ->> 'clientId' = p_cliente
$$;

create or replace function public.aluno_financeiro() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_id   text := app.exigir_aluno();
  v_prox record;
  v_venc int;
  v_aber int;
begin
  select * into v_prox from app.aluno_parcelas(v_id) where status = 'aberto' order by vencimento limit 1;
  select count(*) into v_venc from app.aluno_parcelas(v_id) where status = 'vencido';
  select count(*) into v_aber from app.aluno_parcelas(v_id) where status = 'aberto';
  return jsonb_build_object(
    'situacao', case when v_venc > 0 then 'em_atraso' when v_aber > 0 then 'em_dia' else 'sem_pendencias' end,
    'vencidas', v_venc,
    'totalVencido', (select coalesce(sum(valor), 0) from app.aluno_parcelas(v_id) where status = 'vencido'),
    'proximo', case when v_prox.id is null then null else
                 jsonb_build_object('vencimento', v_prox.vencimento, 'valor', v_prox.valor, 'descricao', v_prox.descricao) end,
    'pagamentosOnline', false,
    'itens', coalesce((select jsonb_agg(jsonb_build_object(
                'id', p.id, 'vencimento', p.vencimento, 'descricao', p.descricao, 'valor', p.valor,
                'status', p.status, 'pagoEm', p.pago_em) order by p.vencimento desc nulls last)
              from app.aluno_parcelas(v_id) p), '[]'::jsonb));
end $$;

-- Plano e contrato, com as regras de falta/remarcação da política com que
-- o contrato foi firmado (o que vale para este aluno, não a política nova).
create or replace function public.aluno_plano() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_id  text := app.exigir_aluno();
  v_pl  public.student_plans := app.aluno_plano_atual(v_id);
  v_ctr public.contracts;
  v_cfg jsonb := app.config_portal();
begin
  if v_pl.id is not null and v_pl.data ? 'contratoId' then
    select * into v_ctr from public.contracts where id = v_pl.data ->> 'contratoId' and client_id = v_id;
  end if;
  if v_ctr.id is null then
    select * into v_ctr from public.contracts where client_id = v_id and status = 'assinado'
     order by assinado_em desc nulls last limit 1;
  end if;
  return jsonb_build_object(
    'plano', case when v_pl.id is null then null else jsonb_build_object(
      'nome', coalesce(nullif(v_pl.data ->> 'nomePlano', ''), 'Plano de Pilates'),
      'situacao', app.situacao_plano(v_pl),
      'frequenciaSemanal', app.numero(v_pl.data ->> 'frequenciaSemanal'),
      'aulasContratadas', app.numero(v_pl.data ->> 'aulasContratadas'),
      'aulasUtilizadas', app.numero(v_pl.data ->> 'aulasUtilizadas'),
      'dataInicio', nullif(v_pl.data ->> 'dataInicio', ''),
      'dataFim', nullif(v_pl.data ->> 'dataFim', ''),
      'valor', app.numero(v_pl.data ->> 'valor'),
      'turmas', coalesce((select jsonb_agg(jsonb_build_object('nome', t.data ->> 'nome', 'dia', t.data ->> 'dia', 'horario', t.data ->> 'horario'))
                            from jsonb_array_elements_text(coalesce(v_pl.data -> 'turmas', '[]'::jsonb)) x(id)
                            join public.pilates_classes t on t.id = x.id), '[]'::jsonb)) end,
    'contrato', case when v_ctr.id is null then null else jsonb_build_object(
      'id', v_ctr.id, 'numero', v_ctr.numero, 'status', v_ctr.status,
      'dataAssinatura', v_ctr.data_assinatura,
      'modalidade', v_ctr.termos ->> 'modalidade',
      'meses', app.numero(v_ctr.termos ->> 'meses'),
      'frequenciaSemanal', app.numero(v_ctr.termos ->> 'frequencia_semanal'),
      'diasHorarios', v_ctr.termos ->> 'dias_horarios',
      'dataInicio', v_ctr.termos ->> 'data_inicio', 'dataFim', v_ctr.termos ->> 'data_fim',
      'valorTotal', round(app.numero(v_ctr.termos ->> 'valor_total_cent') / 100, 2),
      'parcelas', app.numero(v_ctr.termos ->> 'quantidade_parcelas'),
      'diaVencimento', app.numero(v_ctr.termos ->> 'dia_vencimento'),
      'formaPagamento', v_ctr.termos ->> 'forma_pagamento',
      'regras', jsonb_build_object(
        'prazoAvisoFaltaHoras', app.numero(v_ctr.policy_snapshot #>> '{config,prazo_aviso_falta_horas}'),
        'limiteRemarcacoesMes', app.numero(v_ctr.policy_snapshot #>> '{config,limite_remarcacoes_mes}'),
        'prazoReposicaoDias', app.numero(v_ctr.policy_snapshot #>> '{config,prazo_reposicao_dias}'),
        'toleranciaAtrasoMinutos', app.numero(v_ctr.policy_snapshot #>> '{config,tolerancia_atraso_minutos}')),
      'temPdf', v_ctr.status in ('assinado', 'substituido') and v_ctr.pdf_path is not null,
      'temViaAssinada', v_ctr.status in ('assinado', 'substituido') and v_ctr.via_assinada_path is not null,
      'downloadHabilitado', (v_cfg ->> 'contratos')::boolean) end);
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

create or replace function public.aluno_perfil() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_id  text := app.exigir_aluno();
  v     jsonb;
  v_cpf text;
begin
  select c.data into v from public.clients c where c.id = v_id;
  v_cpf := regexp_replace(coalesce(v ->> 'cpf', ''), '\D', '', 'g');
  return jsonb_build_object(
    'nome', v ->> 'name', 'foto', nullif(v ->> 'foto', ''), 'cor', v ->> 'color',
    'nascimento', app.data_nascimento(v ->> 'birth'),
    'cpf', case when length(v_cpf) = 11 then '***.' || substr(v_cpf, 4, 3) || '.' || substr(v_cpf, 7, 3) || '-**' end,
    'telefone', v ->> 'phone', 'email', v ->> 'email',
    'endereco', jsonb_build_object('cep', v ->> 'cep', 'logradouro', v ->> 'address', 'numero', v ->> 'number',
                                   'bairro', v ->> 'district', 'cidade', v ->> 'city', 'estado', v ->> 'state'));
end $$;

-- Endereço: o próprio aluno altera. Telefone e e-mail passam pela função
-- do servidor, que confere a senha antes (aluno_contato_servidor).
create or replace function public.aluno_atualizar_endereco(p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_id text := app.exigir_aluno();
  v_novo jsonb;
  k text;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'Dados inválidos.' using errcode = '22023';
  end if;
  for k in select jsonb_object_keys(p) loop
    if k not in ('cep', 'logradouro', 'numero', 'bairro', 'cidade', 'estado') then
      raise exception 'Campo não permitido: %.', k using errcode = '22023';
    end if;
    if jsonb_typeof(p -> k) is distinct from 'string' or length(p ->> k) > 150 then
      raise exception 'Campo inválido: %.', k using errcode = '22023';
    end if;
  end loop;
  if coalesce(p ->> 'cep', '') <> '' and regexp_replace(p ->> 'cep', '\D', '', 'g') !~ '^\d{8}$' then
    raise exception 'CEP inválido (8 dígitos).' using errcode = '22023';
  end if;
  v_novo := jsonb_strip_nulls(jsonb_build_object(
    'cep', btrim(p ->> 'cep'), 'address', btrim(p ->> 'logradouro'), 'number', btrim(p ->> 'numero'),
    'district', btrim(p ->> 'bairro'), 'city', btrim(p ->> 'cidade'), 'state', btrim(p ->> 'estado')));
  update public.clients set data = data || v_novo where id = v_id;
  insert into public.timeline (id, data) values (app.novo_id(), jsonb_build_object(
    'clientId', v_id, 'data', to_char(app.hoje(), 'YYYY-MM-DD'), 'hora', to_char(now() at time zone 'America/Fortaleza', 'HH24:MI'),
    'tipo', 'nota', 'staffId', '', 'titulo', 'Endereço atualizado pelo aluno no app',
    'descricao', '', 'referenciaId', '', 'criadoEm', now()));
  return public.aluno_perfil();
end $$;

create or replace function public.aluno_contato_servidor(p_auth_user uuid, p_telefone text, p_email text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_id   text;
  v_tel  text := btrim(coalesce(p_telefone, ''));
  v_mail text := lower(btrim(coalesce(p_email, '')));
begin
  if not app.eh_servico() then
    raise exception 'Operação permitida só pelo servidor.' using errcode = '42501';
  end if;
  select a.client_id into v_id from public.student_accounts a
   where a.auth_user_id = p_auth_user and a.status = 'ativo';
  if v_id is null then raise exception 'Acesso indisponível.' using errcode = '42501'; end if;
  if length(regexp_replace(v_tel, '\D', '', 'g')) not between 10 and 13 then
    raise exception 'Telefone inválido: informe DDD e número.' using errcode = '22023';
  end if;
  if v_mail <> '' and (v_mail !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_mail) > 120) then
    raise exception 'E-mail inválido.' using errcode = '22023';
  end if;
  update public.clients set data = data || jsonb_build_object('phone', left(v_tel, 20), 'email', v_mail) where id = v_id;
  insert into public.timeline (id, data) values (app.novo_id(), jsonb_build_object(
    'clientId', v_id, 'data', to_char(app.hoje(), 'YYYY-MM-DD'), 'hora', to_char(now() at time zone 'America/Fortaleza', 'HH24:MI'),
    'tipo', 'nota', 'staffId', '', 'titulo', 'Telefone/e-mail atualizados pelo aluno no app',
    'descricao', 'Alteração confirmada com a senha do aluno.', 'referenciaId', '', 'criadoEm', now()));
end $$;

-- Foto: o aluno envia para a própria pasta (RLS do Storage abaixo) e grava
-- o caminho aqui. Devolve o caminho anterior, que o app apaga em seguida.
create or replace function public.aluno_definir_foto(p_caminho text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_id    text := app.exigir_aluno();
  v_velha text;
begin
  if coalesce(p_caminho, '') <> '' and app.foto_dono(p_caminho, 'clientes') is distinct from v_id then
    raise exception 'A foto enviada não pertence a este cadastro.' using errcode = '22023';
  end if;
  select nullif(c.data ->> 'foto', '') into v_velha from public.clients c where c.id = v_id;
  update public.clients set data = data || jsonb_build_object('foto', coalesce(p_caminho, '')) where id = v_id;
  return jsonb_build_object('foto', nullif(p_caminho, ''), 'anterior', v_velha);
end $$;

-- Arquivo do contrato para download (a função do servidor gera o link).
-- Só contrato do próprio aluno, assinado, com o download habilitado.
create or replace function public.aluno_contrato_arquivo(p_auth_user uuid, p_contrato text, p_tipo text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_id  text;
  v_ctr public.contracts;
  v_cfg jsonb := app.config_portal();
  v_path text;
begin
  if not app.eh_servico() then
    raise exception 'Operação permitida só pelo servidor.' using errcode = '42501';
  end if;
  select a.client_id into v_id from public.student_accounts a
    join public.clients c on c.id = a.client_id
   where a.auth_user_id = p_auth_user and a.status = 'ativo' and app.cliente_ativo(c.data);
  if v_id is null or not (v_cfg ->> 'portalAtivo')::boolean then
    raise exception 'Acesso indisponível.' using errcode = '42501';
  end if;
  if not (v_cfg ->> 'contratos')::boolean then
    raise exception 'O download de contratos não está disponível no momento. Solicite o documento à clínica.' using errcode = '42501';
  end if;
  select * into v_ctr from public.contracts where id = p_contrato and client_id = v_id;
  if v_ctr.id is null or v_ctr.status not in ('assinado', 'substituido') then
    raise exception 'Contrato não encontrado.' using errcode = '22023';
  end if;
  v_path := case p_tipo when 'contrato' then v_ctr.pdf_path when 'via' then v_ctr.via_assinada_path end;
  if v_path is null then raise exception 'Arquivo não disponível. Solicite o documento à clínica.' using errcode = '22023'; end if;
  insert into public.contract_events (contract_id, tipo, staff_id, staff_nome, dados)
  values (v_ctr.id, 'arquivo_acessado', null, 'Aluno (portal)', jsonb_build_object('arquivo', p_tipo, 'origem', 'portal_aluno'));
  return v_path;
end $$;

-- ---------------------------------------------------------------------
-- Fotos: o aluno vê e troca a PRÓPRIA foto
-- ---------------------------------------------------------------------
create or replace function app.pode_ver_foto(p_nome text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when app.foto_dono(p_nome, 'clientes') is not null then
      app.pode(array['clientes','pilates'], 'ver') or app.foto_dono(p_nome, 'clientes') = app.aluno_cliente_id()
    when app.foto_dono(p_nome, 'funcionarios') is not null then app.eh_funcionario()
    else false
  end
$$;

create or replace function app.pode_gerir_foto(p_nome text, p_envio boolean) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_dono text;
  v_role text;
begin
  v_dono := app.foto_dono(p_nome, 'clientes');
  if v_dono is not null then
    if v_dono = app.aluno_cliente_id() then return true; end if;
    if p_envio then
      return (app.pode(array['clientes'], 'editar') or app.pode(array['clientes'], 'criar'))
         and exists (select 1 from public.clients c where c.id = v_dono);
    end if;
    return app.pode(array['clientes'], 'editar') or app.pode(array['clientes'], 'excluir');
  end if;

  v_dono := app.foto_dono(p_nome, 'funcionarios');
  if v_dono is not null then
    if not app.has_perm('funcionarios', 'editar') then return false; end if;
    select s.role into v_role from public.staff s where s.id = v_dono;
    if v_role is null then return not p_envio; end if;
    return v_role <> 'Administrador' or (app.staff_atual()).role = 'Administrador';
  end if;
  return false;
end $$;

-- ---------------------------------------------------------------------
-- Privilégios
-- ---------------------------------------------------------------------
revoke all on function app.config_portal_padrao(), app.config_portal(), app.validar_config_portal(jsonb),
                       app.hash_texto(text), app.auditar_acesso_aluno(text,text,text,text,jsonb),
                       app.novo_codigo_ativacao(), app.aluno_cliente_id(), app.exigir_aluno(),
                       app.dias_semana(text), app.aluno_plano_atual(text), app.situacao_plano(public.student_plans),
                       app.aluno_aulas_intervalo(text,date,date), app.aluno_parcelas(text),
                       public.aluno_acesso_alterar(text,text), public.aluno_acesso_status(text), public.aluno_acesso_resumo(),
                       public.aluno_ativacao_validar(text,text,text,text), public.aluno_ativacao_concluir(text,uuid),
                       public.portal_publico(), public.aluno_sessao(), public.aluno_aulas(date,date),
                       public.aluno_financeiro(), public.aluno_plano(), public.aluno_resumo(), public.aluno_perfil(),
                       public.aluno_atualizar_endereco(jsonb), public.aluno_contato_servidor(uuid,text,text),
                       public.aluno_definir_foto(text), public.aluno_contrato_arquivo(uuid,text,text)
  from public, anon;
grant execute on function public.portal_publico() to anon, authenticated;
grant execute on function app.aluno_cliente_id(), app.config_portal(), app.pode_ver_foto(text), app.pode_gerir_foto(text,boolean),
                          public.aluno_acesso_alterar(text,text), public.aluno_acesso_status(text), public.aluno_acesso_resumo(),
                          public.aluno_sessao(), public.aluno_aulas(date,date), public.aluno_financeiro(),
                          public.aluno_plano(), public.aluno_resumo(), public.aluno_perfil(),
                          public.aluno_atualizar_endereco(jsonb), public.aluno_definir_foto(text)
  to authenticated;
grant execute on function public.aluno_ativacao_validar(text,text,text,text), public.aluno_ativacao_concluir(text,uuid),
                          public.aluno_contato_servidor(uuid,text,text), public.aluno_contrato_arquivo(uuid,text,text),
                          app.hash_texto(text)
  to service_role;
