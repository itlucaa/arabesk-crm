// Suspende ou redefine o acesso do aluno ao app.
// Se o aluno já tem login próprio no Supabase Auth (campo alunoAuthId do
// cadastro), redefinir apaga esse login — ele refaz o primeiro acesso — e
// suspender bloqueia o login imediatamente.
import { handler, chamador, clienteAdmin, ErroHttp } from './_lib/comum.mjs';

const BLOQUEIO = '876000h';

export default handler(async (req, corpo) => {
  const eu = await chamador(req);
  await eu.exige('clientes', 'editar');
  const admin = clienteAdmin();
  const bloquear = corpo.bloquear === true;

  const { data: cli, error } = await admin.from('clients').select('id, data')
    .eq('id', String(corpo.clientId || '')).maybeSingle();
  if (error) throw new ErroHttp(500, 'Falha ao carregar o cliente.');
  if (!cli) throw new ErroHttp(404, 'Cliente não encontrado.');

  const dados = { ...(cli.data || {}) };
  const authId = dados.alunoAuthId;

  if (authId) {
    if (bloquear) {
      const { error: e } = await admin.auth.admin.updateUserById(authId, { ban_duration: BLOQUEIO });
      if (e && !/not found/i.test(e.message)) throw new ErroHttp(400, 'Não foi possível suspender: ' + e.message);
    } else {
      const { error: e } = await admin.auth.admin.deleteUser(authId);
      if (e && !/not found/i.test(e.message)) throw new ErroHttp(400, 'Não foi possível redefinir: ' + e.message);
      delete dados.alunoAuthId;
    }
  }
  dados.acessoAluno = bloquear ? 'bloqueado' : '';

  const { error: e2 } = await admin.from('clients').update({ data: dados }).eq('id', cli.id);
  if (e2) throw new ErroHttp(400, 'Não foi possível salvar: ' + e2.message);
  return { sucesso: true, acessoAluno: dados.acessoAluno };
});

export const config = { path: '/api/acesso-aluno' };
