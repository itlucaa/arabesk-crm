// Ciclo de vida dos funcionários: criar, atualizar (inclusive senha,
// perfil e acesso) e excluir. Ninguém escreve na tabela staff pelo
// navegador; tudo passa por aqui, com estas regras:
//  * Só o administrador cria, edita ou exclui outro administrador.
//  * Não dá para remover nem rebaixar o último administrador ativo.
//  * Ninguém exclui a si mesmo.
//  * Desativar bloqueia o login na hora (ban no Auth + RLS por "active").
//  * Foto: o navegador envia o arquivo ao bucket privado "fotos" (o RLS do
//    Storage confere a permissão) e aqui grava só o caminho. A foto antiga
//    é apagada ao trocar ou remover, e a atual ao excluir o funcionário.
import {
  handler, chamador, clienteAdmin, ErroHttp, PERFIS, validarCpf, validarSenha,
  emailDoCpf, limparDadosStaff, staffParaObjeto, novoId, apagarFoto
} from './_lib/comum.mjs';

const BLOQUEIO = '876000h'; // ~100 anos

async function outrosAdminsAtivos(admin, excetoId) {
  const { count, error } = await admin.from('staff').select('id', { count: 'exact', head: true })
    .eq('role', 'Administrador').eq('active', true).neq('id', excetoId);
  if (error) throw new ErroHttp(500, 'Falha ao consultar administradores.');
  return count || 0;
}

async function cpfEmUso(admin, cpf, excetoId) {
  let q = admin.from('staff').select('id').eq('cpf', cpf);
  if (excetoId) q = q.neq('id', excetoId);
  const { data, error } = await q;
  if (error) throw new ErroHttp(500, 'Falha ao consultar CPF.');
  return data.length > 0;
}

async function criar(eu, admin, corpo) {
  await eu.exige('funcionarios', 'criar');
  const r = corpo.registro || {};
  const role = PERFIS.includes(r.role) ? r.role : null;
  if (!role) throw new ErroHttp(400, 'Perfil de acesso inválido.');
  if (role === 'Administrador') eu.exigeAdmin();

  const cpf = validarCpf(r.cpf);
  if (await cpfEmUso(admin, cpf)) throw new ErroHttp(409, 'Já existe funcionário com este CPF.');
  const senha = validarSenha(corpo.senha);
  const id = novoId();
  // A foto só entra depois que o cadastro existe (a pasta é o id).
  const dados = limparDadosStaff({ ...r, foto: undefined }, id);

  const { data: criado, error } = await admin.auth.admin.createUser({
    email: emailDoCpf(cpf), password: senha, email_confirm: true, app_metadata: { staff_id: id }
  });
  if (error) throw new ErroHttp(400, 'Não foi possível criar o acesso: ' + error.message);

  const { data: linha, error: e2 } = await admin.from('staff')
    .insert({ id, auth_user_id: criado.user.id, cpf, role, active: true, data: dados })
    .select().single();
  if (e2) {
    await admin.auth.admin.deleteUser(criado.user.id);
    throw new ErroHttp(400, 'Não foi possível salvar o funcionário: ' + e2.message);
  }
  return { sucesso: true, funcionario: staffParaObjeto(linha) };
}

async function carregarAlvo(admin, id) {
  const { data, error } = await admin.from('staff').select('*').eq('id', String(id || '')).maybeSingle();
  if (error) throw new ErroHttp(500, 'Falha ao carregar o funcionário.');
  if (!data) throw new ErroHttp(404, 'Funcionário não encontrado.');
  return data;
}

async function atualizar(eu, admin, corpo) {
  await eu.exige('funcionarios', 'editar');
  const alvo = await carregarAlvo(admin, corpo.id);
  const r = corpo.registro || {};

  const role = r.role === undefined ? alvo.role : (PERFIS.includes(r.role) ? r.role : null);
  if (!role) throw new ErroHttp(400, 'Perfil de acesso inválido.');
  const active = r.active === undefined ? alvo.active : r.active === true;

  if (alvo.role === 'Administrador' || role === 'Administrador') eu.exigeAdmin();
  if (alvo.role === 'Administrador' && alvo.active && (role !== 'Administrador' || !active)
      && await outrosAdminsAtivos(admin, alvo.id) === 0) {
    throw new ErroHttp(409, 'Este é o único administrador ativo. Cadastre outro antes de rebaixá-lo ou desativá-lo.');
  }
  if (alvo.id === eu.staff.id && !active) throw new ErroHttp(409, 'Você não pode desativar o próprio acesso.');

  const cpf = r.cpf === undefined ? alvo.cpf : validarCpf(r.cpf);
  if (cpf !== alvo.cpf && await cpfEmUso(admin, cpf, alvo.id)) {
    throw new ErroHttp(409, 'Já existe funcionário com este CPF.');
  }
  const senha = corpo.senha ? validarSenha(corpo.senha) : null;
  const dados = { ...(alvo.data || {}), ...limparDadosStaff({ ...(alvo.data || {}), ...r }, alvo.id) };

  if (alvo.auth_user_id) {
    const mudancas = {};
    if (cpf !== alvo.cpf) mudancas.email = emailDoCpf(cpf);
    if (senha) mudancas.password = senha;
    if (active !== alvo.active) mudancas.ban_duration = active ? 'none' : BLOQUEIO;
    if (Object.keys(mudancas).length) {
      if (mudancas.email) mudancas.email_confirm = true;
      const { error } = await admin.auth.admin.updateUserById(alvo.auth_user_id, mudancas);
      if (error) throw new ErroHttp(400, 'Não foi possível atualizar o acesso: ' + error.message);
    }
  } else if (senha) {
    // Funcionário importado da planilha ainda sem login: cria agora.
    const { data: criado, error } = await admin.auth.admin.createUser({
      email: emailDoCpf(cpf), password: senha, email_confirm: true, app_metadata: { staff_id: alvo.id }
    });
    if (error) throw new ErroHttp(400, 'Não foi possível criar o acesso: ' + error.message);
    alvo.auth_user_id = criado.user.id;
  }

  const { data: linha, error } = await admin.from('staff')
    .update({ cpf, role, active, data: dados, auth_user_id: alvo.auth_user_id })
    .eq('id', alvo.id).select().single();
  if (error) throw new ErroHttp(400, 'Não foi possível salvar: ' + error.message);
  const fotoAntiga = alvo.data?.foto || '';
  if (fotoAntiga && fotoAntiga !== (dados.foto || '')) await apagarFoto(admin, fotoAntiga);
  return { sucesso: true, funcionario: staffParaObjeto(linha) };
}

async function excluir(eu, admin, corpo) {
  await eu.exige('funcionarios', 'excluir');
  const alvo = await carregarAlvo(admin, corpo.id);
  if (alvo.id === eu.staff.id) throw new ErroHttp(409, 'Você não pode excluir o próprio cadastro.');
  if (alvo.role === 'Administrador') {
    eu.exigeAdmin();
    if (await outrosAdminsAtivos(admin, alvo.id) === 0) throw new ErroHttp(409, 'Não é possível excluir o último administrador.');
  }
  const { count, error: e0 } = await admin.from('appointments')
    .select('id', { count: 'exact', head: true }).eq('data->>staffId', alvo.id);
  if (e0) throw new ErroHttp(500, 'Falha ao verificar agendamentos.');
  if (count) throw new ErroHttp(409, 'Este profissional possui agendamentos vinculados. Transfira ou exclua esses agendamentos antes, ou apenas desative o acesso.');

  const { error } = await admin.from('staff').delete().eq('id', alvo.id);
  if (error) throw new ErroHttp(400, 'Não foi possível excluir: ' + error.message);
  if (alvo.auth_user_id) await admin.auth.admin.deleteUser(alvo.auth_user_id);
  await apagarFoto(admin, alvo.data?.foto);
  return { sucesso: true };
}

export default handler(async (req, corpo) => {
  const eu = await chamador(req);
  const admin = clienteAdmin();
  switch (corpo.acao) {
    case 'criar':     return criar(eu, admin, corpo);
    case 'atualizar': return atualizar(eu, admin, corpo);
    case 'excluir':   return excluir(eu, admin, corpo);
    default: throw new ErroHttp(400, 'Ação desconhecida.');
  }
});

export const config = { path: '/api/funcionarios' };
