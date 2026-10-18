// Acesso do aluno ao Portal do Aluno, pela ficha do cliente no CRM:
//  * gerar_codigo  código de uso único (24 h) para o primeiro acesso ou para
//                  criar senha nova. Aparece só nesta resposta; o banco guarda
//                  apenas o hash. A recepção entrega ao aluno pessoalmente.
//  * suspender     o portal deixa de responder na hora (banco) e o login é
//                  bloqueado no Auth.
//  * reativar      desfaz a suspensão.
// As regras (permissão, CPF, nascimento, cadastro ativo, auditoria) ficam no
// banco, em aluno_acesso_alterar, chamada como o próprio funcionário.
import { handler, chamador, clienteAdmin, ErroHttp } from './_lib/comum.mjs';

const BLOQUEIO = '876000h'; // ~100 anos
const ACOES = ['gerar_codigo', 'suspender', 'reativar'];

export default handler(async (req, corpo) => {
  const eu = await chamador(req);
  await eu.exige('clientes', 'editar');
  if (!ACOES.includes(corpo.acao)) throw new ErroHttp(400, 'Ação desconhecida.');

  const { data, error } = await eu.comoUsuario.rpc('aluno_acesso_alterar', {
    p_client_id: String(corpo.clientId || ''), p_acao: corpo.acao
  });
  if (error) throw new ErroHttp(error.code === '42501' ? 403 : 400, error.message);

  if (corpo.acao !== 'gerar_codigo' && data?.authUserId) {
    const { error: e } = await clienteAdmin().auth.admin.updateUserById(data.authUserId, {
      ban_duration: corpo.acao === 'suspender' ? BLOQUEIO : 'none'
    });
    if (e && !/not found/i.test(e.message)) console.error('Falha ao ajustar o login do aluno', e.message);
  }
  return { sucesso: true, ...data, authUserId: undefined };
});

export const config = { path: '/api/acesso-aluno' };
