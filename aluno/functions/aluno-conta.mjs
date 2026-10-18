// Ações do aluno que precisam do servidor:
//  * contato   troca telefone/e-mail — confere a senha atual antes.
//  * contrato  link de 2 minutos para o PDF do contrato (ou a via assinada)
//              do próprio aluno, com o acesso registrado na trilha do contrato.
// O aluno é identificado só pelo token da sessão; o banco confere de novo.
import {
  handler, clienteAdmin, ErroHttp, alunoChamador, conferirSenha
} from '../../netlify/functions/_lib/comum.mjs';

async function contato(eu, admin, corpo) {
  if (!await conferirSenha(eu.user.email, corpo.senhaAtual)) throw new ErroHttp(400, 'Senha atual incorreta.');
  const { error } = await admin.rpc('aluno_contato_servidor', {
    p_auth_user: eu.user.id, p_telefone: String(corpo.telefone || ''), p_email: String(corpo.email || '')
  });
  if (error) throw new ErroHttp(error.code === '22023' ? 400 : 403, error.message);
  return { sucesso: true };
}

async function contrato(eu, admin, corpo) {
  const tipo = corpo.tipo === 'via' ? 'via' : 'contrato';
  const { data: caminho, error } = await admin.rpc('aluno_contrato_arquivo', {
    p_auth_user: eu.user.id, p_contrato: String(corpo.id || ''), p_tipo: tipo
  });
  if (error) throw new ErroHttp(error.code === '22023' ? 404 : 403, error.message);
  const { data, error: e2 } = await admin.storage.from('contratos').createSignedUrl(caminho, 120);
  if (e2) throw new ErroHttp(500, 'Não foi possível gerar o link do arquivo.');
  return { url: data.signedUrl };
}

export default handler(async (req, corpo) => {
  const eu = await alunoChamador(req);
  const admin = clienteAdmin();
  switch (corpo.acao) {
    case 'contato':  return contato(eu, admin, corpo);
    case 'contrato': return contrato(eu, admin, corpo);
    default: throw new ErroHttp(400, 'Ação desconhecida.');
  }
});

export const config = { path: '/api/aluno-conta' };
