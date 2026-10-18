-- =====================================================================
-- ARABESK CRM — Fotos de perfil, aniversariantes e listagem de clientes
-- ---------------------------------------------------------------------
-- * Fotos: bucket PRIVADO "fotos", uma pasta por cadastro
--   (clientes/<id>/<uuid>.webp, funcionarios/<id>/<uuid>.webp). O cadastro
--   guarda só o caminho em data.foto; um gatilho recusa caminho de outro
--   cadastro. Quem envia/remove segue a matriz de permissões (Clientes:
--   criar/editar; Funcionários: editar, e foto de Administrador só pelo
--   Administrador). A leitura usa link assinado que expira.
-- * Clientes ganham data.status ('ativo' | 'inativo'). Sem o campo = ativo:
--   nenhum cadastro existente muda de situação.
-- * Listagem de clientes paginada no banco (listar_clientes): busca,
--   filtros e contagem rodam aqui, sob o RLS de quem chama.
-- * Aniversariantes: do dia (pop-up, clientes + funcionários) e do mês
--   (tela Clientes). Fuso America/Fortaleza (app.hoje). Regra de 29/02
--   configurável. Telefone só sai para quem tem permissão de ver o cadastro.
-- * Pop-up uma vez por usuário e dia: birthday_popup_views, reservado de
--   forma atômica (duas abas abertas não mostram duas vezes).
-- * Botão "Enviar felicitações": cada clique fica em birthday_greetings
--   (e, para clientes, na linha do tempo). Registra o ACIONAMENTO; nada é
--   enviado pelo sistema e nada indica que a mensagem foi entregue.
-- * Configuração "birthdaySettings" em app_config: só o Administrador altera.
--
-- Só acrescenta. Substitui public.salvar_config (ganha um ramo; as chaves
-- existentes se comportam igual). Nenhum dado existente é alterado.
-- Requer as migrações de contratos (app.hoje e o ramo contractSettings).
-- Desfazer: supabase/rollback/20261021000000_fotos_aniversariantes.down.sql
-- =====================================================================

do $$
begin
  if to_regclass('public.contracts') is null then
    raise exception 'Rode antes as migrações de contratos (20261018…, 20261019… e 20261020…). Nada foi alterado.';
  end if;
  if to_regclass('public.birthday_popup_views') is not null then
    raise exception 'Esta migração (fotos e aniversariantes) JÁ FOI APLICADA neste banco. Nada foi alterado.';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Utilidades
-- ---------------------------------------------------------------------
-- Busca sem acento e sem caixa ("Conceição" acha "conceicao").
create or replace function app.sem_acento(v text) returns text
language sql immutable set search_path = '' as $$
  select lower(translate(coalesce(v, ''),
    'ÁÀÂÃÄÅáàâãäåÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇçÑñ',
    'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCcNn'))
$$;

-- Data de nascimento como está gravada: AAAA-MM-DD (tela) ou DD/MM/AAAA
-- (planilha antiga). Valor inválido vira null em vez de quebrar a consulta.
create or replace function app.data_nascimento(v text) returns date
language plpgsql immutable set search_path = '' as $$
declare
  m text[];
begin
  m := regexp_match(coalesce(v, ''), '^\s*(\d{4})-(\d{1,2})-(\d{1,2})');
  if m is null then
    m := regexp_match(coalesce(v, ''), '^\s*(\d{1,2})/(\d{1,2})/(\d{4})');
    if m is null then return null; end if;
    m := array[m[3], m[2], m[1]];
  end if;
  return make_date(m[1]::int, m[2]::int, m[3]::int);
exception when others then
  return null;
end $$;

-- Dia em que o aniversário é comemorado num ano. Quem nasceu em 29/02,
-- em ano não bissexto, segue a regra configurada:
--   '28fev'     comemora em 28/02 (padrão)
--   '1mar'      comemora em 01/03
--   'somente29' só aparece nos anos bissextos
create or replace function app.aniversario_em(p_nasc date, p_ano int, p_regra text) returns date
language sql immutable set search_path = '' as $$
  select case
    when p_nasc is null or p_ano is null then null
    when extract(month from p_nasc) = 2 and extract(day from p_nasc) = 29
         and not (p_ano % 4 = 0 and (p_ano % 100 <> 0 or p_ano % 400 = 0)) then
      case p_regra when '1mar' then make_date(p_ano, 3, 1)
                   when 'somente29' then null
                   else make_date(p_ano, 2, 28) end
    else make_date(p_ano, extract(month from p_nasc)::int, extract(day from p_nasc)::int)
  end
$$;

-- Cliente sem o campo "status" (todos os cadastros anteriores) é ativo.
create or replace function app.cliente_ativo(p_data jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select lower(coalesce(nullif(btrim(p_data->>'status'), ''), 'ativo')) <> 'inativo'
$$;

-- Plano de Pilates ativo do cliente: mesma regra de planoAtivoDo() na tela
-- (não cancelado/encerrado e sem data de fim no passado; o mais recente).
create or replace function app.plano_ativo_nome(p_cliente text) returns text
language sql stable security invoker set search_path = '' as $$
  select coalesce(nullif(btrim(p.data->>'nomePlano'), ''), 'Plano ativo')
    from public.student_plans p
   where p.data->>'clientId' = p_cliente
     and lower(coalesce(p.data->>'status', '')) not in ('cancelado', 'encerrado')
     and (coalesce(p.data->>'dataFim', '') = '' or left(p.data->>'dataFim', 10) >= to_char(app.hoje(), 'YYYY-MM-DD'))
   order by coalesce(p.data->>'dataInicio', '') desc
   limit 1
$$;

create index if not exists student_plans_cliente_idx on public.student_plans ((data->>'clientId'));

-- ---------------------------------------------------------------------
-- Configuração "birthdaySettings"
-- ---------------------------------------------------------------------
create or replace function app.config_aniversario_padrao() returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'popupAtivo', true,
    'incluirFuncionarios', true,
    'incluirInativos', false,
    'secaoMesAtiva', true,
    'mostrarIdade', false,
    'regra29Fev', '28fev',
    'mensagem', E'🎉 Feliz aniversário, {primeiro_nome}! 🎂\n\n'
      'Hoje é um dia especial e toda a equipe da Arabesk Fisioterapia & Saúde deseja a você '
      'um novo ciclo repleto de saúde, alegria, conquistas e momentos felizes!\n\n'
      'Que nunca faltem motivos para sorrir e cuidar de você.\n\n'
      'Com carinho,\nEquipe Arabesk Fisioterapia & Saúde 💚')
$$;

create or replace function app.config_aniversario() returns jsonb
language sql stable security definer set search_path = '' as $$
  select app.config_aniversario_padrao()
         || coalesce((select c.valor from public.app_config c where c.chave = 'birthdaySettings'), '{}'::jsonb)
$$;

-- Só chaves conhecidas, só booleanos nas opções, regra de 29/02 conhecida
-- e mensagem de 1 a 1000 caracteres.
create or replace function app.validar_config_aniversario(p jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_opcoes constant text[] := array['popupAtivo','incluirFuncionarios','incluirInativos','secaoMesAtiva','mostrarIdade'];
  k text;
begin
  for k in select jsonb_object_keys(p) loop
    if not (k = any (v_opcoes) or k in ('regra29Fev', 'mensagem')) then
      raise exception 'Opção de aniversariantes desconhecida: %.', k using errcode = '22023';
    end if;
  end loop;
  foreach k in array v_opcoes loop
    if jsonb_typeof(p -> k) is distinct from 'boolean' then
      raise exception 'A opção "%" precisa ser marcada ou desmarcada.', k using errcode = '22023';
    end if;
  end loop;
  if coalesce(p ->> 'regra29Fev', '') not in ('28fev', '1mar', 'somente29') then
    raise exception 'Escolha a regra para aniversários em 29 de fevereiro.' using errcode = '22023';
  end if;
  if jsonb_typeof(p -> 'mensagem') is distinct from 'string' or btrim(p ->> 'mensagem') = '' then
    raise exception 'Escreva a mensagem de felicitações.' using errcode = '22023';
  end if;
  if length(p ->> 'mensagem') > 1000 then
    raise exception 'A mensagem de felicitações pode ter no máximo 1000 caracteres.' using errcode = '22023';
  end if;
  return p;
end $$;

alter table public.app_config drop constraint if exists app_config_chave_check;
alter table public.app_config add constraint app_config_chave_check
  check (chave in ('clinicSettings','whatsappSettings','pilatesSettings','permissions','contractSettings','birthdaySettings'));

create or replace function public.salvar_config(p_chave text, p_valor jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if p_chave not in ('clinicSettings','whatsappSettings','pilatesSettings','permissions','contractSettings','birthdaySettings') then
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
  elsif not app.has_perm('configuracoes', 'editar') then
    raise exception 'Seu perfil não pode alterar configurações.' using errcode = '42501';
  end if;

  insert into public.app_config (chave, valor, updated_by)
  values (p_chave, p_valor, auth.uid())
  on conflict (chave) do update set valor = excluded.valor, updated_at = now(), updated_by = auth.uid();
  return p_valor;
end $$;

insert into public.app_config (chave, valor)
values ('birthdaySettings', app.config_aniversario_padrao())
on conflict (chave) do nothing;

-- ---------------------------------------------------------------------
-- Fotos: caminho amarrado ao cadastro
-- ---------------------------------------------------------------------
-- Dono do arquivo, se o caminho for "<pasta>/<id>/<uuid>.(webp|jpg)".
-- O id pode ter qualquer caractere (cadastros importados), por isso é
-- recortado pelo tamanho, e não pelas barras.
create or replace function app.foto_dono(p_nome text, p_pasta text) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_pasta in ('clientes', 'funcionarios')
     and p_nome ~ ('^' || p_pasta || '/.+/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$')
    then substr(p_nome, length(p_pasta) + 2,
                length(p_nome) - length(p_pasta) - length(regexp_replace(p_nome, '^.*/', '')) - 2)
  end
$$;

create or replace function app.validar_cadastro_foto() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_pasta text := case tg_table_name when 'clients' then 'clientes' else 'funcionarios' end;
  v_foto  text;
begin
  if tg_op = 'INSERT' or (old.data -> 'foto') is distinct from (new.data -> 'foto') then
    if jsonb_typeof(new.data -> 'foto') not in ('string', 'null') then
      raise exception 'Foto de perfil inválida.' using errcode = '22023';
    end if;
    v_foto := nullif(new.data ->> 'foto', '');
    if v_foto is not null and app.foto_dono(v_foto, v_pasta) is distinct from new.id then
      raise exception 'A foto enviada não pertence a este cadastro.' using errcode = '22023';
    end if;
  end if;
  if tg_table_name = 'clients'
     and (tg_op = 'INSERT' or (old.data -> 'status') is distinct from (new.data -> 'status'))
     and lower(coalesce(nullif(btrim(new.data ->> 'status'), ''), 'ativo')) not in ('ativo', 'inativo') then
    raise exception 'Situação do cadastro inválida (use ativo ou inativo).' using errcode = '22023';
  end if;
  return new;
end $$;

create trigger b_validar_foto before insert or update on public.clients
  for each row execute function app.validar_cadastro_foto();
create trigger b_validar_foto before insert or update on public.staff
  for each row execute function app.validar_cadastro_foto();

-- ---------------------------------------------------------------------
-- Fotos: armazenamento privado
-- ---------------------------------------------------------------------
-- O navegador comprime para 512 px antes de enviar (~30–80 KB); 2 MB é
-- só o teto de segurança. Só WebP e JPEG (o que o recorte gera).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('fotos', 'fotos', false, 2097152, array['image/webp','image/jpeg'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create or replace function app.pode_ver_foto(p_nome text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when app.foto_dono(p_nome, 'clientes') is not null then app.pode(array['clientes','pilates'], 'ver')
    when app.foto_dono(p_nome, 'funcionarios') is not null then app.eh_funcionario()
    else false
  end
$$;

-- p_envio: no envio o cadastro precisa existir; na remoção, não (a foto
-- de um cadastro já excluído ainda pode ser apagada).
create or replace function app.pode_gerir_foto(p_nome text, p_envio boolean) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_dono text;
  v_role text;
begin
  v_dono := app.foto_dono(p_nome, 'clientes');
  if v_dono is not null then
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

create policy "fotos: ler" on storage.objects for select to authenticated
  using (bucket_id = 'fotos' and (select app.pode_ver_foto(name)));
create policy "fotos: enviar" on storage.objects for insert to authenticated
  with check (bucket_id = 'fotos' and (select app.pode_gerir_foto(name, true)));
create policy "fotos: excluir" on storage.objects for delete to authenticated
  using (bucket_id = 'fotos' and (select app.pode_gerir_foto(name, false)));

-- ---------------------------------------------------------------------
-- Controle do pop-up e histórico das felicitações
-- ---------------------------------------------------------------------
create table public.birthday_popup_views (
  staff_id   text not null references public.staff (id) on delete cascade,
  dia        date not null,
  exibido_em timestamptz not null default now(),
  primary key (staff_id, dia)
);
alter table public.birthday_popup_views enable row level security;
-- Sem política: só as funções abaixo (security definer) leem e gravam.

create table public.birthday_greetings (
  id          bigint generated always as identity primary key,
  staff_id    text references public.staff (id) on delete set null,
  pessoa_tipo text not null check (pessoa_tipo in ('cliente', 'funcionario')),
  pessoa_id   text not null check (length(pessoa_id) between 1 and 100),
  dia         date not null,
  acionado_em timestamptz not null default now()
);
create index birthday_greetings_pessoa_idx on public.birthday_greetings (pessoa_tipo, pessoa_id, dia);
alter table public.birthday_greetings enable row level security;
create policy ler on public.birthday_greetings for select to authenticated
  using ((select (app.staff_atual()).role) = 'Administrador');

revoke all on public.birthday_popup_views, public.birthday_greetings from anon;
revoke all on public.birthday_popup_views from authenticated;
revoke insert, update, delete, truncate, references, trigger on public.birthday_greetings from authenticated;

-- ---------------------------------------------------------------------
-- Listagem de clientes (paginada no banco)
-- ---------------------------------------------------------------------
-- security invoker: roda com o RLS de quem chama — a busca alcança todos
-- os registros que o perfil pode ler, e nenhum além deles.
--   busca        nome (parcial, sem acento), CPF ou telefone (3+ dígitos)
--   situacao     'ativos' | 'inativos' | 'todos'
--   plano        '' (todos) | '__sem_plano__' | nome do plano ativo
--   aniversario  '' | 'hoje' | 'mes'
--   pagina, porPagina (1–50; padrão 10)
create or replace function app.clientes_filtrados(p jsonb)
returns table (id text, data jsonb, plano text)
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_busca text := left(btrim(coalesce(p->>'busca', '')), 100);
  v_txt   text := app.sem_acento(v_busca);
  v_dig   text := regexp_replace(v_busca, '\D', '', 'g');
  v_sit   text := coalesce(nullif(p->>'situacao', ''), 'todos');
  v_plano text := coalesce(p->>'plano', '');
  v_aniv  text := coalesce(p->>'aniversario', '');
  v_hoje  date := app.hoje();
  v_regra text := app.config_aniversario()->>'regra29Fev';
begin
  if v_sit not in ('ativos', 'inativos', 'todos') then
    raise exception 'Filtro de situação inválido.' using errcode = '22023';
  end if;
  if v_aniv not in ('', 'hoje', 'mes') then
    raise exception 'Filtro de aniversário inválido.' using errcode = '22023';
  end if;
  return query
    select b.id, b.data, b.plano from (
      select c.id, c.data, app.plano_ativo_nome(c.id) as plano,
             app.aniversario_em(app.data_nascimento(c.data->>'birth'), extract(year from v_hoje)::int, v_regra) as aniv
        from public.clients c
       where (v_txt = ''
              or strpos(app.sem_acento(c.data->>'name'), v_txt) > 0
              or (length(v_dig) >= 3 and (
                    strpos(regexp_replace(coalesce(c.data->>'cpf', ''), '\D', '', 'g'), v_dig) > 0
                 or strpos(regexp_replace(coalesce(c.data->>'phone', ''), '\D', '', 'g'), v_dig) > 0)))
         and (v_sit = 'todos' or (v_sit = 'ativos') = app.cliente_ativo(c.data))
    ) b
    where (v_plano = '' or (v_plano = '__sem_plano__' and b.plano is null) or b.plano = v_plano)
      and (v_aniv = ''
           or (v_aniv = 'hoje' and b.aniv = v_hoje)
           or (v_aniv = 'mes' and extract(month from b.aniv) = extract(month from v_hoje)));
end $$;

create or replace function public.listar_clientes(p_filtros jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_f      jsonb := coalesce(p_filtros, '{}'::jsonb);
  v_por    int   := least(greatest(coalesce(app.numero(v_f->>'porPagina'), 10)::int, 1), 50);
  v_pag    int   := greatest(coalesce(app.numero(v_f->>'pagina'), 1)::int, 1);
  v_total  int;
  v_geral  int;
  v_itens  jsonb;
  v_planos jsonb;
begin
  if not app.eh_funcionario() then
    raise exception 'Sessão sem acesso ao sistema.' using errcode = '42501';
  end if;
  select count(*)::int into v_total from app.clientes_filtrados(v_f);
  -- Página além do fim (ex.: o último da página foi excluído): volta à última.
  v_pag := least(v_pag, greatest(ceil(v_total::numeric / v_por)::int, 1));

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'nome', x.data->>'name', 'telefone', x.data->>'phone',
           'foto', nullif(x.data->>'foto', ''), 'cor', x.data->>'color',
           'alergias', x.data->>'allergies', 'plano', x.plano,
           'status', case when app.cliente_ativo(x.data) then 'ativo' else 'inativo' end)
         order by x.ordem, x.id), '[]'::jsonb)
    into v_itens
    from (select f.*, app.sem_acento(f.data->>'name') as ordem
            from app.clientes_filtrados(v_f) f
           order by app.sem_acento(f.data->>'name'), f.id
           limit v_por offset (v_pag - 1) * v_por) x;

  select count(*)::int into v_geral from public.clients;
  select coalesce(jsonb_agg(n order by n), '[]'::jsonb) into v_planos
    from (select distinct app.plano_ativo_nome(c.id) as n from public.clients c) t where n is not null;

  return jsonb_build_object('total', v_total, 'totalGeral', v_geral, 'pagina', v_pag,
                            'porPagina', v_por, 'itens', v_itens, 'planos', v_planos);
end $$;

-- ---------------------------------------------------------------------
-- Aniversariantes
-- ---------------------------------------------------------------------
-- p_escopo 'dia': clientes (ativos, ou todos se configurado) e funcionários
--                 ativos (se configurado) que comemoram hoje.
-- p_escopo 'mes': clientes que comemoram no mês corrente, em ordem de dia.
-- Clientes só entram para quem vê Clientes ou Pilates. O telefone de
-- funcionário só sai para quem vê Funcionários. Idade só se habilitada.
create or replace function public.aniversariantes(p_escopo text default 'dia') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_cfg       jsonb   := app.config_aniversario();
  v_hoje      date    := app.hoje();
  v_ano       int     := extract(year from v_hoje)::int;
  v_regra     text    := v_cfg->>'regra29Fev';
  v_inativos  boolean := (v_cfg->>'incluirInativos')::boolean;
  v_idade     boolean := (v_cfg->>'mostrarIdade')::boolean;
  v_func      boolean := (v_cfg->>'incluirFuncionarios')::boolean;
  v_ver_cli   boolean;
  v_fone_func boolean;
  v_itens     jsonb;
begin
  if not app.eh_funcionario() then
    raise exception 'Sessão sem acesso ao sistema.' using errcode = '42501';
  end if;
  if p_escopo is null or p_escopo not in ('dia', 'mes') then
    raise exception 'Escopo de aniversariantes inválido.' using errcode = '22023';
  end if;
  v_ver_cli   := app.pode(array['clientes','pilates'], 'ver');
  v_fone_func := app.pode(array['funcionarios'], 'ver');
  if p_escopo = 'mes' and not (v_cfg->>'secaoMesAtiva')::boolean then
    return jsonb_build_object('hoje', v_hoje, 'ativo', false, 'itens', '[]'::jsonb);
  end if;

  with pessoas as (
    select 'cliente'::text as tipo, c.id, c.data->>'name' as nome, nullif(c.data->>'foto', '') as foto,
           nullif(btrim(c.data->>'phone'), '') as telefone, true as pode_fone,
           app.data_nascimento(c.data->>'birth') as nasc
      from public.clients c
     where v_ver_cli and (v_inativos or app.cliente_ativo(c.data))
    union all
    select 'funcionario', s.id, s.data->>'name', nullif(s.data->>'foto', ''),
           case when v_fone_func then nullif(btrim(s.data->>'phone'), '') end, v_fone_func,
           app.data_nascimento(s.data->>'birth')
      from public.staff s
     where p_escopo = 'dia' and v_func and s.active
  ), datas as (
    select p.*, app.aniversario_em(p.nasc, v_ano, v_regra) as em from pessoas p where p.nasc is not null
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'tipo', d.tipo, 'id', d.id, 'nome', d.nome, 'foto', d.foto,
           'telefone', d.telefone, 'podeVerTelefone', d.pode_fone,
           'dia', extract(day from d.em)::int, 'mes', extract(month from d.em)::int,
           'nascDia', extract(day from d.nasc)::int, 'nascMes', extract(month from d.nasc)::int,
           'hoje', d.em = v_hoje,
           'idade', case when v_idade then v_ano - extract(year from d.nasc)::int end)
         order by d.em, app.sem_acento(d.nome), d.id), '[]'::jsonb)
    into v_itens
    from datas d
   where d.em is not null
     and case when p_escopo = 'dia' then d.em = v_hoje
              else extract(month from d.em) = extract(month from v_hoje) end;

  return jsonb_build_object('hoje', v_hoje, 'ativo', true, 'itens', v_itens);
end $$;

-- Abertura do CRM: devolve os aniversariantes do dia só na primeira vez
-- do dia para este usuário. A reserva é atômica (chave primária).
create or replace function public.popup_aniversariantes() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_eu  public.staff := app.staff_atual();
  v_res jsonb;
  v_n   int;
begin
  if v_eu.id is null then
    raise exception 'Sessão sem acesso ao sistema.' using errcode = '42501';
  end if;
  if not (app.config_aniversario()->>'popupAtivo')::boolean then
    return jsonb_build_object('mostrar', false, 'motivo', 'desativado');
  end if;
  v_res := public.aniversariantes('dia');
  if jsonb_array_length(v_res->'itens') = 0 then
    return jsonb_build_object('mostrar', false, 'motivo', 'sem_aniversariantes');
  end if;
  insert into public.birthday_popup_views (staff_id, dia) values (v_eu.id, app.hoje())
  on conflict do nothing;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    return jsonb_build_object('mostrar', false, 'motivo', 'ja_exibido');
  end if;
  return v_res || jsonb_build_object('mostrar', true);
end $$;

-- Clique em "Enviar felicitações": registra o acionamento. Para cliente,
-- também na linha do tempo (uma vez por dia), para a ficha mostrar.
create or replace function public.registrar_felicitacao(p_tipo text, p_id text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_eu   public.staff := app.staff_atual();
  v_hoje date := app.hoje();
  v_hora text := to_char(now() at time zone 'America/Fortaleza', 'HH24:MI');
begin
  if v_eu.id is null then
    raise exception 'Sessão sem acesso ao sistema.' using errcode = '42501';
  end if;
  if p_tipo = 'cliente' then
    if not app.pode(array['clientes','pilates'], 'ver') then
      raise exception 'Seu perfil não tem acesso a este cadastro.' using errcode = '42501';
    end if;
    if not exists (select 1 from public.clients where id = p_id) then
      raise exception 'Cliente não encontrado.' using errcode = '22023';
    end if;
  elsif p_tipo = 'funcionario' then
    if not exists (select 1 from public.staff where id = p_id) then
      raise exception 'Funcionário não encontrado.' using errcode = '22023';
    end if;
  else
    raise exception 'Tipo de cadastro inválido.' using errcode = '22023';
  end if;

  if p_tipo = 'cliente' and not exists (
       select 1 from public.birthday_greetings g
        where g.pessoa_tipo = 'cliente' and g.pessoa_id = p_id and g.dia = v_hoje) then
    insert into public.timeline (id, data) values (app.novo_id(), jsonb_build_object(
      'clientId', p_id, 'data', to_char(v_hoje, 'YYYY-MM-DD'), 'hora', v_hora, 'tipo', 'aniversario',
      'staffId', v_eu.id, 'titulo', 'Felicitações de aniversário (WhatsApp aberto)',
      'descricao', 'Mensagem preparada pelo CRM. O envio depende de quem estava no WhatsApp.',
      'referenciaId', '', 'criadoEm', now()));
  end if;
  insert into public.birthday_greetings (staff_id, pessoa_tipo, pessoa_id, dia)
  values (v_eu.id, p_tipo, p_id, v_hoje);
end $$;

-- ---------------------------------------------------------------------
-- Privilégios das funções novas
-- ---------------------------------------------------------------------
revoke all on function app.sem_acento(text), app.data_nascimento(text), app.aniversario_em(date,int,text),
                       app.cliente_ativo(jsonb), app.plano_ativo_nome(text), app.config_aniversario_padrao(),
                       app.config_aniversario(), app.validar_config_aniversario(jsonb), app.foto_dono(text,text),
                       app.validar_cadastro_foto(), app.pode_ver_foto(text), app.pode_gerir_foto(text,boolean),
                       app.clientes_filtrados(jsonb),
                       public.listar_clientes(jsonb), public.aniversariantes(text),
                       public.popup_aniversariantes(), public.registrar_felicitacao(text,text)
  from public, anon;
grant execute on function app.sem_acento(text), app.data_nascimento(text), app.aniversario_em(date,int,text),
                          app.cliente_ativo(jsonb), app.plano_ativo_nome(text), app.config_aniversario_padrao(),
                          app.config_aniversario(), app.foto_dono(text,text), app.pode_ver_foto(text),
                          app.pode_gerir_foto(text,boolean), app.clientes_filtrados(jsonb),
                          public.listar_clientes(jsonb), public.aniversariantes(text),
                          public.popup_aniversariantes(), public.registrar_felicitacao(text,text)
  to authenticated;
grant execute on function app.sem_acento(text), app.data_nascimento(text), app.foto_dono(text,text)
  to service_role;
