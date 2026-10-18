/* =========================================================
   ARABESK CRM — Portal do Aluno (lado da clínica)
   ---------------------------------------------------------
   * Ficha do cliente > Acesso ao app: gera o código de ativação
     (uso único, 24 h) que a recepção entrega ao aluno depois de
     conferir o documento; suspende e reativa. A senha do aluno
     nunca passa por aqui.
   * Configurações > Portal do Aluno (só Administrador) e comunicados.
   * Pilates > App do aluno: pedidos de remarcação/renovação/
     cancelamento (aprovar ou recusar) e avaliações das aulas.
   * Histórico da ficha: feedback do profissional por aula (interno ou
     compartilhado com o aluno) e a avaliação que o aluno deu.
   As regras valem no banco (aluno_acesso_alterar, salvar_config,
   feedback_aula_salvar, portal_solicitacao_responder…).
   ========================================================= */

const CONFIG_PORTAL_PADRAO = Object.freeze({
  portalAtivo: true, novosAcessos: true, avaliacoes: true, feedbacks: true, remarcacoes: false,
  solicitacoesPlano: true, pagamentosOnline: false, contratos: true, notificacoes: true,
  urlContato: 'https://arabesk-saude.htmly.com.br/', whatsapp: ''
});
function configPortal(){ return {...CONFIG_PORTAL_PADRAO, ...(DB.studentPortalSettings || {})}; }

const SIT_ACESSO = {
  pendente: {rotulo:'Ainda não ativou', pill:'agendado'},
  ativo:    {rotulo:'Acesso ativo',     pill:'concluido'},
  suspenso: {rotulo:'Suspenso',         pill:'cancelado'}
};
function dataHoraBR(iso){
  if(!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleDateString('pt-BR') + ' às ' + d.toLocaleTimeString('pt-BR', {hour:'2-digit', minute:'2-digit'});
}

/* ---------- ficha do cliente > Acesso ao app ---------- */
async function openAcessoAlunoModal(clientId){
  const c = (DB.clients || []).find(x => String(x.id) === String(clientId));
  if(!c) return;
  if(!hasPermission('clientes', 'editar')){ alert('Seu perfil não pode alterar o acesso do aluno.'); return; }
  openModal({title:'Acesso ao app do aluno', onSave:null,
    bodyHtml:`<p style="margin-top:0"><b>${escapeHtml(c.name)}</b></p><div id="acesso-area" class="lista-estado">Carregando…</div>`});
  await pintarAcessoAluno(clientId);
}

async function pintarAcessoAluno(clientId, codigoGerado){
  const area = document.getElementById('acesso-area');
  if(!area) return;
  const c = (DB.clients || []).find(x => String(x.id) === String(clientId)) || {};
  const r = await rpc('aluno_acesso_status', {p_client_id: clientId});
  if(!document.getElementById('acesso-area')) return;
  if(!r.ok || !r.dados){ area.innerHTML = `<div class="agenda-rule-error active">${escapeHtml(r.erro || 'Sem permissão.')}</div>`; return; }
  const st = r.dados, sit = SIT_ACESSO[st.status] || SIT_ACESSO.pendente;
  const faltas = [];
  if(String(c.cpf || '').replace(/\D/g, '').length !== 11) faltas.push('CPF com 11 dígitos');
  if(!String(c.birth || '').trim()) faltas.push('data de nascimento');
  const inativo = String(c.status || '').toLowerCase() === 'inativo';
  const cfg = configPortal();

  area.className = '';
  area.innerHTML = `
    <p><span class="pill ${sit.pill}">${sit.rotulo}</span></p>
    <dl class="acesso-dados">
      <div><dt>Ativado em</dt><dd>${dataHoraBR(st.ativadoEm)}</dd></div>
      <div><dt>Último acesso</dt><dd>${dataHoraBR(st.ultimoAcesso)}</dd></div>
      ${st.codigoPendente ? `<div><dt>Código entregue</dt><dd>vale até ${dataHoraBR(st.codigoExpira)}</dd></div>` : ''}
    </dl>
    ${codigoGerado ? `
      <div class="acesso-codigo" role="status">
        <span>Código de ativação</span>
        <strong>${escapeHtml(codigoGerado.codigo.slice(0, 4))} ${escapeHtml(codigoGerado.codigo.slice(4))}</strong>
        <small>Vale até ${dataHoraBR(codigoGerado.expira)} e funciona uma única vez. Ele não aparece de novo.</small>
      </div>
      <ol class="acesso-passos">
        <li>Entregue o código ao aluno <b>pessoalmente</b>, depois de conferir o documento com foto.</li>
        <li>No app, o aluno toca em <b>Primeiro acesso ou esqueci minha senha</b>.</li>
        <li>Ele informa o CPF, o dia e mês do nascimento (DDMM), este código e cria a própria senha.</li>
      </ol>` : ''}
    ${faltas.length ? `<div class="agenda-rule-error active">Para liberar o acesso, complete no cadastro: ${faltas.join(' e ')}.</div>` : ''}
    ${inativo ? `<div class="agenda-rule-error active">O cadastro está inativo: só clientes ativos acessam o portal.</div>` : ''}
    ${!cfg.portalAtivo ? `<div class="agenda-rule-note">O portal está desligado em Configurações › Portal do Aluno.</div>` : ''}
    ${cfg.portalAtivo && !cfg.novosAcessos && st.status === 'pendente' ? `<div class="agenda-rule-note">Novos acessos estão bloqueados nas configurações: o código só serve para quem já ativou.</div>` : ''}
    <p class="password-hint">A senha do aluno nunca aparece aqui. Se ele esquecer, gere um novo código: com ele, o aluno cria uma senha nova.</p>
    <div class="acesso-botoes">
      ${st.status !== 'suspenso' ? `<button type="button" class="btn btn-primary" onclick="acaoAcessoAluno('${idJs(clientId)}','gerar_codigo', this)"
          ${faltas.length || inativo ? 'disabled' : ''}>${st.status === 'ativo' ? 'Gerar código para nova senha' : 'Gerar código de ativação'}</button>` : ''}
      ${st.status === 'suspenso'
        ? `<button type="button" class="btn btn-primary" onclick="acaoAcessoAluno('${idJs(clientId)}','reativar', this)">Reativar acesso</button>`
        : `<button type="button" class="btn btn-danger" onclick="acaoAcessoAluno('${idJs(clientId)}','suspender', this)">Suspender acesso</button>`}
    </div>
    <div id="acesso-status" style="margin-top:12px"></div>`;
}

async function acaoAcessoAluno(clientId, acao, botao){
  if(acao === 'suspender' && !confirm('Suspender o acesso deste aluno ao app? Ele deixa de ver os dados na hora.')) return;
  if(botao) botao.disabled = true;
  const r = await chamarFuncao('acesso-aluno', {clientId, acao});
  if(botao && botao.isConnected) botao.disabled = false;
  if(!r.ok){
    const s = document.getElementById('acesso-status');
    if(s) s.innerHTML = `<span class="pill cancelado">${escapeHtml(r.erro || 'Não foi possível aplicar.')}</span>`;
    return;
  }
  await pintarAcessoAluno(clientId, acao === 'gerar_codigo' ? r.dados : null);
}

/* ---------- Configurações > Portal do Aluno ---------- */
const OPCOES_PORTAL = [
  {chave:'portalAtivo',      rotulo:'Portal ativo',                     desc:'Desligado, nenhum aluno entra nem ativa acesso.'},
  {chave:'novosAcessos',     rotulo:'Permitir novos acessos',           desc:'Desligado, só quem já ativou continua entrando (códigos servem para criar senha nova).'},
  {chave:'contratos',        rotulo:'Download do contrato',             desc:'O aluno baixa o PDF do contrato assinado. Cada acesso fica na trilha do contrato.'},
  {chave:'avaliacoes',       rotulo:'Avaliação das aulas pelo aluno',   desc:'De 1 a 5 estrelas, até 30 dias após a aula. Aparecem em Pilates › App do aluno.'},
  {chave:'feedbacks',        rotulo:'Feedbacks profissionais compartilháveis', desc:'Só os que o profissional marcar "Mostrar no app do aluno". Anotações internas nunca aparecem.'},
  {chave:'remarcacoes',      rotulo:'Solicitações de remarcação',       desc:'O aluno pede; a clínica aprova ou recusa. Respeita a antecedência e o limite mensal do contrato. A agenda não muda sozinha.'},
  {chave:'solicitacoesPlano', rotulo:'Solicitações de renovação e cancelamento', desc:'Pedidos para a clínica analisar. Nada é cancelado ou renovado automaticamente.'},
  {chave:'notificacoes',     rotulo:'Central de notificações',          desc:'Mudança de horário, aula cancelada, pagamento confirmado, respostas, novos feedbacks, comunicados e lembretes.'},
  {chave:'pagamentosOnline', rotulo:'Pagamentos online',                desc:'Exige um provedor de cobrança integrado ao CRM, que ainda não existe.', travado:true}
];
let configPortalAlterada = false;

async function renderConfigPortal(){
  const card = document.getElementById('card-portal-aluno');
  if(!card) return;
  const admin = currentUser()?.role === 'Administrador';
  card.style.display = admin ? 'block' : 'none';
  if(!admin) return;
  const area = document.getElementById('portal-config');
  if(!(configPortalAlterada && area.childElementCount)){
    const cfg = configPortal();
    area.innerHTML = `
      <div class="aniv-config-opcoes">
        ${OPCOES_PORTAL.map(o => `
          <label class="chip${cfg[o.chave] ? ' marcado' : ''}${o.travado ? ' travado' : ''}">
            <input type="checkbox" data-portal-opcao="${o.chave}"${cfg[o.chave] ? ' checked' : ''}${o.travado ? ' disabled' : ''}
                   onchange="this.parentNode.classList.toggle('marcado', this.checked); marcarConfigPortal()">
            <span><strong>${escapeHtml(o.rotulo)}</strong><br><span class="pol-nota">${escapeHtml(o.desc)}</span></span>
          </label>`).join('')}
      </div>
      <div class="field-row">
        <div class="field"><label for="portal-url">Site de contato ("Falar com a Arabesk")</label>
          <input id="portal-url" type="url" maxlength="300" value="${escapeAttr(cfg.urlContato)}" oninput="marcarConfigPortal()"></div>
        <div class="field"><label for="portal-zap">WhatsApp oficial da clínica</label>
          <input id="portal-zap" inputmode="tel" maxlength="20" placeholder="Em branco: o botão não aparece"
                 value="${escapeAttr(cfg.whatsapp)}" oninput="marcarConfigPortal()"></div>
      </div>`;
  }
  renderComunicados();
  const r = await rpc('aluno_acesso_resumo');
  const resumo = document.getElementById('portal-resumo');
  if(resumo && r.ok && r.dados){
    resumo.innerHTML = `<span class="pill concluido">${r.dados.ativos} com acesso ativo</span>
      <span class="pill agendado">${r.dados.aguardando} com código aguardando uso</span>
      <span class="pill cancelado">${r.dados.suspensos} suspenso(s)</span>`;
  }
}

function marcarConfigPortal(){
  configPortalAlterada = true;
  document.getElementById('portal-config-status').innerHTML = '<span class="pol-nota">Alterações não salvas.</span>';
}

async function salvarConfigPortal(){
  const status = document.getElementById('portal-config-status');
  const novo = {...configPortal()};
  OPCOES_PORTAL.forEach(o => {
    const el = document.querySelector(`#portal-config [data-portal-opcao="${o.chave}"]`);
    if(el) novo[o.chave] = el.checked;
  });
  novo.pagamentosOnline = false;
  novo.urlContato = document.getElementById('portal-url').value.trim();
  novo.whatsapp = document.getElementById('portal-zap').value.trim();
  const anterior = DB.studentPortalSettings;
  DB.studentPortalSettings = novo;
  const r = await save('studentPortalSettings', {silencioso:true});
  if(r.ok){
    configPortalAlterada = false;
    status.innerHTML = '<span class="pill concluido">Configurações do portal salvas</span>';
  }else{
    DB.studentPortalSettings = anterior;
    status.innerHTML = '<span class="pill cancelado">' + escapeHtml(r.erro) + '</span>';
  }
}
document.getElementById('btn-salvar-portal')?.addEventListener('click', salvarConfigPortal);

/* ---------- Comunicados no app ---------- */
async function renderComunicados(){
  const lista = document.getElementById('com-lista');
  if(!lista) return;
  const r = await rpc('portal_comunicados');
  if(!r.ok || !Array.isArray(r.dados)){ lista.innerHTML = ''; return; }
  lista.innerHTML = r.dados.length ? `<ul class="app-lista">${r.dados.map(c => `
    <li class="app-item${c.vigente ? '' : ' encerrado'}">
      <div class="app-item-cab"><b>${escapeHtml(c.titulo)}</b>
        <span class="pill ${c.vigente ? 'concluido' : 'cancelado'}">${c.vigente ? 'No app' : 'Encerrado'}</span></div>
      <div class="app-item-txt">${escapeHtml(c.texto)}</div>
      <div class="app-item-rodape">Publicado em ${dataHoraBR(c.em)}${c.expiraEm ? ' · até ' + formatDateBR(c.expiraEm) : ''}
        <button type="button" class="btn btn-ghost btn-mini" onclick="excluirComunicado('${idJs(c.id)}')">Remover</button></div>
    </li>`).join('')}</ul>` : '<p class="password-hint">Nenhum comunicado publicado.</p>';
}
async function publicarComunicado(){
  const st = document.getElementById('com-status');
  const r = await rpc('portal_comunicado_salvar', {p_titulo: document.getElementById('com-titulo').value,
    p_texto: document.getElementById('com-texto').value, p_expira: document.getElementById('com-expira').value || null});
  if(!r.ok){ st.innerHTML = '<span class="pill cancelado">' + escapeHtml(r.erro) + '</span>'; return; }
  ['com-titulo', 'com-texto', 'com-expira'].forEach(id => { document.getElementById(id).value = ''; });
  st.innerHTML = '<span class="pill concluido">Comunicado publicado no app</span>';
  renderComunicados();
}
async function excluirComunicado(id){
  if(!confirm('Remover este comunicado do app?')) return;
  const r = await rpc('portal_comunicado_excluir', {p_id: id});
  if(!r.ok){ alert(r.erro); return; }
  renderComunicados();
}
document.getElementById('btn-publicar-comunicado')?.addEventListener('click', publicarComunicado);

/* ---------- Histórico da ficha: feedback e avaliação por aula ---------- */
let APP_FICHA = null;   // {clientId, podeEditar, feedbacks, avaliacoes}

async function pintarAppNaFicha(clientId){
  const alvos = document.querySelectorAll('#modal-body .evento-app[data-checkin]');
  if(!alvos.length) return;
  const r = await rpc('aulas_app_do_cliente', {p_client_id: clientId});
  if(!r.ok || !r.dados) return;
  APP_FICHA = {clientId, ...r.dados};
  document.querySelectorAll('#modal-body .evento-app[data-checkin]').forEach(pintarAppEvento);
}

function estrelas(n){
  return `<span class="estrelas" aria-label="${n} de 5 estrelas">${'★'.repeat(n)}<span class="apagadas">${'★'.repeat(5 - n)}</span></span>`;
}

function pintarAppEvento(el){
  if(!APP_FICHA) return;
  const ck = el.dataset.checkin;
  const fb = APP_FICHA.feedbacks[ck], av = APP_FICHA.avaliacoes[ck];
  el.innerHTML = `
    ${av ? `<div class="evento-avaliacao">Avaliação do aluno: ${estrelas(av.nota)}${av.comentario ? ` — “${escapeHtml(av.comentario)}”` : ''}</div>` : ''}
    ${fb ? `<div class="evento-feedback"><span class="pill ${fb.compartilhado ? 'concluido' : 'agendado'}">${fb.compartilhado ? 'Visível no app' : 'Só interno'}</span>
        ${escapeHtml(fb.texto)}${fb.profissional ? ` <small>— ${escapeHtml(fb.profissional)}</small>` : ''}</div>` : ''}
    ${APP_FICHA.podeEditar ? `<button type="button" class="btn btn-ghost btn-mini" onclick="editarFeedbackAula('${idJs(ck)}')">💬 ${fb ? 'Editar feedback' : 'Feedback ao aluno'}</button>` : ''}`;
}

function editarFeedbackAula(ck){
  const el = document.querySelector(`#modal-body .evento-app[data-checkin="${CSS.escape(ck)}"]`);
  if(!el) return;
  const fb = (APP_FICHA && APP_FICHA.feedbacks[ck]) || {};
  el.innerHTML = `
    <div class="evento-feedback-form">
      <textarea rows="2" maxlength="1000" aria-label="Feedback da aula" placeholder="Ex.: Continue trabalhando o controle da respiração.">${escapeHtml(fb.texto || '')}</textarea>
      <label class="ck-compartilhar"><input type="checkbox"${fb.compartilhado ? ' checked' : ''}> Mostrar no app do aluno</label>
      <p class="password-hint">Deixe em branco para apagar o feedback.</p>
      <div class="evento-feedback-botoes">
        <button type="button" class="btn btn-primary btn-mini" onclick="salvarFeedbackAula('${idJs(ck)}', this)">Salvar</button>
        <button type="button" class="btn btn-ghost btn-mini" onclick="pintarAppEvento(this.closest('.evento-app'))">Cancelar</button>
      </div>
      <div class="agenda-rule-error" role="alert"></div>
    </div>`;
  el.querySelector('textarea').focus();
}

async function salvarFeedbackAula(ck, botao){
  const el = botao.closest('.evento-app');
  const texto = el.querySelector('textarea').value;
  const compartilhado = el.querySelector('input[type=checkbox]').checked;
  botao.disabled = true;
  const r = await rpc('feedback_aula_salvar', {p_checkin: ck, p_texto: texto, p_compartilhado: compartilhado});
  botao.disabled = false;
  if(!r.ok){ const e = el.querySelector('.agenda-rule-error'); e.textContent = r.erro; e.classList.add('active'); return; }
  if(r.dados) APP_FICHA.feedbacks[ck] = {...r.dados, profissional: currentUser()?.name};
  else delete APP_FICHA.feedbacks[ck];
  pintarAppEvento(el);
}

/* ---------- Pilates > App do aluno ---------- */
const TIPO_SOLICITACAO = {remarcacao:'Remarcação de aula', renovacao:'Renovação do plano', cancelamento:'Cancelamento do plano'};
const SIT_SOLICITACAO = {pendente:['Aguardando','agendado'], aprovada:['Aprovada','concluido'], recusada:['Recusada','cancelado'], cancelada:['Desistiu','cancelado']};
let filtroSolicitacoes = 'pendente';

async function atualizarPendentesApp(){
  const el = document.getElementById('pil-app-qtd');
  if(!el) return;
  const r = await rpc('portal_solicitacoes', {p_situacao:'pendente'});
  const n = r.ok && Array.isArray(r.dados) ? r.dados.length : 0;
  el.textContent = n; el.hidden = !n;
}

async function renderAppAlunoPilates(){
  const area = document.getElementById('pil-app');
  if(!area) return;
  if(!area.childElementCount) area.innerHTML = '<div class="lista-estado">Carregando…</div>';
  const [sol, av] = await Promise.all([
    rpc('portal_solicitacoes', {p_situacao: filtroSolicitacoes}), rpc('portal_avaliacoes_resumo')]);
  const podeResponder = hasPermission('pilates','editar') || hasPermission('clientes','editar');
  const lista = sol.ok && Array.isArray(sol.dados) ? sol.dados : [];
  const a = av.ok && av.dados ? av.dados : {recentes:[]};
  area.innerHTML = `
    <div class="card app-card">
      <div class="cfg-cabecalho"><h3 class="titulo-institucional">Solicitações do app</h3>
        <select id="app-filtro" onchange="filtroSolicitacoes=this.value;renderAppAlunoPilates()" style="width:auto">
          <option value="pendente"${filtroSolicitacoes === 'pendente' ? ' selected' : ''}>Aguardando resposta</option>
          <option value="todas"${filtroSolicitacoes === 'todas' ? ' selected' : ''}>Últimos 90 dias</option>
        </select></div>
      <p class="password-hint">Responder avisa o aluno no app. Aprovar uma remarcação <b>não muda a agenda</b>: ajuste o horário no Calendário.
        Renovação e cancelamento seguem o fluxo de Contratos.</p>
      ${!sol.ok ? `<div class="agenda-rule-error active">${escapeHtml(sol.erro)}</div>`
        : lista.length ? `<ul class="app-lista">${lista.map(s => htmlSolicitacao(s, podeResponder)).join('')}</ul>`
        : `<div class="vazio-sec">${filtroSolicitacoes === 'pendente' ? 'Nenhum pedido aguardando resposta.' : 'Nenhum pedido nos últimos 90 dias.'}</div>`}
    </div>
    <div class="card app-card">
      <div class="cfg-cabecalho"><h3 class="titulo-institucional">Avaliações das aulas</h3>
        ${a.media90 != null ? `<span class="app-media">${estrelas(Math.round(a.media90))} <b>${String(a.media90).replace('.', ',')}</b> <small>em ${a.total90} avaliação(ões) · 90 dias</small></span>` : ''}</div>
      ${a.recentes.length ? `<ul class="app-lista">${a.recentes.map(r => `
        <li class="app-item">
          <div class="app-item-cab"><b>${escapeHtml(r.aluno)}</b>${estrelas(r.nota)}</div>
          <div class="app-item-rodape">Aula de ${escapeHtml(r.aula)}${r.profissional ? ' · ' + escapeHtml(r.profissional) : ''} · avaliada em ${dataHoraBR(r.em)}</div>
          ${r.comentario ? `<div class="app-item-txt">“${escapeHtml(r.comentario)}”</div>` : ''}
        </li>`).join('')}</ul>` : '<div class="vazio-sec">Nenhuma avaliação ainda.</div>'}
    </div>`;
  atualizarPendentesApp();
}

function htmlSolicitacao(s, podeResponder){
  const [rot, pill] = SIT_SOLICITACAO[s.status] || [s.status, 'agendado'];
  return `<li class="app-item" data-sol="${escapeAttr(s.id)}">
    <div class="app-item-cab"><b>${escapeHtml(s.aluno)}</b> <span class="pill ${pill}">${rot}</span></div>
    <div class="app-item-tipo">${TIPO_SOLICITACAO[s.tipo] || escapeHtml(s.tipo)}${s.tipo === 'remarcacao'
      ? ` · aula de ${formatDateBR(s.aulaData)} às ${escapeHtml(s.aulaHora || '')}` : ''}</div>
    ${s.mensagem ? `<div class="app-item-txt">“${escapeHtml(s.mensagem)}”</div>` : ''}
    ${s.sugestao ? `<div class="app-item-txt"><b>Preferência:</b> ${escapeHtml(s.sugestao)}</div>` : ''}
    ${s.resposta ? `<div class="app-item-txt"><b>Resposta:</b> ${escapeHtml(s.resposta)}</div>` : ''}
    <div class="app-item-rodape">Pedido em ${dataHoraBR(s.criadaEm)}${s.respondidaEm ? ` · respondido em ${dataHoraBR(s.respondidaEm)}${s.respondidaPor ? ' por ' + escapeHtml(s.respondidaPor) : ''}` : ''}
      <button type="button" class="btn btn-ghost btn-mini" onclick="openClientModal('${idJs(s.clientId)}')">Abrir ficha</button></div>
    ${s.status === 'pendente' && podeResponder ? `
      <div class="app-resposta">
        <textarea rows="2" maxlength="500" aria-label="Resposta ao aluno" placeholder="Resposta ao aluno (obrigatória para recusar)"></textarea>
        <div class="app-resposta-botoes">
          <button type="button" class="btn btn-primary btn-mini" onclick="responderSolicitacao('${idJs(s.id)}','aprovada', this)">Aprovar</button>
          <button type="button" class="btn btn-danger btn-mini" onclick="responderSolicitacao('${idJs(s.id)}','recusada', this)">Recusar</button>
        </div>
        <div class="agenda-rule-error" role="alert"></div>
      </div>` : ''}
  </li>`;
}

async function responderSolicitacao(id, status, botao){
  const item = botao.closest('.app-item');
  const resposta = item.querySelector('textarea').value;
  item.querySelectorAll('button').forEach(b => { b.disabled = true; });
  const r = await rpc('portal_solicitacao_responder', {p_id: id, p_status: status, p_resposta: resposta});
  item.querySelectorAll('button').forEach(b => { b.disabled = false; });
  if(!r.ok){ const e = item.querySelector('.agenda-rule-error'); e.textContent = r.erro; e.classList.add('active'); return; }
  renderAppAlunoPilates();
}
