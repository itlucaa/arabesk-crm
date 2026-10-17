// Cria o primeiro administrador. Só funciona enquanto o banco não tiver
// nenhum funcionário — a checagem final é feita dentro do banco, com lock,
// para que duas pessoas abrindo o sistema ao mesmo tempo não criem dois.
import {
  handler, clienteAdmin, ErroHttp, validarCpf, validarSenha,
  emailDoCpf, limparDadosStaff, novoId
} from './_lib/comum.mjs';

export default handler(async (_req, corpo) => {
  const admin = clienteAdmin();

  const { data: estado, error: e0 } = await admin.rpc('estado_inicial');
  if (e0) throw new ErroHttp(500, 'Banco indisponível ou migração não aplicada.');
  if (estado?.temFuncionarios) throw new ErroHttp(409, 'O sistema já tem administrador. Use a tela de login.');

  const cpf = validarCpf(corpo.cpf);
  const senha = validarSenha(corpo.senha);
  const dados = limparDadosStaff({ name: corpo.nome, color: '#1BAE8C' });
  const id = novoId();

  const { data: criado, error: e1 } = await admin.auth.admin.createUser({
    email: emailDoCpf(cpf), password: senha, email_confirm: true,
    app_metadata: { staff_id: id }
  });
  if (e1) throw new ErroHttp(400, 'Não foi possível criar o acesso: ' + e1.message);

  const { error: e2 } = await admin.rpc('registrar_primeiro_admin', {
    p_auth_user: criado.user.id, p_id: id, p_cpf: cpf, p_data: dados
  });
  if (e2) {
    await admin.auth.admin.deleteUser(criado.user.id);
    throw new ErroHttp(409, 'Não foi possível registrar o administrador: ' + e2.message);
  }
  return { sucesso: true };
});

export const config = { path: '/api/primeiro-acesso' };
