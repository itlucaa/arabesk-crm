/* =========================================================
   ARABESK CRM — Portal do Aluno (lado da clínica)
   ---------------------------------------------------------
   * Ficha do cliente > Acesso ao app: gera o código de ativação
     (uso único, 24 h) que a recepção entrega ao aluno depois de
     conferir o documento; suspende e reativa. A senha do aluno
     nunca passa por aqui.
   * Configurações > Portal do Aluno (só Administrador).
   As regras valem no banco (aluno_acesso_alterar, salvar_config).
   ========================================================= */

const CONFIG_PORTAL_PADRAO = Object.freeze({
  portalAtivo: true, novosAcessos: true, avaliacoes: true, feedbacks: true, remarcacoes: false,
  pagamentosOnline: false, contratos: true, notificacoes: true,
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
  {chave:'avaliacoes',       rotulo:'Avaliação das aulas pelo aluno',   desc:'Em preparação (próxima etapa do portal).', fase2:true},
  {chave:'feedbacks',        rotulo:'Feedbacks profissionais compartilháveis', desc:'Em preparação (próxima etapa do portal).', fase2:true},
  {chave:'remarcacoes',      rotulo:'Solicitações de remarcação',       desc:'Em preparação (próxima etapa do portal).', fase2:true},
  {chave:'notificacoes',     rotulo:'Central de notificações',          desc:'Em preparação (próxima etapa do portal).', fase2:true},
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
