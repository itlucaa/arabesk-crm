/* =========================================================
   ARABESK CRM — Contratos: lista, Nova contratação e ficha
   ---------------------------------------------------------
   O navegador só coleta escolhas e mostra. Preço, política,
   modelo, vagas, número e PDF são decididos pela função do
   servidor /api/contratos, que grava pelo banco (com as
   mesmas conferências) e guarda os arquivos em storage
   privado. CPF e telefone aparecem mascarados na tela.
   ========================================================= */

const CTR = { lista: [], carregadoEm: 0, carregando: null };
const CTR_COLUNAS = 'id,numero,client_id,status,tipo,anterior_id,template_version,policy_id,policy_version,policy_snapshot,' +
  'opcoes_snapshot,partes,termos,conteudo_sha256,pdf_sha256,pdf_paginas,via_assinada_sha256,via_assinada_path,' +
  'data_assinatura,assinado_em,assinado_por,cancelado_em,motivo_cancelamento,created_by,created_at,student_plan_id';

const CTR_ESTADOS = {
  gerando:               ['Gerando PDF', 'agendado'],
  aguardando_assinatura: ['Aguardando assinatura', 'agendado'],
  assinado:              ['Assinado', 'concluido'],
  cancelado:             ['Cancelado', 'cancelado'],
  substituido:           ['Substituído', 'cancelado']
};
const ctrPill = s => { const [r, c] = CTR_ESTADOS[s] || [s, 'agendado']; return `<span class="pill ${c}">${escapeHtml(r)}</span>`; };
const ctrMoeda = cent => 'R$ ' + ContratosRegras.moedaBR(Number(cent) || 0);
const ctrData = iso => iso ? formatDateBR(String(iso).slice(0, 10)) : '—';
const ctrStaff = id => DB.staff.find(s => String(s.id) === String(id))?.name || '—';

async function carregarContratos(forcar){
  if(!forcar && CTR.carregadoEm && Date.now() - CTR.carregadoEm < 10000) return true;
  if(CTR.carregando) return CTR.carregando;
  CTR.carregando = (async ()=>{
    const passo = 1000, todos = [];
    for(let de = 0; ; de += passo){
      const { data, error } = await sb.from('contracts').select(CTR_COLUNAS).order('created_at', { ascending: false }).range(de, de + passo - 1);
      if(error){ CTR.erro = traduzirErro(error); return false; }
      todos.push(...data);
      if(data.length < passo) break;
    }
    CTR.lista = todos; CTR.erro = null; CTR.carregadoEm = Date.now();
    return true;
  })();
  try{ return await CTR.carregando; } finally{ CTR.carregando = null; }
}

/* ---------- lista ---------- */
async function renderContratos(){
  const tbody = document.getElementById('tbody-contratos');
  if(!tbody) return;
  document.getElementById('btn-nova-contratacao').style.display = hasPermission('contratos','criar') ? '' : 'none';
  const ok = await carregarContratos(false);
  const aviso = document.getElementById('ctr-aviso');
  aviso.innerHTML = ok ? '' : ctAlerta('Não foi possível carregar os contratos', escapeHtml(CTR.erro || ''));
  const termo = (document.getElementById('ctr-busca').value || '').toLowerCase().trim();
  const filtro = document.getElementById('ctr-filtro').value;
  const lista = CTR.lista.filter(c => {
    if(filtro === 'abertos' && !['gerando','aguardando_assinatura'].includes(c.status)) return false;
    if(filtro === 'assinado' && c.status !== 'assinado') return false;
    if(filtro === 'encerrados' && !['cancelado','substituido'].includes(c.status)) return false;
    if(!termo) return true;
    return String(c.numero).toLowerCase().includes(termo) || String(c.partes?.aluno?.nome || '').toLowerCase().includes(termo);
  });
  document.getElementById('empty-contratos').style.display = lista.length ? 'none' : 'block';
  tbody.innerHTML = lista.map(c => `<tr>
    <td><b>${escapeHtml(c.numero)}</b>${c.tipo === 'nova_versao' ? '<div class="pol-nota">nova versão</div>' : ''}</td>
    <td>${escapeHtml(c.partes?.aluno?.nome || '—')}${c.partes?.contratante?.tipo === 'responsavel' ? '<div class="pol-nota">resp.: ' + escapeHtml(c.partes.contratante.nome) + '</div>' : ''}</td>
    <td>${escapeHtml(c.termos?.plano_nome || '—')}</td>
    <td style="font-size:12.5px">${ctrData(c.termos?.data_inicio)} a ${ctrData(c.termos?.data_fim)}</td>
    <td>${ctrPill(c.status)}</td>
    <td>v${escapeHtml(String(c.policy_version))}</td>
    <td class="row-actions"><button class="btn btn-ghost btn-mini" onclick="abrirContrato('${idJs(c.id)}')">Abrir</button></td>
  </tr>`).join('');
}
document.getElementById('ctr-busca')?.addEventListener('input', renderContratos);
document.getElementById('ctr-filtro')?.addEventListener('change', renderContratos);
document.getElementById('btn-nova-contratacao')?.addEventListener('click', ()=> abrirNovaContratacao({}));

/* Contratos na aba Histórico da ficha do aluno */
async function pintarContratosDaFicha(clientId){
  const area = document.getElementById('ficha-contratos');
  if(!area) return;
  await carregarContratos(false);
  const meus = CTR.lista.filter(c => String(c.client_id) === String(clientId));
  if(!document.getElementById('ficha-contratos')) return;
  area.innerHTML = `<h4 style="margin:0 0 8px;font-size:13.5px">Contratos</h4>` + (meus.length
    ? '<div class="ficha-contratos">' + meus.map(c => `<button type="button" class="ficha-contrato" onclick="abrirContrato('${idJs(c.id)}')">
        <b>${escapeHtml(c.numero)}</b> ${ctrPill(c.status)}<span class="pol-nota">${escapeHtml(c.termos?.plano_nome || '')} · ${ctrData(c.termos?.data_inicio)} a ${ctrData(c.termos?.data_fim)} · política v${c.policy_version}</span>
      </button>`).join('') + '</div>'
    : '<p class="password-hint">Nenhum contrato emitido.</p>');
}

/* =========================================================
   NOVA CONTRATAÇÃO
   ========================================================= */
let NC = null;
const NC_PASSOS = ['Aluno', 'Contratante', 'Plano e horários', 'Revisão'];
const NC_FORMAS = ['PIX','Dinheiro','Cartão de crédito','Cartão de débito','Boleto','TED','Crediário'];
const NC_CICLO = { Mensal: 1, Trimestral: 3, Semestral: 6, Anual: 12 };

function abrirNovaContratacao({ clientId, anteriorId }){
  if(!hasPermission('contratos','criar')){ alert('Seu perfil não pode emitir contratos.'); return; }
  const anterior = anteriorId ? CTR.lista.find(c => c.id === anteriorId) : null;
  const t = anterior?.termos;
  NC = {
    passo: 0, anteriorId: anterior ? anterior.id : null,
    idem: crypto.randomUUID(),
    clientId: clientId || anterior?.client_id || '',
    form: {
      contratante: anterior?.partes?.contratante?.tipo || 'aluno',
      responsavel: anterior?.partes?.contratante?.tipo === 'responsavel' ? { nome: anterior.partes.contratante.nome,
        cpf: anterior.partes.contratante.cpf, nascimento: anterior.partes.contratante.nascimento,
        telefone: anterior.partes.contratante.telefone, email: anterior.partes.contratante.email } : {},
      complementos: {}, gravarNaFicha: true,
      planoId: t?.plano_id || '', planoDosPadroes: t?.plano_id || '', turmaIds: (t?.turmas || []).map(x => x.id),
      dataInicio: hojeISO(), diaVencimento: t?.dia_vencimento || 10, parcelas: t?.quantidade_parcelas || '',
      formaPagamento: t?.forma_pagamento || 'PIX', duracaoMin: t?.duracao_aula_minutos || '', frequencia: t?.frequencia_semanal || ''
    },
    ocupacao: {}, resumo: null, previaUrl: null, emitindo: false
  };
  openModal({ title: anterior ? `Nova versão do contrato ${anterior.numero}` : 'Nova contratação', largo: true, onSave: null, bodyHtml: '<div id="nc"></div>' });
  ncPintar();
}

function ncCliente(){ return DB.clients.find(c => String(c.id) === String(NC.clientId)) || null; }
function ncPlano(){ return (DB.pilatesPlans || []).find(p => String(p.id) === String(NC.form.planoId)) || null; }

function ncPintar(){
  const area = document.getElementById('nc');
  if(!area || !NC) return;
  const passos = NC_PASSOS.map((p, i) => `<span class="nc-passo${i === NC.passo ? ' atual' : i < NC.passo ? ' feito' : ''}">${i + 1}. ${p}</span>`).join('');
  const conteudo = [ncPassoAluno, ncPassoContratante, ncPassoPlano, ncPassoRevisao][NC.passo]();
  const ultimo = NC.passo === NC_PASSOS.length - 1;
  area.innerHTML = `<div class="nc-passos">${passos}</div>
    ${NC.anteriorId ? ctAlerta('Nova versão', 'Ao ser assinada, substitui o contrato anterior: o plano antigo se encerra na véspera do novo início e as parcelas futuras em aberto dele são canceladas.', 'info') : ''}
    <div id="ct-erro"></div>
    ${conteudo}
    <div class="nc-nav">
      ${NC.passo > 0 ? '<button type="button" class="btn btn-ghost" onclick="ncVoltar()">Voltar</button>' : '<span></span>'}
      ${ultimo ? '' : '<button type="button" class="btn btn-primary" id="nc-continuar" onclick="ncAvancar()">Continuar</button>'}
    </div>`;
  if(NC.passo === 2) ncAtualizarVagas();
  if(NC.passo === 3 && !NC.resumo) ncCalcular();
}

function ncVoltar(){ ncLer(); NC.passo--; NC.resumo = null; ncPintar(); }
function ncAvancar(){
  ncLer();
  const erro = ncValidarPasso();
  if(erro){ ctMostrarErro(erro); return; }
  NC.passo++; NC.resumo = null; ncPintar();
}

/* Lê os campos do passo atual para NC.form (os campos somem ao trocar de passo). */
function ncLer(){
  const v = id => { const el = document.getElementById(id); return el ? el.value.trim() : undefined; };
  const f = NC.form;
  if(NC.passo === 0){
    document.querySelectorAll('#nc [data-comp]').forEach(el => { f.complementos[el.dataset.comp] = el.value.trim(); });
    const g = document.getElementById('nc-gravar-ficha'); if(g) f.gravarNaFicha = g.checked;
  }
  if(NC.passo === 1){
    const tipo = document.querySelector('#nc input[name="nc-contratante"]:checked');
    if(tipo) f.contratante = tipo.value;
    if(f.contratante === 'responsavel'){
      const r = f.responsavel;
      ['nome','cpf','nascimento','telefone','email','endereco','numero','bairro','cidade','estado','cep'].forEach(k => {
        const x = v('nc-r-' + k); if(x !== undefined) r[k] = x;
      });
      const g = document.getElementById('nc-r-gravar'); if(g) f.gravarResponsavel = g.checked;
    }
  }
  if(NC.passo === 2){
    f.planoId = v('nc-plano') ?? f.planoId;
    f.dataInicio = v('nc-inicio') ?? f.dataInicio;
    f.diaVencimento = Number(v('nc-dia')) || f.diaVencimento;
    f.parcelas = Number(v('nc-parcelas')) || '';
    f.formaPagamento = v('nc-forma') ?? f.formaPagamento;
    f.duracaoMin = Number(v('nc-duracao')) || '';
    if(document.getElementById('nc-freq')) f.frequencia = Number(v('nc-freq')) || '';
    f.turmaIds = [...document.querySelectorAll('#nc [data-turma]:checked')].map(el => el.dataset.turma);
    const aj = document.getElementById('nc-ajuste');
    f.ajuste = aj && aj.checked ? { valorCent: Math.round(Number(String(v('nc-ajuste-valor')).replace(',', '.')) * 100), justificativa: v('nc-ajuste-just') } : null;
  }
}

function ncValidarPasso(){
  const c = ncCliente();
  if(NC.passo === 0){
    if(!c) return 'Escolha o aluno ou cadastre um novo.';
    if(NC.form.complementos.cpf && !ContratosRegras.validarCPF(NC.form.complementos.cpf)) return 'CPF informado inválido.';
  }
  if(NC.passo === 1 && NC.form.contratante === 'responsavel'){
    const r = NC.form.responsavel;
    if(!r.nome) return 'Informe o nome do responsável.';
    if(!ContratosRegras.validarCPF(r.cpf)) return 'CPF do responsável inválido.';
  }
  if(NC.passo === 2){
    if(!ncPlano()) return 'Escolha o plano.';
    if(!NC.form.turmaIds.length) return 'Escolha ao menos uma turma.';
  }
  return null;
}

/* ---------- passo 1: aluno ---------- */
const NC_CAMPOS_CONTRATO = [
  ['cpf', 'CPF'], ['birth', 'Data de nascimento', 'date'], ['phone', 'Telefone com DDD'], ['email', 'E-mail'],
  ['cep', 'CEP'], ['address', 'Logradouro'], ['number', 'Número'], ['district', 'Bairro'], ['city', 'Cidade'], ['state', 'UF']
];

function ncPassoAluno(){
  const c = ncCliente();
  if(!c){
    return `<div class="field"><label for="nc-busca">Buscar aluno por nome, telefone ou CPF</label>
        <input id="nc-busca" autocomplete="off" placeholder="Digite ao menos 3 caracteres" oninput="ncBuscar(this.value)"></div>
      <div id="nc-resultados"></div>
      ${hasPermission('clientes','criar') ? '<button type="button" class="btn btn-ghost" onclick="ncNovoAluno()">+ Cadastrar novo aluno</button>' : ''}
      <div id="nc-novo"></div>`;
  }
  const faltando = NC_CAMPOS_CONTRATO.filter(([k]) => !String(c[k] || '').trim());
  return `<div class="nc-aluno">
      <div><b>${escapeHtml(c.name)}</b><div class="pol-nota">CPF ${escapeHtml(ContratosRegras.mascararCPF(c.cpf) || 'não informado')}
        · nascimento ${c.birth ? ctrData(c.birth) : 'não informado'} · tel. ${escapeHtml(ContratosRegras.mascararTelefone(c.phone) || 'não informado')}</div></div>
      ${NC.anteriorId ? '' : '<button type="button" class="btn btn-ghost btn-mini" onclick="ncTrocarAluno()">Trocar</button>'}
    </div>
    <p class="password-hint">O contrato usa os dados cadastrais da ficha. Avaliações, diagnósticos e demais dados clínicos não entram no contrato.</p>
    ${faltando.length ? `<h4 class="pol-sub">Dados que faltam na ficha para o contrato</h4>
      <div class="nc-grade">${faltando.map(([k, rot, tipo]) => `<div class="field"><label>${escapeHtml(rot)}</label>
        <input data-comp="${k}" type="${tipo || 'text'}" maxlength="150" value="${escapeAttr(NC.form.complementos[k] || '')}"></div>`).join('')}</div>
      <label class="nc-check"><input type="checkbox" id="nc-gravar-ficha" ${NC.form.gravarNaFicha ? 'checked' : ''}> Gravar estes dados na ficha do aluno
        (só preenche campos vazios; nada que já está na ficha é sobrescrito)</label>`
      : '<div class="agenda-rule-note">A ficha tem todos os dados cadastrais que o contrato usa.</div>'}`;
}

function ncTrocarAluno(){ NC.clientId = ''; NC.form.complementos = {}; ncPintar(); }

const ncNormalizar = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

function ncBuscar(texto){
  const out = document.getElementById('nc-resultados');
  const t = ncNormalizar(texto), dig = String(texto).replace(/\D/g, '');
  if(t.length < 3){ out.innerHTML = ''; return; }
  const achados = DB.clients.filter(c => ncNormalizar(c.name).includes(t)
    || (dig.length >= 3 && (String(c.cpf || '').replace(/\D/g, '').includes(dig) || String(c.phone || '').replace(/\D/g, '').includes(dig))))
    .slice(0, 8);
  out.innerHTML = achados.length ? '<div class="nc-lista">' + achados.map(c => `<button type="button" class="nc-item" onclick="ncEscolherAluno('${idJs(c.id)}')">
      <b>${escapeHtml(c.name)}</b><span class="pol-nota">CPF ${escapeHtml(ContratosRegras.mascararCPF(c.cpf) || '—')} · tel. ${escapeHtml(ContratosRegras.mascararTelefone(c.phone) || '—')}</span>
    </button>`).join('') + '</div>' : '<p class="password-hint">Nenhum aluno encontrado.</p>';
}
function ncEscolherAluno(id){ NC.clientId = id; NC.form.complementos = {}; ctMostrarErro(''); ncPintar(); }

function ncNovoAluno(){
  document.getElementById('nc-novo').innerHTML = `<h4 class="pol-sub">Cadastro mínimo</h4>
    <div class="field"><label>Nome completo *</label><input id="nc-n-nome" maxlength="150"></div>
    <div class="nc-grade">
      <div class="field"><label>CPF</label><input id="nc-n-cpf" inputmode="numeric" maxlength="14"></div>
      <div class="field"><label>Nascimento *</label><input id="nc-n-nasc" type="date"></div>
      <div class="field"><label>WhatsApp/Celular *</label><input id="nc-n-fone" maxlength="20"></div>
      <div class="field"><label>E-mail</label><input id="nc-n-email" type="email" maxlength="120"></div>
    </div>
    <label class="nc-check"><input type="checkbox" id="nc-n-consent"> O aluno (ou responsável) foi informado sobre o tratamento dos dados para cadastro e contrato (LGPD) *</label>
    <div id="nc-n-duplicados"></div>
    <button type="button" class="btn btn-primary" onclick="ncSalvarAluno(false)">Salvar cadastro</button>`;
}

/* Não duplica: CPF igual bloqueia; nome + nascimento ou telefone iguais
   pedem confirmação humana. */
async function ncSalvarAluno(confirmado){
  const v = id => document.getElementById(id).value.trim();
  const nome = v('nc-n-nome'), cpf = v('nc-n-cpf').replace(/\D/g, ''), nasc = v('nc-n-nasc'), fone = v('nc-n-fone');
  if(!nome || !nasc || fone.replace(/\D/g, '').length < 10){ ctMostrarErro('Preencha nome, nascimento e telefone com DDD.'); return; }
  if(cpf && !ContratosRegras.validarCPF(cpf)){ ctMostrarErro('CPF inválido.'); return; }
  if(!document.getElementById('nc-n-consent').checked){ ctMostrarErro('Registre a ciência do aluno sobre o tratamento dos dados.'); return; }
  const dup = document.getElementById('nc-n-duplicados');
  const mesmoCpf = cpf && DB.clients.find(c => String(c.cpf || '').replace(/\D/g, '') === cpf);
  if(mesmoCpf){
    dup.innerHTML = ctAlerta('Já existe cadastro com este CPF', `${escapeHtml(mesmoCpf.name)} · <button type="button" class="btn btn-ghost btn-mini" onclick="ncEscolherAluno('${idJs(mesmoCpf.id)}')">Usar este cadastro</button>`);
    return;
  }
  const foneDig = fone.replace(/\D/g, '');
  const parecidos = DB.clients.filter(c => (ncNormalizar(c.name) === ncNormalizar(nome) && String(c.birth || '').slice(0, 10) === nasc)
    || (foneDig.length >= 10 && String(c.phone || '').replace(/\D/g, '').endsWith(foneDig.slice(-9))));
  if(parecidos.length && !confirmado){
    dup.innerHTML = ctAlerta('Possível cadastro repetido', parecidos.slice(0, 5).map(c =>
      `${escapeHtml(c.name)} (nasc. ${c.birth ? ctrData(c.birth) : '—'}, tel. ${escapeHtml(ContratosRegras.mascararTelefone(c.phone) || '—')})
       <button type="button" class="btn btn-ghost btn-mini" onclick="ncEscolherAluno('${idJs(c.id)}')">Usar este</button>`).concat(
      ['<button type="button" class="btn btn-ghost btn-mini" onclick="ncSalvarAluno(true)">Confirmo que é outra pessoa: cadastrar mesmo assim</button>']), 'info');
    return;
  }
  const novo = { id: uid(), name: nome, cpf: cpf ? ContratosRegras.formatarCPF(cpf) : '', birth: nasc, phone: fone,
                 email: v('nc-n-email'), consent: true, consentAt: new Date().toISOString(), createdAt: hojeISO(),
                 origin: 'Contratação', color: '#1BAE8C' };
  DB.clients.push(novo);
  const r = await save('clients', { silencioso: true });
  if(!r.ok){ ctMostrarErro(r.erro); return; }
  ncEscolherAluno(novo.id);
}

/* ---------- passo 2: contratante ---------- */
function ncIdadeAluno(){
  const c = ncCliente();
  const nasc = String(c?.birth || NC.form.complementos.birth || '').slice(0, 10);
  return ContratosRegras.dataValida(nasc) && nasc <= hojeISO() ? ContratosRegras.idadeEm(nasc, hojeISO()) : null;
}

function ncPassoContratante(){
  const c = ncCliente();
  const idade = ncIdadeAluno();
  const menor = idade !== null && idade < 18;
  if(menor) NC.form.contratante = 'responsavel';
  const r = NC.form.responsavel;
  if(!r.nome && c.responsible) r.nome = c.responsible;
  if(!r.cpf && c.responsibleCpf) r.cpf = c.responsibleCpf;
  const resp = NC.form.contratante === 'responsavel';
  const campo = (k, rot, tipo, extra) => `<div class="field"><label>${rot}</label>
    <input id="nc-r-${k}" type="${tipo || 'text'}" maxlength="150" value="${escapeAttr(r[k] || '')}" ${extra || ''}></div>`;
  return `${menor ? ctAlerta('Aluno menor de idade', `O aluno tem ${idade} anos. O contrato é firmado pelo responsável legal, que assina como contratante.`, 'info') : ''}
    <div class="nc-opcoes">
      <label class="nc-check"><input type="radio" name="nc-contratante" value="aluno" ${!resp ? 'checked' : ''} ${menor ? 'disabled' : ''}
        onchange="ncLer();ncPintar()"> O próprio aluno é o contratante</label>
      <label class="nc-check"><input type="radio" name="nc-contratante" value="responsavel" ${resp ? 'checked' : ''}
        onchange="ncLer();ncPintar()"> Responsável legal ou financeiro</label>
    </div>
    ${resp ? `<div class="nc-grade">
        ${campo('nome', 'Nome completo *')}${campo('cpf', 'CPF *', 'text', 'inputmode="numeric"')}
        ${campo('nascimento', 'Nascimento *', 'date')}${campo('telefone', 'Telefone com DDD *')}
        ${campo('email', 'E-mail', 'email')}${campo('cep', 'CEP')}
        ${campo('endereco', 'Logradouro *')}${campo('numero', 'Número *')}
        ${campo('bairro', 'Bairro')}${campo('cidade', 'Cidade *')}${campo('estado', 'UF')}
      </div>
      <button type="button" class="btn btn-ghost btn-mini" onclick="ncCopiarEndereco()">Usar o endereço do aluno</button>
      <label class="nc-check"><input type="checkbox" id="nc-r-gravar" ${NC.form.gravarResponsavel !== false ? 'checked' : ''}>
        Gravar nome e CPF do responsável na ficha do aluno, se estiverem vazios</label>`
    : '<p class="password-hint">Os dados do contratante serão os do aluno, conferidos no passo anterior.</p>'}`;
}

function ncCopiarEndereco(){
  const c = ncCliente(), comp = NC.form.complementos;
  const pega = k => c[k] || comp[k] || '';
  [['endereco','address'],['numero','number'],['bairro','district'],['cidade','city'],['estado','state'],['cep','cep']]
    .forEach(([d, o]) => { const el = document.getElementById('nc-r-' + d); if(el) el.value = pega(o); });
}

/* ---------- passo 3: plano e horários ---------- */
function ncPassoPlano(){
  const f = NC.form;
  const planos = (DB.pilatesPlans || []).slice().sort((a, b) => String(a.nome).localeCompare(String(b.nome)));
  const plano = ncPlano();
  const meses = plano ? (NC_CICLO[plano.ciclo] || 1) : 1;
  const freqNum = plano ? parseInt(String(plano.frequencia || '').replace(/\D/g, ''), 10) : 0;
  const freqLivre = plano && (!freqNum || /ou mais|personal/i.test(String(plano.frequencia)));
  /* Ao escolher (ou trocar) o plano, parcelas e duração voltam ao padrão
     dele: uma parcela por mês e a duração cadastrada no catálogo. */
  if(plano && f.planoDosPadroes !== plano.id){
    f.parcelas = meses; f.duracaoMin = Number(plano.duracao) || 60; f.planoDosPadroes = plano.id;
  }
  if(!f.parcelas || f.parcelas > meses) f.parcelas = meses;
  if(!f.duracaoMin) f.duracaoMin = Number(plano?.duracao) || 60;
  const turmas = (DB.pilatesClasses || []).slice().sort((a, b) => String(a.dia).localeCompare(String(b.dia)) || String(a.horario).localeCompare(String(b.horario)));
  const podeAjustar = hasPermission('financeiro','editar');
  const total = plano ? Math.round(Number(plano.valorMensal) * 100) * meses : 0;
  return `<div class="field"><label for="nc-plano">Plano (tabela oficial de preços) *</label>
      <select id="nc-plano" onchange="ncLer();ncPintar()">
        <option value="">Selecione</option>
        ${planos.map(p => { const m = NC_CICLO[p.ciclo] || 1; const t = Math.round(Number(p.valorMensal) * 100) * m;
          return `<option value="${escapeAttr(p.id)}"${String(p.id) === String(f.planoId) ? ' selected' : ''}${t > 0 ? '' : ' disabled'}>
            ${escapeHtml(p.nome)} — ${escapeHtml(p.ciclo || '')} — ${t > 0 ? ctrMoeda(t) : 'sem preço'}</option>`; }).join('')}
      </select>
      ${plano ? `<p class="password-hint">${escapeHtml(plano.frequencia || '')} · ${meses} mês(es) · ${ctrMoeda(Math.round(Number(plano.valorMensal) * 100))} por mês · total ${ctrMoeda(total)}</p>` : ''}
    </div>
    ${freqLivre ? `<div class="field"><label for="nc-freq">Aulas por semana *</label><input id="nc-freq" type="number" min="1" max="7" value="${escapeAttr(String(f.frequencia || ''))}"></div>` : ''}
    <div class="nc-grade">
      <div class="field"><label for="nc-inicio">Início *</label><input id="nc-inicio" type="date" min="${hojeISO()}" value="${escapeAttr(f.dataInicio)}" onchange="ncLer();ncAtualizarVagas()"></div>
      <div class="field"><label for="nc-duracao">Duração da aula (min) *</label><input id="nc-duracao" type="number" min="20" max="180" value="${escapeAttr(String(f.duracaoMin))}"></div>
      <div class="field"><label for="nc-dia">Dia de vencimento *</label><input id="nc-dia" type="number" min="1" max="31" value="${escapeAttr(String(f.diaVencimento))}"></div>
      <div class="field"><label for="nc-parcelas">Parcelas (mês a mês) *</label>
        <select id="nc-parcelas">${Array.from({ length: meses }, (_, i) => i + 1).map(n => `<option value="${n}"${n === Number(f.parcelas) ? ' selected' : ''}>${n}x</option>`).join('')}</select></div>
      <div class="field"><label for="nc-forma">Forma de pagamento *</label>
        <select id="nc-forma">${NC_FORMAS.map(x => `<option${x === f.formaPagamento ? ' selected' : ''}>${x}</option>`).join('')}</select></div>
    </div>
    <h4 class="pol-sub">Turmas (dias e horários) *</h4>
    <p class="password-hint">Cada turma escolhida reserva uma vaga durante toda a vigência. O limite por horário segue a política vigente (cláusula 3.3).</p>
    <div id="nc-turmas">${turmas.length ? turmas.map(t => `<label class="nc-check nc-turma">
        <input type="checkbox" data-turma="${escapeAttr(t.id)}" ${f.turmaIds.includes(String(t.id)) ? 'checked' : ''}>
        <span><b>${escapeHtml(t.dia || '—')} às ${escapeHtml(t.horario || '—')}</b> · ${escapeHtml(t.nome || '')}
        <span class="pol-nota" data-vaga="${escapeAttr(t.id)}">consultando vagas…</span></span></label>`).join('')
      : '<div class="vazio-sec">Nenhuma turma cadastrada em Pilates > Catálogo.</div>'}</div>
    ${podeAjustar ? `<h4 class="pol-sub">Ajuste de preço</h4>
      <label class="nc-check"><input type="checkbox" id="nc-ajuste" ${f.ajuste ? 'checked' : ''} onchange="document.getElementById('nc-ajuste-campos').hidden=!this.checked">
        Usar um valor diferente da tabela (fica registrado com a justificativa)</label>
      <div id="nc-ajuste-campos" ${f.ajuste ? '' : 'hidden'} class="nc-grade">
        <div class="field"><label>Valor total ajustado (R$)</label><input id="nc-ajuste-valor" type="number" min="0.01" step="0.01" value="${f.ajuste ? escapeAttr(String(f.ajuste.valorCent / 100)) : ''}"></div>
        <div class="field"><label>Justificativa</label><input id="nc-ajuste-just" maxlength="500" value="${escapeAttr(f.ajuste?.justificativa || '')}"></div>
      </div>` : ''}`;
}

async function ncAtualizarVagas(){
  const plano = ncPlano();
  const inicio = ContratosRegras.dataValida(NC.form.dataInicio) ? NC.form.dataInicio : hojeISO();
  const fim = ContratosRegras.fimDaVigencia(inicio, plano ? (NC_CICLO[plano.ciclo] || 1) : 1);
  const r = await rpc('turmas_ocupacao', { p_inicio: inicio, p_fim: fim, p_ignorar_contrato: NC.anteriorId || null });
  if(!r.ok || !NC) return;
  NC.ocupacao = r.dados || {};
  document.querySelectorAll('#nc [data-vaga]').forEach(el => {
    const o = NC.ocupacao[el.dataset.vaga];
    if(!o){ el.textContent = ''; return; }
    const cheia = o.ocupadas >= o.limite;
    el.textContent = cheia ? `sem vaga (${o.ocupadas} de ${o.limite})` : `${o.limite - o.ocupadas} vaga(s) de ${o.limite}`;
    el.classList.toggle('sem-vaga', cheia);
    const cb = document.querySelector(`#nc [data-turma="${CSS.escape(el.dataset.vaga)}"]`);
    if(cb && cheia && !cb.checked) cb.disabled = true;
  });
}

/* ---------- passo 4: revisão, prévia e emissão ---------- */
function ncFormParaServidor(){
  const f = NC.form;
  return { clientId: NC.clientId, anteriorId: NC.anteriorId || undefined, contratante: f.contratante, responsavel: f.responsavel, complementos: f.complementos,
           planoId: f.planoId, turmaIds: f.turmaIds, dataInicio: f.dataInicio, diaVencimento: Number(f.diaVencimento),
           parcelas: Number(f.parcelas), formaPagamento: f.formaPagamento, duracaoMin: Number(f.duracaoMin),
           frequencia: f.frequencia ? Number(f.frequencia) : undefined, ajuste: f.ajuste || undefined };
}

async function ncCalcular(){
  const alvo = document.getElementById('nc-revisao');
  if(!alvo) return;
  alvo.innerHTML = '<div class="vazio-sec">Conferindo com o banco…</div>';
  if(!CT.catalogo) await carregarContratosConfig(false);
  const r = await chamarFuncao('contratos', { acao: 'calcular', form: ncFormParaServidor() });
  if(!document.getElementById('nc-revisao')) return;
  if(!r.ok){ alvo.innerHTML = ctAlerta('Não foi possível conferir', escapeHtml(r.erro)); return; }
  NC.resumo = r.dados;
  ncPintarRevisao();
}

function ncPassoRevisao(){ return '<div id="nc-revisao"></div>'; }

function ctrHtmlResumo(partes, termos, politica){
  const C = partes.contratante, A = partes.aluno;
  const cat = CT.catalogo;
  const pol = politica?.config || {};
  const chave = k => { const p = cat?.parametros?.find(x => x.chave === k); return p ? `<span class="pol-resumo-item"><b>${escapeHtml(p.rotulo)}</b> ${escapeHtml(ctValorLegivel(p, pol[k]))}</span>` : ''; };
  return `<div class="nc-resumo">
    <div><h5>Contratante</h5><b>${escapeHtml(C.nome)}</b>${C.tipo === 'responsavel' ? ' <span class="pill agendado">responsável</span>' : ''}
      <div class="pol-nota">CPF ${escapeHtml(ContratosRegras.mascararCPF(C.cpf))} · nasc. ${ctrData(C.nascimento)} · tel. ${escapeHtml(ContratosRegras.mascararTelefone(C.telefone))}</div>
      <div class="pol-nota">${escapeHtml(C.endereco)}</div></div>
    <div><h5>Aluno</h5><b>${escapeHtml(A.nome)}</b>${partes.menor ? ' <span class="pill agendado">menor de idade</span>' : ''}
      <div class="pol-nota">CPF ${escapeHtml(ContratosRegras.mascararCPF(A.cpf) || 'não informado')} · nasc. ${ctrData(A.nascimento)}</div></div>
    <div><h5>Plano</h5><b>${escapeHtml(termos.plano_nome)}</b>
      <div class="pol-nota">${escapeHtml(termos.modalidade)} · ${termos.frequencia_semanal}x por semana · ${termos.duracao_aula_minutos} min · ${termos.aulas_previstas} aulas previstas</div>
      <div class="pol-nota">${escapeHtml(termos.dias_horarios)}</div>
      <div class="pol-nota">Vigência: ${ctrData(termos.data_inicio)} a ${ctrData(termos.data_fim)} · ${escapeHtml(termos.unidade)}</div></div>
    <div><h5>Valores</h5><b>${ctrMoeda(termos.valor_total_cent)}</b> em ${termos.quantidade_parcelas}x · ${escapeHtml(termos.forma_pagamento)}
      ${termos.ajuste ? `<div class="pol-nota">Ajustado: tabela ${ctrMoeda(termos.ajuste.tabela_cent)} · motivo: ${escapeHtml(termos.ajuste.justificativa)}</div>` : '<div class="pol-nota">Preço da tabela oficial</div>'}
      <table class="pol-diff nc-parcelas"><tbody>${termos.parcelas.map(p => `<tr><td>${p.n}ª</td><td>${ctrData(p.vencimento)}</td><td style="text-align:right">${ctrMoeda(p.valor_cent)}</td></tr>`).join('')}</tbody></table></div>
  </div>
  ${politica ? `<div class="agenda-rule-note"><b>Política aplicada: versão ${politica.version}</b> (vigente desde ${ctrData(politica.effective_from)})
    <div class="pol-resumo">${['multa_cancelamento_percentual','multa_cancelamento_teto_mensalidades','multa_atraso_percentual','juros_mora_mensal_percentual','prazo_aviso_falta_horas','limite_remarcacoes_mes','prazo_reposicao_dias','alunos_por_horario'].map(chave).join('')}</div></div>` : ''}`;
}

function ncPintarRevisao(){
  const alvo = document.getElementById('nc-revisao');
  const r = NC.resumo;
  if(!alvo || !r) return;
  if(r.erros?.length){
    alvo.innerHTML = ctAlerta('Corrija antes de emitir', r.erros.map(e => escapeHtml(e.mensagem))) +
      '<p class="password-hint">Volte ao passo correspondente, ajuste e retorne à revisão.</p>';
    return;
  }
  alvo.innerHTML = `${(r.avisos || []).length ? ctAlerta('Confira', r.avisos.map(a => escapeHtml(a)), 'info') : ''}
    ${ctrHtmlResumo(r.partes, r.termos, r.politica)}
    <p class="password-hint">Modelo de contrato v${r.modelo.version}. Nada foi gravado ainda: a prévia não gera contrato, número nem cobrança.</p>
    <div class="nc-acoes">
      <button type="button" class="btn btn-ghost" id="nc-btn-previa" onclick="ncPrevia()">Gerar prévia A4</button>
    </div>
    <div id="nc-previa"></div>
    <label class="nc-check"><input type="checkbox" id="nc-conferi"> Conferi os dados e as condições com o contratante</label>
    <div class="nc-acoes"><button type="button" class="btn btn-primary" id="nc-btn-emitir" onclick="ncEmitir()">Emitir contrato</button></div>`;
}

function ctrBlobDeBase64(b64, tipo){
  const bin = atob(b64), bytes = new Uint8Array(bin.length);
  for(let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: tipo });
}

function ctrHtmlVisualizador(url, paginas, nomeArquivo){
  return `<div class="ctr-pdf-barra">
      <span class="pol-nota">${paginas ? paginas + ' página(s) A4' : 'PDF A4'}</span>
      <span class="ctr-pdf-botoes">
        <button type="button" class="btn btn-ghost btn-mini" onclick="ctrImprimir('${idJs(url)}')">Imprimir A4</button>
        <a class="btn btn-ghost btn-mini" href="${escapeAttr(url)}" download="${escapeAttr(nomeArquivo)}">Baixar PDF</a>
        <a class="btn btn-ghost btn-mini" href="${escapeAttr(url)}" target="_blank" rel="noopener">Abrir em nova aba</a>
      </span></div>
    <iframe class="ctr-pdf" src="${escapeAttr(url)}" title="Contrato em PDF"></iframe>`;
}

/* Impressão pelo diálogo nativo do navegador, a partir do PDF (A4 já
   definido no arquivo). Se o navegador não imprimir PDF num quadro
   (alguns Safari), abre o PDF numa aba para imprimir de lá. */
function ctrImprimir(url){
  const quadro = document.createElement('iframe');
  quadro.className = 'ctr-quadro-impressao';
  quadro.src = url;
  quadro.onload = () => {
    try{ quadro.contentWindow.focus(); quadro.contentWindow.print(); }
    catch(e){ window.open(url, '_blank', 'noopener'); }
    setTimeout(() => quadro.remove(), 60000);
  };
  document.body.appendChild(quadro);
}

async function ncPrevia(){
  const btn = document.getElementById('nc-btn-previa');
  btn.disabled = true; btn.textContent = 'Gerando prévia…';
  const r = await chamarFuncao('contratos', { acao: 'previa', form: ncFormParaServidor() });
  if(!document.getElementById('nc-previa')) return;
  btn.disabled = false; btn.textContent = 'Gerar prévia A4';
  if(!r.ok){ ctMostrarErro(r.erro); return; }
  if(r.dados.erros?.length){ NC.resumo = r.dados; ncPintarRevisao(); return; }
  if(NC.previaUrl) URL.revokeObjectURL(NC.previaUrl);
  NC.previaUrl = URL.createObjectURL(ctrBlobDeBase64(r.dados.pdfBase64, 'application/pdf'));
  document.getElementById('nc-previa').innerHTML = ctrHtmlVisualizador(NC.previaUrl, r.dados.paginas, 'previa-contrato.pdf');
}

async function ncEmitir(){
  if(NC.emitindo) return;
  if(!document.getElementById('nc-conferi').checked){ ctMostrarErro('Confirme que conferiu os dados com o contratante.'); return; }
  NC.emitindo = true;
  const btn = document.getElementById('nc-btn-emitir');
  btn.disabled = true; btn.textContent = 'Emitindo…';
  /* A mesma chave em todas as tentativas: clicar de novo ou repetir após
     falha de rede nunca cria dois contratos. */
  const r = await chamarFuncao('contratos', { acao: 'emitir', idempotencyKey: NC.idem, form: ncFormParaServidor() });
  NC.emitindo = false;
  if(!r.ok){
    if(document.getElementById('nc-btn-emitir')){ btn.disabled = false; btn.textContent = 'Tentar emitir de novo'; }
    ctMostrarErro(r.erro);
    return;
  }
  await ncGravarComplementos();
  const id = r.dados.contrato.id;
  if(NC.previaUrl) URL.revokeObjectURL(NC.previaUrl);
  NC = null;
  await carregarContratos(true);
  if(document.querySelector('.view.active')?.id === 'view-contratos') renderContratos();
  abrirContrato(id);
}

/* Preenche na ficha só o que estava vazio (nunca sobrescreve). */
async function ncGravarComplementos(){
  const c = ncCliente();
  if(!c || !hasPermission('clientes','editar')) return;
  let mudou = false;
  if(NC.form.gravarNaFicha){
    for(const [k, v] of Object.entries(NC.form.complementos)){
      if(v && !String(c[k] || '').trim()){ c[k] = k === 'cpf' ? ContratosRegras.formatarCPF(v) : v; mudou = true; }
    }
  }
  if(NC.form.contratante === 'responsavel' && NC.form.gravarResponsavel !== false){
    if(!String(c.responsible || '').trim() && NC.form.responsavel.nome){ c.responsible = NC.form.responsavel.nome; mudou = true; }
    if(!String(c.responsibleCpf || '').trim() && NC.form.responsavel.cpf){ c.responsibleCpf = ContratosRegras.formatarCPF(NC.form.responsavel.cpf); mudou = true; }
  }
  if(mudou) await save('clients', { silencioso: true });
}

/* =========================================================
   FICHA DO CONTRATO
   ========================================================= */
const CTR_EVENTOS = {
  criado: 'Contrato criado', pdf_gerado: 'PDF final gerado', arquivo_acessado: 'Arquivo acessado',
  via_assinada_anexada: 'Via assinada anexada', assinado: 'Assinatura confirmada', cancelado: 'Cancelado',
  substituido: 'Substituído por nova versão'
};

async function abrirContrato(id){
  await carregarContratos(false);
  let c = CTR.lista.find(x => x.id === id);
  if(!c){ await carregarContratos(true); c = CTR.lista.find(x => x.id === id); }
  if(!c){ alert('Contrato não encontrado.'); return; }
  const [ev, vig] = await Promise.all([
    sb.from('contract_events').select('em,tipo,staff_nome,dados').eq('contract_id', id).order('em', { ascending: true }),
    rpc('politica_vigente', {})
  ]);
  if(!CT.catalogo) await carregarContratosConfig(false);
  const eventos = ev.data || [];
  const editar = hasPermission('contratos','editar');
  const aguardando = c.status === 'aguardando_assinatura';
  const opc = c.opcoes_snapshot || {};
  const politicaMudou = aguardando && vig.ok && vig.dados && vig.dados.id !== c.policy_id;
  const anterior = c.anterior_id ? CTR.lista.find(x => x.id === c.anterior_id) : null;
  const sucessor = CTR.lista.find(x => x.anterior_id === c.id && x.status !== 'cancelado');

  const assinatura = aguardando && editar ? `<section class="pol-cat">
      <h4>Assinatura manuscrita</h4>
      <ol class="ctr-etapas">
        <li>Imprima o contrato em A4 (botão <b>Imprimir A4</b>) e colha as assinaturas do contratante e da clínica, com a data escrita à mão.</li>
        <li>Digitalize a via assinada e anexe (PDF, JPG ou PNG, até 4 MB)${opc.exigirViaDigitalizada === false ? ' — opcional nesta clínica' : ' — obrigatório para concluir'}.</li>
        <li>Informe a data da assinatura e confirme. O plano, as turmas${opc.gerarParcelasReceber ? ' e as parcelas em Contas a Receber' : ''} são ativados na hora.</li>
      </ol>
      <div class="field"><label for="ctr-via">Via assinada digitalizada</label>
        <input type="file" id="ctr-via" accept="application/pdf,image/jpeg,image/png" onchange="ctrAnexarVia('${idJs(c.id)}', this)">
        <div id="ctr-via-status" class="pol-nota">${c.via_assinada_sha256 ? 'Anexada · SHA-256 ' + escapeHtml(c.via_assinada_sha256.slice(0, 16)) + '…' : 'Nenhum arquivo anexado.'}</div></div>
      <div class="nc-grade">
        <div class="field"><label for="ctr-data-assin">Data da assinatura</label>
          <input type="date" id="ctr-data-assin" max="${hojeISO()}" min="${escapeAttr(String(c.created_at).slice(0, 10))}" value="${hojeISO()}"></div>
      </div>
      <label class="nc-check"><input type="checkbox" id="ctr-confirmo"> Confirmo que o contrato foi assinado à mão pelo contratante e pela clínica nesta data</label>
      <div class="nc-acoes">
        <button type="button" class="btn btn-primary" onclick="ctrConfirmarAssinatura('${idJs(c.id)}')"
          ${opc.exigirViaDigitalizada !== false && !c.via_assinada_path ? 'disabled title="Anexe a via assinada primeiro"' : ''}>Confirmar assinatura</button>
        <button type="button" class="btn btn-ghost" onclick="ctrCancelar('${idJs(c.id)}')">Cancelar contrato</button>
      </div>
    </section>` : '';

  const acoesAssinado = c.status === 'assinado' ? `<div class="nc-acoes">
      ${hasPermission('contratos','criar') && !sucessor ? `<button type="button" class="btn btn-ghost" onclick="closeModal();abrirNovaContratacao({anteriorId:'${idJs(c.id)}'})">Nova versão (correção/aditivo)</button>` : ''}
      ${opc.envioCopia ? `<button type="button" class="btn btn-ghost" onclick="ctrEnviarCopia('${idJs(c.id)}')">Enviar cópia</button>` : ''}
    </div>` : '';

  openModal({
    title: 'Contrato ' + c.numero, largo: true, onSave: null,
    bodyHtml: `<div class="pol-cab">${ctrPill(c.status)} <b>${escapeHtml(c.numero)}</b>
        ${c.tipo === 'nova_versao' && anterior ? ` · nova versão de <a href="#" onclick="abrirContrato('${idJs(anterior.id)}');return false">${escapeHtml(anterior.numero)}</a>` : ''}
        ${sucessor ? ` · substituído por <a href="#" onclick="abrirContrato('${idJs(sucessor.id)}');return false">${escapeHtml(sucessor.numero)}</a>` : ''}</div>
      <div id="ct-erro"></div>
      ${politicaMudou ? ctAlerta('A política mudou desde a emissão', `Este contrato foi emitido com a política v${c.policy_version}; hoje vale a v${vig.dados.version}. A confirmação será recusada: cancele e emita uma nova versão, recalculada.`) : ''}
      ${c.status === 'cancelado' ? ctAlerta('Cancelado', escapeHtml(c.motivo_cancelamento || ''), 'info') : ''}
      ${ctrHtmlResumo(c.partes, c.termos, c.policy_snapshot)}
      <section class="pol-cat"><h4>Documento</h4>
        ${c.pdf_sha256 ? `<div class="pol-nota">PDF final · ${c.pdf_paginas || '?'} página(s) A4 · modelo v${c.template_version} · SHA-256 do arquivo <code class="pol-hash">${escapeHtml(c.pdf_sha256)}</code></div>
          <div class="pol-nota">Hash do conteúdo impresso no documento: <code class="pol-hash">${escapeHtml(c.conteudo_sha256 || '')}</code></div>
          <div class="nc-acoes"><button type="button" class="btn btn-ghost" onclick="ctrVerArquivo('${idJs(c.id)}','contrato')">Visualizar / imprimir A4</button>
          ${c.via_assinada_path ? `<button type="button" class="btn btn-ghost" onclick="ctrVerArquivo('${idJs(c.id)}','via')">Ver via assinada</button>` : ''}</div>
          <div id="ctr-visualizador"></div>`
        : '<div class="pol-nota">O PDF ainda não foi gerado. Feche e use “Tentar emitir de novo” na contratação, ou cancele.</div>'}
        ${c.status === 'assinado' || c.status === 'substituido' ? `<div class="agenda-rule-note">Assinado em ${ctrData(c.data_assinatura)} (manuscrita, após impressão) · confirmado por ${escapeHtml(ctrStaff(c.assinado_por))} em ${ctDataHora(c.assinado_em)}.
          Contrato assinado não pode ser editado: correções exigem nova versão.</div>` : ''}
      </section>
      ${assinatura}
      ${acoesAssinado}
      <section class="pol-cat"><h4>Trilha de auditoria</h4>
        <div class="linha-tempo">${eventos.map(e => `<div class="evento">
          <div class="evento-data">${ctDataHora(e.em)} · ${escapeHtml(e.staff_nome || '—')}</div>
          <div class="evento-titulo">${escapeHtml(CTR_EVENTOS[e.tipo] || e.tipo)}</div>
          ${e.dados?.motivo ? `<div class="evento-desc">${escapeHtml(e.dados.motivo)}</div>` : ''}
          ${e.dados?.sha256 ? `<div class="evento-desc">SHA-256 ${escapeHtml(String(e.dados.sha256).slice(0, 16))}…</div>` : ''}
        </div>`).join('') || '<div class="pol-nota">Sem eventos.</div>'}</div>
      </section>`
  });
}

async function ctrBuscarArquivo(id, tipo){
  const r = await chamarFuncao('contratos', { acao: 'arquivo', id, tipo });
  if(!r.ok) throw new Error(r.erro);
  const resp = await fetch(r.dados.url);
  if(!resp.ok) throw new Error('Não foi possível baixar o arquivo.');
  return resp.blob();
}

async function ctrVerArquivo(id, tipo){
  const area = document.getElementById('ctr-visualizador');
  area.innerHTML = '<div class="vazio-sec">Carregando…</div>';
  try{
    const blob = await ctrBuscarArquivo(id, tipo);
    const url = URL.createObjectURL(blob);
    const c = CTR.lista.find(x => x.id === id);
    area.innerHTML = blob.type.startsWith('image/')
      ? `<img class="ctr-imagem" src="${escapeAttr(url)}" alt="Via assinada digitalizada">`
      : ctrHtmlVisualizador(url, tipo === 'contrato' ? c?.pdf_paginas : null, (c?.numero || 'contrato') + (tipo === 'via' ? '-via-assinada' : '') + '.pdf');
  }catch(e){
    area.innerHTML = ctAlerta('Não foi possível abrir', escapeHtml(e.message));
  }
}

function ctrLerArquivo(arquivo){
  return new Promise((ok, erro) => {
    const leitor = new FileReader();
    leitor.onload = () => ok(String(leitor.result).replace(/^data:[^,]*,/, ''));
    leitor.onerror = () => erro(new Error('Não foi possível ler o arquivo.'));
    leitor.readAsDataURL(arquivo);
  });
}

async function ctrAnexarVia(id, input){
  const arquivo = input.files && input.files[0];
  if(!arquivo) return;
  const status = document.getElementById('ctr-via-status');
  if(!['application/pdf','image/jpeg','image/png'].includes(arquivo.type)){ status.textContent = 'Envie PDF, JPG ou PNG.'; input.value = ''; return; }
  if(arquivo.size > 4 * 1024 * 1024){ status.textContent = 'O arquivo passa de 4 MB.'; input.value = ''; return; }
  status.textContent = 'Enviando…';
  const r = await chamarFuncao('contratos', { acao: 'anexar_via', id, mime: arquivo.type, nome: arquivo.name,
                                             conteudoBase64: await ctrLerArquivo(arquivo) });
  if(!r.ok){ status.textContent = r.erro; return; }
  await carregarContratos(true);
  abrirContrato(id);
}

async function ctrConfirmarAssinatura(id){
  if(!document.getElementById('ctr-confirmo').checked){ ctMostrarErro('Marque a confirmação da assinatura.'); return; }
  const data = document.getElementById('ctr-data-assin').value;
  const r = await chamarFuncao('contratos', { acao: 'confirmar_assinatura', id, dataAssinatura: data });
  if(!r.ok){ ctMostrarErro(r.erro); return; }
  /* Plano, turmas, parcelas e linha do tempo foram gravados pelo banco. */
  await Promise.all(['studentPlans','receivables','timeline'].map(k => recarregarTabela(k)));
  await carregarContratos(true);
  abrirContrato(id);
}

function ctrCancelar(id){
  const c = CTR.lista.find(x => x.id === id);
  openModal({ title: 'Cancelar contrato ' + (c?.numero || ''), saveLabel: 'Cancelar contrato',
    bodyHtml: `<div id="ct-erro"></div><p>O contrato ainda não foi assinado. Cancelar não gera cobrança e o número não é reaproveitado.</p>
      <div class="field"><label for="ctr-motivo">Motivo *</label><textarea id="ctr-motivo" rows="2" maxlength="2000"></textarea></div>`,
    onSave: async () => {
      const r = await chamarFuncao('contratos', { acao: 'cancelar', id, motivo: document.getElementById('ctr-motivo').value });
      if(!r.ok){ ctMostrarErro(r.erro); return; }
      await carregarContratos(true);
      abrirContrato(id);
      if(document.querySelector('.view.active')?.id === 'view-contratos') renderContratos();
    } });
}

/* Cópia: baixa o PDF e abre o WhatsApp do contratante para anexar. */
async function ctrEnviarCopia(id){
  const c = CTR.lista.find(x => x.id === id);
  try{
    const blob = await ctrBuscarArquivo(id, 'contrato');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = c.numero + '.pdf';
    document.body.appendChild(a); a.click(); a.remove();
    const msg = `Olá, ${c.partes.contratante.nome.split(' ')[0]}! Segue a cópia do seu contrato ${c.numero} com a Arabesk Fisioterapia & Saúde.`;
    window.open(whatsappLink(c.partes.contratante.telefone, msg), '_blank', 'noopener');
  }catch(e){ ctMostrarErro(e.message); }
}
