/* =========================================================
   ARABESK | MEU PILATES — portal do aluno
   ---------------------------------------------------------
   * Mesmo banco do CRM. O aluno nunca lê tabelas: só chama as
     funções aluno_* do banco, que descobrem quem ele é pela
     sessão. Nenhuma chamada leva id de aluno no pedido.
   * Sessão própria (storageKey separado), independente do CRM.
   * Sem onclick no HTML (a CSP do portal proíbe script inline):
     botões usam data-acao e um único ouvinte de clique.
   * Nada de dado financeiro ou de saúde no cache do aparelho:
     o service worker só guarda arquivos estáticos.
   ========================================================= */

const ENV = window.ARABESK_ENV || {};
const CONFIG_OK = !!(ENV.SUPABASE_URL && ENV.SUPABASE_PUBLISHABLE_KEY && window.supabase);
const sb = CONFIG_OK
  ? window.supabase.createClient(ENV.SUPABASE_URL, ENV.SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'arabesk-aluno-auth' }
    })
  : null;

const URL_CONTATO_PADRAO = 'https://arabesk-saude.htmly.com.br/';
const INATIVIDADE_MS = 30 * 60 * 1000;
const TELAS = ['inicio', 'aulas', 'financeiro', 'plano', 'perfil', 'notificacoes'];

/* ---------- utilidades (os nomes são os que fotos.js espera) ---------- */
function escapeHtml(v){
  return String(v ?? '').replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
}
function escapeAttr(v){ return escapeHtml(v); }
function iniciais(nome){
  const p = String(nome || '?').trim().split(/\s+/);
  return ((p[0] || '?')[0] + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
}
function corSegura(c, padrao){ return /^#[0-9a-fA-F]{3,8}$/.test(String(c || '')) ? c : (padrao ?? '#1BAE8C'); }
const somenteDigitos = v => String(v ?? '').replace(/\D/g, '');

const MESES = ['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
const MESES_CURTOS = ['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
const DIAS_CURTOS = ['dom','seg','ter','qua','qui','sex','sáb'];
const DIAS_LONGOS = ['domingo','segunda-feira','terça-feira','quarta-feira','quinta-feira','sexta-feira','sábado'];

function hojeISO(){
  return new Intl.DateTimeFormat('en-CA', {timeZone:'America/Fortaleza', year:'numeric', month:'2-digit', day:'2-digit'}).format(new Date());
}
const dataDe = iso => new Date(String(iso).slice(0, 10) + 'T12:00:00');
function dataBR(iso){
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '—';
}
function dataCurta(iso){
  if(!iso) return '—';
  const d = dataDe(iso);
  return `${DIAS_CURTOS[d.getDay()]}, ${d.getDate()} ${MESES_CURTOS[d.getMonth()]}`;
}
function dataLonga(iso){
  const d = dataDe(iso);
  const t = `${DIAS_LONGOS[d.getDay()]}, ${d.getDate()} de ${MESES[d.getMonth()]}`;
  return t.charAt(0).toUpperCase() + t.slice(1);
}
function moeda(v){ return (Number(v) || 0).toLocaleString('pt-BR', {style:'currency', currency:'BRL'}); }
function primeiroNome(nome){
  const p = String(nome || '').trim().split(/\s+/)[0] || '';
  return p === p.toUpperCase() ? p.charAt(0) + p.slice(1).toLowerCase() : p;
}
function formatarCpf(v){
  const d = somenteDigitos(v).slice(0, 11);
  return d.replace(/^(\d{3})(\d)/, '$1.$2').replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d{1,2})$/, '.$1-$2');
}
function regrasSenha(s){
  const e = [];
  if(s.length < 8) e.push('ao menos 8 caracteres');
  if(s.length > 72) e.push('no máximo 72 caracteres');
  if(!/[A-Z]/.test(s)) e.push('uma letra maiúscula');
  if(!/[a-z]/.test(s)) e.push('uma letra minúscula');
  if(!/[0-9]/.test(s)) e.push('um número');
  return e;
}
function forcaSenha(s){
  if(!s) return {rotulo:'—', nivel:0};
  let p = 0;
  if(s.length >= 8) p++; if(s.length >= 12) p++; if(s.length >= 16) p++;
  if(/[A-Z]/.test(s) && /[a-z]/.test(s)) p++; if(/[0-9]/.test(s)) p++; if(/[^A-Za-z0-9]/.test(s)) p++;
  return p <= 2 ? {rotulo:'Fraca', nivel:1} : p <= 4 ? {rotulo:'Média', nivel:2} : {rotulo:'Forte', nivel:3};
}

/* ---------- servidor ---------- */
function traduzirErro(e){
  const msg = String((e && (e.message || e.error_description)) || e || 'Erro desconhecido.');
  if(/Failed to fetch|NetworkError|Load failed|fetch failed/i.test(msg)) return 'Sem conexão com a internet. Tente de novo em instantes.';
  if(/JWT expired|invalid JWT/i.test(msg)) return 'Sua sessão expirou. Entre novamente.';
  return msg;
}
async function rpc(nome, args){
  try{
    const { data, error } = await sb.rpc(nome, args || {});
    if(error){
      if(error.code === '42501') setTimeout(() => sair('Seu acesso ao portal está indisponível. Fale com a recepção da Arabesk.'), 0);
      return {ok:false, erro:traduzirErro(error)};
    }
    return {ok:true, dados:data};
  }catch(e){ return {ok:false, erro:traduzirErro(e)}; }
}
async function chamarFuncao(nome, corpo){
  try{
    const { data:{ session } } = await sb.auth.getSession();
    const r = await fetch('/api/' + nome, {
      method:'POST',
      headers:{'Content-Type':'application/json', ...(session ? {Authorization:'Bearer ' + session.access_token} : {})},
      body: JSON.stringify(corpo || {})
    });
    let json = {};
    try{ json = await r.json(); }catch{ /* sem corpo */ }
    if(!r.ok || json.erro) return {ok:false, status:r.status, erro: json.erro || ('Erro ' + r.status)};
    return {ok:true, dados:json};
  }catch(e){ return {ok:false, erro:traduzirErro(e)}; }
}

/* Fotos (bucket privado "fotos"): mesmas funções que o editor do CRM usa. */
async function urlsAssinadasFotos(caminhos){
  if(!caminhos.length) return {};
  const { data, error } = await sb.storage.from('fotos').createSignedUrls(caminhos, 3600);
  if(error) throw error;
  const out = {};
  (data || []).forEach(d => { if(d && d.signedUrl && !d.error) out[d.path] = d.signedUrl; });
  return out;
}
async function enviarArquivoFoto(pasta, id, blob){
  const caminho = `${pasta}/${id}/${crypto.randomUUID()}.${blob.type === 'image/webp' ? 'webp' : 'jpg'}`;
  const { error } = await sb.storage.from('fotos').upload(caminho, blob, {contentType: blob.type || 'image/jpeg', upsert:false, cacheControl:'3600'});
  if(error) return {ok:false, erro: /size|large/i.test(error.message || '') ? 'A imagem ficou grande demais. Tente outra foto.' : traduzirErro(error)};
  return {ok:true, caminho};
}
async function removerArquivoFoto(caminho){
  if(!caminho) return {ok:true};
  const { error } = await sb.storage.from('fotos').remove([caminho]);
  return error ? {ok:false, erro:traduzirErro(error)} : {ok:true};
}

/* ---------- estado ---------- */
let SESSAO = null;          // {clienteId, nome, foto, cor, portal}
let PUBLICO = {urlContato: URL_CONTATO_PADRAO, whatsapp:'', portalAtivo:true};
let telaAtual = null;
const cacheTela = {};       // dados da última carga de cada tela (só memória)

function config(){ return (SESSAO && SESSAO.portal) || PUBLICO; }

/* ---------- avisos, modal e entradas ---------- */
let timerAviso = null;
function avisar(msg, tipo){
  const el = document.getElementById('aviso');
  el.textContent = msg;
  el.className = 'portal-aviso visivel' + (tipo === 'erro' ? ' erro' : '');
  clearTimeout(timerAviso);
  timerAviso = setTimeout(() => { el.className = 'portal-aviso'; }, 4200);
}

let focoAntesModal = null;
function abrirModal(titulo, html){
  focoAntesModal = document.activeElement;
  document.getElementById('modal-title').textContent = titulo;
  document.getElementById('modal-body').innerHTML = html;
  document.getElementById('modal-overlay').classList.add('active');
  const primeiro = document.querySelector('#modal-body input, #modal-body button, #modal-body a, .modal-close');
  if(primeiro) primeiro.focus();
}
function fecharModal(){
  const o = document.getElementById('modal-overlay');
  if(!o.classList.contains('active')) return;
  o.classList.remove('active');
  document.getElementById('modal-body').innerHTML = '';
  if(typeof descartarEdicaoFoto === 'function') descartarEdicaoFoto();
  if(focoAntesModal && focoAntesModal.isConnected) focoAntesModal.focus();
}
document.getElementById('modal-overlay').addEventListener('click', ev => { if(ev.target.id === 'modal-overlay') fecharModal(); });
document.addEventListener('keydown', ev => {
  if(ev.key === 'Escape') fecharModal();
  if(ev.key === 'Tab' && document.getElementById('modal-overlay').classList.contains('active')){
    const f = [...document.querySelectorAll('#modal-overlay button:not([disabled]), #modal-overlay input:not([disabled]), #modal-overlay a[href], #modal-overlay select, #modal-overlay [tabindex="0"]')];
    if(!f.length) return;
    if(ev.shiftKey && document.activeElement === f[0]){ f[f.length - 1].focus(); ev.preventDefault(); }
    else if(!ev.shiftKey && document.activeElement === f[f.length - 1]){ f[0].focus(); ev.preventDefault(); }
  }
});

function mostrar(qual){
  document.getElementById('tela-carregando').classList.toggle('oculta', qual !== 'carregando');
  document.getElementById('tela-login').hidden = qual !== 'login';
  document.getElementById('tela-ativacao').hidden = qual !== 'ativacao';
  document.getElementById('portal').hidden = qual !== 'portal';
  const foco = {login:'login-cpf', ativacao:'at-cpf'}[qual];
  if(foco) setTimeout(() => document.getElementById(foco)?.focus(), 30);
}

function aplicarContatos(){
  const c = config();
  document.querySelectorAll('[data-contato="site"]').forEach(a => { a.href = c.urlContato || URL_CONTATO_PADRAO; });
}
function htmlContato(){
  const c = config();
  const zap = c.whatsapp ? `<a class="btn btn-ghost" target="_blank" rel="noopener"
      href="https://wa.me/${escapeAttr(c.whatsapp)}?text=${encodeURIComponent('Olá! Sou aluno(a) da Arabesk e gostaria de falar com a clínica.')}">💬 WhatsApp</a>` : '';
  return `<div class="portal-contato">
    <a class="btn btn-primary" data-contato="site" target="_blank" rel="noopener" href="${escapeAttr(c.urlContato || URL_CONTATO_PADRAO)}">Falar com a Arabesk</a>${zap}</div>`;
}

/* ---------- login e ativação ---------- */
function emailDoAluno(cpf){ return `${somenteDigitos(cpf)}@aluno.${ENV.LOGIN_EMAIL_DOMAIN || 'login.arabesk.app'}`; }

document.getElementById('form-login').addEventListener('submit', async ev => {
  ev.preventDefault();
  const cpf = somenteDigitos(document.getElementById('login-cpf').value);
  const senha = document.getElementById('login-senha').value;
  const erro = document.getElementById('login-erro');
  const btn = document.getElementById('btn-entrar');
  erro.textContent = '';
  if(cpf.length !== 11 || !senha){ erro.textContent = 'Informe o CPF (11 dígitos) e a senha.'; return; }
  btn.disabled = true; btn.textContent = 'Entrando…';
  try{
    const { error } = await sb.auth.signInWithPassword({email: emailDoAluno(cpf), password: senha});
    if(error){
      erro.textContent = error.status === 429 || /rate limit/i.test(error.message) ? 'Muitas tentativas. Aguarde alguns minutos e tente de novo.'
        : /invalid login credentials|banned/i.test(error.message) ? 'CPF ou senha incorretos. Se ainda não ativou o acesso, use "Primeiro acesso".'
        : traduzirErro(error);
      return;
    }
    document.getElementById('login-senha').value = '';
    await abrirSessao();
  }finally{
    btn.disabled = false; btn.textContent = 'Entrar';
  }
});

['login-cpf', 'at-cpf'].forEach(id => document.getElementById(id).addEventListener('input', ev => {
  ev.target.value = formatarCpf(ev.target.value);
}));
document.getElementById('at-ddmm').addEventListener('input', ev => { ev.target.value = somenteDigitos(ev.target.value).slice(0, 4); });
document.getElementById('at-codigo').addEventListener('input', ev => { ev.target.value = ev.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
function ligarMedidorSenha(campo, fill, rotulo){
  document.getElementById(campo)?.addEventListener('input', ev => {
    const f = forcaSenha(ev.target.value);
    document.getElementById(fill).style.width = ['0%','33%','66%','100%'][f.nivel];
    document.getElementById(fill).style.background = ['#C7594A','#C7594A','#D9A441','#1BAE8C'][f.nivel];
    document.getElementById(rotulo).textContent = f.rotulo;
  });
}
ligarMedidorSenha('at-senha', 'forca-fill', 'forca-rotulo');

document.getElementById('form-ativacao').addEventListener('submit', async ev => {
  ev.preventDefault();
  const v = id => document.getElementById(id).value;
  const erro = document.getElementById('ativacao-erro');
  const btn = document.getElementById('btn-ativar');
  erro.textContent = '';
  const cpf = somenteDigitos(v('at-cpf')), ddmm = somenteDigitos(v('at-ddmm')), codigo = v('at-codigo').trim();
  const dia = Number(ddmm.slice(0, 2)), mes = Number(ddmm.slice(2, 4));
  if(cpf.length !== 11){ erro.textContent = 'Informe o CPF com 11 dígitos.'; return; }
  if(ddmm.length !== 4 || dia < 1 || dia > 31 || mes < 1 || mes > 12){ erro.textContent = 'Informe dia e mês do nascimento no formato DDMM (ex.: 1508).'; return; }
  if(codigo.length < 6){ erro.textContent = 'Informe o código de ativação entregue pela recepção.'; return; }
  const regras = regrasSenha(v('at-senha'));
  if(regras.length){ erro.textContent = 'A senha precisa de: ' + regras.join(', ') + '.'; return; }
  if(v('at-senha') !== v('at-senha2')){ erro.textContent = 'As duas senhas não são iguais.'; return; }

  btn.disabled = true; btn.textContent = 'Ativando…';
  try{
    const r = await chamarFuncao('aluno-ativar', {cpf, ddmm, codigo, senha: v('at-senha')});
    if(!r.ok){ erro.textContent = r.erro; return; }
    const { error } = await sb.auth.signInWithPassword({email: r.dados.email, password: v('at-senha')});
    ['at-senha', 'at-senha2', 'at-codigo', 'at-ddmm'].forEach(id => { document.getElementById(id).value = ''; });
    if(error){ mostrar('login'); document.getElementById('login-erro').textContent = 'Acesso ativado. Entre com seu CPF e a nova senha.'; return; }
    await abrirSessao('Acesso ativado. Bem-vindo(a)! 🎉');
  }finally{
    btn.disabled = false; btn.textContent = 'Ativar meu acesso';
  }
});

async function abrirSessao(boasVindas){
  const r = await rpc('aluno_sessao');
  if(!r.ok || !r.dados || !r.dados.ok){
    await sb.auth.signOut();
    mostrar('login');
    document.getElementById('login-erro').textContent = r.ok
      ? 'Seu acesso ao portal está indisponível. Fale com a recepção da Arabesk.' : r.erro;
    return false;
  }
  SESSAO = r.dados;
  aplicarContatos();
  pintarAvatarTopo();
  atualizarSino(SESSAO.naoLidas);
  mostrar('portal');
  if(!TELAS.includes(rotaAtual())) history.replaceState(null, '', '#/inicio');
  renderRota();
  if(boasVindas) avisar(boasVindas);
  reiniciarInatividade();
  return true;
}

async function sair(motivo){
  SESSAO = null;
  Object.keys(cacheTela).forEach(k => delete cacheTela[k]);
  document.querySelectorAll('#portal-conteudo .tela').forEach(s => { s.innerHTML = ''; });
  fecharModal();
  if(typeof limparCacheFotos === 'function') limparCacheFotos();
  clearTimeout(timerInatividade);
  try{ await sb.auth.signOut(); }catch{ /* sessão já inválida */ }
  mostrar('login');
  document.getElementById('login-erro').textContent = typeof motivo === 'string' ? motivo : '';
}

/* Sem uso por 30 minutos, a sessão fecha (aparelho emprestado, tablet da recepção). */
let timerInatividade = null;
function reiniciarInatividade(){
  clearTimeout(timerInatividade);
  if(!SESSAO) return;
  timerInatividade = setTimeout(() => sair('Sua sessão foi encerrada após 30 minutos sem uso.'), INATIVIDADE_MS);
}
['pointerdown', 'keydown', 'scroll'].forEach(t => document.addEventListener(t, () => { if(SESSAO) reiniciarInatividade(); }, {passive:true}));

/* ---------- navegação ---------- */
function rotaAtual(){ return (location.hash.match(/^#\/([a-z]+)/) || [])[1] || 'inicio'; }
function irPara(tela){
  if(location.hash === '#/' + tela) renderRota(); else location.hash = '#/' + tela;
}
window.addEventListener('hashchange', () => { if(SESSAO) renderRota(); });

function renderRota(){
  const tela = TELAS.includes(rotaAtual()) ? rotaAtual() : 'inicio';
  telaAtual = tela;
  document.querySelectorAll('#portal-conteudo .tela').forEach(s => { s.hidden = s.dataset.tela !== tela; });
  document.querySelectorAll('.portal-nav button').forEach(b => {
    if(b.dataset.tela === tela) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  window.scrollTo(0, 0);
  ({inicio:renderInicio, aulas:renderAulas, financeiro:renderFinanceiro, plano:renderPlano, perfil:renderPerfil,
    notificacoes:renderNotificacoes})[tela]();
}

function secao(tela){ return document.querySelector(`#portal-conteudo .tela[data-tela="${tela}"]`); }
function htmlEsqueleto(n){
  return `<div aria-hidden="true">${Array.from({length: n || 3}, () =>
    `<div class="card portal-card"><span class="barra-esqueleto"></span><span class="barra-esqueleto curta" style="margin-top:12px"></span></div>`).join('')}</div>`;
}
function htmlErro(msg, tela){
  return `<div class="vazio-sec" role="alert">Não foi possível carregar agora. ${escapeHtml(msg)}<br>
    <button type="button" class="btn btn-ghost btn-mini" style="margin-top:10px" data-acao="ir" data-tela="${tela}">Tentar novamente</button></div>`;
}
/* Mostra o que já está em memória enquanto busca de novo (sem piscar). */
async function carregar(tela, buscar, pintar, cabecalho){
  const alvo = secao(tela);
  if(!cacheTela[tela]) alvo.innerHTML = (cabecalho || '') + htmlEsqueleto();
  else pintar(cacheTela[tela]);
  const r = await buscar();
  if(telaAtual !== tela) return;
  if(!r.ok){ if(!cacheTela[tela]) alvo.innerHTML = (cabecalho || '') + htmlErro(r.erro, tela); else avisar(r.erro, 'erro'); return; }
  cacheTela[tela] = r.dados;
  pintar(r.dados);
}

function htmlAvatarPortal(tam){
  return htmlAvatar(SESSAO.nome, SESSAO.foto, {tamanho: tam, cor: SESSAO.cor});
}
function pintarAvatarTopo(){
  const b = document.getElementById('topo-avatar');
  b.innerHTML = htmlAvatarPortal('md');
  carregarFotos(b);
}

/* ---------- rótulos ---------- */
const SIT_PLANO = {ativo:['Ativo','concluido'], vencendo:['Próximo do vencimento','agendado'], encerrado:['Encerrado','cancelado'], suspenso:['Suspenso','cancelado']};
const SIT_FIN = {em_dia:['Em dia','concluido'], sem_pendencias:['Sem pendências','concluido'], em_atraso:['Em atraso','cancelado']};
const SIT_PARCELA = {pago:['Paga','concluido'], aberto:['Em aberto','agendado'], vencido:['Vencida','cancelado'], cancelado:['Cancelada','neutro']};
const SIT_AULA = {realizada:['Realizada','concluido'], agendada:['Agendada','agendado'], falta:['Falta','cancelado'],
                  reposta:['Reposição','reposicao'], cancelada:['Cancelada','neutro'], sem_registro:['Sem registro','neutro']};
const pill = (mapa, chave, rotulo) => {
  const [r, c] = mapa[chave] || [chave || '—', 'neutro'];
  return `<span class="pill ${c}">${escapeHtml(rotulo || r)}</span>`;
};

/* ---------- INÍCIO ---------- */
function renderInicio(){
  const cab = `<div class="portal-saudacao">
      <h1 id="titulo-inicio">Olá, ${escapeHtml(primeiroNome(SESSAO.nome))}! 👋</h1>
      <p>Que bom ter você por aqui. Vamos acompanhar sua jornada de movimento?</p></div>`;
  carregar('inicio', () => rpc('aluno_resumo'), d => {
    const pl = d.plano, au = d.aulas || {}, fin = d.financeiro || {}, px = d.proximaAula;
    if(d.naoLidas !== undefined) atualizarSino(d.naoLidas);
    secao('inicio').innerHTML = cab + `
      <div class="portal-grade">
        <article class="card portal-card">
          <div class="portal-card-cab"><h2>Meu plano</h2>${pl ? pill(SIT_PLANO, pl.situacao) : ''}</div>
          ${pl ? `<div class="portal-destaque">${escapeHtml(pl.nome)}</div>
            <dl class="portal-dados">
              ${pl.frequenciaSemanal ? `<div><dt>Aulas por semana</dt><dd>${escapeHtml(pl.frequenciaSemanal)}</dd></div>` : ''}
              <div><dt>Início</dt><dd>${dataBR(pl.dataInicio)}</dd></div>
              <div><dt>Término</dt><dd>${dataBR(pl.dataFim)}</dd></div>
            </dl>
            <button type="button" class="portal-link" data-acao="ir" data-tela="plano">Ver plano e contrato ›</button>`
          : `<p class="portal-vazio-txt">Você ainda não tem um plano registrado. Fale com a recepção para contratar.</p>`}
        </article>

        <article class="card portal-card">
          <div class="portal-card-cab"><h2>Minhas aulas</h2></div>
          <div class="portal-numeros">
            <div><b>${au.realizadas ?? 0}</b><span>realizadas${au.previstas ? ` de ${au.previstas} previstas` : ''}</span></div>
            <div><b>${au.faltas ?? 0}</b><span>faltas</span></div>
            <div><b>${au.reposicoes ?? 0}</b><span>reposições</span></div>
          </div>
          ${au.desde ? `<p class="password-hint">Desde ${dataBR(au.desde)}.</p>` : ''}
          <button type="button" class="portal-link" data-acao="ir" data-tela="aulas">Ver calendário ›</button>
        </article>

        <article class="card portal-card">
          <div class="portal-card-cab"><h2>Financeiro</h2>${pill(SIT_FIN, fin.situacao)}</div>
          ${fin.proximo ? `<dl class="portal-dados">
              <div><dt>Próximo vencimento</dt><dd>${dataBR(fin.proximo.vencimento)}</dd></div>
              <div><dt>Valor</dt><dd>${moeda(fin.proximo.valor)}</dd></div></dl>`
            : `<p class="portal-vazio-txt">Nenhuma mensalidade em aberto.</p>`}
          ${fin.vencidas ? `<p class="portal-alerta">${fin.vencidas} mensalidade(s) vencida(s), total de ${moeda(fin.totalVencido)}.</p>` : ''}
          <button type="button" class="portal-link" data-acao="ir" data-tela="financeiro">Ver mensalidades ›</button>
        </article>

        <article class="card portal-card portal-card-proxima">
          <div class="portal-card-cab"><h2>Próxima aula</h2></div>
          ${px ? `<div class="portal-destaque">${escapeHtml(dataLonga(px.data))}</div>
              <dl class="portal-dados">
                <div><dt>Horário</dt><dd>${escapeHtml(px.hora || '—')}</dd></div>
                <div><dt>Modalidade</dt><dd>${escapeHtml(px.modalidade || 'Pilates')}</dd></div>
                ${px.instrutor ? `<div><dt>Instrutor</dt><dd>${escapeHtml(px.instrutor)}</dd></div>` : ''}
                ${px.turma ? `<div><dt>Turma</dt><dd>${escapeHtml(px.turma)}</dd></div>` : ''}
              </dl>`
            : `<p class="portal-vazio-txt">Nenhuma aula agendada nos próximos 60 dias.</p>`}
        </article>
      </div>
      ${htmlContato()}`;
  }, cab);
}

/* ---------- AULAS ---------- */
let mesAulas = null; // 'AAAA-MM'
let diaAulas = null; // 'AAAA-MM-DD' selecionado no calendário

function renderAulas(){
  if(!mesAulas) mesAulas = hojeISO().slice(0, 7);
  const [a, m] = mesAulas.split('-').map(Number);
  const de = `${mesAulas}-01`;
  const ate = new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
  const chave = 'aulas:' + mesAulas;
  const cab = `<div class="portal-titulo"><h1 id="titulo-aulas">Minhas aulas</h1></div>`;
  const alvo = secao('aulas');
  const pintar = itens => { alvo.innerHTML = cab + htmlCalendario(itens) + htmlListaAulas(itens); };
  if(cacheTela[chave]) pintar(cacheTela[chave]);
  else alvo.innerHTML = cab + htmlEsqueleto(2);
  rpc('aluno_aulas', {p_de: de, p_ate: ate}).then(r => {
    if(telaAtual !== 'aulas' || mesAulas !== chave.slice(6)) return;
    if(!r.ok){ if(!cacheTela[chave]) alvo.innerHTML = cab + htmlErro(r.erro, 'aulas'); return; }
    cacheTela[chave] = r.dados || [];
    pintar(cacheTela[chave]);
  });
}

function htmlCalendario(itens){
  const [a, m] = mesAulas.split('-').map(Number);
  const primeiro = new Date(Date.UTC(a, m - 1, 1));
  const dias = new Date(Date.UTC(a, m, 0)).getUTCDate();
  const desloc = (primeiro.getUTCDay() + 6) % 7; // segunda primeiro
  const hoje = hojeISO();
  const porDia = {};
  itens.forEach(i => { (porDia[i.data] ||= []).push(i.status); });
  const celulas = [];
  for(let i = 0; i < desloc; i++) celulas.push('<span class="cal-vazio"></span>');
  for(let d = 1; d <= dias; d++){
    const iso = `${mesAulas}-${String(d).padStart(2, '0')}`;
    const st = [...new Set(porDia[iso] || [])];
    const rot = st.length ? ` — ${st.map(s => (SIT_AULA[s] || [s])[0]).join(', ')}` : '';
    celulas.push(`<button type="button" class="cal-dia${iso === hoje ? ' hoje' : ''}${iso === diaAulas ? ' sel' : ''}${st.length ? ' tem' : ''}"
      data-acao="dia-aulas" data-dia="${iso}" aria-pressed="${iso === diaAulas}" aria-label="${d} de ${MESES[m - 1]}${escapeAttr(rot)}">
      <span>${d}</span><span class="cal-pontos">${st.map(s => `<i class="pt-${s}"></i>`).join('')}</span></button>`);
  }
  return `<div class="card portal-card portal-cal">
    <div class="portal-cal-cab">
      <button type="button" class="cal-nav-btn" data-acao="mes-aulas" data-passo="-1" aria-label="Mês anterior">‹</button>
      <h2 aria-live="polite">${MESES[m - 1].charAt(0).toUpperCase() + MESES[m - 1].slice(1)} de ${a}</h2>
      <button type="button" class="cal-nav-btn" data-acao="mes-aulas" data-passo="1" aria-label="Próximo mês">›</button>
    </div>
    <div class="portal-cal-grade" role="group" aria-label="Dias do mês">
      ${['S','T','Q','Q','S','S','D'].map(l => `<span class="cal-sem" aria-hidden="true">${l}</span>`).join('')}
      ${celulas.join('')}
    </div>
    <div class="portal-legenda">
      ${['realizada','agendada','falta','reposta','cancelada'].map(s => `<span><i class="pt-${s}"></i>${SIT_AULA[s][0]}</span>`).join('')}
    </div>
  </div>`;
}

function htmlListaAulas(itens){
  const lista = (diaAulas ? itens.filter(i => i.data === diaAulas) : itens).slice()
    .sort((x, y) => (x.data + x.hora).localeCompare(y.data + y.hora));
  const titulo = diaAulas ? dataLonga(diaAulas) : 'Aulas do mês';
  const corpo = lista.length ? `<ul class="portal-lista">${lista.map(i => `
      <li class="portal-aula st-${escapeAttr(i.status)}">
        <div class="portal-aula-linha">
          <div class="portal-aula-data"><b>${dataDe(i.data).getDate()}</b><span>${DIAS_CURTOS[dataDe(i.data).getDay()]}</span></div>
          <div class="portal-aula-info">
            <div class="portal-aula-tit">${escapeHtml(i.hora || 'Horário a confirmar')} · ${escapeHtml(i.modalidade || 'Pilates')}</div>
            <div class="portal-aula-sub">${[i.instrutor ? 'com ' + i.instrutor : '', i.origem === 'turma' && i.detalhe ? 'Turma ' + i.detalhe : ''].filter(Boolean).map(escapeHtml).join(' · ')}</div>
          </div>
          ${pill(SIT_AULA, i.status, i.status === 'falta' && i.detalhe ? i.detalhe : null)}
        </div>
        ${htmlExtrasAula(i)}
      </li>`).join('')}</ul>`
    : `<p class="portal-vazio-txt">${diaAulas ? 'Nenhuma aula neste dia.' : 'Nenhuma aula registrada neste mês.'}</p>`;
  return `<div class="card portal-card">
    <div class="portal-card-cab"><h2>${escapeHtml(titulo)}</h2>
      ${diaAulas ? '<button type="button" class="portal-link" data-acao="dia-aulas" data-dia="">Ver o mês todo</button>' : ''}</div>
    ${corpo}
    <p class="password-hint">Faltas e reposições seguem as regras do seu contrato (veja em Meu Plano).
      ${config().remarcacoes ? 'Remarcações são pedidos: a clínica confirma o novo horário.' : 'Para remarcar, fale com a recepção.'}</p>
  </div>`;
}

/* ---------- FINANCEIRO ---------- */
let filtroFinPeriodo = '12', filtroFinSituacao = 'todas';

function renderFinanceiro(){
  const cab = `<div class="portal-titulo"><h1 id="titulo-financeiro">Financeiro</h1></div>`;
  carregar('financeiro', () => rpc('aluno_financeiro'), d => {
    secao('financeiro').innerHTML = cab + `
      <article class="card portal-card">
        <div class="portal-card-cab"><h2>Situação</h2>${pill(SIT_FIN, d.situacao)}</div>
        <dl class="portal-dados">
          <div><dt>Próximo vencimento</dt><dd>${d.proximo ? dataBR(d.proximo.vencimento) : '—'}</dd></div>
          <div><dt>Valor</dt><dd>${d.proximo ? moeda(d.proximo.valor) : '—'}</dd></div>
          ${d.vencidas ? `<div><dt>Vencidas</dt><dd class="portal-negativo">${d.vencidas} · ${moeda(d.totalVencido)}</dd></div>` : ''}
        </dl>
        <p class="password-hint">O pagamento é feito diretamente com a clínica (PIX, cartão ou outra forma combinada).
          Em caso de dúvida sobre um valor, fale com a Arabesk.</p>
      </article>
      <div class="portal-filtros" role="group" aria-label="Filtrar mensalidades">
        <select id="fin-periodo" aria-label="Período">
          ${[['3','Últimos 3 meses'],['6','Últimos 6 meses'],['12','Últimos 12 meses'],['todos','Todo o período']]
            .map(([v, t]) => `<option value="${v}"${filtroFinPeriodo === v ? ' selected' : ''}>${t}</option>`).join('')}
        </select>
        <select id="fin-situacao" aria-label="Situação">
          ${[['todas','Todas as situações'],['aberto','Em aberto'],['vencido','Vencidas'],['pago','Pagas'],['cancelado','Canceladas']]
            .map(([v, t]) => `<option value="${v}"${filtroFinSituacao === v ? ' selected' : ''}>${t}</option>`).join('')}
        </select>
      </div>
      <div id="fin-lista">${htmlParcelas(d.itens || [])}</div>`;
  }, cab);
}

function htmlParcelas(itens){
  let lista = itens;
  if(filtroFinPeriodo !== 'todos'){
    const lim = dataDe(hojeISO()); lim.setMonth(lim.getMonth() - Number(filtroFinPeriodo));
    const corte = lim.toISOString().slice(0, 10);
    /* Futuras sempre aparecem; o período limita só o passado. */
    lista = lista.filter(p => !p.vencimento || p.vencimento >= corte);
  }
  if(filtroFinSituacao !== 'todas') lista = lista.filter(p => p.status === filtroFinSituacao);
  if(!lista.length) return `<div class="vazio-sec">Nenhuma mensalidade com esses filtros.</div>`;
  return `<div class="card portal-card portal-tabela-card">
    <table class="portal-tabela">
      <thead><tr><th>Data</th><th>Descrição</th><th class="num">Valor</th><th>Situação</th></tr></thead>
      <tbody>${lista.map(p => `<tr>
        <td data-rotulo="Vencimento">${dataBR(p.vencimento)}${p.pagoEm ? `<small>pago em ${dataBR(p.pagoEm)}</small>` : ''}</td>
        <td data-rotulo="Descrição">${escapeHtml(p.descricao)}</td>
        <td data-rotulo="Valor" class="num">${moeda(p.valor)}</td>
        <td data-rotulo="Situação">${pill(SIT_PARCELA, p.status)}</td></tr>`).join('')}</tbody>
    </table></div>`;
}
document.addEventListener('change', ev => {
  if(ev.target.id === 'fin-periodo' || ev.target.id === 'fin-situacao'){
    filtroFinPeriodo = document.getElementById('fin-periodo').value;
    filtroFinSituacao = document.getElementById('fin-situacao').value;
    document.getElementById('fin-lista').innerHTML = htmlParcelas((cacheTela.financeiro || {}).itens || []);
  }
});

/* ---------- MEU PLANO ---------- */
function renderPlano(){
  const cab = `<div class="portal-titulo"><h1 id="titulo-plano">Meu plano</h1></div>`;
  carregar('plano', () => rpc('aluno_plano'), d => {
    const pl = d.plano, c = d.contrato;
    const regras = c && c.regras ? [
      c.regras.prazoAvisoFaltaHoras != null ? `Avise faltas com pelo menos <b>${c.regras.prazoAvisoFaltaHoras} horas</b> de antecedência.` : '',
      c.regras.limiteRemarcacoesMes != null ? `Até <b>${c.regras.limiteRemarcacoesMes} remarcação(ões)</b> por mês.` : '',
      c.regras.prazoReposicaoDias != null ? `Reposição em até <b>${c.regras.prazoReposicaoDias} dias</b>.` : '',
      c.regras.toleranciaAtrasoMinutos != null ? `Tolerância de atraso de <b>${c.regras.toleranciaAtrasoMinutos} minutos</b>.` : ''
    ].filter(Boolean) : [];
    const mensal = c && c.parcelas ? c.valorTotal / c.parcelas : null;
    secao('plano').innerHTML = cab + (pl ? `
      <article class="card portal-card">
        <div class="portal-card-cab"><h2>${escapeHtml(pl.nome)}</h2>${pill(SIT_PLANO, pl.situacao)}</div>
        <dl class="portal-dados portal-dados-2">
          <div><dt>Modalidade</dt><dd>${escapeHtml((c && c.modalidade) || 'Pilates')}</dd></div>
          ${c && c.meses ? `<div><dt>Duração</dt><dd>${c.meses} ${c.meses > 1 ? 'meses' : 'mês'}</dd></div>` : ''}
          ${(pl.frequenciaSemanal || (c && c.frequenciaSemanal)) ? `<div><dt>Frequência</dt><dd>${pl.frequenciaSemanal || c.frequenciaSemanal}x por semana</dd></div>` : ''}
          ${c ? `<div><dt>Valor contratado</dt><dd>${moeda(c.valorTotal)}${mensal ? `<small>${c.parcelas}x de ${moeda(mensal)}</small>` : ''}</dd></div>`
              : (pl.valor ? `<div><dt>Valor</dt><dd>${moeda(pl.valor)}</dd></div>` : '')}
          <div><dt>Início</dt><dd>${dataBR(pl.dataInicio)}</dd></div>
          <div><dt>Encerramento</dt><dd>${dataBR(pl.dataFim)}</dd></div>
          ${c && c.diaVencimento ? `<div><dt>Vencimento</dt><dd>todo dia ${c.diaVencimento}</dd></div>` : ''}
          ${pl.aulasContratadas ? `<div><dt>Aulas</dt><dd>${pl.aulasUtilizadas || 0} de ${pl.aulasContratadas} usadas</dd></div>` : ''}
        </dl>
        ${pl.turmas && pl.turmas.length ? `<h3 class="portal-sub">Seus horários</h3><ul class="portal-turmas">
          ${pl.turmas.map(t => `<li><b>${escapeHtml(t.dia)}</b> às ${escapeHtml(t.horario)}${t.nome ? ` <span>· ${escapeHtml(t.nome)}</span>` : ''}</li>`).join('')}</ul>` : ''}
      </article>` : `<div class="vazio-sec">Você ainda não tem um plano registrado.</div>`) + `
      <article class="card portal-card">
        <div class="portal-card-cab"><h2>Contrato</h2>${c ? `<span class="pill ${c.status === 'assinado' ? 'concluido' : 'neutro'}">${c.status === 'assinado' ? 'Assinado' : c.status === 'substituido' ? 'Substituído' : 'Em andamento'}</span>` : ''}</div>
        ${c ? `<p class="portal-contrato-num">Contrato <b>${escapeHtml(c.numero)}</b>${c.dataAssinatura ? ` · assinado em ${dataBR(c.dataAssinatura)}` : ''}</p>
          ${regras.length ? `<h3 class="portal-sub">Faltas e reposições</h3><ul class="portal-regras">${regras.map(r => `<li>${r}</li>`).join('')}</ul>` : ''}
          ${c.downloadHabilitado && c.temPdf ? `<div class="portal-acoes">
              <button type="button" class="btn btn-primary" data-acao="contrato" data-id="${escapeAttr(c.id)}" data-tipo="contrato">Visualizar meu contrato</button>
              ${c.temViaAssinada ? `<button type="button" class="btn btn-ghost" data-acao="contrato" data-id="${escapeAttr(c.id)}" data-tipo="via">Via assinada</button>` : ''}</div>
              <p class="password-hint">O link do arquivo vale por 2 minutos e cada acesso fica registrado.</p>`
            : `<p class="portal-vazio-txt">O arquivo do contrato não está disponível pelo app. Solicite o documento à clínica.</p>`}`
          : `<p class="portal-vazio-txt">Não encontramos um contrato assinado vinculado a você. Se você já assinou, solicite o documento à clínica.</p>`}
      </article>
      <article class="card portal-card">
        <div class="portal-card-cab"><h2>Renovação ou cancelamento</h2></div>
        ${config().solicitacoesPlano ? `
          <p class="portal-vazio-txt">Envie um pedido para a clínica. Nada muda até a Arabesk responder, e as condições seguem o seu contrato.</p>
          <div class="portal-acoes">
            <button type="button" class="btn btn-primary" data-acao="solicitar-plano" data-tipo="renovacao">Solicitar renovação</button>
            <button type="button" class="btn btn-ghost" data-acao="solicitar-plano" data-tipo="cancelamento">Solicitar cancelamento</button>
          </div>`
          : `<p class="portal-vazio-txt">Para renovar ou cancelar seu plano, fale com a Arabesk. As condições seguem o seu contrato.</p>${htmlContato()}`}
      </article>
      <article class="card portal-card" id="card-solicitacoes" hidden>
        <div class="portal-card-cab"><h2>Minhas solicitações</h2></div>
        <div id="lista-solicitacoes"></div>
      </article>`;
    pintarSolicitacoes();
  }, cab);
}

/* ---------- solicitações (remarcação, renovação, cancelamento) ---------- */
const TIPO_SOL = {remarcacao:'Remarcação de aula', renovacao:'Renovação do plano', cancelamento:'Cancelamento do plano'};
const SIT_SOL = {pendente:['Aguardando a clínica','agendado'], aprovada:['Aprovada','concluido'], recusada:['Recusada','cancelado'], cancelada:['Você desistiu','neutro']};

async function pintarSolicitacoes(){
  const r = await rpc('aluno_solicitacoes');
  const card = document.getElementById('card-solicitacoes');
  if(!card || !r.ok) return;
  const lista = r.dados || [];
  card.hidden = !lista.length;
  document.getElementById('lista-solicitacoes').innerHTML = `<ul class="portal-lista">${lista.map(x => `
    <li class="portal-solicitacao">
      <div class="portal-card-cab"><b>${TIPO_SOL[x.tipo] || escapeHtml(x.tipo)}</b>${pill(SIT_SOL, x.status)}</div>
      ${x.tipo === 'remarcacao' ? `<div class="portal-aula-sub">Aula de ${dataBR(x.aulaData)} às ${escapeHtml(x.aulaHora || '')}</div>` : ''}
      ${x.resposta ? `<div class="portal-resposta"><b>Resposta da clínica:</b> ${escapeHtml(x.resposta)}</div>` : ''}
      <div class="portal-aula-sub">Enviada em ${dataBR(x.criadaEm)}</div>
      ${x.status === 'pendente' ? `<button type="button" class="portal-link" data-acao="cancelar-solicitacao" data-id="${escapeAttr(x.id)}">Desistir deste pedido</button>` : ''}
    </li>`).join('')}</ul>`;
}

function abrirSolicitarPlano(tipo){
  const cancel = tipo === 'cancelamento';
  abrirModal(cancel ? 'Solicitar cancelamento' : 'Solicitar renovação', `
    <form id="form-sol-plano" novalidate>
      ${cancel ? `<div class="portal-alerta" style="margin:0 0 14px">O cancelamento segue as condições do seu contrato (prazos e
        eventual multa rescisória). Este pedido <b>não cancela o plano sozinho</b>: a clínica vai analisar e falar com você.</div>` : `
        <p class="portal-vazio-txt" style="margin-top:0">A clínica vai preparar a renovação e falar com você sobre o novo contrato.</p>`}
      <div class="field"><label for="sp-msg">${cancel ? 'Motivo do cancelamento' : 'Mensagem para a clínica (opcional)'}</label>
        <textarea id="sp-msg" rows="4" maxlength="1000"></textarea></div>
      ${cancel ? `<label class="portal-check"><input type="checkbox" id="sp-ciente"> Entendi que o pedido será analisado conforme o contrato.</label>` : ''}
      <div id="sp-erro" class="portal-erro" role="alert"></div>
      <button type="submit" class="btn btn-primary portal-largo">Enviar pedido</button>
    </form>`);
  document.getElementById('form-sol-plano').addEventListener('submit', async ev => {
    ev.preventDefault();
    const erro = document.getElementById('sp-erro');
    const msg = document.getElementById('sp-msg').value.trim();
    if(cancel && !msg){ erro.textContent = 'Conte o motivo para a clínica.'; return; }
    if(cancel && !document.getElementById('sp-ciente').checked){ erro.textContent = 'Confirme que entendeu como o pedido é analisado.'; return; }
    const btn = ev.target.querySelector('button[type=submit]'); btn.disabled = true;
    const r = await rpc('aluno_solicitar', {p_tipo: tipo, p_dados: {mensagem: msg}});
    btn.disabled = false;
    if(!r.ok){ erro.textContent = r.erro; return; }
    fecharModal(); avisar('Pedido enviado. A clínica vai responder por aqui.');
    pintarSolicitacoes();
  });
}

async function cancelarSolicitacao(id){
  const r = await rpc('aluno_cancelar_solicitacao', {p_id: id});
  if(!r.ok){ avisar(r.erro, 'erro'); return; }
  avisar('Pedido cancelado.');
  Object.keys(cacheTela).filter(k => k.startsWith('aulas:')).forEach(k => delete cacheTela[k]);
  pintarSolicitacoes();
}

/* ---------- avaliação, feedback e remarcação nas aulas ---------- */
const ROTULO_REMARCACAO = {pendente:'Remarcação solicitada', aprovada:'Remarcação aprovada', recusada:'Remarcação recusada'};

function htmlExtrasAula(i){
  const partes = [];
  if(i.feedback) partes.push(`<div class="portal-feedback"><b>💬 Feedback do profissional</b><p>${escapeHtml(i.feedback)}</p></div>`);
  if(i.avaliacao) partes.push(`<div class="portal-avaliado">Sua avaliação: <span class="portal-estrelas" aria-label="${i.avaliacao.nota} de 5 estrelas">${'★'.repeat(i.avaliacao.nota)}<span class="apagadas">${'★'.repeat(5 - i.avaliacao.nota)}</span></span></div>`);
  else if(i.podeAvaliar) partes.push(`<button type="button" class="btn btn-ghost btn-mini" data-acao="avaliar" data-ref="${escapeAttr(i.ref)}" data-data="${escapeAttr(i.data)}" data-hora="${escapeAttr(i.hora)}">⭐ Avaliar aula</button>`);
  if(i.solicitacao && ROTULO_REMARCACAO[i.solicitacao]) partes.push(`<span class="pill ${(SIT_SOL[i.solicitacao] || [])[1] || 'neutro'}">${ROTULO_REMARCACAO[i.solicitacao]}</span>`);
  if(i.podeRemarcar && (!i.solicitacao || i.solicitacao === 'recusada'))
    partes.push(`<button type="button" class="btn btn-ghost btn-mini" data-acao="remarcar" data-data="${escapeAttr(i.data)}" data-hora="${escapeAttr(i.hora)}">↺ Solicitar remarcação</button>`);
  return partes.length ? `<div class="portal-aula-extras">${partes.join('')}</div>` : '';
}

function invalidarAulas(){ Object.keys(cacheTela).filter(k => k.startsWith('aulas:')).forEach(k => delete cacheTela[k]); }

function abrirAvaliacao(el){
  abrirModal('Avaliar aula', `
    <form id="form-avaliar" novalidate>
      <p class="portal-vazio-txt" style="margin-top:0">Aula de ${escapeHtml(dataLonga(el.dataset.data))}${el.dataset.hora ? ' às ' + escapeHtml(el.dataset.hora) : ''}.</p>
      <div class="portal-estrelas-escolha" role="radiogroup" aria-label="Nota de 1 a 5 estrelas">
        ${[1, 2, 3, 4, 5].map(n => `<button type="button" role="radio" aria-checked="false" aria-label="${n} estrela${n > 1 ? 's' : ''}" data-nota="${n}">★</button>`).join('')}
      </div>
      <div class="field"><label for="av-com">Comentário (opcional)</label><textarea id="av-com" rows="3" maxlength="500"
        placeholder="Conte o que achou da aula"></textarea></div>
      <p class="password-hint">Sua avaliação vai para a equipe da Arabesk e não pode ser alterada depois.</p>
      <div id="av-erro" class="portal-erro" role="alert"></div>
      <button type="submit" class="btn btn-primary portal-largo">Enviar avaliação</button>
    </form>`);
  let nota = 0;
  const botoes = [...document.querySelectorAll('.portal-estrelas-escolha button')];
  const marcar = n => { nota = n; botoes.forEach(b => { const on = Number(b.dataset.nota) <= n;
    b.classList.toggle('on', on); b.setAttribute('aria-checked', String(Number(b.dataset.nota) === n)); }); };
  botoes.forEach(b => b.addEventListener('click', () => marcar(Number(b.dataset.nota))));
  document.querySelector('.portal-estrelas-escolha').addEventListener('keydown', ev => {
    if(ev.key === 'ArrowRight' || ev.key === 'ArrowUp'){ marcar(Math.min(5, nota + 1)); botoes[nota - 1].focus(); ev.preventDefault(); }
    if(ev.key === 'ArrowLeft' || ev.key === 'ArrowDown'){ marcar(Math.max(1, nota - 1)); botoes[nota - 1].focus(); ev.preventDefault(); }
  });
  document.getElementById('form-avaliar').addEventListener('submit', async ev => {
    ev.preventDefault();
    if(!nota){ document.getElementById('av-erro').textContent = 'Escolha de 1 a 5 estrelas.'; return; }
    const btn = ev.target.querySelector('button[type=submit]'); btn.disabled = true;
    const r = await rpc('aluno_avaliar_aula', {p_checkin: el.dataset.ref, p_nota: nota, p_comentario: document.getElementById('av-com').value.trim() || null});
    btn.disabled = false;
    if(!r.ok){ document.getElementById('av-erro').textContent = r.erro; return; }
    fecharModal(); avisar('Avaliação enviada. Obrigado! 💚');
    invalidarAulas(); renderAulas();
  });
}

async function abrirRemarcacao(el){
  if(!cacheTela.plano){ const r = await rpc('aluno_plano'); if(r.ok) cacheTela.plano = r.dados; }
  const reg = (cacheTela.plano && cacheTela.plano.contrato && cacheTela.plano.contrato.regras) || {};
  abrirModal('Solicitar remarcação', `
    <form id="form-remarcar" novalidate>
      <p class="portal-vazio-txt" style="margin-top:0">Aula de <b>${escapeHtml(dataLonga(el.dataset.data))}${el.dataset.hora ? ' às ' + escapeHtml(el.dataset.hora) : ''}</b>.</p>
      ${reg.prazoAvisoFaltaHoras != null || reg.limiteRemarcacoesMes != null ? `<ul class="portal-regras" style="margin-bottom:14px">
        ${reg.prazoAvisoFaltaHoras != null ? `<li>Pedido com pelo menos <b>${reg.prazoAvisoFaltaHoras} horas</b> de antecedência.</li>` : ''}
        ${reg.limiteRemarcacoesMes != null ? `<li>Até <b>${reg.limiteRemarcacoesMes} remarcação(ões)</b> por mês.</li>` : ''}</ul>` : ''}
      <div class="field"><label for="rm-motivo">Motivo</label><textarea id="rm-motivo" rows="3" maxlength="1000"></textarea></div>
      <div class="field"><label for="rm-sug">Dia e horário de preferência (opcional)</label>
        <input id="rm-sug" maxlength="300" placeholder="Ex.: sexta-feira de manhã"></div>
      <p class="password-hint">É um pedido: a aula só muda quando a clínica confirmar. Você recebe a resposta nas notificações.</p>
      <div id="rm-erro" class="portal-erro" role="alert"></div>
      <button type="submit" class="btn btn-primary portal-largo">Enviar pedido</button>
    </form>`);
  document.getElementById('form-remarcar').addEventListener('submit', async ev => {
    ev.preventDefault();
    const motivo = document.getElementById('rm-motivo').value.trim();
    if(!motivo){ document.getElementById('rm-erro').textContent = 'Conte o motivo para a clínica.'; return; }
    const btn = ev.target.querySelector('button[type=submit]'); btn.disabled = true;
    const r = await rpc('aluno_solicitar', {p_tipo: 'remarcacao', p_dados: {data: el.dataset.data, hora: el.dataset.hora,
      mensagem: motivo, sugestao: document.getElementById('rm-sug').value.trim()}});
    btn.disabled = false;
    if(!r.ok){ document.getElementById('rm-erro').textContent = r.erro; return; }
    fecharModal(); avisar('Pedido de remarcação enviado.');
    invalidarAulas(); renderAulas();
  });
}

/* ---------- notificações ---------- */
function atualizarSino(n){
  const el = document.getElementById('sino-num');
  const b = document.getElementById('btn-sino');
  if(!el || !b) return;
  const ativo = config().notificacoes !== false;
  b.hidden = !ativo;
  el.hidden = !n;
  el.textContent = n > 9 ? '9+' : String(n || '');
  b.setAttribute('aria-label', n ? `Notificações: ${n} nova(s)` : 'Notificações');
}

const ICONE_NOTIF = {agenda:'🗓️', pagamento:'✅', solicitacao:'📨', feedback:'💬', comunicado:'📣', aula:'⏰', vencimento:'💳', plano:'📄'};
function tempoRelativo(iso){
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if(min < 1) return 'agora';
  if(min < 60) return `há ${min} min`;
  if(min < 1440) return `há ${Math.round(min / 60)} h`;
  const dias = Math.round(min / 1440);
  return dias === 1 ? 'ontem' : `há ${dias} dias`;
}

function renderNotificacoes(){
  const cab = `<div class="portal-titulo"><h1 id="titulo-notificacoes">Notificações</h1></div>`;
  carregar('notificacoes', () => rpc('aluno_notificacoes'), d => {
    if(!d.ativo){ secao('notificacoes').innerHTML = cab + '<div class="vazio-sec">A central de notificações está desativada pela clínica.</div>'; return; }
    const item = (n, lembrete) => `
      <li class="portal-notif${n.nova ? ' nova' : ''}${lembrete ? ' lembrete' : ''}">
        <span class="portal-notif-icone" aria-hidden="true">${ICONE_NOTIF[n.tipo] || '🔔'}</span>
        <div class="portal-notif-corpo">
          <div class="portal-notif-tit">${escapeHtml(n.titulo)}${n.nova ? '<span class="visualmente-oculto"> (nova)</span>' : ''}</div>
          ${n.texto ? `<div class="portal-notif-txt">${escapeHtml(n.texto)}</div>` : ''}
          <div class="portal-notif-rodape">${lembrete ? 'Lembrete' : tempoRelativo(n.em)}
            ${n.tela && TELAS.includes(n.tela) ? `<button type="button" class="portal-link" data-acao="ir" data-tela="${escapeAttr(n.tela)}">Ver ›</button>` : ''}</div>
        </div>
      </li>`;
    secao('notificacoes').innerHTML = cab +
      (d.lembretes.length ? `<h2 class="portal-sub">Lembretes</h2><ul class="portal-lista">${d.lembretes.map(n => item(n, true)).join('')}</ul>` : '') +
      `<h2 class="portal-sub">Avisos</h2>` +
      (d.itens.length ? `<ul class="portal-lista">${d.itens.map(n => item(n, false)).join('')}</ul>`
        : '<div class="vazio-sec">Nenhum aviso por enquanto. Quando a clínica responder um pedido, mudar um horário ou publicar um comunicado, ele aparece aqui.</div>');
    if(d.naoLidas){
      rpc('aluno_notificacoes_lidas').then(r => { if(r.ok){ atualizarSino(0); if(cacheTela.notificacoes) cacheTela.notificacoes.naoLidas = 0; } });
    }
  }, cab);
}

async function abrirContrato(id, tipo, botao){
  /* A aba abre no clique (bloqueador de pop-up) e recebe o link depois. */
  const janela = window.open('', '_blank');
  if(botao) botao.disabled = true;
  const r = await chamarFuncao('aluno-conta', {acao:'contrato', id, tipo});
  if(botao) botao.disabled = false;
  if(!r.ok){ if(janela) janela.close(); avisar(r.erro, 'erro'); return; }
  if(janela){ janela.opener = null; janela.location.href = r.dados.url; }
  else window.location.assign(r.dados.url);
}

/* ---------- PERFIL ---------- */
function renderPerfil(){
  const cab = `<div class="portal-titulo"><h1 id="titulo-perfil">Meu perfil</h1></div>`;
  carregar('perfil', () => rpc('aluno_perfil'), p => {
    const e = p.endereco || {};
    const endereco = [[e.logradouro, e.numero].filter(Boolean).join(', '), e.bairro, [e.cidade, e.estado].filter(Boolean).join(' - '), e.cep]
      .filter(Boolean).join(' · ');
    secao('perfil').innerHTML = cab + `
      <article class="card portal-card portal-perfil-topo">
        <div class="portal-perfil-foto">${htmlAvatar(p.nome, p.foto, {tamanho:'xl', cor:p.cor})}</div>
        <div>
          <div class="portal-destaque">${escapeHtml(p.nome)}</div>
          <button type="button" class="btn btn-ghost btn-mini" data-acao="foto">📷 ${p.foto ? 'Trocar foto' : 'Adicionar foto'}</button>
        </div>
      </article>
      <article class="card portal-card">
        <div class="portal-card-cab"><h2>Dados pessoais</h2></div>
        <dl class="portal-dados portal-dados-2">
          <div><dt>Nascimento</dt><dd>${dataBR(p.nascimento)}</dd></div>
          <div><dt>CPF</dt><dd>${escapeHtml(p.cpf || '—')}</dd></div>
        </dl>
        <p class="password-hint">Nome, nascimento e CPF só são alterados pela recepção.</p>
      </article>
      <article class="card portal-card">
        <div class="portal-card-cab"><h2>Contato</h2><button type="button" class="portal-link" data-acao="editar-contato">Editar</button></div>
        <dl class="portal-dados portal-dados-linha">
          <div><dt>Telefone</dt><dd>${escapeHtml(p.telefone || '—')}</dd></div>
          <div><dt>E-mail</dt><dd>${escapeHtml(p.email || '—')}</dd></div>
        </dl>
      </article>
      <article class="card portal-card">
        <div class="portal-card-cab"><h2>Endereço</h2><button type="button" class="portal-link" data-acao="editar-endereco">Editar</button></div>
        <p class="portal-vazio-txt" style="margin:0">${escapeHtml(endereco || 'Não informado.')}</p>
      </article>
      <article class="card portal-card">
        <div class="portal-card-cab"><h2>Segurança e privacidade</h2></div>
        <div class="portal-acoes portal-acoes-col">
          <button type="button" class="btn btn-ghost" data-acao="alterar-senha">🔒 Alterar senha</button>
          <button type="button" class="btn btn-ghost" data-acao="privacidade">🛡️ Privacidade e seus dados</button>
          <button type="button" class="btn btn-ghost" data-acao="instalar" id="btn-instalar"${appInstalado() ? ' hidden' : ''}>📲 Instalar o app no celular</button>
          <button type="button" class="btn btn-danger" data-acao="sair">Sair</button>
        </div>
      </article>
      ${htmlContato()}`;
    carregarFotos(secao('perfil'));
  }, cab);
}

function abrirEditarContato(){
  const p = cacheTela.perfil || {};
  abrirModal('Editar contato', `
    <form id="form-contato" novalidate>
      <div class="field"><label for="ct-tel">Telefone (WhatsApp)</label><input id="ct-tel" inputmode="tel" maxlength="20" value="${escapeAttr(p.telefone || '')}" autocomplete="tel"></div>
      <div class="field"><label for="ct-email">E-mail</label><input id="ct-email" type="email" maxlength="120" value="${escapeAttr(p.email || '')}" autocomplete="email"></div>
      <div class="field"><label for="ct-senha">Sua senha atual</label><input id="ct-senha" type="password" autocomplete="current-password">
        <p class="password-hint">Por segurança, a troca de telefone ou e-mail exige a sua senha.</p></div>
      <div id="ct-erro" class="portal-erro" role="alert"></div>
      <button type="submit" class="btn btn-primary portal-largo">Salvar</button>
    </form>`);
  document.getElementById('form-contato').addEventListener('submit', async ev => {
    ev.preventDefault();
    const erro = document.getElementById('ct-erro');
    const tel = document.getElementById('ct-tel').value.trim(), email = document.getElementById('ct-email').value.trim();
    if(somenteDigitos(tel).length < 10){ erro.textContent = 'Informe o telefone com DDD.'; return; }
    if(email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)){ erro.textContent = 'E-mail inválido.'; return; }
    if(!document.getElementById('ct-senha').value){ erro.textContent = 'Informe a sua senha atual.'; return; }
    const btn = ev.target.querySelector('button[type=submit]'); btn.disabled = true;
    const r = await chamarFuncao('aluno-conta', {acao:'contato', telefone:tel, email, senhaAtual: document.getElementById('ct-senha').value});
    btn.disabled = false;
    if(!r.ok){ erro.textContent = r.erro; return; }
    fecharModal(); avisar('Contato atualizado.'); renderPerfil();
  });
}

function abrirEditarEndereco(){
  const e = (cacheTela.perfil || {}).endereco || {};
  const campo = (id, rot, v, extra) => `<div class="field"><label for="en-${id}">${rot}</label><input id="en-${id}" value="${escapeAttr(v || '')}" maxlength="150" ${extra || ''}></div>`;
  abrirModal('Editar endereço', `
    <form id="form-endereco" novalidate>
      ${campo('cep', 'CEP', e.cep, 'inputmode="numeric" autocomplete="postal-code" maxlength="9"')}
      ${campo('logradouro', 'Rua / avenida', e.logradouro, 'autocomplete="address-line1"')}
      <div class="field-row">${campo('numero', 'Número', e.numero)}${campo('bairro', 'Bairro', e.bairro)}</div>
      <div class="field-row">${campo('cidade', 'Cidade', e.cidade, 'autocomplete="address-level2"')}${campo('estado', 'Estado', e.estado, 'autocomplete="address-level1" maxlength="30"')}</div>
      <div id="en-erro" class="portal-erro" role="alert"></div>
      <button type="submit" class="btn btn-primary portal-largo">Salvar</button>
    </form>`);
  document.getElementById('form-endereco').addEventListener('submit', async ev => {
    ev.preventDefault();
    const dados = {};
    ['cep', 'logradouro', 'numero', 'bairro', 'cidade', 'estado'].forEach(k => { dados[k] = document.getElementById('en-' + k).value.trim(); });
    if(dados.cep && somenteDigitos(dados.cep).length !== 8){ document.getElementById('en-erro').textContent = 'CEP com 8 dígitos.'; return; }
    const r = await rpc('aluno_atualizar_endereco', {p: dados});
    if(!r.ok){ document.getElementById('en-erro').textContent = r.erro; return; }
    cacheTela.perfil = r.dados;
    fecharModal(); avisar('Endereço atualizado.'); renderPerfil();
  });
}

function abrirAlterarSenha(){
  abrirModal('Alterar senha', `
    <form id="form-senha" novalidate>
      <div class="field"><label for="ns-atual">Senha atual</label><input id="ns-atual" type="password" autocomplete="current-password"></div>
      <div class="field"><label for="ns-nova">Nova senha</label><input id="ns-nova" type="password" autocomplete="new-password" maxlength="72">
        <div class="password-strength"><div class="password-strength-bar"><div class="password-strength-fill" id="ns-fill"></div></div><span class="password-strength-label" id="ns-rotulo">—</span></div>
        <p class="password-hint">Ao menos 8 caracteres, com letra maiúscula, minúscula e número.</p></div>
      <div class="field"><label for="ns-nova2">Repita a nova senha</label><input id="ns-nova2" type="password" autocomplete="new-password" maxlength="72"></div>
      <div id="ns-erro" class="portal-erro" role="alert"></div>
      <button type="submit" class="btn btn-primary portal-largo">Alterar senha</button>
    </form>`);
  ligarMedidorSenha('ns-nova', 'ns-fill', 'ns-rotulo');
  document.getElementById('form-senha').addEventListener('submit', async ev => {
    ev.preventDefault();
    const erro = document.getElementById('ns-erro');
    const atual = document.getElementById('ns-atual').value, nova = document.getElementById('ns-nova').value;
    const regras = regrasSenha(nova);
    if(regras.length){ erro.textContent = 'A nova senha precisa de: ' + regras.join(', ') + '.'; return; }
    if(nova !== document.getElementById('ns-nova2').value){ erro.textContent = 'As duas senhas não são iguais.'; return; }
    if(nova === atual){ erro.textContent = 'A nova senha precisa ser diferente da atual.'; return; }
    const btn = ev.target.querySelector('button[type=submit]'); btn.disabled = true;
    try{
      const { data:{ user } } = await sb.auth.getUser();
      const conf = await sb.auth.signInWithPassword({email: user.email, password: atual});
      if(conf.error){ erro.textContent = 'Senha atual incorreta.'; return; }
      const { error } = await sb.auth.updateUser({password: nova});
      if(error){ erro.textContent = traduzirErro(error); return; }
      fecharModal(); avisar('Senha alterada.');
    }finally{ btn.disabled = false; }
  });
}

function abrirPrivacidade(){
  abrirModal('Privacidade e seus dados', `
    <div class="portal-texto">
      <p>A Arabesk Fisioterapia & Saúde usa os seus dados para prestar o atendimento contratado, organizar suas aulas
        e cuidar da parte financeira do seu plano, conforme a Lei Geral de Proteção de Dados (LGPD).</p>
      <p><b>O que aparece aqui:</b> seu plano, suas aulas, suas mensalidades, seu contrato e seus dados de contato.
        Avaliações clínicas e anotações internas dos profissionais <b>não</b> são exibidas no app.</p>
      <p><b>Quem vê:</b> só você, com a sua senha. A equipe da clínica acessa pelo sistema interno, conforme a função de cada um.</p>
      <p><b>Neste aparelho:</b> o app guarda apenas a sua sessão. Informações de saúde e financeiras não ficam salvas no celular,
        e a sessão se encerra após 30 minutos sem uso. Em aparelho compartilhado, toque em <b>Sair</b> ao terminar.</p>
      <p><b>Seus direitos:</b> você pode pedir acesso, correção ou informações sobre o uso dos seus dados diretamente com a clínica.</p>
    </div>
    ${htmlContato()}`);
}

/* Foto: mesmo editor (recorte circular e compressão) do CRM, em fotos.js. */
function abrirEditorFoto(){
  const p = cacheTela.perfil || {};
  abrirModal('Foto de perfil', `
    <div class="foto-editor">
      <div class="foto-palco" id="foto-palco" role="img" aria-label="Foto de perfil">${htmlAvatar(p.nome, p.foto, {tamanho:'xl', cor:p.cor})}</div>
      <div class="foto-acoes">
        <div class="foto-botoes">
          <label class="btn btn-ghost btn-mini foto-escolher"><span id="foto-escolher-rotulo">${p.foto ? 'Trocar foto' : 'Escolher foto'}</span>
            <input type="file" id="foto-arquivo" class="foto-input" accept="image/jpeg,image/png,image/webp"></label>
          <button type="button" class="btn btn-ghost btn-mini" id="foto-remover"${p.foto ? '' : ' hidden'}>Remover foto</button>
        </div>
        <div class="foto-zoom" id="foto-zoom" hidden><label for="foto-zoom-range">Zoom</label>
          <input type="range" id="foto-zoom-range" min="1" max="3" step="0.01" value="1"></div>
        <p class="password-hint" id="foto-dica" style="margin:0">JPG, PNG ou WebP de até 10 MB.</p>
        <div id="foto-erro" class="agenda-rule-error" role="alert"></div>
      </div>
    </div>
    <button type="button" class="btn btn-primary portal-largo" id="foto-salvar">Salvar foto</button>`);
  FOTO_EDICAO = {pasta:'clientes', nome:p.nome, cor:p.cor, atual:p.foto || '', nova:null, removida:false, podeEditar:true};
  carregarFotos(document.getElementById('foto-palco'));
  document.getElementById('foto-arquivo').addEventListener('change', ev => { lerArquivoFoto(ev.target.files && ev.target.files[0]); ev.target.value = ''; });
  document.getElementById('foto-zoom-range').addEventListener('input', ev => zoomFoto(ev.target.value));
  document.getElementById('foto-remover').addEventListener('click', alternarRemocaoFoto);
  document.getElementById('foto-salvar').addEventListener('click', async ev => {
    if(!fotoAlterada()){ fecharModal(); return; }
    ev.target.disabled = true;
    const r = await gravarFotoEditada(SESSAO.clienteId, async caminho => rpc('aluno_definir_foto', {p_caminho: caminho}));
    ev.target.disabled = false;
    if(!r.ok){ mostrarErroFoto(r.erro); return; }
    SESSAO.foto = r.caminho || null;
    delete cacheTela.perfil;
    fecharModal(); avisar('Foto atualizada.');
    pintarAvatarTopo(); renderPerfil();
  });
}

/* ---------- PWA: instalação ---------- */
let pedidoInstalacao = null;
window.addEventListener('beforeinstallprompt', ev => { ev.preventDefault(); pedidoInstalacao = ev; });
window.addEventListener('appinstalled', () => { pedidoInstalacao = null; document.getElementById('btn-instalar')?.setAttribute('hidden', ''); });
function appInstalado(){
  return window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
}
async function instalar(){
  if(pedidoInstalacao){
    pedidoInstalacao.prompt();
    await pedidoInstalacao.userChoice.catch(() => null);
    pedidoInstalacao = null;
    return;
  }
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  abrirModal('Instalar o app', `
    <div class="portal-texto">
      ${ios ? `<p><b>No iPhone ou iPad (Safari):</b></p>
        <ol><li>Toque em <b>Compartilhar</b> (o quadrado com a seta para cima).</li>
            <li>Escolha <b>Adicionar à Tela de Início</b>.</li><li>Toque em <b>Adicionar</b>.</li></ol>`
      : `<p><b>No Android (Chrome):</b></p>
        <ol><li>Toque no menu <b>⋮</b> no canto superior.</li>
            <li>Escolha <b>Instalar app</b> ou <b>Adicionar à tela inicial</b>.</li><li>Confirme.</li></ol>`}
      <p>O ícone da Arabesk aparece na tela inicial e o app abre em tela cheia, como um aplicativo.</p>
    </div>`);
}
if('serviceWorker' in navigator && location.protocol === 'https:'){
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(e => console.error('Service worker', e)));
}

/* ---------- ações (um ouvinte para todos os botões) ---------- */
const ACOES = {
  'ir': el => irPara(el.dataset.tela),
  'ir-ativacao': () => { mostrar('ativacao'); document.getElementById('at-cpf').value = document.getElementById('login-cpf').value; },
  'ir-login': () => mostrar('login'),
  'fechar-modal': fecharModal,
  'sair': () => sair(),
  'mes-aulas': el => {
    const [a, m] = mesAulas.split('-').map(Number);
    const d = new Date(Date.UTC(a, m - 1 + Number(el.dataset.passo), 1));
    mesAulas = d.toISOString().slice(0, 7); diaAulas = null; renderAulas();
  },
  'dia-aulas': el => {
    diaAulas = el.dataset.dia && el.dataset.dia !== diaAulas ? el.dataset.dia : null;
    const itens = cacheTela['aulas:' + mesAulas] || [];
    const sec = secao('aulas');
    sec.innerHTML = sec.querySelector('.portal-titulo').outerHTML + htmlCalendario(itens) + htmlListaAulas(itens);
    sec.querySelector(diaAulas ? `.cal-dia[data-dia="${diaAulas}"]` : '.cal-nav-btn')?.focus();
  },
  'contrato': el => abrirContrato(el.dataset.id, el.dataset.tipo, el),
  'avaliar': abrirAvaliacao,
  'remarcar': abrirRemarcacao,
  'solicitar-plano': el => abrirSolicitarPlano(el.dataset.tipo),
  'cancelar-solicitacao': el => cancelarSolicitacao(el.dataset.id),
  'editar-contato': abrirEditarContato,
  'editar-endereco': abrirEditarEndereco,
  'alterar-senha': abrirAlterarSenha,
  'privacidade': abrirPrivacidade,
  'foto': abrirEditorFoto,
  'instalar': instalar
};
document.addEventListener('click', ev => {
  const el = ev.target.closest && ev.target.closest('[data-acao]');
  if(!el || !ACOES[el.dataset.acao]) return;
  ev.preventDefault();
  ACOES[el.dataset.acao](el, ev);
});

/* ---------- início ---------- */
(async function iniciar(){
  if(!CONFIG_OK){
    document.getElementById('tela-carregando').textContent = 'Configuração ausente (env.js). Rode "npm run build:aluno".';
    return;
  }
  sb.auth.onAuthStateChange(evento => {
    if(evento === 'SIGNED_OUT' && SESSAO){ SESSAO = null; mostrar('login'); }
  });
  try{
    const pub = await sb.rpc('portal_publico');
    if(pub.data) PUBLICO = {...PUBLICO, ...pub.data};
  }catch{ /* segue com o padrão */ }
  aplicarContatos();
  if(PUBLICO.portalAtivo === false){
    mostrar('login');
    document.getElementById('form-login').hidden = true;
    document.querySelector('[data-acao="ir-ativacao"]').hidden = true;
    document.getElementById('login-erro').textContent = 'O portal está temporariamente indisponível. Fale com a Arabesk.';
    document.getElementById('form-login').insertAdjacentElement('afterend', document.getElementById('login-erro'));
    return;
  }
  const { data:{ session } } = await sb.auth.getSession();
  if(session && await abrirSessao()) return;
  mostrar('login');
})();
