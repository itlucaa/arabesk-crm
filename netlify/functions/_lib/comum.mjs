// Utilidades compartilhadas pelas funções do servidor.
// A chave secreta do Supabase só existe aqui — nunca vai para o navegador.
import { createClient } from '@supabase/supabase-js';

export const PERFIS = ['Administrador', 'Recepção', 'Financeiro', 'Profissional de Saúde'];

function variavel(nome) {
  const v = process.env[nome];
  if (!v) throw new ErroHttp(500, `Servidor sem a variável ${nome} configurada.`);
  return v;
}

export class ErroHttp extends Error {
  constructor(status, mensagem) { super(mensagem); this.status = status; }
}

export function resposta(status, corpo) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

/* Embrulha o handler: só POST, corpo JSON pequeno, erros padronizados.
   Não há CORS: as funções só atendem o próprio site.
   opcoes.limite: tamanho máximo do corpo em caracteres (padrão 20 mil). */
export function handler(fn, opcoes = {}) {
  const limite = opcoes.limite || 20000;
  return async (req, context) => {
    try {
      if (req.method !== 'POST') throw new ErroHttp(405, 'Método não permitido.');
      const texto = await req.text();
      if (texto.length > limite) throw new ErroHttp(413, 'Requisição grande demais.');
      let corpo;
      try { corpo = JSON.parse(texto || '{}'); } catch { throw new ErroHttp(400, 'JSON inválido.'); }
      if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) throw new ErroHttp(400, 'Corpo inválido.');
      return resposta(200, await fn(req, corpo, context));
    } catch (e) {
      if (e instanceof ErroHttp) return resposta(e.status, { erro: e.message });
      console.error(e);
      return resposta(500, { erro: 'Erro interno no servidor.' });
    }
  };
}

const opcoesSemSessao = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

export function clienteAdmin() {
  return createClient(variavel('SUPABASE_URL'), variavel('SUPABASE_SECRET_KEY'), opcoesSemSessao);
}

/* Identifica quem chamou pelo token do Supabase Auth e devolve também
   um cliente que age COMO esse usuário (sujeito ao RLS). */
export async function chamador(req) {
  const m = (req.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i);
  if (!m) throw new ErroHttp(401, 'Sessão ausente. Entre novamente.');
  const token = m[1];

  const comoUsuario = createClient(variavel('SUPABASE_URL'), variavel('SUPABASE_PUBLISHABLE_KEY'), {
    ...opcoesSemSessao,
    global: { headers: { Authorization: `Bearer ${token}` } }
  });
  const { data, error } = await comoUsuario.auth.getUser(token);
  if (error || !data?.user) throw new ErroHttp(401, 'Sessão expirada. Entre novamente.');

  const { data: staff, error: e2 } = await comoUsuario
    .from('staff').select('id, role, active, cpf').eq('auth_user_id', data.user.id).maybeSingle();
  if (e2) throw new ErroHttp(500, 'Não foi possível identificar o usuário.');
  if (!staff || !staff.active) throw new ErroHttp(403, 'Usuário sem acesso ao sistema.');

  return {
    user: data.user, staff, comoUsuario,
    async exige(tela, acao) {
      const { data: ok, error } = await comoUsuario.rpc('tenho_permissao', { p_tela: tela, p_acao: acao });
      if (error) throw new ErroHttp(500, 'Falha ao verificar permissão.');
      if (!ok) throw new ErroHttp(403, 'Seu perfil não tem permissão para esta ação.');
    },
    exigeAdmin() {
      if (staff.role !== 'Administrador') throw new ErroHttp(403, 'Apenas o administrador pode fazer isto.');
    }
  };
}

export const somenteDigitos = v => String(v ?? '').replace(/\D/g, '');

export function emailDoCpf(cpf) {
  const dominio = process.env.LOGIN_EMAIL_DOMAIN || 'login.arabesk.app';
  return `${somenteDigitos(cpf)}@${dominio}`;
}

/* Login técnico do aluno no portal: separado do login da equipe, então um
   funcionário que também é aluno tem dois acessos independentes. */
export function emailDoAluno(cpf) {
  const dominio = process.env.LOGIN_EMAIL_DOMAIN || 'login.arabesk.app';
  return `${somenteDigitos(cpf)}@aluno.${dominio}`;
}

/* IP de quem chamou, só como hash (limite de tentativas sem guardar IP). */
export async function hashIp(req, context) {
  const ip = context?.ip || req.headers.get('x-nf-client-connection-ip') ||
    (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'desconhecido';
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('ip|' + ip));
  return Buffer.from(bytes).toString('hex');
}

/* Aluno logado no portal (token do Supabase Auth) e com acesso valendo. */
export async function alunoChamador(req) {
  const m = (req.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i);
  if (!m) throw new ErroHttp(401, 'Sessão ausente. Entre novamente.');
  const comoUsuario = createClient(variavel('SUPABASE_URL'), variavel('SUPABASE_PUBLISHABLE_KEY'), {
    ...opcoesSemSessao, global: { headers: { Authorization: `Bearer ${m[1]}` } }
  });
  const { data, error } = await comoUsuario.auth.getUser(m[1]);
  if (error || !data?.user) throw new ErroHttp(401, 'Sessão expirada. Entre novamente.');
  const { data: sessao, error: e2 } = await comoUsuario.rpc('aluno_sessao');
  if (e2) throw new ErroHttp(500, 'Não foi possível confirmar seu acesso.');
  if (!sessao?.ok) throw new ErroHttp(403, 'Seu acesso ao portal está indisponível. Fale com a recepção da Arabesk.');
  return { user: data.user, comoUsuario };
}

/* Confere a senha atual do aluno sem criar sessão no servidor. */
export async function conferirSenha(email, senha) {
  const anon = createClient(variavel('SUPABASE_URL'), variavel('SUPABASE_PUBLISHABLE_KEY'), opcoesSemSessao);
  const { error } = await anon.auth.signInWithPassword({ email, password: String(senha || '') });
  return !error;
}

export function validarCpf(cpf) {
  const d = somenteDigitos(cpf);
  if (d.length !== 11) throw new ErroHttp(400, 'CPF deve ter 11 dígitos.');
  return d;
}

export function validarSenha(senha) {
  const s = String(senha ?? '');
  const erros = [];
  if (s.length < 8) erros.push('ao menos 8 caracteres');
  if (s.length > 72) erros.push('no máximo 72 caracteres');
  if (!/[A-Z]/.test(s)) erros.push('uma letra maiúscula');
  if (!/[a-z]/.test(s)) erros.push('uma letra minúscula');
  if (!/[0-9]/.test(s)) erros.push('um número');
  if (erros.length) throw new ErroHttp(400, 'A senha precisa de: ' + erros.join(', ') + '.');
  return s;
}

/* Campos livres do cadastro de funcionário. Só passam strings curtas e
   nada de campos de controle (role, cpf, active, senha) — esses têm
   regra própria. */
const CAMPOS_STAFF = ['name','rg','specialty','council','councilNumber','pix','phone','color','vinculo','birth','foto'];

export const BUCKET_FOTOS = 'fotos';

/* Mesmo formato que o banco aceita (app.foto_dono): a foto do funcionário
   só pode estar na pasta dele. */
export function caminhoFotoValido(caminho, id) {
  const prefixo = `funcionarios/${id}/`;
  return typeof caminho === 'string' && caminho.startsWith(prefixo) &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$/.test(caminho.slice(prefixo.length));
}

function dataNascimentoValida(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCDate() === +m[3] && +m[1] >= 1900 && d <= new Date();
}

export function limparDadosStaff(registro, id) {
  const out = {};
  for (const k of CAMPOS_STAFF) {
    if (registro?.[k] === undefined || registro[k] === null) continue;
    out[k] = String(registro[k]).trim().slice(0, 200);
  }
  if (out.color && !/^#[0-9a-fA-F]{6}$/.test(out.color)) delete out.color;
  if (!out.name) throw new ErroHttp(400, 'Informe o nome do funcionário.');
  if (out.birth && !dataNascimentoValida(out.birth)) throw new ErroHttp(400, 'Data de nascimento inválida.');
  if (out.foto && !caminhoFotoValido(out.foto, id)) throw new ErroHttp(400, 'A foto enviada não pertence a este funcionário.');
  return out;
}

/* Apaga o arquivo da foto sem derrubar a operação principal: o cadastro
   já foi gravado; um arquivo órfão não expõe nada (o bucket é privado). */
export async function apagarFoto(admin, caminho) {
  if (!caminho) return;
  const { error } = await admin.storage.from(BUCKET_FOTOS).remove([caminho]);
  if (error) console.error('Falha ao apagar foto', caminho, error.message);
}

export function staffParaObjeto(linha) {
  return { ...(linha.data || {}), id: linha.id, cpf: linha.cpf, role: linha.role, active: linha.active };
}

export function novoId() {
  return crypto.randomUUID().replace(/-/g, '');
}
