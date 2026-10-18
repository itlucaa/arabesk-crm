-- =====================================================================
-- ARABESK CRM — Contratos: opções da contratação
-- ---------------------------------------------------------------------
-- Nova configuração "contractSettings" em app_config, que SÓ o
-- Administrador altera (mesmo que a matriz dê "configuracoes: editar" a
-- outro perfil):
--   assinaturaManual       contrato assinado à mão após a impressão
--   exigirViaDigitalizada  só conclui com a via assinada digitalizada anexada
--   gerarParcelasReceber   ao concluir, cria as parcelas em Contas a Receber, mês a mês
--   envioCopia             mostra "Enviar cópia" no contrato assinado
-- Valores iniciais = decisões da clínica em 17/10/2026.
-- Só acrescenta: a restrição de chaves de app_config ganha um valor e
-- salvar_config ganha um ramo; o comportamento das chaves existentes
-- não muda. Desfazer: supabase/rollback/20261019000000_contratos_opcoes.down.sql
-- =====================================================================

alter table public.app_config drop constraint if exists app_config_chave_check;
alter table public.app_config add constraint app_config_chave_check
  check (chave in ('clinicSettings','whatsappSettings','pilatesSettings','permissions','contractSettings'));

-- Valida e normaliza as opções: só chaves conhecidas, só booleanos.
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
  -- Sem provedor de assinatura eletrônica contratado, a manuscrita é a
  -- única modalidade: desligá-la deixaria o contrato sem forma de aceite.
  if (p ->> 'assinaturaManual')::boolean is not true then
    raise exception 'A assinatura manuscrita após a impressão é a única modalidade disponível e não pode ser desligada.'
      using errcode = '22023';
  end if;
  return p;
end $$;
revoke all on function app.validar_opcoes_contrato(jsonb) from public, anon;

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

insert into public.app_config (chave, valor)
values ('contractSettings', '{"assinaturaManual":true,"exigirViaDigitalizada":true,"gerarParcelasReceber":true,"envioCopia":false}')
on conflict (chave) do nothing;
