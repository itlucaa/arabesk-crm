-- =====================================================================
-- Desfaz 20261021000000_fotos_aniversariantes.sql
-- ---------------------------------------------------------------------
-- Rode ANTES de desfazer as migrações de contratos (ordem inversa).
--
-- Apaga: o controle de exibição do pop-up, o histórico dos cliques em
-- "Enviar felicitações" (birthday_greetings — exporte antes se precisar),
-- a configuração de aniversariantes e as funções/políticas desta etapa.
--
-- NÃO apaga:
--  * os campos "foto", "status" e "birth" dentro dos cadastros (dados do
--    cliente/funcionário; sem as telas novas, só ficam sem uso);
--  * os arquivos do bucket "fotos" nem o próprio bucket — o Storage não
--    permite apagá-los por SQL. Sem as políticas, ninguém mais os lê pelo
--    navegador. Para removê-los: painel do Supabase → Storage → fotos.
--  * os eventos "Felicitações de aniversário" já gravados na linha do tempo.
-- =====================================================================
begin;

drop policy if exists "fotos: ler" on storage.objects;
drop policy if exists "fotos: enviar" on storage.objects;
drop policy if exists "fotos: excluir" on storage.objects;

drop trigger if exists b_validar_foto on public.clients;
drop trigger if exists b_validar_foto on public.staff;

drop function if exists public.registrar_felicitacao(text, text);
drop function if exists public.popup_aniversariantes();
drop function if exists public.aniversariantes(text);
drop function if exists public.listar_clientes(jsonb);
drop function if exists app.clientes_filtrados(jsonb);
drop function if exists app.pode_gerir_foto(text, boolean);
drop function if exists app.pode_ver_foto(text);
drop function if exists app.validar_cadastro_foto();
drop function if exists app.foto_dono(text, text);

drop table if exists public.birthday_greetings;
drop table if exists public.birthday_popup_views;

delete from public.app_config where chave = 'birthdaySettings';

alter table public.app_config drop constraint if exists app_config_chave_check;
alter table public.app_config add constraint app_config_chave_check
  check (chave in ('clinicSettings','whatsappSettings','pilatesSettings','permissions','contractSettings'));

-- salvar_config como estava depois de 20261019000000_contratos_opcoes.sql
create or replace function public.salvar_config(p_chave text, p_valor jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if p_chave not in ('clinicSettings','whatsappSettings','pilatesSettings','permissions','contractSettings') then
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
  elsif not app.has_perm('configuracoes', 'editar') then
    raise exception 'Seu perfil não pode alterar configurações.' using errcode = '42501';
  end if;

  insert into public.app_config (chave, valor, updated_by)
  values (p_chave, p_valor, auth.uid())
  on conflict (chave) do update set valor = excluded.valor, updated_at = now(), updated_by = auth.uid();
  return p_valor;
end $$;

drop function if exists app.validar_config_aniversario(jsonb);
drop function if exists app.config_aniversario();
drop function if exists app.config_aniversario_padrao();
drop function if exists app.plano_ativo_nome(text);
drop function if exists app.cliente_ativo(jsonb);
drop function if exists app.aniversario_em(date, int, text);
drop function if exists app.data_nascimento(text);
drop function if exists app.sem_acento(text);

drop index if exists public.student_plans_cliente_idx;

commit;
