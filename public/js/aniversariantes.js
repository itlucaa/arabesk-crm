/* =========================================================
   ARABESK CRM — aniversariantes
   ---------------------------------------------------------
   * Pop-up do dia: na entrada, o banco devolve os aniversariantes só
     na primeira vez do dia para cada usuário (popup_aniversariantes,
     reserva atômica). O botão 🎂 do topo reabre quando quiser.
   * Seção do mês na tela Clientes, com lista e rolagem próprias,
     independente da paginação e dos filtros da listagem.
   * "Enviar felicitações" só abre o WhatsApp com a mensagem pronta
     depois do clique. Nada é enviado pelo sistema; o clique fica
     registrado (registrar_felicitacao) apenas como acionamento.
   * Datas no fuso da clínica (America/Fortaleza), calculadas no banco.
   ========================================================= */

const MENSAGEM_ANIVERSARIO_PADRAO =
  '🎉 Feliz aniversário, {primeiro_nome}! 🎂\n\n' +
  'Hoje é um dia especial e toda a equipe da Arabesk Fisioterapia & Saúde deseja a você ' +
  'um novo ciclo repleto de saúde, alegria, conquistas e momentos felizes!\n\n' +
  'Que nunca faltem motivos para sorrir e cuidar de você.\n\n' +
  'Com carinho,\nEquipe Arabesk Fisioterapia & Saúde 💚';

/* Espelha app.config_aniversario_padrao() no banco. */
const CONFIG_ANIVERSARIO_PADRAO = Object.freeze({
  popupAtivo: true, incluirFuncionarios: true, incluirInativos: false,
  secaoMesAtiva: true, mostrarIdade: false, regra29Fev: '28fev',
  mensagem: MENSAGEM_ANIVERSARIO_PADRAO
});

function configAniversario(){
  return {...CONFIG_ANIVERSARIO_PADRAO, ...(DB.birthdaySettings || {})};
}

/* ---------- WhatsApp ---------- */

/* Número pronto para o wa.me ou '' se não der para confiar nele.
   Aceita DDD + número (10 ou 11 dígitos), com ou sem o 0 de longa
   distância, e números já com DDI. */
function foneWhatsAppValido(phone){
  let n = cleanPhone(phone).replace(/^0+/, '');
  if(n.length === 10 || n.length === 11) n = '55' + n;
  if(/^55/.test(n)) return /^55[1-9]{2}\d{8,9}$/.test(n) ? n : '';
  return /^[1-9]\d{10,14}$/.test(n) ? n : '';
}

function primeiroNome(nome){
  const p = String(nome || '').trim().split(/\s+/)[0] || '';
  /* Cadastro em CAIXA ALTA vira "Maria", não "MARIA". */
  return p === p.toUpperCase() ? p.charAt(0) + p.slice(1).toLowerCase() : p;
}

function mensagemAniversario(nome){
  return String(configAniversario().mensagem || MENSAGEM_ANIVERSARIO_PADRAO)
    .replace(/\{primeiro_nome\}/g, primeiroNome(nome))
    .replace(/\{nome\}/g, String(nome || '').trim());
}

/* Aniversariantes exibidos agora (pop-up e seção do mês), por "tipo:id".
   O telefone fica aqui, e não no HTML do botão. */
const ANIV_PESSOAS = new Map();
const chaveAniv = p => p.tipo + ':' + p.id;

function htmlBotaoFelicitar(p, compacto){
  ANIV_PESSOAS.set(chaveAniv(p), p);
  const aviso = (txt) => compacto
    ? `<span class="aniv-aviso">${escapeHtml(txt)}</span>`
    : `<button type="button" class="btn btn-ghost btn-mini" disabled>Enviar felicitações 🎂</button>
       <span class="aniv-aviso">${escapeHtml(txt)}</span>`;
  if(!p.podeVerTelefone) return aviso('Sem permissão para ver o contato');
  if(!foneWhatsAppValido(p.telefone)) return aviso('Sem WhatsApp válido. Atualize o contato no cadastro.');
  const rotulo = compacto ? '💬 Felicitar' : 'Enviar felicitações 🎂';
  const nomeAcessivel = (compacto ? 'Felicitar ' : 'Enviar felicitações a ') + p.nome + ' pelo WhatsApp';
  return `<button type="button" class="btn ${compacto ? 'btn-ghost' : 'btn-primary'} btn-mini btn-felicitar"
    onclick="felicitarAniversariante('${idJs(p.tipo)}','${idJs(p.id)}', this)"
    aria-label="${escapeAttr(nomeAcessivel)}">${rotulo}</button>`;
}

function felicitarAniversariante(tipo, id, botao){
  const p = ANIV_PESSOAS.get(tipo + ':' + id);
  const fone = p && foneWhatsAppValido(p.telefone);
  if(!fone){ alert('Este cadastro não tem um WhatsApp válido. Atualize o contato.'); return; }
  window.open(`https://wa.me/${fone}?text=${encodeURIComponent(mensagemAniversario(p.nome))}`, '_blank', 'noopener');
  /* Registro do acionamento (não da entrega). Falha aqui não impede nada. */
  rpc('registrar_felicitacao', {p_tipo: tipo, p_id: id})
    .then(r => { if(!r.ok) console.error('Falha ao registrar felicitação', r.erro); });
  if(botao){
    botao.classList.add('enviado');
    botao.innerHTML = '✓ WhatsApp aberto';
    botao.title = 'Clique de novo para reabrir a conversa';
    botao.setAttribute('aria-label', `WhatsApp aberto para ${p.nome}. Clique de novo para reabrir a conversa`);
  }
}

/* ---------- pop-up do dia ---------- */

let ANIV_VERIFICANDO = false;
let ANIV_FOCO_ANTERIOR = null;

function popupAniversariantesAberto(){
  const o = document.getElementById('aniv-overlay');
  return !!o && !o.hidden;
}

/* Não abre por cima de um formulário: espera o modal geral fechar. */
function esperarModalLivre(){
  return new Promise(resolve => {
    const livre = () => !document.getElementById('modal-overlay')?.classList.contains('active');
    if(livre()) return resolve(true);
    const t = setInterval(() => {
      if(!CURRENT_USER_ID){ clearInterval(t); resolve(false); }
      else if(livre()){ clearInterval(t); resolve(true); }
    }, 800);
  });
}

/* Chamada uma vez por entrada no sistema. */
async function verificarAniversariantesDoDia(){
  if(ANIV_VERIFICANDO || !CURRENT_USER_ID) return;
  ANIV_VERIFICANDO = true;
  try{
    if(!await esperarModalLivre() || popupAniversariantesAberto()) return;
    const r = await rpc('popup_aniversariantes');
    if(!r.ok){ console.error('Aniversariantes do dia:', r.erro); return; }
    if(r.dados && r.dados.mostrar && CURRENT_USER_ID) abrirPopupAniversariantes(r.dados);
  }finally{
    ANIV_VERIFICANDO = false;
  }
}

/* Botão 🎂 do topo: consulta de novo, mesmo que já tenha aparecido hoje. */
async function abrirAniversariantesDoDia(){
  const botao = document.getElementById('btn-aniversariantes');
  if(botao) botao.disabled = true;
  try{
    const r = await rpc('aniversariantes', {p_escopo: 'dia'});
    if(!r.ok){ alert('Não foi possível consultar os aniversariantes: ' + r.erro); return; }
    abrirPopupAniversariantes(r.dados || {itens: []});
  }finally{
    if(botao) botao.disabled = false;
  }
}

function htmlCartaoAniversariante(p){
  const tipo = p.tipo === 'funcionario' ? 'Funcionário' : 'Aluno';
  const extra = [];
  if(p.idade) extra.push(`${p.idade} anos`);
  if(p.nascDia !== p.dia || p.nascMes !== p.mes) extra.push('nascido(a) em 29/02');
  return `
    <article class="aniv-card">
      ${htmlAvatar(p.nome, p.foto, {tamanho:'lg'})}
      <div class="aniv-info">
        <div class="aniv-nome">${escapeHtml(p.nome)}</div>
        <div class="aniv-meta"><span class="aniv-tag ${p.tipo === 'funcionario' ? 'funcionario' : ''}">${tipo}</span>
          ${extra.map(e => `<span>${escapeHtml(e)}</span>`).join('')}</div>
      </div>
      <div class="aniv-acao">${htmlBotaoFelicitar(p, false)}</div>
    </article>`;
}

function abrirPopupAniversariantes(dados){
  const overlay = document.getElementById('aniv-overlay');
  const lista = document.getElementById('aniv-lista');
  if(!overlay || !lista) return;
  const itens = (dados && dados.itens) || [];
  lista.innerHTML = itens.length
    ? itens.map(htmlCartaoAniversariante).join('')
    : `<div class="vazio-sec"><span class="titulo-emocional" style="font-size:18px;color:var(--verde-escuro);display:block;margin-bottom:6px">
         Ninguém sopra velinhas hoje</span>Quando houver aniversariantes, eles aparecem aqui.</div>`;
  document.getElementById('aniv-sub').textContent = itens.length
    ? 'Confira quem está comemorando mais um ano de vida hoje.'
    : 'Nenhum aniversariante hoje.';
  if(!popupAniversariantesAberto()) ANIV_FOCO_ANTERIOR = document.activeElement;
  overlay.hidden = false;
  carregarFotos(lista);
  document.getElementById('aniv-fechar').focus();
}

function fecharAniversariantes(){
  const overlay = document.getElementById('aniv-overlay');
  if(!overlay || overlay.hidden) return;
  overlay.hidden = true;
  if(ANIV_FOCO_ANTERIOR && ANIV_FOCO_ANTERIOR.isConnected && ANIV_FOCO_ANTERIOR.focus) ANIV_FOCO_ANTERIOR.focus();
  ANIV_FOCO_ANTERIOR = null;
}

(function ligarPopupAniversariantes(){
  const overlay = document.getElementById('aniv-overlay');
  if(!overlay) return;
  document.getElementById('aniv-fechar').addEventListener('click', fecharAniversariantes);
  document.getElementById('aniv-ok').addEventListener('click', fecharAniversariantes);
  document.getElementById('btn-aniversariantes')?.addEventListener('click', abrirAniversariantesDoDia);
  overlay.addEventListener('click', ev => { if(ev.target === overlay) fecharAniversariantes(); });
  overlay.addEventListener('keydown', ev => {
    if(ev.key === 'Escape'){ ev.stopPropagation(); fecharAniversariantes(); return; }
    if(ev.key !== 'Tab') return;
    /* Foco preso no diálogo enquanto ele está aberto. */
    const focaveis = [...overlay.querySelectorAll('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')]
      .filter(el => el.offsetParent !== null || el === document.activeElement);
    if(!focaveis.length) return;
    const primeiro = focaveis[0], ultimo = focaveis[focaveis.length - 1];
    if(ev.shiftKey && document.activeElement === primeiro){ ultimo.focus(); ev.preventDefault(); }
    else if(!ev.shiftKey && document.activeElement === ultimo){ primeiro.focus(); ev.preventDefault(); }
  });
})();

/* ---------- seção do mês (tela Clientes) ---------- */

let seqAnivMes = 0;

async function renderAniversariantesMes(){
  const card = document.getElementById('card-aniv-mes');
  const lista = document.getElementById('aniv-mes-lista');
  if(!card || !lista) return;
  if(!configAniversario().secaoMesAtiva){ card.hidden = true; return; }
  const seq = ++seqAnivMes;
  if(!lista.childElementCount) lista.innerHTML = '<div class="lista-estado">Carregando aniversariantes…</div>';
  const r = await rpc('aniversariantes', {p_escopo: 'mes'});
  if(seq !== seqAnivMes) return;
  if(!r.ok){
    card.hidden = false;
    lista.innerHTML = `<div class="lista-estado">Não foi possível carregar os aniversariantes. ${escapeHtml(r.erro)}
      <button type="button" class="btn btn-ghost btn-mini" onclick="renderAniversariantesMes()">Tentar novamente</button></div>`;
    return;
  }
  const dados = r.dados || {};
  if(dados.ativo === false){ card.hidden = true; return; }
  card.hidden = false;
  const itens = dados.itens || [];
  const mes = Number(String(dados.hoje || hojeISO()).slice(5, 7)) || (new Date().getMonth() + 1);
  const nomeMes = MESES[mes - 1];
  document.getElementById('aniv-mes-qtd').textContent = itens.length;
  document.getElementById('aniv-mes-sub').textContent =
    `${nomeMes.charAt(0).toUpperCase() + nomeMes.slice(1)} · ` +
    (configAniversario().incluirInativos ? 'clientes ativos e inativos' : 'clientes ativos') + ', em ordem de dia';

  if(!itens.length){
    lista.innerHTML = `<div class="vazio-sec"><span class="titulo-emocional" style="font-size:18px;color:var(--verde-escuro);display:block;margin-bottom:6px">
      Nenhum aniversariante em ${escapeHtml(nomeMes)}</span>Quando algum cliente fizer aniversário neste mês, ele aparece aqui.</div>`;
    return;
  }
  const dd = n => String(n).padStart(2, '0');
  lista.innerHTML = itens.map(p => {
    const extra = [];
    if(p.idade) extra.push(`${p.idade} anos`);
    if(p.nascDia !== p.dia || p.nascMes !== p.mes) extra.push('nascido(a) em 29/02');
    return `
      <div class="aniv-item${p.hoje ? ' hoje' : ''}">
        <div class="aniv-dia" aria-label="Dia ${p.dia} de ${escapeAttr(MESES[p.mes - 1])}">${dd(p.dia)}<small>/${dd(p.mes)}</small></div>
        ${htmlAvatar(p.nome, p.foto, {tamanho:'md'})}
        <div class="aniv-info">
          <button type="button" class="aniv-nome link-ficha" onclick="openClientModal('${idJs(p.id)}')">${escapeHtml(p.nome)}</button>
          ${extra.length ? `<div class="aniv-meta">${extra.map(e => `<span>${escapeHtml(e)}</span>`).join('')}</div>` : ''}
        </div>
        ${p.hoje ? '<span class="aniv-hoje">🎉 Hoje</span>' : ''}
        <div class="aniv-acao">${htmlBotaoFelicitar(p, true)}</div>
      </div>`;
  }).join('');
  carregarFotos(lista);
}

/* ---------- Configurações > Aniversariantes ---------- */

const OPCOES_ANIVERSARIO = [
  {chave:'popupAtivo',          rotulo:'Pop-up automático ao abrir o CRM', desc:'Mostra os aniversariantes do dia na primeira entrada de cada usuário no dia.'},
  {chave:'incluirFuncionarios', rotulo:'Incluir funcionários no pop-up',   desc:'Funcionários ativos com data de nascimento no cadastro.'},
  {chave:'incluirInativos',     rotulo:'Incluir clientes inativos',        desc:'Vale para o pop-up e para a seção do mês.'},
  {chave:'secaoMesAtiva',       rotulo:'Seção "Aniversariantes do mês" em Clientes', desc:'Lista própria abaixo da listagem de clientes.'},
  {chave:'mostrarIdade',        rotulo:'Mostrar a idade',                  desc:'Desligado, a idade não aparece em nenhuma lista.'}
];
const REGRAS_29_FEV = [
  ['28fev', 'Comemorar em 28/02 nos anos não bissextos'],
  ['1mar', 'Comemorar em 01/03 nos anos não bissextos'],
  ['somente29', 'Só nos anos bissextos (29/02)']
];
let configAnivAlterada = false;

function renderConfigAniversariantes(){
  const card = document.getElementById('card-aniversariantes');
  if(!card) return;
  const admin = currentUser()?.role === 'Administrador';
  card.style.display = admin ? 'block' : 'none';
  if(!admin) return;
  const area = document.getElementById('aniv-config');
  /* Uma atualização em tempo real não apaga o que está sendo editado. */
  if(configAnivAlterada && area.childElementCount) return;
  const cfg = configAniversario();
  area.innerHTML = `
    <div class="aniv-config-opcoes">
      ${OPCOES_ANIVERSARIO.map(o => `
        <label class="chip${cfg[o.chave] ? ' marcado' : ''}">
          <input type="checkbox" data-aniv-opcao="${o.chave}"${cfg[o.chave] ? ' checked' : ''}
                 onchange="this.parentNode.classList.toggle('marcado', this.checked); marcarConfigAniv()">
          <span><strong>${escapeHtml(o.rotulo)}</strong><br><span class="pol-nota">${escapeHtml(o.desc)}</span></span>
        </label>`).join('')}
    </div>
    <div class="field" style="max-width:420px">
      <label for="aniv-regra29">Aniversário em 29 de fevereiro</label>
      <select id="aniv-regra29" onchange="marcarConfigAniv()">
        ${REGRAS_29_FEV.map(([v, t]) => `<option value="${v}"${cfg.regra29Fev === v ? ' selected' : ''}>${t}</option>`).join('')}
      </select>
    </div>
    <div class="field">
      <label for="aniv-mensagem">Mensagem do WhatsApp</label>
      <textarea id="aniv-mensagem" rows="9" maxlength="1000" oninput="marcarConfigAniv(); previaMensagemAniv()">${escapeHtml(cfg.mensagem)}</textarea>
      <p class="password-hint">Use <code>{primeiro_nome}</code> ou <code>{nome}</code>. A mensagem só é enviada se
        quem estiver no WhatsApp apertar enviar. <span id="aniv-mensagem-cont"></span></p>
      <button type="button" class="btn btn-ghost btn-mini" onclick="restaurarMensagemAniv()">Restaurar mensagem padrão</button>
    </div>
    <div class="field">
      <label>Prévia (com o nome "Maria Souza")</label>
      <div class="aniv-previa" id="aniv-previa"></div>
    </div>`;
  previaMensagemAniv();
}

function marcarConfigAniv(){
  configAnivAlterada = true;
  document.getElementById('aniv-config-status').innerHTML = '<span class="pol-nota">Alterações não salvas.</span>';
}

function previaMensagemAniv(){
  const txt = document.getElementById('aniv-mensagem')?.value || '';
  const previa = document.getElementById('aniv-previa');
  if(previa) previa.textContent = txt.replace(/\{primeiro_nome\}/g, 'Maria').replace(/\{nome\}/g, 'Maria Souza');
  const cont = document.getElementById('aniv-mensagem-cont');
  if(cont) cont.textContent = `${txt.length}/1000 caracteres.`;
}

function restaurarMensagemAniv(){
  const t = document.getElementById('aniv-mensagem');
  if(!t) return;
  t.value = MENSAGEM_ANIVERSARIO_PADRAO;
  marcarConfigAniv();
  previaMensagemAniv();
}

async function salvarConfigAniversariantes(){
  const status = document.getElementById('aniv-config-status');
  const btn = document.getElementById('btn-salvar-aniv');
  const novo = {};
  OPCOES_ANIVERSARIO.forEach(o => {
    novo[o.chave] = !!document.querySelector(`#aniv-config [data-aniv-opcao="${o.chave}"]`)?.checked;
  });
  novo.regra29Fev = document.getElementById('aniv-regra29').value;
  novo.mensagem = document.getElementById('aniv-mensagem').value;
  if(!novo.mensagem.trim()){
    status.innerHTML = '<span class="pill cancelado">Escreva a mensagem de felicitações.</span>';
    return;
  }
  const anterior = DB.birthdaySettings;
  DB.birthdaySettings = novo;
  btn.disabled = true;
  const r = await save('birthdaySettings', {silencioso: true});
  btn.disabled = false;
  if(r.ok){
    configAnivAlterada = false;
    status.innerHTML = '<span class="pill concluido">Configurações salvas</span>';
  }else{
    DB.birthdaySettings = anterior;
    status.innerHTML = '<span class="pill cancelado">' + escapeHtml(r.erro) + '</span>';
  }
}
document.getElementById('btn-salvar-aniv')?.addEventListener('click', salvarConfigAniversariantes);
