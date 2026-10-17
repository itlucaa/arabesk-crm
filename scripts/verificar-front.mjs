// Teste de fumaça da interface, sem navegador e sem rede.
// Carrega o public/index.html de verdade num DOM simulado (jsdom), troca o
// Supabase por um banco falso em memória e percorre o fluxo principal:
// primeiro acesso → todas as telas → cadastros → agendamento → check-in →
// conflito de agenda → saída. Qualquer erro de JavaScript reprova o teste.
//
//   npm test   (roda junto com o teste do banco)
import { JSDOM, VirtualConsole } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = join(raiz, 'public');

/* ---------------- Supabase falso ---------------- */
function criarSupabaseFalso() {
  const tabelas = {};
  const tab = n => (tabelas[n] ||= []);
  const usuarios = [];          // {id, email, password}
  let sessao = null;
  const ouvintesAuth = [];
  const rpcs = {
    estado_inicial: () => ({ temFuncionarios: tab('staff').length > 0 }),
    salvar_config: ({ p_chave, p_valor }) => {
      const t = tab('app_config'); const i = t.findIndex(r => r.chave === p_chave);
      if (i >= 0) t[i].valor = p_valor; else t.push({ chave: p_chave, valor: p_valor });
      return p_valor;
    },
    registrar_checkin: ({ dados }) => {
      const id = 'ck' + Math.random().toString(36).slice(2);
      const ck = { ...dados, consumiuAula: dados.situacao === 'presente' && !!dados.planoAlunoId };
      tab('checkins').push({ id, data: ck });
      const tl = { clientId: dados.clientId, data: dados.data, tipo: 'aula_pilates', titulo: 'Presente' };
      const tlId = 'tl' + id; tab('timeline').push({ id: tlId, data: tl });
      let plano = null;
      if (dados.planoAlunoId) {
        const p = tab('student_plans').find(r => r.id === dados.planoAlunoId);
        p.data.aulasUtilizadas = tab('checkins').filter(k => k.data.planoAlunoId === p.id && k.data.consumiuAula).length;
        plano = { ...p.data, id: p.id };
      }
      return { sucesso: true, checkin: { ...ck, id }, timeline: { ...tl, id: tlId }, plano };
    }
  };

  function consulta(nome) {
    let filtros = [], op = 'select', payload = null, unico = false, intervalo = null;
    const b = {
      select() { return b; }, order() { return b; },
      range(a, z) { intervalo = [a, z]; return b; },
      eq(c, v) { filtros.push(r => valor(r, c) === v); return b; },
      in(c, vs) { filtros.push(r => vs.includes(valor(r, c))); return b; },
      maybeSingle() { unico = true; return b; },
      insert(rows) { op = 'insert'; payload = rows; return b; },
      update(p) { op = 'update'; payload = p; return b; },
      delete() { op = 'delete'; return b; },
      then(ok, erro) { return Promise.resolve().then(executar).then(ok, erro); }
    };
    const valor = (r, c) => r[c];
    function executar() {
      const t = tab(nome);
      const alvo = t.filter(r => filtros.every(f => f(r)));
      if (op === 'insert') {
        for (const r of payload) {
          if (t.some(x => x.id === r.id)) return { data: null, error: { code: '23505', message: 'duplicate' } };
          if (nome === 'appointments') {
            const e = conflito(r); if (e) return { data: null, error: e };
          }
          t.push(JSON.parse(JSON.stringify(r)));
        }
        return { data: null, error: null };
      }
      if (op === 'update') { alvo.forEach(r => Object.assign(r, JSON.parse(JSON.stringify(payload)))); return { data: alvo.map(r => ({ id: r.id })), error: null }; }
      if (op === 'delete') { tabelas[nome] = t.filter(r => !alvo.includes(r)); return { data: alvo.map(r => ({ id: r.id })), error: null }; }
      let dados = alvo;
      if (intervalo) dados = dados.slice(intervalo[0], intervalo[1] + 1);
      dados = JSON.parse(JSON.stringify(dados));
      return { data: unico ? (dados[0] || null) : dados, error: null };
    }
    return b;
  }
  /* Repete a regra do trigger do banco: mesmo profissional, mesmo horário. */
  function conflito(r) {
    const d = r.data;
    const min = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
    const choque = tab('appointments').find(a => a.data.date === d.date && a.data.status !== 'cancelado' &&
      a.data.staffId === d.staffId && min(d.start) < min(a.data.start) + a.data.duration && min(a.data.start) < min(d.start) + d.duration);
    return choque ? { code: '23P01', message: 'Profissional indisponível: já existe atendimento às ' + choque.data.start + ' neste dia.' } : null;
  }

  const cliente = {
    auth: {
      async getSession() { return { data: { session: sessao } }; },
      async signInWithPassword({ email, password }) {
        const u = usuarios.find(x => x.email === email && x.password === password);
        if (!u) return { data: {}, error: { status: 400, message: 'Invalid login credentials' } };
        sessao = { access_token: 'tok-' + u.id, user: { id: u.id } };
        return { data: { session: sessao }, error: null };
      },
      async signOut() { sessao = null; ouvintesAuth.forEach(f => f('SIGNED_OUT')); return { error: null }; },
      onAuthStateChange(f) { ouvintesAuth.push(f); return { data: { subscription: { unsubscribe() {} } } }; }
    },
    from: consulta,
    async rpc(nome, args) {
      try { return { data: rpcs[nome](args || {}), error: null }; }
      catch (e) { return { data: null, error: { message: e.message } }; }
    },
    channel() { const c = { on() { return c; }, subscribe() { return c; } }; return c; },
    removeChannel() {},
    storage: { from: () => ({
      async upload() { return { error: null }; },
      async createSignedUrl() { return { data: { signedUrl: 'https://exemplo/assinado' }, error: null }; },
      async remove() { return { error: null }; }
    }) }
  };

  /* Funções do servidor (/api/*) */
  async function api(rota, corpo) {
    if (rota === '/api/primeiro-acesso') {
      if (tab('staff').length) return [409, { erro: 'já existe' }];
      const uidAuth = 'auth-' + corpo.cpf;
      usuarios.push({ id: uidAuth, email: corpo.cpf + '@login.arabesk.app', password: corpo.senha });
      tab('staff').push({ id: 'adm1', auth_user_id: uidAuth, cpf: corpo.cpf, role: 'Administrador', active: true, data: { name: corpo.nome, color: '#1BAE8C' } });
      return [200, { sucesso: true }];
    }
    if (rota === '/api/funcionarios' && corpo.acao === 'criar') {
      const id = 'st' + Math.random().toString(36).slice(2);
      const linha = { id, cpf: corpo.registro.cpf, role: corpo.registro.role, active: true, data: { name: corpo.registro.name, color: corpo.registro.color } };
      tab('staff').push(linha);
      return [200, { sucesso: true, funcionario: { ...linha.data, id, cpf: linha.cpf, role: linha.role, active: true } }];
    }
    return [400, { erro: 'rota não simulada' }];
  }

  return { cliente, tabelas, api };
}

/* ---------------- montagem da página ---------------- */
const falso = criarSupabaseFalso();
const erros = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => erros.push('jsdom: ' + e.message));
vc.on('error', (...a) => erros.push('console.error: ' + a.map(String).join(' ')));

const html = readFileSync(join(pub, 'index.html'), 'utf8')
  .replace(/<link[^>]+fonts[^>]*>/g, '')
  .replace(/<script src="[^"]+"><\/script>/g, '');

const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'http://localhost:8888/', virtualConsole: vc, pretendToBeVisual: true });
const w = dom.window;
w.addEventListener('error', e => erros.push('window.onerror: ' + (e.error?.stack || e.message)));
w.addEventListener('unhandledrejection', e => erros.push('promise: ' + (e.reason?.stack || e.reason)));
w.Element.prototype.scrollIntoView = () => {};
w.alert = m => { alertas.push(String(m)); };
w.confirm = () => true;
w.open = () => null;
w.print = () => {};
if (!w.TextEncoder) w.TextEncoder = TextEncoder;
if (!w.crypto.randomUUID) w.crypto.randomUUID = () => crypto.randomUUID();
w.fetch = async (url, opt) => {
  const [status, corpo] = await falso.api(new URL(url, w.location.href).pathname, JSON.parse(opt.body || '{}'));
  return { ok: status < 400, status, json: async () => corpo };
};
w.ARABESK_ENV = { SUPABASE_URL: 'https://falso.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_teste', LOGIN_EMAIL_DOMAIN: 'login.arabesk.app' };
w.supabase = { createClient: () => falso.cliente };
const alertas = [];

/* Tags <script> de verdade: scripts clássicos dividem o escopo global
   (um const de dados.js é visível em app.js), coisa que eval() não faz. */
for (const arq of ['js/dados.js', 'js/app.js']) {
  const tag = w.document.createElement('script');
  tag.textContent = readFileSync(join(pub, arq), 'utf8');
  w.document.body.appendChild(tag);
}

const d = w.document;
const espera = (ms = 30) => new Promise(r => setTimeout(r, ms));
const $ = id => d.getElementById(id);
const clicar = el => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
const preencher = (id, v) => { const el = $(id); if (!el) throw new Error('campo ausente: ' + id); el.value = v; el.dispatchEvent(new w.Event('change', { bubbles: true })); };
const salvarModal = async () => { clicar($('modal-save')); await espera(60); };
const modalAberto = () => $('modal-overlay').classList.contains('active');

let falhas = 0, ok = 0;
function confere(cond, nome, extra) {
  if (cond) { ok++; console.log('  ✓', nome); }
  else { falhas++; console.log('  ✗', nome, extra !== undefined ? '→ ' + JSON.stringify(extra) : ''); }
}

/* ---------------- roteiro ---------------- */
await espera(80);
console.log('— Abertura');
confere($('first-access-screen').style.display === 'flex', 'banco vazio abre a tela de primeiro acesso');

preencher('first-name', 'Ana Admin');
preencher('first-cpf', '111.111.111-11');
preencher('first-password', 'fraca');
$('btn-first').closest('form').dispatchEvent(new w.Event('submit', { cancelable: true }));
await espera(60);
confere(/8 caracteres/.test($('first-error').textContent), 'senha fraca é recusada no primeiro acesso');

preencher('first-password', 'SenhaForte123');
$('btn-first').closest('form').dispatchEvent(new w.Event('submit', { cancelable: true }));
await espera(150);
confere($('app').style.visibility === 'visible', 'administrador criado e sistema liberado');
confere(/Ana Admin/.test($('active-user-select').textContent), 'usuário ativo aparece no topo');

console.log('\n— Todas as telas');
for (const v of ['painel', 'calendario', 'clientes', 'funcionarios', 'salas', 'servicos', 'pilates', 'comercial', 'financeiro', 'configuracoes']) {
  const antes = erros.length;
  clicar(d.querySelector(`.nav-item[data-view="${v}"]`));
  await espera(30);
  confere($('view-' + v).classList.contains('active') && erros.length === antes, 'abre ' + v, erros.slice(antes));
}
w.trocarAbaPainel('consultas'); await espera(20);
w.trocarAbaComercial('origem'); await espera(20);
w.trocarAbaFinanceiro('receber'); await espera(20);
w.trocarAbaFinanceiro('pagar'); await espera(20);
w.definirModoCalendario('day'); w.navegarCalendario(1); w.definirModoCalendario('month'); w.navegarCalendario(-1); w.definirModoCalendario('week');
await espera(20);
confere(erros.length === 0, 'abas internas e modos Dia/Mês do calendário sem erro', erros);

console.log('\n— Cadastros');
w.switchView('salas'); clicar($('btn-nova-sala')); preencher('f-sala', 'Sala 1'); await salvarModal();
confere(falso.tabelas.rooms?.length === 1, 'sala gravada no banco');
w.switchView('servicos'); clicar($('btn-novo-servico')); preencher('f-nome', 'Fisioterapia'); preencher('f-preco', '120'); await salvarModal();
confere(falso.tabelas.services?.length === 1 && falso.tabelas.services[0].data.price === 120, 'serviço gravado com preço numérico');
w.switchView('funcionarios'); clicar($('btn-novo-funcionario'));
preencher('f-nome', 'Paulo Fisio'); preencher('f-cpf', '22222222222'); preencher('f-senha', 'OutraSenha9'); await salvarModal();
confere(falso.tabelas.staff.length === 2 && !modalAberto(), 'funcionário criado pela função do servidor');
w.switchView('clientes'); clicar($('btn-novo-cliente'));
preencher('f-nome', 'Maria <script>x</script>'); preencher('f-telefone', '86999990000'); preencher('f-alergias', 'Dipirona'); await salvarModal();
confere(falso.tabelas.clients?.length === 1, 'cliente gravado');
confere(!$('tbody-clientes').innerHTML.includes('<script>') && $('tbody-clientes').querySelector('.marca-alergia'),
  'nome com HTML é escapado e alergia aparece marcada');

console.log('\n— Agenda');
const cli = falso.tabelas.clients[0].id, prof = falso.tabelas.staff[1].id;
w.switchView('calendario');
clicar($('btn-novo-agendamento'));
preencher('f-data', '2026-10-20'); preencher('f-hora', '08:00'); preencher('f-cliente', cli); preencher('f-profissional', prof);
confere(!!d.querySelector('#appt-alerta-clinico .alerta-clinico'), 'alerta de alergia aparece no agendamento');
await salvarModal();
confere(falso.tabelas.appointments?.length === 1 && !modalAberto(), 'atendimento marcado');

/* Simula outra recepcionista marcando no mesmo horário: o banco recusa e o
   modal continua aberto mostrando o motivo. */
falso.tabelas.appointments.push({ id: 'outro', data: { date: '2026-10-21', start: '09:00', duration: 60, staffId: prof, clientId: 'x', roomId: 'y', status: 'agendado' } });
clicar($('btn-novo-agendamento'));
preencher('f-data', '2026-10-21'); preencher('f-hora', '09:30'); preencher('f-cliente', cli); preencher('f-profissional', prof);
await salvarModal();
confere(modalAberto() && /indisponível/.test($('appt-rule-errors').textContent),
  'conflito detectado pelo servidor mantém o modal aberto com o motivo', $('appt-rule-errors').textContent);
confere(w.eval('DB.appointments').filter(a => a.date === '2026-10-21').length === 1,
  'a tela volta ao que está gravado (sem o agendamento recusado)');
w.closeModal();

console.log('\n— Pilates');
w.switchView('pilates');
clicar($('btn-novo-plano-aluno'));
preencher('f-pa-cliente', cli); preencher('f-pa-nome', '2x semana'); preencher('f-pa-total', '8');
await salvarModal();
confere(falso.tabelas.student_plans?.length === 1, 'plano do aluno contratado');
w.openCheckinModal(cli); await espera(30);
await salvarModal();
const plano = w.eval('DB.studentPlans')[0];
confere(falso.tabelas.checkins?.length === 1 && plano.aulasUtilizadas === 1, 'check-in registrado e saldo atualizado');
const timelineAntes = falso.tabelas.timeline.length;
await w.save('timeline'); await espera(20);
confere(falso.tabelas.timeline.length === timelineAntes, 'evento do check-in não é regravado em duplicidade');
w.openCarteirinhaModal(cli); await espera(20);
confere(!!d.querySelector('.cart-qr svg'), 'carteirinha com QR gerada');
w.closeModal();
w.openRelatorioModal(cli); await espera(20); w.closeModal();
w.openClientModal(cli); await espera(20);
for (const aba of ['avaliacao', 'historico', 'memoria']) w.trocarAba(aba);
await espera(20);
confere(erros.length === 0, 'ficha do cliente (todas as abas) e relatório sem erro', erros);
w.closeModal();

console.log('\n— Financeiro e funil');
w.switchView('financeiro');
w.openContaModal('receber', null); preencher('ct-desc', 'Mensalidade'); preencher('ct-valor', '200'); preencher('ct-status', 'pago');
await salvarModal();
confere(falso.tabelas.receivables?.length === 1 && falso.tabelas.ledger?.some(l => l.id.startsWith('conta_')),
  'conta recebida gera lançamento no caixa');
w.switchView('comercial');
clicar($('btn-novo-lead')); preencher('ld-nome', 'Contato novo'); preencher('ld-origem', 'Instagram'); await salvarModal();
confere(falso.tabelas.leads?.length === 1, 'contato entra no funil');
w.switchView('painel'); w.trocarAbaPainel('indicadores'); await espera(20);
confere(/R\$/.test($('painel-kpis').textContent), 'painel calcula indicadores');

console.log('\n— Saída');
await w.logoutCRM(); await espera(40);
confere($('login-screen').style.display === 'flex' && w.eval('DB.clients.length') === 0,
  'sair volta ao login e apaga os dados da memória');
preencher('login-cpf', '111.111.111-11'); preencher('login-password', 'errada');
await w.performLogin(); await espera(30);
confere(/incorretos/.test($('login-error').textContent), 'senha errada é recusada');
preencher('login-password', 'SenhaForte123');
await w.performLogin(); await espera(120);
confere($('app').style.visibility === 'visible' && w.eval('DB.clients.length') === 1, 'novo login recarrega os dados do servidor');

console.log('\n— Erros de JavaScript');
confere(erros.length === 0, 'nenhum erro de JavaScript durante o roteiro', erros);
const inesperados = alertas.filter(a => !/sem WhatsApp/.test(a));
confere(inesperados.length === 0, 'nenhum alerta inesperado', inesperados);

console.log(`\n${ok} ok, ${falhas} falha(s)`);
w.close();
process.exit(falhas ? 1 : 0);
