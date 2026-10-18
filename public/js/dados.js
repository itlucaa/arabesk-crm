/* =========================================================
   ARABESK CRM — camada de dados (Supabase)
   ---------------------------------------------------------
   Fonte de verdade: Postgres no Supabase, protegido por RLS.
   Nada de dado clínico fica guardado no navegador: só a sessão
   de login (gerenciada pelo supabase-js).

   Este arquivo só declara funções e o cliente; quem as chama é
   o app.js, depois que todos os scripts carregaram.
   ========================================================= */

const ENV = window.ARABESK_ENV || {};
const CONFIG_OK = !!(ENV.SUPABASE_URL && ENV.SUPABASE_PUBLISHABLE_KEY && window.supabase);

const sb = CONFIG_OK
  ? window.supabase.createClient(ENV.SUPABASE_URL, ENV.SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false,
              storageKey: 'arabesk-auth' },
      realtime: { params: { eventsPerSecond: 10 } }
    })
  : null;

/* Chave usada no DB (JS) -> tabela no Postgres */
const TABLE_MAP = {
  staff: 'staff',
  clients: 'clients',
  appointments: 'appointments',
  rooms: 'rooms',
  services: 'services',
  ledger: 'ledger',
  paymentMethods: 'payment_methods',
  accounts: 'accounts',
  commissions: 'commissions',
  receivables: 'receivables',
  payables: 'payables',
  leads: 'leads',
  packages: 'packages',
  pilatesPlans: 'pilates_plans',
  pilatesClasses: 'pilates_classes',
  pilatesContracts: 'pilates_contracts',
  clientAssessments: 'client_assessments',
  studentPlans: 'student_plans',
  checkins: 'checkins',
  timeline: 'timeline'
};
const TABLE_MAP_INV = Object.fromEntries(Object.entries(TABLE_MAP).map(([k, v]) => [v, k]));

/* Chaves que guardam um OBJETO (configuração) em app_config */
const CONFIG_KEYS = ['clinicSettings', 'whatsappSettings', 'pilatesSettings', 'permissions', 'contractSettings', 'birthdaySettings',
  'studentPortalSettings'];

/* Tabelas que o navegador não grava direto: funcionários passam pela
   função do servidor e check-ins pela RPC registrar_checkin. */
const SOMENTE_LEITURA = new Set(['staff', 'checkins']);

let REMOTO_OK = false;
/* Última versão de cada tabela confirmada com o servidor. É contra ela
   que o save() calcula o que mudou: grava-se só o registro alterado,
   nunca a tabela inteira. */
let ULTIMO_SYNC_REMOTO = {};

const clonar = v => JSON.parse(JSON.stringify(v ?? null));

/* ---------- conversão linha <-> objeto ---------- */
function linhaParaObjeto(key, linha) {
  if (key === 'staff') {
    return { ...(linha.data || {}), id: linha.id, cpf: linha.cpf, role: linha.role, active: linha.active };
  }
  return { ...(linha.data || {}), id: linha.id };
}
function objetoParaLinha(obj) {
  const { id, ...data } = obj;
  return { id: String(id), data };
}

/* ---------- erros legíveis ---------- */
function traduzirErro(e) {
  if (!e) return 'Erro desconhecido.';
  const msg = String(e.message || e.error_description || e.erro || e);
  const code = e.code || '';
  /* Mensagens escritas por nós (funções do banco) passam como estão;
     as genéricas do Postgres viram uma frase que a recepção entende. */
  if (code === '42501') {
    return /Seu perfil|Apenas|não pode/.test(msg) ? msg : 'Seu perfil não tem permissão para esta alteração.';
  }
  if (/row-level security|permission denied/i.test(msg)) return 'Seu perfil não tem permissão para esta alteração.';
  if (code === '23P01' || code === '22023' || code === 'P0001') return msg;
  if (code === '23505') return 'Já existe um registro com esses dados.';
  if (code === '23503' || code === '23001') return 'Este registro está vinculado a outro (por exemplo, um contrato) e não pode ser excluído.';
  if (/Failed to fetch|NetworkError|Load failed|fetch failed/i.test(msg)) return 'Sem conexão com o servidor. Verifique a internet.';
  if (/JWT expired|invalid JWT/i.test(msg)) return 'Sua sessão expirou. Entre novamente.';
  return msg;
}

/* ---------- avisos visíveis ---------- */
function mostrarFalhaDeConexao(motivo) {
  document.getElementById('tela-carregando')?.classList.add('oculta');
  if (document.getElementById('tela-falha-conexao')) return;
  const tela = document.createElement('div');
  tela.id = 'tela-falha-conexao';
  tela.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;align-items:center;' +
    'justify-content:center;background:#0E1F1B;color:#fff;font-family:inherit;padding:24px;text-align:center';
  tela.innerHTML =
    '<div style="max-width:440px">' +
      '<div style="font-size:40px;margin-bottom:12px">⚠️</div>' +
      '<h2 style="margin:0 0 10px;font-size:20px">Sem conexão com o servidor</h2>' +
      '<p style="margin:0 0 6px;opacity:.85;line-height:1.5">O CRM não conseguiu carregar os dados. ' +
      'Nada foi alterado. Verifique a internet e tente de novo.</p>' +
      '<p style="margin:0 0 18px;opacity:.55;font-size:13px">Detalhe técnico: ' + escapeHtml(String(motivo || 'desconhecido')) + '</p>' +
      '<button onclick="location.reload()" style="background:#1BAE8C;color:#fff;border:0;' +
      'padding:11px 22px;border-radius:8px;font-size:15px;cursor:pointer">Tentar novamente</button>' +
    '</div>';
  document.body.appendChild(tela);
}

function avisarFalhaDeGravacao(key, resultado) {
  console.error('Falha ao salvar', key, resultado.erro);
  document.getElementById('aviso-gravacao')?.remove();
  const bloqueado = resultado.bloqueado === true;
  const div = document.createElement('div');
  div.id = 'aviso-gravacao';
  div.setAttribute('role', 'alert');
  div.style.cssText = 'position:fixed;bottom:20px;right:20px;z-index:99998;max-width:380px;' +
    'background:#C7594A;color:#fff;padding:14px 16px;border-radius:10px;font-size:14px;' +
    'line-height:1.45;box-shadow:0 6px 22px rgba(0,0,0,.28)';
  div.innerHTML =
    '<strong>' + (bloqueado ? 'Gravação bloqueada por segurança' : 'Não foi possível salvar') + '</strong><br>' +
    escapeHtml(String(resultado.erro || '')) +
    '<br><span style="opacity:.8;font-size:12px">A tela foi atualizada com o que está gravado no servidor.</span>' +
    '<button onclick="this.parentNode.remove()" style="margin-top:10px;display:block;background:rgba(255,255,255,.2);' +
    'border:0;color:#fff;padding:6px 12px;border-radius:6px;cursor:pointer">Entendi</button>';
  document.body.appendChild(div);
  setTimeout(() => document.getElementById('aviso-gravacao')?.remove(), 14000);
}

/* ---------- leitura ---------- */
/* O Supabase devolve no máximo 1000 linhas por requisição; sem paginar,
   a agenda "perderia" atendimentos em silêncio quando passasse disso. */
async function buscarTodos(tabela) {
  const passo = 1000, out = [];
  for (let de = 0; ; de += passo) {
    const { data, error } = await sb.from(tabela).select('*').order('id').range(de, de + passo - 1);
    if (error) throw error;
    out.push(...data);
    if (data.length < passo) break;
  }
  return out;
}

/* Valores padrão que versões antigas não gravavam. Aplicados também na
   foto do servidor, para não virarem uma "alteração" a ser regravada. */
function normalizarRegistros(key, lista) {
  if (key === 'appointments') {
    lista.forEach(a => { if (!('roomId' in a)) a.roomId = null; if (!a.status) a.status = 'agendado'; });
  }
  if (key === 'clients') lista.forEach(c => { if (c.cpf) c.cpf = String(c.cpf); });
}

function aplicarTabela(key, linhas) {
  const lista = linhas.map(l => linhaParaObjeto(key, l));
  normalizarRegistros(key, lista);
  DB[key] = lista;
  ULTIMO_SYNC_REMOTO[key] = clonar(lista);
}

function aplicarConfiguracoesCarregadas() {
  if (DB.clinicSettings) CLINIC_SETTINGS = { ...CLINIC_SETTINGS, ...DB.clinicSettings };
  if (DB.whatsappSettings) WHATSAPP_SETTINGS = { ...WHATSAPP_SETTINGS, ...DB.whatsappSettings };
  if (DB.pilatesSettings) PILATES_SETTINGS = { ...PILATES_SETTINGS, ...DB.pilatesSettings };
  if (!DB.permissions) DB.permissions = clonar(DEFAULT_PERMISSIONS);
}

/* Carrega tudo de uma vez. Devolve true se o app pode operar. */
async function loadAll() {
  try {
    const chaves = Object.keys(TABLE_MAP);
    const [resultados, cfg] = await Promise.all([
      Promise.all(chaves.map(k => buscarTodos(TABLE_MAP[k]))),
      sb.from('app_config').select('chave, valor')
    ]);
    if (cfg.error) throw cfg.error;
    chaves.forEach((k, i) => aplicarTabela(k, resultados[i]));
    CONFIG_KEYS.forEach(k => { DB[k] = null; });
    (cfg.data || []).forEach(c => { if (CONFIG_KEYS.includes(c.chave)) DB[c.chave] = c.valor; });
    aplicarConfiguracoesCarregadas();
    REMOTO_OK = true;
    return true;
  } catch (e) {
    REMOTO_OK = false;
    mostrarFalhaDeConexao(traduzirErro(e));
    return false;
  }
}

async function recarregarTabela(key) {
  try { aplicarTabela(key, await buscarTodos(TABLE_MAP[key])); }
  catch (e) { console.error('Falha ao recarregar', key, e); }
  agendarRerender();
}

/* ---------- escrita ---------- */
function assinaturaRegistro(r) { return JSON.stringify(r, Object.keys(r).sort()); }

function calcularDiferencas(anterior, atual) {
  const antes = new Map((anterior || []).map(r => [String(r.id), r]));
  const agora = new Map((atual || []).map(r => [String(r.id), r]));
  const criados = [], editados = [], excluidos = [];
  agora.forEach((r, id) => {
    const ant = antes.get(id);
    if (!ant) criados.push(r);
    else if (assinaturaRegistro(r) !== assinaturaRegistro(ant)) editados.push(r);
  });
  antes.forEach((r, id) => { if (!agora.has(id)) excluidos.push(r); });
  return { criados, editados, excluidos };
}

/* Uma fila por tabela: dois save() da mesma tabela nunca rodam
   entrelaçados (senão os dois enviariam a mesma criação). */
const FILA_SYNC_POR_TABELA = {};

async function salvarTabela(key, opcoes) {
  const anterior = FILA_SYNC_POR_TABELA[key] || Promise.resolve();
  const minhaVez = anterior.then(() => executarSalvarTabela(key, opcoes));
  FILA_SYNC_POR_TABELA[key] = minhaVez.catch(() => {});
  return minhaVez;
}

async function executarSalvarTabela(key, opcoes) {
  if (!REMOTO_OK) return { ok: false, erro: 'Sem conexão confirmada com o servidor.' };
  if (SOMENTE_LEITURA.has(key)) return { ok: true, erro: null };
  const tabela = TABLE_MAP[key];
  if (!tabela) return { ok: false, erro: 'Tabela desconhecida: ' + key };

  const anterior = ULTIMO_SYNC_REMOTO[key] || [];
  /* Foto tirada antes de qualquer await: o que vai para o servidor e o
     que fica marcado como "confirmado" são exatamente a mesma coisa. */
  const atual = clonar(DB[key] || []);
  const { criados, editados, excluidos } = calcularDiferencas(anterior, atual);
  if (!criados.length && !editados.length && !excluidos.length) return { ok: true, erro: null };

  /* Proteção contra apagar muita coisa por engano numa gravação
     automática (as ações do usuário excluem um registro por vez). */
  if (opcoes.automatico && anterior.length >= 5 && excluidos.length >= anterior.length * 0.4) {
    return { ok: false, bloqueado: true,
      erro: `Isso excluiria ${excluidos.length} de ${anterior.length} registro(s) de uma vez.` };
  }

  try {
    if (criados.length) {
      const { error } = await sb.from(tabela).insert(criados.map(objetoParaLinha));
      if (error) throw error;
    }
    for (const r of editados) {
      const { data, error } = await sb.from(tabela).update({ data: objetoParaLinha(r).data })
        .eq('id', String(r.id)).select('id');
      if (error) throw error;
      /* Com RLS, update sem permissão não dá erro: só não altera nada. */
      if (!data.length) throw { code: '42501', message: 'Seu perfil não tem permissão para alterar este registro (ou ele foi removido por outra pessoa).' };
    }
    if (excluidos.length) {
      const ids = excluidos.map(r => String(r.id));
      const { data, error } = await sb.from(tabela).delete().in('id', ids).select('id');
      if (error) throw error;
      if (data.length < ids.length) {
        const apagados = new Set(data.map(d => d.id));
        const faltam = ids.filter(id => !apagados.has(id));
        const { data: ainda } = await sb.from(tabela).select('id').in('id', faltam);
        if (ainda && ainda.length) throw { code: '42501', message: 'Seu perfil não tem permissão para excluir este registro.' };
      }
    }
  } catch (e) {
    /* Parte pode ter gravado e parte não: a verdade passa a ser o servidor. */
    await recarregarTabela(key);
    return { ok: false, erro: traduzirErro(e), code: e.code };
  }

  ULTIMO_SYNC_REMOTO[key] = atual;
  return { ok: true, erro: null };
}

async function salvarConfig(key) {
  if (!REMOTO_OK) return { ok: false, erro: 'Sem conexão confirmada com o servidor.' };
  const { error } = await sb.rpc('salvar_config', { p_chave: key, p_valor: DB[key] || {} });
  if (error) return { ok: false, erro: traduzirErro(error) };
  return { ok: true, erro: null };
}

/* Grava uma tabela (ou configuração). Em caso de falha, avisa o usuário
   em vez de fingir que deu certo, e a tela volta ao que está no servidor.
   opcoes.silencioso: não mostra aviso (quem chamou trata o erro).
   opcoes.automatico: gravação não iniciada pelo usuário (ativa a trava). */
async function save(key, opcoes) {
  opcoes = opcoes || {};
  const resultado = CONFIG_KEYS.includes(key) ? await salvarConfig(key) : await salvarTabela(key, opcoes);
  if (!resultado.ok && !opcoes.silencioso) avisarFalhaDeGravacao(key, resultado);
  return resultado;
}

/* Coloca/atualiza um registro que o servidor já gravou (RPC ou função)
   na memória E na foto confirmada, para não ser reenviado. */
function incorporarRegistro(key, obj) {
  if (!obj || obj.id === undefined) return;
  [DB[key], ULTIMO_SYNC_REMOTO[key]].forEach((lista, i) => {
    if (!lista) return;
    const copia = i === 0 ? obj : clonar(obj);
    const idx = lista.findIndex(x => String(x.id) === String(obj.id));
    if (idx >= 0) lista[idx] = copia; else lista.push(copia);
  });
}
function removerRegistroLocal(key, id) {
  if (DB[key]) DB[key] = DB[key].filter(x => String(x.id) !== String(id));
  if (ULTIMO_SYNC_REMOTO[key]) ULTIMO_SYNC_REMOTO[key] = ULTIMO_SYNC_REMOTO[key].filter(x => String(x.id) !== String(id));
}

/* ---------- RPC e funções do servidor ---------- */
async function rpc(nome, args) {
  const { data, error } = await sb.rpc(nome, args || {});
  if (error) return { ok: false, dados: null, erro: traduzirErro(error) };
  return { ok: true, dados: data, erro: null };
}

async function chamarFuncao(nome, corpo) {
  try {
    const { data: { session } } = await sb.auth.getSession();
    const r = await fetch('/api/' + nome, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json',
                 ...(session ? { Authorization: 'Bearer ' + session.access_token } : {}) },
      body: JSON.stringify(corpo || {})
    });
    let json = {};
    try { json = await r.json(); } catch { /* resposta sem corpo */ }
    if (!r.ok || json.erro) return { ok: false, dados: json, erro: json.erro || ('Erro ' + r.status) };
    return { ok: true, dados: json, erro: null };
  } catch (e) {
    return { ok: false, dados: null, erro: traduzirErro(e) };
  }
}

/* ---------- autenticação ---------- */
function emailDoCpf(cpf) {
  return String(cpf || '').replace(/\D/g, '') + '@' + (ENV.LOGIN_EMAIL_DOMAIN || 'login.arabesk.app');
}

async function entrarComCpf(cpf, senha) {
  const { data, error } = await sb.auth.signInWithPassword({ email: emailDoCpf(cpf), password: senha });
  if (error) {
    if (error.status === 429 || /rate limit/i.test(error.message)) {
      return { ok: false, erro: 'Muitas tentativas. Aguarde alguns minutos e tente de novo.' };
    }
    if (/banned/i.test(error.message)) return { ok: false, erro: 'Acesso desativado. Fale com o administrador.' };
    if (/invalid login credentials/i.test(error.message)) return { ok: false, erro: 'CPF ou senha incorretos.' };
    return { ok: false, erro: traduzirErro(error) };
  }
  return { ok: true, sessao: data.session };
}

/* Funcionário vinculado ao usuário logado (ou null se não houver/inativo) */
async function funcionarioDaSessao(userId) {
  const { data, error } = await sb.from('staff').select('*').eq('auth_user_id', userId).maybeSingle();
  if (error) throw error;
  if (!data || !data.active) return null;
  return linhaParaObjeto('staff', data);
}

/* ---------- tempo real ---------- */
let CANAL = null;
let TIMER_RERENDER = null;

function agendarRerender() {
  clearTimeout(TIMER_RERENDER);
  TIMER_RERENDER = setTimeout(() => { try { renderVisaoAtiva(); } catch (e) { console.error(e); } }, 350);
}

function aplicarMudancaRemota(key, p) {
  if (!DB[key]) return;
  if (p.eventType === 'DELETE') {
    removerRegistroLocal(key, p.old?.id);
  } else if (p.new) {
    const obj = linhaParaObjeto(key, p.new);
    normalizarRegistros(key, [obj]);
    incorporarRegistro(key, obj);
  }
  if (key === 'staff') {
    const eu = currentUser();
    if (!eu || eu.active === false) { logoutCRM('Seu acesso foi desativado.'); return; }
    applyPermissions();
  }
  agendarRerender();
}

function assinarAlteracoes() {
  cancelarAssinatura();
  CANAL = sb.channel('crm-' + Math.random().toString(36).slice(2));
  Object.entries(TABLE_MAP).forEach(([key, tabela]) => {
    CANAL.on('postgres_changes', { event: '*', schema: 'public', table: tabela }, p => aplicarMudancaRemota(key, p));
  });
  CANAL.on('postgres_changes', { event: '*', schema: 'public', table: 'app_config' }, p => {
    if (p.new && CONFIG_KEYS.includes(p.new.chave)) {
      DB[p.new.chave] = p.new.valor;
      aplicarConfiguracoesCarregadas();
      applyPermissions();
      agendarRerender();
    }
  });
  CANAL.subscribe();
}
function cancelarAssinatura() {
  if (CANAL) { sb.removeChannel(CANAL); CANAL = null; }
}

/* ---------- anexos (Storage privado) ---------- */
const BUCKET_ANEXOS = 'anexos';

async function enviarArquivoAnexo(clientId, arquivo) {
  const nomeSeguro = String(arquivo.name || 'arquivo')
    .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9._-]+/g, '-').slice(-80);
  const caminho = `${clientId}/${crypto.randomUUID()}-${nomeSeguro}`;
  const { error } = await sb.storage.from(BUCKET_ANEXOS).upload(caminho, arquivo, {
    contentType: arquivo.type || 'application/octet-stream', upsert: false
  });
  if (error) {
    const m = String(error.message || '');
    if (/mime type|not supported/i.test(m)) return { ok: false, erro: 'Tipo de arquivo não aceito. Envie imagem, PDF ou Word.' };
    if (/exceeded|too large|size/i.test(m)) return { ok: false, erro: 'Arquivo acima de 20 MB.' };
    return { ok: false, erro: traduzirErro(error) };
  }
  return { ok: true, caminho };
}

async function urlAssinadaAnexo(caminho) {
  const { data, error } = await sb.storage.from(BUCKET_ANEXOS).createSignedUrl(caminho, 120);
  if (error) return { ok: false, erro: traduzirErro(error) };
  return { ok: true, url: data.signedUrl };
}

async function removerArquivoAnexo(caminho) {
  const { error } = await sb.storage.from(BUCKET_ANEXOS).remove([caminho]);
  return error ? { ok: false, erro: traduzirErro(error) } : { ok: true };
}

/* ---------- fotos de perfil (Storage privado) ----------
   Uma pasta por cadastro: clientes/<id>/ ou funcionarios/<id>/. O nome é
   um UUID novo a cada envio, então trocar a foto nunca reaproveita o
   link antigo. Quem pode enviar ou apagar é decidido pelo RLS do bucket. */
const BUCKET_FOTOS = 'fotos';

async function enviarArquivoFoto(pasta, id, blob) {
  const ext = blob.type === 'image/webp' ? 'webp' : 'jpg';
  const caminho = `${pasta}/${id}/${crypto.randomUUID()}.${ext}`;
  const { error } = await sb.storage.from(BUCKET_FOTOS).upload(caminho, blob, {
    contentType: blob.type || 'image/jpeg', upsert: false, cacheControl: '3600'
  });
  if (error) {
    const m = String(error.message || '');
    if (/row-level security|unauthorized|403/i.test(m)) return { ok: false, erro: 'Seu perfil não pode alterar a foto deste cadastro.' };
    if (/exceeded|too large|size/i.test(m)) return { ok: false, erro: 'A imagem ficou grande demais. Tente outra foto.' };
    return { ok: false, erro: traduzirErro(error) };
  }
  return { ok: true, caminho };
}

async function removerArquivoFoto(caminho) {
  if (!caminho) return { ok: true };
  const { error } = await sb.storage.from(BUCKET_FOTOS).remove([caminho]);
  return error ? { ok: false, erro: traduzirErro(error) } : { ok: true };
}

/* Links assinados de várias fotos numa requisição só (a listagem de
   clientes pede até 10 de uma vez). Validade de 1 hora. */
async function urlsAssinadasFotos(caminhos) {
  if (!caminhos.length) return {};
  const { data, error } = await sb.storage.from(BUCKET_FOTOS).createSignedUrls(caminhos, 3600);
  if (error) throw error;
  const out = {};
  (data || []).forEach(d => { if (d && d.signedUrl && !d.error) out[d.path] = d.signedUrl; });
  return out;
}

/* Versões antigas deixaram cópias de prontuário no localStorage.
   Apaga tudo isso na abertura: dado de saúde não fica no navegador. */
function limparCacheLegado() {
  try {
    Object.keys(localStorage)
      .filter(k => k.startsWith('arabesk:') || k === 'arabesk_sessao' || k === 'arabesk_session')
      .forEach(k => localStorage.removeItem(k));
  } catch { /* armazenamento bloqueado */ }
}
