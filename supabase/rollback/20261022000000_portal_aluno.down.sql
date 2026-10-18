-- =====================================================================
-- Desfaz 20261022000000_portal_aluno.sql
-- ---------------------------------------------------------------------
-- Rode ANTES de desfazer 20261021000000_fotos_aniversariantes (ordem inversa).
--
-- Apaga: as contas de acesso dos alunos (student_accounts), o registro de
-- tentativas de ativação, a configuração do portal e as funções do portal.
-- Depois disso nenhum aluno entra no portal.
--
-- NÃO apaga:
--  * os logins dos alunos no Supabase Auth (e-mails <cpf>@aluno.<domínio>).
--    Sem as contas, eles não alcançam dado nenhum. Para removê-los:
--    painel do Supabase > Authentication > Users, filtrando por "@aluno.".
--  * alterações que os alunos fizeram no próprio cadastro (endereço,
--    telefone, e-mail, foto) e os eventos correspondentes na linha do tempo.
--  * o registro em app.audit_log (histórico).
-- =====================================================================
begin;

drop function if exists public.aluno_contrato_arquivo(uuid, text, text);
drop function if exists public.aluno_definir_foto(text);
drop function if exists public.aluno_contato_servidor(uuid, text, text);
drop function if exists public.aluno_atualizar_endereco(jsonb);
drop function if exists public.aluno_perfil();
drop function if exists public.aluno_resumo();
drop function if exists public.aluno_plano();
drop function if exists public.aluno_financeiro();
drop function if exists public.aluno_aulas(date, date);
drop function if exists public.aluno_sessao();
drop function if exists public.portal_publico();
drop function if exists public.aluno_ativacao_concluir(text, uuid);
drop function if exists public.aluno_ativacao_validar(text, text, text, text);
drop function if exists public.aluno_acesso_resumo();
drop function if exists public.aluno_acesso_status(text);
drop function if exists public.aluno_acesso_alterar(text, text);
drop function if exists app.aluno_parcelas(text);
drop function if exists app.aluno_aulas_intervalo(text, date, date);
drop function if exists app.situacao_plano(public.student_plans);
drop function if exists app.aluno_plano_atual(text);
drop function if exists app.dias_semana(text);

-- Fotos: volta às regras de 20261021000000 (só a equipe), antes de remover
-- app.aluno_cliente_id, da qual elas dependem.
create or replace function app.pode_ver_foto(p_nome text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when app.foto_dono(p_nome, 'clientes') is not null then app.pode(array['clientes','pilates'], 'ver')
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

drop function if exists app.exigir_aluno();
drop function if exists app.aluno_cliente_id();
drop function if exists app.novo_codigo_ativacao();
drop function if exists app.auditar_acesso_aluno(text, text, text, text, jsonb);
drop function if exists app.hash_texto(text);

drop table if exists public.student_auth_attempts;
drop table if exists public.student_accounts;

delete from public.app_config where chave = 'studentPortalSettings';
alter table public.app_config drop constraint if exists app_config_chave_check;
alter table public.app_config add constraint app_config_chave_check
  check (chave in ('clinicSettings','whatsappSettings','pilatesSettings','permissions','contractSettings','birthdaySettings'));

-- salvar_config como estava depois de 20261021000000_fotos_aniversariantes.sql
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

drop function if exists app.validar_config_portal(jsonb);
drop function if exists app.config_portal();
drop function if exists app.config_portal_padrao();

commit;
