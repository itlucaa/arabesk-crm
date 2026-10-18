// Teste de fumaça do Portal do Aluno, sem navegador e sem rede.
// Carrega aluno/public/index.html num DOM simulado (jsdom) com um Supabase
// falso e percorre: login, primeiro acesso, as cinco telas, contrato, perfil,
// foto e saída. Também confere o que o PWA precisa (manifesto, ícones,
// service worker) e que o portal não usa script inline (exigido pela CSP).
// O isolamento entre alunos é provado no banco (testar-banco.mjs).
//
//   npm run test:aluno   (roda junto com npm test)
import { JSDOM, VirtualConsole } from 'jsdom';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = join(raiz, 'aluno/public');
let falhas = 0, ok = 0;
function confere(cond, nome, extra) {
  if (cond) { ok++; console.log('  ✓', nome); }
  else { falhas++; console.log('  ✗', nome, extra !== undefined ? '→ ' + JSON.stringify(extra) : ''); }
}

/* ---------------- arquivos do PWA ---------------- */
console.log('— PWA');
const manifesto = JSON.parse(readFileSync(join(pub, 'manifest.webmanifest'), 'utf8'));
confere(manifesto.name === 'Arabesk | Meu Pilates' && manifesto.short_name === 'Arabesk' && manifesto.display === 'standalone',
  'manifesto com nome, nome curto e modo app');
const tamanhos = p => manifesto.icons.filter(i => (i.purpose || 'any') === p).map(i => i.sizes);
confere(tamanhos('any').includes('192x192') && tamanhos('any').includes('512x512') && tamanhos('maskable').includes('512x512')
  && manifesto.icons.every(i => existsSync(join(pub, i.src))), 'ícones 192/512 e maskable existem');
const lado = arq => readFileSync(join(pub, arq)).readUInt32BE(16);
confere(lado('img/icon-512.png') === 512 && lado('img/icon-192.png') === 192 && lado('img/apple-touch-icon.png') === 180,
  'PNGs com as dimensões declaradas (inclui Apple Touch 180)');
confere(/src="img\/logo-arabesk\.png"[^>]*alt="Arabesk Fisioterapia &(amp;)? Saúde"/.test(readFileSync(join(pub, 'index.html'), 'utf8'))
  && lado('img/logo-arabesk.png') >= 600, 'logomarca oficial em alta resolução na tela de login');
const html = readFileSync(join(pub, 'index.html'), 'utf8');
confere(/rel="manifest"/.test(html) && /apple-touch-icon/.test(html) && /viewport-fit=cover/.test(html) && /theme-color/.test(html),
  'metadados para Android e iOS (manifesto, Apple Touch, área segura, cor do tema)');
const sw = readFileSync(join(pub, 'sw.js'), 'utf8');
confere(/\/api\//.test(sw) && /url\.origin !== self\.location\.origin/.test(sw) && !/supabase\.co/.test(sw),
  'service worker não guarda respostas do banco nem das funções');
const portalJs = readFileSync(join(pub, 'js/portal.js'), 'utf8');
confere(!/\son[a-z]+=/i.test(html) && !/\son(click|change|input|submit)=/.test(portalJs), 'nenhum script inline (CSP script-src self)');

/* ---------------- Supabase falso ---------------- */
const HOJE = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const dia = n => { const d = new Date(HOJE + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const usuarios = [{ id: 'u-ana', email: '52998224725@aluno.login.arabesk.app', senha: 'SenhaForte9' }];
const chamadasRpc = [], chamadasApi = [];
let sessao = null, sessaoValida = true;
const ouvintes = [];
const perfil = { nome: 'ANA BEATRIZ LIMA', foto: null, cor: '#1BAE8C', nascimento: '1995-08-15', cpf: '***.982.247-**',
  telefone: '(86) 99999-1111', email: 'ana@exemplo.com', endereco: { cep: '', logradouro: 'Rua A', numero: '10', bairro: '', cidade: 'Piracuruca', estado: 'PI' } };
const aulas = [
  { data: dia(-6), hora: '07:00', status: 'realizada', modalidade: 'Pilates', instrutor: 'Paulo', origem: 'checkin', detalhe: null,
    ref: 'ck1', feedback: 'Excelente evolução na mobilidade.', avaliacao: null, podeAvaliar: true },
  { data: dia(-3), hora: '07:00', status: 'falta', modalidade: 'Pilates', instrutor: null, origem: 'checkin', detalhe: 'Falta sem aviso',
    ref: 'ck2', feedback: null, avaliacao: null, podeAvaliar: false },
  { data: dia(2), hora: '07:00', status: 'agendada', modalidade: 'Pilates', instrutor: null, origem: 'turma', detalhe: 'Manhã',
    ref: null, podeRemarcar: true, solicitacao: null }
];
const solicitacoes = [];
let naoLidas = 2;
const parcelas = [
  { id: 'r1', vencimento: dia(-40), descricao: 'Mensalidade 1/3', valor: 300, status: 'pago', pagoEm: dia(-40) },
  { id: 'r2', vencimento: dia(-5), descricao: 'Mensalidade 2/3', valor: 300, status: 'vencido', pagoEm: null },
  { id: 'r3', vencimento: dia(25), descricao: 'Mensalidade 3/3', valor: 300, status: 'aberto', pagoEm: null }
];
const rpcs = {
  portal_publico: () => ({ portalAtivo: true, urlContato: 'https://arabesk-saude.htmly.com.br/', whatsapp: '5586999990000' }),
  aluno_sessao: () => sessaoValida ? { ok: true, clienteId: 'al1', nome: perfil.nome, foto: perfil.foto, cor: perfil.cor, naoLidas,
    portal: { portalAtivo: true, contratos: true, remarcacoes: true, solicitacoesPlano: true, notificacoes: true, avaliacoes: true, feedbacks: true,
      urlContato: 'https://arabesk-saude.htmly.com.br/', whatsapp: '5586999990000' } } : { ok: false },
  aluno_avaliar_aula: ({ p_checkin, p_nota }) => { const a = aulas.find(x => x.ref === p_checkin); a.avaliacao = { nota: p_nota }; a.podeAvaliar = false; return { nota: p_nota }; },
  aluno_solicitar: ({ p_tipo, p_dados }) => {
    const x = { id: 's' + (solicitacoes.length + 1), tipo: p_tipo, status: 'pendente', aulaData: p_dados.data || null, aulaHora: p_dados.hora || null,
      mensagem: p_dados.mensagem, criadaEm: new Date().toISOString() };
    solicitacoes.unshift(x);
    if (p_tipo === 'remarcacao') aulas.find(a => a.data === p_dados.data && a.hora === p_dados.hora).solicitacao = 'pendente';
    return { id: x.id, status: 'pendente' };
  },
  aluno_solicitacoes: () => JSON.parse(JSON.stringify(solicitacoes)),
  aluno_cancelar_solicitacao: ({ p_id }) => { solicitacoes.find(x => x.id === p_id).status = 'cancelada'; return null; },
  aluno_notificacoes: () => ({ ativo: true, naoLidas,
    lembretes: [{ tipo: 'vencimento', titulo: 'Mensalidade vence em breve', texto: 'Vencimento em 20/10.', tela: 'financeiro' }],
    itens: [{ tipo: 'solicitacao', titulo: 'Remarcação aprovada', texto: 'Aula de 22/10 às 07:00. Remarcada para sexta.', tela: 'aulas', em: new Date().toISOString(), nova: true },
            { tipo: 'comunicado', titulo: 'Feriado', texto: 'A clínica fecha na sexta.', tela: null, em: new Date(Date.now() - 86400000).toISOString(), nova: true }] }),
  aluno_notificacoes_lidas: () => { naoLidas = 0; return null; },
  aluno_resumo: () => ({ plano: { nome: 'Pilates 2x', situacao: 'vencendo', frequenciaSemanal: 2, dataInicio: dia(-30), dataFim: dia(5) },
    aulas: { desde: dia(-30), realizadas: 1, faltas: 1, reposicoes: 0, previstas: 24 },
    proximaAula: { data: dia(2), hora: '07:00', modalidade: 'Pilates', instrutor: null, turma: 'Manhã' },
    financeiro: { situacao: 'em_atraso', vencidas: 1, totalVencido: 300, proximo: { vencimento: dia(25), valor: 300, descricao: 'Mensalidade 3/3' } } }),
  aluno_aulas: () => aulas,
  aluno_financeiro: () => ({ situacao: 'em_atraso', vencidas: 1, totalVencido: 300, proximo: { vencimento: dia(25), valor: 300 }, itens: parcelas }),
  aluno_plano: () => ({ plano: { nome: 'Pilates 2x', situacao: 'vencendo', frequenciaSemanal: 2, aulasContratadas: 24, aulasUtilizadas: 1,
      dataInicio: dia(-30), dataFim: dia(5), turmas: [{ nome: 'Manhã', dia: 'Segunda e Quarta', horario: '07:00' }] },
    contrato: { id: 'ctr1', numero: 'ARB-2026-00001', status: 'assinado', dataAssinatura: dia(-31), modalidade: 'Pilates', meses: 3,
      frequenciaSemanal: 2, valorTotal: 900, parcelas: 3, diaVencimento: 10, temPdf: true, temViaAssinada: true, downloadHabilitado: true,
      regras: { prazoAvisoFaltaHoras: 4, limiteRemarcacoesMes: 2, prazoReposicaoDias: 30, toleranciaAtrasoMinutos: 10 } } }),
  aluno_perfil: () => JSON.parse(JSON.stringify(perfil)),
  aluno_atualizar_endereco: ({ p }) => { Object.assign(perfil.endereco, p); return JSON.parse(JSON.stringify(perfil)); },
  aluno_definir_foto: ({ p_caminho }) => { const anterior = perfil.foto; perfil.foto = p_caminho || null; return { foto: perfil.foto, anterior }; }
};
const armazenamento = { enviados: [], removidos: [] };
const cliente = {
  auth: {
    async getSession() { return { data: { session: sessao } }; },
    async getUser() { return { data: { user: sessao && { id: sessao.user.id, email: sessao.user.email } } }; },
    async signInWithPassword({ email, password }) {
      const u = usuarios.find(x => x.email === email && x.senha === password);
      if (!u) return { data: {}, error: { status: 400, message: 'Invalid login credentials' } };
      sessao = { access_token: 'tok-' + u.id, user: { id: u.id, email: u.email } };
      return { data: { session: sessao }, error: null };
    },
    async updateUser({ password }) { usuarios.find(u => u.id === sessao.user.id).senha = password; return { data: {}, error: null }; },
    async signOut() { sessao = null; ouvintes.forEach(f => f('SIGNED_OUT')); return { error: null }; },
    onAuthStateChange(f) { ouvintes.push(f); return { data: { subscription: { unsubscribe() {} } } }; }
  },
  async rpc(nome, args) {
    chamadasRpc.push({ nome, args: args || {} });
    if (nome !== 'portal_publico' && !sessao) return { data: null, error: { code: '42501', message: 'sem sessão' } };
    if (!rpcs[nome]) return { data: null, error: { message: 'rpc não simulada: ' + nome } };
    return { data: rpcs[nome](args || {}), error: null };
  },
  storage: { from: bucket => ({
    async upload(path) { armazenamento.enviados.push({ bucket, path }); return { data: { path }, error: null }; },
    async remove(paths) { armazenamento.removidos.push(...paths); return { error: null }; },
    async createSignedUrls(paths) { return { data: paths.map(p => ({ path: p, signedUrl: 'https://falso.supabase.co/assinado/' + p, error: null })), error: null }; }
  }) }
};

/* Funções do servidor do portal */
async function api(rota, corpo) {
  chamadasApi.push({ rota, corpo });
  if (rota === '/api/aluno-ativar') {
    if (corpo.cpf !== '52998224725' || corpo.ddmm !== '1508' || corpo.codigo !== 'K7QM2XPA')
      return [400, { erro: 'Não foi possível confirmar seus dados. Confira o CPF, a data de nascimento e o código ou procure a recepção da Arabesk.' }];
    usuarios[0].senha = corpo.senha;
    return [200, { sucesso: true, email: usuarios[0].email }];
  }
  if (rota === '/api/aluno-conta' && corpo.acao === 'contrato') return [200, { url: 'https://falso.supabase.co/assinado/contrato.pdf' }];
  if (rota === '/api/aluno-conta' && corpo.acao === 'contato') {
    if (corpo.senhaAtual !== usuarios[0].senha) return [400, { erro: 'Senha atual incorreta.' }];
    perfil.telefone = corpo.telefone; perfil.email = corpo.email;
    return [200, { sucesso: true }];
  }
  return [400, { erro: 'rota não simulada' }];
}

/* ---------------- montagem ---------------- */
const erros = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => erros.push('jsdom: ' + e.message));
vc.on('error', (...a) => erros.push('console.error: ' + a.map(String).join(' ')));
const dom = new JSDOM(html.replace(/<link[^>]+(fonts|stylesheet)[^>]*>/g, '').replace(/<script src="[^"]+"><\/script>/g, ''),
  { runScripts: 'dangerously', url: 'https://aluno.exemplo.app/', virtualConsole: vc, pretendToBeVisual: true });
const w = dom.window;
w.addEventListener('error', e => erros.push('window.onerror: ' + (e.error?.stack || e.message)));
w.addEventListener('unhandledrejection', e => erros.push('promise: ' + (e.reason?.stack || e.reason)));
w.scrollTo = () => {};
const aberturas = [];
w.open = (...a) => { const j = { opener: 1, location: { href: '' }, close() { j.fechada = true; } }; aberturas.push({ a, j }); return j; };
const alertas = [];
w.alert = m => alertas.push(String(m));
if (!w.crypto.randomUUID) w.crypto.randomUUID = () => crypto.randomUUID();
w.URL.createObjectURL = () => 'blob:https://aluno.exemplo.app/falso';
w.URL.revokeObjectURL = () => {};
w.fetch = async (url, opt) => {
  const [status, corpo] = await api(new URL(url, w.location.href).pathname, JSON.parse(opt.body || '{}'));
  return { ok: status < 400, status, json: async () => corpo };
};
w.ARABESK_ENV = { SUPABASE_URL: 'https://falso.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_teste', LOGIN_EMAIL_DOMAIN: 'login.arabesk.app' };
w.supabase = { createClient: () => cliente };
for (const arq of [join(raiz, 'public/js/fotos.js'), join(pub, 'js/portal.js')]) {
  const tag = w.document.createElement('script');
  tag.textContent = readFileSync(arq, 'utf8');
  w.document.body.appendChild(tag);
}

const d = w.document;
const $ = id => d.getElementById(id);
const espera = (ms = 40) => new Promise(r => setTimeout(r, ms));
const clicar = el => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
const preencher = (id, v) => { const el = $(id); el.value = v; el.dispatchEvent(new w.Event('input', { bubbles: true })); };
const enviar = id => $(id).dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
const tela = nome => d.querySelector(`#portal-conteudo .tela[data-tela="${nome}"]`);
const irPara = async nome => { clicar(d.querySelector(`.portal-nav button[data-tela="${nome}"]`)); await espera(60); };

/* ---------------- roteiro ---------------- */
await espera(80);
console.log('\n— Login');
confere(!$('tela-login').hidden && d.querySelector('[data-contato="site"]').href === 'https://arabesk-saude.htmly.com.br/',
  'tela de login com "Falar com a Arabesk"');
preencher('login-cpf', '52998224725');
confere($('login-cpf').value === '529.982.247-25', 'CPF formatado enquanto digita');
preencher('login-senha', 'errada'); enviar('form-login'); await espera(60);
confere(/CPF ou senha incorretos/.test($('login-erro').textContent) && $('portal').hidden, 'senha errada: mensagem que não revela se o CPF existe');

console.log('\n— Primeiro acesso');
clicar(d.querySelector('[data-acao="ir-ativacao"]')); await espera(20);
confere(!$('tela-ativacao').hidden && $('at-cpf').value === '529.982.247-25', 'abre o primeiro acesso aproveitando o CPF digitado');
preencher('at-ddmm', '3215'); preencher('at-codigo', 'k7qm2xpa'); preencher('at-senha', 'NovaSenha1'); preencher('at-senha2', 'NovaSenha1');
enviar('form-ativacao'); await espera(30);
confere(/DDMM/.test($('ativacao-erro').textContent) && !chamadasApi.length, 'DDMM inválido é barrado na tela');
preencher('at-ddmm', '1508'); preencher('at-senha', 'fraca'); enviar('form-ativacao'); await espera(30);
confere(/8 caracteres/.test($('ativacao-erro').textContent), 'senha fraca é recusada');
preencher('at-senha', 'NovaSenha1'); preencher('at-senha2', 'Outra1234'); enviar('form-ativacao'); await espera(30);
confere(/não são iguais/.test($('ativacao-erro').textContent), 'confirmação de senha diferente é recusada');
preencher('at-senha2', 'NovaSenha1'); preencher('at-codigo', 'ERRADO12'); enviar('form-ativacao'); await espera(60);
confere(/procure a recepção/.test($('ativacao-erro').textContent) && $('portal').hidden, 'código errado: recusa genérica do servidor');
preencher('at-codigo', 'k7qm2xpa'); enviar('form-ativacao'); await espera(120);
const at = chamadasApi.at(-1).corpo;
confere(at.cpf === '52998224725' && at.ddmm === '1508' && at.codigo === 'K7QM2XPA' && !$('portal').hidden,
  'ativação envia CPF, DDMM e código ao servidor e já entra no portal');
confere($('at-senha').value === '' && $('at-codigo').value === '', 'campos sensíveis são limpos após ativar');

console.log('\n— Início');
confere(/Olá, Ana! 👋/.test(tela('inicio').textContent) && /jornada de movimento/.test(tela('inicio').textContent), 'saudação com o primeiro nome');
const txtInicio = tela('inicio').textContent;
confere(/Meu plano/.test(txtInicio) && /Pilates 2x/.test(txtInicio) && /Próximo do vencimento/.test(txtInicio), 'card Meu plano com situação');
confere(/Minhas aulas/.test(txtInicio) && /de 24 previstas/.test(txtInicio), 'card Minhas aulas');
confere(/Em atraso/.test(txtInicio) && /R\$\s?300,00/.test(txtInicio), 'card Financeiro com próximo vencimento e atraso');
confere(/Próxima aula/.test(txtInicio) && /07:00/.test(txtInicio) && /Manhã/.test(txtInicio), 'card Próxima aula');
confere(!!tela('inicio').querySelector('a[href^="https://wa.me/5586999990000"]') && !!tela('inicio').querySelector('a[data-contato="site"][target="_blank"]'),
  'botões Falar com a Arabesk (nova aba) e WhatsApp oficial');
confere(d.querySelector('.portal-nav button[data-tela="inicio"]').getAttribute('aria-current') === 'page', 'barra inferior marca a tela atual');

console.log('\n— Aulas');
await irPara('aulas');
confere(tela('aulas').querySelectorAll('.portal-aula').length >= 1 && /Falta sem aviso/.test(tela('aulas').textContent),
  'lista de aulas com status');
confere(tela('aulas').querySelectorAll('.cal-dia').length >= 28 && !!tela('aulas').querySelector('.cal-dia.hoje'), 'calendário do mês com o dia de hoje');
const diaComAula = tela('aulas').querySelector('.cal-dia.tem');
if (diaComAula) {
  clicar(diaComAula); await espera(20);
  confere(tela('aulas').querySelector('.cal-dia.sel') && /Ver o mês todo/.test(tela('aulas').textContent), 'tocar num dia filtra a lista');
}
clicar(tela('aulas').querySelector('[data-acao="mes-aulas"][data-passo="1"]')); await espera(60);
confere(chamadasRpc.filter(c => c.nome === 'aluno_aulas').length >= 2, 'navegação entre meses busca o mês pedido');

console.log('\n— Financeiro');
await irPara('financeiro');
confere(tela('financeiro').querySelectorAll('tbody tr').length === 3 && /Vencida/.test(tela('financeiro').textContent), 'histórico Data | Descrição | Valor | Situação');
$('fin-situacao').value = 'vencido'; $('fin-situacao').dispatchEvent(new w.Event('change', { bubbles: true })); await espera(10);
confere(tela('financeiro').querySelectorAll('tbody tr').length === 1, 'filtro por situação');
confere(!/Pagar agora/.test(tela('financeiro').textContent), 'sem provedor de cobrança, não há botão de pagamento');

console.log('\n— Meu plano e contrato');
await irPara('plano');
const txtPlano = tela('plano').textContent;
confere(/ARB-2026-00001/.test(txtPlano) && /4 horas/.test(txtPlano) && /2 remarcação/.test(txtPlano) && /Segunda e Quarta/.test(txtPlano)
  && /3x de R\$\s?300,00/.test(txtPlano), 'plano, horários, valor e regras de falta/reposição do contrato');
clicar(tela('plano').querySelector('[data-acao="contrato"][data-tipo="contrato"]')); await espera(60);
confere(aberturas.at(-1)?.j.location.href === 'https://falso.supabase.co/assinado/contrato.pdf' && chamadasApi.at(-1).corpo.id === 'ctr1',
  'Visualizar meu contrato abre o PDF pelo link temporário');

console.log('\n— Perfil');
await irPara('perfil');
confere(/\*\*\*\.982\.247-\*\*/.test(tela('perfil').textContent) && /15\/08\/1995/.test(tela('perfil').textContent), 'CPF mascarado e nascimento');
clicar(tela('perfil').querySelector('[data-acao="editar-endereco"]')); await espera(20);
preencher('en-bairro', 'Centro'); enviar('form-endereco'); await espera(60);
confere(perfil.endereco.bairro === 'Centro' && !$('modal-overlay').classList.contains('active'), 'aluno atualiza o endereço');
clicar(tela('perfil').querySelector('[data-acao="editar-contato"]')); await espera(20);
preencher('ct-tel', '(86) 98888-0000'); enviar('form-contato'); await espera(30);
confere(/senha atual/.test($('ct-erro').textContent), 'trocar telefone exige a senha atual');
preencher('ct-senha', 'errada'); enviar('form-contato'); await espera(60);
confere(/Senha atual incorreta/.test($('ct-erro').textContent), 'senha errada não troca o contato');
preencher('ct-senha', 'NovaSenha1'); enviar('form-contato'); await espera(80);
confere(perfil.telefone === '(86) 98888-0000', 'com a senha certa, o contato é atualizado');
clicar(tela('perfil').querySelector('[data-acao="foto"]')); await espera(30);
w.iniciarEnquadramento({ naturalWidth: 640, naturalHeight: 480 }, 'blob:https://aluno.exemplo.app/falso');
w.exportarFotoRecortada = async () => new w.Blob(['webp'], { type: 'image/webp' });
clicar($('foto-salvar')); await espera(80);
confere(/^clientes\/al1\/[0-9a-f-]{36}\.webp$/.test(perfil.foto || '') && armazenamento.enviados.at(-1).bucket === 'fotos', 'foto enviada para a pasta do próprio cadastro');
await espera(60);
confere(!!$('topo-avatar').querySelector(`[data-foto="${perfil.foto}"]`), 'nova foto aparece no topo');
clicar(tela('perfil').querySelector('[data-acao="alterar-senha"]')); await espera(20);
preencher('ns-atual', 'NovaSenha1'); preencher('ns-nova', 'Trocada2026'); preencher('ns-nova2', 'Trocada2026'); enviar('form-senha'); await espera(80);
confere(usuarios[0].senha === 'Trocada2026', 'alterar senha confere a atual e grava a nova');
clicar(tela('perfil').querySelector('[data-acao="privacidade"]')); await espera(20);
confere(/LGPD/.test($('modal-body').textContent) && /não<\/b> são exibidas/.test($('modal-body').innerHTML), 'informações de privacidade');
d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await espera(10);
confere(!$('modal-overlay').classList.contains('active'), 'Esc fecha a janela');

console.log('\n— Fase 2: notificações');
await irPara('inicio');
confere($('sino-num').textContent === '2' && !$('sino-num').hidden && /2 nova/.test($('btn-sino').getAttribute('aria-label')), 'sino mostra as notificações não lidas');
clicar($('btn-sino')); await espera(80);
const txtNot = tela('notificacoes').textContent;
confere(/Lembretes/.test(txtNot) && /Mensalidade vence em breve/.test(txtNot) && /Remarcação aprovada/.test(txtNot) && /Feriado/.test(txtNot),
  'central com lembretes, respostas e comunicados');
confere(chamadasRpc.some(c => c.nome === 'aluno_notificacoes_lidas') && $('sino-num').hidden, 'abrir a central marca como lidas e zera o sino');
clicar(tela('notificacoes').querySelector('[data-acao="ir"][data-tela="aulas"]')); await espera(80);
confere(!tela('aulas').hidden, 'notificação leva à tela relacionada');

console.log('\n— Fase 2: avaliação, feedback e remarcação');
confere(/Feedback do profissional/.test(tela('aulas').textContent) && /mobilidade/.test(tela('aulas').textContent), 'feedback compartilhado aparece na aula');
clicar(tela('aulas').querySelector('[data-acao="avaliar"]')); await espera(30);
enviar('form-avaliar'); await espera(20);
confere(/1 a 5 estrelas/.test($('av-erro').textContent), 'avaliação exige escolher as estrelas');
clicar(d.querySelectorAll('.portal-estrelas-escolha button')[3]); await espera(10);
confere(d.querySelectorAll('.portal-estrelas-escolha button.on').length === 4 && d.querySelectorAll('.portal-estrelas-escolha [aria-checked="true"]').length === 1,
  'estrelas acessíveis (grupo de opções, uma marcada)');
$('av-com').value = 'Gostei muito'; enviar('form-avaliar'); await espera(100);
const chAv = chamadasRpc.filter(c => c.nome === 'aluno_avaliar_aula').at(-1);
confere(chAv?.args.p_checkin === 'ck1' && chAv.args.p_nota === 4 && /Sua avaliação/.test(tela('aulas').textContent) && !tela('aulas').querySelector('[data-acao="avaliar"]'),
  'avaliação enviada ao CRM e a aula passa a mostrar a nota', chAv);
clicar(tela('aulas').querySelector('[data-acao="remarcar"]')); await espera(60);
confere(/4 horas/.test($('modal-body').textContent) && /2 remarcação/.test($('modal-body').textContent), 'pedido de remarcação mostra as regras do contrato');
enviar('form-remarcar'); await espera(20);
confere(/motivo/.test($('rm-erro').textContent), 'remarcação exige o motivo');
$('rm-motivo').value = 'Consulta médica'; $('rm-sug').value = 'Sexta de manhã'; enviar('form-remarcar'); await espera(100);
const chRm = chamadasRpc.filter(c => c.nome === 'aluno_solicitar').at(-1);
confere(chRm?.args.p_tipo === 'remarcacao' && chRm.args.p_dados.data === dia(2) && chRm.args.p_dados.sugestao === 'Sexta de manhã'
  && /Remarcação solicitada/.test(tela('aulas').textContent), 'pedido enviado e a aula mostra "Remarcação solicitada"');

console.log('\n— Fase 2: renovação e cancelamento');
await irPara('plano'); await espera(40);
clicar(tela('plano').querySelector('[data-acao="solicitar-plano"][data-tipo="cancelamento"]')); await espera(30);
confere(/não cancela o plano sozinho/.test($('modal-body').textContent), 'cancelamento explica que é um pedido sujeito ao contrato');
$('sp-msg').value = 'Mudança de cidade'; enviar('form-sol-plano'); await espera(20);
confere(/Confirme/.test($('sp-erro').textContent), 'cancelamento pede a confirmação de ciência');
$('sp-ciente').checked = true; enviar('form-sol-plano'); await espera(100);
confere(solicitacoes[0].tipo === 'cancelamento' && !$('card-solicitacoes').hidden && /Aguardando a clínica/.test($('lista-solicitacoes').textContent)
  && /Remarcação de aula/.test($('lista-solicitacoes').textContent), 'Minhas solicitações lista os pedidos e a situação');
clicar($('lista-solicitacoes').querySelector('[data-acao="cancelar-solicitacao"]')); await espera(80);
confere(solicitacoes[0].status === 'cancelada' && /Você desistiu/.test($('lista-solicitacoes').textContent), 'aluno desiste de um pedido pendente');

console.log('\n— Segurança da tela');
confere(chamadasRpc.every(c => !Object.keys(c.args).some(k => /client|aluno|user/i.test(k) || (/id$/i.test(k) && c.nome !== 'aluno_cancelar_solicitacao'))),
  'nenhuma consulta envia id de aluno: o banco identifica pela sessão', chamadasRpc.map(c => c.nome + ':' + Object.keys(c.args)));
confere(![...d.querySelectorAll('*')].some(el => [...el.attributes].some(a => /^on/i.test(a.name))), 'nenhum atributo on* gerado nas telas');

console.log('\n— Sessão');
clicar(tela('perfil').querySelector('[data-acao="sair"]')); await espera(60);
confere(!$('tela-login').hidden && !sessao && tela('inicio').innerHTML === '', 'sair volta ao login e limpa as telas da memória');
preencher('login-cpf', '529.982.247-25'); preencher('login-senha', 'Trocada2026');
sessaoValida = false;
enviar('form-login'); await espera(100);
confere($('portal').hidden && /indisponível/.test($('login-erro').textContent) && !sessao, 'acesso suspenso/portal desligado: entra e é desconectado com aviso');
sessaoValida = true;
preencher('login-senha', 'Trocada2026'); enviar('form-login'); await espera(120);
confere(!$('portal').hidden, 'nova senha funciona no login');

console.log('\n— Erros de JavaScript');
confere(erros.length === 0, 'nenhum erro de JavaScript durante o roteiro', erros);
confere(alertas.length === 0, 'nenhum alerta inesperado', alertas);

console.log(`\n${ok} ok, ${falhas} falha(s)`);
w.close();
process.exit(falhas ? 1 : 0);
