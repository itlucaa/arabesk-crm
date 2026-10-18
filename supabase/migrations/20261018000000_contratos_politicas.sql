-- =====================================================================
-- ARABESK CRM — Contratos, etapa 1: políticas contratuais e modelos de
-- contrato, ambos versionados.
-- ---------------------------------------------------------------------
-- Só acrescenta. Nenhuma tabela, coluna ou dado existente é alterado;
-- a única função existente substituída é app.permissoes_padrao(), que
-- ganha as telas "contratos" e "politicas" sem mudar as demais.
-- Desfazer: supabase/rollback/20261018000000_contratos_politicas.down.sql
--
-- Princípios:
--  * O banco é a única fonte da verdade dos parâmetros: catálogo, faixas
--    permitidas e validação ficam aqui, não no navegador.
--  * Versão publicada é imutável (gatilho), inclusive para a chave
--    secreta. Correção = nova versão.
--  * Política nova só vale para contratos novos, a partir da vigência.
--    Nada retroage: contratos guardam uma cópia (snapshot) da política.
--  * Publicar exige o registro da aprovação jurídica.
-- =====================================================================

-- Rodar duas vezes não quebra nada (o SQL Editor desfaz tudo ao primeiro
-- erro), mas a mensagem do Postgres confunde. Esta avisa direto.
do $$
begin
  if to_regclass('public.contract_policies') is not null then
    raise exception 'Esta migração (contratos, etapa 1) JÁ FOI APLICADA neste banco. Nada foi alterado. Siga para a próxima: 20261019000000_contratos_opcoes.sql.';
  end if;
end $$;

-- Dia de hoje no fuso da clínica (Piauí, UTC-3). O banco roda em UTC:
-- às 22h de Piracuruca já seria "amanhã".
create or replace function app.hoje() returns date
language sql stable set search_path = '' as $$
  select (now() at time zone 'America/Fortaleza')::date
$$;

-- ---------------------------------------------------------------------
-- Permissões: telas "contratos" e "politicas"
-- ---------------------------------------------------------------------
-- Matrizes já salvas em app_config não citam essas telas e por isso caem
-- neste padrão (regra de app.has_perm). Publicar política ou modelo é
-- exclusivo do Administrador, independentemente da matriz.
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

-- ---------------------------------------------------------------------
-- Catálogo de parâmetros da política contratual
-- ---------------------------------------------------------------------
-- Cada parâmetro "no_contrato" corresponde a um número escrito numa
-- cláusula do modelo aprovado (Contrato_Pilates_Arabesk_Revisado.docx,
-- sha256 2e40ff5d…8bb334). "padrao" é o valor lido no documento, usado
-- só na migração inicial e marcado como pendente de validação jurídica.
-- "min"/"max" são as faixas que o painel aceita. O teto das penalidades
-- é o valor do documento aprovado: o painel pode reduzir penalidades,
-- mas aumentá-las exige revisão jurídica e nova migração.
-- "padrao_literal" localiza o número na cláusula quando o modelo ainda
-- não usa o token (expressão compatível com Postgres e JavaScript; o 1º
-- grupo é o valor).
create or replace function app.catalogo_politica() returns jsonb
language sql immutable set search_path = '' as $$
  select '{
  "categorias": [
    {"id":"A","nome":"Cancelamento e reembolso"},
    {"id":"B","nome":"Atrasos de pagamento"},
    {"id":"C","nome":"Aulas, faltas e reposições"},
    {"id":"D","nome":"Vigência e renovação"}
  ],
  "parametros": [
    {"chave":"multa_cancelamento_percentual","categoria":"A","tipo":"numero","no_contrato":true,"obrigatorio":true,
     "rotulo":"Multa compensatória por rescisão antecipada","unidade":"%","casas":2,"min":0,"max":20,"padrao":20,
     "clausula":"8.2","token":"multa_cancelamento_percentual","formato":"percentual",
     "padrao_literal":"multa compensatória de ([0-9]+(?:,[0-9]+)?)%",
     "ajuda":"Incide somente sobre as parcelas vincendas não pagas, quando o contratante rescinde sem falha da clínica. A base de cálculo é fixada pela cláusula 8.2. O teto de 20% é o do contrato aprovado."},
    {"chave":"multa_cancelamento_teto_mensalidades","categoria":"A","tipo":"numero","no_contrato":true,"obrigatorio":true,
     "rotulo":"Teto da multa rescisória","unidade":"mensalidade(s)","casas":2,"min":0,"max":1,"padrao":1,
     "clausula":"8.2","token":"multa_cancelamento_teto_mensalidades","formato":"mensalidades",
     "padrao_literal":"limitada ao valor de (uma|meia|[0-9]+(?:,[0-9]+)?) mensalidades?",
     "ajuda":"A multa nunca passa deste número de mensalidades. Mensalidade = valor total do plano ÷ meses do plano."},
    {"chave":"prazo_reembolso_dias_uteis","categoria":"A","tipo":"numero","no_contrato":true,"obrigatorio":true,
     "rotulo":"Prazo para reembolso após a apuração","unidade":"dias úteis","casas":0,"min":1,"max":10,"padrao":10,
     "clausula":"8.3","token":"prazo_reembolso_dias_uteis","formato":"dias_uteis",
     "padrao_literal":"em até ([0-9]+) dias úteis",
     "ajuda":"Prazo máximo para devolver valores depois do demonstrativo de rescisão. Só pode ser encurtado."},
    {"chave":"multa_atraso_percentual","categoria":"B","tipo":"numero","no_contrato":true,"obrigatorio":true,
     "rotulo":"Multa moratória","unidade":"%","casas":2,"min":0,"max":2,"padrao":2,
     "clausula":"7.2","token":"multa_atraso_percentual","formato":"percentual",
     "padrao_literal":"multa moratória de ([0-9]+(?:,[0-9]+)?)%",
     "ajuda":"Cobrada uma única vez sobre a parcela vencida. O Código de Defesa do Consumidor limita a multa de mora a 2%."},
    {"chave":"juros_mora_mensal_percentual","categoria":"B","tipo":"numero","no_contrato":true,"obrigatorio":true,
     "rotulo":"Juros de mora","unidade":"% ao mês","casas":2,"min":0,"max":1,"padrao":1,
     "clausula":"7.2","token":"juros_mora_mensal_percentual","formato":"percentual",
     "padrao_literal":"juros de mora de ([0-9]+(?:,[0-9]+)?)% ao mês",
     "ajuda":"Proporcionais aos dias de atraso (juros simples, mês de 30 dias), como diz a cláusula 7.2."},
    {"chave":"prazo_inadimplencia_dias","categoria":"B","tipo":"numero","no_contrato":true,"obrigatorio":true,
     "rotulo":"Atraso até poder suspender novos agendamentos","unidade":"dias corridos","casas":0,"min":7,"max":60,"padrao":7,
     "clausula":"7.3","token":"prazo_inadimplencia_dias","formato":"dias",
     "padrao_literal":"Decorridos ([0-9]+) dias do vencimento",
     "ajuda":"Depois deste prazo, e com aviso documentado, a clínica pode suspender novos agendamentos. Não cancela o contrato. Só pode ser alongado."},
    {"chave":"dias_aviso_atraso","categoria":"B","tipo":"numero","no_contrato":false,"obrigatorio":false,
     "rotulo":"Enviar aviso de atraso após","unidade":"dias corridos","casas":0,"min":0,"max":30,
     "ajuda":"Uso interno do CRM (lembrete à recepção). Não entra no contrato."},
    {"chave":"texto_aviso_atraso","categoria":"B","tipo":"texto","no_contrato":false,"obrigatorio":false,
     "rotulo":"Texto do aviso de atraso","ajuda":"Modelo de mensagem para a recepção. Não entra no contrato."},
    {"chave":"texto_aviso_suspensao","categoria":"B","tipo":"texto","no_contrato":false,"obrigatorio":false,
     "rotulo":"Texto do aviso de suspensão","ajuda":"Aviso documentado exigido pela cláusula 7.3 antes de suspender. Não entra no contrato."},
    {"chave":"etapas_reativacao","categoria":"B","tipo":"texto","no_contrato":false,"obrigatorio":false,
     "rotulo":"Etapas de reativação","ajuda":"Roteiro interno para reativar o aluno após a regularização."},
    {"chave":"alunos_por_horario","categoria":"C","tipo":"numero","no_contrato":true,"obrigatorio":true,
     "rotulo":"Alunos por horário (turma)","unidade":"alunos","casas":0,"min":1,"max":2,"padrao":2,
     "clausula":"3.3","token":"alunos_por_horario","formato":"alunos",
     "padrao_literal":"turmas com até ([0-9]+) alunos por horário",
     "ajuda":"Limite de vagas por horário prometido no contrato. Aumentar muda a natureza do serviço e exige revisão jurídica."},
    {"chave":"tolerancia_atraso_minutos","categoria":"C","tipo":"numero","no_contrato":true,"obrigatorio":true,
     "rotulo":"Tolerância para atraso do aluno","unidade":"minutos","casas":0,"min":5,"max":30,"padrao":10,
     "clausula":"4.2","token":"tolerancia_atraso_minutos","formato":"minutos",
     "padrao_literal":"após ([0-9]+) minutos",
     "ajuda":"Depois deste atraso, a participação depende da avaliação de segurança do profissional."},
    {"chave":"prazo_aviso_falta_horas","categoria":"C","tipo":"numero","no_contrato":true,"obrigatorio":true,
     "rotulo":"Antecedência mínima para remarcar","unidade":"horas","casas":0,"min":1,"max":24,"padrao":4,
     "clausula":"5.1","token":"prazo_aviso_falta_horas","formato":"horas",
     "padrao_literal":"pelo menos ([0-9]+) horas de antecedência",
     "ajuda":"Aviso dado com esta antecedência dá direito à remarcação. Sem aviso no prazo, a aula conta como disponibilizada (5.2)."},
    {"chave":"limite_remarcacoes_mes","categoria":"C","tipo":"numero","no_contrato":true,"obrigatorio":true,
     "rotulo":"Remarcações por mês","unidade":"remarcações","casas":0,"min":1,"max":8,"padrao":2,
     "clausula":"5.1","token":"limite_remarcacoes_mes","formato":"remarcacoes",
     "padrao_literal":"até ([0-9]+) remarcações por mês",
     "ajuda":"Quantas aulas o aluno pode remarcar por mês, avisando no prazo."},
    {"chave":"prazo_reposicao_dias","categoria":"C","tipo":"numero","no_contrato":true,"obrigatorio":true,
     "rotulo":"Prazo para usar a reposição","unidade":"dias corridos","casas":0,"min":30,"max":90,"padrao":30,
     "clausula":"5.1","token":"prazo_reposicao_dias","formato":"dias",
     "padrao_literal":"em até ([0-9]+) dias do evento",
     "ajuda":"Contado da falta avisada. Vale o que terminar por último: este prazo ou o fim do plano. Só pode ser alongado."}
  ],
  "nao_previstos": [
    {"categoria":"A","rotulo":"Aviso prévio para cancelar","motivo":"A cláusula 8.1 não exige aviso prévio. Criar esse prazo exige nova versão do contrato aprovada juridicamente."},
    {"categoria":"C","rotulo":"Prazo para apresentar justificativa de falta","motivo":"A cláusula 5.2 fala em motivo relevante comprovado, sem prazo. Não pode ser exigido do aluno."},
    {"categoria":"D","rotulo":"Antecedência para pedir renovação ou cancelamento","motivo":"A cláusula 8.5 proíbe renovação automática sem aceite verificável. Não há prazo previsto."},
    {"categoria":"D","rotulo":"Prazo de comunicação de mudanças","motivo":"A cláusula 4.1 fala em antecedência razoável, sem número."}
  ],
  "fixos": [
    {"categoria":"A","rotulo":"Base de cálculo da multa rescisória","valor":"Parcelas vincendas, sem incidir sobre serviços já pagos e não prestados","clausula":"8.2"},
    {"categoria":"A","rotulo":"Isenção da multa","valor":"Não há multa quando a rescisão decorre de falha da clínica ou impossibilidade de prestar o serviço","clausula":"8.4"},
    {"categoria":"A","rotulo":"Direito de arrependimento","valor":"7 dias, para contratação fora do estabelecimento (art. 49 do CDC)","clausula":"8.5"},
    {"categoria":"B","rotulo":"Correção monetária","valor":"IPCA","clausula":"7.2"},
    {"categoria":"D","rotulo":"Renovação","valor":"Nunca automática: exige ciência prévia e aceite verificável","clausula":"8.5"}
  ],
  "tokens_contrato": [
    "contrato_numero","versao_contrato",
    "contratante_nome","contratante_cpf","contratante_nascimento","contratante_telefone","contratante_email","contratante_endereco",
    "aluno_nome","aluno_cpf","aluno_nascimento",
    "plano_nome","plano_meses","frequencia_semanal","modalidade","dias_horarios","duracao_aula_minutos","data_inicio","data_fim",
    "valor_total","valor_parcela","quantidade_parcelas","dia_vencimento","forma_pagamento",
    "unidade_atendimento","politica_versao","politica_vigencia_inicio",
    "data_assinatura","assinatura_id","assinatura_timestamp","documento_sha256"
  ],
  "tokens_obrigatorios": [
    "contrato_numero","versao_contrato","contratante_nome","contratante_cpf",
    "plano_nome","valor_total","data_inicio","data_fim"
  ]
  }'::jsonb
$$;

create or replace function app.tokens_conhecidos() returns text[]
language sql immutable set search_path = '' as $$
  select array(
    select jsonb_array_elements_text(app.catalogo_politica() -> 'tokens_contrato')
    union
    select p ->> 'token' from jsonb_array_elements(app.catalogo_politica() -> 'parametros') p
     where p ? 'token')
$$;

-- Erros de uma configuração de política (lista vazia = válida).
create or replace function app.validar_config_politica(p_cfg jsonb) returns text[]
language plpgsql immutable set search_path = '' as $$
declare
  v_cat   jsonb := app.catalogo_politica() -> 'parametros';
  v_erros text[] := '{}';
  p       jsonb;
  v       jsonb;
  n       numeric;
  k       text;
begin
  if p_cfg is null or jsonb_typeof(p_cfg) <> 'object' then
    return array['Configuração inválida.'];
  end if;
  for k in select jsonb_object_keys(p_cfg) loop
    if not exists (select 1 from jsonb_array_elements(v_cat) x where x ->> 'chave' = k) then
      v_erros := v_erros || format('Parâmetro desconhecido: %s.', k);
    end if;
  end loop;
  for p in select * from jsonb_array_elements(v_cat) loop
    v := p_cfg -> (p ->> 'chave');
    if v is null or jsonb_typeof(v) = 'null' or (jsonb_typeof(v) = 'string' and btrim(v #>> '{}') = '') then
      if (p ->> 'obrigatorio')::boolean then
        v_erros := v_erros || format('%s: preencha o valor.', p ->> 'rotulo');
      end if;
      continue;
    end if;
    if p ->> 'tipo' = 'numero' then
      if jsonb_typeof(v) <> 'number' then
        v_erros := v_erros || format('%s: precisa ser um número.', p ->> 'rotulo');
        continue;
      end if;
      n := (v #>> '{}')::numeric;
      if n < (p ->> 'min')::numeric or n > (p ->> 'max')::numeric then
        v_erros := v_erros || format('%s: %s está fora da faixa permitida (%s a %s %s).',
          p ->> 'rotulo', n, p ->> 'min', p ->> 'max', coalesce(p ->> 'unidade', ''));
      end if;
      if n <> round(n, (p ->> 'casas')::int) then
        v_erros := v_erros || format('%s: use no máximo %s casa(s) decimal(is).', p ->> 'rotulo', p ->> 'casas');
      end if;
    else
      if jsonb_typeof(v) <> 'string' or length(v #>> '{}') > 1000 then
        v_erros := v_erros || format('%s: texto inválido ou acima de 1000 caracteres.', p ->> 'rotulo');
      end if;
    end if;
  end loop;
  return v_erros;
end $$;

-- Valores padrão da migração inicial (lidos do documento aprovado).
create or replace function app.config_politica_inicial() returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_object_agg(p ->> 'chave', p -> 'padrao'), '{}'::jsonb)
    from jsonb_array_elements(app.catalogo_politica() -> 'parametros') p
   where p ? 'padrao'
$$;

-- ---------------------------------------------------------------------
-- Políticas contratuais
-- ---------------------------------------------------------------------
-- Estados gravados: rascunho → publicada → arquivada. "Agendada" é uma
-- publicada cuja vigência ainda não começou (calculado, sem depender de
-- rotina agendada). "Vigente" é a publicada mais recente já em vigor.
create table public.contract_policies (
  id                 text primary key default app.novo_id() check (length(id) between 1 and 100),
  version            int unique check (version > 0),
  status             text not null default 'rascunho' check (status in ('rascunho','publicada','arquivada')),
  effective_from     date,
  config             jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  justificativa      text not null default '' check (length(justificativa) <= 2000),
  pendente_validacao boolean not null default true,
  origem             text not null default 'painel' check (origem in ('painel','migracao_inicial')),
  aprovacao_juridica jsonb check (aprovacao_juridica is null or jsonb_typeof(aprovacao_juridica) = 'object'),
  created_by         uuid,
  approved_by        uuid,
  archived_by        uuid,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  published_at       timestamptz,
  archived_at        timestamptz,
  check (status = 'rascunho'
         or (version is not null and effective_from is not null
             and published_at is not null and aprovacao_juridica is not null))
);
create index contract_policies_vigencia_idx on public.contract_policies (status, effective_from desc, version desc);

-- Histórico próprio das políticas, com justificativa. Só recebe inclusões.
create table public.contract_policy_audit (
  id            bigint generated always as identity primary key,
  em            timestamptz not null default now(),
  policy_id     text not null,
  versao        int,
  acao          text not null check (acao in ('criar','editar','publicar','arquivar','excluir')),
  usuario       uuid,
  staff_id      text,
  staff_nome    text,
  antes         jsonb,
  depois        jsonb,
  justificativa text
);
create index contract_policy_audit_policy_idx on public.contract_policy_audit (policy_id, em desc);

create or replace function app.proteger_politica() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'rascunho' then
      raise exception 'Política publicada não pode ser excluída. Arquive-a.' using errcode = '42501';
    end if;
    return old;
  end if;
  if old.status = 'arquivada' then
    raise exception 'Política arquivada não pode ser alterada.' using errcode = '42501';
  end if;
  if old.status = 'publicada' and (
       new.status <> 'arquivada'
       or new.config is distinct from old.config
       or new.version is distinct from old.version
       or new.effective_from is distinct from old.effective_from
       or new.aprovacao_juridica is distinct from old.aprovacao_juridica
       or new.published_at is distinct from old.published_at
       or new.justificativa is distinct from old.justificativa) then
    raise exception 'Política publicada é imutável. Crie uma nova versão.' using errcode = '42501';
  end if;
  new.created_at := old.created_at;
  new.created_by := old.created_by;
  new.updated_at := now();
  return new;
end $$;

create trigger a_proteger before update or delete on public.contract_policies
  for each row execute function app.proteger_politica();

create or replace function app.somente_inclusao() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'Registro de auditoria não pode ser alterado nem apagado.' using errcode = '42501';
end $$;

create trigger a_somente_inclusao before update or delete on public.contract_policy_audit
  for each row execute function app.somente_inclusao();

create trigger z_auditar after insert or update or delete on public.contract_policies
  for each row execute function app.auditar();

create or replace function app.auditar_politica(p_policy public.contract_policies, p_acao text,
                                                p_antes jsonb, p_depois jsonb, p_justificativa text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_eu public.staff := app.staff_atual();
begin
  insert into public.contract_policy_audit (policy_id, versao, acao, usuario, staff_id, staff_nome,
                                            antes, depois, justificativa)
  values (p_policy.id, p_policy.version, p_acao, auth.uid(), v_eu.id, v_eu.data ->> 'name',
          p_antes, p_depois, p_justificativa);
end $$;

-- Estado exibido: rascunho, agendada, vigente, substituida, arquivada.
create or replace function app.estado_politica(p public.contract_policies) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when p.status <> 'publicada' then p.status
    when p.effective_from > app.hoje() then 'agendada'
    when p.id = (select v.id from public.contract_policies v
                  where v.status = 'publicada' and v.effective_from <= app.hoje()
                  order by v.effective_from desc, v.version desc limit 1) then 'vigente'
    else 'substituida' end
$$;

create or replace function app.politica_em(p_data date) returns public.contract_policies
language sql stable security definer set search_path = '' as $$
  select v.* from public.contract_policies v
   where v.status = 'publicada' and v.effective_from <= p_data
   order by v.effective_from desc, v.version desc
   limit 1
$$;

-- Migração inicial: valores do documento aprovado, como RASCUNHO pendente
-- de validação. Só vira política aplicável depois que o administrador
-- registrar a aprovação jurídica e publicar.
insert into public.contract_policies (id, status, config, justificativa, pendente_validacao, origem)
values ('politica-inicial', 'rascunho', app.config_politica_inicial(),
        'Valores transcritos do modelo Contrato_Pilates_Arabesk_Revisado.docx (SHA-256 2e40ff5d7f085c682ad7b70983cb0db2e33c0c0a09b5998a769795c87bb8b334). Pendentes de validação jurídica.',
        true, 'migracao_inicial');
insert into public.contract_policy_audit (policy_id, acao, depois, justificativa)
select id, 'criar', config, justificativa from public.contract_policies where id = 'politica-inicial';

-- ---------------------------------------------------------------------
-- Modelos de contrato
-- ---------------------------------------------------------------------
-- O DOCX original fica no bucket privado "contratos" (pasta modelos/) e
-- o texto estruturado em "corpo": blocos com parágrafos e trechos (runs).
-- A análise (tokens, números fixos, bloqueios) é feita AQUI, a partir do
-- corpo, e repetida na publicação: o resultado enviado pelo navegador
-- não é aceito como verdade.
create table public.contract_templates (
  id                 text primary key default app.novo_id() check (length(id) between 1 and 100),
  version            int unique check (version > 0),
  nome               text not null check (length(nome) between 1 and 200),
  status             text not null default 'rascunho' check (status in ('rascunho','publicado','arquivado')),
  arquivo_nome       text not null check (length(arquivo_nome) <= 200),
  arquivo_sha256     text not null check (arquivo_sha256 ~ '^[0-9a-f]{64}$'),
  arquivo_path       text check (length(arquivo_path) <= 300),
  corpo              jsonb not null check (jsonb_typeof(corpo) = 'object'),
  tokens             text[] not null default '{}',
  analise            jsonb not null default '{}'::jsonb,
  aprovacao_juridica jsonb check (aprovacao_juridica is null or jsonb_typeof(aprovacao_juridica) = 'object'),
  justificativa      text not null default '' check (length(justificativa) <= 2000),
  created_by         uuid,
  published_by       uuid,
  archived_by        uuid,
  created_at         timestamptz not null default now(),
  published_at       timestamptz,
  archived_at        timestamptz,
  check (status = 'rascunho' or (version is not null and published_at is not null and aprovacao_juridica is not null))
);
create unique index contract_templates_arquivo_idx on public.contract_templates (arquivo_sha256) where status <> 'arquivado';

create or replace function app.proteger_modelo() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'rascunho' then
      raise exception 'Modelo publicado não pode ser excluído. Arquive-o.' using errcode = '42501';
    end if;
    return old;
  end if;
  if new.corpo is distinct from old.corpo or new.arquivo_sha256 is distinct from old.arquivo_sha256
     or new.arquivo_path is distinct from old.arquivo_path or new.tokens is distinct from old.tokens
     or new.nome is distinct from old.nome or new.created_at is distinct from old.created_at then
    raise exception 'O conteúdo de um modelo não muda. Envie um novo arquivo para criar outra versão.' using errcode = '42501';
  end if;
  if old.status = 'arquivado' then
    raise exception 'Modelo arquivado não pode ser alterado.' using errcode = '42501';
  end if;
  if old.status = 'publicado' and (new.status <> 'arquivado' or new.version is distinct from old.version
       or new.aprovacao_juridica is distinct from old.aprovacao_juridica
       or new.published_at is distinct from old.published_at) then
    raise exception 'Modelo publicado é imutável.' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger a_proteger before update or delete on public.contract_templates
  for each row execute function app.proteger_modelo();
create trigger z_auditar after insert or update or delete on public.contract_templates
  for each row execute function app.auditar();

-- Texto de cada parágrafo do corpo, na ordem do documento.
create or replace function app.paragrafos_modelo(p_corpo jsonb) returns text[]
language sql immutable set search_path = '' as $$
  select coalesce(array_agg(t order by o), '{}') from (
    select q.o, (select coalesce(string_agg(r ->> 't', '' order by rr.n), '')
                   from jsonb_array_elements(q.x -> 'runs') with ordinality rr(r, n)) as t
      from jsonb_path_query(p_corpo, 'strict $.** ? (exists (@.runs))') with ordinality q(x, o)
  ) s
$$;

create or replace function app.numero_do_texto(v text) returns numeric
language sql immutable set search_path = '' as $$
  select case lower(v)
    when 'meia' then 0.5 when 'uma' then 1 when 'um' then 1 when 'duas' then 2 when 'dois' then 2
    else nullif(replace(v, ',', '.'), '')::numeric end
$$;

-- Tokens, números fixos de cláusulas e bloqueios de um corpo de modelo.
create or replace function app.analisar_modelo(p_corpo jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_cat        jsonb := app.catalogo_politica();
  v_pars       text[] := app.paragrafos_modelo(p_corpo);
  v_tokens     text[];
  v_conhecidos text[] := app.tokens_conhecidos();
  v_literais   jsonb := '[]';
  v_bloqueios  jsonb := '[]';
  v_alertas    jsonb := '[]';
  p            jsonb;
  par          text;
  m            text[];
  achou        boolean;
  t            text;
begin
  if coalesce(array_length(v_pars, 1), 0) = 0 then
    return jsonb_build_object('tokens', '[]'::jsonb, 'literais', '[]'::jsonb, 'alertas', '[]'::jsonb,
      'bloqueios', jsonb_build_array(jsonb_build_object('tipo', 'vazio', 'mensagem', 'O modelo não tem texto.')));
  end if;

  select coalesce(array_agg(distinct x[1] order by x[1]), '{}') into v_tokens
    from unnest(v_pars) as u(txt), regexp_matches(u.txt, '\{\{\s*([A-Za-z0-9_]+)\s*\}\}', 'g') x;

  foreach t in array v_tokens loop
    if not t = any (v_conhecidos) then
      v_bloqueios := v_bloqueios || jsonb_build_object('tipo', 'token_desconhecido', 'token', t,
        'mensagem', format('Token desconhecido: {{%s}}. Corrija o modelo ou peça a inclusão no mapa de tokens.', t));
    end if;
  end loop;

  foreach par in array v_pars loop
    if regexp_replace(par, '\{\{\s*[A-Za-z0-9_]+\s*\}\}', '', 'g') ~ '\{\{|\}\}' then
      v_bloqueios := v_bloqueios || jsonb_build_object('tipo', 'token_malformado', 'trecho', left(par, 300),
        'mensagem', 'Há chaves {{ }} incompletas neste parágrafo.');
    end if;
    if par ~* '^\s*NOTA (OPERACIONAL|INTERNA)' then
      v_bloqueios := v_bloqueios || jsonb_build_object('tipo', 'nota_interna', 'trecho', left(par, 300),
        'mensagem', 'O modelo contém uma nota interna, que sairia no contrato do aluno. Remova-a no DOCX depois da revisão jurídica.');
    end if;
  end loop;

  for t in select jsonb_array_elements_text(v_cat -> 'tokens_obrigatorios') loop
    if not t = any (v_tokens) then
      v_bloqueios := v_bloqueios || jsonb_build_object('tipo', 'token_obrigatorio_ausente', 'token', t,
        'mensagem', format('O modelo não tem o token obrigatório {{%s}}.', t));
    end if;
  end loop;

  for p in select * from jsonb_array_elements(v_cat -> 'parametros') where value ? 'padrao_literal' loop
    if (p ->> 'token') = any (v_tokens) then
      v_literais := v_literais || jsonb_build_object('chave', p ->> 'chave', 'clausula', p ->> 'clausula',
        'modo', 'token', 'trecho', (select left(u.txt, 600) from unnest(v_pars) as u(txt)
                                     where u.txt ~ ('\{\{\s*' || (p ->> 'token') || '\s*\}\}') limit 1));
      continue;
    end if;
    achou := false;
    foreach par in array v_pars loop
      m := regexp_match(par, p ->> 'padrao_literal', 'i');
      if m is not null then
        v_literais := v_literais || jsonb_build_object('chave', p ->> 'chave', 'clausula', p ->> 'clausula',
          'modo', 'literal', 'valor', app.numero_do_texto(m[1]), 'texto', m[1], 'trecho', left(par, 600));
        achou := true;
        exit;
      end if;
    end loop;
    if not achou then
      v_bloqueios := v_bloqueios || jsonb_build_object('tipo', 'clausula_nao_localizada', 'chave', p ->> 'chave',
        'mensagem', format('Cláusula %s: não encontrei "%s" nem o token {{%s}}. O texto mudou e precisa de revisão.',
                           p ->> 'clausula', p ->> 'rotulo', p ->> 'token'));
    end if;
  end loop;

  if 'documento_sha256' = any (v_tokens) then
    v_alertas := v_alertas || jsonb_build_object('tipo', 'hash_no_documento',
      'mensagem', 'Um PDF não pode conter o próprio hash. {{documento_sha256}} receberá o SHA-256 do documento original (antes da assinatura), e o PDF assinado terá o hash registrado à parte, na trilha de auditoria.');
  end if;
  if exists (select 1 from jsonb_array_elements(v_literais) l where l ->> 'modo' = 'literal') then
    v_alertas := v_alertas || jsonb_build_object('tipo', 'valores_fixos',
      'mensagem', 'O modelo tem valores escritos à mão nas cláusulas. A emissão só é liberada enquanto a política aplicável tiver exatamente esses valores.');
  end if;

  return jsonb_build_object('tokens', to_jsonb(v_tokens), 'literais', v_literais,
                            'bloqueios', v_bloqueios, 'alertas', v_alertas);
end $$;

-- Divergências entre um modelo e uma configuração de política: número
-- fixo na cláusula diferente do valor da política. Qualquer divergência
-- bloqueia a emissão do contrato.
create or replace function app.divergencias_modelo(p_template public.contract_templates, p_config jsonb)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'chave', l ->> 'chave', 'clausula', l ->> 'clausula',
           'valor_modelo', (l ->> 'valor')::numeric,
           'valor_politica', (p_config ->> (l ->> 'chave'))::numeric,
           'trecho', l ->> 'trecho')), '[]'::jsonb)
    from jsonb_array_elements(app.analisar_modelo(p_template.corpo) -> 'literais') l
   where l ->> 'modo' = 'literal'
     and (p_config ->> (l ->> 'chave'))::numeric is distinct from (l ->> 'valor')::numeric
$$;

create or replace function app.modelo_vigente() returns public.contract_templates
language sql stable security definer set search_path = '' as $$
  select t.* from public.contract_templates t
   where t.status = 'publicado' order by t.version desc limit 1
$$;

-- ---------------------------------------------------------------------
-- RLS e privilégios
-- ---------------------------------------------------------------------
alter table public.contract_policies enable row level security;
alter table public.contract_policy_audit enable row level security;
alter table public.contract_templates enable row level security;

create policy ler on public.contract_policies for select to authenticated
  using ((select app.pode(array['politicas','contratos'], 'ver')));
create policy ler on public.contract_policy_audit for select to authenticated
  using ((select app.pode(array['politicas'], 'ver')));
create policy ler on public.contract_templates for select to authenticated
  using ((select app.pode(array['politicas','contratos'], 'ver')));

-- Escrita só pelas funções abaixo (security definer), que conferem
-- permissão, validam e registram a auditoria na mesma transação.
revoke all on public.contract_policies, public.contract_policy_audit, public.contract_templates from anon;
revoke insert, update, delete, truncate, references, trigger
  on public.contract_policies, public.contract_policy_audit, public.contract_templates from authenticated;
grant select on public.contract_policies, public.contract_policy_audit, public.contract_templates to authenticated;

-- ---------------------------------------------------------------------
-- RPCs de política
-- ---------------------------------------------------------------------
create or replace function app.politica_json(p public.contract_policies) returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(p) || jsonb_build_object('estado', app.estado_politica(p))
$$;

create or replace function public.politica_catalogo() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.eh_funcionario() then
    raise exception 'Usuário sem acesso ao sistema.' using errcode = '42501';
  end if;
  return app.catalogo_politica() || jsonb_build_object('hoje', app.hoje());
end $$;

create or replace function public.politicas_listar() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.pode(array['politicas','contratos'], 'ver') then
    raise exception 'Seu perfil não pode ver as políticas contratuais.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(app.politica_json(p) order by p.version desc nulls first, p.created_at desc)
                     from public.contract_policies p), '[]'::jsonb);
end $$;

create or replace function public.politica_vigente(p_data date default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v public.contract_policies := app.politica_em(coalesce(p_data, app.hoje()));
begin
  if not app.pode(array['politicas','contratos'], 'ver') then
    raise exception 'Seu perfil não pode ver as políticas contratuais.' using errcode = '42501';
  end if;
  if v.id is null then return null; end if;
  return app.politica_json(v);
end $$;

create or replace function public.politica_salvar_rascunho(p_id text, p_config jsonb, p_justificativa text,
                                                           p_lido_em timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_erros text[];
  v_just  text := btrim(coalesce(p_justificativa, ''));
  v_old   public.contract_policies;
  v_new   public.contract_policies;
begin
  if not app.has_perm('politicas', 'editar') then
    raise exception 'Seu perfil não pode alterar políticas contratuais.' using errcode = '42501';
  end if;
  v_erros := app.validar_config_politica(p_config);
  if array_length(v_erros, 1) > 0 then
    raise exception '%', array_to_string(v_erros, ' ') using errcode = '22023';
  end if;
  if length(v_just) < 10 then
    raise exception 'Escreva a justificativa da alteração (ao menos 10 caracteres).' using errcode = '22023';
  end if;
  if length(v_just) > 2000 then
    raise exception 'Justificativa acima de 2000 caracteres.' using errcode = '22023';
  end if;

  if p_id is null then
    insert into public.contract_policies (config, justificativa, pendente_validacao, created_by)
    values (p_config, v_just, true, auth.uid()) returning * into v_new;
    perform app.auditar_politica(v_new, 'criar', null, p_config, v_just);
  else
    select * into v_old from public.contract_policies where id = p_id for update;
    if v_old.id is null then
      raise exception 'Política não encontrada.' using errcode = '22023';
    end if;
    if v_old.status <> 'rascunho' then
      raise exception 'Só rascunhos podem ser editados. Crie uma nova versão.' using errcode = '42501';
    end if;
    if p_lido_em is not null and date_trunc('milliseconds', v_old.updated_at) <> date_trunc('milliseconds', p_lido_em) then
      raise exception 'Este rascunho foi alterado por outra pessoa enquanto você editava. Reabra para ver a versão atual.'
        using errcode = '40001';
    end if;
    update public.contract_policies set config = p_config, justificativa = v_just
     where id = p_id returning * into v_new;
    perform app.auditar_politica(v_new, 'editar', v_old.config, p_config, v_just);
  end if;
  return app.politica_json(v_new);
end $$;

create or replace function public.politica_excluir_rascunho(p_id text, p_justificativa text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v public.contract_policies;
begin
  if not app.has_perm('politicas', 'editar') then
    raise exception 'Seu perfil não pode alterar políticas contratuais.' using errcode = '42501';
  end if;
  select * into v from public.contract_policies where id = p_id for update;
  if v.id is null or v.status <> 'rascunho' then
    raise exception 'Só rascunhos podem ser excluídos.' using errcode = '42501';
  end if;
  perform app.auditar_politica(v, 'excluir', v.config, null, btrim(coalesce(p_justificativa, '')));
  delete from public.contract_policies where id = p_id;
end $$;

-- Aprovação jurídica: quem revisou (nome e OAB), quando e referência.
create or replace function app.validar_aprovacao(p jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_data date;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'Registre a aprovação jurídica antes de publicar.' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p ->> 'responsavel', ''))) < 3 then
    raise exception 'Informe o nome do(a) advogado(a) que aprovou.' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p ->> 'oab', ''))) < 3 then
    raise exception 'Informe a inscrição na OAB de quem aprovou.' using errcode = '22023';
  end if;
  begin
    v_data := (p ->> 'data')::date;
  exception when others then
    v_data := null;
  end;
  if v_data is null or v_data > app.hoje() then
    raise exception 'Informe a data da aprovação jurídica (não pode ser futura).' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'responsavel', left(btrim(p ->> 'responsavel'), 150),
    'oab',         left(btrim(p ->> 'oab'), 40),
    'data',        v_data,
    'referencia',  left(btrim(coalesce(p ->> 'referencia', '')), 500),
    'registrado_por', auth.uid(),
    'registrado_em',  now());
end $$;

create or replace function public.politica_publicar(p_id text, p_effective_from date, p_aprovacao jsonb,
                                                    p_confirmo boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_old  public.contract_policies;
  v_new  public.contract_policies;
  v_erros text[];
  v_aprov jsonb;
  v_ver  int;
begin
  if (app.staff_atual()).role is distinct from 'Administrador' then
    raise exception 'Apenas o administrador publica políticas contratuais.' using errcode = '42501';
  end if;
  if p_confirmo is not true then
    raise exception 'Confirme a publicação.' using errcode = '22023';
  end if;
  select * into v_old from public.contract_policies where id = p_id for update;
  if v_old.id is null or v_old.status <> 'rascunho' then
    raise exception 'Só um rascunho pode ser publicado.' using errcode = '22023';
  end if;
  v_erros := app.validar_config_politica(v_old.config);
  if array_length(v_erros, 1) > 0 then
    raise exception 'A política tem inconsistências: %', array_to_string(v_erros, ' ') using errcode = '22023';
  end if;
  if p_effective_from is null or p_effective_from < app.hoje() then
    raise exception 'A vigência começa hoje ou numa data futura. Política nova não retroage.' using errcode = '22023';
  end if;
  v_aprov := app.validar_aprovacao(p_aprovacao);

  perform pg_advisory_xact_lock(hashtext('contract_policies:version'));
  select coalesce(max(version), 0) + 1 into v_ver from public.contract_policies;

  update public.contract_policies
     set status = 'publicada', version = v_ver, effective_from = p_effective_from,
         aprovacao_juridica = v_aprov, approved_by = auth.uid(), published_at = now(),
         pendente_validacao = false
   where id = p_id returning * into v_new;
  perform app.auditar_politica(v_new, 'publicar', null,
    jsonb_build_object('versao', v_ver, 'vigencia', p_effective_from, 'config', v_new.config,
                       'aprovacao_juridica', v_aprov),
    v_old.justificativa);
  return app.politica_json(v_new);
end $$;

-- Arquivar a política vigente faz a anterior voltar a valer (reversão).
-- Contratos já firmados não mudam: guardam a própria cópia.
create or replace function public.politica_arquivar(p_id text, p_justificativa text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_old public.contract_policies;
  v_new public.contract_policies;
  v_just text := btrim(coalesce(p_justificativa, ''));
begin
  if (app.staff_atual()).role is distinct from 'Administrador' then
    raise exception 'Apenas o administrador arquiva políticas contratuais.' using errcode = '42501';
  end if;
  if length(v_just) < 10 then
    raise exception 'Escreva o motivo do arquivamento (ao menos 10 caracteres).' using errcode = '22023';
  end if;
  select * into v_old from public.contract_policies where id = p_id for update;
  if v_old.id is null or v_old.status <> 'publicada' then
    raise exception 'Só uma política publicada pode ser arquivada.' using errcode = '22023';
  end if;
  update public.contract_policies set status = 'arquivada', archived_at = now(), archived_by = auth.uid()
   where id = p_id returning * into v_new;
  perform app.auditar_politica(v_new, 'arquivar', jsonb_build_object('estado', app.estado_politica(v_old)),
                               jsonb_build_object('estado', 'arquivada'), left(v_just, 2000));
  return app.politica_json(v_new);
end $$;

create or replace function public.politica_auditoria(p_id text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.pode(array['politicas'], 'ver') then
    raise exception 'Seu perfil não pode ver a auditoria das políticas.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(a) - 'usuario' order by a.em desc)
                     from public.contract_policy_audit a where a.policy_id = p_id), '[]'::jsonb);
end $$;

-- Divergências entre o modelo publicado e uma configuração (a de um
-- rascunho que se pretende publicar, por exemplo).
create or replace function public.politica_divergencias_modelo(p_config jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_mod public.contract_templates := app.modelo_vigente();
begin
  if not app.pode(array['politicas','contratos'], 'ver') then
    raise exception 'Seu perfil não pode ver as políticas contratuais.' using errcode = '42501';
  end if;
  if v_mod.id is null then
    return jsonb_build_object('modelo', null, 'divergencias', '[]'::jsonb);
  end if;
  return jsonb_build_object('modelo', jsonb_build_object('id', v_mod.id, 'version', v_mod.version, 'nome', v_mod.nome),
                            'divergencias', app.divergencias_modelo(v_mod, p_config));
end $$;

-- ---------------------------------------------------------------------
-- RPCs de modelo de contrato
-- ---------------------------------------------------------------------
-- Chamada pela função do servidor /api/modelos-contrato (como o usuário
-- logado), depois de ler o DOCX e guardar o original no storage.
create or replace function public.modelo_registrar(p_nome text, p_arquivo_nome text, p_sha256 text,
                                                   p_path text, p_corpo jsonb, p_alertas jsonb default '[]')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v       public.contract_templates;
  v_anal  jsonb;
begin
  if (app.staff_atual()).role is distinct from 'Administrador' then
    raise exception 'Apenas o administrador envia modelos de contrato.' using errcode = '42501';
  end if;
  if p_corpo is null or jsonb_typeof(p_corpo) <> 'object' or pg_column_size(p_corpo) > 2000000 then
    raise exception 'Conteúdo do modelo inválido.' using errcode = '22023';
  end if;
  select * into v from public.contract_templates
   where arquivo_sha256 = lower(p_sha256) and status <> 'arquivado';
  if v.id is not null then
    return to_jsonb(v) || jsonb_build_object('repetido', true);
  end if;
  v_anal := app.analisar_modelo(p_corpo);
  if jsonb_typeof(p_alertas) = 'array' then
    v_anal := jsonb_set(v_anal, '{alertas}', (v_anal -> 'alertas') || (
      select coalesce(jsonb_agg(jsonb_build_object('tipo', left(a ->> 'tipo', 40), 'mensagem', left(a ->> 'mensagem', 500))), '[]'::jsonb)
        from jsonb_array_elements(p_alertas) a where jsonb_typeof(a) = 'object'));
  end if;
  insert into public.contract_templates (nome, arquivo_nome, arquivo_sha256, arquivo_path, corpo, tokens, analise, created_by)
  values (left(btrim(coalesce(nullif(p_nome, ''), p_arquivo_nome)), 200), left(p_arquivo_nome, 200), lower(p_sha256),
          left(p_path, 300), p_corpo,
          array(select jsonb_array_elements_text(v_anal -> 'tokens')), v_anal, auth.uid())
  returning * into v;
  return to_jsonb(v);
end $$;

create or replace function public.modelo_publicar(p_id text, p_aprovacao jsonb, p_confirmo boolean,
                                                  p_justificativa text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_old  public.contract_templates;
  v_new  public.contract_templates;
  v_anal jsonb;
  v_ver  int;
begin
  if (app.staff_atual()).role is distinct from 'Administrador' then
    raise exception 'Apenas o administrador publica modelos de contrato.' using errcode = '42501';
  end if;
  if p_confirmo is not true then
    raise exception 'Confirme a publicação.' using errcode = '22023';
  end if;
  select * into v_old from public.contract_templates where id = p_id for update;
  if v_old.id is null or v_old.status <> 'rascunho' then
    raise exception 'Só um modelo em rascunho pode ser publicado.' using errcode = '22023';
  end if;
  v_anal := app.analisar_modelo(v_old.corpo);
  if jsonb_array_length(v_anal -> 'bloqueios') > 0 then
    raise exception 'O modelo tem % pendência(s) que bloqueiam a publicação: %',
      jsonb_array_length(v_anal -> 'bloqueios'),
      (select string_agg(b ->> 'mensagem', ' ') from jsonb_array_elements(v_anal -> 'bloqueios') b)
      using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('contract_templates:version'));
  select coalesce(max(version), 0) + 1 into v_ver from public.contract_templates;
  update public.contract_templates
     set status = 'publicado', version = v_ver, aprovacao_juridica = app.validar_aprovacao(p_aprovacao),
         published_by = auth.uid(), published_at = now(),
         justificativa = left(btrim(coalesce(p_justificativa, '')), 2000)
   where id = p_id returning * into v_new;
  return to_jsonb(v_new);
end $$;

create or replace function public.modelo_arquivar(p_id text, p_justificativa text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v public.contract_templates;
begin
  if (app.staff_atual()).role is distinct from 'Administrador' then
    raise exception 'Apenas o administrador arquiva modelos de contrato.' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_justificativa, ''))) < 10 then
    raise exception 'Escreva o motivo do arquivamento (ao menos 10 caracteres).' using errcode = '22023';
  end if;
  update public.contract_templates
     set status = 'arquivado', archived_at = now(), archived_by = auth.uid(),
         justificativa = left(btrim(p_justificativa), 2000)
   where id = p_id and status = 'publicado' returning * into v;
  if v.id is null then
    raise exception 'Só um modelo publicado pode ser arquivado.' using errcode = '22023';
  end if;
  return to_jsonb(v);
end $$;

create or replace function public.modelo_excluir_rascunho(p_id text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if (app.staff_atual()).role is distinct from 'Administrador' then
    raise exception 'Apenas o administrador exclui modelos de contrato.' using errcode = '42501';
  end if;
  delete from public.contract_templates where id = p_id and status = 'rascunho';
  if not found then
    raise exception 'Só modelos em rascunho podem ser excluídos.' using errcode = '22023';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Execução das funções
-- ---------------------------------------------------------------------
revoke all on function app.hoje(), app.catalogo_politica(), app.tokens_conhecidos(),
  app.validar_config_politica(jsonb), app.config_politica_inicial(), app.proteger_politica(),
  app.somente_inclusao(), app.auditar_politica(public.contract_policies, text, jsonb, jsonb, text),
  app.estado_politica(public.contract_policies), app.politica_em(date), app.proteger_modelo(),
  app.paragrafos_modelo(jsonb), app.numero_do_texto(text), app.analisar_modelo(jsonb),
  app.divergencias_modelo(public.contract_templates, jsonb), app.modelo_vigente(),
  app.politica_json(public.contract_policies), app.validar_aprovacao(jsonb)
  from public, anon;
grant execute on function app.hoje() to authenticated, service_role;

revoke all on function public.politica_catalogo(), public.politicas_listar(), public.politica_vigente(date),
  public.politica_salvar_rascunho(text, jsonb, text, timestamptz), public.politica_excluir_rascunho(text, text),
  public.politica_publicar(text, date, jsonb, boolean), public.politica_arquivar(text, text),
  public.politica_auditoria(text), public.politica_divergencias_modelo(jsonb),
  public.modelo_registrar(text, text, text, text, jsonb, jsonb), public.modelo_publicar(text, jsonb, boolean, text),
  public.modelo_arquivar(text, text), public.modelo_excluir_rascunho(text)
  from public, anon;
grant execute on function public.politica_catalogo(), public.politicas_listar(), public.politica_vigente(date),
  public.politica_salvar_rascunho(text, jsonb, text, timestamptz), public.politica_excluir_rascunho(text, text),
  public.politica_publicar(text, date, jsonb, boolean), public.politica_arquivar(text, text),
  public.politica_auditoria(text), public.politica_divergencias_modelo(jsonb),
  public.modelo_registrar(text, text, text, text, jsonb, jsonb), public.modelo_publicar(text, jsonb, boolean, text),
  public.modelo_arquivar(text, text), public.modelo_excluir_rascunho(text)
  to authenticated;

-- ---------------------------------------------------------------------
-- Storage: bucket privado "contratos"
-- ---------------------------------------------------------------------
-- modelos/  → DOCX originais, enviados pelo administrador.
-- Os PDFs de contrato (etapa 2) serão gravados só pela chave secreta;
-- nenhuma política dá ao navegador acesso a outras pastas.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('contratos', 'contratos', false, 10485760, array[
  'application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy "contratos: admin envia modelo" on storage.objects for insert to authenticated
  with check (bucket_id = 'contratos' and (storage.foldername(name))[1] = 'modelos'
              and (select (app.staff_atual()).role) = 'Administrador');
create policy "contratos: admin lê modelo" on storage.objects for select to authenticated
  using (bucket_id = 'contratos' and (storage.foldername(name))[1] = 'modelos'
         and (select (app.staff_atual()).role) = 'Administrador');
