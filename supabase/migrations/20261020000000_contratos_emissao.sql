-- =====================================================================
-- ARABESK CRM — Contratos, etapa 2: emissão, assinatura e ativação
-- ---------------------------------------------------------------------
-- * contracts / contract_events / contract_files: o contrato guarda a
--   cópia (snapshot) das partes, dos termos, da política e das opções
--   vigentes na emissão. Conteúdo imutável; só o estado avança.
-- * Toda escrita passa pela função do servidor /api/contratos, que gera
--   o PDF, guarda no bucket privado e chama as RPCs abaixo com a chave
--   secreta. As RPCs repetem as conferências (permissão do funcionário,
--   política, modelo, preço oficial, vagas) — não confiam no chamador.
-- * Ativação numa transação só: plano do aluno, vínculo com as turmas
--   (com trava de vagas), parcelas em Contas a Receber e linha do tempo.
--   Repetir a chamada não duplica nada.
-- * Preços do catálogo de Pilates: só quem tem "financeiro: editar"
--   (e o Administrador). O serviço espelho na agenda passa a ser mantido
--   pelo banco.
-- Só acrescenta tabelas e funções; substitui as políticas de escrita de
-- pilates_plans e as funções app.permissoes_padrao e
-- app.validar_opcoes_contrato. Nenhum dado existente é apagado.
-- Desfazer: supabase/rollback/20261020000000_contratos_emissao.down.sql
-- =====================================================================

do $$
begin
  if to_regclass('public.contract_policies') is null then
    raise exception 'Rode antes as migrações 20261018000000_contratos_politicas.sql e 20261019000000_contratos_opcoes.sql. Nada foi alterado.';
  end if;
  if to_regclass('public.contracts') is not null then
    raise exception 'Esta migração (contratos, etapa 2) JÁ FOI APLICADA neste banco. Nada foi alterado.';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Permissões: Financeiro passa a ver o Pilates (para manter os preços)
-- ---------------------------------------------------------------------
create or replace function app.permissoes_padrao() returns jsonb
language sql immutable set search_path = '' as $$
  select '{
    "Recepção": {"calendario":["ver","criar","editar","excluir"],"clientes":["ver","criar","editar","excluir"],
                 "salas":["ver"],"servicos":["ver"],"pilates":["ver","criar","editar","excluir"],
                 "comercial":["ver","criar","editar","excluir"],
                 "contratos":["ver","criar","editar"],"politicas":["ver"]},
    "Financeiro": {"painel":["ver"],"calendario":["ver"],"clientes":["ver"],"servicos":["ver"],
                   "comercial":["ver"],"financeiro":["ver","criar","editar","excluir"],
                   "pilates":["ver"],"contratos":["ver"],"politicas":["ver"]},
    "Profissional de Saúde": {"calendario":["ver","editar","excluir"],"clientes":["ver"],"salas":["ver"],
                              "servicos":["ver"],"pilates":["ver"]}
  }'::jsonb
$$;

-- Mesma regra de app.has_perm, para um funcionário informado pela função
-- do servidor (que já conferiu o token; aqui se confere de novo o perfil).
create or replace function app.staff_pode(p_staff_id text, p_tela text, p_acao text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_role   text;
  v_custom jsonb;
  v_regras jsonb;
begin
  select s.role into v_role from public.staff s where s.id = p_staff_id and s.active;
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

create or replace function app.exigir_servidor(p_staff_id text, p_tela text, p_acao text) returns public.staff
language plpgsql stable security definer set search_path = '' as $$
declare
  v public.staff;
begin
  if not app.eh_servico() then
    raise exception 'Operação permitida só pelo servidor.' using errcode = '42501';
  end if;
  if not app.staff_pode(p_staff_id, p_tela, p_acao) then
    raise exception 'Seu perfil não tem permissão para esta ação.' using errcode = '42501';
  end if;
  select * into v from public.staff where id = p_staff_id;
  return v;
end $$;

create or replace function app.data_ou(v text, padrao date) returns date
language sql immutable set search_path = '' as $$
  select case when v ~ '^\d{4}-\d{2}-\d{2}' then left(v, 10)::date else padrao end
$$;

-- ---------------------------------------------------------------------
-- Preços do catálogo de Pilates
-- ---------------------------------------------------------------------
drop policy if exists criar on public.pilates_plans;
drop policy if exists editar on public.pilates_plans;
drop policy if exists excluir on public.pilates_plans;
create policy criar on public.pilates_plans for insert to authenticated
  with check ((select app.pode(array['financeiro'], 'editar')));
create policy editar on public.pilates_plans for update to authenticated
  using ((select app.pode(array['financeiro'], 'editar')))
  with check ((select app.pode(array['financeiro'], 'editar')));
create policy excluir on public.pilates_plans for delete to authenticated
  using ((select app.pode(array['financeiro'], 'editar')));

-- O plano vira um serviço da agenda ("pilates-<id>"). Antes o navegador
-- gravava os dois; agora o banco mantém o espelho, e quem cuida dos
-- preços não precisa de permissão em Serviços.
create or replace function app.espelhar_plano_em_servico() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    delete from public.services where id = 'pilates-' || old.id;
    return null;
  end if;
  insert into public.services (id, data)
  values ('pilates-' || new.id, jsonb_build_object(
    'name', new.data ->> 'nome', 'type', 'servico',
    'duration', coalesce(app.numero(new.data ->> 'duracao'), 60),
    'price', coalesce(app.numero(new.data ->> 'valorMensal'), 0),
    'source', 'pilates', 'pilatesId', new.id))
  on conflict (id) do update set data = public.services.data || jsonb_build_object(
    'name', new.data ->> 'nome',
    'duration', coalesce(app.numero(new.data ->> 'duracao'), 60),
    'price', coalesce(app.numero(new.data ->> 'valorMensal'), 0));
  return null;
end $$;

create trigger y_espelhar_servico after insert or update or delete on public.pilates_plans
  for each row execute function app.espelhar_plano_em_servico();

-- ---------------------------------------------------------------------
-- Opções da contratação: unidade de atendimento
-- ---------------------------------------------------------------------
create or replace function app.validar_opcoes_contrato(p jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_bool constant text[] := array['assinaturaManual','exigirViaDigitalizada','gerarParcelasReceber','envioCopia'];
  k text;
begin
  for k in select jsonb_object_keys(p) loop
    if not (k = any (v_bool) or k = 'unidadeAtendimento') then
      raise exception 'Opção de contrato desconhecida: %.', k using errcode = '22023';
    end if;
  end loop;
  foreach k in array v_bool loop
    if jsonb_typeof(p -> k) is distinct from 'boolean' then
      raise exception 'Opção de contrato "%" precisa ser marcada ou desmarcada.', k using errcode = '22023';
    end if;
  end loop;
  if (p ->> 'assinaturaManual')::boolean is not true then
    raise exception 'A assinatura manuscrita após a impressão é a única modalidade disponível e não pode ser desligada.'
      using errcode = '22023';
  end if;
  if jsonb_typeof(p -> 'unidadeAtendimento') is distinct from 'string'
     or length(btrim(p ->> 'unidadeAtendimento')) not between 3 and 300 then
    raise exception 'Informe a unidade de atendimento (3 a 300 caracteres).' using errcode = '22023';
  end if;
  return p || jsonb_build_object('unidadeAtendimento', btrim(p ->> 'unidadeAtendimento'));
end $$;
revoke all on function app.validar_opcoes_contrato(jsonb) from public, anon;

update public.app_config
   set valor = valor || '{"unidadeAtendimento":"Arabesk Fisioterapia & Saúde — Rua Luíza Amélia, nº 960, Centro, Piracuruca/PI"}'::jsonb
 where chave = 'contractSettings' and not valor ? 'unidadeAtendimento';

-- ---------------------------------------------------------------------
-- Contratos
-- ---------------------------------------------------------------------
-- A via assinada pode chegar digitalizada como imagem.
update storage.buckets set allowed_mime_types = array[
  'application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'image/jpeg', 'image/png']
 where id = 'contratos';

create sequence app.contrato_seq;

create table public.contracts (
  id                  text primary key default app.novo_id() check (length(id) between 1 and 100),
  numero              text not null unique,
  client_id           text not null references public.clients (id) on delete restrict,
  status              text not null default 'gerando'
                      check (status in ('gerando','aguardando_assinatura','assinado','cancelado','substituido')),
  tipo                text not null default 'novo' check (tipo in ('novo','nova_versao')),
  anterior_id         text references public.contracts (id),
  template_id         text not null references public.contract_templates (id),
  template_version    int not null,
  template_sha256     text not null,
  policy_id           text not null references public.contract_policies (id),
  policy_version      int not null,
  policy_snapshot     jsonb not null,
  opcoes_snapshot     jsonb not null,
  partes              jsonb not null,
  termos              jsonb not null,
  valores             jsonb,
  conteudo_sha256     text check (conteudo_sha256 ~ '^[0-9a-f]{64}$'),
  pdf_path            text,
  pdf_sha256          text check (pdf_sha256 ~ '^[0-9a-f]{64}$'),
  pdf_paginas         int,
  idempotency_key     text not null unique check (length(idempotency_key) between 8 and 100),
  student_plan_id     text,
  via_assinada_path   text,
  via_assinada_sha256 text check (via_assinada_sha256 ~ '^[0-9a-f]{64}$'),
  data_assinatura     date,
  assinado_em         timestamptz,
  assinado_por        text,
  cancelado_em        timestamptz,
  cancelado_por       text,
  motivo_cancelamento text,
  created_by          text not null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  check (status in ('gerando','cancelado') or (pdf_path is not null and pdf_sha256 is not null and valores is not null)),
  check (status not in ('assinado','substituido') or (assinado_em is not null and data_assinatura is not null))
);
create index contracts_cliente_idx on public.contracts (client_id, created_at desc);
create index contracts_status_idx on public.contracts (status);

create table public.contract_events (
  id          bigint generated always as identity primary key,
  contract_id text not null references public.contracts (id),
  em          timestamptz not null default now(),
  tipo        text not null,
  staff_id    text,
  staff_nome  text,
  dados       jsonb not null default '{}'::jsonb
);
create index contract_events_idx on public.contract_events (contract_id, em);

create table public.contract_files (
  id          bigint generated always as identity primary key,
  contract_id text not null references public.contracts (id),
  tipo        text not null check (tipo in ('contrato_pdf','via_assinada')),
  path        text not null,
  sha256      text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  bytes       int not null check (bytes > 0),
  mime        text not null,
  em          timestamptz not null default now(),
  staff_id    text
);
create index contract_files_idx on public.contract_files (contract_id, em);

create trigger a_somente_inclusao before update or delete on public.contract_events
  for each row execute function app.somente_inclusao();
create trigger a_somente_inclusao before update or delete on public.contract_files
  for each row execute function app.somente_inclusao();

-- O conteúdo do contrato nunca muda; o estado só avança pelos caminhos
-- permitidos. Vale também para a chave secreta.
create or replace function app.proteger_contrato() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Contrato não pode ser apagado. Cancele-o.' using errcode = '42501';
  end if;
  if new.numero is distinct from old.numero or new.client_id is distinct from old.client_id
     or new.tipo is distinct from old.tipo or new.anterior_id is distinct from old.anterior_id
     or new.template_id is distinct from old.template_id or new.template_version is distinct from old.template_version
     or new.template_sha256 is distinct from old.template_sha256 or new.policy_id is distinct from old.policy_id
     or new.policy_version is distinct from old.policy_version or new.policy_snapshot is distinct from old.policy_snapshot
     or new.opcoes_snapshot is distinct from old.opcoes_snapshot or new.partes is distinct from old.partes
     or new.termos is distinct from old.termos or new.idempotency_key is distinct from old.idempotency_key
     or new.created_by is distinct from old.created_by or new.created_at is distinct from old.created_at then
    raise exception 'O conteúdo de um contrato não muda. Para corrigir, gere uma nova versão.' using errcode = '42501';
  end if;
  if old.status <> 'gerando' and (new.valores is distinct from old.valores or new.conteudo_sha256 is distinct from old.conteudo_sha256
       or new.pdf_path is distinct from old.pdf_path or new.pdf_sha256 is distinct from old.pdf_sha256
       or new.pdf_paginas is distinct from old.pdf_paginas) then
    raise exception 'O PDF de um contrato emitido não muda.' using errcode = '42501';
  end if;
  if old.status <> 'aguardando_assinatura' and (new.via_assinada_path is distinct from old.via_assinada_path
       or new.via_assinada_sha256 is distinct from old.via_assinada_sha256) then
    raise exception 'A via assinada só pode ser anexada antes da confirmação da assinatura.' using errcode = '42501';
  end if;
  if old.status is distinct from new.status and not (
       (old.status = 'gerando' and new.status in ('aguardando_assinatura','cancelado'))
    or (old.status = 'aguardando_assinatura' and new.status in ('assinado','cancelado'))
    or (old.status = 'assinado' and new.status = 'substituido')) then
    raise exception 'Mudança de estado não permitida (% → %).', old.status, new.status using errcode = '42501';
  end if;
  if old.status in ('assinado','substituido','cancelado') and (new.data_assinatura is distinct from old.data_assinatura
       or new.assinado_em is distinct from old.assinado_em or new.assinado_por is distinct from old.assinado_por
       or new.student_plan_id is distinct from old.student_plan_id) then
    raise exception 'Contrato assinado não pode ser alterado.' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end $$;

create trigger a_proteger before update or delete on public.contracts
  for each row execute function app.proteger_contrato();
create trigger z_auditar after insert or update or delete on public.contracts
  for each row execute function app.auditar();

alter table public.contracts enable row level security;
alter table public.contract_events enable row level security;
alter table public.contract_files enable row level security;
create policy ler on public.contracts for select to authenticated
  using ((select app.pode(array['contratos'], 'ver')));
create policy ler on public.contract_events for select to authenticated
  using ((select app.pode(array['contratos'], 'ver')));
create policy ler on public.contract_files for select to authenticated
  using ((select app.pode(array['contratos'], 'ver')));
revoke all on public.contracts, public.contract_events, public.contract_files from anon;
revoke insert, update, delete, truncate, references, trigger
  on public.contracts, public.contract_events, public.contract_files from authenticated;
grant select on public.contracts, public.contract_events, public.contract_files to authenticated;

create or replace function app.evento_contrato(p_contrato text, p_tipo text, p_staff public.staff, p_dados jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.contract_events (contract_id, tipo, staff_id, staff_nome, dados)
  values (p_contrato, p_tipo, p_staff.id, p_staff.data ->> 'name', coalesce(p_dados, '{}'::jsonb))
$$;

-- ---------------------------------------------------------------------
-- Turmas: ocupação e vagas
-- ---------------------------------------------------------------------
-- Ocupada = plano de aluno ativo vinculado à turma, com vigência que se
-- sobrepõe ao período. Limite = menor entre a capacidade da turma e o
-- "alunos por horário" da política (cláusula 3.3).
create or replace function app.ocupacao_turma(p_turma text, p_inicio date, p_fim date, p_ignorar text default null)
returns int language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.student_plans sp
   where coalesce(nullif(sp.data ->> 'status', ''), 'ativo') = 'ativo'
     and jsonb_typeof(sp.data -> 'turmas') = 'array' and sp.data -> 'turmas' ? p_turma
     and sp.id is distinct from p_ignorar
     and app.data_ou(sp.data ->> 'dataInicio', '-infinity') <= p_fim
     and app.data_ou(sp.data ->> 'dataFim', 'infinity') >= p_inicio
$$;

-- p_ignorar_contrato: numa nova versão, a vaga que o próprio aluno já
-- ocupa pelo contrato anterior não conta (ela passa para o novo).
create or replace function public.turmas_ocupacao(p_inicio date, p_fim date, p_ignorar_contrato text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_pol public.contract_policies := app.politica_em(coalesce(p_inicio, app.hoje()));
  v_lim int := app.numero(v_pol.config ->> 'alunos_por_horario')::int;
begin
  if not (app.eh_servico() or app.pode(array['contratos','pilates'], 'ver')) then
    raise exception 'Seu perfil não pode ver as turmas.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_object_agg(t.id, jsonb_build_object(
      'ocupadas', app.ocupacao_turma(t.id, p_inicio, p_fim, 'ctr-' || p_ignorar_contrato),
      'capacidade', coalesce(app.numero(t.data ->> 'capacidade')::int, 0),
      'limite', least(coalesce(app.numero(t.data ->> 'capacidade')::int, 0), coalesce(v_lim, 2147483647))))
    from public.pilates_classes t), '{}'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- RPCs do servidor (chave secreta)
-- ---------------------------------------------------------------------
-- Contexto consistente para calcular um contrato: data de hoje, política
-- vigente, modelo em uso (com o corpo), divergências e opções.
create or replace function public.contrato_contexto(p_staff_id text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_pol public.contract_policies := app.politica_em(app.hoje());
  v_mod public.contract_templates := app.modelo_vigente();
begin
  perform app.exigir_servidor(p_staff_id, 'contratos', 'ver');
  return jsonb_build_object(
    'hoje', app.hoje(),
    'politica', case when v_pol.id is null then null else to_jsonb(v_pol) end,
    'modelo', case when v_mod.id is null then null else to_jsonb(v_mod) end,
    'divergencias', case when v_pol.id is null or v_mod.id is null then '[]'::jsonb
                         else app.divergencias_modelo(v_mod, v_pol.config) end,
    'opcoes', (select valor from public.app_config where chave = 'contractSettings'),
    'catalogo', app.catalogo_politica());
end $$;

-- Cria o contrato (estado "gerando") e reserva o número. Repetir com a
-- mesma chave de idempotência devolve o mesmo contrato.
create or replace function public.contrato_criar(p_staff_id text, p_dados jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_eu     public.staff := app.exigir_servidor(p_staff_id, 'contratos', 'criar');
  v_exist  public.contracts;
  v_pol    public.contract_policies := app.politica_em(app.hoje());
  v_mod    public.contract_templates := app.modelo_vigente();
  v_termos jsonb := p_dados -> 'termos';
  v_plano  record;
  v_ant    public.contracts;
  v_novo   public.contracts;
  v_soma   bigint;
  v_tabela bigint;
  v_meses  int;
  v_opcoes jsonb;
begin
  select * into v_exist from public.contracts where idempotency_key = p_dados ->> 'idempotency_key';
  if v_exist.id is not null then
    return to_jsonb(v_exist) || jsonb_build_object('repetido', true);
  end if;

  if v_pol.id is null then
    raise exception 'Não há política contratual em vigor. Publique uma em Configurações > Contratos e Multas.' using errcode = '22023';
  end if;
  if v_mod.id is null then
    raise exception 'Não há modelo de contrato publicado.' using errcode = '22023';
  end if;
  if p_dados ->> 'policy_id' is distinct from v_pol.id or p_dados ->> 'template_id' is distinct from v_mod.id then
    raise exception 'A política ou o modelo mudou durante o preenchimento. Revise o resumo e gere de novo.' using errcode = '40001';
  end if;
  if jsonb_array_length(app.divergencias_modelo(v_mod, v_pol.config)) > 0 then
    raise exception 'O modelo publicado tem números de cláusula diferentes da política vigente. Emissão bloqueada.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.clients where id = p_dados ->> 'client_id') then
    raise exception 'Aluno não encontrado.' using errcode = '22023';
  end if;

  -- Preço oficial: o catálogo do banco, nunca o valor enviado.
  select p.id, p.data into v_plano from public.pilates_plans p where p.id = v_termos ->> 'plano_id';
  if v_plano.id is null then
    raise exception 'Plano não encontrado no catálogo.' using errcode = '22023';
  end if;
  v_meses := (v_termos ->> 'meses')::int;
  v_tabela := round(coalesce(app.numero(v_plano.data ->> 'valorMensal'), 0) * 100)::bigint * v_meses;
  if v_tabela <= 0 then
    raise exception 'O plano não tem preço na tabela.' using errcode = '22023';
  end if;
  if (v_termos ->> 'preco_tabela_cent')::bigint is distinct from v_tabela then
    raise exception 'O preço do plano mudou na tabela. Recalcule.' using errcode = '40001';
  end if;
  if (v_termos ->> 'valor_total_cent')::bigint <> v_tabela then
    if not app.staff_pode(p_staff_id, 'financeiro', 'editar') then
      raise exception 'Ajuste de preço exige permissão do Financeiro.' using errcode = '42501';
    end if;
    if length(btrim(coalesce(v_termos #>> '{ajuste,justificativa}', ''))) < 10 then
      raise exception 'Justifique o ajuste de preço.' using errcode = '22023';
    end if;
  end if;
  select coalesce(sum((x ->> 'valor_cent')::bigint), 0) into v_soma from jsonb_array_elements(v_termos -> 'parcelas') x;
  if v_soma <> (v_termos ->> 'valor_total_cent')::bigint
     or jsonb_array_length(v_termos -> 'parcelas') not between 1 and 60
     or exists (select 1 from jsonb_array_elements(v_termos -> 'parcelas') x where (x ->> 'valor_cent')::bigint <= 0) then
    raise exception 'As parcelas não conferem com o valor total.' using errcode = '22023';
  end if;

  if p_dados ->> 'tipo' = 'nova_versao' then
    select * into v_ant from public.contracts where id = p_dados ->> 'anterior_id';
    if v_ant.id is null or v_ant.status <> 'assinado' or v_ant.client_id <> p_dados ->> 'client_id' then
      raise exception 'Nova versão só substitui um contrato assinado do mesmo aluno.' using errcode = '22023';
    end if;
  end if;

  select valor into v_opcoes from public.app_config where chave = 'contractSettings';

  insert into public.contracts (numero, client_id, tipo, anterior_id, template_id, template_version, template_sha256,
                                policy_id, policy_version, policy_snapshot, opcoes_snapshot, partes, termos,
                                idempotency_key, created_by)
  values ('ARB-' || to_char(app.hoje(), 'YYYY') || '-' || lpad(nextval('app.contrato_seq')::text, 5, '0'),
          p_dados ->> 'client_id', coalesce(p_dados ->> 'tipo', 'novo'), v_ant.id,
          v_mod.id, v_mod.version, v_mod.arquivo_sha256,
          v_pol.id, v_pol.version,
          jsonb_build_object('id', v_pol.id, 'version', v_pol.version, 'effective_from', v_pol.effective_from,
                             'config', v_pol.config, 'aprovacao_juridica', v_pol.aprovacao_juridica),
          coalesce(v_opcoes, '{}'::jsonb), p_dados -> 'partes', v_termos,
          p_dados ->> 'idempotency_key', v_eu.id)
  returning * into v_novo;
  perform app.evento_contrato(v_novo.id, 'criado', v_eu, jsonb_build_object(
    'politica', v_pol.version, 'modelo', v_mod.version, 'valor_total_cent', v_termos -> 'valor_total_cent',
    'ajuste_preco', v_termos -> 'ajuste'));
  return to_jsonb(v_novo);
end $$;

create or replace function public.contrato_registrar_pdf(p_staff_id text, p_id text, p_path text, p_sha256 text,
                                                         p_bytes int, p_paginas int, p_conteudo_sha256 text,
                                                         p_valores jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_eu public.staff := app.exigir_servidor(p_staff_id, 'contratos', 'criar');
  v    public.contracts;
begin
  select * into v from public.contracts where id = p_id for update;
  if v.id is null then raise exception 'Contrato não encontrado.' using errcode = '22023'; end if;
  if v.status <> 'gerando' then return to_jsonb(v); end if;
  update public.contracts set pdf_path = p_path, pdf_sha256 = p_sha256, pdf_paginas = p_paginas,
         conteudo_sha256 = p_conteudo_sha256, valores = p_valores, status = 'aguardando_assinatura'
   where id = p_id returning * into v;
  insert into public.contract_files (contract_id, tipo, path, sha256, bytes, mime, staff_id)
  values (p_id, 'contrato_pdf', p_path, p_sha256, p_bytes, 'application/pdf', v_eu.id);
  perform app.evento_contrato(p_id, 'pdf_gerado', v_eu, jsonb_build_object(
    'sha256', p_sha256, 'paginas', p_paginas, 'conteudo_sha256', p_conteudo_sha256));
  return to_jsonb(v);
end $$;

create or replace function public.contrato_anexar_via(p_staff_id text, p_id text, p_path text, p_sha256 text,
                                                      p_bytes int, p_mime text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_eu public.staff := app.exigir_servidor(p_staff_id, 'contratos', 'editar');
  v    public.contracts;
begin
  select * into v from public.contracts where id = p_id for update;
  if v.id is null or v.status <> 'aguardando_assinatura' then
    raise exception 'A via assinada só pode ser anexada a um contrato aguardando assinatura.' using errcode = '22023';
  end if;
  update public.contracts set via_assinada_path = p_path, via_assinada_sha256 = p_sha256
   where id = p_id returning * into v;
  insert into public.contract_files (contract_id, tipo, path, sha256, bytes, mime, staff_id)
  values (p_id, 'via_assinada', p_path, p_sha256, p_bytes, p_mime, v_eu.id);
  perform app.evento_contrato(p_id, 'via_assinada_anexada', v_eu, jsonb_build_object('sha256', p_sha256, 'bytes', p_bytes));
  return to_jsonb(v);
end $$;

create or replace function public.contrato_registrar_acesso(p_staff_id text, p_id text, p_tipo text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_eu public.staff := app.exigir_servidor(p_staff_id, 'contratos', 'ver');
begin
  perform app.evento_contrato(p_id, 'arquivo_acessado', v_eu, jsonb_build_object('arquivo', left(p_tipo, 40)));
end $$;

-- Confirma a assinatura manuscrita e ativa tudo numa transação.
create or replace function public.contrato_ativar(p_staff_id text, p_id text, p_data_assinatura date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_eu     public.staff := app.exigir_servidor(p_staff_id, 'contratos', 'editar');
  v        public.contracts;
  v_pol    public.contract_policies;
  t        record;
  v_lim    int;
  v_ocup   int;
  v_inicio date;
  v_fim    date;
  v_plano  text;
  v_ant    public.contracts;
  p        jsonb;
  v_n      int;
  v_tot    int;
begin
  select * into v from public.contracts where id = p_id for update;
  if v.id is null then raise exception 'Contrato não encontrado.' using errcode = '22023'; end if;
  if v.status = 'assinado' then return to_jsonb(v) || jsonb_build_object('repetido', true); end if;
  if v.status <> 'aguardando_assinatura' then
    raise exception 'Este contrato não está aguardando assinatura.' using errcode = '22023';
  end if;
  if (v.opcoes_snapshot ->> 'exigirViaDigitalizada')::boolean is not false and v.via_assinada_path is null then
    raise exception 'Anexe a via assinada digitalizada antes de confirmar.' using errcode = '22023';
  end if;
  if p_data_assinatura is null or p_data_assinatura > app.hoje() or p_data_assinatura < (v.created_at at time zone 'America/Fortaleza')::date then
    raise exception 'Data da assinatura inválida: entre a emissão do contrato e hoje.' using errcode = '22023';
  end if;
  v_pol := app.politica_em(p_data_assinatura);
  if v_pol.id is distinct from v.policy_id then
    raise exception 'A política contratual mudou desde a emissão (emitido com a v%, vigente na data da assinatura: v%). Cancele este contrato e gere uma nova versão.',
      v.policy_version, coalesce(v_pol.version::text, 'nenhuma') using errcode = '40001';
  end if;

  v_inicio := (v.termos ->> 'data_inicio')::date;
  v_fim := (v.termos ->> 'data_fim')::date;
  v_plano := 'ctr-' || v.id;

  -- Vagas: trava por turma, para duas recepcionistas não ocuparem a última vaga juntas.
  for t in select x ->> 'id' as id from jsonb_array_elements(v.termos -> 'turmas') x order by 1 loop
    perform pg_advisory_xact_lock(hashtext('turma:' || t.id));
    select least(coalesce(app.numero(c.data ->> 'capacidade')::int, 0),
                 coalesce(app.numero(v.policy_snapshot #>> '{config,alunos_por_horario}')::int, 2147483647))
      into v_lim from public.pilates_classes c where c.id = t.id;
    if v_lim is null then
      raise exception 'Uma das turmas do contrato não existe mais. Gere uma nova versão.' using errcode = '22023';
    end if;
    v_ocup := app.ocupacao_turma(t.id, v_inicio, v_fim,
                                 case when v.anterior_id is not null then 'ctr-' || v.anterior_id end);
    if v_ocup + 1 > v_lim then
      raise exception 'A turma % não tem mais vaga (% de % ocupadas). Gere uma nova versão com outro horário.',
        (select c.data ->> 'nome' from public.pilates_classes c where c.id = t.id), v_ocup, v_lim using errcode = '23P01';
    end if;
  end loop;

  -- Substituição: o contrato anterior e o plano dele se encerram.
  if v.anterior_id is not null then
    select * into v_ant from public.contracts where id = v.anterior_id for update;
    if v_ant.status <> 'assinado' then
      raise exception 'O contrato anterior não está mais ativo.' using errcode = '22023';
    end if;
    update public.contracts set status = 'substituido' where id = v_ant.id;
    update public.student_plans set data = data || jsonb_build_object('status', 'encerrado',
           'encerradoPor', v.numero, 'dataFim', to_char(v_inicio - 1, 'YYYY-MM-DD'))
     where id = 'ctr-' || v_ant.id;
    update public.receivables set data = data || jsonb_build_object('status', 'cancelado',
           'notes', coalesce(nullif(data ->> 'notes', '') || ' · ', '') || 'Cancelada: contrato substituído por ' || v.numero)
     where data ->> 'contratoId' = v_ant.id and coalesce(data ->> 'status', 'aberto') = 'aberto'
       and app.data_ou(data ->> 'date', 'infinity') >= v_inicio;
    perform app.evento_contrato(v_ant.id, 'substituido', v_eu, jsonb_build_object('por', v.numero));
  end if;

  insert into public.student_plans (id, data) values (v_plano, jsonb_build_object(
    'clientId', v.client_id, 'planoId', v.termos ->> 'plano_id', 'nomePlano', v.termos ->> 'plano_nome',
    'frequenciaSemanal', (v.termos ->> 'frequencia_semanal')::int,
    'aulasContratadas', (v.termos ->> 'aulas_previstas')::int,
    'dataInicio', v.termos ->> 'data_inicio', 'dataFim', v.termos ->> 'data_fim',
    'valor', round((v.termos ->> 'valor_total_cent')::numeric / 100, 2),
    'formaPagamento', v.termos ->> 'forma_pagamento', 'status', 'ativo',
    'turmas', (select coalesce(jsonb_agg(x -> 'id'), '[]'::jsonb) from jsonb_array_elements(v.termos -> 'turmas') x),
    'contratoId', v.id, 'contratoNumero', v.numero, 'aulasUtilizadas', 0,
    'criadoEm', now()))
  on conflict (id) do nothing;

  if (v.opcoes_snapshot ->> 'gerarParcelasReceber')::boolean is true then
    v_tot := jsonb_array_length(v.termos -> 'parcelas');
    v_n := 0;
    for p in select * from jsonb_array_elements(v.termos -> 'parcelas') loop
      v_n := v_n + 1;
      insert into public.receivables (id, data) values ('ctr-' || v.id || '-p' || v_n, jsonb_build_object(
        'clientId', v.client_id,
        'description', format('Mensalidade Pilates %s/%s · contrato %s', v_n, v_tot, v.numero),
        'value', round((p ->> 'valor_cent')::numeric / 100, 2),
        'date', p ->> 'vencimento', 'status', 'aberto', 'category', 'Mensalidade',
        'method', v.termos ->> 'forma_pagamento', 'paidAt', '', 'notes', '',
        'createdAt', app.hoje(), 'contratoId', v.id, 'parcela', v_n))
      on conflict (id) do nothing;
    end loop;
  end if;

  insert into public.timeline (id, data) values ('ctr-' || v.id, jsonb_build_object(
    'clientId', v.client_id, 'data', p_data_assinatura, 'hora', '', 'tipo', 'contrato',
    'staffId', v_eu.id, 'titulo', 'Contrato assinado · ' || v.numero,
    'descricao', (v.termos ->> 'plano_nome') || ' · ' || (v.termos ->> 'data_inicio') || ' a ' || (v.termos ->> 'data_fim'),
    'referenciaId', v.id, 'criadoEm', now()))
  on conflict (id) do nothing;

  update public.contracts set status = 'assinado', data_assinatura = p_data_assinatura, assinado_em = now(),
         assinado_por = v_eu.id, student_plan_id = v_plano
   where id = p_id returning * into v;
  perform app.evento_contrato(p_id, 'assinado', v_eu, jsonb_build_object(
    'data_assinatura', p_data_assinatura, 'modalidade', 'manuscrita após impressão',
    'via_assinada_sha256', v.via_assinada_sha256, 'pdf_sha256', v.pdf_sha256,
    'parcelas_geradas', (v.opcoes_snapshot ->> 'gerarParcelasReceber')::boolean is true));
  return to_jsonb(v);
end $$;

create or replace function public.contrato_cancelar(p_staff_id text, p_id text, p_motivo text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_eu public.staff := app.exigir_servidor(p_staff_id, 'contratos', 'editar');
  v    public.contracts;
begin
  if length(btrim(coalesce(p_motivo, ''))) < 10 then
    raise exception 'Escreva o motivo do cancelamento (ao menos 10 caracteres).' using errcode = '22023';
  end if;
  select * into v from public.contracts where id = p_id for update;
  if v.id is null or v.status not in ('gerando','aguardando_assinatura') then
    raise exception 'Só contratos ainda não assinados podem ser cancelados. Contrato assinado se corrige com nova versão.'
      using errcode = '22023';
  end if;
  update public.contracts set status = 'cancelado', cancelado_em = now(), cancelado_por = v_eu.id,
         motivo_cancelamento = left(btrim(p_motivo), 2000)
   where id = p_id returning * into v;
  perform app.evento_contrato(p_id, 'cancelado', v_eu, jsonb_build_object('motivo', v.motivo_cancelamento));
  return to_jsonb(v);
end $$;

-- ---------------------------------------------------------------------
-- Execução
-- ---------------------------------------------------------------------
revoke all on function app.staff_pode(text, text, text), app.exigir_servidor(text, text, text),
  app.data_ou(text, date), app.espelhar_plano_em_servico(), app.proteger_contrato(),
  app.evento_contrato(text, text, public.staff, jsonb), app.ocupacao_turma(text, date, date, text)
  from public, anon;
revoke all on function public.turmas_ocupacao(date, date, text), public.contrato_contexto(text),
  public.contrato_criar(text, jsonb), public.contrato_registrar_pdf(text, text, text, text, int, int, text, jsonb),
  public.contrato_anexar_via(text, text, text, text, int, text), public.contrato_registrar_acesso(text, text, text),
  public.contrato_ativar(text, text, date), public.contrato_cancelar(text, text, text)
  from public, anon, authenticated;
grant execute on function public.turmas_ocupacao(date, date, text) to authenticated, service_role;
grant execute on function public.contrato_contexto(text), public.contrato_criar(text, jsonb),
  public.contrato_registrar_pdf(text, text, text, text, int, int, text, jsonb),
  public.contrato_anexar_via(text, text, text, text, int, text), public.contrato_registrar_acesso(text, text, text),
  public.contrato_ativar(text, text, date), public.contrato_cancelar(text, text, text)
  to service_role;
grant usage on sequence app.contrato_seq to service_role;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.contracts;
  end if;
end $$;
