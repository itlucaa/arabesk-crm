/* =========================================================
   ARABESK CRM — Contratos: Configurações > Contratos e Multas
   e Modelos de contrato.
   ---------------------------------------------------------
   Tudo o que grava passa por funções do banco (RPC), que
   conferem o perfil, validam e registram a auditoria. Esta
   tela só mostra, coleta e simula. Catálogo de parâmetros,
   faixas e validação vêm do banco (app.catalogo_politica).
   ========================================================= */

const CT = { catalogo: null, politicas: [], modelos: [], hoje: null, carregando: null, carregadoEm: 0 };

const CT_COLUNAS_MODELO = 'id,version,nome,status,arquivo_nome,arquivo_sha256,analise,tokens,' +
  'aprovacao_juridica,justificativa,created_at,published_at,archived_at';

/* ---------- carga ---------- */
async function carregarContratosConfig(forcar){
  /* Atualizações em tempo real redesenham a tela aberta; não precisa
     ir ao servidor a cada uma. */
  if(!forcar && CT.catalogo && Date.now() - CT.carregadoEm < 15000) return true;
  if(CT.carregando) return CT.carregando;
  CT.carregando = (async ()=>{
    const [cat, pols, mods] = await Promise.all([
      rpc('politica_catalogo'),
      rpc('politicas_listar'),
      sb.from('contract_templates').select(CT_COLUNAS_MODELO).order('created_at', { ascending: false })
    ]);
    if(!cat.ok || !pols.ok || mods.error){
      CT.erro = cat.erro || pols.erro || traduzirErro(mods.error);
      return false;
    }
    CT.erro = null;
    CT.catalogo = cat.dados;
    CT.hoje = cat.dados.hoje;
    CT.politicas = pols.dados || [];
    CT.modelos = mods.data || [];
    CT.carregadoEm = Date.now();
    return true;
  })();
  try{ return await CT.carregando; } finally{ CT.carregando = null; }
}

function ctEhAdmin(){ return currentUser()?.role === 'Administrador'; }
function ctParametros(filtro){ return (CT.catalogo?.parametros || []).filter(filtro || (()=>true)); }
function ctParametro(chave){ return ctParametros(p => p.chave === chave)[0] || null; }
function ctVigente(){ return CT.politicas.find(p => p.estado === 'vigente') || null; }
function ctModeloEmUso(){
  return CT.modelos.filter(m => m.status === 'publicado').sort((a,b)=>b.version-a.version)[0] || null;
}
function ctData(iso){ return iso ? formatDateBR(String(iso).slice(0,10)) : '—'; }
function ctDataHora(iso){
  if(!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString('pt-BR', { timeZone: 'America/Fortaleza', day:'2-digit', month:'2-digit',
    year:'numeric', hour:'2-digit', minute:'2-digit' });
}

/* Valor de um parâmetro como aparece para quem lê (tela e contrato). */
function ctValorLegivel(p, v){
  if(v === null || v === undefined || v === '') return '—';
  if(p.tipo !== 'numero') return String(v);
  if(p.formato) return ContratosRegras.formatarParametro(p.formato, v);
  return ContratosRegras.numeroCurto(v) + ' ' + (p.unidade || '');
}

const CT_ESTADOS = {
  rascunho:    ['Rascunho', 'agendado'],
  agendada:    ['Agendada', 'agendado'],
  vigente:     ['Vigente', 'concluido'],
  substituida: ['Substituída', 'cancelado'],
  arquivada:   ['Arquivada', 'cancelado']
};
function ctPillEstado(estado){
  const [rot, cls] = CT_ESTADOS[estado] || [estado, 'agendado'];
  return `<span class="pill ${cls}">${escapeHtml(rot)}</span>`;
}

function ctAlerta(titulo, linhas, classe){
  return `<div class="alerta-clinico ${classe||''}"><div class="conteudo"><strong>${escapeHtml(titulo)}</strong>` +
    (Array.isArray(linhas) ? linhas : [linhas]).filter(Boolean).map(l=>`<div class="linha">${l}</div>`).join('') +
    `</div></div>`;
}

function ctMostrarErro(msg){
  const el = document.getElementById('ct-erro');
  if(el){ el.innerHTML = msg ? ctAlerta('Não foi possível concluir', escapeHtml(msg)) : '';
          if(msg) el.scrollIntoView({ block: 'nearest' }); }
  else if(msg) alert(msg);
}

/* ---------- Configurações: cartões ---------- */
async function renderContratosConfig(){
  const cardPol = document.getElementById('card-politicas');
  const cardMod = document.getElementById('card-modelos');
  if(!cardPol || !cardMod) return;
  const podeVer = hasPermission('politicas','ver');
  cardPol.style.display = podeVer ? 'block' : 'none';
  cardMod.style.display = podeVer ? 'block' : 'none';
  if(!podeVer) return;
  document.getElementById('btn-nova-politica').style.display = hasPermission('politicas','editar') ? '' : 'none';
  document.getElementById('btn-enviar-modelo').style.display = ctEhAdmin() ? '' : 'none';

  pintarOpcoesContrato();
  const ok = await carregarContratosConfig(false);
  if(!ok){
    document.getElementById('politicas-resumo').innerHTML =
      ctAlerta('Não foi possível carregar as políticas', escapeHtml(CT.erro || ''));
    return;
  }
  pintarPoliticas();
  pintarModelos();
}

function ctResumoParametros(cfg){
  const chaves = ['multa_cancelamento_percentual','multa_cancelamento_teto_mensalidades','multa_atraso_percentual',
                  'juros_mora_mensal_percentual','prazo_aviso_falta_horas','limite_remarcacoes_mes','prazo_reposicao_dias'];
  return '<div class="pol-resumo">' + chaves.map(k=>{
    const p = ctParametro(k);
    return p ? `<span class="pol-resumo-item"><b>${escapeHtml(p.rotulo)}</b> ${escapeHtml(ctValorLegivel(p, cfg[k]))}</span>` : '';
  }).join('') + '</div>';
}

function pintarPoliticas(){
  const vig = ctVigente();
  const agendadas = CT.politicas.filter(p => p.estado === 'agendada');
  const inicial = CT.politicas.find(p => p.status === 'rascunho' && p.pendente_validacao && p.origem === 'migracao_inicial');
  let resumo = '';
  if(!vig){
    resumo += ctAlerta('Nenhuma política em vigor', [
      'Contratos novos ficam bloqueados até que uma versão seja publicada com a aprovação jurídica registrada.',
      inicial ? 'Há um rascunho com os valores transcritos do contrato aprovado, <b>pendentes de validação jurídica</b>.' : ''
    ]);
  }else{
    const ap = vig.aprovacao_juridica || {};
    resumo += `<div class="agenda-rule-note" style="margin-bottom:12px">
      <b>Versão ${vig.version} em vigor desde ${ctData(vig.effective_from)}</b>
      · aprovação jurídica: ${escapeHtml(ap.responsavel||'—')} (OAB ${escapeHtml(ap.oab||'—')}) em ${ctData(ap.data)}
      ${ctResumoParametros(vig.config || {})}
    </div>`;
  }
  agendadas.forEach(a => {
    resumo += ctAlerta('Versão agendada', `A versão ${a.version} entra em vigor em <b>${ctData(a.effective_from)}</b>. ` +
      'Contratos firmados até a véspera usam a versão vigente hoje.', 'info');
  });
  document.getElementById('politicas-resumo').innerHTML = resumo;

  const admin = ctEhAdmin(), podeEditar = hasPermission('politicas','editar');
  const linhas = CT.politicas.map(p=>{
    const ap = p.aprovacao_juridica || {};
    const acoes = [
      `<button class="btn btn-ghost btn-mini" onclick="abrirPoliticaModal('${idJs(p.id)}')">${p.status==='rascunho' && podeEditar ? 'Editar' : 'Ver'}</button>`,
      p.status==='rascunho' && admin ? `<button class="btn btn-primary btn-mini" onclick="abrirPublicarPolitica('${idJs(p.id)}')">Publicar…</button>` : '',
      p.status==='publicada' && admin ? `<button class="btn btn-ghost btn-mini" onclick="abrirArquivarPolitica('${idJs(p.id)}')">Arquivar</button>` : '',
      p.status!=='rascunho' && podeEditar ? `<button class="btn btn-ghost btn-mini" onclick="abrirPoliticaModal(null,'${idJs(p.id)}')">Copiar</button>` : '',
      `<button class="btn btn-ghost btn-mini" onclick="abrirAuditoriaPolitica('${idJs(p.id)}')">Auditoria</button>`
    ].join('');
    return `<tr>
      <td><b>${p.version ? 'v' + p.version : '—'}</b>${p.pendente_validacao ? '<div class="pol-nota">pendente de validação</div>' : ''}</td>
      <td>${ctPillEstado(p.estado)}</td>
      <td>${ctData(p.effective_from)}</td>
      <td style="font-size:12.5px">${p.aprovacao_juridica ? escapeHtml(ap.responsavel||'') + '<div class="pol-nota">OAB ' + escapeHtml(ap.oab||'') + ' · ' + ctData(ap.data) + '</div>' : '—'}</td>
      <td style="font-size:12.5px">${ctDataHora(p.published_at || p.updated_at)}</td>
      <td class="row-actions" style="flex-wrap:wrap">${acoes}</td>
    </tr>`;
  }).join('');
  document.getElementById('politicas-lista').innerHTML = CT.politicas.length
    ? `<table><thead><tr><th>Versão</th><th>Estado</th><th>Vigência</th><th>Aprovação jurídica</th><th>Atualizada</th><th></th></tr></thead><tbody>${linhas}</tbody></table>`
    : '<div class="vazio-sec">Nenhuma política cadastrada.</div>';
}

/* ---------- opções da contratação (só o Administrador altera) ---------- */
/* Padrão = decisões da clínica; o banco grava o mesmo na migração. */
const CONTRATO_OPCOES_PADRAO = Object.freeze({
  assinaturaManual: true, exigirViaDigitalizada: true, gerarParcelasReceber: true, envioCopia: false,
  unidadeAtendimento: 'Arabesk Fisioterapia & Saúde — Rua Luíza Amélia, nº 960, Centro, Piracuruca/PI'
});
const CONTRATO_OPCOES = [
  { chave: 'assinaturaManual', fixa: true, rotulo: 'Assinatura manuscrita após a impressão',
    desc: 'O contrato é impresso em A4 e assinado à mão pelo contratante e pela clínica. É a única modalidade disponível; assinatura eletrônica exigiria contratar um provedor.' },
  { chave: 'exigirViaDigitalizada', rotulo: 'Exigir a via assinada digitalizada para concluir',
    desc: 'O contrato só passa a "assinado" (e ativa o plano) depois que a via assinada for digitalizada e anexada. Desmarcado, basta a recepção confirmar a assinatura em papel.' },
  { chave: 'gerarParcelasReceber', rotulo: 'Gerar as parcelas em Contas a Receber, mês a mês',
    desc: 'Ao concluir a assinatura, cada parcela vira uma conta a receber com vencimento mensal no dia combinado. Nada é cobrado automaticamente; imprimir ou pré-visualizar não gera parcelas.' },
  { chave: 'envioCopia', rotulo: 'Enviar cópia ao aluno',
    desc: 'Mostra o botão "Enviar cópia" no contrato assinado (baixa o PDF e abre o WhatsApp do aluno para anexar).' }
];
let opcoesContratoAlteradas = false;

function opcoesContrato(){ return { ...CONTRATO_OPCOES_PADRAO, ...(DB.contractSettings || {}) }; }

function pintarOpcoesContrato(){
  const lista = document.getElementById('contrato-opcoes-lista');
  if(!lista) return;
  /* Uma atualização em tempo real não pode apagar o que o administrador está marcando. */
  if(opcoesContratoAlteradas && lista.childElementCount) return;
  const admin = ctEhAdmin();
  const atual = opcoesContrato();
  lista.innerHTML = CONTRATO_OPCOES.map(o => {
    const travada = !admin || o.fixa;
    return `<label class="chip${atual[o.chave] ? ' marcado' : ''}${travada ? ' travado' : ''}" id="chip-opc-${o.chave}">
      <input type="checkbox" data-opcao="${o.chave}"${atual[o.chave] ? ' checked' : ''}${travada ? ' disabled' : ''}
        onchange="marcarOpcaoContrato(this)">
      <span><strong>${escapeHtml(o.rotulo)}</strong><br><span class="pol-nota">${escapeHtml(o.desc)}</span></span>
    </label>`;
  }).join('') + `<div class="field" style="margin-top:6px"><label for="opc-unidade">Unidade de atendimento (sai no quadro-resumo do contrato)</label>
      <input id="opc-unidade" maxlength="300" value="${escapeAttr(atual.unidadeAtendimento || '')}" ${admin ? '' : 'disabled'}
        oninput="opcoesContratoAlteradas=true;document.getElementById('contrato-opcoes-status').innerHTML='<span class=&quot;pol-nota&quot;>Alterações não salvas.</span>'"></div>`;
  document.getElementById('btn-salvar-opcoes').style.display = admin ? '' : 'none';
  document.getElementById('contrato-opcoes-status').innerHTML = admin ? ''
    : '<span class="pol-nota">Somente o administrador altera estas opções.</span>';
}

function marcarOpcaoContrato(el){
  opcoesContratoAlteradas = true;
  document.getElementById('chip-opc-' + el.dataset.opcao)?.classList.toggle('marcado', el.checked);
  document.getElementById('contrato-opcoes-status').innerHTML = '<span class="pol-nota">Alterações não salvas.</span>';
}

document.getElementById('btn-salvar-opcoes')?.addEventListener('click', async ()=>{
  if(!ctEhAdmin()){ alert('Apenas o administrador altera as opções da contratação.'); return; }
  const btn = document.getElementById('btn-salvar-opcoes');
  const status = document.getElementById('contrato-opcoes-status');
  const novo = { ...opcoesContrato() };
  document.querySelectorAll('#contrato-opcoes-lista [data-opcao]').forEach(el => { novo[el.dataset.opcao] = el.checked; });
  novo.unidadeAtendimento = document.getElementById('opc-unidade').value.trim();
  const anterior = DB.contractSettings;
  DB.contractSettings = novo;
  btn.disabled = true;
  const r = await save('contractSettings', { silencioso: true });
  btn.disabled = false;
  if(r.ok){
    opcoesContratoAlteradas = false;
    status.innerHTML = '<span class="pill concluido">Opções salvas</span>';
  }else{
    DB.contractSettings = anterior;
    status.innerHTML = '<span class="pill cancelado">' + escapeHtml(r.erro) + '</span>';
  }
});

document.getElementById('btn-nova-politica')?.addEventListener('click', ()=>{
  const base = ctVigente() || CT.politicas.find(p => p.status === 'rascunho') || null;
  abrirPoliticaModal(null, base ? base.id : null);
});

/* ---------- editor de política ---------- */
function ctCampoParametro(p, valor, editavel){
  const id = 'pol-' + p.chave;
  const dis = editavel ? '' : ' disabled';
  const ajuda = escapeHtml(p.ajuda || '');
  const chip = p.no_contrato
    ? `<span class="pol-clausula" title="Número escrito na cláusula ${escapeAttr(p.clausula)} do contrato">cláusula ${escapeHtml(p.clausula)}</span>`
    : '<span class="pol-clausula interno" title="Regra interna do CRM; não aparece no contrato">uso interno</span>';
  if(p.tipo === 'texto'){
    return `<div class="pol-param">
      <label for="${id}">${escapeHtml(p.rotulo)} ${chip}</label>
      <textarea id="${id}" data-chave="${escapeAttr(p.chave)}" rows="2" maxlength="1000"${dis}>${escapeHtml(valor ?? '')}</textarea>
      <p class="password-hint">${ajuda}</p>
    </div>`;
  }
  const passo = p.casas > 0 ? String(1 / Math.pow(10, p.casas)) : '1';
  return `<div class="pol-param">
    <label for="${id}">${escapeHtml(p.rotulo)} ${chip}
      <span class="pol-ajuda" tabindex="0" title="${escapeAttr(p.ajuda || '')}" aria-label="${escapeAttr(p.ajuda || '')}">?</span></label>
    <div class="pol-entrada">
      <input type="number" id="${id}" data-chave="${escapeAttr(p.chave)}" min="${p.min}" max="${p.max}" step="${passo}"
        value="${valor === null || valor === undefined ? '' : escapeAttr(String(valor))}"${dis}
        oninput="atualizarSimulacaoPolitica()" inputmode="decimal">
      <span class="pol-unid">${escapeHtml(p.unidade || '')}</span>
    </div>
    <p class="password-hint">${ajuda} Faixa permitida: ${ContratosRegras.numeroCurto(p.min)} a ${ContratosRegras.numeroCurto(p.max)} ${escapeHtml(p.unidade || '')}.${p.obrigatorio ? '' : ' Opcional.'}</p>
  </div>`;
}

function ctLerConfigDoFormulario(){
  const cfg = {};
  document.querySelectorAll('#modal-body [data-chave]').forEach(el=>{
    const p = ctParametro(el.dataset.chave);
    if(!p) return;
    const bruto = String(el.value || '').trim();
    if(bruto === '') return;
    cfg[p.chave] = p.tipo === 'numero' ? Number(bruto.replace(',', '.')) : bruto;
  });
  return cfg;
}

function abrirPoliticaModal(id, copiarDeId){
  if(!CT.catalogo){ alert('As políticas ainda estão carregando. Tente de novo em instantes.'); return; }
  const existente = id ? CT.politicas.find(p => p.id === id) : null;
  if(id && !existente){ alert('Política não encontrada (pode ter sido alterada por outra pessoa).'); return; }
  const origem = copiarDeId ? CT.politicas.find(p => p.id === copiarDeId) : null;
  const cfg = existente ? existente.config : origem ? { ...origem.config } : {};
  const editavel = hasPermission('politicas','editar') && (!existente || existente.status === 'rascunho');
  if(!existente && !hasPermission('politicas','editar')){ alert('Seu perfil não pode criar políticas.'); return; }

  const cab = existente
    ? `<div class="pol-cab">${ctPillEstado(existente.estado)} ${existente.version ? '<b>Versão ' + existente.version + '</b>' : '<b>Rascunho</b>'}
         ${existente.effective_from ? ' · vigência a partir de ' + ctData(existente.effective_from) : ''}</div>`
    : `<div class="pol-cab"><b>Nova versão (rascunho)</b>${origem ? ' · copiada de ' + (origem.version ? 'v' + origem.version : 'rascunho') : ''}</div>`;
  const avisoValidacao = (existente?.pendente_validacao || (!existente && origem?.pendente_validacao))
    ? ctAlerta('Pendente de validação jurídica', 'Os valores foram transcritos do contrato aprovado e ainda não passaram por revisão. ' +
        'Só podem ser aplicados a contratos depois de publicados com a aprovação jurídica registrada.', 'info') : '';
  const avisoImutavel = existente && existente.status !== 'rascunho'
    ? '<div class="agenda-rule-note" style="margin-bottom:14px">Versão publicada é imutável. Para mudar algum valor, use <b>Copiar</b> e publique uma nova versão.</div>' : '';

  const secoes = CT.catalogo.categorias.map(cat=>{
    const params = ctParametros(p => p.categoria === cat.id);
    const fixos = (CT.catalogo.fixos || []).filter(f => f.categoria === cat.id);
    const naoPrev = (CT.catalogo.nao_previstos || []).filter(f => f.categoria === cat.id);
    return `<section class="pol-cat">
      <h4>${escapeHtml(cat.id)}. ${escapeHtml(cat.nome)}</h4>
      ${cat.id === 'D' ? '<p class="password-hint">O início da vigência de cada versão é definido na publicação.</p>' : ''}
      ${params.map(p => ctCampoParametro(p, cfg[p.chave], editavel)).join('')}
      ${fixos.map(f => `<div class="pol-fixo"><b>${escapeHtml(f.rotulo)}:</b> ${escapeHtml(f.valor)}
          <span class="pol-clausula">cláusula ${escapeHtml(f.clausula)}</span> <span class="pol-nota">definido no texto do contrato</span></div>`).join('')}
      ${naoPrev.map(f => `<div class="pol-fixo pol-nao-previsto"><b>${escapeHtml(f.rotulo)}:</b> não previsto no contrato vigente.
          <span class="pol-nota">${escapeHtml(f.motivo)}</span></div>`).join('')}
    </section>`;
  }).join('');

  const simulacao = `<section class="pol-cat pol-sim">
    <h4>Simulação do efeito nas cobranças</h4>
    <p class="password-hint">Exemplo com os valores acima. Não grava nada.</p>
    <div class="field-row">
      <div class="field"><label>Valor total do plano (R$)</label><input type="number" id="sim-total" min="0" step="0.01" value="900" oninput="atualizarSimulacaoPolitica()"></div>
      <div class="field"><label>Meses do plano</label><input type="number" id="sim-meses" min="1" max="12" value="3" oninput="atualizarSimulacaoPolitica()"></div>
      <div class="field"><label>Parcelas</label><input type="number" id="sim-parcelas" min="1" max="12" value="3" oninput="atualizarSimulacaoPolitica()"></div>
    </div>
    <div class="field-row">
      <div class="field"><label>Parcelas já pagas</label><input type="number" id="sim-pagas" min="0" max="12" value="1" oninput="atualizarSimulacaoPolitica()"></div>
      <div class="field"><label>Aulas previstas / disponibilizadas</label>
        <div class="field-row" style="margin:0"><input type="number" id="sim-previstas" min="1" value="24" oninput="atualizarSimulacaoPolitica()">
        <input type="number" id="sim-disp" min="0" value="8" oninput="atualizarSimulacaoPolitica()"></div></div>
      <div class="field"><label>Dias de atraso</label><input type="number" id="sim-atraso" min="0" max="365" value="10" oninput="atualizarSimulacaoPolitica()"></div>
    </div>
    <div id="sim-resultado"></div>
  </section>`;

  openModal({
    title: existente ? 'Política contratual' : 'Nova versão da política',
    largo: true,
    saveLabel: 'Salvar rascunho',
    bodyHtml: `${cab}${avisoValidacao}${avisoImutavel}<div id="ct-erro"></div>${secoes}${simulacao}
      ${editavel ? `<div class="field"><label for="pol-just">Justificativa da alteração *</label>
        <textarea id="pol-just" rows="2" maxlength="2000" placeholder="Ex.: redução da multa aprovada no parecer nº 12/2026"></textarea>
        <p class="password-hint">Cada alteração tem a sua justificativa, registrada na auditoria com os valores anteriores e os novos.
          ${existente?.justificativa ? `Última: “${escapeHtml(existente.justificativa)}”` : ''}</p></div>`
      : `<div class="agenda-rule-note"><b>Justificativa:</b> ${escapeHtml(existente?.justificativa || '—')}</div>`}`,
    onSave: editavel ? async ()=>{
      ctMostrarErro('');
      const r = await rpc('politica_salvar_rascunho', {
        p_id: existente ? existente.id : null,
        p_config: ctLerConfigDoFormulario(),
        p_justificativa: document.getElementById('pol-just').value,
        p_lido_em: existente ? existente.updated_at : null
      });
      if(!r.ok){ ctMostrarErro(r.erro); return; }
      closeModal();
      await carregarContratosConfig(true); pintarPoliticas();
    } : null,
    onDelete: existente && editavel ? async ()=>{
      const just = document.getElementById('pol-just').value.trim();
      if(just.length < 10){ ctMostrarErro('Escreva na justificativa o motivo da exclusão do rascunho.'); return false; }
      const r = await rpc('politica_excluir_rascunho', { p_id: existente.id, p_justificativa: just });
      if(!r.ok){ ctMostrarErro(r.erro); return false; }
      await carregarContratosConfig(true); pintarPoliticas();
      return true;
    } : null
  });
  atualizarSimulacaoPolitica();
}

function atualizarSimulacaoPolitica(){
  const out = document.getElementById('sim-resultado');
  if(!out) return;
  const R = ContratosRegras;
  const num = id => Number(document.getElementById(id)?.value);
  try{
    const cfg = ctLerConfigDoFormulario();
    const falta = ['multa_atraso_percentual','juros_mora_mensal_percentual','multa_cancelamento_percentual',
                   'multa_cancelamento_teto_mensalidades'].filter(k => !Number.isFinite(cfg[k]));
    if(falta.length){ out.innerHTML = '<p class="password-hint">Preencha multas, juros e teto para simular.</p>'; return; }
    const total = Math.round(num('sim-total') * 100);
    const meses = Math.trunc(num('sim-meses')), n = Math.trunc(num('sim-parcelas'));
    const pagas = Math.min(Math.trunc(num('sim-pagas')), n);
    const previstas = Math.trunc(num('sim-previstas')), disp = Math.min(Math.trunc(num('sim-disp')), previstas);
    const atraso = Math.trunc(num('sim-atraso'));
    if(!(total >= 0 && meses >= 1 && n >= 1 && n <= 12 && pagas >= 0 && previstas >= 1 && disp >= 0 && atraso >= 0)){
      out.innerHTML = '<p class="password-hint">Confira os valores do exemplo.</p>'; return;
    }
    const valores = R.dividirParcelas(total, n);
    const enc = R.calcularEncargosAtraso({ parcelaCent: valores[n-1], diasAtraso: atraso,
      multaPct: cfg.multa_atraso_percentual, jurosMensalPct: cfg.juros_mora_mensal_percentual });
    /* Vencimentos fictícios mês a mês; a rescisão cai logo depois da última paga. */
    const venc = i => `2000-${String(i + 1).padStart(2,'0')}-10`;
    const resc = R.calcularRescisao({
      valorTotalCent: total, mesesPlano: meses, aulasPrevistas: previstas, aulasDisponibilizadas: disp,
      parcelas: valores.map((v,i) => ({ vencimento: venc(i), valorCent: v, pagoCent: i < pagas ? v : 0 })),
      dataRescisao: pagas ? `2000-${String(pagas).padStart(2,'0')}-15` : '2000-01-01',
      politica: cfg
    });
    const m = v => 'R$ ' + R.moedaBR(v);
    out.innerHTML = `<div class="pol-sim-grade">
      <div><h5>Atraso de uma parcela</h5>
        <div class="pol-linha"><span>Parcela</span><b>${m(valores[n-1])}</b></div>
        <div class="pol-linha"><span>Multa (${R.numeroCurto(cfg.multa_atraso_percentual)}%)</span><b>${m(enc.multaCent)}</b></div>
        <div class="pol-linha"><span>Juros (${R.numeroCurto(cfg.juros_mora_mensal_percentual)}% ao mês × ${atraso} dia(s))</span><b>${m(enc.jurosCent)}</b></div>
        <div class="pol-linha total"><span>Total, sem correção</span><b>${m(enc.totalCent)}</b></div>
        <p class="password-hint">Correção pelo IPCA: a apurar com o índice oficial do período.</p></div>
      <div><h5>Rescisão antecipada pelo aluno</h5>
        <div class="pol-linha"><span>Serviços disponibilizados (${disp} de ${previstas} aulas)</span><b>${m(resc.servicosPrestadosCent)}</b></div>
        <div class="pol-linha"><span>Parcelas vincendas não pagas</span><b>${m(resc.vincendasCent)}</b></div>
        <div class="pol-linha"><span>Multa (${R.numeroCurto(cfg.multa_cancelamento_percentual)}% das vincendas = ${m(resc.multa.brutaCent)}; teto ${m(resc.multa.tetoCent)})</span><b>${m(resc.multa.multaCent)}</b></div>
        <div class="pol-linha"><span>Já pago</span><b>− ${m(resc.pagoCent)}</b></div>
        <div class="pol-linha total"><span>${resc.resultado === 'a_restituir' ? 'Clínica restitui' : resc.resultado === 'a_pagar' ? 'Aluno paga' : 'Quitado'}</span><b>${m(Math.abs(resc.liquidoCent))}</b></div>
        ${resc.limitadoAoTotal ? '<p class="password-hint">O valor devido foi limitado ao total do contrato.</p>' : ''}</div>
    </div>`;
  }catch(e){
    out.innerHTML = `<p class="password-hint">${escapeHtml(e.message)}</p>`;
  }
}

/* ---------- publicação ---------- */
function ctHtmlAprovacao(){
  const hoje = CT.hoje || hojeISO();
  return `<h4 class="pol-sub">Aprovação jurídica</h4>
    <div class="field-row">
      <div class="field"><label for="ap-nome">Advogado(a) responsável *</label><input id="ap-nome" maxlength="150"></div>
      <div class="field"><label for="ap-oab">Inscrição na OAB *</label><input id="ap-oab" maxlength="40" placeholder="Ex.: PI 12345"></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="ap-data">Data da aprovação *</label><input type="date" id="ap-data" max="${escapeAttr(hoje)}"></div>
      <div class="field"><label for="ap-ref">Referência</label><input id="ap-ref" maxlength="500" placeholder="Parecer, e-mail ou ata"></div>
    </div>`;
}
function ctLerAprovacao(){
  const v = id => document.getElementById(id).value.trim();
  return { responsavel: v('ap-nome'), oab: v('ap-oab'), data: v('ap-data'), referencia: v('ap-ref') };
}

/* Trecho da cláusula com o valor em destaque: o que mudaria no contrato. */
function ctTrechoComValor(lit, p, valorNovo){
  const bruto = String(lit.trecho || '');
  /* Mesma expressão que o banco usou para achar o número (catálogo). */
  const re = lit.modo === 'token' ? new RegExp('\\{\\{\\s*' + p.token + '\\s*\\}\\}') : new RegExp(p.padrao_literal, 'i');
  const m = re.exec(bruto);
  if(!m) return escapeHtml(bruto);
  let meio;
  if(lit.modo === 'token'){
    meio = `<mark>${escapeHtml(ctValorLegivel(p, valorNovo))}</mark>`;
  }else{
    const i = m[0].indexOf(m[1]);
    const igual = Number(lit.valor) === Number(valorNovo);
    meio = escapeHtml(m[0].slice(0, i)) + `<mark class="${igual ? '' : 'diverge'}">${escapeHtml(m[1])}</mark>` +
      escapeHtml(m[0].slice(i + m[1].length)) +
      (igual ? '' : ` <span class="pol-nota">(política: ${escapeHtml(ctValorLegivel(p, valorNovo))})</span>`);
  }
  return escapeHtml(bruto.slice(0, m.index)) + meio + escapeHtml(bruto.slice(m.index + m[0].length));
}

async function abrirPublicarPolitica(id){
  if(!ctEhAdmin()){ alert('Apenas o administrador publica políticas.'); return; }
  const pol = CT.politicas.find(p => p.id === id && p.status === 'rascunho');
  if(!pol){ alert('Rascunho não encontrado.'); return; }
  const div = await rpc('politica_divergencias_modelo', { p_config: pol.config });
  if(!div.ok){ alert(div.erro); return; }
  const vig = ctVigente();
  const modelo = ctModeloEmUso();
  const literais = modelo?.analise?.literais || [];
  const hoje = CT.hoje || hojeISO();

  const mudou = ctParametros().filter(p => !vig || String(vig.config[p.chave] ?? '') !== String(pol.config[p.chave] ?? ''));
  const tabela = mudou.length ? `<table class="pol-diff"><thead><tr><th>Parâmetro</th><th>${vig ? 'v' + vig.version + ' (vigente)' : 'Vigente'}</th><th>Nova</th><th>Contrato</th></tr></thead><tbody>` +
    mudou.map(p => `<tr><td>${escapeHtml(p.rotulo)}</td><td>${escapeHtml(vig ? ctValorLegivel(p, vig.config[p.chave]) : '—')}</td>
      <td><b>${escapeHtml(ctValorLegivel(p, pol.config[p.chave]))}</b></td>
      <td>${p.no_contrato ? 'cláusula ' + escapeHtml(p.clausula) : '<span class="pol-nota">uso interno</span>'}</td></tr>`).join('') + '</tbody></table>'
    : '<p class="password-hint">Nenhum valor diferente da versão vigente.</p>';

  const afetadas = mudou.filter(p => p.no_contrato).map(p => {
    const lit = literais.find(l => l.chave === p.chave);
    if(!lit) return '';
    return `<div class="pol-trecho"><div class="pol-nota">Cláusula ${escapeHtml(p.clausula)} · ${lit.modo === 'token' ? 'campo preenchido pelo CRM' : 'valor escrito no modelo'}</div>
      ${ctTrechoComValor(lit, p, pol.config[p.chave])}</div>`;
  }).join('');

  const divergencias = div.dados.divergencias || [];
  const avisoModelo = !modelo
    ? ctAlerta('Nenhum modelo de contrato publicado', 'A política pode ser publicada, mas contratos só serão emitidos depois que um modelo for publicado.', 'info')
    : divergencias.length
      ? ctAlerta(`O modelo v${modelo.version} ficará incompatível`, [
          `Em ${divergencias.length} cláusula(s) o modelo tem um número escrito diferente desta política (` +
          divergencias.map(d => `cláusula ${escapeHtml(d.clausula)}: modelo ${escapeHtml(ContratosRegras.numeroCurto(d.valor_modelo))}, política ${escapeHtml(ContratosRegras.numeroCurto(d.valor_politica))}`).join('; ') + ').',
          '<b>A emissão de contratos ficará bloqueada a partir da vigência</b> até que seja publicado um modelo com esses valores ou com as cláusulas parametrizadas por tokens.'
        ])
      : '';

  openModal({
    title: 'Publicar política contratual',
    largo: true,
    saveLabel: 'Publicar versão',
    bodyHtml: `<div id="ct-erro"></div>
      <h4 class="pol-sub">O que muda</h4>${tabela}
      ${afetadas ? `<h4 class="pol-sub">Cláusulas afetadas${modelo ? ' (modelo v' + modelo.version + ')' : ''}</h4>${afetadas}` : ''}
      ${avisoModelo}
      <h4 class="pol-sub">Vigência</h4>
      <div class="field"><label for="pub-vig">Vale para contratos firmados a partir de *</label>
        <input type="date" id="pub-vig" min="${escapeAttr(hoje)}" value="${escapeAttr(hoje)}">
        <p class="password-hint">Hoje ou uma data futura. A política nova nunca retroage.</p></div>
      ${ctHtmlAprovacao()}
      <div class="agenda-rule-note pol-confirma">
        <label><input type="checkbox" id="pub-confirmo"> Confirmo que as taxas e prazos desta versão foram aprovados juridicamente,
          que ela vale <b>somente para contratos novos</b> firmados a partir da vigência e que não altera contratos já assinados,
          PDFs guardados, cobranças antigas nem direitos adquiridos.</label>
        ${divergencias.length ? `<label style="margin-top:8px"><input type="checkbox" id="pub-ciente-bloqueio"> Estou ciente de que a emissão de contratos
          ficará bloqueada até a publicação de um modelo compatível.</label>` : ''}
      </div>`,
    onSave: async ()=>{
      ctMostrarErro('');
      if(!document.getElementById('pub-confirmo').checked){ ctMostrarErro('Marque a confirmação para publicar.'); return; }
      const ciente = document.getElementById('pub-ciente-bloqueio');
      if(ciente && !ciente.checked){ ctMostrarErro('Confirme que está ciente do bloqueio da emissão.'); return; }
      const r = await rpc('politica_publicar', { p_id: pol.id, p_effective_from: document.getElementById('pub-vig').value || null,
        p_aprovacao: ctLerAprovacao(), p_confirmo: true });
      if(!r.ok){ ctMostrarErro(r.erro); return; }
      closeModal();
      await carregarContratosConfig(true); pintarPoliticas();
    }
  });
}

function abrirArquivarPolitica(id){
  if(!ctEhAdmin()){ alert('Apenas o administrador arquiva políticas.'); return; }
  const pol = CT.politicas.find(p => p.id === id && p.status === 'publicada');
  if(!pol) return;
  const hoje = CT.hoje || hojeISO();
  const anterior = CT.politicas.filter(p => p.status === 'publicada' && p.id !== id && p.effective_from <= hoje)
    .sort((a,b) => (b.effective_from > a.effective_from ? 1 : b.effective_from < a.effective_from ? -1 : b.version - a.version))[0];
  const efeito = pol.estado === 'vigente'
    ? (anterior ? `A versão ${anterior.version} volta a valer para contratos <b>novos</b>.`
                : '<b>Não haverá política em vigor</b>: contratos novos ficarão bloqueados até outra publicação.')
    : pol.estado === 'agendada' ? 'A versão deixa de entrar em vigor na data agendada.' : 'A versão já não estava em vigor.';
  openModal({
    title: `Arquivar política v${pol.version}`,
    saveLabel: 'Arquivar',
    bodyHtml: `<div id="ct-erro"></div>
      <p>${efeito}</p>
      <p class="password-hint">Contratos assinados com esta versão continuam com ela: guardam a própria cópia das regras.</p>
      <div class="field"><label for="arq-just">Motivo *</label><textarea id="arq-just" rows="2" maxlength="2000"></textarea></div>`,
    onSave: async ()=>{
      const r = await rpc('politica_arquivar', { p_id: pol.id, p_justificativa: document.getElementById('arq-just').value });
      if(!r.ok){ ctMostrarErro(r.erro); return; }
      closeModal();
      await carregarContratosConfig(true); pintarPoliticas();
    }
  });
}

const CT_ACOES_AUDITORIA = { criar: 'Criou', editar: 'Editou', publicar: 'Publicou', arquivar: 'Arquivou', excluir: 'Excluiu' };

async function abrirAuditoriaPolitica(id){
  const r = await rpc('politica_auditoria', { p_id: id });
  if(!r.ok){ alert(r.erro); return; }
  const itens = (r.dados || []).map(a=>{
    let detalhe = '';
    if(a.acao === 'editar' && a.antes && a.depois){
      const chaves = [...new Set([...Object.keys(a.antes), ...Object.keys(a.depois)])]
        .filter(k => JSON.stringify(a.antes[k]) !== JSON.stringify(a.depois[k]));
      detalhe = chaves.length ? '<ul class="pol-mudancas">' + chaves.map(k=>{
        const p = ctParametro(k) || { rotulo: k, tipo: 'texto' };
        return `<li>${escapeHtml(p.rotulo)}: ${escapeHtml(ctValorLegivel(p, a.antes[k]))} → <b>${escapeHtml(ctValorLegivel(p, a.depois[k]))}</b></li>`;
      }).join('') + '</ul>' : '<div class="pol-nota">Sem mudança de valores.</div>';
    }else if(a.acao === 'publicar' && a.depois){
      const ap = a.depois.aprovacao_juridica || {};
      detalhe = `<div class="pol-nota">Versão ${a.depois.versao} · vigência ${ctData(a.depois.vigencia)} · aprovação de ${escapeHtml(ap.responsavel||'')} (OAB ${escapeHtml(ap.oab||'')}) em ${ctData(ap.data)}${ap.referencia ? ' · ' + escapeHtml(ap.referencia) : ''}</div>`;
    }
    return `<div class="evento">
      <div class="evento-data">${ctDataHora(a.em)} · ${escapeHtml(a.staff_nome || (a.acao === 'criar' && !a.staff_id ? 'migração inicial' : '—'))}</div>
      <div class="evento-titulo">${escapeHtml(CT_ACOES_AUDITORIA[a.acao] || a.acao)}${a.versao ? ' · v' + a.versao : ''}</div>
      ${a.justificativa ? `<div class="evento-desc">${escapeHtml(a.justificativa)}</div>` : ''}
      ${detalhe}
    </div>`;
  }).join('');
  openModal({ title: 'Auditoria da política', largo: true, onSave: null,
    bodyHtml: itens ? `<div class="linha-tempo">${itens}</div>` : '<div class="vazio-sec">Sem registros.</div>' });
}

/* ---------- modelos de contrato ---------- */
function ctEstadoModelo(m){
  const emUso = ctModeloEmUso();
  if(m.status === 'publicado') return emUso && emUso.id === m.id ? ['Em uso', 'concluido'] : ['Substituído', 'cancelado'];
  if(m.status === 'arquivado') return ['Arquivado', 'cancelado'];
  return ['Rascunho', 'agendado'];
}

function pintarModelos(){
  const admin = ctEhAdmin();
  const linhas = CT.modelos.map(m=>{
    const [rot, cls] = ctEstadoModelo(m);
    const bloq = (m.analise?.bloqueios || []).length;
    return `<tr>
      <td><b>${m.version ? 'v' + m.version : '—'}</b></td>
      <td>${escapeHtml(m.nome)}<div class="pol-nota">${escapeHtml(m.arquivo_nome)} · SHA-256 ${escapeHtml(m.arquivo_sha256.slice(0,12))}…</div></td>
      <td><span class="pill ${cls}">${rot}</span></td>
      <td>${m.status === 'rascunho' ? (bloq ? `<span class="pill cancelado">${bloq} pendência(s)</span>` : '<span class="pill concluido">Pronto</span>') : '—'}</td>
      <td style="font-size:12.5px">${ctDataHora(m.published_at || m.created_at)}</td>
      <td class="row-actions" style="flex-wrap:wrap">
        <button class="btn btn-ghost btn-mini" onclick="abrirModeloContrato('${idJs(m.id)}')">Análise</button>
        ${admin ? `<button class="btn btn-ghost btn-mini" onclick="baixarModeloOriginal('${idJs(m.id)}')">DOCX</button>` : ''}
        ${admin && m.status === 'publicado' ? `<button class="btn btn-ghost btn-mini" onclick="abrirArquivarModelo('${idJs(m.id)}')">Arquivar</button>` : ''}
      </td></tr>`;
  }).join('');
  const emUso = ctModeloEmUso();
  document.getElementById('modelos-lista').innerHTML =
    (emUso ? '' : ctAlerta('Nenhum modelo publicado', 'Contratos novos ficam bloqueados até a publicação de um modelo aprovado.', 'info')) +
    (CT.modelos.length
      ? `<table><thead><tr><th>Versão</th><th>Modelo</th><th>Estado</th><th>Pendências</th><th>Data</th><th></th></tr></thead><tbody>${linhas}</tbody></table>`
      : '<div class="vazio-sec">Nenhum modelo enviado. Envie o DOCX aprovado pelo jurídico.</div>');
}

function ctLerArquivoBase64(arquivo){
  return new Promise((ok, erro)=>{
    const leitor = new FileReader();
    leitor.onload = ()=> ok(String(leitor.result).replace(/^data:[^,]*,/, ''));
    leitor.onerror = ()=> erro(new Error('Não foi possível ler o arquivo.'));
    leitor.readAsDataURL(arquivo);
  });
}

async function enviarModeloContrato(input){
  const arquivo = input.files && input.files[0];
  input.value = '';
  if(!arquivo) return;
  if(!/\.docx$/i.test(arquivo.name)){ alert('Envie o modelo em formato .docx.'); return; }
  if(arquivo.size > 4 * 1024 * 1024){ alert('O arquivo passa de 4 MB.'); return; }
  const rotulo = document.getElementById('btn-enviar-modelo');
  rotulo.classList.add('carregando');
  try{
    const r = await chamarFuncao('modelos-contrato', {
      acao: 'enviar', arquivoNome: arquivo.name, nome: arquivo.name.replace(/\.docx$/i, ''),
      conteudoBase64: await ctLerArquivoBase64(arquivo)
    });
    if(!r.ok){ alert(r.erro); return; }
    await carregarContratosConfig(true); pintarModelos();
    if(r.dados.modelo?.repetido) alert('Este arquivo já foi enviado antes. Abrindo a análise existente.');
    abrirModeloContrato(r.dados.modelo.id);
  }catch(e){
    alert(e.message);
  }finally{
    rotulo.classList.remove('carregando');
  }
}
document.getElementById('modelo-arquivo')?.addEventListener('change', e => enviarModeloContrato(e.target));

function abrirModeloContrato(id){
  const m = CT.modelos.find(x => x.id === id);
  if(!m){ alert('Modelo não encontrado.'); return; }
  const an = m.analise || {};
  const vig = ctVigente();
  const [rot, cls] = ctEstadoModelo(m);
  const bloqueios = an.bloqueios || [], alertas = an.alertas || [];
  const conhecidos = new Set([...(CT.catalogo?.tokens_contrato || []), ...ctParametros(p => p.token).map(p => p.token)]);

  const linhasLit = (an.literais || []).map(l=>{
    const p = ctParametro(l.chave);
    if(!p) return '';
    const valPol = vig ? vig.config[l.chave] : undefined;
    const situacao = l.modo === 'token' ? '<span class="pill concluido">Preenchido pela política</span>'
      : !vig ? '<span class="pill agendado">Sem política vigente</span>'
      : Number(valPol) === Number(l.valor) ? '<span class="pill concluido">Confere</span>'
      : '<span class="pill cancelado">Diverge: bloqueia</span>';
    return `<tr><td>${escapeHtml(l.clausula)}</td><td>${escapeHtml(p.rotulo)}</td>
      <td>${l.modo === 'token' ? '<code>{{' + escapeHtml(p.token) + '}}</code>' : '<b>' + escapeHtml(ContratosRegras.numeroCurto(l.valor)) + '</b> <span class="pol-nota">escrito: "' + escapeHtml(l.texto) + '"</span>'}</td>
      <td>${vig ? escapeHtml(ctValorLegivel(p, valPol)) : '—'}</td><td>${situacao}</td></tr>`;
  }).join('');

  const ap = m.aprovacao_juridica;
  const podePublicar = ctEhAdmin() && m.status === 'rascunho' && !bloqueios.length;

  openModal({
    title: 'Modelo de contrato',
    largo: true,
    saveLabel: 'Publicar modelo…',
    bodyHtml: `<div class="pol-cab"><span class="pill ${cls}">${rot}</span> <b>${escapeHtml(m.nome)}</b>${m.version ? ' · versão ' + m.version : ''}</div>
      <div class="agenda-rule-note" style="margin-bottom:14px">
        Arquivo: ${escapeHtml(m.arquivo_nome)}<br>SHA-256: <code class="pol-hash">${escapeHtml(m.arquivo_sha256)}</code><br>
        Enviado em ${ctDataHora(m.created_at)}${m.published_at ? ' · publicado em ' + ctDataHora(m.published_at) : ''}
        ${ap ? `<br>Aprovação jurídica: ${escapeHtml(ap.responsavel)} (OAB ${escapeHtml(ap.oab)}) em ${ctData(ap.data)}${ap.referencia ? ' · ' + escapeHtml(ap.referencia) : ''}` : ''}
      </div>
      ${bloqueios.length ? ctAlerta(`${bloqueios.length} pendência(s) bloqueiam a publicação`, bloqueios.map(b => escapeHtml(b.mensagem) +
          (b.trecho ? `<div class="pol-nota">"${escapeHtml(b.trecho.slice(0,160))}…"</div>` : ''))) : ''}
      ${alertas.length ? ctAlerta('Avisos', alertas.map(a => escapeHtml(a.mensagem)), 'info') : ''}
      <h4 class="pol-sub">Números das cláusulas × política ${vig ? 'vigente (v' + vig.version + ')' : ''}</h4>
      ${linhasLit ? `<table class="pol-diff"><thead><tr><th>Cláusula</th><th>Parâmetro</th><th>No modelo</th><th>Política</th><th>Situação</th></tr></thead><tbody>${linhasLit}</tbody></table>` : '<p class="password-hint">Nenhuma cláusula parametrizável encontrada.</p>'}
      <h4 class="pol-sub">Campos {{token}} encontrados (${(an.tokens || []).length})</h4>
      <div class="pol-tokens">${(an.tokens || []).map(t => `<code class="${conhecidos.has(t) ? '' : 'desconhecido'}">{{${escapeHtml(t)}}}</code>`).join(' ')}</div>`,
    onSave: podePublicar ? async ()=>{ abrirPublicarModelo(m.id); } : null,
    onDelete: ctEhAdmin() && m.status === 'rascunho' ? async ()=>{
      const r = await rpc('modelo_excluir_rascunho', { p_id: m.id });
      if(!r.ok){ alert(r.erro); return false; }
      await carregarContratosConfig(true); pintarModelos();
      return true;
    } : null
  });
}

function abrirPublicarModelo(id){
  const m = CT.modelos.find(x => x.id === id && x.status === 'rascunho');
  if(!m) return;
  const emUso = ctModeloEmUso();
  openModal({
    title: 'Publicar modelo de contrato',
    saveLabel: 'Publicar modelo',
    bodyHtml: `<div id="ct-erro"></div>
      <p><b>${escapeHtml(m.nome)}</b> passa a ser usado nos contratos novos${emUso ? `, no lugar da versão ${emUso.version}` : ''}.</p>
      ${ctHtmlAprovacao()}
      <div class="field"><label for="pubm-just">Observação</label><input id="pubm-just" maxlength="2000"></div>
      <div class="agenda-rule-note pol-confirma"><label><input type="checkbox" id="pubm-confirmo"> Confirmo que este é o texto aprovado
        juridicamente (SHA-256 ${escapeHtml(m.arquivo_sha256.slice(0,12))}…) e que contratos já emitidos continuam com a versão em que foram gerados.</label></div>`,
    onSave: async ()=>{
      if(!document.getElementById('pubm-confirmo').checked){ ctMostrarErro('Marque a confirmação para publicar.'); return; }
      const r = await rpc('modelo_publicar', { p_id: m.id, p_aprovacao: ctLerAprovacao(), p_confirmo: true,
        p_justificativa: document.getElementById('pubm-just').value });
      if(!r.ok){ ctMostrarErro(r.erro); return; }
      closeModal();
      await carregarContratosConfig(true); pintarModelos(); pintarPoliticas();
    }
  });
}

function abrirArquivarModelo(id){
  const m = CT.modelos.find(x => x.id === id && x.status === 'publicado');
  if(!m) return;
  openModal({
    title: `Arquivar modelo v${m.version}`,
    saveLabel: 'Arquivar',
    bodyHtml: `<div id="ct-erro"></div>
      <p>${ctModeloEmUso()?.id === m.id ? 'É o modelo em uso: a versão publicada anterior, se houver, volta a ser usada nos contratos novos.' : 'Este modelo já não estava em uso.'}</p>
      <p class="password-hint">Contratos já emitidos com ele não mudam.</p>
      <div class="field"><label for="arqm-just">Motivo *</label><textarea id="arqm-just" rows="2" maxlength="2000"></textarea></div>`,
    onSave: async ()=>{
      const r = await rpc('modelo_arquivar', { p_id: m.id, p_justificativa: document.getElementById('arqm-just').value });
      if(!r.ok){ ctMostrarErro(r.erro); return; }
      closeModal();
      await carregarContratosConfig(true); pintarModelos();
    }
  });
}

async function baixarModeloOriginal(id){
  const r = await chamarFuncao('modelos-contrato', { acao: 'baixar', id });
  if(!r.ok){ alert(r.erro); return; }
  window.open(r.dados.url, '_blank', 'noopener');
}
