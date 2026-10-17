// Teste de ponta a ponta contra o projeto Supabase de verdade.
// Cria funcionários e registros temporários (prefixo "teste-e2e"), age como
// o navegador (chave pública + login) e confere as regras de segurança.
// Apaga tudo o que criou no final, mesmo se algum teste falhar.
//
//   npm run test:supabase
import { createClient } from '@supabase/supabase-js';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
for (const linha of (existsSync(join(raiz, '.env')) ? readFileSync(join(raiz, '.env'), 'utf8') : '').split(/\r?\n/)) {
  const m = linha.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}
const { SUPABASE_URL: URL_, SUPABASE_PUBLISHABLE_KEY: PUB, SUPABASE_SECRET_KEY: SEC } = process.env;
const DOMINIO = process.env.LOGIN_EMAIL_DOMAIN || 'login.arabesk.app';
const op = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(URL_, SEC, op);

let ok = 0, falhas = 0;
const confere = (c, nome, extra) => {
  if (c) { ok++; console.log('  ✓', nome); }
  else { falhas++; console.log('  ✗', nome, extra !== undefined ? '→ ' + JSON.stringify(extra) : ''); }
};

const P = 'teste-e2e-';
const SENHA = 'TesteE2e' + Math.random().toString(36).slice(2, 8) + '9A';
const perfis = { admin: 'Administrador', recep: 'Recepção', prof: 'Profissional de Saúde', fin: 'Financeiro' };
const cpfs = { admin: '99999999901', recep: '99999999902', prof: '99999999903', fin: '99999999904' };
const authIds = [];

async function limpar() {
  for (const t of ['checkins', 'timeline', 'student_plans', 'appointments', 'client_assessments', 'ledger', 'rooms', 'services', 'clients'])
    await admin.from(t).delete().like('id', P + '%');
  await admin.from('checkins').delete().like('data->>clientId', P + '%');
  await admin.from('timeline').delete().like('data->>clientId', P + '%');
  await admin.from('staff').delete().like('id', P + '%');
  for (const id of authIds) await admin.auth.admin.deleteUser(id);
}

async function entrar(quem) {
  const c = createClient(URL_, PUB, op);
  const { error } = await c.auth.signInWithPassword({ email: `${cpfs[quem]}@${DOMINIO}`, password: SENHA });
  if (error) throw new Error(`login ${quem}: ${error.message}`);
  return c;
}

try {
  console.log('— Preparação');
  const { error: e0 } = await admin.from('staff').select('id').limit(1);
  if (e0) throw new Error('Esquema não aplicado no Supabase: ' + e0.message);
  for (const [quem, role] of Object.entries(perfis)) {
    const { data: u, error } = await admin.auth.admin.createUser({ email: `${cpfs[quem]}@${DOMINIO}`, password: SENHA, email_confirm: true });
    if (error) throw new Error('criar usuário: ' + error.message);
    authIds.push(u.user.id);
    const { error: e2 } = await admin.from('staff').insert({ id: P + quem, auth_user_id: u.user.id, cpf: cpfs[quem], role, active: true, data: { name: 'E2E ' + role } });
    if (e2) throw new Error('criar staff: ' + e2.message);
  }
  console.log('  usuários temporários criados');

  const anon = createClient(URL_, PUB, op);
  const recep = await entrar('recep'), prof = await entrar('prof'), fin = await entrar('fin'), adm = await entrar('admin');

  console.log('\n— Sem login');
  let r = await anon.from('clients').select('id').limit(1);
  confere((r.data || []).length === 0, 'chave pública sem login não lê clientes', r.error?.message);
  r = await anon.rpc('estado_inicial');
  confere(r.data?.temFuncionarios === true, 'estado_inicial responde');
  r = await anon.auth.signInWithPassword({ email: `${cpfs.recep}@${DOMINIO}`, password: 'errada123A' });
  confere(!!r.error, 'senha errada é recusada');

  console.log('\n— Escalada de privilégio');
  r = await recep.from('staff').update({ role: 'Administrador' }).eq('id', P + 'recep').select('id');
  confere(!!r.error || (r.data || []).length === 0, 'recepção não vira administradora pela API');
  r = await recep.rpc('salvar_config', { p_chave: 'permissions', p_valor: {} });
  confere(!!r.error, 'recepção não altera permissões');
  r = await recep.rpc('registrar_primeiro_admin', { p_auth_user: authIds[0], p_id: 'x', p_cpf: '00000000000', p_data: {} });
  confere(!!r.error, 'registrar_primeiro_admin bloqueado para usuários');

  console.log('\n— Permissões por perfil');
  r = await recep.from('clients').insert({ id: P + 'c1', data: { name: 'Cliente E2E', allergies: 'Dipirona' } });
  confere(!r.error, 'recepção cria cliente', r.error?.message);
  r = await prof.from('clients').insert({ id: P + 'c2', data: { name: 'X' } });
  confere(!!r.error, 'profissional não cria cliente');
  r = await fin.from('ledger').insert({ id: P + 'l1', data: { value: 10, type: 'entrada', date: '2026-10-01' } });
  confere(!r.error, 'financeiro lança no caixa', r.error?.message);
  r = await recep.from('ledger').select('id').like('id', P + '%');
  confere(!r.error && r.data.length === 0, 'recepção não enxerga o caixa');

  console.log('\n— Agenda e check-in');
  await adm.from('rooms').insert({ id: P + 'r1', data: { name: 'Sala E2E' } });
  await adm.from('services').insert({ id: P + 's1', data: { name: 'Fisio E2E', type: 'servico', duration: 60, price: 100 } });
  const ag = (id, extra) => ({ id: P + id, data: { date: '2031-01-15', start: '08:00', duration: 60, clientId: P + 'c1', staffId: P + 'prof', roomId: P + 'r1', serviceId: P + 's1', status: 'agendado', ...extra } });
  r = await recep.from('appointments').insert(ag('a1'));
  confere(!r.error, 'recepção marca atendimento', r.error?.message);
  r = await recep.from('appointments').insert(ag('a2', { start: '08:30', clientId: P + 'outro', roomId: 'x' }));
  confere(r.error?.code === '23P01', 'servidor bloqueia conflito de profissional', r.error?.message);
  r = await adm.from('student_plans').insert({ id: P + 'p1', data: { clientId: P + 'c1', aulasContratadas: 8, aulasUtilizadas: 50 } });
  r = await recep.rpc('registrar_checkin', { dados: { clientId: P + 'c1', planoAlunoId: P + 'p1', data: '2031-01-15', hora: '08:00', situacao: 'presente' } });
  confere(r.data?.sucesso && r.data.plano.aulasUtilizadas === 1, 'check-in desconta 1 aula (saldo calculado no servidor)', r.error?.message || r.data);
  r = await recep.rpc('registrar_checkin', { dados: { clientId: P + 'c1', planoAlunoId: P + 'p1', data: '2031-01-15', hora: '08:00', situacao: 'presente' } });
  confere(r.data?.sucesso === false, 'check-in duplicado recusado');
  r = await recep.from('checkins').insert({ id: P + 'ck', data: { planoAlunoId: P + 'p1', consumiuAula: true } });
  confere(!!r.error, 'check-in não entra direto na tabela');

  console.log('\n— Anexos');
  const arq = new Blob(['%PDF-1.4 teste'], { type: 'application/pdf' });
  r = await recep.storage.from('anexos').upload(`${P}c1/teste.pdf`, arq);
  confere(!r.error, 'recepção anexa PDF ao cliente', r.error?.message);
  r = await anon.storage.from('anexos').createSignedUrl(`${P}c1/teste.pdf`, 60);
  confere(!!r.error, 'sem login não gera link do anexo');
  r = await recep.storage.from('anexos').createSignedUrl(`${P}c1/teste.pdf`, 60);
  confere(!!r.data?.signedUrl, 'com login gera link assinado');
  await admin.storage.from('anexos').remove([`${P}c1/teste.pdf`]);

  console.log('\n— Desativar acesso');
  await admin.from('staff').update({ active: false }).eq('id', P + 'prof');
  r = await prof.from('clients').select('id').like('id', P + '%');
  confere(!r.error && r.data.length === 0, 'funcionário desativado perde acesso na hora, mesmo com sessão aberta');
} catch (e) {
  falhas++;
  console.log('\n✗ ' + e.message);
} finally {
  await limpar();
  console.log('\n(dados temporários removidos)');
}
console.log(`\n${ok} ok, ${falhas} falha(s)`);
process.exit(falhas ? 1 : 0);
