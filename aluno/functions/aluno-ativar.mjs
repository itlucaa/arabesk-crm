// Primeiro acesso e nova senha do Portal do Aluno.
// O aluno informa CPF, dia e mês de nascimento (DDMM), o código de uso único
// recebido na recepção e a senha que quer usar. Quem decide é o banco
// (aluno_ativacao_validar): limite de tentativas por CPF e por IP, e a mesma
// resposta para qualquer dado errado — não revela se o CPF tem cadastro.
// O DDMM sozinho nunca dá acesso.
import {
  handler, clienteAdmin, ErroHttp, validarSenha, emailDoAluno, hashIp, somenteDigitos
} from '../../netlify/functions/_lib/comum.mjs';

const RECUSA = 'Não foi possível confirmar seus dados. Confira o CPF, a data de nascimento e o código ou procure a recepção da Arabesk.';

export default handler(async (req, corpo, context) => {
  const cpf = somenteDigitos(corpo.cpf);
  const ddmm = somenteDigitos(corpo.ddmm);
  const codigo = String(corpo.codigo || '').trim().toUpperCase();
  const senha = validarSenha(corpo.senha);
  if (cpf.length !== 11 || ddmm.length !== 4 || codigo.length < 6) throw new ErroHttp(400, RECUSA);

  const admin = clienteAdmin();
  const { data: v, error } = await admin.rpc('aluno_ativacao_validar', {
    p_cpf: cpf, p_ddmm: ddmm, p_codigo: codigo, p_ip_hash: await hashIp(req, context)
  });
  if (error) throw new ErroHttp(500, 'Serviço indisponível. Tente novamente em instantes.');
  if (!v?.ok) {
    if (v?.motivo === 'limite') throw new ErroHttp(429, 'Muitas tentativas. Aguarde 15 minutos e tente de novo.');
    if (v?.motivo === 'portal_desativado') throw new ErroHttp(403, 'O portal está temporariamente indisponível. Fale com a recepção.');
    throw new ErroHttp(400, RECUSA);
  }

  const email = emailDoAluno(cpf);
  let userId = v.authUserId;
  let criado = false;
  if (userId) {
    // Nova senha (e e-mail técnico atualizado, se o CPF foi corrigido no CRM).
    const { error: e } = await admin.auth.admin.updateUserById(userId, {
      password: senha, email, email_confirm: true, ban_duration: 'none'
    });
    if (e) throw new ErroHttp(400, 'Não foi possível definir a senha. Procure a recepção.');
  } else {
    const { data: u, error: e } = await admin.auth.admin.createUser({
      email, password: senha, email_confirm: true, app_metadata: { tipo: 'aluno', client_id: v.clientId }
    });
    if (e) throw new ErroHttp(400, 'Não foi possível criar o acesso. Procure a recepção.');
    userId = u.user.id;
    criado = true;
  }

  const { data: ok, error: e2 } = await admin.rpc('aluno_ativacao_concluir', { p_client_id: v.clientId, p_auth_user: userId });
  if (e2 || ok !== true) {
    // Código já usado em paralelo: desfaz o login recém-criado.
    if (criado) await admin.auth.admin.deleteUser(userId);
    throw new ErroHttp(400, RECUSA);
  }
  return { sucesso: true, email };
});

export const config = { path: '/api/aluno-ativar' };
