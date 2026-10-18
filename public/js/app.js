/* =========================================================
   ARABESK CRM — telas e regras de interface
   A persistência fica em dados.js (Supabase). Este arquivo não
   guarda nada no navegador além do que está na memória da aba.
   ========================================================= */

/* ---------- utilidades de texto e segurança ---------- */
function escapeHtml(str){
  return String(str??'').replace(/[&<>"']/g, m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
}
function escapeAttr(str){ return escapeHtml(str); }
/* O atributo é decodificado pelo parser HTML ANTES de o JS ser compilado, então
   escapeAttr sozinho não fecha o buraco: uma aspa simples num id sairia do
   literal e viraria código. A barra invertida vai primeiro. */
function idJs(v){
  return escapeAttr(String(v == null ? '' : v).replace(/\\/g, '\\\\').replace(/'/g, "\\'"));
}
/* Cor vinda do banco só entra em estilo se for um hexadecimal de verdade:
   qualquer outra coisa poderia fechar o atributo e injetar HTML. */
function corSegura(c, padrao){
  return /^#[0-9a-fA-F]{3,8}$/.test(String(c||'')) ? c : (padrao || '#1BAE8C');
}

const ICON_EDIT = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`;
const ICON_TRASH = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>`;

let DB = { clients: [], staff: [], rooms: [], services: [], appointments: [], ledger: [],
  paymentMethods: [], accounts: [], commissions: [], receivables: [], payables: [], packages: [], pilatesPlans: [], pilatesClasses: [], pilatesContracts: [],
  clientAssessments: [], studentPlans: [], checkins: [], timeline: [], leads: [],
  clinicSettings: null, whatsappSettings: null, pilatesSettings: null, permissions: null, contractSettings: null,
  birthdaySettings: null };

/* "contratos" e "politicas" não são abas do menu: controlam o módulo de
   contratos e a página Contratos e Multas (dentro de Configurações). */
const ACCESS_SCREENS = ['painel','calendario','clientes','funcionarios','salas','servicos','pilates','comercial','financeiro','configuracoes','contratos','politicas'];
const ACCESS_ACTIONS = ['ver','criar','editar','excluir'];
/* Espelha app.permissoes_padrao() no banco. A tela usa esta matriz para
   esconder botões; quem realmente barra é o RLS do Supabase. */
const DEFAULT_PERMISSIONS = {
  'Recepção': {calendario:['ver','criar','editar','excluir'],clientes:['ver','criar','editar','excluir'],salas:['ver'],servicos:['ver'],pilates:['ver','criar','editar','excluir'],comercial:['ver','criar','editar','excluir'],contratos:['ver','criar','editar'],politicas:['ver']},
  'Financeiro': {painel:['ver'],calendario:['ver'],clientes:['ver'],servicos:['ver'],comercial:['ver'],financeiro:['ver','criar','editar','excluir'],pilates:['ver'],contratos:['ver'],politicas:['ver']},
  'Profissional de Saúde': {calendario:['ver','editar','excluir'],clientes:['ver'],salas:['ver'],servicos:['ver'],pilates:['ver']},
  'Administrador': Object.fromEntries(ACCESS_SCREENS.map(x=>[x,ACCESS_ACTIONS]))
};
const PERFIS = ['Administrador','Recepção','Financeiro','Profissional de Saúde'];
let CURRENT_USER_ID = null;
function currentUser(){ return DB.staff.find(s=>String(s.id)===String(CURRENT_USER_ID)) || null; }
function hasPermission(screen, action='ver'){
  const u=currentUser();
  /* fail-closed: sem usuário identificado, nada é liberado. */
  if(!u) return false;
  if(u.role==='Administrador') return true;
  const custom = DB.permissions?.[u.role];
  const padrao = DEFAULT_PERMISSIONS[u.role] || {};
  /* Tela ausente da matriz salva = matriz gravada antes desta tela existir;
     cai no padrão do perfil em vez de bloquear. */
  const regras = (custom && Object.prototype.hasOwnProperty.call(custom, screen))
    ? custom[screen] : padrao[screen];
  return (regras||[]).includes(action);
}
function applyPermissions(){
  document.querySelectorAll('.nav-item').forEach(el=>{ el.style.display=hasPermission(el.dataset.view,'ver')?'flex':'none'; });
  const card=document.getElementById('permissions-config-card');
  if(card) card.style.display=currentUser()?.role==='Administrador' ? 'block':'none';
  /* Se a tela aberta deixou de ser permitida, volta para a primeira que for. */
  const ativa = document.querySelector('.nav-item.active');
  if(ativa && !hasPermission(ativa.dataset.view,'ver')){
    const primeira = ACCESS_SCREENS.find(s=>hasPermission(s,'ver') && document.getElementById('view-'+s));
    if(primeira) switchView(primeira);
  }
}

const STAFF_COLORS = ['#1BAE8C','#0E7C63','#3FCBAA','#2F8F76','#B98D6F','#7A6A53','#4E8FA6','#8E6FA8'];

function uid(){
  return (crypto.randomUUID ? crypto.randomUUID().replace(/-/g,'') :
    Date.now().toString(36) + Math.random().toString(36).slice(2,10));
}

/* ---------- senha ---------- */
function validateStaffPassword(password){
  const errors=[];
  if(password.length < 8) errors.push('A senha deve ter ao menos 8 caracteres.');
  /* O Auth do Supabase usa bcrypt, que ignora o que passa de 72 bytes. */
  if(password.length > 72) errors.push('A senha deve ter no máximo 72 caracteres.');
  if(!/[A-Z]/.test(password)) errors.push('Inclua ao menos uma letra maiúscula.');
  if(!/[a-z]/.test(password)) errors.push('Inclua ao menos uma letra minúscula.');
  if(!/[0-9]/.test(password)) errors.push('Inclua ao menos um número.');
  return errors;
}
function passwordStrength(password){
  if(!password) return {label:'—',score:0};
  let score=0;
  if(password.length>=8) score++;
  if(password.length>=12) score++;
  if(password.length>=16) score++;
  if(/[A-Z]/.test(password) && /[a-z]/.test(password)) score++;
  if(/[0-9]/.test(password)) score++;
  if(/[^A-Za-z0-9]/.test(password)) score++;
  if(score<=2) return {label:'Fraca',score:1};
  if(score<=4) return {label:'Média',score:2};
  return {label:'Forte',score:3};
}

/* Registrado uma única vez, por delegação: antes o modal também ligava
   um onclick no mesmo botão e um clique alternava duas vezes (não fazia nada). */
document.addEventListener('click', function(ev){
  const btn = ev.target.closest && ev.target.closest('#toggle-password-visibility');
  if(!btn) return;
  const input = document.getElementById('f-senha');
  if(!input) return;
  const visivel = input.type === 'text';
  input.type = visivel ? 'password' : 'text';
  btn.textContent = visivel ? '👁' : '🙈';
  btn.title = visivel ? 'Mostrar senha' : 'Ocultar senha';
});

function updatePasswordStrength(){
  const input=document.getElementById('f-senha');
  const fill=document.getElementById('password-strength-fill');
  const label=document.getElementById('password-strength-label');
  if(!input||!fill||!label) return;
  const st=passwordStrength(input.value);
  const widths=['0%','33%','66%','100%'];
  const colors=['#C7594A','#C7594A','#D9A441','#1BAE8C'];
  fill.style.width=widths[st.score];
  fill.style.background=colors[st.score];
  label.textContent=st.label;
}

/* ---------- utilidades de data e número ---------- */
function mondayOf(date){
  const d = new Date(date);
  const day = d.getDay(); // 0=domingo
  const diff = (day===0 ? -6 : 1-day);
  d.setDate(d.getDate()+diff);
  d.setHours(0,0,0,0);
  return d;
}
function addDays(date, n){ const d = new Date(date); d.setDate(d.getDate()+n); return d; }
function fmtDate(d){
  const y=d.getFullYear(), m=String(d.getMonth()+1).padStart(2,'0'), day=String(d.getDate()).padStart(2,'0');
  return `${y}-${m}-${day}`;
}
const DOW = ['SEG','TER','QUA','QUI','SEX','SÁB','DOM'];
const MESES = ['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
const dowDe = d => DOW[(d.getDay()+6)%7];

function money(v){
  return (Number(v)||0).toLocaleString('pt-BR', {style:'currency', currency:'BRL'});
}
function normNum(v){ const n = Number(v); return isNaN(n) ? 0 : n; }
function hojeISO(){ return fmtDate(new Date()); }
function formatDateBR(iso){
  const s = String(iso||'').slice(0,10);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : (s || '—');
}
function precoServico(serviceId){
  const s = DB.services.find(x=>String(x.id)===String(serviceId));
  return s ? normNum(s.price) : 0;
}

/* ---------- estado ---------- */
let currentWeekStart = mondayOf(new Date());
let calFilterStaff = 'todos';
let calFilterRoom = 'todos';
let calView = 'week';
let editingAppointmentId = null;
let editingClientId = null;

const START_HOUR = 6, END_HOUR = 21, SLOT_MIN = 30;
let CLINIC_SETTINGS = {blockStaff:true, blockClient:true, blockRoom:true, buffer:0,
  /* Janela de expediente: denominador da taxa de ocupação do painel. */
  expedienteInicio:'07:00', expedienteFim:'20:00', expedienteDias:[1,2,3,4,5,6],
  alunoAgendamento:true};
const CLINIC_RULES = Object.freeze({
  minDuration: 10,
  maxDuration: (END_HOUR-START_HOUR)*60,
  activeStatuses: ['agendado','confirmado','atendimento','concluido'],
  allowedStatuses: ['agendado','confirmado','atendimento','concluido','cancelado']
});
const TOTAL_SLOTS = ((END_HOUR-START_HOUR)*60)/SLOT_MIN;
const ROW_H = 40;

/* =========================================================
   NAVEGAÇÃO ENTRE ABAS
   ========================================================= */
function switchView(view){
  if(!hasPermission(view,'ver')){ alert('Seu perfil não possui acesso a esta tela.'); return; }
  document.querySelectorAll('.nav-item').forEach(el=>el.classList.toggle('active', el.dataset.view===view));
  document.querySelectorAll('.view').forEach(el=>el.classList.toggle('active', el.id==='view-'+view));
  renderVisaoAtiva();
}

/* Redesenha só a tela que está aberta. Chamado na troca de aba e quando
   chega uma alteração em tempo real feita por outra estação. */
function renderVisaoAtiva(){
  if(!CURRENT_USER_ID) return;
  const ativa = document.querySelector('.view.active');
  const view = ativa ? ativa.id.replace('view-','') : 'calendario';
  if(!hasPermission(view,'ver')) return;
  if(view==='clientes') renderClientes();
  if(view==='funcionarios') renderFuncionarios();
  if(view==='salas') renderSalas();
  if(view==='servicos') renderServicos();
  if(view==='financeiro'){ renderFinanceiro(); renderContas(); trocarAbaFinanceiro(abaFinanceiroAtiva); }
  if(view==='pilates') renderPilates();
  if(view==='configuracoes') renderConfiguracoes();
  if(view==='calendario') renderCalendar();
  if(view==='painel') trocarAbaPainel(abaPainelAtiva);
  if(view==='comercial') renderComercial();
  if(view==='contratos' && typeof renderContratos === 'function') renderContratos();
}
document.querySelectorAll('.nav-item').forEach(el=>{
  el.addEventListener('click', ()=> switchView(el.dataset.view));
});

function initActiveUserSelect(){
 const activeSel=document.getElementById('active-user-select');
 const user=currentUser();
 if(!activeSel) return;
 if(user){
   activeSel.innerHTML=`<option value="${escapeAttr(user.id)}">${escapeHtml(user.name)} (${escapeHtml(user.role)})</option>`;
   activeSel.value=user.id;
 }else{
   activeSel.innerHTML='<option>Sem usuário autenticado</option>';
 }
 activeSel.disabled=true;
}

/* =========================================================
   MODAL GENÉRICO
   ========================================================= */
const overlay = document.getElementById('modal-overlay');
const modalTitle = document.getElementById('modal-title');
const modalBody = document.getElementById('modal-body');
const btnSave = document.getElementById('modal-save');
const btnDelete = document.getElementById('modal-delete');
let currentSaveHandler = null;
let currentDeleteHandler = null;
let salvandoModal = false;

function openModal({title, bodyHtml, onSave, onDelete, saveLabel, largo}){
  modalTitle.textContent = title;
  modalBody.innerHTML = bodyHtml;
  document.querySelector('#modal-overlay .modal').classList.toggle('largo', largo === true);
  currentSaveHandler = onSave;
  currentDeleteHandler = onDelete || null;
  btnDelete.style.display = onDelete ? 'inline-flex' : 'none';
  btnSave.textContent = saveLabel || 'Salvar';
  btnSave.style.display = onSave === null ? 'none' : 'inline-flex';
  btnSave.disabled = false;
  btnDelete.disabled = false;
  salvandoModal = false;
  overlay.classList.add('active');
}
function closeModal(){
  pararScanner();
  /* Foto escolhida e não salva: libera a imagem da memória. */
  if(typeof descartarEdicaoFoto === 'function') descartarEdicaoFoto();
  overlay.classList.remove('active');
  currentSaveHandler = null;
  currentDeleteHandler = null;
  /* Sem isso os campos do modal anterior continuam no documento e um
     getElementById posterior lê um formulário fantasma. */
  modalBody.innerHTML = '';
}
document.getElementById('modal-close').addEventListener('click', closeModal);
document.getElementById('modal-cancel').addEventListener('click', closeModal);
overlay.addEventListener('click', (e)=>{ if(e.target===overlay) closeModal(); });
document.addEventListener('keydown', (e)=>{ if(e.key==='Escape' && overlay.classList.contains('active')) closeModal(); });

/* Trava contra duplo clique: com gravação no servidor, dois cliques
   rápidos em "Salvar" criariam dois registros. */
btnSave.addEventListener('click', async ()=>{
  if(!currentSaveHandler || salvandoModal) return;
  salvandoModal = true; btnSave.disabled = true;
  try{ await currentSaveHandler(); }
  finally{ salvandoModal = false; if(document.body.contains(btnSave)) btnSave.disabled = false; }
});
btnDelete.addEventListener('click', async ()=>{
  if(!currentDeleteHandler || salvandoModal) return;
  if(!confirm('Tem certeza que deseja excluir? Essa ação não pode ser desfeita.')) return;
  salvandoModal = true; btnDelete.disabled = true;
  try{
    const result = await currentDeleteHandler();
    if(result !== false) closeModal();
  }finally{ salvandoModal = false; btnDelete.disabled = false; }
});

function fieldError(id, msg){
  const el = document.getElementById(id);
  if(el){ el.style.borderColor = 'var(--vermelho)'; if(msg) el.placeholder = msg; el.focus(); }
}

/* =========================================================
   CONFIGURAÇÕES
   ========================================================= */
function renderConfiguracoes(){
  renderPermissionsMatrix();
  /* Contratos e Multas / Modelos de contrato (contratos.js) */
  if(typeof renderContratosConfig === 'function') renderContratosConfig();
  /* Aniversariantes (aniversariantes.js) — só o Administrador */
  if(typeof renderConfigAniversariantes === 'function') renderConfigAniversariantes();
  const podeEditar = hasPermission('configuracoes','editar');
  document.getElementById('rule-profissional').checked=CLINIC_SETTINGS.blockStaff !== false;
  document.getElementById('rule-cliente').checked=CLINIC_SETTINGS.blockClient !== false;
  document.getElementById('rule-sala').checked=CLINIC_SETTINGS.blockRoom !== false;
  document.getElementById('rule-intervalo').checked=normNum(CLINIC_SETTINGS.buffer) > 0;
  document.getElementById('rule-buffer').value=normNum(CLINIC_SETTINGS.buffer);
  document.getElementById('rule-max').value=CLINIC_RULES.maxDuration;
  document.getElementById('rule-aluno-agenda').checked = CLINIC_SETTINGS.alunoAgendamento !== false;
  renderDiasExpediente();
  document.getElementById('btn-save-rules').disabled = !podeEditar;

  document.getElementById('btn-save-rules').onclick=async ()=>{
    const status=document.getElementById('rules-status');
    const dias = [...document.querySelectorAll('#rule-exp-dias input:checked')].map(i=>Number(i.value));
    const novo = {
      ...CLINIC_SETTINGS,
      blockStaff:document.getElementById('rule-profissional').checked,
      blockClient:document.getElementById('rule-cliente').checked,
      blockRoom:document.getElementById('rule-sala').checked,
      buffer: document.getElementById('rule-intervalo').checked
        ? Math.max(0, Math.min(120, Number(document.getElementById('rule-buffer').value)||0)) : 0,
      expedienteInicio:document.getElementById('rule-exp-inicio').value || '07:00',
      expedienteFim:document.getElementById('rule-exp-fim').value || '20:00',
      /* Nenhum dia marcado zeraria o denominador da ocupação; volta ao padrão. */
      expedienteDias: dias.length ? dias : [1,2,3,4,5,6],
      alunoAgendamento: document.getElementById('rule-aluno-agenda').checked
    };
    DB.clinicSettings = novo;
    const r = await save('clinicSettings', {silencioso:true});
    if(r.ok){
      CLINIC_SETTINGS = novo;
      status.innerHTML = '<span class="pill concluido">Regras salvas</span>';
    }else{
      DB.clinicSettings = {...CLINIC_SETTINGS};
      status.innerHTML = '<span class="pill cancelado">' + escapeHtml(r.erro) + '</span>';
    }
  };
}

function renderDiasExpediente(){
  const area = document.getElementById('rule-exp-dias');
  if(!area) return;
  const e = expediente();
  document.getElementById('rule-exp-inicio').value = e.inicio;
  document.getElementById('rule-exp-fim').value    = e.fim;
  area.innerHTML = NOMES_DIA_CURTO.map((nome,i)=>
    `<label class="dia-chip"><input type="checkbox" value="${i}"${e.dias.includes(i)?' checked':''}> ${nome}</label>`
  ).join('');
}

function renderPermissionsMatrix(){
  const area=document.getElementById('permissions-area');
  if(!area) return;

  const papeis = PERFIS;
  const cabecalho = '<tr><th>Perfil / Tela</th>'+ACCESS_ACTIONS.map(a=>'<th>'+a+'</th>').join('')+'</tr>';

  const corpo = papeis.map(role=>{
    const admin = role === 'Administrador';
    const regras = DB.permissions?.[role] || DEFAULT_PERMISSIONS[role] || {};
    const padrao = DEFAULT_PERMISSIONS[role] || {};
    return ACCESS_SCREENS.map(screen=>{
      const marcadas = admin ? ACCESS_ACTIONS
        : (Object.prototype.hasOwnProperty.call(regras, screen) ? regras[screen] : (padrao[screen]||[]));
      const celulas = ACCESS_ACTIONS.map(a=>
        `<td><input type="checkbox" data-role="${escapeAttr(role)}" data-screen="${screen}" data-action="${a}"`+
        `${(marcadas||[]).includes(a)?' checked':''}${admin?' disabled':''}></td>`).join('');
      return `<tr><td>${escapeHtml(role)} / ${screen}</td>${celulas}</tr>`;
    }).join('');
  }).join('');

  area.innerHTML = '<table><thead>'+cabecalho+'</thead><tbody>'+corpo+'</tbody></table>'+
    '<p style="opacity:.6;font-size:12px;margin-top:8px">O perfil Administrador tem acesso total e não pode ser restringido.</p>';

  const btn=document.getElementById('btn-save-permissions');
  if(!btn) return;
  btn.onclick=async ()=>{
    /* Grava todas as telas, inclusive as sem nenhuma ação marcada: um perfil
       totalmente desmarcado não pode "voltar" para o padrão. */
    const out={};
    papeis.forEach(role=>{
      if(role === 'Administrador') return;
      out[role] = {};
      ACCESS_SCREENS.forEach(screen=>{ out[role][screen] = []; });
    });
    document.querySelectorAll('#permissions-area input:checked').forEach(i=>{
      const {role,screen,action}=i.dataset;
      if(!out[role]) return;
      out[role][screen].push(action);
    });
    const anterior = DB.permissions;
    DB.permissions=out;
    const r = await save('permissions');
    if(r.ok){ alert('Permissões salvas.'); applyPermissions(); }
    else DB.permissions = anterior;
  };
}

/* =========================================================
   REGRAS DE AGENDA / INTEGRIDADE OPERACIONAL
   (o banco repete estas regras — ver app.validar_agendamento)
   ========================================================= */
function timeToMinutes(hhmm){
  if(!/^\d{2}:\d{2}$/.test(hhmm||'')) return NaN;
  const [h,m] = hhmm.split(':').map(Number);
  return h*60+m;
}
function intervalsOverlap(startA, endA, startB, endB){
  return startA < endB && startB < endA;
}
function appointmentOccupiesResource(a){
  return !!a && a.status !== 'cancelado';
}
function appointmentLabel(a){
  const client = DB.clients.find(c=>c.id===a.clientId)?.name || 'Cliente';
  const staff = DB.staff.find(x=>x.id===a.staffId)?.name || 'Profissional';
  const room = DB.rooms.find(x=>x.id===a.roomId)?.name || 'Sala';
  return `${a.start} · ${client} · ${staff} · ${room}`;
}
function catalogoServicosAgenda(){
  /* Planos de Pilates já viram serviço ao serem criados; o mapa por id
     evita a duplicata que aparecia na lista do agendamento. */
  const mapa = new Map();
  DB.services.filter(s=>s.type==='servico').forEach(s=>mapa.set(String(s.id), s));
  (DB.pilatesPlans||[]).forEach(p=>{
    const id = 'pilates-'+p.id;
    if(!mapa.has(id)) mapa.set(id, {id, name:p.nome, type:'servico', duration:60, price:normNum(p.valorMensal), source:'pilates'});
  });
  return [...mapa.values()];
}
function validateAppointment(candidate, editingId=null){
  const errors = [];
  const start = timeToMinutes(candidate.start);
  const duration = Number(candidate.duration);
  const end = start + duration;
  const dayStart = START_HOUR*60;
  const dayEnd = END_HOUR*60;

  if(!candidate.date) errors.push('Informe a data do atendimento.');
  if(!Number.isFinite(start)) errors.push('Informe um horário válido.');
  if(!Number.isFinite(duration) || duration < CLINIC_RULES.minDuration) errors.push(`A duração mínima é ${CLINIC_RULES.minDuration} minutos.`);
  if(Number.isFinite(duration) && duration > CLINIC_RULES.maxDuration) errors.push('A duração informada excede o limite diário da agenda.');
  if(Number.isFinite(start) && (start < dayStart || start >= dayEnd)) errors.push(`O atendimento deve iniciar entre ${String(START_HOUR).padStart(2,'0')}:00 e ${String(END_HOUR-1).padStart(2,'0')}:59.`);
  if(Number.isFinite(end) && end > dayEnd) errors.push(`O atendimento deve terminar até ${String(END_HOUR).padStart(2,'0')}:00.`);
  if(!DB.clients.some(c=>c.id===candidate.clientId)) errors.push('Selecione um cliente cadastrado.');
  if(!catalogoServicosAgenda().some(s=>s.id===candidate.serviceId)) errors.push('Selecione um serviço válido.');
  if(!DB.staff.some(x=>x.id===candidate.staffId)) errors.push('Selecione um profissional cadastrado.');
  if(!DB.rooms.some(x=>x.id===candidate.roomId)) errors.push('Selecione uma sala cadastrada.');
  if(!CLINIC_RULES.allowedStatuses.includes(candidate.status)) errors.push('Status de agendamento inválido.');

  if(errors.length || candidate.status==='cancelado') return errors;

  const buffer = normNum(CLINIC_SETTINGS.buffer);
  const conflicts = DB.appointments.filter(a=>{
    if(a.id===editingId || a.date!==candidate.date || !appointmentOccupiesResource(a) || !CLINIC_RULES.activeStatuses.includes(a.status)) return false;
    const otherStart = timeToMinutes(a.start);
    const otherEnd = otherStart + Number(a.duration||0);
    return intervalsOverlap(start-buffer, end+buffer, otherStart, otherEnd);
  });

  const staffConflict = CLINIC_SETTINGS.blockStaff !== false ? conflicts.find(a=>a.staffId===candidate.staffId) : null;
  if(staffConflict) errors.push(`Profissional indisponível: já existe atendimento sobreposto (${appointmentLabel(staffConflict)}).`);

  const clientConflict = CLINIC_SETTINGS.blockClient !== false ? conflicts.find(a=>a.clientId===candidate.clientId) : null;
  if(clientConflict) errors.push(`Cliente indisponível: já existe atendimento sobreposto (${appointmentLabel(clientConflict)}).`);

  const roomConflict = CLINIC_SETTINGS.blockRoom !== false ? conflicts.find(a=>a.roomId && a.roomId===candidate.roomId) : null;
  if(roomConflict) errors.push(`Sala indisponível: já existe atendimento sobreposto (${appointmentLabel(roomConflict)}).`);

  return errors;
}
function showAppointmentErrors(errors){
  const box = document.getElementById('appt-rule-errors');
  if(!box) return;
  if(!errors.length){ box.classList.remove('active'); box.innerHTML=''; return; }
  box.innerHTML = '<strong>Não foi possível salvar:</strong><ul style="margin:6px 0 0 18px;padding:0">' + errors.map(e=>`<li>${escapeHtml(e)}</li>`).join('') + '</ul>';
  box.classList.add('active');
  box.scrollIntoView({behavior:'smooth',block:'nearest'});
}
function renderRoomFilterOptions(){
  const sel = document.getElementById('cal-filtro-unidade');
  if(!sel) return;
  sel.innerHTML = '<option value="todos">Todas as salas</option>' + DB.rooms.map(r=>`<option value="${escapeAttr(r.id)}">${escapeHtml(r.name)}</option>`).join('');
  if(!DB.rooms.some(r=>r.id===calFilterRoom)) calFilterRoom='todos';
  sel.value = calFilterRoom;
}

/* =========================================================
   CALENDÁRIO
   ========================================================= */
function renderStaffFilterOptions(){
  const sel = document.getElementById('cal-filtro-prof');
  sel.innerHTML = '<option value="todos">Todos os profissionais</option>' +
    DB.staff.map(s=>`<option value="${escapeAttr(s.id)}">${escapeHtml(s.name)}</option>`).join('');
  if(calFilterStaff!=='todos' && !DB.staff.some(s=>s.id===calFilterStaff)) calFilterStaff='todos';
  sel.value = calFilterStaff;
}
function renderLegend(){
  const el = document.getElementById('cal-legend');
  el.innerHTML = DB.staff.filter(s=>s.active!==false).map(s=>`<span><span class="swatch" style="background:${corSegura(s.color)}"></span>${escapeHtml(String(s.name||'').split(' ')[0])}</span>`).join('');
}

function renderCalendar(){
  if(calView==='month') return renderCalendarMonth();
  if(calView==='day') return renderCalendarWeek([new Date(currentWeekStart)]);
  currentWeekStart = mondayOf(currentWeekStart);
  return renderCalendarWeek();
}

function filtroBusca(a){
  const search = (document.getElementById('agenda-busca')?.value||'').toLowerCase().trim();
  if(!search) return true;
  const c=DB.clients.find(x=>x.id===a.clientId);
  return (c?.name||'').toLowerCase().includes(search) || String(c?.cpf||'').includes(search.replace(/\D/g,'') || search);
}

function renderCalendarWeek(viewDates=null){
  renderStaffFilterOptions();
  renderRoomFilterOptions();
  renderLegend();
  const weekDates = viewDates || Array.from({length:7}, (_,i)=> addDays(currentWeekStart, i));
  const first = weekDates[0], last = weekDates[weekDates.length-1];
  let label;
  if(weekDates.length===1){
    label = `${dowDe(first).toLowerCase()}, ${first.getDate()} de ${MESES[first.getMonth()]} de ${first.getFullYear()}`;
  }else{
    label = (first.getMonth()===last.getMonth())
      ? `${first.getDate()} – ${last.getDate()} de ${MESES[first.getMonth()]} de ${first.getFullYear()}`
      : `${first.getDate()} de ${MESES[first.getMonth()]} – ${last.getDate()} de ${MESES[last.getMonth()]}`;
  }
  document.getElementById('cal-week-label').textContent = label;
  const weekStartStr = fmtDate(first), weekEndStr = fmtDate(last);
  const noFiltro = a => (calFilterStaff==='todos' || a.staffId===calFilterStaff)
                     && (calFilterRoom==='todos' || a.roomId===calFilterRoom) && filtroBusca(a);
  const weekAppts = DB.appointments.filter(a=> a.date>=weekStartStr && a.date<=weekEndStr && noFiltro(a));
  document.getElementById('agenda-total').textContent=weekAppts.length;
  document.getElementById('agenda-confirmados').textContent=(weekAppts.length?Math.round(weekAppts.filter(a=>a.status==='confirmado').length/weekAppts.length*100):0)+'%';
  document.getElementById('agenda-faturamento').textContent=money(weekAppts.filter(a=>a.status!=='cancelado').reduce((s,a)=>s+precoServico(a.serviceId),0));

  const grid = document.getElementById('cal-grid');
  grid.innerHTML = '';
  grid.classList.toggle('dia', weekDates.length===1);
  grid.style.gridTemplateColumns = `64px repeat(${weekDates.length}, minmax(140px,1fr))`;
  grid.style.gridTemplateRows = `56px repeat(${TOTAL_SLOTS}, ${ROW_H}px)`;

  const headTime = document.createElement('div');
  headTime.className = 'cal-head-cell time-col';
  grid.appendChild(headTime);

  const todayStr = fmtDate(new Date());
  weekDates.forEach((d)=>{
    const head = document.createElement('div');
    const isToday = fmtDate(d)===todayStr;
    head.className = 'cal-head-cell' + (isToday?' is-today':'');
    head.innerHTML = `<div class="dow">${dowDe(d)}</div><div class="dnum">${d.getDate()}</div>`;
    grid.appendChild(head);
  });

  const timeCol = document.createElement('div');
  timeCol.className = 'cal-time-col';
  timeCol.style.position = 'relative';
  timeCol.style.gridRow = `2 / span ${TOTAL_SLOTS}`;
  for(let i=0;i<TOTAL_SLOTS;i++){
    if(i % 2 === 0){
      const hour = START_HOUR + i/2;
      const lbl = document.createElement('div');
      lbl.className = 'cal-time-slot';
      lbl.style.position='absolute'; lbl.style.top=(i*ROW_H)+'px'; lbl.style.width='100%';
      lbl.textContent = `${String(hour).padStart(2,'0')}:00`;
      timeCol.appendChild(lbl);
    }
  }
  timeCol.style.height = (TOTAL_SLOTS*ROW_H)+'px';
  grid.appendChild(timeCol);

  const podeCriar = hasPermission('calendario','criar');

  weekDates.forEach((d)=>{
    const dateStr = fmtDate(d);
    const isToday = dateStr===todayStr;
    const col = document.createElement('div');
    col.className = 'cal-day-col' + (isToday?' is-today':'');
    col.style.gridRow = `2 / span ${TOTAL_SLOTS}`;
    col.style.height = (TOTAL_SLOTS*ROW_H)+'px';

    if(podeCriar){
      for(let i=0;i<TOTAL_SLOTS;i++){
        const slot = document.createElement('div');
        slot.className = 'cal-slot-click';
        slot.style.top = (i*ROW_H)+'px';
        const totalMin = START_HOUR*60 + i*SLOT_MIN;
        const hh = String(Math.floor(totalMin/60)).padStart(2,'0');
        const mm = String(totalMin%60).padStart(2,'0');
        slot.addEventListener('click', ()=> openAppointmentModal({date:dateStr, start:`${hh}:${mm}`}));
        col.appendChild(slot);
      }
    }

    const appts = DB.appointments.filter(a=> a.date===dateStr && noFiltro(a));
    appts.forEach(a=>{
      const ini = timeToMinutes(a.start);
      if(!Number.isFinite(ini)) return;
      const startMin = ini - START_HOUR*60;
      const top = (startMin/SLOT_MIN)*ROW_H;
      const height = Math.max((normNum(a.duration)/SLOT_MIN)*ROW_H - 3, 22);
      const staff = DB.staff.find(s=>s.id===a.staffId);
      const client = DB.clients.find(c=>c.id===a.clientId);
      const service = catalogoServicosAgenda().find(s=>s.id===a.serviceId);
      const status = CLINIC_RULES.allowedStatuses.includes(a.status) ? a.status : 'agendado';
      const block = document.createElement('div');
      block.className = 'cal-appt status-' + status + (status==='cancelado' ? ' cancelado':'');
      block.style.top = top+'px';
      block.style.height = height+'px';
      block.style.background = corSegura(staff?.color);
      const endMin = ini+normNum(a.duration);
      const endStr = `${String(Math.floor(endMin/60)).padStart(2,'0')}:${String(endMin%60).padStart(2,'0')}`;
      const ck = checkinDoAgendamento(a);
      block.innerHTML = `<div class="a-name">${escapeHtml(client?client.name:'Cliente')}${temAlergia(client)?' ⚠️':''}</div>
        <div class="a-serv">${escapeHtml(a.start)}–${endStr} · ${escapeHtml(service?service.name:'')}</div>
        <div class="appt-room">${escapeHtml(DB.rooms.find(r=>r.id===a.roomId)?.name || 'Sala não definida')}</div>
        <div class="a-contact">${escapeHtml(client?.phone || 'Sem contato')}</div>
        <div class="a-fin">${a.payment==='pago'?'💲 Pago':a.payment==='pacote'?'🔄 Pacote':'⏳ Pendente'} ${a.reminderReady?'🔔 Lembrete pronto':''}</div>
        ${status!=='agendado' ? `<div class="a-serv">${status==='concluido'?'⚪ Concluído':status==='confirmado'?'🟢 Confirmado':status==='atendimento'?'🔵 Atendimento':'🔴 Cancelado'}</div>`:''}<div class="a-serv"><button onclick="event.stopPropagation();openWhatsAppClient('${idJs(a.clientId)}', appointmentReminderText(DB.appointments.find(x=>x.id==='${idJs(a.id)}')))">💬 WhatsApp</button>${ck
          ? `<span title="Presença já registrada" style="margin-left:6px">✓ ${escapeHtml(SITUACOES[ck.situacao]?.rotulo || 'Registrado')}</span>`
          : (hasPermission('pilates','criar') ? `<button style="margin-left:6px" onclick="event.stopPropagation();openCheckinModal('${idJs(a.clientId)}',{date:'${idJs(a.date)}',start:'${idJs(a.start)}',staffId:'${idJs(a.staffId)}',appointmentId:'${idJs(a.id)}',origem:'agenda',modalidade:'${idJs(service?.source==='pilates'?'Pilates':'Fisioterapia')}'})">✓ Check-in</button>` : '')}</div>`;
      block.addEventListener('click', (e)=>{ e.stopPropagation(); openAppointmentModal(a); });
      col.appendChild(block);
    });

    if(isToday){
      const now = new Date();
      const nowMin = now.getHours()*60+now.getMinutes() - START_HOUR*60;
      if(nowMin>=0 && nowMin<=(END_HOUR-START_HOUR)*60){
        const line = document.createElement('div');
        line.className = 'cal-now-line';
        line.style.top = ((nowMin/SLOT_MIN)*ROW_H)+'px';
        col.appendChild(line);
      }
    }

    grid.appendChild(col);
  });
}

function renderCalendarMonth(){
  renderStaffFilterOptions();
  renderRoomFilterOptions();
  renderLegend();
  const grid=document.getElementById('cal-grid');
  grid.innerHTML='';
  grid.classList.remove('dia');
  grid.style.gridTemplateColumns='repeat(7, minmax(140px,1fr))';
  grid.style.gridTemplateRows='none';
  const y=currentWeekStart.getFullYear(), m=currentWeekStart.getMonth();
  document.getElementById('cal-week-label').textContent=`${MESES[m]} de ${y}`;
  ['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'].forEach(d=>{
    const h=document.createElement('div'); h.className='cal-head-cell'; h.textContent=d; grid.appendChild(h);
  });
  const mesStr = `${y}-${String(m+1).padStart(2,'0')}`;
  const noFiltro = a => a.status!=='cancelado' && (calFilterStaff==='todos' || a.staffId===calFilterStaff)
                     && (calFilterRoom==='todos' || a.roomId===calFilterRoom) && filtroBusca(a);
  const doMes = DB.appointments.filter(a=>String(a.date||'').slice(0,7)===mesStr && noFiltro(a));
  document.getElementById('agenda-total').textContent = doMes.length;
  document.getElementById('agenda-confirmados').textContent=(doMes.length?Math.round(doMes.filter(a=>a.status==='confirmado').length/doMes.length*100):0)+'%';
  document.getElementById('agenda-faturamento').textContent = money(doMes.reduce((s,a)=>s+precoServico(a.serviceId),0));

  const first=new Date(y,m,1);
  const start=new Date(first); start.setDate(1-first.getDay());
  for(let i=0;i<42;i++){
    const d=addDays(start,i), box=document.createElement('div');
    box.className='cal-day-col'; box.style.minHeight='120px'; box.style.padding='8px'; box.style.cursor='pointer';
    if(d.getMonth()!==m) box.style.opacity='.45';
    const ds=fmtDate(d);
    const appts=DB.appointments.filter(a=>a.date===ds && noFiltro(a))
      .sort((p,q)=>String(p.start).localeCompare(String(q.start)));
    box.innerHTML=`<strong>${d.getDate()}</strong>`+appts.slice(0,6).map(a=>{
      const c=DB.clients.find(x=>x.id===a.clientId);
      return `<div class="pill agendado" style="margin-top:5px;display:block">${escapeHtml(a.start)} ${escapeHtml(c?.name||'Cliente')}</div>`;
    }).join('') + (appts.length>6 ? `<div class="password-hint">+${appts.length-6} atendimento(s)</div>` : '');
    box.addEventListener('click',()=>{ currentWeekStart=d; definirModoCalendario('day'); });
    grid.appendChild(box);
  }
}

function definirModoCalendario(modo){
  calView = modo;
  document.querySelectorAll('#cal-modo button').forEach(b=>b.classList.toggle('active', b.dataset.modo===modo));
  renderCalendar();
}

function navegarCalendario(sentido){
  if(calView==='day') currentWeekStart = addDays(currentWeekStart, sentido);
  else if(calView==='month') currentWeekStart = new Date(currentWeekStart.getFullYear(), currentWeekStart.getMonth()+sentido, 1);
  else currentWeekStart = addDays(currentWeekStart, 7*sentido);
  renderCalendar();
}

document.getElementById('cal-prev').addEventListener('click', ()=> navegarCalendario(-1));
document.getElementById('cal-next').addEventListener('click', ()=> navegarCalendario(1));
document.getElementById('cal-hoje').addEventListener('click', ()=>{
  const hoje = new Date(); hoje.setHours(0,0,0,0);
  currentWeekStart = calView==='week' ? mondayOf(hoje) : hoje;
  renderCalendar();
});
/* Só os botões da agenda: o seletor genérico ".view-switch button"
   também pegava os filtros de contas do Financeiro. */
document.querySelectorAll('#cal-modo button').forEach(btn=>btn.addEventListener('click',()=> definirModoCalendario(btn.dataset.modo)));
document.getElementById('cal-filtro-prof').addEventListener('change', (e)=>{ calFilterStaff = e.target.value; renderCalendar(); });
document.getElementById('cal-filtro-unidade').addEventListener('change', (e)=>{ calFilterRoom = e.target.value; renderCalendar(); });
document.getElementById('agenda-busca').addEventListener('input', ()=> renderCalendar());
document.getElementById('btn-novo-agendamento').addEventListener('click', ()=> openAppointmentModal({date: fmtDate(new Date()), start:'08:00'}));

function openAppointmentModal(appt){
  const isEdit = !!appt.id;
  if(!hasPermission('calendario', isEdit ? 'ver' : 'criar')){ alert('Seu perfil não pode criar agendamentos.'); return; }
  const podeEditar = !isEdit || hasPermission('calendario','editar');
  editingAppointmentId = isEdit ? appt.id : null;

  const catalogo = catalogoServicosAgenda();
  if(DB.clients.length===0){ alert('Cadastre ao menos um cliente antes de agendar (aba Clientes).'); return; }
  if(DB.staff.length===0){ alert('Cadastre ao menos um funcionário antes de agendar (aba Funcionários).'); return; }
  if(DB.rooms.length===0){ alert('Cadastre ao menos uma sala antes de agendar (aba Salas).'); return; }
  if(catalogo.length===0){ alert('Cadastre ao menos um serviço ou plano de Pilates antes de agendar.'); return; }

  const clientOpts = DB.clients.slice().sort((a,b)=>String(a.name).localeCompare(String(b.name)))
    .map(c=>`<option value="${escapeAttr(c.id)}" ${appt.clientId===c.id?'selected':''}>${escapeHtml(c.name)}</option>`).join('');
  const serviceOpts = catalogo.map(s=>`<option value="${escapeAttr(s.id)}" data-dur="${normNum(s.duration)||60}" ${appt.serviceId===s.id?'selected':''}>${escapeHtml(s.name)} (${normNum(s.duration)}min · ${money(s.price)})</option>`).join('');
  const staffOpts = DB.staff.filter(s=>s.active!==false || s.id===appt.staffId)
    .map(s=>`<option value="${escapeAttr(s.id)}" ${appt.staffId===s.id?'selected':''}>${escapeHtml(s.name)}</option>`).join('');
  const roomOpts = DB.rooms.map(r=>`<option value="${escapeAttr(r.id)}" ${appt.roomId===r.id?'selected':''}>${escapeHtml(r.name)}${r.serviceType?' · '+escapeHtml(r.serviceType):''}</option>`).join('');
  const statusLabel = {agendado:'Agendado',confirmado:'Confirmado',atendimento:'Em atendimento',concluido:'Concluído',cancelado:'Cancelado'};
  const statusOpts = CLINIC_RULES.allowedStatuses.map(st=>`<option value="${st}" ${appt.status===st?'selected':''}>${statusLabel[st]}</option>`).join('');

  const bodyHtml = `
    <div id="appt-rule-errors" class="agenda-rule-error"></div>
    <div id="appt-alerta-clinico">${appt.clientId ? htmlAlertaClinico(appt.clientId) : ''}</div>
    <div class="agenda-rule-note">A agenda bloqueia automaticamente conflitos de profissional, cliente e sala em qualquer sobreposição de horário — inclusive se outra pessoa estiver marcando ao mesmo tempo. Agendamentos cancelados liberam os recursos.</div>
    <div class="field-row">
      <div class="field"><label>Data</label><input type="date" id="f-data" value="${escapeAttr(appt.date||'')}"></div>
      <div class="field"><label>Horário</label><input type="time" id="f-hora" value="${escapeAttr(appt.start||'')}"></div>
    </div>
    <div class="field"><label>Cliente</label>
      <select id="f-cliente" onchange="document.getElementById('appt-alerta-clinico').innerHTML = htmlAlertaClinico(this.value)">${clientOpts}</select></div>
    <div class="field"><label>Serviço</label><select id="f-servico">${serviceOpts}</select></div>
    <div class="field-row">
      <div class="field"><label>Profissional</label><select id="f-profissional">${staffOpts}</select></div>
      <div class="field"><label>Sala</label><select id="f-sala-agenda">${roomOpts}</select></div>
    </div>
    <div class="field"><label>Duração (min)</label><input type="number" id="f-duracao" min="10" max="${CLINIC_RULES.maxDuration}" step="5" value="${normNum(appt.duration) || 60}"></div>
    ${isEdit ? `<div class="field"><label>Status</label><select id="f-status">${statusOpts}</select></div>` : ''}
    <div class="field"><button type="button" class="btn btn-ghost" id="btn-msg-cliente">💬 Enviar mensagem para o cliente</button></div>
    <div class="field"><label>Observações</label><textarea id="f-obs" rows="2" maxlength="2000">${escapeHtml(appt.notes||'')}</textarea></div>
  `;

  openModal({
    title: isEdit ? 'Editar agendamento' : 'Novo agendamento',
    bodyHtml,
    onSave: podeEditar ? async ()=>{
      const data = document.getElementById('f-data').value;
      const hora = document.getElementById('f-hora').value;
      const clientId = document.getElementById('f-cliente').value;
      const serviceId = document.getElementById('f-servico').value;
      const staffId = document.getElementById('f-profissional').value;
      const roomId = document.getElementById('f-sala-agenda').value;
      const duration = parseInt(document.getElementById('f-duracao').value,10);
      const notes = document.getElementById('f-obs').value.trim();
      const status = isEdit ? document.getElementById('f-status').value : 'agendado';
      if(!data){ fieldError('f-data'); return; }
      if(!hora){ fieldError('f-hora'); return; }

      const candidate = {date:data, start:hora, duration, clientId, serviceId, staffId, roomId, notes, status};
      const validationErrors = validateAppointment(candidate, editingAppointmentId);
      if(validationErrors.length){ showAppointmentErrors(validationErrors); return; }

      if(isEdit){
        const rec = DB.appointments.find(a=>a.id===editingAppointmentId);
        if(!rec){ showAppointmentErrors(['Este agendamento foi removido por outra pessoa.']); return; }
        Object.assign(rec, candidate);
      }else{
        DB.appointments.push({id:uid(), ...candidate});
      }
      /* O banco revalida o conflito; se recusar, o modal continua aberto
         com a mensagem do servidor e os dados que a pessoa digitou. */
      const r = await save('appointments', {silencioso:true});
      if(!r.ok){ showAppointmentErrors([r.erro]); renderCalendar(); return; }
      closeModal();
      renderCalendar();
    } : null,
    onDelete: isEdit && hasPermission('calendario','excluir') ? async ()=>{
      DB.appointments = DB.appointments.filter(a=>a.id!==editingAppointmentId);
      await save('appointments');
      renderCalendar();
    } : null
  });

  document.getElementById('f-servico').addEventListener('change', (e)=>{
    const opt = e.target.selectedOptions[0];
    if(opt && opt.dataset.dur) document.getElementById('f-duracao').value = opt.dataset.dur;
  });
  document.getElementById('btn-msg-cliente').addEventListener('click', ()=>{
    const cid = document.getElementById('f-cliente').value;
    openWhatsAppClient(cid, isEdit ? appointmentReminderText(appt) : undefined);
  });
}

/* =========================================================
   WHATSAPP / COMUNICAÇÃO COM CLIENTES
   ========================================================= */
let WHATSAPP_SETTINGS = {enabled:true, reminderHours:2};

function cleanPhone(phone){
  return String(phone||'').replace(/\D/g,'');
}
/* Número brasileiro sem DDI ganha o 55, senão o wa.me abre outro país. */
function foneWhatsApp(phone){
  const n = cleanPhone(phone);
  if(!n) return '';
  return (n.length===10 || n.length===11) ? '55'+n : n;
}
function whatsappLink(phone, message){
  const n=foneWhatsApp(phone);
  if(!n) return '#';
  return `https://wa.me/${n}?text=${encodeURIComponent(message)}`;
}
function openWhatsAppClient(clientId, message){
  const c=DB.clients.find(x=>x.id===clientId);
  if(!c || !cleanPhone(c.phone)){ alert('Cliente sem WhatsApp cadastrado.'); return; }
  window.open(whatsappLink(c.phone,message||`Olá ${c.name}, tudo bem?`),'_blank','noopener');
}
function appointmentReminderText(a){
  if(!a) return '';
  const c=DB.clients.find(x=>x.id===a.clientId);
  const s=catalogoServicosAgenda().find(x=>x.id===a.serviceId);
  return `Olá ${c?.name||''}. Lembramos que seu atendimento de ${s?.name||'aula'} está marcado para ${formatDateBR(a.date)} às ${a.start}. Confirmamos sua presença?`;
}

/* =========================================================
   ENVIO DA AGENDA DO DIA PARA O PROFISSIONAL (WhatsApp)
   ========================================================= */

const DIAS_SEMANA_EXT = ['Domingo','Segunda-feira','Terça-feira','Quarta-feira',
                         'Quinta-feira','Sexta-feira','Sábado'];

function somarMinutos(hhmm, minutos){
  const [h,m] = String(hhmm||'00:00').split(':').map(Number);
  const total = h*60 + m + (Number(minutos)||0);
  return `${String(Math.floor(total/60)%24).padStart(2,'0')}:${String(total%60).padStart(2,'0')}`;
}

function agendaDoDia(staffId, dataISO){
  return DB.appointments
    .filter(a => String(a.staffId)===String(staffId) && a.date===dataISO)
    .sort((x,y)=> String(x.start).localeCompare(String(y.start)));
}

function descricaoDoAtendimento(a){
  const servico = catalogoServicosAgenda().find(s=>String(s.id)===String(a.serviceId));
  if(!servico) return 'Atendimento';
  if(servico.source === 'pilates' || String(servico.id).startsWith('pilates-')){
    return `Aula de Pilates · ${servico.name}`;
  }
  return servico.name;
}

function montarMensagemAgenda(staffId, dataISO){
  const prof = DB.staff.find(s=>String(s.id)===String(staffId));
  const [ano,mes,dia] = dataISO.split('-').map(Number);
  const data = new Date(ano, mes-1, dia);

  const todos     = agendaDoDia(staffId, dataISO);
  const ativos    = todos.filter(a => a.status !== 'cancelado');
  const cancelados= todos.filter(a => a.status === 'cancelado');

  const clinica = (CLINIC_SETTINGS && CLINIC_SETTINGS.nome) || 'Arabesk · Fisioterapia & Saúde';
  const linhas = [];

  linhas.push(`*Agenda do dia — ${clinica}*`);
  linhas.push(`${DIAS_SEMANA_EXT[data.getDay()]}, ${formatDateBR(dataISO)}`);
  linhas.push(`Profissional: ${prof ? prof.name : '—'}`);
  linhas.push('');

  if(!ativos.length){
    linhas.push('_Nenhum atendimento agendado para este dia._');
  }else{
    const primeiro = ativos[0];
    const ultimo   = ativos[ativos.length-1];
    linhas.push(`${ativos.length} atendimento${ativos.length>1?'s':''} · ${primeiro.start} às ${somarMinutos(ultimo.start, ultimo.duration)}`);
    linhas.push('');

    ativos.forEach((a,i)=>{
      const paciente = DB.clients.find(c=>String(c.id)===String(a.clientId));
      const sala     = DB.rooms.find(r=>String(r.id)===String(a.roomId));
      const fim      = somarMinutos(a.start, a.duration);

      linhas.push(`*${i+1}. ${a.start} – ${fim}*`);
      linhas.push(`Paciente: ${paciente ? paciente.name : 'Não informado'}`);
      linhas.push(`Serviço: ${descricaoDoAtendimento(a)}`);
      if(sala) linhas.push(`Local: ${sala.name}`);
      if(a.status === 'confirmado')  linhas.push('Situação: confirmado');
      if(a.status === 'atendimento') linhas.push('Situação: em atendimento');
      if(paciente && temAlergia(paciente)) linhas.push(`⚠️ Alergias: ${paciente.allergies}`);
      if(a.notes) linhas.push(`Obs.: ${a.notes}`);
      linhas.push('');
    });
  }

  if(cancelados.length){
    linhas.push(`_${cancelados.length} atendimento${cancelados.length>1?'s':''} cancelado${cancelados.length>1?'s':''} neste dia._`);
  }

  return linhas.join('\n').trim();
}

function diasDaSemanaVisivel(){
  const base = mondayOf(currentWeekStart);
  return Array.from({length:7}, (_,i)=>{
    const d = addDays(base, i);
    return {iso: fmtDate(d), rotulo: `${DOW[i]}, ${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}`};
  });
}

function atualizarPreviaAgenda(){
  const staffId = document.getElementById('ea-prof')?.value;
  const dataISO = document.getElementById('ea-dia')?.value;
  const campo   = document.getElementById('ea-texto');
  const aviso   = document.getElementById('ea-aviso');
  if(!campo || !staffId || !dataISO) return;

  campo.value = montarMensagemAgenda(staffId, dataISO);

  const prof = DB.staff.find(s=>String(s.id)===String(staffId));
  const temFone = !!cleanPhone(prof && prof.phone);
  const qtd = agendaDoDia(staffId, dataISO).filter(a=>a.status!=='cancelado').length;

  btnSave.disabled = !temFone;
  if(!temFone){
    aviso.className = 'agenda-rule-error active';
    aviso.textContent = `${prof ? prof.name : 'Este profissional'} não tem WhatsApp cadastrado. Preencha o telefone na tela de Funcionários para poder enviar.`;
  }else if(qtd === 0){
    aviso.className = 'agenda-rule-note';
    aviso.textContent = 'Este dia está sem atendimentos. A mensagem avisa isso ao profissional — útil para confirmar folga.';
  }else{
    aviso.className = 'agenda-rule-note';
    aviso.textContent = `${qtd} atendimento${qtd>1?'s':''} nesta agenda. Você pode editar o texto antes de enviar.`;
  }
}

function openEnviarAgendaModal(){
  if(!hasPermission('calendario','ver')){ alert('Seu perfil não possui acesso à agenda.'); return; }

  const profissionais = DB.staff.filter(s => s.active !== false);
  if(!profissionais.length){ alert('Nenhum profissional cadastrado.'); return; }

  const dias = diasDaSemanaVisivel();
  const hoje = fmtDate(new Date());
  const diaPadrao  = dias.some(d=>d.iso===hoje) ? hoje : dias[0].iso;
  const profPadrao = profissionais.some(p=>String(p.id)===String(calFilterStaff))
                     ? calFilterStaff : profissionais[0].id;

  openModal({
    title: 'Enviar agenda por WhatsApp',
    saveLabel: 'Abrir no WhatsApp',
    bodyHtml: `
      <div class="field-row">
        <div class="field">
          <label>Profissional</label>
          <select id="ea-prof">
            ${profissionais.map(p=>`<option value="${escapeAttr(p.id)}"${String(p.id)===String(profPadrao)?' selected':''}>${escapeHtml(p.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Dia</label>
          <select id="ea-dia">
            ${dias.map(d=>`<option value="${d.iso}"${d.iso===diaPadrao?' selected':''}>${escapeHtml(d.rotulo)}</option>`).join('')}
          </select>
        </div>
      </div>
      <div id="ea-aviso" class="agenda-rule-note"></div>
      <div class="field">
        <label>Mensagem</label>
        <textarea id="ea-texto" rows="14" style="font-size:13px;line-height:1.5;resize:vertical;"></textarea>
      </div>
      <button type="button" class="btn btn-ghost" id="ea-copiar" style="width:100%;justify-content:center;">
        Copiar mensagem
      </button>
      <p class="password-hint">
        Os dias listados são os da semana aberta no calendário. Use as setas ‹ › da agenda para mudar de semana.
      </p>
    `,
    onSave: ()=>{
      const prof = DB.staff.find(s=>String(s.id)===String(document.getElementById('ea-prof').value));
      const texto = document.getElementById('ea-texto').value;
      if(!cleanPhone(prof && prof.phone)){ alert('Profissional sem WhatsApp cadastrado.'); return; }
      window.open(whatsappLink(prof.phone, texto), '_blank', 'noopener');
      const aviso = document.getElementById('ea-aviso');
      if(aviso){
        aviso.className = 'agenda-rule-note';
        aviso.textContent = `WhatsApp aberto para ${prof.name}. Escolha outro profissional para enviar a próxima agenda.`;
      }
    }
  });

  document.getElementById('ea-prof').addEventListener('change', atualizarPreviaAgenda);
  document.getElementById('ea-dia').addEventListener('change', atualizarPreviaAgenda);
  document.getElementById('ea-copiar').addEventListener('click', async (ev)=>{
    const texto = document.getElementById('ea-texto').value;
    try{
      await navigator.clipboard.writeText(texto);
      ev.target.textContent = 'Mensagem copiada';
    }catch(e){
      const campo = document.getElementById('ea-texto');
      campo.focus(); campo.select();
      ev.target.textContent = 'Texto selecionado — use Ctrl+C';
    }
    setTimeout(()=>{ ev.target.textContent = 'Copiar mensagem'; }, 2600);
  });

  atualizarPreviaAgenda();
}

document.getElementById('btn-enviar-agenda').addEventListener('click', openEnviarAgendaModal);

/* Marca na agenda os atendimentos que pedem lembrete. O envio em si é
   manual pelo botão (o automático exige a API oficial do WhatsApp).
   Só quem pode editar a agenda grava a marcação — senão todo perfil
   sem permissão receberia um aviso de erro a cada minuto. */
async function processWhatsAppReminders(){
  if(!WHATSAPP_SETTINGS.enabled || !CURRENT_USER_ID || !REMOTO_OK) return;
  if(!hasPermission('calendario','editar')) return;
  const now=new Date();
  let mudou=false;
  DB.appointments.filter(a=>a.status==='agendado'||a.status==='confirmado').forEach(a=>{
    const target=new Date(`${a.date}T${a.start}:00`);
    const diff=(target-now)/3600000;
    if(diff>0 && diff<=normNum(WHATSAPP_SETTINGS.reminderHours) && !a.reminderReady){
      a.reminderReady=true;
      mudou=true;
    }
  });
  if(mudou) await save('appointments', {silencioso:true, automatico:true});
}
setInterval(processWhatsAppReminders,60000);

/* =========================================================
   CLIENTES
   ---------------------------------------------------------
   A listagem pede ao banco só a página exibida (10 por vez):
   busca, filtros e contagem rodam no Postgres (listar_clientes)
   sobre todos os registros que o perfil pode ler. Os demais
   módulos continuam usando DB.clients, carregado na entrada.
   ========================================================= */
const ICON_VER = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>`;
const CLIENTES_POR_PAGINA = 10;
const FILTROS_CLIENTES_PADRAO = Object.freeze({busca:'', situacao:'ativos', plano:'', aniversario:''});
let filtrosClientes = {...FILTROS_CLIENTES_PADRAO, pagina:1};
let seqListaClientes = 0;
let timerBuscaCliente = null;

function filtrosClientesAlterados(){
  return Object.keys(FILTROS_CLIENTES_PADRAO).some(k => filtrosClientes[k] !== FILTROS_CLIENTES_PADRAO[k]);
}

/* Chamado na troca de aba e pelo tempo real: recarrega a página atual
   e a seção de aniversariantes do mês. */
function renderClientes(){
  carregarListaClientes();
  if(typeof renderAniversariantesMes === 'function') renderAniversariantesMes();
}

function linhaCliente(c, podeEditar, podeExcluir){
  const ativo = c.status !== 'inativo';
  const alergia = temAlergia({allergies: c.alergias})
    ? `<span class="marca-alergia" title="Alergias: ${escapeAttr(c.alergias)}" aria-label="Alergias: ${escapeAttr(c.alergias)}">⚠️</span>` : '';
  const sub = [c.telefone, c.plano].filter(Boolean).map(t => `<span>${escapeHtml(t)}</span>`).join(' · ');
  return `
    <tr${ativo ? '' : ' class="inativo"'}>
      <td class="col-foto">${htmlAvatar(c.nome, c.foto, {cor: c.cor})}</td>
      <td><div class="cliente-nome"><strong>${escapeHtml(c.nome)}</strong>${alergia}</div>
        ${sub ? `<div class="cliente-sub">${sub}</div>` : ''}
        ${ativo ? '' : '<span class="pill cancelado pill-movel">Inativo</span>'}</td>
      <td class="col-tel">${escapeHtml(c.telefone || '—')}</td>
      <td class="col-plano">${c.plano ? `<span class="pill servico">${escapeHtml(c.plano)}</span>` : '<span class="texto-suave">—</span>'}</td>
      <td class="col-status">${ativo ? '<span class="pill concluido">Ativo</span>' : '<span class="pill cancelado">Inativo</span>'}</td>
      <td class="row-actions">
        <button class="icon-btn" onclick="openClientModal('${idJs(c.id)}')" title="${podeEditar ? 'Editar ficha' : 'Ver ficha'}"
                aria-label="${podeEditar ? 'Editar ficha de' : 'Ver ficha de'} ${escapeAttr(c.nome)}">${podeEditar ? ICON_EDIT : ICON_VER}</button>
        <button class="icon-btn" onclick="openWhatsAppClient('${idJs(c.id)}')" title="WhatsApp" aria-label="WhatsApp de ${escapeAttr(c.nome)}">💬</button>
        ${podeExcluir ? `<button class="icon-btn danger" onclick="deleteClient('${idJs(c.id)}')" title="Excluir" aria-label="Excluir ${escapeAttr(c.nome)}">${ICON_TRASH}</button>` : ''}
      </td>
    </tr>`;
}

function pintarOpcoesPlano(planos){
  const sel = document.getElementById('filtro-cliente-plano');
  if(!sel) return;
  const nomes = (planos || []).filter(p => p && p !== '__sem_plano__');
  /* Plano filtrado que deixou de existir continua na lista até limpar. */
  if(filtrosClientes.plano && filtrosClientes.plano !== '__sem_plano__' && !nomes.includes(filtrosClientes.plano)) nomes.push(filtrosClientes.plano);
  sel.innerHTML = '<option value="">Todos os planos</option><option value="__sem_plano__">Sem plano ativo</option>' +
    nomes.map(n => `<option value="${escapeAttr(n)}">${escapeHtml(n)}</option>`).join('');
  sel.value = filtrosClientes.plano;
}

async function carregarListaClientes(){
  const tbody = document.getElementById('tbody-clientes');
  const card = document.getElementById('card-clientes');
  const pag = document.getElementById('pag-clientes');
  if(!tbody || !card) return;
  document.getElementById('btn-novo-cliente').style.display = hasPermission('clientes','criar') ? '' : 'none';
  document.getElementById('btn-limpar-filtros-clientes').hidden = !filtrosClientesAlterados();

  const seq = ++seqListaClientes;
  card.classList.add('carregando');
  card.setAttribute('aria-busy', 'true');
  if(!tbody.childElementCount){
    tbody.innerHTML = Array.from({length: 4}, () =>
      '<tr class="linha-esqueleto" aria-hidden="true"><td class="col-foto"><span class="avatar-foto avatar-md"></span></td>' +
      '<td><span class="barra-esqueleto"></span></td><td class="col-tel"><span class="barra-esqueleto curta"></span></td>' +
      '<td class="col-plano"><span class="barra-esqueleto curta"></span></td><td><span class="barra-esqueleto curta"></span></td><td></td></tr>').join('');
  }

  const r = await rpc('listar_clientes', {p_filtros: {...filtrosClientes, porPagina: CLIENTES_POR_PAGINA}});
  /* Resposta de um filtro anterior chegou depois da atual: descarta. */
  if(seq !== seqListaClientes) return;
  card.classList.remove('carregando');
  card.removeAttribute('aria-busy');

  if(!r.ok){
    document.getElementById('empty-clientes').style.display = 'none';
    pag.hidden = true;
    tbody.innerHTML = `<tr><td colspan="6"><div class="lista-estado" role="alert">Não foi possível carregar os clientes. ${escapeHtml(r.erro)}
      <button type="button" class="btn btn-ghost btn-mini" onclick="carregarListaClientes()">Tentar novamente</button></div></td></tr>`;
    return;
  }

  const d = r.dados || {};
  const itens = d.itens || [];
  const total = Number(d.total) || 0;
  const porPagina = Number(d.porPagina) || CLIENTES_POR_PAGINA;
  const paginas = Math.max(1, Math.ceil(total / porPagina));
  filtrosClientes.pagina = Number(d.pagina) || 1;
  pintarOpcoesPlano(d.planos);

  const semNenhum = Number(d.totalGeral) === 0;
  document.getElementById('empty-clientes').style.display = semNenhum ? 'block' : 'none';
  card.querySelector('table').style.display = semNenhum ? 'none' : '';
  pag.hidden = semNenhum;
  if(semNenhum){ tbody.innerHTML = ''; return; }

  if(!itens.length){
    tbody.innerHTML = `<tr><td colspan="6"><div class="lista-estado">
      <span class="titulo-emocional">Nenhum cliente encontrado</span>
      Ajuste a busca ou os filtros.${filtrosClientesAlterados()
        ? ' <button type="button" class="btn btn-ghost btn-mini" onclick="limparFiltrosClientes()">Limpar filtros</button>' : ''}
    </div></td></tr>`;
  }else{
    const podeEditar = hasPermission('clientes','editar');
    const podeExcluir = hasPermission('clientes','excluir');
    tbody.innerHTML = itens.map(c => linhaCliente(c, podeEditar, podeExcluir)).join('');
    carregarFotos(tbody);
  }

  document.getElementById('pag-clientes-total').textContent =
    total === 1 ? '1 cliente encontrado' : `${total.toLocaleString('pt-BR')} clientes encontrados`;
  document.getElementById('pag-clientes-atual').textContent = `Página ${filtrosClientes.pagina} de ${paginas}`;
  document.getElementById('pag-clientes-ant').disabled = filtrosClientes.pagina <= 1;
  document.getElementById('pag-clientes-prox').disabled = filtrosClientes.pagina >= paginas;
}

/* Qualquer mudança de filtro volta para a primeira página. */
function mudarFiltroClientes(campo, valor){
  filtrosClientes[campo] = valor;
  filtrosClientes.pagina = 1;
  carregarListaClientes();
}

function limparFiltrosClientes(){
  clearTimeout(timerBuscaCliente);
  filtrosClientes = {...FILTROS_CLIENTES_PADRAO, pagina:1};
  document.getElementById('busca-cliente').value = '';
  document.getElementById('filtro-cliente-situacao').value = FILTROS_CLIENTES_PADRAO.situacao;
  document.getElementById('filtro-cliente-plano').value = '';
  document.getElementById('filtro-cliente-aniversario').value = '';
  carregarListaClientes();
}

function irParaPaginaClientes(passo){
  filtrosClientes.pagina = Math.max(1, filtrosClientes.pagina + passo);
  carregarListaClientes();
  document.getElementById('card-clientes')?.scrollIntoView({block:'nearest'});
}

/* Busca com espera de 300 ms: uma consulta por pausa na digitação, não por tecla. */
document.getElementById('busca-cliente').addEventListener('input', ev => {
  clearTimeout(timerBuscaCliente);
  const valor = ev.target.value.trim();
  timerBuscaCliente = setTimeout(() => { if(valor !== filtrosClientes.busca) mudarFiltroClientes('busca', valor); }, 300);
});
document.getElementById('filtro-cliente-situacao').addEventListener('change', ev => mudarFiltroClientes('situacao', ev.target.value));
document.getElementById('filtro-cliente-plano').addEventListener('change', ev => mudarFiltroClientes('plano', ev.target.value));
document.getElementById('filtro-cliente-aniversario').addEventListener('change', ev => mudarFiltroClientes('aniversario', ev.target.value));
document.getElementById('btn-limpar-filtros-clientes').addEventListener('click', limparFiltrosClientes);
document.getElementById('pag-clientes-ant').addEventListener('click', () => irParaPaginaClientes(-1));
document.getElementById('pag-clientes-prox').addEventListener('click', () => irParaPaginaClientes(1));
document.getElementById('btn-novo-cliente').addEventListener('click', ()=>openClientModal(null));

/* =========================================================
   PILATES INTELLIGENCE — base
   ---------------------------------------------------------
   Saldo de aulas, avaliações e linha do tempo. O saldo é
   recalculado pelo banco a partir dos check-ins: excluir um
   check-in devolve a aula sozinho.
   ========================================================= */

let PILATES_SETTINGS = {
  consomePresente: true,
  consomeFaltaJustificada: false,
  consomeFaltaSemAviso: true,
  consomeReposicao: false,
  diasSemAula: 14,
  diasVencimento: 7,
  frequenciaMinima: 60
};

const OBJETIVOS_PILATES = ['Dor lombar','Reabilitação','Postura','Fortalecimento muscular',
                           'Flexibilidade','Condicionamento físico','Qualidade de vida'];

const TIPOS_AVALIACAO = {
  inicial:  'Avaliação inicial',
  reavaliacao: 'Reavaliação'
};

const TIPOS_EVENTO = {
  avaliacao_inicial: 'Avaliação inicial',
  reavaliacao:       'Reavaliação',
  aula_pilates:      'Aula de Pilates',
  atendimento:       'Atendimento fisioterapêutico',
  plano:             'Plano contratado',
  aniversario:       'Felicitações de aniversário',
  nota:              'Anotação'
};

const SITUACOES = {
  presente:          {rotulo:'Presente',          cor:'#1BAE8C', pill:'concluido'},
  falta_justificada: {rotulo:'Falta justificada', cor:'#D9A441', pill:'agendado'},
  falta_sem_aviso:   {rotulo:'Falta sem aviso',   cor:'#C7594A', pill:'cancelado'},
  reposicao:         {rotulo:'Reposição',         cor:'#3578D4', pill:'agendado'}
};

/* A mesma regra do servidor, espelhada aqui só para a tela antecipar
   o efeito. Quem decide de verdade é o banco (registrar_checkin). */
function consomeAula(situacao){
  return ({
    presente:          PILATES_SETTINGS.consomePresente !== false,
    falta_justificada: PILATES_SETTINGS.consomeFaltaJustificada === true,
    falta_sem_aviso:   PILATES_SETTINGS.consomeFaltaSemAviso !== false,
    reposicao:         PILATES_SETTINGS.consomeReposicao === true
  })[situacao] === true;
}

function diasEntre(isoA, isoB){
  if(!isoA || !isoB) return null;
  const a = new Date(String(isoA).slice(0,10) + 'T12:00:00');
  const b = new Date(String(isoB).slice(0,10) + 'T12:00:00');
  if(isNaN(a) || isNaN(b)) return null;
  return Math.round((b - a) / 86400000);
}

/* =========================================================
   CAMPOS CLÍNICOS — alergias, medicamentos, diagnósticos, CID
   ========================================================= */

const CID_COMUNS = [
  ['M54.5','Dor lombar baixa'],
  ['M54.4','Lumbago com ciática'],
  ['M54.2','Cervicalgia'],
  ['M54.6','Dor na coluna torácica'],
  ['M51.1','Transtorno de disco lombar com radiculopatia'],
  ['M75.1','Síndrome do manguito rotador'],
  ['M75.0','Capsulite adesiva do ombro'],
  ['M77.1','Epicondilite lateral'],
  ['M23.5','Instabilidade crônica do joelho'],
  ['M22.4','Condromalácia da patela'],
  ['M17.9','Gonartrose não especificada'],
  ['M16.9','Coxartrose não especificada'],
  ['M41.9','Escoliose não especificada'],
  ['M40.0','Cifose postural'],
  ['M79.7','Fibromialgia'],
  ['M62.8','Outras afecções musculares'],
  ['S83.5','Entorse do joelho com lesão do ligamento cruzado'],
  ['S93.4','Entorse do tornozelo'],
  ['G56.0','Síndrome do túnel do carpo'],
  ['Z50.1','Outras formas de fisioterapia']
];

function catalogoCID(){
  const mapa = new Map(CID_COMUNS);
  (DB.clientAssessments||[]).forEach(a=>{
    lerCID(a.cid).forEach(item=>{
      if(item.codigo && !mapa.has(item.codigo)) mapa.set(item.codigo, item.descricao||'');
    });
  });
  return [...mapa.entries()].map(([codigo,descricao])=>({codigo, descricao}))
    .sort((x,y)=> x.codigo.localeCompare(y.codigo));
}

function lerCID(v){
  if(Array.isArray(v)) return v;
  return String(v||'').split(';').map(s=>s.trim()).filter(Boolean).map(item=>{
    const m = item.match(/^([A-Z]\d{2}(?:\.\d+)?)\s*[—\-–]?\s*(.*)$/i);
    return m ? {codigo:m[1].toUpperCase(), descricao:m[2].trim()} : {codigo:'', descricao:item};
  });
}
function escreverCID(lista){
  return lista.filter(x=>x.codigo || x.descricao)
    .map(x=> x.codigo ? (x.descricao ? x.codigo + ' — ' + x.descricao : x.codigo) : x.descricao)
    .join('; ');
}

/* Uma alergia só vale como aviso se alguém a lê antes do atendimento.
   O filtro de negativas é generoso: um alerta falso repetido ensina a
   equipe a ignorar o alerta verdadeiro. */
const NEGATIVAS_ALERGIA = /^\s*(n[ãa]o\b|nenhum|nega|sem\b|nada\b|n\.?\/?a\.?\b|[-–—.0]\s*$)/i;

function temAlergia(cliente){
  const t = String(cliente && cliente.allergies || '').trim();
  if(!t) return false;
  return !NEGATIVAS_ALERGIA.test(t);
}

function htmlAlertaClinico(clientId){
  const c = DB.clients.find(x=>String(x.id)===String(clientId));
  if(!c) return '';
  const alergia = temAlergia(c);
  const remedio = String(c.medications||'').trim();
  if(!alergia && !remedio) return '';

  return `
    <div class="alerta-clinico${alergia?'':' info'}">
      <span class="icone">${alergia?'⚠️':'💊'}</span>
      <div class="conteudo">
        <strong>${alergia?'Atenção clínica':'Observação clínica'}</strong>
        ${alergia?`<div class="linha"><b>Alergias:</b> ${escapeHtml(c.allergies)}</div>`:''}
        ${remedio?`<div class="linha"><b>Medicamentos em uso:</b> ${escapeHtml(remedio)}</div>`:''}
      </div>
    </div>`;
}

/* ---------- avaliações ---------- */
function avaliacoesDo(clientId){
  return (DB.clientAssessments||[])
    .filter(a => String(a.clientId) === String(clientId))
    .sort((x,y)=> String(y.data||'').localeCompare(String(x.data||'')));
}
function ultimaAvaliacao(clientId){ return avaliacoesDo(clientId)[0] || null; }

function lerObjetivos(v){
  if(Array.isArray(v)) return v;
  return String(v||'').split(';').map(s=>s.trim()).filter(Boolean);
}
function lerAnexos(v){
  if(Array.isArray(v)) return v;
  try{ const p = JSON.parse(String(v||'[]')); return Array.isArray(p) ? p : []; }
  catch(e){ return []; }
}

/* ---------- planos do aluno ---------- */
function planosDo(clientId){
  return (DB.studentPlans||[])
    .filter(p => String(p.clientId) === String(clientId))
    .sort((x,y)=> String(y.dataInicio||'').localeCompare(String(x.dataInicio||'')));
}

function planoAtivoDo(clientId){
  const hoje = hojeISO();
  return planosDo(clientId).find(p=>{
    if(['cancelado','encerrado'].includes(String(p.status||'').toLowerCase())) return false;
    if(p.dataFim && String(p.dataFim).slice(0,10) < hoje) return false;
    return true;
  }) || null;
}

function saldoDoPlano(plano){
  if(!plano) return null;
  const total = normNum(plano.aulasContratadas);
  const usadas = normNum(plano.aulasUtilizadas);
  const restantes = Math.max(0, total - usadas);
  return {
    total, usadas, restantes,
    percentual: total > 0 ? Math.round((usadas/total)*100) : 0,
    diasParaVencer: plano.dataFim ? diasEntre(hojeISO(), plano.dataFim) : null
  };
}

/* ---------- check-ins ---------- */
function checkinsDo(clientId){
  return (DB.checkins||[])
    .filter(c => String(c.clientId) === String(clientId))
    .sort((x,y)=> (String(y.data||'')+String(y.hora||'')).localeCompare(String(x.data||'')+String(x.hora||'')));
}

function ultimaPresenca(clientId){
  const c = checkinsDo(clientId).find(x => x.situacao === 'presente');
  return c ? c.data : null;
}

/* Taxa de presença: presenças sobre tudo que foi previsto. Reposição fica
   fora; falta justificada entra no denominador (o horário foi reservado). */
function taxaPresenca(lista){
  const relevantes = lista.filter(c => c.situacao !== 'reposicao');
  if(!relevantes.length) return null;
  const presentes = relevantes.filter(c => c.situacao === 'presente').length;
  return Math.round((presentes / relevantes.length) * 100);
}

/* ---------- linha do tempo ---------- */
function linhaDoTempo(clientId){
  const eventos = [];

  (DB.timeline||[])
    .filter(e => String(e.clientId) === String(clientId))
    .forEach(e => eventos.push({
      data: String(e.data||'').slice(0,10), hora: e.hora||'',
      tipo: e.tipo||'nota', titulo: e.titulo||TIPOS_EVENTO[e.tipo]||'Registro',
      descricao: e.descricao||'', staffId: e.staffId
    }));

  const ehAvaliacao = (t)=> t === 'avaliacao_inicial' || t === 'reavaliacao';
  avaliacoesDo(clientId).forEach(a => {
    if(eventos.some(e => ehAvaliacao(e.tipo) && e.data === String(a.data||'').slice(0,10))) return;
    eventos.push({
      data: String(a.data||'').slice(0,10), hora:'',
      tipo: a.tipo === 'reavaliacao' ? 'reavaliacao' : 'avaliacao_inicial',
      titulo: TIPOS_AVALIACAO[a.tipo] || 'Avaliação',
      descricao: a.observacoesFisio || '', staffId: a.staffId
    });
  });

  DB.appointments
    .filter(a => String(a.clientId) === String(clientId) && a.status === 'concluido')
    .forEach(a => {
      const s = catalogoServicosAgenda().find(x => String(x.id) === String(a.serviceId));
      const ehPilates = s && (s.source === 'pilates' || String(s.id).startsWith('pilates-'));
      if(ehPilates) return;
      eventos.push({
        data: a.date, hora: a.start, tipo: 'atendimento',
        titulo: s ? s.name : 'Atendimento', descricao: a.notes || '', staffId: a.staffId
      });
    });

  return eventos.sort((x,y)=>
    (String(y.data)+String(y.hora)).localeCompare(String(x.data)+String(x.hora)));
}

/* =========================================================
   FICHA DO CLIENTE — abas
   ========================================================= */

let abaClienteAtiva = 'perfil';
let anexosEmEdicao = [];

let cidEmEdicao = [];

function renderLinhasCID(){
  const alvo = document.getElementById('cid-lista');
  if(!alvo) return;

  alvo.innerHTML = cidEmEdicao.map((item,i)=>`
    <div class="cid-linha">
      <input list="cid-sugestoes" value="${escapeAttr(item.codigo ? (item.descricao ? item.codigo+' — '+item.descricao : item.codigo) : item.descricao||'')}"
             placeholder="Código ou descrição" onchange="atualizarCID(${i}, this.value)">
      <button type="button" class="remover" onclick="removerCID(${i})" title="Remover">×</button>
    </div>`).join('');

  const lista = document.getElementById('cid-sugestoes');
  if(lista){
    lista.innerHTML = catalogoCID()
      .map(c=>`<option value="${escapeAttr(c.codigo + (c.descricao ? ' — ' + c.descricao : ''))}"></option>`)
      .join('');
  }
}

function adicionarLinhaCID(){ cidEmEdicao.push({codigo:'',descricao:''}); renderLinhasCID(); }
function removerCID(i){ cidEmEdicao.splice(i,1); renderLinhasCID(); }

function atualizarCID(i, valor){
  const p = lerCID(valor)[0];
  cidEmEdicao[i] = p || {codigo:'', descricao:String(valor||'').trim()};
}

function trocarAba(nome){
  abaClienteAtiva = nome;
  document.querySelectorAll('#modal-body .abas button')
    .forEach(b => b.classList.toggle('active', b.dataset.aba === nome));
  document.querySelectorAll('#modal-body .aba-painel')
    .forEach(p => p.classList.toggle('active', p.dataset.painel === nome));
  if(nome === 'avaliacao') renderLinhasCID();
}

function campoEscala(id, rotulo, valor, classe){
  const v = valor === undefined || valor === '' ? 5 : Math.max(0, Math.min(10, normNum(valor)));
  return `
    <div class="escala ${classe||''}">
      <div class="escala-topo">
        <label for="${id}">${escapeHtml(rotulo)}</label>
        <span class="escala-valor" id="${id}-val">${v}</span>
      </div>
      <input type="range" id="${id}" min="0" max="10" step="1" value="${v}"
             oninput="document.getElementById('${id}-val').textContent=this.value">
    </div>`;
}

/* Anexos: arquivos ficam num bucket privado do Supabase. A ficha guarda
   só o caminho; o link é gerado na hora, assinado e válido por 2 minutos.
   Anexos antigos (Google Drive) continuam abrindo pelo link original. */
function htmlAnexos(){
  if(!anexosEmEdicao.length){
    return '<p class="password-hint">Nenhum arquivo anexado ainda.</p>';
  }
  return '<div class="anexos">' + anexosEmEdicao.map((a,i)=>`
    <div class="anexo">
      <span>${a.categoria === 'foto' ? '🖼️' : a.categoria === 'exame' ? '🔬' : '📄'}</span>
      <button type="button" class="abrir" onclick="abrirAnexo(${i})" title="${escapeAttr(a.nome)}">${escapeHtml(a.nome)}</button>
      <button type="button" class="remover" onclick="removerAnexo(${i})" title="Remover">×</button>
    </div>`).join('') + '</div>';
}

async function abrirAnexo(i){
  const a = anexosEmEdicao[i];
  if(!a) return;
  if(!a.path){
    if(/^https:\/\//.test(String(a.url||''))) window.open(a.url, '_blank', 'noopener');
    return;
  }
  /* Abre a aba já no clique (senão o bloqueador de pop-up barra) e só
     depois aponta para o link assinado. */
  const janela = window.open('', '_blank');
  const r = await urlAssinadaAnexo(a.path);
  if(!r.ok){ if(janela) janela.close(); alert(r.erro); return; }
  if(janela){ janela.opener = null; janela.location.href = r.url; }
  else window.location.assign(r.url);
}

async function removerAnexo(i){
  const a = anexosEmEdicao[i];
  if(!a) return;
  if(!confirm(`Remover "${a.nome}"? O arquivo será apagado.`)) return;
  if(a.path){
    const r = await removerArquivoAnexo(a.path);
    if(!r.ok){ alert(r.erro); return; }
  }
  anexosEmEdicao.splice(i,1);
  const alvo = document.getElementById('lista-anexos');
  if(alvo) alvo.innerHTML = htmlAnexos();
  const st = document.getElementById('anexo-status');
  if(st){ st.className='agenda-rule-note'; st.textContent='Arquivo removido. Salve a ficha para atualizar a avaliação.'; }
}

async function enviarAnexo(input, clientId){
  const arquivo = input.files && input.files[0];
  if(!arquivo) return;
  const status = document.getElementById('anexo-status');

  if(arquivo.size > 20*1024*1024){
    status.className = 'agenda-rule-error active';
    status.textContent = 'Arquivo acima de 20 MB. Reduza o tamanho antes de enviar.';
    input.value = ''; return;
  }
  if(!clientId){
    status.className = 'agenda-rule-error active';
    status.textContent = 'Salve o cadastro do cliente antes de anexar arquivos.';
    input.value = ''; return;
  }

  status.className = 'agenda-rule-note';
  status.textContent = `Enviando ${arquivo.name}...`;
  input.disabled = true;

  const r = await enviarArquivoAnexo(clientId, arquivo);
  input.disabled = false;
  input.value = '';
  if(!r.ok){
    status.className = 'agenda-rule-error active';
    status.textContent = r.erro;
    return;
  }
  anexosEmEdicao.push({
    id: r.caminho, path: r.caminho, nome: arquivo.name,
    mimeType: arquivo.type, tamanho: arquivo.size,
    categoria: document.getElementById('f-anexo-cat').value,
    enviadoEm: new Date().toISOString()
  });
  document.getElementById('lista-anexos').innerHTML = htmlAnexos();
  status.className = 'agenda-rule-note';
  status.textContent = 'Arquivo anexado. Salve a ficha para registrar na avaliação.';
}

function openClientModal(id){
  const c = id ? DB.clients.find(x=>x.id===id)
               : {name:'',cpf:'',birth:'',gender:'',phone:'',email:'',profession:'',
                  emergencyName:'',emergencyPhone:'',cep:'',address:'',number:'',district:'',
                  city:'',state:'',responsible:'',responsibleCpf:'',origin:'',notes:'',
                  consent:false,color:'#1BAE8C',status:'ativo',foto:''};
  if(!c){ alert('Cliente não encontrado (pode ter sido removido por outra pessoa).'); return; }
  if(!id && !hasPermission('clientes','criar')){ alert('Seu perfil não pode cadastrar clientes.'); return; }
  const podeEditarCadastro = id ? hasPermission('clientes','editar') : true;
  editingClientId = id;
  abaClienteAtiva = 'perfil';

  const av = id ? (ultimaAvaliacao(id) || {}) : {};
  anexosEmEdicao = lerAnexos(av.anexos);
  cidEmEdicao = lerCID(av.cid);
  const objetivos = lerObjetivos(av.objetivos);
  const podeEditarClinico = hasPermission('clientes','editar');
  const origens = ['','Instagram','Indicação','Tráfego pago','Convênio','Google','Passando na rua','Evento','Outro'];
  if(c.origin && !origens.includes(c.origin)) origens.push(c.origin);

  /* ---------- ABA 1 · Perfil ---------- */
  const inativo = String(c.status||'').toLowerCase() === 'inativo';
  const abaPerfil = `
    ${htmlEditorFoto({pasta:'clientes', nome:c.name, foto:c.foto, cor:c.color, podeEditar:podeEditarCadastro})}
    <div class="field-row">
      <div class="field" style="flex:2"><label for="f-nome">Nome completo *</label>
        <input type="text" id="f-nome" maxlength="150" value="${escapeAttr(c.name)}" placeholder="Nome do paciente"></div>
      <div class="field"><label for="f-situacao">Situação do cadastro</label>
        <select id="f-situacao">
          <option value="ativo"${inativo?'':' selected'}>Ativo</option>
          <option value="inativo"${inativo?' selected':''}>Inativo</option>
        </select></div>
    </div>
    <div class="field-row">
      <div class="field"><label>CPF</label><input type="text" id="f-cpf" inputmode="numeric" maxlength="14" value="${escapeAttr(c.cpf||'')}"></div>
      <div class="field"><label>Data de nascimento</label><input type="date" id="f-nascimento" value="${escapeAttr(String(c.birth||'').slice(0,10))}"></div>
    </div>
    <div class="field-row">
      <div class="field"><label>Sexo/Gênero</label><input type="text" id="f-genero" maxlength="40" value="${escapeAttr(c.gender||'')}"></div>
      <div class="field"><label>Profissão</label><input type="text" id="f-profissao" maxlength="80" value="${escapeAttr(c.profession||'')}" placeholder="Ex.: professora"></div>
    </div>
    <div class="field-row">
      <div class="field"><label>WhatsApp/Celular *</label><input type="text" id="f-telefone" maxlength="20" value="${escapeAttr(c.phone||'')}"></div>
      <div class="field"><label>Telefone fixo</label><input type="text" id="f-telefone2" maxlength="20" value="${escapeAttr(c.phone2||'')}"></div>
    </div>
    <div class="field"><label>E-mail</label><input type="email" id="f-email" maxlength="120" value="${escapeAttr(c.email||'')}"></div>

    <div class="field-row">
      <div class="field"><label>Contato de emergência</label><input id="f-emerg-nome" maxlength="100" value="${escapeAttr(c.emergencyName||'')}" placeholder="Nome e parentesco"></div>
      <div class="field"><label>Telefone de emergência</label><input id="f-emerg-fone" maxlength="20" value="${escapeAttr(c.emergencyPhone||'')}"></div>
    </div>

    <div class="field">
      <label>Alergias</label>
      <input id="f-alergias" maxlength="300" value="${escapeAttr(c.allergies||'')}"
             placeholder="Ex.: dipirona, látex — ou 'nega alergias'">
      <p class="password-hint">Aparece em destaque na ficha, no check-in e no agendamento.
        Escreva "nega alergias" quando o paciente confirmar que não tem.</p>
    </div>
    <div class="field">
      <label>Medicamentos em uso</label>
      <input id="f-medicamentos" maxlength="300" value="${escapeAttr(c.medications||'')}"
             placeholder="Ex.: losartana 50mg, anticoagulante">
    </div>

    <div class="field"><label>Endereço completo</label>
      <div class="field-row"><input id="f-cep" placeholder="CEP" maxlength="9" value="${escapeAttr(c.cep||'')}"><input id="f-endereco" placeholder="Logradouro" maxlength="150" value="${escapeAttr(c.address||'')}"></div>
      <div class="field-row"><input id="f-numero" placeholder="Número" maxlength="20" value="${escapeAttr(c.number||'')}"><input id="f-bairro" placeholder="Bairro" maxlength="80" value="${escapeAttr(c.district||'')}"></div>
      <div class="field-row"><input id="f-cidade" placeholder="Cidade" maxlength="80" value="${escapeAttr(c.city||'')}"><input id="f-estado" placeholder="Estado" maxlength="30" value="${escapeAttr(c.state||'')}"></div>
    </div>
    <div class="field-row">
      <div class="field"><label>Responsável financeiro/legal</label><input id="f-responsavel" maxlength="120" value="${escapeAttr(c.responsible||'')}"></div>
      <div class="field"><label>CPF responsável</label><input id="f-cpf-resp" maxlength="14" value="${escapeAttr(c.responsibleCpf||'')}"></div>
    </div>
    <div class="field-row">
      <div class="field"><label>Como conheceu a clínica?</label>
        <select id="f-origem">
          ${origens.map(o=>
            `<option value="${escapeAttr(o)}"${String(c.origin||'')===o?' selected':''}>${escapeHtml(o||'Selecione')}</option>`).join('')}
        </select></div>
      <div class="field"><label>Cor do cadastro</label><input type="color" id="f-cor-cliente" value="${escapeAttr(corSegura(c.color))}"></div>
    </div>
    <div class="field"><label>Observações gerais</label>
      <textarea id="f-notas" rows="3" maxlength="4000" placeholder="Anamnese, restrições e o que o profissional precisa saber">${escapeHtml(c.notes||'')}</textarea></div>
    <div class="field"><label><input type="checkbox" id="f-consent" ${c.consent?'checked':''}> Consentimento LGPD registrado</label></div>
  `;

  /* ---------- ABA 2 · Avaliação Pilates ---------- */
  const abaAvaliacao = !podeEditarClinico ? `
    <div class="vazio-sec">Seu perfil não tem permissão para editar a avaliação clínica.</div>
  ` : `
    <div class="field-row">
      <div class="field"><label>Tipo</label>
        <select id="f-av-tipo">
          <option value="inicial"${av.tipo!=='reavaliacao'?' selected':''}>Avaliação inicial</option>
          <option value="reavaliacao"${av.tipo==='reavaliacao'?' selected':''}>Reavaliação</option>
        </select></div>
      <div class="field"><label>Data</label>
        <input type="date" id="f-av-data" value="${escapeAttr(String(av.data||hojeISO()).slice(0,10))}"></div>
    </div>

    <div class="field"><label>Objetivo do aluno</label>
      <div class="chips">
        ${OBJETIVOS_PILATES.map((o,i)=>{
          const m = objetivos.includes(o);
          return `<label class="chip${m?' marcado':''}" id="chip-obj-${i}">
            <input type="checkbox" value="${escapeAttr(o)}" ${m?'checked':''}
              onchange="document.getElementById('chip-obj-${i}').classList.toggle('marcado', this.checked)">
            ${escapeHtml(o)}</label>`;
        }).join('')}
      </div>
    </div>

    <h4 style="margin:18px 0 8px;font-size:13.5px;">Diagnóstico</h4>
    <div class="field">
      <label>Diagnóstico clínico</label>
      <textarea id="f-av-diag" rows="2" maxlength="2000"
        placeholder="Conclusão da avaliação, em texto">${escapeHtml(av.diagnosticos||'')}</textarea>
    </div>
    <div class="field">
      <label>CID</label>
      <div id="cid-lista"></div>
      <button type="button" class="btn btn-ghost" onclick="adicionarLinhaCID()"
              style="margin-top:2px">+ Adicionar CID</button>
      <datalist id="cid-sugestoes"></datalist>
      <p class="password-hint">Digite o código ou parte do nome. A lista sugere os códigos
        mais usados em fisioterapia e aprende os que a clínica cadastrar.</p>
    </div>

    <h4 style="margin:18px 0 8px;font-size:13.5px;">Histórico clínico</h4>
    <div class="field"><label>Lesões anteriores</label><textarea id="f-av-lesoes" rows="2" maxlength="2000">${escapeHtml(av.lesoesAnteriores||'')}</textarea></div>
    <div class="field"><label>Cirurgias</label><textarea id="f-av-cirurgias" rows="2" maxlength="2000">${escapeHtml(av.cirurgias||'')}</textarea></div>
    <div class="field"><label>Doenças associadas</label><textarea id="f-av-doencas" rows="2" maxlength="2000">${escapeHtml(av.doencasAssociadas||'')}</textarea></div>
    <div class="field"><label>Restrições médicas</label><textarea id="f-av-restricoes" rows="2" maxlength="2000">${escapeHtml(av.restricoesMedicas||'')}</textarea></div>
    <div class="field"><label>Observações fisioterapêuticas</label><textarea id="f-av-obs" rows="3" maxlength="4000">${escapeHtml(av.observacoesFisio||'')}</textarea></div>

    <h4 style="margin:18px 0 8px;font-size:13.5px;">Avaliação física</h4>
    <p class="password-hint" style="margin-bottom:12px;">
      Escala de dor: 0 sem dor, 10 dor máxima. Nos demais, 0 é o pior e 10 o melhor desempenho.</p>
    ${campoEscala('f-av-dor','Escala de dor', av.escalaDor, 'dor')}
    ${campoEscala('f-av-mob','Mobilidade', av.mobilidade)}
    ${campoEscala('f-av-flex','Flexibilidade', av.flexibilidade)}
    ${campoEscala('f-av-equi','Equilíbrio', av.equilibrio)}
    ${campoEscala('f-av-post','Postura', av.postura)}
    ${campoEscala('f-av-forc','Força muscular', av.forcaMuscular)}

    <h4 style="margin:18px 0 8px;font-size:13.5px;">Anexos</h4>
    <div class="field-row">
      <div class="field"><label>Tipo de arquivo</label>
        <select id="f-anexo-cat">
          <option value="foto">Foto postural</option>
          <option value="exame">Exame</option>
          <option value="documento">Documento médico</option>
        </select></div>
      <div class="field"><label>Enviar arquivo</label>
        <input type="file" id="f-anexo-file" accept="image/jpeg,image/png,image/webp,image/heic,.pdf,.doc,.docx"
          onchange="enviarAnexo(this, '${idJs(id||'')}')" ${id?'':'disabled'}></div>
    </div>
    <div id="anexo-status" class="agenda-rule-note">
      ${id ? 'Os arquivos ficam num armazenamento privado da clínica; os links expiram em 2 minutos.'
           : 'Salve o cadastro primeiro para poder anexar arquivos.'}
    </div>
    <div id="lista-anexos">${htmlAnexos()}</div>
  `;

  /* ---------- ABA 3 · Histórico ---------- */
  const abaHistorico = !id ? `
    <div class="vazio-sec">O histórico aparece depois que o cliente for salvo.</div>
  ` : (()=>{
    const eventos = linhaDoTempo(id);
    const plano = planoAtivoDo(id);
    const saldo = saldoDoPlano(plano);
    const cks = checkinsDo(id);
    const taxa = taxaPresenca(cks);
    const ultima = ultimaPresenca(id);

    const resumo = `
      <div class="stat-grid" style="margin-bottom:18px;">
        <div class="stat-card">
          <div class="stat-label">Aulas realizadas</div>
          <div class="stat-value">${cks.filter(c=>c.situacao==='presente').length}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Taxa de presença</div>
          <div class="stat-value">${taxa === null ? '—' : taxa + '%'}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Última presença</div>
          <div class="stat-value" style="font-size:17px;">${ultima ? formatDateBR(ultima) : '—'}</div>
        </div>
      </div>`;

    const blocoPlano = plano ? `
      <div class="agenda-rule-note" style="margin-bottom:18px;">
        <strong>${escapeHtml(plano.nomePlano||'Plano contratado')}</strong> ·
        ${saldo.usadas} de ${saldo.total} aulas usadas · restam <strong>${saldo.restantes}</strong>
        ${saldo.diasParaVencer !== null
          ? ` · ${saldo.diasParaVencer < 0 ? 'vencido' : 'vence em ' + saldo.diasParaVencer + ' dia(s)'}`
          : ''}
        <div class="saldo-barra">
          <div class="saldo-fill${saldo.restantes===0?' esgotado':saldo.restantes<=3?' baixo':''}"
               style="width:${Math.min(100, saldo.percentual)}%"></div>
        </div>
      </div>` : `
      <div class="agenda-rule-note" style="margin-bottom:18px;">
        Este aluno não tem plano de Pilates ativo.
      </div>`;

    const timeline = !eventos.length
      ? '<div class="vazio-sec">Nenhum atendimento registrado ainda.</div>'
      : '<div class="linha-tempo">' + eventos.slice(0,60).map(e=>{
          const prof = DB.staff.find(s=>String(s.id)===String(e.staffId));
          const classe = (e.tipo === 'avaliacao_inicial' || e.tipo === 'reavaliacao') ? 'avaliacao'
                       : (e.titulo||'').indexOf('Falta sem aviso') === 0 ? 'falta'
                       : (e.titulo||'').indexOf('Falta') === 0 ? 'falta-leve' : '';
          return `<div class="evento ${classe}">
            <div class="evento-data">${formatDateBR(e.data)}${e.hora?' · '+escapeHtml(e.hora):''}${prof?' · '+escapeHtml(prof.name):''}</div>
            <div class="evento-titulo">${escapeHtml(e.titulo)}</div>
            ${e.descricao?`<div class="evento-desc">${escapeHtml(e.descricao)}</div>`:''}
          </div>`;
        }).join('') + '</div>';

    const contratos = hasPermission('contratos','ver') ? '<div id="ficha-contratos" style="margin-bottom:18px"></div>' : '';
    return resumo + blocoPlano + contratos + timeline;
  })();

  const bodyHtml = `
    <div class="abas">
      <button type="button" data-aba="perfil" class="active" onclick="trocarAba('perfil')">Perfil</button>
      <button type="button" data-aba="avaliacao" onclick="trocarAba('avaliacao')">Avaliação Pilates</button>
      <button type="button" data-aba="historico" onclick="trocarAba('historico')">Histórico</button>
      <button type="button" data-aba="memoria" onclick="trocarAba('memoria')">Memória</button>
    </div>
    ${id ? htmlAlertaClinico(id) : ''}
    ${id ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px">
      <button type="button" class="btn btn-ghost" onclick="openCarteirinhaModal('${idJs(id)}')">🪪 Carteirinha</button>
      <button type="button" class="btn btn-ghost" onclick="openRelatorioModal('${idJs(id)}')">📊 Relatório</button>
      ${hasPermission('pilates','criar') ? `<button type="button" class="btn btn-ghost" onclick="openCheckinModal('${idJs(id)}')">✓ Check-in</button>` : ''}
      ${podeEditarCadastro ? `<button type="button" class="btn btn-ghost" onclick="openAcessoAlunoModal('${idJs(id)}')">🔑 Acesso ao app</button>` : ''}
      ${hasPermission('contratos','criar') ? `<button type="button" class="btn btn-ghost" onclick="closeModal();abrirNovaContratacao({clientId:'${idJs(id)}'})">📄 Nova contratação</button>` : ''}
    </div>` : ''}
    <div class="aba-painel active" data-painel="perfil">${abaPerfil}</div>
    <div class="aba-painel" data-painel="avaliacao">${abaAvaliacao}</div>
    <div class="aba-painel" data-painel="historico">${abaHistorico}</div>
    <div class="aba-painel" data-painel="memoria">${id ? htmlMemoria(id)
      : '<div class="vazio-sec">A memória aparece depois que o cliente for salvo.</div>'}</div>
  `;

  openModal({
    title: id ? 'Ficha do cliente' : 'Novo cliente',
    largo: true,
    bodyHtml,
    onSave: (podeEditarCadastro || podeEditarClinico) ? async ()=>{
      const name = document.getElementById('f-nome').value.trim();
      if(!name){ trocarAba('perfil'); fieldError('f-nome'); return; }

      const val = (x)=> document.getElementById(x) ? document.getElementById(x).value.trim() : '';
      let clientId = id;

      if(podeEditarCadastro){
        const rec = {
          name, cpf:val('f-cpf'), birth:val('f-nascimento'), gender:val('f-genero'),
          profession:val('f-profissao'), phone:val('f-telefone'), phone2:val('f-telefone2'),
          email:val('f-email'),
          emergencyName:val('f-emerg-nome'), emergencyPhone:val('f-emerg-fone'),
          cep:val('f-cep'), address:val('f-endereco'), number:val('f-numero'),
          district:val('f-bairro'), city:val('f-cidade'), state:val('f-estado'),
          responsible:val('f-responsavel'), responsibleCpf:val('f-cpf-resp'),
          allergies:val('f-alergias'), medications:val('f-medicamentos'),
          origin:val('f-origem'),
          /* Preferências vivem no cadastro (são do cliente). O comportamento
             observado NÃO é gravado: é recalculado a cada abertura. */
          prefHorario:val('f-pref-horario'), prefProfissional:val('f-pref-prof'),
          prefContato:val('f-pref-contato'), prefObservacoes:val('f-pref-obs'),
          consent:document.getElementById('f-consent').checked,
          notes:val('f-notas'),
          status: val('f-situacao') === 'inativo' ? 'inativo' : 'ativo',
          color:corSegura(document.getElementById('f-cor-cliente')?.value)
        };
        const cpfDig = rec.cpf.replace(/\D/g,'');
        if(cpfDig && DB.clients.some(x=>x.id!==id && String(x.cpf||'').replace(/\D/g,'')===cpfDig)){
          trocarAba('perfil'); fieldError('f-cpf');
          alert('Já existe outro cliente com este CPF.'); return;
        }

        if(id){
          const atual = DB.clients.find(x=>x.id===id);
          if(!atual){ alert('Este cliente foi removido por outra pessoa.'); closeModal(); return; }
          if(rec.consent && !atual.consent) rec.consentAt = new Date().toISOString();
          Object.assign(atual, rec);
        }else{
          clientId = uid();
          DB.clients.push({id:clientId, ...rec, createdAt:hojeISO(), consentAt: rec.consent ? new Date().toISOString() : ''});
        }
        const r = await save('clients');
        if(!r.ok) return;

        /* Foto: o arquivo vai para a pasta do cliente (que agora existe)
           e só então o caminho é gravado na ficha. */
        const rf = await gravarFotoEditada(clientId, async caminho => {
          const reg = DB.clients.find(x=>x.id===clientId);
          if(!reg) return {ok:false, erro:'O cadastro foi removido por outra pessoa.'};
          reg.foto = caminho;
          return save('clients', {silencioso:true});
        });
        if(!rf.ok){
          /* O cadastro já está gravado: fechar evita salvar de novo um cliente novo em duplicidade. */
          alert('O cadastro foi salvo, mas a foto não: ' + rf.erro + ' Abra a ficha e tente de novo.');
          closeModal(); renderClientes(); return;
        }
      }

      /* A avaliação só é gravada se algo foi realmente preenchido. */
      if(podeEditarClinico && document.getElementById('f-av-tipo')){
        const objs = [...document.querySelectorAll('#modal-body .chips input:checked')].map(i=>i.value);
        const cidTexto = escreverCID(cidEmEdicao);
        const texto = ['f-av-lesoes','f-av-cirurgias','f-av-doencas','f-av-restricoes',
                       'f-av-obs','f-av-diag'].map(val).join('').trim();
        const anterior = ultimaAvaliacao(clientId);
        const mexeu = objs.length || texto || cidTexto || anexosEmEdicao.length
                      || (anterior && lerAnexos(anterior.anexos).length);

        if(mexeu){
          const dados = {
            clientId, data: val('f-av-data') || hojeISO(),
            tipo: val('f-av-tipo'), staffId: CURRENT_USER_ID || '',
            objetivos: objs.join('; '),
            diagnosticos: val('f-av-diag'), cid: cidTexto,
            lesoesAnteriores: val('f-av-lesoes'), cirurgias: val('f-av-cirurgias'),
            doencasAssociadas: val('f-av-doencas'), restricoesMedicas: val('f-av-restricoes'),
            observacoesFisio: val('f-av-obs'),
            escalaDor: normNum(val('f-av-dor')), mobilidade: normNum(val('f-av-mob')),
            flexibilidade: normNum(val('f-av-flex')), equilibrio: normNum(val('f-av-equi')),
            postura: normNum(val('f-av-post')), forcaMuscular: normNum(val('f-av-forc')),
            anexos: JSON.stringify(anexosEmEdicao)
          };

          /* Mesma data e tipo atualizam; datas diferentes criam nova
             avaliação e preservam a anterior para o gráfico de evolução. */
          const existente = avaliacoesDo(clientId).find(a =>
            String(a.data||'').slice(0,10) === dados.data && a.tipo === dados.tipo);

          if(existente){ Object.assign(existente, dados); }
          else{
            DB.clientAssessments.push({id:uid(), ...dados, criadoEm:new Date().toISOString()});
            DB.timeline.push({
              id:uid(), clientId, data:dados.data, hora:'',
              tipo: dados.tipo === 'reavaliacao' ? 'reavaliacao' : 'avaliacao_inicial',
              staffId: CURRENT_USER_ID || '',
              titulo: TIPOS_AVALIACAO[dados.tipo] || 'Avaliação',
              descricao: dados.observacoesFisio || '',
              referenciaId:'', criadoEm:new Date().toISOString()
            });
          }
          const r1 = await save('clientAssessments');
          if(!r1.ok) return;
          await save('timeline');
        }
      }

      closeModal(); renderClientes();
    } : null,
    onDelete: id && hasPermission('clientes','excluir') ? async ()=>{
      if(!podeExcluirCliente(id)) return false;
      const foto = c.foto;
      DB.clients = DB.clients.filter(x=>x.id!==id);
      const r = await save('clients');
      if(r.ok && foto) await removerArquivoFoto(foto);
      renderClientes(); return true;
    } : null
  });
  if(id && typeof pintarContratosDaFicha === 'function') pintarContratosDaFicha(id);
}

function podeExcluirCliente(id){
  if(DB.appointments.some(a=>a.clientId===id)){ alert('Este cliente possui agendamentos vinculados. Exclua os agendamentos antes de remover o cadastro.'); return false; }
  if((DB.checkins||[]).some(c=>String(c.clientId)===String(id))){ alert('Este aluno possui check-ins de Pilates registrados. O histórico seria perdido — prefira manter o cadastro.'); return false; }
  if((DB.clientAssessments||[]).some(a=>String(a.clientId)===String(id))){ alert('Este cliente possui avaliações clínicas registradas. O prontuário deve ser preservado.'); return false; }
  return true;
}

async function deleteClient(id){
  if(!hasPermission('clientes','excluir')){ alert('Seu perfil não pode excluir clientes.'); return; }
  if(!podeExcluirCliente(id)) return;
  if(confirm('Excluir este cliente?')){
    const foto = DB.clients.find(c=>c.id===id)?.foto;
    DB.clients = DB.clients.filter(c=>c.id!==id);
    const r = await save('clients');
    /* A foto sai junto: o bucket não guarda imagem de cadastro excluído. */
    if(r.ok && foto) await removerArquivoFoto(foto);
    renderClientes();
  }
}

/* =========================================================
   FUNCIONÁRIOS
   ---------------------------------------------------------
   Gravados pela função do servidor (/api/funcionarios): o
   navegador não tem permissão de escrita na tabela staff, então
   ninguém se promove a Administrador pelo console.
   ========================================================= */
function renderFuncionarios(){
  const tbody = document.getElementById('tbody-funcionarios');
  document.getElementById('empty-funcionarios').style.display = DB.staff.length===0 ? 'block':'none';
  document.getElementById('btn-novo-funcionario').style.display = hasPermission('funcionarios','criar') ? '' : 'none';
  const podeExcluir = hasPermission('funcionarios','excluir');
  tbody.innerHTML = DB.staff.slice().sort((a,b)=>String(a.name||'').localeCompare(String(b.name||''))).map(s=>`
    <tr${s.active===false?' style="opacity:.55"':''}>
      <td><span class="swatch" style="background:${corSegura(s.color)}"></span></td>
      <td><div class="cliente-nome">${htmlAvatar(s.name, s.foto, {tamanho:'sm', cor:s.color})}<strong>${escapeHtml(s.name)}</strong></div></td>
      <td>${escapeHtml(s.role||'—')}</td>
      <td>${escapeHtml(((s.council||'') + (s.councilNumber ? ' / ' + s.councilNumber : '')) || '—')}</td>
      <td>${escapeHtml(s.specialty||'—')}</td>
      <td>${escapeHtml(s.phone||'—')}</td>
      <td>${s.active===false ? '<span class="pill cancelado">Desativado</span>' : '<span class="pill concluido">Ativo</span>'}</td>
      <td class="row-actions">
        <button class="icon-btn" onclick="openStaffModal('${idJs(s.id)}')" title="Editar">${ICON_EDIT}</button>
        <button class="icon-btn" onclick="openWhatsAppStaff('${idJs(s.id)}')" title="WhatsApp">💬</button>
        ${podeExcluir && String(s.id)!==String(CURRENT_USER_ID) ? `<button class="icon-btn danger" onclick="deleteStaff('${idJs(s.id)}')" title="Excluir">${ICON_TRASH}</button>` : ''}
      </td>
    </tr>`).join('');
  carregarFotos(tbody);
}
document.getElementById('btn-novo-funcionario').addEventListener('click', ()=>openStaffModal(null));

function openStaffModal(id){
  const s = id ? DB.staff.find(x=>x.id===id) : {name:'',specialty:'',phone:'',color:STAFF_COLORS[DB.staff.length % STAFF_COLORS.length],role:'Profissional de Saúde',active:true};
  if(!s){ alert('Funcionário não encontrado.'); return; }
  if(!id && !hasPermission('funcionarios','criar')){ alert('Seu perfil não pode cadastrar funcionários.'); return; }
  const souAdmin = currentUser()?.role === 'Administrador';
  const podeEditar = id ? hasPermission('funcionarios','editar') && (souAdmin || s.role!=='Administrador') : true;
  const perfis = PERFIS.filter(p=> souAdmin || p!=='Administrador' || s.role===p);
  const vinculos = ['CLT','PJ','Prestador Autônomo','Estagiário'];
  const eu = String(id)===String(CURRENT_USER_ID);

  const bodyHtml = `
    ${htmlEditorFoto({pasta:'funcionarios', nome:s.name, foto:s.foto, cor:s.color, podeEditar})}
    <div class="field"><label>Nome completo</label><input type="text" id="f-nome" maxlength="150" value="${escapeAttr(s.name)}" placeholder="Nome do profissional"></div>
    <div class="field-row"><div class="field"><label>CPF (usado no login)</label><input type="text" id="f-cpf" inputmode="numeric" maxlength="14" value="${escapeAttr(s.cpf||'')}"></div><div class="field"><label>RG</label><input type="text" id="f-rg" maxlength="20" value="${escapeAttr(s.rg||'')}"></div></div>
    <div class="field" style="max-width:240px"><label for="f-nascimento">Data de nascimento</label><input type="date" id="f-nascimento" max="${hojeISO()}" value="${escapeAttr(String(s.birth||'').slice(0,10))}"></div>
    <div class="field-row"><div class="field"><label>Perfil de acesso</label><select id="f-perfil">${perfis.map(p=>`<option ${s.role===p?'selected':''}>${escapeHtml(p)}</option>`).join('')}</select></div>
      <div class="field"><label>Tipo de vínculo</label><select id="f-vinculo">${vinculos.map(v=>`<option ${s.vinculo===v?'selected':''}>${v}</option>`).join('')}</select></div></div>
    <div class="field"><label>Especialidade / Serviços habilitados</label><input type="text" id="f-especialidade" maxlength="150" value="${escapeAttr(s.specialty||'')}" placeholder="Ex: Fisioterapia, Pilates"></div>
    <div class="field-row"><div class="field"><label>Conselho</label><input type="text" id="f-conselho" maxlength="30" value="${escapeAttr(s.council||'')}"></div><div class="field"><label>Número / UF</label><input type="text" id="f-registro" maxlength="30" value="${escapeAttr(s.councilNumber||'')}"></div></div>
    <div class="field"><label>PIX / Dados bancários</label><input type="text" id="f-pix" maxlength="150" value="${escapeAttr(s.pix||'')}"></div>
    <div class="field-row">
      <div class="field"><label>Telefone</label><input type="text" id="f-telefone" maxlength="20" value="${escapeAttr(s.phone||'')}" placeholder="(86) 90000-0000"></div>
      <div class="field"><label>Cor de identificação no CRM</label><input type="color" id="f-cor-profissional" value="${escapeAttr(corSegura(s.color, STAFF_COLORS[0]))}"></div>
    </div>
    ${id ? `<div class="field"><label><input type="checkbox" id="f-ativo" ${s.active!==false?'checked':''} ${eu?'disabled':''}> Acesso ao sistema ativo</label>
      <p class="password-hint">Desativar bloqueia o login na hora e mantém o histórico. Prefira desativar a excluir.</p></div>` : ''}
    <div class="field">
      <label>${id ? 'Nova senha de acesso (deixe em branco para manter a atual)' : 'Senha de acesso'}</label>
      <div style="display:flex;gap:8px;align-items:center">
        <input type="password" id="f-senha" maxlength="72" autocomplete="new-password" placeholder="Mínimo 8 caracteres">
        <button type="button" class="btn btn-ghost btn-icon" id="toggle-password-visibility" title="Mostrar senha">👁</button>
      </div>
      <div class="password-strength"><div class="password-strength-bar"><div class="password-strength-fill" id="password-strength-fill"></div></div><span class="password-strength-label" id="password-strength-label">—</span></div>
      <div class="password-hint">Obrigatório: ao menos 8 caracteres, 1 letra maiúscula, 1 minúscula e 1 número. Caracteres especiais deixam a senha mais forte.</div>
    </div>
    <div id="staff-erro" class="agenda-rule-error"></div>
  `;
  openModal({
    title: id ? 'Editar funcionário' : 'Novo funcionário',
    bodyHtml,
    onSave: podeEditar ? async ()=>{
      const erroBox = document.getElementById('staff-erro');
      const mostrarErro = (m)=>{ erroBox.textContent = m; erroBox.classList.add('active'); };
      const name = document.getElementById('f-nome').value.trim();
      if(!name){ fieldError('f-nome'); return; }
      const cpf = document.getElementById('f-cpf').value.replace(/\D/g,'');
      if(cpf.length!==11){ fieldError('f-cpf'); mostrarErro('Informe um CPF com 11 dígitos — ele é o login do funcionário.'); return; }
      const password=document.getElementById('f-senha').value;
      if(!id && !password){ fieldError('f-senha'); mostrarErro('Cadastre uma senha de acesso para o profissional.'); return; }
      if(password){
        const passErrors=validateStaffPassword(password);
        if(passErrors.length){ fieldError('f-senha'); mostrarErro(passErrors.join(' ')); return; }
      }
      const registro = {
        name, cpf, rg:document.getElementById('f-rg').value.trim(),
        role:document.getElementById('f-perfil').value,
        vinculo:document.getElementById('f-vinculo').value,
        specialty:document.getElementById('f-especialidade').value.trim(),
        council:document.getElementById('f-conselho').value.trim(),
        councilNumber:document.getElementById('f-registro').value.trim(),
        pix:document.getElementById('f-pix').value.trim(),
        phone:document.getElementById('f-telefone').value.trim(),
        color:corSegura(document.getElementById('f-cor-profissional').value),
        birth:document.getElementById('f-nascimento').value
      };
      if(id) registro.active = document.getElementById('f-ativo').checked;

      const r = await chamarFuncao('funcionarios', {
        acao: id ? 'atualizar' : 'criar', id, registro, senha: password || undefined
      });
      if(!r.ok){ mostrarErro(r.erro); return; }
      incorporarRegistro('staff', r.dados.funcionario);

      /* Foto: arquivo na pasta do funcionário e caminho gravado pela função
         do servidor (que também apaga a foto anterior). */
      const sid = r.dados.funcionario.id;
      const rf = await gravarFotoEditada(sid, async caminho => {
        const r2 = await chamarFuncao('funcionarios', {acao:'atualizar', id:sid, registro:{foto:caminho}});
        if(r2.ok) incorporarRegistro('staff', r2.dados.funcionario);
        return r2;
      });
      if(!rf.ok) alert('O cadastro foi salvo, mas a foto não: ' + rf.erro + ' Abra o cadastro e tente de novo.');
      closeModal(); renderFuncionarios(); renderCalendar();
    } : null,
    onDelete: id && !eu && hasPermission('funcionarios','excluir') ? async ()=>{
      const r = await chamarFuncao('funcionarios', {acao:'excluir', id});
      if(!r.ok){ alert(r.erro); return false; }
      removerRegistroLocal('staff', id);
      renderFuncionarios(); renderCalendar(); return true;
    } : null
  });
  document.getElementById('f-senha')?.addEventListener('input', updatePasswordStrength);
}

function openWhatsAppStaff(id){
 const s=DB.staff.find(x=>x.id===id);
 if(!s || !cleanPhone(s.phone)){alert('Profissional sem WhatsApp cadastrado.');return;}
 window.open(whatsappLink(s.phone, 'Olá '+s.name+', mensagem da clínica.'),'_blank','noopener');
}
async function deleteStaff(id){
  if(!confirm('Excluir este funcionário? O login dele será apagado. (Para só bloquear o acesso, edite e desmarque "Acesso ativo".)')) return;
  const r = await chamarFuncao('funcionarios', {acao:'excluir', id});
  if(!r.ok){ alert(r.erro); return; }
  removerRegistroLocal('staff', id);
  renderFuncionarios(); renderCalendar();
}

/* =========================================================
   SALAS
   ========================================================= */
function renderSalas(){
 const tb=document.getElementById('tbody-salas'); if(!tb) return;
 document.getElementById('empty-salas').style.display = DB.rooms.length===0 ? 'block':'none';
 document.getElementById('btn-nova-sala').style.display = hasPermission('salas','criar') ? '' : 'none';
 const podeEditar = hasPermission('salas','editar'), podeExcluir = hasPermission('salas','excluir');
 tb.innerHTML=DB.rooms.map(r=>`<tr><td><span class="swatch" style="background:${corSegura(r.color)}"></span></td><td>${escapeHtml(r.name)}</td><td>${escapeHtml(String(r.capacity||'—'))}</td><td>${escapeHtml(r.serviceType||'—')}</td><td class="row-actions">${podeEditar?`<button class="icon-btn" onclick="openRoomModal('${idJs(r.id)}')">${ICON_EDIT}</button>`:''}${podeExcluir?`<button class="icon-btn danger" onclick="deleteRoom('${idJs(r.id)}')">${ICON_TRASH}</button>`:''}</td></tr>`).join('');
}
document.getElementById('btn-nova-sala')?.addEventListener('click',()=>openRoomModal(null));
function openRoomModal(id){
 const r=id?DB.rooms.find(x=>x.id===id):{name:'',capacity:1,serviceType:'',color:'#1BAE8C'};
 if(!r) return;
 openModal({title:id?'Editar sala':'Nova sala',bodyHtml:`
 <div class="field"><label>Nome</label><input id="f-sala" maxlength="80" value="${escapeAttr(r.name)}"></div>
 <div class="field-row"><div class="field"><label>Capacidade</label><input type="number" min="1" max="100" id="f-capacidade" value="${normNum(r.capacity)||1}"></div>
 <div class="field"><label>Tipo de serviço</label><input id="f-tipo-servico-sala" maxlength="80" value="${escapeAttr(r.serviceType||'')}"></div></div>
 <div class="field"><label>Cor da sala</label><input type="color" id="f-cor-hex-sala" value="${escapeAttr(corSegura(r.color))}"></div>`,
 onSave:async ()=>{
  const nome = document.getElementById('f-sala').value.trim();
  if(!nome){ fieldError('f-sala'); return; }
  const rec={name:nome,capacity:parseInt(document.getElementById('f-capacidade').value,10)||1,serviceType:document.getElementById('f-tipo-servico-sala').value.trim(),color:corSegura(document.getElementById('f-cor-hex-sala').value)};
  if(id) Object.assign(DB.rooms.find(x=>x.id===id),rec); else DB.rooms.push({id:uid(),...rec});
  const res = await save('rooms'); if(!res.ok) return;
  closeModal();renderSalas();
 },
 onDelete:id && hasPermission('salas','excluir') ? async ()=>{
  if(DB.appointments.some(a=>a.roomId===id)){ alert('Esta sala possui agendamentos vinculados. Transfira ou exclua esses agendamentos antes de remover a sala.'); return false; }
  DB.rooms=DB.rooms.filter(r=>r.id!==id); await save('rooms'); renderSalas(); return true;
 } : null});
}
async function deleteRoom(id){
 if(DB.appointments.some(a=>a.roomId===id)){ alert('Esta sala possui agendamentos vinculados. Transfira ou exclua esses agendamentos antes de remover a sala.'); return; }
 if(confirm('Excluir esta sala?')){ DB.rooms=DB.rooms.filter(r=>r.id!==id); await save('rooms'); renderSalas(); }
}

/* =========================================================
   SERVIÇOS & PRODUTOS
   ========================================================= */
function renderServicos(){
  const filtro = document.getElementById('filtro-tipo-servico').value;
  const catalog = [...DB.services.filter(s=>!s.source), ...catalogoServicosAgenda().filter(s=>s.source==='pilates')];
  const list = catalog.filter(s=> filtro==='todos' || s.type===filtro);
  document.getElementById('empty-servicos').style.display = catalog.length===0 ? 'block':'none';
  document.getElementById('btn-novo-servico').style.display = hasPermission('servicos','criar') ? '' : 'none';
  const podeEditar = hasPermission('servicos','editar'), podeExcluir = hasPermission('servicos','excluir');
  const tbody = document.getElementById('tbody-servicos');
  tbody.innerHTML = list.map(s=>{
    const doPilates = s.source==='pilates';
    return `
    <tr>
      <td><strong>${escapeHtml(s.name)}</strong>${doPilates?' <span class="password-hint">(plano de Pilates)</span>':''}</td>
      <td><span class="pill ${s.type==='produto'?'produto':'servico'}">${s.type==='produto'?'Produto':'Serviço'}</span></td>
      <td>${s.type==='servico' ? normNum(s.duration)+' min' : '—'}</td>
      <td>${money(s.price)}</td>
      <td class="row-actions">${doPilates ? '' : `
        ${podeEditar?`<button class="icon-btn" onclick="openServiceModal('${idJs(s.id)}')" title="Editar">${ICON_EDIT}</button>`:''}
        ${podeExcluir?`<button class="icon-btn danger" onclick="deleteService('${idJs(s.id)}')" title="Excluir">${ICON_TRASH}</button>`:''}`}
      </td>
    </tr>`;}).join('');
}
document.getElementById('filtro-tipo-servico').addEventListener('change', renderServicos);
document.getElementById('btn-novo-servico').addEventListener('click', ()=>openServiceModal(null));

function openServiceModal(id){
  const s = id ? DB.services.find(x=>x.id===id) : {name:'',type:'servico',duration:60,price:0};
  if(!s) return;
  const bodyHtml = `
    <div class="field"><label>Nome</label><input type="text" id="f-nome" maxlength="120" value="${escapeAttr(s.name)}" placeholder="Ex: Fisioterapia Ortopédica"></div>
    <div class="field-row">
      <div class="field"><label>Tipo</label>
        <select id="f-tipo">
          <option value="servico" ${s.type==='servico'?'selected':''}>Serviço</option>
          <option value="produto" ${s.type==='produto'?'selected':''}>Produto</option>
        </select>
      </div>
      <div class="field" id="wrap-duracao"><label>Duração (min)</label><input type="number" id="f-duracao" min="5" step="5" value="${normNum(s.duration)||60}"></div>
    </div>
    <div class="field"><label>Preço (R$)</label><input type="number" id="f-preco" min="0" step="0.01" value="${normNum(s.price)}"></div>
  `;
  openModal({
    title: id ? 'Editar item' : 'Novo serviço/produto',
    bodyHtml,
    onSave: async ()=>{
      const name = document.getElementById('f-nome').value.trim();
      if(!name){ fieldError('f-nome'); return; }
      const type = document.getElementById('f-tipo').value;
      const duration = type==='servico' ? (parseInt(document.getElementById('f-duracao').value,10)||60) : null;
      const price = Math.max(0, parseFloat(document.getElementById('f-preco').value)||0);
      const rec = {name, type, duration, price};
      if(id){ Object.assign(DB.services.find(x=>x.id===id), rec); }
      else{ DB.services.push({id:uid(), ...rec}); }
      const r = await save('services'); if(!r.ok) return;
      closeModal(); renderServicos();
    },
    onDelete: id && hasPermission('servicos','excluir') ? async ()=>{
      if(DB.appointments.some(a=>a.serviceId===id)){ alert('Este serviço possui agendamentos vinculados. Altere ou exclua esses agendamentos antes de remover o serviço.'); return false; }
      DB.services = DB.services.filter(x=>x.id!==id); await save('services'); renderServicos(); return true;
    } : null
  });
  const toggleDur = ()=>{ document.getElementById('wrap-duracao').style.display = document.getElementById('f-tipo').value==='servico' ? 'block':'none'; };
  document.getElementById('f-tipo').addEventListener('change', toggleDur);
  toggleDur();
}
async function deleteService(id){
  if(DB.appointments.some(a=>a.serviceId===id)){ alert('Este serviço possui agendamentos vinculados. Altere ou exclua esses agendamentos antes de remover o serviço.'); return; }
  if(confirm('Excluir este item?')){
    DB.services = DB.services.filter(s=>s.id!==id);
    await save('services'); renderServicos();
  }
}

/* =========================================================
   FINANCEIRO
   ========================================================= */
function currentMonthValue(){
  const el = document.getElementById('financeiro-mes');
  if(!el.value) el.value = mesAtualISO();
  return el.value; // YYYY-MM
}
function renderFinanceiro(){
  const mes = currentMonthValue();
  const apptRevenue = DB.appointments.filter(a=> a.status==='concluido' && String(a.date||'').startsWith(mes))
    .map(a=>{
      const service = catalogoServicosAgenda().find(s=>s.id===a.serviceId);
      const client = DB.clients.find(c=>c.id===a.clientId);
      return { date:a.date, desc:(client?client.name:'Cliente removido')+' · '+(service?service.name:'Serviço removido'), cat:'Atendimento', tipo:'entrada', valor: service?normNum(service.price):0 };
    });
  const manualEntries = DB.ledger.filter(l=> String(l.date||'').startsWith(mes))
    .map(l=> ({date:l.date, desc:l.description, cat:String(l.id).startsWith(PREFIXO_LANC_CONTA)?'Conta baixada':'Manual', tipo:l.type, valor:valorNumero(l.value), id:l.id}));

  const all = [...apptRevenue, ...manualEntries].sort((a,b)=> String(a.date)<String(b.date)?1:-1);

  const totalAtend = apptRevenue.reduce((s,r)=>s+r.valor,0);
  const totalManual = manualEntries.reduce((s,r)=> s + (r.tipo==='entrada'? r.valor : -r.valor), 0);

  document.getElementById('fin-receita-atend').textContent = money(totalAtend);
  document.getElementById('fin-lancamentos').textContent = money(totalManual);
  document.getElementById('fin-total').textContent = money(totalAtend+totalManual);
  document.getElementById('fin-qtd').textContent = apptRevenue.length;
  /* Só o que ainda está em aberto: depois da baixa a conta vira caixa
     realizado, e somá-la aqui contaria o mesmo dinheiro duas vezes. */
  const noMes = (x)=> dataISO(x.date).startsWith(mes) && emAberto(x);
  const receber = (DB.receivables||[]).filter(noMes).reduce((s,x)=>s+valorNumero(x.value),0);
  const pagar = (DB.payables||[]).filter(noMes).reduce((s,x)=>s+valorNumero(x.value),0);
  document.getElementById('fin-receber').textContent = money(receber);
  document.getElementById('fin-pagar').textContent = money(pagar);
  document.getElementById('fin-pacotes').textContent = (DB.packages||[]).filter(x=>normNum(x.remaining)>0).length;
  document.getElementById('fin-caixa').textContent = money(totalAtend+totalManual+receber-pagar);
  document.getElementById('btn-novo-lancamento').style.display = hasPermission('financeiro','criar') ? '' : 'none';

  const podeExcluir = hasPermission('financeiro','excluir');
  document.getElementById('empty-financeiro').style.display = all.length===0 ? 'block':'none';
  document.getElementById('tbody-financeiro').innerHTML = all.map(r=>`
    <tr>
      <td>${formatDateBR(r.date)}</td>
      <td>${escapeHtml(r.desc)}</td>
      <td>${escapeHtml(r.cat)}</td>
      <td><span class="pill ${r.tipo==='entrada'?'concluido':'cancelado'}">${r.tipo==='entrada'?'Entrada':'Saída'}</span></td>
      <td>${r.tipo==='entrada'?'+':'−'} ${money(r.valor)}</td>
      <td class="row-actions">${r.id && podeExcluir && !String(r.id).startsWith(PREFIXO_LANC_CONTA) ? `<button class="icon-btn danger" onclick="deleteLedger('${idJs(r.id)}')" title="Excluir">${ICON_TRASH}</button>` : ''}</td>
    </tr>`).join('');
}
document.getElementById('financeiro-mes').addEventListener('change', ()=>{ renderFinanceiro(); renderContas(); });
document.getElementById('painel-mes').addEventListener('change', ()=>{
  renderPainel();
  if(abaPainelAtiva === 'consultas') renderConsultas();
});
document.getElementById('cons-dias-retorno').addEventListener('change', renderConsultas);
document.getElementById('btn-novo-lead').addEventListener('click', ()=> openLeadModal(null));
document.getElementById('btn-nova-receber').addEventListener('click', ()=> openContaModal('receber', null));
document.getElementById('btn-nova-pagar').addEventListener('click', ()=> openContaModal('pagar', null));
document.getElementById('btn-imprimir-painel').addEventListener('click', imprimirPainel);
document.getElementById('btn-novo-lancamento').addEventListener('click', ()=>{
  if(!hasPermission('financeiro','criar')){ alert('Seu perfil não pode lançar no financeiro.'); return; }
  const bodyHtml = `
    <div class="field"><label>Descrição</label><input type="text" id="f-desc" maxlength="200" placeholder="Ex: Compra de materiais"></div>
    <div class="field-row">
      <div class="field"><label>Tipo</label>
        <select id="f-tipo-lanc"><option value="entrada">Entrada</option><option value="saida">Saída</option></select>
      </div>
      <div class="field"><label>Valor (R$)</label><input type="number" id="f-valor" min="0" step="0.01" value="0"></div>
    </div>
    <div class="field"><label>Data</label><input type="date" id="f-data-lanc" value="${fmtDate(new Date())}"></div>
  `;
  openModal({
    title:'Novo lançamento',
    bodyHtml,
    onSave: async ()=>{
      const description = document.getElementById('f-desc').value.trim();
      if(!description){ fieldError('f-desc'); return; }
      const type = document.getElementById('f-tipo-lanc').value;
      const value = parseFloat(document.getElementById('f-valor').value)||0;
      if(value <= 0){ fieldError('f-valor'); return; }
      const date = document.getElementById('f-data-lanc').value || hojeISO();
      DB.ledger.push({id:uid(), description, type, value, date});
      const r = await save('ledger'); if(!r.ok) return;
      closeModal(); renderFinanceiro();
    }
  });
});
async function deleteLedger(id){
  if(!confirm('Excluir este lançamento?')) return;
  DB.ledger = DB.ledger.filter(l=>l.id!==id);
  await save('ledger'); renderFinanceiro();
}

/* =========================================================
   RC5 — PAINEL GERENCIAL E RELATÓRIOS
   ========================================================= */

const TOLERANCIA_INADIMPLENCIA = 7;

function expediente(){
  const c = CLINIC_SETTINGS || {};
  const hora = (v, padrao)=>{
    const m = String(v||'').match(/^(\d{1,2}):(\d{2})$/);
    if(!m) return padrao;
    const h = Number(m[1]), min = Number(m[2]);
    if(h > 23 || min > 59) return padrao;
    return String(h).padStart(2,'0') + ':' + m[2];
  };
  let inicio = hora(c.expedienteInicio, '07:00');
  let fim    = hora(c.expedienteFim,    '20:00');
  if(timeToMinutes(fim) <= timeToMinutes(inicio)){ inicio = '07:00'; fim = '20:00'; }

  let dias = Array.isArray(c.expedienteDias)
    ? c.expedienteDias.map(Number).filter(d=> Number.isInteger(d) && d>=0 && d<=6)
    : null;
  if(!dias || !dias.length) dias = [1,2,3,4,5,6];
  const iniMin = timeToMinutes(inicio), fimMin = timeToMinutes(fim);
  return {inicio, fim, dias: [...new Set(dias)].sort((a,b)=>a-b),
          iniMin, fimMin, minutosDia: fimMin - iniMin};
}

const NOMES_DIA_CURTO = ['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'];

function mesDeslocado(mes, n){
  const [y,m] = String(mes).split('-').map(Number);
  const d = new Date(y, (m-1) + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
}
function rotuloMes(mes){
  const [y,m] = String(mes).split('-').map(Number);
  return (MESES[m-1]||'').slice(0,3) + '/' + String(y).slice(2);
}
function rotuloMesLongo(mes){
  const [y,m] = String(mes).split('-').map(Number);
  return (MESES[m-1]||'') + ' de ' + y;
}
function diasDeExpediente(mes){
  const e = expediente();
  const [y,m] = String(mes).split('-').map(Number);
  if(!y || !m) return [];
  const ultimo = new Date(y, m, 0).getDate();
  const out = [];
  for(let d=1; d<=ultimo; d++){
    const dt = new Date(y, m-1, d);
    if(e.dias.includes(dt.getDay())) out.push(fmtDate(dt));
  }
  return out;
}

/* Soma os minutos ocupados fundindo sobreposições: duas marcações no mesmo
   horário ocupam a sala uma vez só (turma de Pilates). */
function dentroDaJanela(a, janela){
  const abre = timeToMinutes(a.start);
  if(!isFinite(abre)) return false;
  return Math.min(janela.fimMin, abre + normNum(a.duration)) > Math.max(janela.iniMin, abre);
}

function minutosOcupados(lista, janela){
  const porDia = {};
  (lista||[]).forEach(a=>{
    const abre  = timeToMinutes(a.start);
    if(!isFinite(abre)) return;
    const ini = Math.max(janela.iniMin, abre);
    const fim = Math.min(janela.fimMin, abre + normNum(a.duration));
    if(!(fim > ini)) return;
    (porDia[a.date] = porDia[a.date] || []).push([ini, fim]);
  });
  let total = 0;
  Object.keys(porDia).forEach(dia=>{
    const faixas = porDia[dia].sort((x,y)=> x[0]-y[0]);
    let ini = null, fim = null;
    faixas.forEach(([a,b])=>{
      if(ini === null){ ini = a; fim = b; return; }
      if(a <= fim){ fim = Math.max(fim, b); return; }
      total += fim - ini; ini = a; fim = b;
    });
    if(ini !== null) total += fim - ini;
  });
  return total;
}

function ehProfissional(s){
  return /profissional|fisio|terapeuta|instrutor/i.test(String(s && s.role || ''));
}

function ocupacaoDoMes(mes){
  const e = expediente();
  const dias = new Set(diasDeExpediente(mes));
  const disponivel = dias.size * e.minutosDia;

  const ags = (DB.appointments||[]).filter(a =>
    String(a.date||'').slice(0,7) === mes &&
    CLINIC_RULES.activeStatuses.includes(a.status) &&
    dias.has(a.date));

  const linha = (id, nome, itens)=>{
    const minutos = minutosOcupados(itens, e);
    return {id, nome: String(nome || 'Sem nome'), minutos, disponivel,
            atendimentos: itens.filter(a => dentroDaJanela(a, e)).length,
            taxa: disponivel ? Math.round(minutos / disponivel * 100) : 0};
  };
  const porTaxa = (a,b)=> b.taxa - a.taxa || String(a.nome).localeCompare(String(b.nome));

  const salas = (DB.rooms||[])
    .map(r => linha(r.id, r.name, ags.filter(a => String(a.roomId) === String(r.id))))
    .sort(porTaxa);

  const comAgenda = new Set(ags.map(a => String(a.staffId)));
  const profs = (DB.staff||[])
    .filter(s => s.active !== false && (ehProfissional(s) || comAgenda.has(String(s.id))))
    .map(s => linha(s.id, s.name, ags.filter(a => String(a.staffId) === String(s.id))))
    .sort(porTaxa);

  const base = salas.length ? salas : profs;
  const ocupadoTotal = base.reduce((s,x)=> s + x.minutos, 0);
  const dispTotal = disponivel * base.length;

  return {salas, profs, diasUteis: dias.size, janela: e, disponivel,
          geral: dispTotal ? Math.round(ocupadoTotal / dispTotal * 100) : 0};
}

function faturamentoDoMes(mes){
  const atendimentos = (DB.appointments||[])
    .filter(a => a.status === 'concluido' && String(a.date||'').slice(0,7) === mes)
    .reduce((s,a)=> s + normNum(catalogoServicosAgenda().find(x=> String(x.id) === String(a.serviceId))?.price), 0);
  const lanc = (DB.ledger||[]).filter(l => String(l.date||'').slice(0,7) === mes);
  const entradasManuais = lanc.filter(l => l.type === 'entrada').reduce((s,l)=> s + valorNumero(l.value), 0);
  const saidas          = lanc.filter(l => l.type !== 'entrada').reduce((s,l)=> s + valorNumero(l.value), 0);
  return {atendimentos, entradasManuais, entradas: atendimentos + entradasManuais,
          saidas, resultado: atendimentos + entradasManuais - saidas};
}

function serieFaturamento(mes, n){
  const out = [];
  for(let i = n-1; i >= 0; i--){
    const m = mesDeslocado(mes, -i);
    const f = faturamentoDoMes(m);
    out.push({mes:m, rotulo: rotuloMes(m), ...f});
  }
  return out;
}

const PAGOS = ['pago','recebido','quitado','cancelado','baixado'];

function inadimplencia(refISO){
  const hoje = refISO || hojeISO();
  const base = new Date(hoje + 'T12:00:00');
  const limite = fmtDate(addDays(base, -TOLERANCIA_INADIMPLENCIA));

  const itens = (DB.receivables||[]).filter(r=>{
    if(PAGOS.includes(String(r.status||'').toLowerCase())) return false;
    const d = dataISO(r.date);
    return !!d && d < limite;
  }).map(r=>{
    const d = new Date(dataISO(r.date) + 'T12:00:00');
    return {...r,
      valor: valorNumero(r.value),
      cliente: nomeCliente(r.clientId),
      diasAtraso: Math.round((base - d) / 86400000)};
  }).sort((a,b)=> b.diasAtraso - a.diasAtraso);

  return {itens, total: itens.reduce((s,x)=> s + x.valor, 0),
          quantidade: itens.length, tolerancia: TOLERANCIA_INADIMPLENCIA};
}

function indicadoresDoMes(mes){
  const ags = (DB.appointments||[]).filter(a =>
    String(a.date||'').slice(0,7) === mes && CLINIC_RULES.activeStatuses.includes(a.status));
  const cks = (DB.checkins||[]).filter(c => String(c.data||'').slice(0,7) === mes);

  const ativos = new Set();
  ags.forEach(a => ativos.add(String(a.clientId)));
  cks.forEach(c => ativos.add(String(c.clientId)));

  /* Aula realizada = presença registrada + atendimento de Pilates concluído
     sem check-in naquele dia (chave cliente+dia, não cliente+hora). */
  const presencas = cks.filter(c => c.situacao === 'presente').length;
  const diaComCheckin = new Set(cks.map(c => String(c.clientId) + '|' + String(c.data||'').slice(0,10)));
  const pilatesSemCheckin = ags.filter(a=>{
    if(a.status !== 'concluido') return false;
    const sv = catalogoServicosAgenda().find(x => String(x.id) === String(a.serviceId));
    if(!sv || String(sv.source||'') !== 'pilates') return false;
    return !diaComCheckin.has(String(a.clientId) + '|' + a.date);
  }).length;

  const fat = faturamentoDoMes(mes);
  const novos = (DB.clients||[]).filter(c => String(c.createdAt||'').slice(0,7) === mes).length;
  const oc = ocupacaoDoMes(mes);

  return {mes, pacientesAtivos: ativos.size, aulas: presencas + pilatesSemCheckin,
          faturamento: fat.entradas, despesas: fat.saidas, resultado: fat.resultado,
          novosClientes: novos, ocupacao: oc.geral, ocupacaoDetalhe: oc,
          atendimentos: ags.length,
          concluidos: ags.filter(a=>a.status==='concluido').length};
}

function variacao(atual, anterior){
  if(!anterior) return atual ? {pct:null, texto:'sem base de comparação', classe:''}
                             : {pct:null, texto:'sem movimento', classe:''};
  const pct = Math.round((atual - anterior) / anterior * 100);
  if(pct === 0) return {pct:0, texto:'estável vs. mês anterior', classe:''};
  return {pct, texto: (pct>0?'+':'−') + Math.abs(pct) + '% vs. mês anterior',
          classe: pct>0 ? 'sobe' : 'desce'};
}

function producaoPorProfissional(mes){
  const oc = ocupacaoDoMes(mes);
  const porId = new Map(oc.profs.map(p => [String(p.id), p]));
  const ags = (DB.appointments||[]).filter(a => String(a.date||'').slice(0,7) === mes);
  const cks = (DB.checkins||[]).filter(c => String(c.data||'').slice(0,7) === mes);

  const ids = new Set(porId.keys());
  ags.forEach(a => { if(a.staffId) ids.add(String(a.staffId)); });
  cks.forEach(c => { if(c.staffId) ids.add(String(c.staffId)); });

  return [...ids].map(id=>{
    const s = (DB.staff||[]).find(x => String(x.id) === id);
    const p = porId.get(id);
    const meus = ags.filter(a => String(a.staffId) === id);
    const concluidos = meus.filter(a => a.status === 'concluido');
    const receita = concluidos.reduce((acc,a)=> acc + normNum(catalogoServicosAgenda().find(x => String(x.id) === String(a.serviceId))?.price), 0);
    return {
      id,
      nome:       String(s ? s.name : (p ? p.nome : 'Profissional removido')),
      agendados:  meus.length,
      concluidos: concluidos.length,
      cancelados: meus.filter(a => a.status === 'cancelado').length,
      aulas:      cks.filter(c => String(c.staffId) === id && c.situacao === 'presente').length,
      horas:      p ? p.minutos / 60 : 0,
      taxa:       p ? p.taxa : null,
      receita
    };
  }).sort((a,b)=> b.receita - a.receita || b.concluidos - a.concluidos
                  || String(a.nome).localeCompare(String(b.nome)));
}

/* ---------- desenho do painel ---------- */
function painelMes(){
  const el = document.getElementById('painel-mes');
  if(!el) return mesAtualISO();
  if(!el.value) el.value = mesAtualISO();
  return el.value;
}

function htmlKpi(rotulo, valor, nota, classe){
  return `<div class="kpi${classe && classe.indexOf('alerta')>=0 ? ' em-alerta' : ''}">
    <div class="rot">${escapeHtml(rotulo)}</div>
    <div class="num">${escapeHtml(String(valor))}</div>
    <div class="var ${escapeAttr((classe||'').replace('alerta','').trim())}">${escapeHtml(nota||'')}</div>
  </div>`;
}

function htmlBarras(linhas, vazio){
  if(!linhas.length) return `<div class="vazio-sec">${escapeHtml(vazio)}</div>`;
  return '<div class="barras">' + linhas.map(l=>{
    const larg = Math.max(0, Math.min(100, l.taxa));
    const horas = (l.minutos/60);
    return `<div class="barra-linha" title="${escapeAttr(l.nome)} — ${l.atendimentos} marcaç${l.atendimentos===1?'ão':'ões'}, ${horas.toFixed(1)}h de ${(l.disponivel/60).toFixed(0)}h disponíveis">
      <span class="barra-rot">${escapeHtml(l.nome)}</span>
      <span class="barra-val">${l.taxa}%</span>
      <div class="barra-trilho">
        <div class="barra-preenche${larg>=99?' cheio':''}" style="width:${larg}%"></div>
      </div>
      <span class="barra-sub">${horas.toFixed(1)}h ocupadas · ${l.atendimentos} marcaç${l.atendimentos===1?'ão':'ões'}</span>
    </div>`;
  }).join('') + '</div>';
}

let SERIE_PAINEL = [];

function passoBonito(bruto, divisoes){
  const alvo = Math.max(bruto, 1) / Math.max(1, divisoes);
  const mag = Math.pow(10, Math.floor(Math.log10(alvo)));
  const r = alvo / mag;
  const m = [1, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10].find(v => r <= v) || 10;
  return m * mag;
}

function moedaCurta(v, passo, teto){
  const n = Math.abs(normNum(v));
  const p = Math.abs(normNum(passo)) || n || 1;
  const topo = Math.abs(normNum(teto)) || Math.max(n, p);
  if(topo >= 1000000) return 'R$ ' + (n/1000000).toFixed(p % 1000000 ? 1 : 0).replace('.', ',') + ' mi';
  if(topo >= 1000)    return 'R$ ' + (n/1000).toFixed(p % 1000 ? 1 : 0).replace('.', ',') + ' mil';
  return money(n);
}

function graficoFaturamento(serie){
  if(serie.length < 2) return '<div class="vazio-sec">São necessários ao menos dois meses de histórico.</div>';
  const L = 600, A = 210, pe = 2, pd = 2, pt = 10, pb = 6;
  const maior = Math.max(...serie.map(p=>p.entradas), 0);
  const passo = Math.max(100, passoBonito(maior, 4));
  const teto = Math.max(passo, Math.ceil(maior / passo) * passo);

  const x = i => pe + i * ((L - pe - pd) / (serie.length - 1));
  const y = v => pt + (1 - (teto ? v/teto : 0)) * (A - pt - pb);
  const base = A - pb;

  const linha = serie.map((p,i)=> (i?'L':'M') + x(i).toFixed(1) + ' ' + y(p.entradas).toFixed(1)).join(' ');
  const area = `M${x(0).toFixed(1)} ${base.toFixed(1)} ` +
    serie.map((p,i)=> 'L' + x(i).toFixed(1) + ' ' + y(p.entradas).toFixed(1)).join(' ') +
    ` L${x(serie.length-1).toFixed(1)} ${base.toFixed(1)} Z`;

  const marcas = [];
  for(let v = teto; v > 0; v -= passo) marcas.push(v);
  marcas.push(0);

  const largura = (L - pe - pd) / (serie.length - 1);
  const ultimo = serie[serie.length-1];

  return `<div class="grafico-linha" id="graf-faturamento">
    <div class="gl-corpo">
      <div class="gl-y">
        ${marcas.map(v=>`<span style="top:${(y(v)/A*100).toFixed(2)}%">${escapeHtml(v ? moedaCurta(v, passo, teto) : '0')}</span>`).join('')}
      </div>
      <div class="gl-plot">
        <svg viewBox="0 0 ${L} ${A}" preserveAspectRatio="none" role="img"
             aria-label="Faturamento mensal dos últimos ${serie.length} meses, de ${escapeAttr(serie[0].rotulo)} a ${escapeAttr(ultimo.rotulo)}">
          ${marcas.map(v=>`<line class="${v?'gl-grade':'gl-eixo'}" x1="${pe}" x2="${L-pd}"
              y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/>`).join('')}
          <path d="${area}" class="gl-area"/>
          <path d="${linha}" class="gl-linha" vector-effect="non-scaling-stroke"/>
          ${serie.map((p,i)=>`<circle class="gl-ponto" data-i="${i}" cx="${x(i).toFixed(1)}" cy="${y(p.entradas).toFixed(1)}" r="4"/>`).join('')}
          ${serie.map((p,i)=>`<rect class="gl-faixa" data-i="${i}"
              x="${(x(i) - largura/2).toFixed(1)}" y="0"
              width="${largura.toFixed(1)}" height="${A}"></rect>`).join('')}
        </svg>
        <div class="gl-eixos">
          ${serie.map(p=>`<span>${escapeHtml(p.rotulo)}</span>`).join('')}
        </div>
      </div>
    </div>
    <div class="gl-fim">último mês: <b>${escapeHtml(money(ultimo.entradas))}</b> · toque ou passe o mouse em um mês para ver o valor</div>
    <div class="gl-dica" id="gl-dica" role="status"></div>
  </div>`;
}

function ligarHoverGrafico(){
  const caixa = document.getElementById('graf-faturamento');
  const dica  = document.getElementById('gl-dica');
  if(!caixa || !dica) return;
  const faixas = caixa.querySelectorAll('.gl-faixa');
  const pontos = caixa.querySelectorAll('.gl-ponto');

  const mostrar = (i, ev)=>{
    const p = SERIE_PAINEL[i];
    if(!p) return;
    dica.innerHTML = `<b>${escapeHtml(money(p.entradas))}</b>
      ${escapeHtml(rotuloMesLongo(p.mes))}<br>
      <small>despesas ${escapeHtml(money(p.saidas))} · resultado ${escapeHtml(money(p.resultado))}</small>`;
    const r = caixa.getBoundingClientRect();
    dica.style.left = Math.max(70, Math.min(r.width - 70, ev.clientX - r.left)) + 'px';
    dica.style.top  = Math.max(46, ev.clientY - r.top - 10) + 'px';
    dica.classList.add('ativa');
    pontos.forEach(c => c.classList.toggle('ativo', c.dataset.i === String(i)));
  };
  const esconder = ()=>{
    dica.classList.remove('ativa');
    pontos.forEach(c => c.classList.remove('ativo'));
  };

  faixas.forEach(f=>{
    f.addEventListener('mousemove', ev => mostrar(Number(f.dataset.i), ev));
    f.addEventListener('mouseleave', esconder);
    const toque = ev => {
      const t = ev.touches && ev.touches[0];
      if(t) mostrar(Number(f.dataset.i), t);
    };
    f.addEventListener('touchstart', toque, {passive:true});
    f.addEventListener('touchmove',  toque, {passive:true});
    f.addEventListener('touchend', esconder);
  });
  caixa.addEventListener('mouseleave', esconder);
}

function renderPainel(){
  const mes = painelMes();
  const ind = indicadoresDoMes(mes);
  const ant = indicadoresDoMes(mesDeslocado(mes, -1));
  const inad = inadimplencia();
  const oc = ind.ocupacaoDetalhe;

  const vAtivos = variacao(ind.pacientesAtivos, ant.pacientesAtivos);
  const vAulas  = variacao(ind.aulas, ant.aulas);
  const vFat    = variacao(ind.faturamento, ant.faturamento);
  const vNovos  = variacao(ind.novosClientes, ant.novosClientes);
  const vOcup   = ant.ocupacao ? {texto:(ind.ocupacao - ant.ocupacao >= 0 ? '+' : '−') +
                                   Math.abs(ind.ocupacao - ant.ocupacao) + ' p.p. vs. mês anterior',
                                  classe: ind.ocupacao >= ant.ocupacao ? 'sobe' : 'desce'}
                               : {texto:'sem base de comparação', classe:''};

  const kpis = document.getElementById('painel-kpis');
  if(kpis) kpis.innerHTML =
      htmlKpi('Pacientes ativos', ind.pacientesAtivos, vAtivos.texto, vAtivos.classe)
    + htmlKpi('Aulas realizadas', ind.aulas, vAulas.texto, vAulas.classe)
    + htmlKpi('Faturamento', money(ind.faturamento), vFat.texto, vFat.classe)
    + htmlKpi('Inadimplência', money(inad.total),
              inad.quantidade
                ? `${inad.quantidade} título${inad.quantidade>1?'s':''} · posição de hoje`
                : 'nada vencido há mais de ' + TOLERANCIA_INADIMPLENCIA + ' dias',
              inad.quantidade ? 'alerta' : '')
    + htmlKpi('Novos clientes', ind.novosClientes, vNovos.texto, vNovos.classe)
    + htmlKpi('Taxa de ocupação', ind.ocupacao + '%', vOcup.texto, vOcup.classe);

  const e = oc.janela;
  const legenda = document.getElementById('painel-ocupacao-base');
  if(legenda) legenda.textContent =
    `Base: ${oc.diasUteis} dia${oc.diasUteis===1?'':'s'} de expediente em ${rotuloMesLongo(mes)}, ` +
    `${e.inicio}–${e.fim} (${e.dias.map(d=>NOMES_DIA_CURTO[d]).join(', ')}). ` +
    `Marcações canceladas não contam; horários sobrepostos contam uma vez.`;

  const bSalas = document.getElementById('painel-ocup-salas');
  const bProfs = document.getElementById('painel-ocup-profs');
  if(bSalas) bSalas.innerHTML = htmlBarras(oc.salas, 'Nenhuma sala cadastrada.');
  if(bProfs) bProfs.innerHTML = htmlBarras(oc.profs, 'Nenhum profissional com agenda neste mês.');

  SERIE_PAINEL = serieFaturamento(mes, 6);
  const graf = document.getElementById('painel-tendencia');
  if(graf){ graf.innerHTML = graficoFaturamento(SERIE_PAINEL); ligarHoverGrafico(); }

  const prod = producaoPorProfissional(mes);
  const tProd = document.getElementById('painel-producao');
  if(tProd) tProd.innerHTML = !prod.length
    ? '<div class="vazio-sec">Nenhum profissional com movimento neste mês.</div>'
    : `<table class="rel-tabela">
        <thead><tr>
          <th>Profissional</th><th>Agendados</th><th>Concluídos</th>
          <th>Cancelados</th><th>Aulas</th><th>Horas</th><th>Ocupação</th><th>Receita</th>
        </tr></thead>
        <tbody>${prod.map(p=>`
          <tr>
            <td>${escapeHtml(p.nome)}</td>
            <td>${p.agendados}</td>
            <td>${p.concluidos}</td>
            <td>${p.cancelados}</td>
            <td>${p.aulas}</td>
            <td>${p.horas.toFixed(1)}h</td>
            <td>${p.taxa === null ? '—' : p.taxa + '%'}</td>
            <td>${escapeHtml(money(p.receita))}</td>
          </tr>`).join('')}
        </tbody>
        <tfoot><tr>
          <td>Total</td>
          <td>${prod.reduce((s,p)=>s+p.agendados,0)}</td>
          <td>${prod.reduce((s,p)=>s+p.concluidos,0)}</td>
          <td>${prod.reduce((s,p)=>s+p.cancelados,0)}</td>
          <td>${prod.reduce((s,p)=>s+p.aulas,0)}</td>
          <td>${prod.reduce((s,p)=>s+p.horas,0).toFixed(1)}h</td>
          <td>—</td>
          <td>${escapeHtml(money(prod.reduce((s,p)=>s+p.receita,0)))}</td>
        </tr></tfoot>
      </table>`;

  const tFin = document.getElementById('painel-financeiro');
  if(tFin) tFin.innerHTML = `
    <table class="rel-tabela">
      <thead><tr><th>Mês</th><th>Atendimentos</th><th>Entradas manuais</th><th>Receita</th><th>Despesas</th><th>Resultado</th></tr></thead>
      <tbody>${SERIE_PAINEL.slice().reverse().map(p=>`
        <tr${p.mes===mes?' class="destaque"':''}>
          <td>${escapeHtml(rotuloMesLongo(p.mes))}</td>
          <td>${escapeHtml(money(p.atendimentos))}</td>
          <td>${escapeHtml(money(p.entradasManuais))}</td>
          <td>${escapeHtml(money(p.entradas))}</td>
          <td>${escapeHtml(money(p.saidas))}</td>
          <td class="${p.resultado < 0 ? 'neg' : ''}">${escapeHtml(money(p.resultado))}</td>
        </tr>`).join('')}
      </tbody>
    </table>`;

  const tInad = document.getElementById('painel-inadimplencia');
  if(tInad) tInad.innerHTML = !inad.itens.length
    ? `<div class="vazio-sec">Nenhum recebimento vencido há mais de ${TOLERANCIA_INADIMPLENCIA} dias.</div>`
    : `<table class="rel-tabela">
        <thead><tr><th>Cliente</th><th>Descrição</th><th>Vencimento</th><th>Atraso</th><th>Valor</th></tr></thead>
        <tbody>${inad.itens.map(r=>`
          <tr>
            <td>${escapeHtml(r.cliente)}</td>
            <td>${escapeHtml(r.description||'—')}</td>
            <td>${escapeHtml(formatDateBR(dataISO(r.date)))}</td>
            <td>${r.diasAtraso} dias</td>
            <td>${escapeHtml(money(r.valor))}</td>
          </tr>`).join('')}
      </tbody></table>`;

  const per = document.getElementById('painel-periodo-rotulo');
  if(per) per.textContent = rotuloMesLongo(mes);
  document.querySelectorAll('.rot-tolerancia')
    .forEach(el => { el.textContent = TOLERANCIA_INADIMPLENCIA; });
}

function imprimirPainel(){
  document.body.classList.add('print-painel');
  const limpar = ()=>{
    document.body.classList.remove('print-painel');
    window.removeEventListener('afterprint', limpar);
    clearTimeout(rede);
  };
  const rede = setTimeout(()=>{ document.body.classList.remove('print-painel'); }, 120000);
  window.addEventListener('afterprint', limpar);
  window.print();
}

/* =========================================================
   RC6 — FUNIL COMERCIAL E CONTAS A RECEBER / A PAGAR
   ========================================================= */

const ETAPAS_FUNIL = [
  {chave:'novo_contato',        rotulo:'Novo contato',        dica:'Chegou, ainda não foi qualificado'},
  {chave:'avaliacao_marcada',   rotulo:'Avaliação marcada',   dica:'Tem data na agenda'},
  {chave:'avaliacao_realizada', rotulo:'Avaliação realizada', dica:'Já veio à clínica'},
  {chave:'plano_apresentado',   rotulo:'Plano apresentado',   dica:'Recebeu proposta e valor'},
  {chave:'cliente_ativo',       rotulo:'Cliente ativo',       dica:'Fechou e está em atendimento'}
];
const ETAPA_PERDIDO = 'perdido';

const ORIGENS_PADRAO = ['Indicação','Instagram','Tráfego pago','Convênio',
                        'Google','Passando na rua','Evento','Outro'];

const MOTIVOS_PERDA = ['Preço','Distância','Horário','Foi para concorrente',
                       'Sem resposta','Desistiu do tratamento','Outro'];

function indiceEtapa(chave){
  return ETAPAS_FUNIL.findIndex(e => e.chave === String(chave));
}

/* Valor digitado à mão na planilha antiga ("Novo contato") não casa com
   chave nenhuma; sem normalizar, o contato some do quadro. */
function etapaDoLead(l){
  const bruta = String(l && l.etapa || '').trim();
  if(bruta === ETAPA_PERDIDO) return ETAPA_PERDIDO;
  if(indiceEtapa(bruta) >= 0) return bruta;
  const porRotulo = ETAPAS_FUNIL.find(e => e.rotulo.toLowerCase() === bruta.toLowerCase());
  return porRotulo ? porRotulo.chave : 'novo_contato';
}

/* "1.500,00" e "1500,00" vindos de planilha viram número de verdade. */
function valorNumero(v){
  if(typeof v === 'number') return isFinite(v) ? v : 0;
  let t = String(v == null ? '' : v).trim().replace(/[R$\s]/g, '');
  if(!t) return 0;
  if(t.indexOf(',') >= 0) t = t.replace(/\./g, '').replace(',', '.');
  const n = Number(t);
  return isFinite(n) ? n : 0;
}

function dataISO(v){
  const m = String(v == null ? '' : v).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if(!m) return '';
  return m[1] + '-' + m[2].padStart(2,'0') + '-' + m[3].padStart(2,'0');
}

function catalogoOrigens(){
  const set = new Set(ORIGENS_PADRAO);
  (DB.leads||[]).forEach(l => { const o = String(l.origem||'').trim(); if(o) set.add(o); });
  (DB.clients||[]).forEach(c => { const o = String(c.origin||'').trim(); if(o) set.add(o); });
  return [...set];
}

function origemDe(x){
  const o = String((x && (x.origem !== undefined ? x.origem : x.origin)) || '').trim();
  return o || 'Não informada';
}

function leadsDaEtapa(chave){
  return (DB.leads||[])
    .filter(l => etapaDoLead(l) === String(chave))
    .sort((a,b)=> String(b.etapaEm||b.criadoEm||'').localeCompare(String(a.etapaEm||a.criadoEm||'')));
}

function diasNaEtapa(lead, refISO){
  const d = String(lead && (lead.etapaEm || lead.criadoEm) || '').slice(0,10);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const base = new Date((refISO || hojeISO()) + 'T12:00:00');
  return Math.max(0, Math.round((base - new Date(d + 'T12:00:00')) / 86400000));
}

function conversaoPorOrigem(){
  const porOrigem = Object.create(null);
  (DB.leads||[]).forEach(l=>{
    const o = origemDe(l);
    const r = porOrigem[o] || (porOrigem[o] = {origem:o, total:0, ativos:0, perdidos:0,
                                               andamento:0, valor:0});
    r.total++;
    const et = etapaDoLead(l);
    if(et === 'cliente_ativo')      r.ativos++;
    else if(et === ETAPA_PERDIDO)   r.perdidos++;
    else                            r.andamento++;
    if(et !== ETAPA_PERDIDO) r.valor += valorNumero(l.valorEstimado);
  });
  return Object.keys(porOrigem).map(k => porOrigem[k]).map(r=>({
    ...r,
    decididos: r.ativos + r.perdidos,
    taxa: (r.ativos + r.perdidos) ? Math.round(r.ativos / (r.ativos + r.perdidos) * 100) : null
  })).sort((a,b)=> b.total - a.total || String(a.origem).localeCompare(String(b.origem)));
}

function clientesPorOrigem(){
  const porOrigem = Object.create(null);
  (DB.clients||[]).forEach(c=>{
    const o = origemDe(c);
    porOrigem[o] = (porOrigem[o] || 0) + 1;
  });
  const total = (DB.clients||[]).length;
  return Object.keys(porOrigem)
    .map(origem=> ({origem, qtd: porOrigem[origem],
                    parte: total ? Math.round(porOrigem[origem]/total*100) : 0}))
    .sort((a,b)=> b.qtd - a.qtd || String(a.origem).localeCompare(String(b.origem)));
}

function resumoFunil(){
  const etapas = ETAPAS_FUNIL.map(e=>{
    const itens = leadsDaEtapa(e.chave);
    return {
    ...e,
    quantidade: itens.length,
    valor: itens.reduce((s,l)=> s + valorNumero(l.valorEstimado), 0)
  };});
  const perdidos = leadsDaEtapa(ETAPA_PERDIDO).length;
  const ativos = etapas[etapas.length-1].quantidade;
  const decididos = ativos + perdidos;
  return {etapas, perdidos, ativos, decididos,
          emAndamento: etapas.slice(0,-1).reduce((s,e)=> s + e.quantidade, 0),
          taxa: decididos ? Math.round(ativos / decididos * 100) : null,
          valorAberto: etapas.slice(0,-1).reduce((s,e)=> s + e.valor, 0)};
}

function novoLead(dados){
  const hoje = hojeISO();
  return {
    id: uid(),
    nome: String(dados.nome||'').trim(),
    telefone: String(dados.telefone||'').trim(),
    email: String(dados.email||'').trim(),
    origem: String(dados.origem||'').trim(),
    etapa: dados.etapa || 'novo_contato',
    responsavelId: dados.responsavelId || '',
    valorEstimado: valorNumero(dados.valorEstimado),
    clientId: dados.clientId || '',
    observacoes: String(dados.observacoes||'').trim(),
    motivoPerda: '',
    criadoEm: hoje, etapaEm: hoje, atualizadoEm: hoje
  };
}

async function moverLead(id, etapa){
  if(!hasPermission('comercial','editar')){ alert('Seu perfil não pode mover contatos do funil.'); return null; }
  const l = (DB.leads||[]).find(x => String(x.id) === String(id));
  if(!l) return null;
  if(String(l.etapa) === String(etapa)) return l;
  l.etapa = etapa;
  l.etapaEm = hojeISO();
  l.atualizadoEm = hojeISO();
  if(etapa !== ETAPA_PERDIDO) l.motivoPerda = '';
  const r = await save('leads');
  renderComercial();
  return r.ok ? l : null;
}

async function avancarLead(id, passo){
  const l = (DB.leads||[]).find(x => String(x.id) === String(id));
  if(!l) return;
  const i = indiceEtapa(etapaDoLead(l));
  const alvo = i < 0 ? 0 : Math.max(0, Math.min(ETAPAS_FUNIL.length-1, i + passo));
  const movido = await moverLead(id, ETAPAS_FUNIL[alvo].chave);
  if(movido && movido.etapa === 'cliente_ativo' && !movido.clientId) openConverterLeadModal(id);
}

function openConverterLeadModal(id){
  const l = (DB.leads||[]).find(x => String(x.id) === String(id));
  if(!l) return;
  if(!hasPermission('clientes','criar')){
    alert('Contato marcado como cliente ativo. A ficha precisa ser criada por quem tem acesso a Clientes.');
    return;
  }
  openModal({
    title: 'Criar ficha de cliente',
    saveLabel: 'Criar ficha',
    bodyHtml: `
      <p class="password-hint" style="margin-top:0">
        <b>${escapeHtml(l.nome||'Contato')}</b> chegou a cliente ativo. Criar a ficha agora
        leva junto o telefone, o e-mail e a origem já preenchidos no funil.
      </p>
      <div class="field"><label>Nome</label><input id="cv-nome" maxlength="150" value="${escapeAttr(l.nome||'')}"></div>
      <div class="field-row">
        <div class="field"><label>Telefone</label><input id="cv-fone" maxlength="20" value="${escapeAttr(l.telefone||'')}"></div>
        <div class="field"><label>E-mail</label><input id="cv-email" maxlength="120" value="${escapeAttr(l.email||'')}"></div>
      </div>
      <p class="password-hint">
        Você pode completar CPF, endereço e avaliação depois, na tela de Clientes.
      </p>`,
    onSave: async ()=>{
      const nome = document.getElementById('cv-nome').value.trim();
      if(!nome){ fieldError('cv-nome'); return; }
      const cliente = {
        id: uid(), name: nome,
        phone: document.getElementById('cv-fone').value.trim(),
        email: document.getElementById('cv-email').value.trim(),
        origin: l.origem || '', createdAt: hojeISO(),
        notes: 'Veio do funil comercial.'
      };
      DB.clients.push(cliente);
      const r = await save('clients'); if(!r.ok) return;
      l.clientId = cliente.id;
      l.atualizadoEm = hojeISO();
      await save('leads');
      closeModal();
      renderComercial();
    }
  });
}

function openLeadModal(id){
  const novo = !id;
  const l = novo ? novoLead({}) : (DB.leads||[]).find(x => String(x.id) === String(id));
  if(!l) return;
  if(novo && !hasPermission('comercial','criar')){ alert('Seu perfil não pode criar contatos.'); return; }
  const podeEditar = hasPermission('comercial','editar');

  const origens = catalogoOrigens();
  const profs = (DB.staff||[]).filter(s => s.active !== false);
  const etapaAtual = etapaDoLead(l);
  const perdido = etapaAtual === ETAPA_PERDIDO;
  const cliente = l.clientId ? DB.clients.find(c => String(c.id) === String(l.clientId)) : null;

  openModal({
    title: novo ? 'Novo contato' : 'Contato do funil',
    saveLabel: novo ? 'Adicionar ao funil' : 'Salvar',
    bodyHtml: `
      <div class="field"><label>Nome *</label><input id="ld-nome" maxlength="150" value="${escapeAttr(l.nome||'')}" placeholder="Como a pessoa se apresentou"></div>
      <div class="field-row">
        <div class="field"><label>Telefone</label><input id="ld-fone" maxlength="20" value="${escapeAttr(l.telefone||'')}" placeholder="(86) 99999-0000"></div>
        <div class="field"><label>E-mail</label><input id="ld-email" maxlength="120" value="${escapeAttr(l.email||'')}"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>Origem</label>
          <input id="ld-origem" list="lista-origens" maxlength="60" value="${escapeAttr(l.origem||'')}" placeholder="De onde veio">
          <datalist id="lista-origens">${origens.map(o=>`<option value="${escapeAttr(o)}"></option>`).join('')}</datalist>
        </div>
        <div class="field"><label>Etapa</label>
          <select id="ld-etapa">
            ${ETAPAS_FUNIL.map(e=>`<option value="${e.chave}"${etapaAtual===e.chave?' selected':''}>${escapeHtml(e.rotulo)}</option>`).join('')}
            <option value="${ETAPA_PERDIDO}"${perdido?' selected':''}>Perdido</option>
          </select>
        </div>
      </div>
      <div class="field-row">
        <div class="field"><label>Responsável</label>
          <select id="ld-resp">
            <option value="">Ninguém definido</option>
            ${profs.map(s=>`<option value="${escapeAttr(s.id)}"${String(l.responsavelId)===String(s.id)?' selected':''}>${escapeHtml(s.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>Valor estimado (R$)</label>
          <input type="number" id="ld-valor" min="0" step="0.01" value="${valorNumero(l.valorEstimado)}">
        </div>
      </div>
      <div class="field" id="ld-campo-motivo" style="display:${perdido?'block':'none'}">
        <label>Motivo da perda</label>
        <input id="ld-motivo" list="lista-motivos" maxlength="120" value="${escapeAttr(l.motivoPerda||'')}">
        <datalist id="lista-motivos">${MOTIVOS_PERDA.map(m=>`<option value="${escapeAttr(m)}"></option>`).join('')}</datalist>
      </div>
      <div class="field"><label>Observações</label><textarea id="ld-obs" rows="3" maxlength="2000">${escapeHtml(l.observacoes||'')}</textarea></div>
      ${cliente ? `<p class="password-hint">Já tem ficha de cliente: <b>${escapeHtml(cliente.name)}</b>.</p>` : ''}
      ${!novo && !cliente && etapaAtual==='cliente_ativo'
        ? `<button type="button" class="btn btn-ghost" style="width:100%" onclick="closeModal(); openConverterLeadModal('${idJs(l.id)}')">Criar ficha de cliente</button>` : ''}
    `,
    onSave: (novo || podeEditar) ? async ()=>{
      const nome = document.getElementById('ld-nome').value.trim();
      if(!nome){ fieldError('ld-nome'); return; }
      const etapaNova = document.getElementById('ld-etapa').value;
      const etapaMudou = etapaDoLead(l) !== String(etapaNova);

      l.nome = nome;
      l.telefone = document.getElementById('ld-fone').value.trim();
      l.email = document.getElementById('ld-email').value.trim();
      l.origem = document.getElementById('ld-origem').value.trim();
      l.responsavelId = document.getElementById('ld-resp').value;
      l.valorEstimado = valorNumero(document.getElementById('ld-valor').value);
      l.observacoes = document.getElementById('ld-obs').value.trim();
      l.etapa = etapaNova;
      l.motivoPerda = etapaNova === ETAPA_PERDIDO
        ? (document.getElementById('ld-motivo').value.trim()) : '';
      if(etapaMudou || !l.etapaEm) l.etapaEm = hojeISO();
      l.atualizadoEm = hojeISO();

      if(novo) DB.leads.push(l);
      const r = await save('leads'); if(!r.ok){ renderComercial(); return; }
      closeModal();
      renderComercial();
      if(l.etapa === 'cliente_ativo' && !l.clientId) openConverterLeadModal(l.id);
    } : null,
    onDelete: novo || !hasPermission('comercial','excluir') ? null : async ()=>{
      DB.leads = DB.leads.filter(x => String(x.id) !== String(l.id));
      await save('leads');
      closeModal();
      renderComercial();
    }
  });

  const sel = document.getElementById('ld-etapa');
  if(sel) sel.addEventListener('change', ()=>{
    const campo = document.getElementById('ld-campo-motivo');
    if(campo) campo.style.display = sel.value === ETAPA_PERDIDO ? 'block' : 'none';
  });
}

let LEAD_ARRASTANDO = null;

function arrastarLead(ev, id){
  LEAD_ARRASTANDO = String(id);
  if(ev && ev.dataTransfer){
    ev.dataTransfer.effectAllowed = 'move';
    try{ ev.dataTransfer.setData('text/plain', String(id)); }catch(e){}
  }
}
function soltarEm(ev, etapa){
  if(ev){ ev.preventDefault(); }
  const id = LEAD_ARRASTANDO ||
    (ev && ev.dataTransfer ? ev.dataTransfer.getData('text/plain') : '');
  LEAD_ARRASTANDO = null;
  document.querySelectorAll('.funil-coluna').forEach(c=> c.classList.remove('alvo'));
  if(!id) return;
  avancarParaEtapa(id, etapa);
}
async function avancarParaEtapa(id, etapa){
  const l = await moverLead(id, etapa);
  if(l && l.etapa === 'cliente_ativo' && !l.clientId) openConverterLeadModal(id);
}
function sobreColuna(ev, el){
  if(ev){ ev.preventDefault(); if(ev.dataTransfer) ev.dataTransfer.dropEffect = 'move'; }
  if(el) el.classList.add('alvo');
}
function saiuDaColuna(el){ if(el) el.classList.remove('alvo'); }

function htmlCartaoLead(l){
  const dias = diasNaEtapa(l);
  const resp = (DB.staff||[]).find(s => String(s.id) === String(l.responsavelId));
  const etapa = etapaDoLead(l);
  const i = indiceEtapa(etapa);
  const perdido = etapa === ETAPA_PERDIDO;
  const parado = !perdido && dias !== null && dias >= PILATES_SETTINGS.diasSemAula;

  return `<div class="lead-card${parado?' parado':''}" draggable="true"
       data-lead="${escapeAttr(l.id)}"
       ondragstart="arrastarLead(event,'${idJs(l.id)}')"
       ondragend="LEAD_ARRASTANDO=null">
    <div class="lead-topo">
      <button type="button" class="lead-nome" onclick="openLeadModal('${idJs(l.id)}')">${escapeHtml(l.nome||'Sem nome')}</button>
      ${valorNumero(l.valorEstimado) ? `<span class="lead-valor">${escapeHtml(money(valorNumero(l.valorEstimado)))}</span>` : ''}
    </div>
    <div class="lead-meta">
      ${l.origem ? `<span class="lead-tag">${escapeHtml(l.origem)}</span>` : ''}
      ${resp ? `<span class="lead-tag">${escapeHtml(iniciais(resp.name))}</span>` : ''}
      ${dias === null ? '' : `<span class="lead-dias${parado?' tarde':''}">${dias === 0 ? 'hoje' : dias + 'd'}</span>`}
    </div>
    ${l.telefone ? `<div class="lead-fone">${escapeHtml(l.telefone)}</div>` : ''}
    ${perdido && l.motivoPerda ? `<div class="lead-perda">${escapeHtml(l.motivoPerda)}</div>` : ''}
    <div class="lead-acoes">
      ${l.telefone ? `<button type="button" class="icon-btn" title="WhatsApp"
          onclick="abrirWhatsAppLead('${idJs(l.id)}')">💬</button>` : ''}
      ${perdido
        ? `<button type="button" class="icon-btn" title="Reabrir no funil" onclick="avancarParaEtapa('${idJs(l.id)}','novo_contato')">↺</button>`
        : `<button type="button" class="icon-btn" title="Voltar etapa" ${i<=0?'disabled':''}
              onclick="avancarLead('${idJs(l.id)}',-1)">‹</button>
           <button type="button" class="icon-btn" title="Avançar etapa" ${i>=ETAPAS_FUNIL.length-1?'disabled':''}
              onclick="avancarLead('${idJs(l.id)}',1)">›</button>
           <button type="button" class="icon-btn danger" title="Marcar como perdido"
              onclick="openPerdaModal('${idJs(l.id)}')">✕</button>`}
    </div>
  </div>`;
}

function abrirWhatsAppLead(id){
  const l = (DB.leads||[]).find(x => String(x.id) === String(id));
  if(!l || !l.telefone) return;
  const texto = `Olá, ${(l.nome||'').split(' ')[0]}! Aqui é da Arabesk Fisioterapia & Saúde.`;
  window.open(whatsappLink(l.telefone, texto), '_blank', 'noopener');
}

function openPerdaModal(id){
  const l = (DB.leads||[]).find(x => String(x.id) === String(id));
  if(!l) return;
  if(!hasPermission('comercial','editar')){ alert('Seu perfil não pode mover contatos do funil.'); return; }
  openModal({
    title: 'Marcar como perdido',
    saveLabel: 'Marcar perdido',
    bodyHtml: `
      <p class="password-hint" style="margin-top:0">
        <b>${escapeHtml(l.nome||'Contato')}</b> sai do funil, mas continua no relatório —
        é o motivo registrado aqui que explica a taxa de conversão da origem.
      </p>
      <div class="field"><label>Motivo</label>
        <input id="pd-motivo" list="lista-motivos-2" maxlength="120" placeholder="Por que não fechou">
        <datalist id="lista-motivos-2">${MOTIVOS_PERDA.map(m=>`<option value="${escapeAttr(m)}"></option>`).join('')}</datalist>
      </div>`,
    onSave: async ()=>{
      l.motivoPerda = document.getElementById('pd-motivo').value.trim();
      l.etapa = ETAPA_PERDIDO;
      l.etapaEm = hojeISO();
      l.atualizadoEm = hojeISO();
      await save('leads');
      closeModal();
      renderComercial();
    }
  });
}

let abaComercialAtiva = 'funil';

function trocarAbaComercial(nome){
  abaComercialAtiva = ['funil','origem'].includes(nome) ? nome : 'funil';
  nome = abaComercialAtiva;
  document.querySelectorAll('#abas-comercial button')
    .forEach(b => b.classList.toggle('active', b.dataset.com === nome));
  document.querySelectorAll('.com-painel')
    .forEach(p => p.classList.toggle('active', p.dataset.compainel === nome));
  renderComercial();
}

function renderComercial(){
  const r = resumoFunil();
  document.getElementById('btn-novo-lead').style.display = hasPermission('comercial','criar') ? '' : 'none';

  const cab = document.getElementById('funil-resumo');
  if(cab) cab.innerHTML =
      `<div class="stat-card"><div class="stat-label">Em andamento</div><div class="stat-value">${r.emAndamento}</div></div>`
    + `<div class="stat-card"><div class="stat-label">Clientes fechados</div><div class="stat-value">${r.ativos}</div></div>`
    + `<div class="stat-card"><div class="stat-label">Taxa de conversão</div><div class="stat-value">${r.taxa === null ? '—' : r.taxa + '%'}</div></div>`
    + `<div class="stat-card"><div class="stat-label">Valor em negociação</div><div class="stat-value">${escapeHtml(money(r.valorAberto))}</div></div>`;

  const quadro = document.getElementById('funil-quadro');
  if(quadro) quadro.innerHTML = ETAPAS_FUNIL.map(e=>{
    const itens = leadsDaEtapa(e.chave);
    return `<div class="funil-coluna" data-etapa="${e.chave}"
         ondragover="sobreColuna(event,this)" ondragleave="saiuDaColuna(this)"
         ondrop="soltarEm(event,'${e.chave}')">
      <div class="funil-cab">
        <span class="funil-rot">${escapeHtml(e.rotulo)}</span>
        <span class="funil-qtd">${itens.length}</span>
      </div>
      <div class="funil-dica">${escapeHtml(e.dica)}</div>
      <div class="funil-pilha">
        ${itens.length ? itens.map(htmlCartaoLead).join('')
                       : '<div class="funil-vazio">Nada aqui</div>'}
      </div>
    </div>`;
  }).join('');

  const perdidos = leadsDaEtapa(ETAPA_PERDIDO);
  const bloco = document.getElementById('funil-perdidos');
  if(bloco) bloco.innerHTML = !perdidos.length
    ? '<div class="vazio-sec">Nenhum contato perdido registrado.</div>'
    : `<div class="funil-pilha horizontal">${perdidos.map(htmlCartaoLead).join('')}</div>`;

  const contaPerdidos = document.getElementById('funil-perdidos-qtd');
  if(contaPerdidos) contaPerdidos.textContent = perdidos.length;

  const conv = conversaoPorOrigem();
  const tConv = document.getElementById('com-conversao');
  if(tConv) tConv.innerHTML = !conv.length
    ? '<div class="vazio-sec">Nenhum contato no funil ainda. A conversão aparece quando houver o primeiro.</div>'
    : `<table class="rel-tabela">
        <thead><tr><th>Origem</th><th>Contatos</th><th>Em andamento</th><th>Fechados</th><th>Perdidos</th><th>Conversão</th><th>Em negociação</th></tr></thead>
        <tbody>${conv.map(o=>`
          <tr>
            <td>${escapeHtml(o.origem)}</td>
            <td>${o.total}</td>
            <td>${o.andamento}</td>
            <td>${o.ativos}</td>
            <td>${o.perdidos}</td>
            <td>${o.taxa === null ? '—' : o.taxa + '%'}</td>
            <td>${escapeHtml(money(o.valor))}</td>
          </tr>`).join('')}
        </tbody>
        <tfoot><tr>
          <td>Total</td>
          <td>${conv.reduce((s,o)=>s+o.total,0)}</td>
          <td>${conv.reduce((s,o)=>s+o.andamento,0)}</td>
          <td>${conv.reduce((s,o)=>s+o.ativos,0)}</td>
          <td>${conv.reduce((s,o)=>s+o.perdidos,0)}</td>
          <td>${r.taxa === null ? '—' : r.taxa + '%'}</td>
          <td>${escapeHtml(money(conv.reduce((s,o)=>s+o.valor,0)))}</td>
        </tr></tfoot>
      </table>`;

  const cart = clientesPorOrigem();
  const maiorCart = Math.max(1, ...cart.map(c=>c.qtd));
  const bCart = document.getElementById('com-carteira');
  if(bCart) bCart.innerHTML = !cart.length
    ? '<div class="vazio-sec">Nenhum cliente cadastrado.</div>'
    : `<div class="barras">${cart.map(c=>`
        <div class="barra-linha">
          <span class="barra-rot">${escapeHtml(c.origem)}</span>
          <span class="barra-val">${c.qtd}</span>
          <div class="barra-trilho">
            <div class="barra-preenche${c.qtd>=maiorCart?' cheio':''}" style="width:${Math.round(c.qtd/maiorCart*100)}%"></div>
          </div>
          <span class="barra-sub">${c.parte}% da carteira</span>
        </div>`).join('')}</div>`;
}

/* =========================================================
   CONTAS A RECEBER E A PAGAR
   ========================================================= */

const ICON_CHECK = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5 9 17.5 20 6.5"/></svg>`;

const STATUS_CONTA = {
  aberto:   {rotulo:'Em aberto', pill:'agendado'},
  pago:     {rotulo:'Pago',      pill:'concluido'},
  cancelado:{rotulo:'Cancelado', pill:'cancelado'}
};
const CATEGORIAS_RECEBER = ['Mensalidade','Sessão avulsa','Avaliação','Pacote','Convênio','Produto','Outro'];
const CATEGORIAS_PAGAR   = ['Aluguel','Folha de pagamento','Repasse a profissional','Material',
                            'Energia e água','Internet e telefone','Imposto','Manutenção','Outro'];
const FORMAS_PAGAMENTO   = ['PIX','Dinheiro','Cartão de crédito','Cartão de débito','Boleto','TED','Crediário'];

function ehPaga(c){
  const s = String(c && c.status || 'aberto').toLowerCase();
  return s === 'pago' || s === 'recebido' || s === 'quitado' || s === 'baixado';
}
function ehCancelada(c){ return String(c && c.status || '').toLowerCase() === 'cancelado'; }
function emAberto(c){ return !ehPaga(c) && !ehCancelada(c); }

function situacaoConta(c, refISO){
  if(ehCancelada(c)) return {chave:'cancelado', ...STATUS_CONTA.cancelado};
  if(ehPaga(c))      return {chave:'pago', ...STATUS_CONTA.pago};
  const venc = dataISO(c.date);
  if(!venc) return {chave:'sem_data', rotulo:'Sem vencimento', pill:'agendado'};
  if(venc < (refISO || hojeISO())) return {chave:'vencido', rotulo:'Vencida', pill:'cancelado'};
  return {chave:'aberto', ...STATUS_CONTA.aberto};
}

function dataBaixa(c){ return dataISO(c.paidAt) || dataISO(c.date); }

function contasDoMes(lista, mes){
  return (lista||[]).filter(c => {
    const d = dataISO(c.date);
    return !mes || !d || d.slice(0,7) === mes;
  }).sort((a,b)=> dataISO(a.date).localeCompare(dataISO(b.date)));
}

function totaisContas(lista, mes, refISO){
  const doMes = contasDoMes(lista, mes);
  const soma = (itens, f)=> itens.filter(f).reduce((s,c)=> s + valorNumero(c.value), 0);
  const sit = (c)=> situacaoConta(c, refISO).chave;
  const baixadasNoMes = (lista||[]).filter(c => ehPaga(c) && (!mes || dataBaixa(c).slice(0,7) === mes));
  return {
    aberto:  soma(doMes, c => sit(c) === 'aberto' || sit(c) === 'sem_data'),
    vencido: soma(doMes, c => sit(c) === 'vencido'),
    pago:    soma(baixadasNoMes, ()=> true),
    total:   soma(doMes, c => !ehCancelada(c)),
    quantidade: doMes.length
  };
}

/* A baixa move o dinheiro de "previsto" para "realizado" gerando um
   lançamento no caixa com id derivado do id da conta. */
const PREFIXO_LANC_CONTA = 'conta_';

function aplicarLancamentoDaConta(tipo, c){
  const id = PREFIXO_LANC_CONTA + c.id;
  DB.ledger = (DB.ledger||[]).filter(l => String(l.id) !== id);
  if(!ehPaga(c)) return;
  DB.ledger.push({
    id,
    date: dataBaixa(c) || hojeISO(),
    type: tipo === 'receber' ? 'entrada' : 'saida',
    description: (tipo === 'receber' ? 'Recebimento: ' : 'Pagamento: ') +
                 (c.description || 'conta sem descrição'),
    value: valorNumero(c.value),
    method: c.method || '',
    accountId: ''
  });
}

function removerLancamentoDaConta(c){
  DB.ledger = (DB.ledger||[]).filter(l => String(l.id) !== PREFIXO_LANC_CONTA + c.id);
}

function mesContas(){
  const el = document.getElementById('financeiro-mes');
  if(!el) return mesAtualISO();
  if(!el.value) el.value = mesAtualISO();
  return el.value;
}

let filtroContas = 'todos';
function filtrarContas(chave){
  filtroContas = chave;
  document.querySelectorAll('.contas-filtro button')
    .forEach(b => b.classList.toggle('active', b.dataset.filtro === chave));
  renderContas();
}

function aplicaFiltroConta(c){
  if(filtroContas === 'todos') return true;
  const s = situacaoConta(c).chave;
  if(filtroContas === 'abertas') return s === 'aberto' || s === 'vencido' || s === 'sem_data';
  return s === filtroContas;
}

function linhaConta(c, tipo){
  const s = situacaoConta(c);
  const quem = tipo === 'receber'
    ? (c.clientId ? nomeCliente(c.clientId) : '—')
    : (String(c.supplier||'').trim() || '—');
  const venc = dataISO(c.date);
  const podeEditar = hasPermission('financeiro','editar');
  return `<tr>
    <td>${venc ? escapeHtml(formatDateBR(venc)) : '—'}</td>
    <td>${escapeHtml(quem)}</td>
    <td>${escapeHtml(c.description||'—')}</td>
    <td>${escapeHtml(c.category||'—')}</td>
    <td>${escapeHtml(money(valorNumero(c.value)))}</td>
    <td><span class="pill ${s.pill}">${escapeHtml(s.rotulo)}</span></td>
    <td class="row-actions">
      ${emAberto(c) && podeEditar ? `<button class="icon-btn" title="${tipo==='receber'?'Registrar recebimento':'Registrar pagamento'}"
          onclick="baixarConta('${tipo}','${idJs(c.id)}')">${ICON_CHECK}</button>` : ''}
      ${podeEditar ? `<button class="icon-btn" title="Editar"
        onclick="openContaModal('${tipo}','${idJs(c.id)}')">${ICON_EDIT}</button>` : ''}
    </td>
  </tr>`;
}

function renderContas(){
  const mes = mesContas();
  const refs = [
    {tipo:'receber', lista: DB.receivables||[], corpo:'tbody-receber', vazio:'empty-receber', totais:'totais-receber'},
    {tipo:'pagar',   lista: DB.payables||[],    corpo:'tbody-pagar',   vazio:'empty-pagar',   totais:'totais-pagar'}
  ];
  const podeCriar = hasPermission('financeiro','criar');
  document.getElementById('btn-nova-receber').style.display = podeCriar ? '' : 'none';
  document.getElementById('btn-nova-pagar').style.display = podeCriar ? '' : 'none';

  refs.forEach(r=>{
    const t = totaisContas(r.lista, mes);
    const box = document.getElementById(r.totais);
    if(box) box.innerHTML =
        `<div class="stat-card"><div class="stat-label">Em aberto no mês</div><div class="stat-value">${escapeHtml(money(t.aberto))}</div></div>`
      + `<div class="stat-card${t.vencido?' em-alerta':''}"><div class="stat-label">Vencido</div><div class="stat-value">${escapeHtml(money(t.vencido))}</div></div>`
      + `<div class="stat-card"><div class="stat-label">${r.tipo==='receber'?'Recebido':'Pago'} no mês</div><div class="stat-value">${escapeHtml(money(t.pago))}</div></div>`;

    const itens = contasDoMes(r.lista, mes).filter(aplicaFiltroConta);
    const corpo = document.getElementById(r.corpo);
    if(corpo) corpo.innerHTML = itens.map(c => linhaConta(c, r.tipo)).join('');
    const vazio = document.getElementById(r.vazio);
    if(vazio) vazio.style.display = itens.length ? 'none' : 'block';
  });
}

async function baixarConta(tipo, id){
  if(!hasPermission('financeiro','editar')){ alert('Seu perfil não pode dar baixa em contas.'); return; }
  const chave = tipo === 'receber' ? 'receivables' : 'payables';
  const c = (DB[chave]||[]).find(x => String(x.id) === String(id));
  if(!c) return;
  c.status = 'pago';
  c.paidAt = hojeISO();
  aplicarLancamentoDaConta(tipo, c);
  const r = await save(chave);
  if(r.ok) await save('ledger'); else await recarregarTabela('ledger');
  renderContas();
  renderFinanceiro();
}

function openContaModal(tipo, id){
  const receber = tipo === 'receber';
  const chave = receber ? 'receivables' : 'payables';
  const novo = !id;
  if(!hasPermission('financeiro', novo ? 'criar' : 'editar')){
    alert('Seu perfil não pode lançar contas.'); return;
  }
  const c = novo
    ? {id:uid(), description:'', value:0, date:hojeISO(), status:'aberto',
       category:'', method:'', paidAt:'', notes:'', createdAt:hojeISO(),
       ...(receber ? {clientId:''} : {supplier:''})}
    : (DB[chave]||[]).find(x => String(x.id) === String(id));
  if(!c) return;

  const categorias = receber ? CATEGORIAS_RECEBER : CATEGORIAS_PAGAR;

  openModal({
    title: (novo ? 'Nova conta a ' : 'Conta a ') + (receber ? 'receber' : 'pagar'),
    saveLabel: novo ? 'Lançar' : 'Salvar',
    bodyHtml: `
      ${receber
        ? `<div class="field"><label>Cliente</label>
             <select id="ct-cliente">
               <option value="">Sem cliente vinculado</option>
               ${(DB.clients||[]).map(x=>`<option value="${escapeAttr(x.id)}"${String(c.clientId)===String(x.id)?' selected':''}>${escapeHtml(x.name)}</option>`).join('')}
             </select>
           </div>`
        : `<div class="field"><label>Fornecedor</label><input id="ct-forn" maxlength="120" value="${escapeAttr(c.supplier||'')}" placeholder="Para quem é o pagamento"></div>`}
      <div class="field"><label>Descrição *</label><input id="ct-desc" maxlength="200" value="${escapeAttr(c.description||'')}" placeholder="${receber?'Ex: Mensalidade de setembro':'Ex: Aluguel de setembro'}"></div>
      <div class="field-row">
        <div class="field"><label>Valor (R$) *</label><input type="number" id="ct-valor" min="0" step="0.01" value="${valorNumero(c.value)}"></div>
        <div class="field"><label>Vencimento</label><input type="date" id="ct-data" value="${escapeAttr(dataISO(c.date)||hojeISO())}"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>Categoria</label>
          <input id="ct-cat" list="lista-cat-conta" maxlength="60" value="${escapeAttr(c.category||'')}">
          <datalist id="lista-cat-conta">${categorias.map(x=>`<option value="${escapeAttr(x)}"></option>`).join('')}</datalist>
        </div>
        <div class="field"><label>Forma</label>
          <input id="ct-forma" list="lista-forma-conta" maxlength="60" value="${escapeAttr(c.method||'')}">
          <datalist id="lista-forma-conta">${FORMAS_PAGAMENTO.map(x=>`<option value="${escapeAttr(x)}"></option>`).join('')}</datalist>
        </div>
      </div>
      <div class="field"><label>Situação</label>
        <select id="ct-status">
          <option value="aberto"${emAberto(c)?' selected':''}>Em aberto</option>
          <option value="pago"${ehPaga(c)?' selected':''}>${receber?'Recebida':'Paga'}</option>
          <option value="cancelado"${ehCancelada(c)?' selected':''}>Cancelada</option>
        </select>
      </div>
      <div class="field"><label>Observações</label><textarea id="ct-obs" rows="2" maxlength="2000">${escapeHtml(c.notes||'')}</textarea></div>
      ${c.paidAt ? `<p class="password-hint">Baixa registrada em ${escapeHtml(formatDateBR(dataISO(c.paidAt)))}.</p>` : ''}
    `,
    onSave: async ()=>{
      const desc = document.getElementById('ct-desc').value.trim();
      if(!desc){ fieldError('ct-desc'); return; }
      const valor = valorNumero(document.getElementById('ct-valor').value);
      if(valor <= 0){ fieldError('ct-valor'); return; }

      c.description = desc;
      c.value = valor;
      c.date = document.getElementById('ct-data').value || hojeISO();
      c.category = document.getElementById('ct-cat').value.trim();
      c.method = document.getElementById('ct-forma').value.trim();
      c.notes = document.getElementById('ct-obs').value.trim();
      const statusNovo = document.getElementById('ct-status').value;
      if(statusNovo === 'pago' && !ehPaga(c)) c.paidAt = hojeISO();
      if(statusNovo !== 'pago') c.paidAt = '';
      c.status = statusNovo;
      if(receber) c.clientId = document.getElementById('ct-cliente').value;
      else        c.supplier = document.getElementById('ct-forn').value.trim();

      if(novo) DB[chave].push(c);
      aplicarLancamentoDaConta(tipo, c);
      const r = await save(chave);
      if(!r.ok){ await recarregarTabela('ledger'); return; }
      await save('ledger');
      closeModal();
      renderContas();
      renderFinanceiro();
    },
    onDelete: novo || !hasPermission('financeiro','excluir') ? null : async ()=>{
      DB[chave] = DB[chave].filter(x => String(x.id) !== String(c.id));
      removerLancamentoDaConta(c);
      const r = await save(chave);
      if(r.ok) await save('ledger'); else await recarregarTabela('ledger');
      closeModal();
      renderContas();
      renderFinanceiro();
    }
  });
}

let abaFinanceiroAtiva = 'movimentacoes';
function trocarAbaFinanceiro(nome){
  abaFinanceiroAtiva = ['movimentacoes','receber','pagar'].includes(nome) ? nome : 'movimentacoes';
  nome = abaFinanceiroAtiva;
  document.querySelectorAll('#abas-financeiro button')
    .forEach(b => b.classList.toggle('active', b.dataset.fin === nome));
  document.querySelectorAll('.fin-painel')
    .forEach(p => p.classList.toggle('active', p.dataset.finpainel === nome));
  if(nome === 'movimentacoes') renderFinanceiro();
  else renderContas();
}

/* =========================================================
   ACESSO DO ALUNO — controle pelo CRM
   ========================================================= */
function acessoDoAluno(cliente){
  const v = String(cliente && cliente.acessoAluno || '').toLowerCase();
  if(v === 'bloqueado') return {chave:'bloqueado', rotulo:'Suspenso', pill:'cancelado'};
  if(v === 'ativo' || (cliente && cliente.alunoAuthId)) return {chave:'ativo', rotulo:'Com senha criada', pill:'concluido'};
  return {chave:'sem_acesso', rotulo:'Ainda não acessou', pill:'agendado'};
}

function openAcessoAlunoModal(clientId){
  const c = (DB.clients||[]).find(x => String(x.id) === String(clientId));
  if(!c) return;
  if(!hasPermission('clientes','editar')){
    alert('Seu perfil não pode alterar o acesso do aluno.'); return;
  }
  const st = acessoDoAluno(c);
  const semNascimento = !String(c.birth||'').trim();

  openModal({
    title: 'Acesso do aluno ao app',
    onSave: null,
    bodyHtml: `
      <p style="margin-top:0"><b>${escapeHtml(c.name)}</b>
        <span class="pill ${st.pill}" style="margin-left:6px">${escapeHtml(st.rotulo)}</span></p>
      <p class="password-hint">
        O aluno entra no app com o CPF e uma senha que ele mesmo cria. No primeiro
        acesso, o sistema confere a data de nascimento do cadastro.
        ${semNascimento ? '<b>Este cadastro está sem data de nascimento</b> — preencha antes, senão o primeiro acesso não funciona.' : ''}
      </p>
      <p class="password-hint">
        A senha nunca aparece aqui. Se o aluno esquecer, redefina abaixo e peça
        que ele refaça o primeiro acesso.
      </p>
      <button type="button" class="btn btn-ghost" style="width:100%;margin-bottom:9px"
        onclick="mexerAcessoAluno('${idJs(c.id)}', false)">Redefinir senha</button>
      ${st.chave === 'bloqueado'
        ? `<button type="button" class="btn btn-primary" style="width:100%"
             onclick="mexerAcessoAluno('${idJs(c.id)}', false)">Reativar acesso</button>`
        : `<button type="button" class="btn btn-danger" style="width:100%"
             onclick="mexerAcessoAluno('${idJs(c.id)}', true)">Suspender acesso</button>`}
      <div id="acesso-status" style="margin-top:14px"></div>`
  });
}

async function mexerAcessoAluno(clientId, bloquear){
  const alvo = document.getElementById('acesso-status');
  if(alvo) alvo.innerHTML = '<span class="pill agendado">Aplicando...</span>';
  const r = await chamarFuncao('acesso-aluno', {clientId, bloquear: bloquear === true});
  if(!r.ok){
    if(alvo) alvo.innerHTML = '<span class="pill cancelado">' + escapeHtml(r.erro || 'Não foi possível aplicar') + '</span>';
    return;
  }
  const c = (DB.clients||[]).find(x => String(x.id) === String(clientId));
  if(c){
    c.acessoAluno = r.dados.acessoAluno;
    if(!bloquear) delete c.alunoAuthId;
    incorporarRegistro('clients', c);
  }
  if(alvo) alvo.innerHTML = bloquear === true
    ? '<span class="pill cancelado">Acesso suspenso</span>'
    : '<span class="pill concluido">Senha redefinida — o aluno pode refazer o primeiro acesso</span>';
  renderClientes();
}

/* =========================================================
   RC7 — CONSULTAS PRONTAS E MEMÓRIA DO CLIENTE
   ========================================================= */

const DIAS_SEM_RETORNO = 60;
const FALTAS_SEGUIDAS_ALERTA = 2;

const FAIXAS_HORARIO = [
  {chave:'manha',  rotulo:'Manhã',  ini:5,  fim:12},
  {chave:'tarde',  rotulo:'Tarde',  ini:12, fim:18},
  {chave:'noite',  rotulo:'Noite',  ini:18, fim:24}
];
const PREF_CONTATO = ['WhatsApp','Telefone','E-mail','SMS'];

function faixaDaHora(hhmm){
  const min = timeToMinutes(hhmm);
  if(!isFinite(min)) return null;
  const h = Math.floor(min/60);
  return FAIXAS_HORARIO.find(f => h >= f.ini && h < f.fim) || null;
}

function faltasSeguidas(clientId){
  const cks = checkinsDo(clientId);
  let n = 0;
  for(let i = 0; i < cks.length; i++){
    const s = String(cks[i].situacao||'');
    if(s === 'presente' || s === 'reposicao') break;
    n++;
  }
  return n;
}

function semRetorno(diasLimite, refISO){
  const limite = Number(diasLimite) || DIAS_SEM_RETORNO;
  const hoje = refISO || hojeISO();

  return (DB.clients||[]).map(c=>{
    const meus = (DB.appointments||[]).filter(a => String(a.clientId) === String(c.id));
    const futuros = meus.filter(a =>
      String(a.date||'') >= hoje && CLINIC_RULES.activeStatuses.includes(a.status));

    const vindas = meus.filter(a => a.status === 'concluido').map(a => String(a.date||''))
      .concat(checkinsDo(c.id).filter(x => x.situacao === 'presente')
                              .map(x => String(x.data||'').slice(0,10)))
      .filter(Boolean).sort();

    const ultimo = vindas.length ? vindas[vindas.length-1] : null;
    const cadastro = String(c.createdAt||'').slice(0,10) || null;
    const referencia = ultimo || cadastro;

    return {
      clientId: c.id, nome: c.name, ultimo, cadastro,
      nuncaVeio: !ultimo,
      dias: referencia ? diasEntre(referencia, hoje) : null,
      futuros: futuros.length
    };
  }).filter(x => x.futuros === 0 && x.dias !== null && x.dias >= limite)
    .sort((a,b)=> b.dias - a.dias || String(a.nome).localeCompare(String(b.nome)));
}

function riscoDeAbandono(refISO){
  const hoje = refISO || hojeISO();
  const alertas = calcularAlertas();
  const porCliente = new Map();

  const somar = (clientId, nome, pontos, motivo)=>{
    const k = String(clientId);
    const r = porCliente.get(k) || {clientId:k, nome, pontos:0, motivos:[]};
    r.pontos += pontos;
    r.motivos.push(motivo);
    porCliente.set(k, r);
  };

  alertas.semAula.forEach(a => somar(a.clientId, a.nome, a.urgente ? 3 : 2, a.detalhe));
  alertas.baixaFreq.forEach(a => somar(a.clientId, a.nome, a.urgente ? 3 : 2, a.detalhe));
  (alertas.faltaRecorrente||[]).forEach(a => somar(a.clientId, a.nome, 3, a.detalhe));

  alertas.vencendo.filter(a => a.urgente)
    .forEach(a => somar(a.clientId, a.nome, 1, a.detalhe));

  semRetorno(DIAS_SEM_RETORNO, hoje).forEach(x =>
    somar(x.clientId, x.nome, x.nuncaVeio ? 2 : 3,
          x.nuncaVeio ? `Cadastrado há ${x.dias} dias e nunca veio`
                      : `Sem vir há ${x.dias} dias, e nada marcado`));

  return [...porCliente.values()]
    .map(r => ({...r, nivel: r.pontos >= 5 ? 'alto' : r.pontos >= 3 ? 'medio' : 'baixo'}))
    .sort((a,b)=> b.pontos - a.pontos || String(a.nome).localeCompare(String(b.nome)));
}

function faixasFundidas(lista, janela){
  const porDia = {};
  (lista||[]).forEach(a=>{
    const abre = timeToMinutes(a.start);
    if(!isFinite(abre)) return;
    const ini = Math.max(janela.iniMin, abre);
    const fim = Math.min(janela.fimMin, abre + normNum(a.duration));
    if(!(fim > ini)) return;
    (porDia[a.date] = porDia[a.date] || []).push([ini, fim]);
  });
  const out = {};
  Object.keys(porDia).forEach(dia=>{
    const faixas = porDia[dia].sort((x,y)=> x[0]-y[0]);
    const merged = [];
    faixas.forEach(([a,b])=>{
      const ult = merged[merged.length-1];
      if(ult && a <= ult[1]) ult[1] = Math.max(ult[1], b);
      else merged.push([a,b]);
    });
    out[dia] = merged;
  });
  return out;
}

function ocupacaoPorHorario(mes){
  const e = expediente();
  const dias = diasDeExpediente(mes);
  const diasSet = new Set(dias);
  const h0 = Math.floor(e.iniMin/60), h1 = Math.ceil(e.fimMin/60);
  const horas = [];
  for(let h = h0; h < h1; h++) horas.push(h);

  const ags = (DB.appointments||[]).filter(a =>
    String(a.date||'').slice(0,7) === mes &&
    CLINIC_RULES.activeStatuses.includes(a.status) &&
    diasSet.has(a.date));

  const ocorrencias = {};
  dias.forEach(d=>{
    const w = new Date(d + 'T12:00:00').getDay();
    ocorrencias[w] = (ocorrencias[w]||0) + 1;
  });

  const base = (DB.rooms||[]).length ? DB.rooms : [{id:null}];
  const grade = {};
  base.forEach(sala=>{
    const meus = sala.id === null ? ags : ags.filter(a => String(a.roomId) === String(sala.id));
    const faixas = faixasFundidas(meus, e);
    Object.keys(faixas).forEach(dia=>{
      const w = new Date(dia + 'T12:00:00').getDay();
      faixas[dia].forEach(([ini,fim])=>{
        horas.forEach(h=>{
          const a = Math.max(ini, h*60), b = Math.min(fim, (h+1)*60);
          if(b > a) grade[w + '|' + h] = (grade[w + '|' + h] || 0) + (b - a);
        });
      });
    });
  });

  const celulas = [];
  e.dias.forEach(w=>{
    horas.forEach(h=>{
      const janelaMin = Math.max(0, Math.min(e.fimMin, (h+1)*60) - Math.max(e.iniMin, h*60));
      const disponivel = (ocorrencias[w]||0) * janelaMin * base.length;
      const minutos = grade[w + '|' + h] || 0;
      celulas.push({dia:w, hora:h, minutos, disponivel,
                    taxa: disponivel ? Math.round(minutos/disponivel*100) : null});
    });
  });

  return {celulas, dias:e.dias, horas, salas:base.length, ocorrencias, janela:e};
}

function horariosVazios(mes, quantos){
  return ocupacaoPorHorario(mes).celulas
    .filter(c => c.disponivel > 0)
    .sort((a,b)=> a.taxa - b.taxa || a.dia - b.dia || a.hora - b.hora)
    .slice(0, quantos || 6);
}

function preferenciasDo(cliente){
  const c = cliente || {};
  return {
    horario: String(c.prefHorario||'').trim(),
    profissionalId: String(c.prefProfissional||'').trim(),
    contato: String(c.prefContato||'').trim(),
    observacoes: String(c.prefObservacoes||'').trim()
  };
}

function comportamentoDo(clientId, refISO){
  const hoje = refISO || hojeISO();
  const meus = (DB.appointments||[]).filter(a => String(a.clientId) === String(clientId));
  const concluidos = meus.filter(a => a.status === 'concluido');
  const cancelados = meus.filter(a => a.status === 'cancelado');
  const cks = checkinsDo(clientId);
  const presencas = cks.filter(x => x.situacao === 'presente');
  const faltas = cks.filter(x => x.situacao === 'falta_sem_aviso');

  const moda = (lista)=>{
    if(!lista.length) return null;
    const conta = new Map();
    lista.forEach(v => conta.set(v, (conta.get(v)||0) + 1));
    let melhor = null, max = 0;
    conta.forEach((n,v)=>{ if(n > max){ max = n; melhor = v; } });
    return {valor: melhor, vezes: max, total: lista.length};
  };

  const horarios = concluidos.map(a => a.start)
    .concat(presencas.map(x => x.hora)).filter(Boolean);
  const faixa = moda(horarios.map(h => (faixaDaHora(h)||{}).chave).filter(Boolean));

  const datas = concluidos.map(a => String(a.date||''))
    .concat(presencas.map(x => String(x.data||'').slice(0,10)))
    .filter(Boolean).sort();

  const diasSemana = moda(datas.map(d => new Date(d + 'T12:00:00').getDay()));

  const profs = moda(concluidos.map(a => String(a.staffId||''))
    .concat(presencas.map(x => String(x.staffId||''))).filter(Boolean));

  let intervalo = null;
  if(datas.length >= 2){
    let soma = 0, n = 0;
    for(let i = 1; i < datas.length; i++){
      const d = diasEntre(datas[i-1], datas[i]);
      if(d !== null && d > 0){ soma += d; n++; }
    }
    intervalo = n ? Math.round(soma/n) : null;
  }

  const marcados = concluidos.length + cancelados.length;
  const comparecimento = marcados ? Math.round(concluidos.length / marcados * 100) : null;

  return {
    visitas: datas.length,
    primeira: datas[0] || null,
    ultima: datas.length ? datas[datas.length-1] : null,
    diasDesdeUltima: datas.length ? diasEntre(datas[datas.length-1], hoje) : null,
    tempoDeCasa: datas.length ? diasEntre(datas[0], hoje) : null,
    intervaloMedio: intervalo,
    faixaHorario: faixa,
    diaSemana: diasSemana,
    profissional: profs,
    comparecimento,
    cancelamentos: cancelados.length,
    faltas: faltas.length,
    faltasSeguidas: faltasSeguidas(clientId),
    taxaPresenca: taxaPresenca(cks)
  };
}

function divergenciasDe(clientId, cliente){
  const p = preferenciasDo(cliente);
  const b = comportamentoDo(clientId);
  const out = [];

  if(p.horario && b.faixaHorario && b.faixaHorario.valor !== p.horario && b.faixaHorario.vezes >= 3){
    const dito = (FAIXAS_HORARIO.find(f=>f.chave===p.horario)||{}).rotulo || p.horario;
    const feito = (FAIXAS_HORARIO.find(f=>f.chave===b.faixaHorario.valor)||{}).rotulo || b.faixaHorario.valor;
    out.push(`Prefere ${dito.toLowerCase()}, mas vem à ${feito.toLowerCase()} em ${b.faixaHorario.vezes} de ${b.faixaHorario.total} vezes.`);
  }
  if(p.profissionalId && b.profissional && String(b.profissional.valor) !== p.profissionalId && b.profissional.vezes >= 3){
    const dito = (DB.staff||[]).find(s => String(s.id) === p.profissionalId);
    const feito = (DB.staff||[]).find(s => String(s.id) === String(b.profissional.valor));
    if(dito && feito) out.push(`Pediu ${dito.name}, mas foi atendido por ${feito.name} em ${b.profissional.vezes} de ${b.profissional.total} vezes.`);
  }
  return out;
}

function htmlMemoria(clientId){
  const c = (DB.clients||[]).find(x => String(x.id) === String(clientId));
  if(!c) return '';
  const b = comportamentoDo(clientId);
  const p = preferenciasDo(c);
  const div = divergenciasDe(clientId, c);

  const prof = b.profissional ? (DB.staff||[]).find(s => String(s.id) === String(b.profissional.valor)) : null;
  const faixa = b.faixaHorario ? FAIXAS_HORARIO.find(f => f.chave === b.faixaHorario.valor) : null;
  const dia = b.diaSemana !== null && b.diaSemana ? NOMES_DIA_CURTO[b.diaSemana.valor] : null;

  const fato = (rot, val, nota)=> val === null || val === undefined || val === ''
    ? '' : `<div class="fato"><span class="fato-rot">${escapeHtml(rot)}</span>
             <span class="fato-val">${escapeHtml(String(val))}</span>
             ${nota ? `<span class="fato-nota">${escapeHtml(nota)}</span>` : ''}</div>`;

  /* O formulário de preferências aparece sempre: sem ele, o save da ficha
     apagaria as preferências de quem ainda não tem histórico. */
  const fatos = !b.visitas ? '<div class="vazio-sec" style="margin-bottom:16px">Ainda não há histórico de visitas.</div>' : `
    <div class="memoria-fatos">
      ${fato('Visitas', b.visitas, b.tempoDeCasa !== null ? `em ${b.tempoDeCasa} dias de casa` : '')}
      ${fato('Última vez', b.ultima ? formatDateBR(b.ultima) : '—',
             b.diasDesdeUltima !== null ? `há ${b.diasDesdeUltima} dias` : '')}
      ${fato('Ritmo', b.intervaloMedio !== null ? `a cada ${b.intervaloMedio} dias` : '—',
             b.intervaloMedio !== null && b.diasDesdeUltima !== null && b.diasDesdeUltima > b.intervaloMedio * 2
               ? 'está fora do ritmo' : '')}
      ${fato('Costuma vir', faixa ? faixa.rotulo.toLowerCase() : '—',
             dia ? 'mais na ' + dia.toLowerCase() : '')}
      ${fato('Atendido por', prof ? prof.name : '—',
             b.profissional ? `${b.profissional.vezes} de ${b.profissional.total} vezes` : '')}
      ${fato('Comparecimento', b.comparecimento === null ? '—' : b.comparecimento + '%',
             b.cancelamentos ? `${b.cancelamentos} cancelamento(s)` : '')}
      ${fato('Faltas', b.faltas || 0,
             b.faltasSeguidas >= FALTAS_SEGUIDAS_ALERTA ? `${b.faltasSeguidas} seguidas` : '')}
    </div>`;

  return `
    ${div.length ? `<div class="memoria-divergencia">
      ${div.map(t=>`<div>${escapeHtml(t)}</div>`).join('')}
    </div>` : ''}
    ${fatos}

    <h4 class="memoria-titulo">Preferências</h4>
    <p class="password-hint" style="margin:0 0 12px">
      O que o cliente disse preferir. Os números acima são o que ele de fato faz —
      os dois nem sempre coincidem, e é aí que costuma estar a conversa.
    </p>
    <div class="field-row">
      <div class="field"><label>Horário preferido</label>
        <select id="f-pref-horario">
          <option value="">Indiferente</option>
          ${FAIXAS_HORARIO.map(f=>`<option value="${f.chave}"${p.horario===f.chave?' selected':''}>${escapeHtml(f.rotulo)}</option>`).join('')}
        </select>
      </div>
      <div class="field"><label>Profissional preferido</label>
        <select id="f-pref-prof">
          <option value="">Sem preferência</option>
          ${(DB.staff||[]).filter(s=>s.active!==false).map(s=>`<option value="${escapeAttr(s.id)}"${p.profissionalId===String(s.id)?' selected':''}>${escapeHtml(s.name)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="field"><label>Prefere ser avisado por</label>
      <select id="f-pref-contato">
        <option value="">Não definido</option>
        ${PREF_CONTATO.map(x=>`<option value="${escapeAttr(x)}"${p.contato===x?' selected':''}>${escapeHtml(x)}</option>`).join('')}
      </select>
    </div>
    <div class="field"><label>Observações da recepção</label>
      <textarea id="f-pref-obs" rows="3" maxlength="2000" placeholder="Ex: gosta da sala reservada, não gosta de música alta, vem sempre com a filha">${escapeHtml(p.observacoes)}</textarea>
    </div>`;
}

let abaPainelAtiva = 'indicadores';

function trocarAbaPainel(nome){
  abaPainelAtiva = ['indicadores','consultas'].includes(nome) ? nome : 'indicadores';
  document.querySelectorAll('#abas-painel button')
    .forEach(b => b.classList.toggle('active', b.dataset.pn === abaPainelAtiva));
  document.querySelectorAll('.pn-painel')
    .forEach(p => p.classList.toggle('active', p.dataset.pnpainel === abaPainelAtiva));
  if(abaPainelAtiva === 'consultas') renderConsultas();
  else renderPainel();
}

function htmlListaConsulta(itens, vazio, linha){
  if(!itens.length) return `<div class="vazio-sec">${escapeHtml(vazio)}</div>`;
  return `<div class="alerta-lista">${itens.map(linha).join('')}</div>`;
}

function acoesConsulta(clientId){
  return `<div class="acoes">
    <button class="btn btn-ghost btn-icon" onclick="openClientModal('${idJs(clientId)}')">Ficha</button>
    <button class="btn btn-ghost btn-icon" onclick="openWhatsAppClient('${idJs(clientId)}')">💬</button>
  </div>`;
}

function corOcupacao(taxa){
  if(taxa === null) return 'rgba(var(--preto-rgb),.03)';
  const t = Math.max(0, Math.min(100, taxa)) / 100;
  return `rgba(var(--verde-escuro-rgb), ${(0.07 + t * 0.78).toFixed(3)})`;
}

function htmlMapaHorarios(mes){
  const oc = ocupacaoPorHorario(mes);
  if(!oc.dias.length || !oc.horas.length) return '<div class="vazio-sec">Sem expediente configurado.</div>';

  const mapa = new Map(oc.celulas.map(c => [c.dia + '|' + c.hora, c]));
  const hora = (h)=> String(h).padStart(2,'0') + 'h';

  return `
    <div class="mapa-rolagem">
      <table class="mapa-horarios">
        <thead><tr><th></th>${oc.dias.map(w=>`<th>${escapeHtml(NOMES_DIA_CURTO[w])}</th>`).join('')}</tr></thead>
        <tbody>
          ${oc.horas.map(h=>`
            <tr>
              <th>${escapeHtml(hora(h))}</th>
              ${oc.dias.map(w=>{
                const c = mapa.get(w + '|' + h);
                const t = c ? c.taxa : null;
                return `<td class="mapa-cel" style="background:${corOcupacao(t)}"
                  title="${escapeAttr(NOMES_DIA_CURTO[w] + ', ' + hora(h) + ' — ' +
                    (t === null ? 'fora do expediente'
                      : t + '% ocupado, ' + (c.minutos/60).toFixed(1) + 'h de ' + (c.disponivel/60).toFixed(1) + 'h'))}"
                  >${t === null ? '' : t + '%'}</td>`;
              }).join('')}
            </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <div class="mapa-escala">
      <span>vazio</span>
      ${[0,20,40,60,80,100].map(t=>`<i style="background:${corOcupacao(t)}"></i>`).join('')}
      <span>lotado</span>
    </div>
    <p class="password-hint" style="margin-top:8px">
      Cada célula é a hora naquele dia da semana, somando todas as salas, ao longo do mês.
      Base: ${escapeHtml(oc.janela.inicio)}–${escapeHtml(oc.janela.fim)},
      ${oc.salas} sala${oc.salas>1?'s':''}.
    </p>`;
}

function renderConsultas(){
  const mes = painelMes();

  const risco = riscoDeAbandono();
  const el1 = document.getElementById('cons-risco');
  if(el1) el1.innerHTML = htmlListaConsulta(risco,
    'Ninguém em risco de abandono no momento.',
    r => `<div class="alerta ${r.nivel==='alto'?'urgente':'atencao'}">
      <div>
        <div class="nome">${escapeHtml(r.nome)}
          <span class="risco-nivel ${escapeAttr(r.nivel)}">${r.nivel === 'alto' ? 'risco alto' : r.nivel === 'medio' ? 'risco médio' : 'atenção'}</span>
        </div>
        <div class="detalhe">${escapeHtml(r.motivos.join(' · '))}</div>
      </div>
      ${acoesConsulta(r.clientId)}
    </div>`);
  const c1 = document.getElementById('cons-risco-qtd');
  if(c1) c1.textContent = risco.length;

  const renovar = calcularAlertas().vencendo;
  const el2 = document.getElementById('cons-renovar');
  if(el2) el2.innerHTML = htmlListaConsulta(renovar,
    'Nenhum plano a renovar nos próximos dias.',
    a => `<div class="alerta ${a.urgente?'urgente':'atencao'}">
      <div>
        <div class="nome">${escapeHtml(a.nome)}</div>
        <div class="detalhe">${escapeHtml(a.detalhe)}</div>
      </div>
      <div class="acoes">
        <button class="btn btn-ghost btn-icon" onclick="openPlanoAlunoModal('${idJs(a.planoId)}')">Plano</button>
        <button class="btn btn-ghost btn-icon" onclick="openWhatsAppClient('${idJs(a.clientId)}')">💬</button>
      </div>
    </div>`);
  const c2 = document.getElementById('cons-renovar-qtd');
  if(c2) c2.textContent = renovar.length;

  const limiteEl = document.getElementById('cons-dias-retorno');
  const limite = limiteEl ? (Number(limiteEl.value) || DIAS_SEM_RETORNO) : DIAS_SEM_RETORNO;
  const sem = semRetorno(limite);
  const el3 = document.getElementById('cons-retorno');
  if(el3) el3.innerHTML = htmlListaConsulta(sem,
    `Ninguém sem retorno há mais de ${limite} dias.`,
    x => `<div class="alerta ${x.dias >= limite*2 ? 'urgente' : 'atencao'}">
      <div>
        <div class="nome">${escapeHtml(x.nome)}</div>
        <div class="detalhe">${escapeHtml(x.nuncaVeio
          ? `Cadastrado em ${formatDateBR(x.cadastro)} e nunca veio — ${x.dias} dias`
          : `Última vez em ${formatDateBR(x.ultimo)} — há ${x.dias} dias, sem nada marcado`)}</div>
      </div>
      ${acoesConsulta(x.clientId)}
    </div>`);
  const c3 = document.getElementById('cons-retorno-qtd');
  if(c3) c3.textContent = sem.length;

  const mapa = document.getElementById('cons-mapa');
  if(mapa) mapa.innerHTML = htmlMapaHorarios(mes);

  const vazios = horariosVazios(mes, 6);
  const el4 = document.getElementById('cons-vazios');
  if(el4) el4.innerHTML = !vazios.length
    ? '<div class="vazio-sec">Sem dados de agenda neste mês.</div>'
    : `<table class="rel-tabela">
        <thead><tr><th>Dia</th><th>Hora</th><th>Ocupação</th><th>Livre no mês</th></tr></thead>
        <tbody>${vazios.map(c=>`
          <tr>
            <td>${escapeHtml(NOMES_DIA_CURTO[c.dia])}</td>
            <td>${String(c.hora).padStart(2,'0')}h</td>
            <td>${c.taxa}%</td>
            <td>${((c.disponivel - c.minutos)/60).toFixed(1)}h</td>
          </tr>`).join('')}
        </tbody>
      </table>`;

  const per = document.getElementById('cons-periodo');
  if(per) per.textContent = rotuloMesLongo(mes);
}

/* =========================================================
   MÓDULO PILATES
   ========================================================= */
function pilatesCycleMonths(ciclo){
  return ({'Mensal':1,'Trimestral':3,'Semestral':6,'Anual':12})[ciclo]||1;
}

let abaPilatesAtiva = 'painel';

function trocarAbaPilates(nome){
  abaPilatesAtiva = nome;
  document.querySelectorAll('#abas-pilates button')
    .forEach(b => b.classList.toggle('active', b.dataset.pil === nome));
  document.querySelectorAll('.pil-painel')
    .forEach(p => p.classList.toggle('active', p.dataset.pilpainel === nome));
  if(nome === 'painel') renderPainelPilates();
  if(nome === 'alunos') renderPlanosAluno();
}

function iniciais(nome){
  const p = String(nome||'?').trim().split(/\s+/);
  return ((p[0]||'?')[0] + (p.length>1 ? p[p.length-1][0] : '')).toUpperCase();
}

function nomeCliente(clientId){
  const c = DB.clients.find(x=>String(x.id)===String(clientId));
  return c ? c.name : 'Aluno removido';
}

function checkinDoAgendamento(a){
  if(!a) return null;
  return (DB.checkins||[]).find(c =>
    (a.id && String(c.appointmentId) === String(a.id)) ||
    (String(c.clientId) === String(a.clientId) &&
     String(c.data).slice(0,10) === a.date &&
     String(c.hora) === a.start)) || null;
}

function statusDoPlano(plano){
  const s = saldoDoPlano(plano);
  const st = String(plano.status||'ativo').toLowerCase();
  if(st === 'cancelado')  return {chave:'cancelado', rotulo:'Cancelado', pill:'cancelado'};
  if(st === 'encerrado')  return {chave:'encerrado', rotulo:'Encerrado', pill:'cancelado'};
  if(s.restantes === 0)   return {chave:'sem_saldo', rotulo:'Sem saldo', pill:'cancelado'};
  if(s.diasParaVencer !== null && s.diasParaVencer < 0)
                          return {chave:'vencido',   rotulo:'Vencido',   pill:'cancelado'};
  if(s.diasParaVencer !== null && s.diasParaVencer <= PILATES_SETTINGS.diasVencimento)
                          return {chave:'vencendo',  rotulo:'A vencer',  pill:'agendado'};
  return {chave:'ativo', rotulo:'Ativo', pill:'concluido'};
}

function renderPlanosAluno(){
  const tbody = document.getElementById('tbody-planos-aluno');
  const vazio = document.getElementById('empty-planos-aluno');
  if(!tbody) return;

  const termo  = (document.getElementById('pil-busca-aluno')?.value || '').toLowerCase().trim();
  const filtro = document.getElementById('pil-filtro-status')?.value || 'ativos';

  let lista = (DB.studentPlans||[]).slice();

  lista = lista.filter(p=>{
    const st = statusDoPlano(p).chave;
    if(filtro === 'ativos')     return st === 'ativo' || st === 'vencendo';
    if(filtro === 'vencendo')   return st === 'vencendo' || st === 'sem_saldo' || st === 'vencido';
    if(filtro === 'encerrados') return st === 'encerrado' || st === 'cancelado';
    return true;
  });

  if(termo) lista = lista.filter(p => nomeCliente(p.clientId).toLowerCase().includes(termo));

  lista.sort((a,b)=> nomeCliente(a.clientId).localeCompare(nomeCliente(b.clientId)));

  const podeCheckin = hasPermission('pilates','criar');
  const podeEditar = hasPermission('pilates','editar');
  vazio.style.display = lista.length ? 'none' : 'block';
  tbody.innerHTML = lista.map(p=>{
    const s  = saldoDoPlano(p);
    const st = statusDoPlano(p);
    const cks = checkinsDo(p.clientId);
    const taxa = taxaPresenca(cks);
    const classeBarra = s.restantes === 0 ? ' esgotado' : s.restantes <= 3 ? ' baixo' : '';
    const vig = (p.dataInicio ? formatDateBR(String(p.dataInicio).slice(0,10)) : '—') +
                (p.dataFim ? ' a ' + formatDateBR(String(p.dataFim).slice(0,10)) : '');
    return `<tr>
      <td><strong>${escapeHtml(nomeCliente(p.clientId))}</strong></td>
      <td>${escapeHtml(p.nomePlano||'—')}<div style="font-size:11.5px;color:var(--cinza-texto)">${escapeHtml(String(p.frequenciaSemanal||'—'))}x por semana</div></td>
      <td style="min-width:130px">
        <strong>${s.restantes}</strong> de ${s.total}
        <div class="saldo-barra"><div class="saldo-fill${classeBarra}" style="width:${Math.min(100,s.percentual)}%"></div></div>
      </td>
      <td style="font-size:12.5px">${escapeHtml(vig)}<div><span class="pill ${st.pill}">${st.rotulo}</span></div></td>
      <td>${taxa === null ? '—' : taxa + '%'}</td>
      <td class="row-actions">
        ${podeCheckin ? `<button class="icon-btn" title="Check-in" onclick="openCheckinModal('${idJs(p.clientId)}')">✓</button>` : ''}
        <button class="icon-btn" title="Carteirinha" onclick="openCarteirinhaModal('${idJs(p.clientId)}')">🪪</button>
        <button class="icon-btn" title="Relatório" onclick="openRelatorioModal('${idJs(p.clientId)}')">📊</button>
        ${podeEditar ? `<button class="icon-btn" title="Editar plano" onclick="openPlanoAlunoModal('${idJs(p.id)}')">${ICON_EDIT}</button>` : ''}
      </td>
    </tr>`;
  }).join('');
}

function openPlanoAlunoModal(id){
  if(!hasPermission('pilates', id ? 'editar' : 'criar')){
    alert('Seu perfil não pode alterar planos de Pilates.'); return;
  }
  const p = id ? (DB.studentPlans||[]).find(x=>String(x.id)===String(id)) : null;
  if(id && !p){ alert('Plano não encontrado.'); return; }
  const hoje = hojeISO();
  /* Plano que nasceu de contrato assinado: valores, datas e turmas são os
     do contrato e não mudam aqui (correção = nova versão do contrato). */
  const doContrato = !!(p && p.contratoId);

  const catalogo = DB.pilatesPlans||[];
  const clientes = DB.clients.slice().sort((a,b)=>String(a.name).localeCompare(String(b.name)));
  const formas = ['Cartão recorrente','Boleto recorrente','PIX mensal','Cartão parcelado','Dinheiro','Convênio'];

  openModal({
    title: id ? 'Plano do aluno' : 'Contratar plano',
    bodyHtml: `
      <div class="field"><label>Aluno *</label>
        <select id="f-pa-cliente" ${id?'disabled':''}>
          <option value="">Selecione</option>
          ${clientes.map(c=>`<option value="${escapeAttr(c.id)}"${p&&String(p.clientId)===String(c.id)?' selected':''}>${escapeHtml(c.name)}</option>`).join('')}
        </select></div>

      <div class="field"><label>Plano do catálogo</label>
        <select id="f-pa-catalogo" onchange="preencherDoPlanoBase()">
          <option value="">Personalizado</option>
          ${catalogo.map(c=>`<option value="${escapeAttr(c.id)}"${p&&String(p.planoId)===String(c.id)?' selected':''}>${escapeHtml(c.nome)}</option>`).join('')}
        </select>
        <p class="password-hint">Escolher um plano do catálogo preenche nome, frequência e valor. Você pode ajustar depois.</p>
      </div>

      <div class="field"><label>Nome do plano *</label>
        <input id="f-pa-nome" maxlength="120" value="${escapeAttr(p?.nomePlano||'')}" placeholder="Ex.: Pilates 2x por semana"></div>

      <div class="field-row">
        <div class="field"><label>Frequência semanal</label>
          <input type="number" id="f-pa-freq" min="1" max="7" value="${escapeAttr(String(normNum(p?.frequenciaSemanal)||2))}"></div>
        <div class="field"><label>Aulas contratadas *</label>
          <input type="number" id="f-pa-total" min="1" max="1000" value="${escapeAttr(String(normNum(p?.aulasContratadas)||24))}"></div>
      </div>

      <div class="field-row">
        <div class="field"><label>Início</label>
          <input type="date" id="f-pa-inicio" value="${escapeAttr(String(p?.dataInicio||hoje).slice(0,10))}"></div>
        <div class="field"><label>Término</label>
          <input type="date" id="f-pa-fim" value="${escapeAttr(String(p?.dataFim||'').slice(0,10))}"></div>
      </div>

      <div class="field-row">
        <div class="field"><label>Valor (R$)</label>
          <input type="number" id="f-pa-valor" min="0" step="0.01" value="${escapeAttr(String(normNum(p?.valor)))}"></div>
        <div class="field"><label>Forma de pagamento</label>
          <select id="f-pa-pag">
            ${formas.map(o=>`<option${p&&p.formaPagamento===o?' selected':''}>${o}</option>`).join('')}
          </select></div>
      </div>

      <div class="field"><label>Situação</label>
        <select id="f-pa-status">
          ${['ativo','encerrado','cancelado'].map(o=>
            `<option value="${o}"${String(p?.status||'ativo')===o?' selected':''}>${o[0].toUpperCase()+o.slice(1)}</option>`).join('')}
        </select></div>

      <div class="field"><label>Observações</label>
        <textarea id="f-pa-obs" rows="2" maxlength="2000">${escapeHtml(p?.observacoes||'')}</textarea></div>

      ${doContrato ? `<div class="agenda-rule-note">Plano do contrato <b>${escapeHtml(p.contratoNumero||'')}</b>.
        Valores, datas e turmas seguem o contrato assinado; aqui só as observações podem ser alteradas.
        Para corrigir, emita uma nova versão do contrato.</div>` : ''}
      ${id ? `<div class="agenda-rule-note">
        ${saldoDoPlano(p).usadas} aula(s) já consumida(s). Esse número é calculado pelo servidor
        a partir dos check-ins e não pode ser editado à mão.
      </div>` : ''}
    `,
    onSave: async ()=>{
      if(doContrato){
        Object.assign((DB.studentPlans||[]).find(x=>String(x.id)===String(id)), {observacoes: document.getElementById('f-pa-obs').value.trim()});
        const r = await save('studentPlans'); if(!r.ok) return;
        closeModal(); renderPilates(); return;
      }
      const clientId = document.getElementById('f-pa-cliente').value;
      const nome = document.getElementById('f-pa-nome').value.trim();
      const total = Number(document.getElementById('f-pa-total').value)||0;
      if(!clientId){ fieldError('f-pa-cliente','Escolha o aluno'); return; }
      if(!nome){ fieldError('f-pa-nome'); return; }
      if(total < 1){ fieldError('f-pa-total','Mínimo 1'); return; }

      const inicio = document.getElementById('f-pa-inicio').value;
      const fim    = document.getElementById('f-pa-fim').value;
      if(inicio && fim && fim < inicio){
        fieldError('f-pa-fim','Fim antes do início'); return;
      }

      const rec = {
        clientId, planoId: document.getElementById('f-pa-catalogo').value,
        nomePlano: nome,
        frequenciaSemanal: Number(document.getElementById('f-pa-freq').value)||0,
        aulasContratadas: total,
        dataInicio: inicio, dataFim: fim,
        valor: Number(document.getElementById('f-pa-valor').value)||0,
        formaPagamento: document.getElementById('f-pa-pag').value,
        status: document.getElementById('f-pa-status').value,
        observacoes: document.getElementById('f-pa-obs').value.trim()
      };

      if(id){
        Object.assign((DB.studentPlans||[]).find(x=>String(x.id)===String(id)), rec);
        const r = await save('studentPlans'); if(!r.ok) return;
      }else{
        const novo = {id:uid(), ...rec, aulasUtilizadas:0, criadoEm:new Date().toISOString()};
        DB.studentPlans.push(novo);
        const r = await save('studentPlans'); if(!r.ok) return;
        DB.timeline.push({
          id:uid(), clientId, data:inicio||hoje, hora:'', tipo:'plano',
          staffId: CURRENT_USER_ID||'',
          titulo:'Plano contratado · ' + nome,
          descricao:`${total} aulas · ${money(rec.valor)} · ${rec.formaPagamento}`,
          referenciaId:novo.id, criadoEm:new Date().toISOString()
        });
        await save('timeline');
      }
      closeModal(); renderPilates();
    },
    onDelete: id && !doContrato && hasPermission('pilates','excluir') ? async ()=>{
      if((DB.checkins||[]).some(c=>String(c.planoAlunoId)===String(id))){
        alert('Este plano já tem check-ins registrados. Marque como "Encerrado" em vez de excluir, para preservar o histórico de frequência.');
        return false;
      }
      DB.studentPlans = (DB.studentPlans||[]).filter(x=>String(x.id)!==String(id));
      await save('studentPlans'); renderPilates(); return true;
    } : null
  });
  if(doContrato) document.querySelectorAll('#modal-body input, #modal-body select').forEach(el=>{ el.disabled = true; });
}

function preencherDoPlanoBase(){
  const id = document.getElementById('f-pa-catalogo').value;
  if(!id) return;
  const base = (DB.pilatesPlans||[]).find(p=>String(p.id)===String(id));
  if(!base) return;
  document.getElementById('f-pa-nome').value = base.nome || '';
  const freq = parseInt(String(base.frequencia).replace(/\D/g,''),10);
  if(freq) document.getElementById('f-pa-freq').value = freq;
  const meses = pilatesCycleMonths(base.ciclo);
  if(freq) document.getElementById('f-pa-total').value = freq * 4 * meses;
  document.getElementById('f-pa-valor').value = (Number(base.valorMensal)||0) * meses;
  const ini = document.getElementById('f-pa-inicio').value || hojeISO();
  const d = new Date(ini + 'T12:00:00');
  d.setMonth(d.getMonth() + meses);
  document.getElementById('f-pa-fim').value = fmtDate(d);
}

/* =========================================================
   CHECK-IN DE PRESENÇA (gravado pela RPC registrar_checkin)
   ========================================================= */

let checkinSituacao = 'presente';
let checkinAlunoId = null;
const ACCESS_SITUACOES = ['presente','falta_justificada','falta_sem_aviso','reposicao'];

function selecionarSituacao(s){
  checkinSituacao = s;
  document.querySelectorAll('.btn-situacao').forEach(b=>{
    const sel = b.dataset.sit === s;
    b.classList.toggle('sel', sel);
    ACCESS_SITUACOES.forEach(x=> b.classList.remove('sel-'+x));
    if(sel) b.classList.add('sel-'+s);
  });
  atualizarAvisoCheckin();
}

function atualizarAvisoCheckin(){
  const aviso = document.getElementById('ck-aviso');
  if(!aviso || !checkinAlunoId) return;
  const plano = planoAtivoDo(checkinAlunoId);
  const consome = consomeAula(checkinSituacao);

  if(!plano){
    aviso.className = 'agenda-rule-note';
    aviso.textContent = 'Aluno sem plano ativo. A presença será registrada no histórico, mas nenhuma aula é descontada.';
    return;
  }
  const s = saldoDoPlano(plano);
  if(consome && s.restantes === 0){
    aviso.className = 'agenda-rule-error active';
    aviso.textContent = 'O plano está sem saldo. Registrar esta presença deixará o saldo negativo — renove o plano ou marque como reposição.';
    return;
  }
  aviso.className = 'agenda-rule-note';
  aviso.textContent = consome
    ? `Esta opção desconta 1 aula. Saldo depois: ${Math.max(0, s.restantes - 1)} de ${s.total}.`
    : `Esta opção não desconta aula. Saldo segue em ${s.restantes} de ${s.total}.`;
}

function openCheckinModal(clientId, contexto){
  if(!hasPermission('pilates','criar')){
    alert('Seu perfil não pode registrar check-in.'); return;
  }
  checkinAlunoId = clientId || null;
  checkinSituacao = 'presente';
  const ctx = contexto || {};

  const comPlano = new Set((DB.studentPlans||[])
    .filter(p=>['ativo','vencendo'].includes(statusDoPlano(p).chave))
    .map(p=>String(p.clientId)));
  const clientes = DB.clients.slice().sort((a,b)=>{
    const pa = comPlano.has(String(a.id)) ? 0 : 1;
    const pb = comPlano.has(String(b.id)) ? 0 : 1;
    return pa !== pb ? pa - pb : String(a.name).localeCompare(String(b.name));
  });

  const agora = new Date();
  const horaAgora = `${String(agora.getHours()).padStart(2,'0')}:${String(agora.getMinutes()).padStart(2,'0')}`;
  const profs = DB.staff.filter(s=>s.active !== false);
  const modalidades = ['Pilates','Pilates solo','Pilates aparelhos','Fisioterapia','Avaliação'];

  openModal({
    title: 'Check-in de presença',
    saveLabel: 'Registrar',
    bodyHtml: `
      <div class="field"><label>Aluno *</label>
        <select id="f-ck-cliente" onchange="checkinAlunoId=this.value;renderFichaCheckin()">
          <option value="">Selecione o aluno</option>
          ${clientes.map(c=>`<option value="${escapeAttr(c.id)}"${String(clientId)===String(c.id)?' selected':''}>${escapeHtml(c.name)}${comPlano.has(String(c.id))?' — com plano':''}</option>`).join('')}
        </select></div>

      <div id="ck-ficha"></div>

      <div class="field-row">
        <div class="field"><label>Data</label><input type="date" id="f-ck-data" value="${escapeAttr(ctx.date||hojeISO())}"></div>
        <div class="field"><label>Horário</label><input type="time" id="f-ck-hora" value="${escapeAttr(ctx.start||horaAgora)}"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>Professor</label>
          <select id="f-ck-prof">
            <option value="">Não informado</option>
            ${profs.map(s=>`<option value="${escapeAttr(s.id)}"${String(ctx.staffId||CURRENT_USER_ID)===String(s.id)?' selected':''}>${escapeHtml(s.name)}</option>`).join('')}
          </select></div>
        <div class="field"><label>Modalidade</label>
          <select id="f-ck-mod">
            ${modalidades.map(o=>`<option${ctx.modalidade===o?' selected':''}>${o}</option>`).join('')}
          </select></div>
      </div>

      <div class="field"><label>Situação</label>
        <div class="situacoes">
          ${ACCESS_SITUACOES.map(s=>`
            <button type="button" class="btn-situacao${s==='presente'?' sel sel-presente':''}"
                    data-sit="${s}" onclick="selecionarSituacao('${s}')">
              <span class="bolinha" style="background:${SITUACOES[s].cor}"></span>
              ${SITUACOES[s].rotulo}
            </button>`).join('')}
        </div>
      </div>

      <div id="ck-aviso" class="agenda-rule-note">Escolha o aluno para ver o saldo.</div>
      <div class="field"><label>Observações da sessão</label>
        <textarea id="f-ck-obs" rows="2" maxlength="2000" placeholder="O que foi trabalhado, intercorrências..."></textarea></div>
    `,
    onSave: ()=> registrarCheckinNoServidor(ctx)
  });

  renderFichaCheckin();
}

function renderFichaCheckin(){
  const alvo = document.getElementById('ck-ficha');
  if(!alvo) return;
  if(!checkinAlunoId){ alvo.innerHTML = ''; atualizarAvisoCheckin(); return; }

  const c = DB.clients.find(x=>String(x.id)===String(checkinAlunoId));
  if(!c){ alvo.innerHTML = ''; return; }
  const plano = planoAtivoDo(checkinAlunoId);
  const s = saldoDoPlano(plano);
  const ultima = ultimaPresenca(checkinAlunoId);
  const cor = corSegura(c.color, '');

  alvo.innerHTML = htmlAlertaClinico(checkinAlunoId) + `
    <div class="ficha-aluno">
      <div class="avatar"${c.foto?` data-foto="${escapeAttr(c.foto)}"`:''} style="${cor?`background:linear-gradient(145deg, ${cor}, ${cor}cc)`:''}">${escapeHtml(iniciais(c.name))}</div>
      <div class="info">
        <div class="nome">${escapeHtml(c.name)}</div>
        <div class="sub">${plano ? escapeHtml(plano.nomePlano||'Plano') : 'Sem plano ativo'}${ultima ? ' · última presença em ' + formatDateBR(ultima) : ''}</div>
      </div>
      ${plano ? `<div class="num">${s.restantes}<small>aulas restantes</small></div>` : ''}
    </div>`;
  carregarFotos(alvo);
  atualizarAvisoCheckin();
}

async function registrarCheckinNoServidor(ctx){
  if(!checkinAlunoId){ fieldError('f-ck-cliente','Escolha o aluno'); return; }

  const plano = planoAtivoDo(checkinAlunoId);
  const data = document.getElementById('f-ck-data').value || hojeISO();
  const hora = document.getElementById('f-ck-hora').value || '';

  const jaTem = (DB.checkins||[]).some(c =>
    String(c.clientId)===String(checkinAlunoId) &&
    String(c.data).slice(0,10)===data && String(c.hora)===hora);
  if(jaTem){
    const aviso = document.getElementById('ck-aviso');
    aviso.className = 'agenda-rule-error active';
    aviso.textContent = 'Este aluno já tem registro neste dia e horário.';
    return;
  }

  btnSave.textContent = 'Registrando...';

  const dados = {
    clientId: checkinAlunoId,
    planoAlunoId: plano ? plano.id : '',
    appointmentId: (ctx && ctx.appointmentId) || '',
    data, hora,
    staffId: document.getElementById('f-ck-prof').value,
    modalidade: document.getElementById('f-ck-mod').value,
    situacao: checkinSituacao,
    origem: (ctx && ctx.origem) || 'manual',
    observacoes: document.getElementById('f-ck-obs').value.trim()
  };

  const resp = await rpc('registrar_checkin', {dados});
  btnSave.textContent = 'Registrar';

  if(!resp.ok || !resp.dados || !resp.dados.sucesso){
    const msg = (resp.dados && resp.dados.erro) || resp.erro || 'Não foi possível registrar.';
    const aviso = document.getElementById('ck-aviso');
    if(aviso){ aviso.className = 'agenda-rule-error active'; aviso.textContent = msg; }
    else alert(msg);
    return;
  }

  /* O servidor já gravou check-in, evento da linha do tempo e saldo:
     incorpora as versões dele (assim nada é reenviado depois). */
  incorporarRegistro('checkins', resp.dados.checkin);
  incorporarRegistro('timeline', resp.dados.timeline);
  if(resp.dados.plano) incorporarRegistro('studentPlans', resp.dados.plano);

  closeModal();
  if(document.getElementById('view-pilates').classList.contains('active')) renderPilates();
  if(document.getElementById('view-calendario').classList.contains('active')) renderCalendar();
}

/* =========================================================
   PAINEL DE FREQUÊNCIA E ALERTAS
   ========================================================= */

function mesAtualISO(){ const n=new Date(); return `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,'0')}`; }

function calcularAlertas(){
  const hoje = hojeISO();
  const semAula = [], vencendo = [], baixaFreq = [];

  (DB.studentPlans||[]).forEach(p=>{
    const st = statusDoPlano(p);
    if(st.chave === 'encerrado' || st.chave === 'cancelado') return;
    const s = saldoDoPlano(p);
    const nome = nomeCliente(p.clientId);

    if(st.chave === 'vencendo' || st.chave === 'vencido' || st.chave === 'sem_saldo'){
      vencendo.push({
        clientId:p.clientId, nome, planoId:p.id,
        urgente: st.chave !== 'vencendo',
        detalhe: st.chave === 'sem_saldo' ? 'Sem aulas restantes'
               : st.chave === 'vencido'   ? 'Plano vencido em ' + formatDateBR(String(p.dataFim).slice(0,10))
               : `Vence em ${s.diasParaVencer} dia(s) · ${s.restantes} aula(s) restante(s)`
      });
    }

    const ultima = ultimaPresenca(p.clientId);
    const dias = ultima ? diasEntre(ultima, hoje) : null;
    if(st.chave !== 'sem_saldo' && dias !== null && dias >= PILATES_SETTINGS.diasSemAula){
      semAula.push({clientId:p.clientId, nome, urgente: dias >= PILATES_SETTINGS.diasSemAula*2,
                    detalhe:`Última aula há ${dias} dias, em ${formatDateBR(ultima)}`});
    }
    if(!ultima && p.dataInicio){
      const d = diasEntre(String(p.dataInicio).slice(0,10), hoje);
      if(d !== null && d >= PILATES_SETTINGS.diasSemAula){
        semAula.push({clientId:p.clientId, nome, urgente:true,
                      detalhe:`Contratou há ${d} dias e ainda não fez nenhuma aula`});
      }
    }

    const cks = checkinsDo(p.clientId);
    const taxa = taxaPresenca(cks);
    if(taxa !== null && cks.length >= 4 && taxa < PILATES_SETTINGS.frequenciaMinima){
      baixaFreq.push({clientId:p.clientId, nome, urgente: taxa < 40,
                      detalhe:`Taxa de presença de ${taxa}% nas últimas ${cks.length} aulas`});
    }
  });

  const faltaRecorrente = [];
  const vistos = new Set();
  (DB.checkins||[]).forEach(c=>{
    const k = String(c.clientId);
    if(vistos.has(k)) return;
    vistos.add(k);
    const n = faltasSeguidas(k);
    if(n >= FALTAS_SEGUIDAS_ALERTA){
      faltaRecorrente.push({
        clientId: k, nome: nomeCliente(k), urgente: n >= FALTAS_SEGUIDAS_ALERTA + 1,
        detalhe: `${n} faltas seguidas, sem nenhuma presença desde então`
      });
    }
  });

  return {semAula, vencendo, baixaFreq, faltaRecorrente};
}

function htmlGrupoAlerta(titulo, itens, icone){
  if(!itens.length) return '';
  return `
    <div class="alerta-grupo">
      <div class="alerta-titulo">${icone} ${escapeHtml(titulo)}
        <span class="alerta-contagem">${itens.length}</span></div>
      <div class="alerta-lista">
        ${itens.map(a=>`
          <div class="alerta ${a.urgente?'urgente':'atencao'}">
            <div>
              <div class="nome">${escapeHtml(a.nome)}</div>
              <div class="detalhe">${escapeHtml(a.detalhe)}</div>
            </div>
            <div class="acoes">
              <button class="btn btn-ghost btn-icon" title="Abrir ficha"
                onclick="openClientModal('${idJs(a.clientId)}')">Ficha</button>
              ${a.planoId ? `<button class="btn btn-ghost btn-icon" title="Editar plano"
                onclick="openPlanoAlunoModal('${idJs(a.planoId)}')">Plano</button>` : ''}
              <button class="btn btn-ghost btn-icon" title="Chamar no WhatsApp"
                onclick="openWhatsAppClient('${idJs(a.clientId)}')">💬</button>
            </div>
          </div>`).join('')}
      </div>
    </div>`;
}

function renderPainelPilates(){
  const mes = mesAtualISO();
  const planos = DB.studentPlans||[];

  const ativos = planos.filter(p=>['ativo','vencendo'].includes(statusDoPlano(p).chave));
  const idsAtivos = new Set(ativos.map(p=>String(p.clientId)));

  const doMes = (DB.checkins||[]).filter(c=>String(c.data).slice(0,7) === mes);
  const aulasMes = doMes.filter(c=>c.situacao==='presente').length;
  const taxa = taxaPresenca(doMes);

  const alertas = calcularAlertas();

  const set = (id,v)=>{ const el=document.getElementById(id); if(el) el.textContent = v; };
  set('pil-alunos-ativos', idsAtivos.size);
  set('pil-aulas-mes', aulasMes);
  set('pil-taxa', taxa === null ? '—' : taxa + '%');
  set('pil-vencendo', alertas.vencendo.length);

  const area = document.getElementById('pil-alertas');
  if(!area) return;

  const blocos = htmlGrupoAlerta('Planos a renovar', alertas.vencendo, '📅')
               + htmlGrupoAlerta('Alunos ausentes', alertas.semAula, '🔔')
               + htmlGrupoAlerta('Faltas seguidas', alertas.faltaRecorrente, '⚠️')
               + htmlGrupoAlerta('Frequência baixa', alertas.baixaFreq, '📉');

  area.innerHTML = blocos || `
    <div class="vazio-sec">
      Nenhum alerta no momento. Planos em dia e alunos frequentando.
    </div>`;
}

/* =========================================================
   CARTEIRINHA DIGITAL (9:16)
   ========================================================= */

const QR_PREFIXO = 'ARABESK';

function conteudoQR(cliente, plano){
  return [QR_PREFIXO + ':' + cliente.id,
          cliente.name || '',
          plano ? (plano.nomePlano || '') : 'Sem plano'].join('|');
}

function codigoCurto(clientId){
  return String(clientId).replace(/[^a-zA-Z0-9]/g,'').slice(-6).toUpperCase().padStart(6,'0');
}

function htmlCarteirinha(clientId){
  const c = DB.clients.find(x=>String(x.id)===String(clientId));
  if(!c) return '<div class="vazio-sec">Aluno não encontrado.</div>';

  const plano = planoAtivoDo(clientId);
  const s = saldoDoPlano(plano);
  const st = plano ? statusDoPlano(plano) : null;
  const cks = checkinsDo(clientId);
  const taxa = taxaPresenca(cks);
  const vencido = st && ['vencido','sem_saldo','encerrado','cancelado'].includes(st.chave);

  let qr = '';
  try{ qr = QR.svg(conteudoQR(c, plano), 148, 2); }
  catch(e){ qr = '<div style="width:148px;height:148px;display:flex;align-items:center;justify-content:center;color:#666;font-size:11px;text-align:center">Não foi possível gerar o código</div>'; }

  return `
    <div class="carteirinha" id="carteirinha-render">
      <div class="cart-topo">
        <div class="cart-marca">arabesk<small>FISIOTERAPIA &amp; SAÚDE</small></div>
        <div class="cart-selo${vencido?' vencido':''}">${escapeHtml(st ? st.rotulo : 'Sem plano')}</div>
      </div>

      <div class="cart-aluno">
        <div class="cart-avatar">${escapeHtml(iniciais(c.name))}</div>
        <div class="cart-nome">${escapeHtml(c.name)}</div>
        <div class="cart-plano">${escapeHtml(plano ? (plano.nomePlano||'Plano') : 'Sem plano ativo')}</div>

        <div class="cart-qr">${qr}</div>
        <div class="cart-codigo">${escapeHtml(codigoCurto(c.id))}</div>
      </div>

      <div class="cart-rodape">
        <div class="cart-dado">
          <div class="v">${plano ? s.restantes : '—'}</div>
          <div class="r">Aulas</div>
        </div>
        <div class="cart-dado">
          <div class="v">${taxa === null ? '—' : taxa + '%'}</div>
          <div class="r">Presença</div>
        </div>
        <div class="cart-dado">
          <div class="v" style="font-size:13px">${plano && plano.dataFim ? formatDateBR(String(plano.dataFim).slice(0,10)) : '—'}</div>
          <div class="r">Válido até</div>
        </div>
      </div>
    </div>`;
}

function openCarteirinhaModal(clientId){
  const c = DB.clients.find(x=>String(x.id)===String(clientId));
  if(!c){ alert('Aluno não encontrado.'); return; }

  openModal({
    title: 'Carteirinha digital',
    onSave: null,
    bodyHtml: `
      <div class="carteirinha-area">
        ${htmlCarteirinha(clientId)}
        <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center;">
          <button type="button" class="btn btn-ghost" onclick="baixarCarteirinha('${idJs(clientId)}')">Baixar imagem</button>
          <button type="button" class="btn btn-ghost" onclick="window.print()">Imprimir</button>
          <button type="button" class="btn btn-ghost" onclick="enviarCarteirinhaWhats('${idJs(clientId)}')">Enviar no WhatsApp</button>
        </div>
        <p class="password-hint" style="text-align:center;max-width:320px;">
          O aluno apresenta este código na recepção. O número abaixo do QR serve
          para digitar caso a câmera não leia.
        </p>
      </div>`
  });
}

async function baixarCarteirinha(clientId){
  const c = DB.clients.find(x=>String(x.id)===String(clientId));
  const el = document.getElementById('carteirinha-render');
  if(!el || !c) return;

  const L = 1080, A = 1920;
  try{
    const larg = el.offsetWidth || 310, alt = el.offsetHeight || 551;
    const clone = el.cloneNode(true);
    clone.style.width = larg + 'px';
    clone.style.height = alt + 'px';
    clone.style.margin = '0';

    const estilos = [...document.styleSheets].map(ss=>{
      try{ return [...ss.cssRules].map(r=>r.cssText).join('\n'); }catch(e){ return ''; }
    }).join('\n');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${larg}" height="${alt}">
      <foreignObject width="100%" height="100%">
        <div xmlns="http://www.w3.org/1999/xhtml"><style>${estilos}</style>${clone.outerHTML}</div>
      </foreignObject></svg>`;

    const img = new Image();
    await new Promise((ok,err)=>{
      img.onload = ok; img.onerror = ()=> err(new Error('render'));
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    });

    const cv = document.createElement('canvas');
    cv.width = L; cv.height = A;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#0E7C63'; ctx.fillRect(0,0,L,A);
    ctx.drawImage(img, 0, 0, L, A);

    const a = document.createElement('a');
    a.download = 'carteirinha-' + String(c.name||'aluno').normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[^a-zA-Z0-9]+/g,'-').toLowerCase() + '.png';
    a.href = cv.toDataURL('image/png');
    a.click();
  }catch(e){
    alert('Este navegador não permite gerar a imagem direto. Use "Imprimir" e escolha "Salvar como PDF".');
  }
}

function enviarCarteirinhaWhats(clientId){
  const c = DB.clients.find(x=>String(x.id)===String(clientId));
  if(!c || !cleanPhone(c.phone)){ alert('Aluno sem WhatsApp cadastrado.'); return; }
  const plano = planoAtivoDo(clientId);
  const s = saldoDoPlano(plano);
  const texto = [
    `Olá ${c.name}! Aqui está o seu código de acesso do estúdio.`,
    '',
    `*Código:* ${codigoCurto(c.id)}`,
    plano ? `*Plano:* ${plano.nomePlano||'Pilates'}` : '',
    plano ? `*Aulas restantes:* ${s.restantes} de ${s.total}` : '',
    plano && plano.dataFim ? `*Válido até:* ${formatDateBR(String(plano.dataFim).slice(0,10))}` : '',
    '',
    'Apresente este código na recepção antes da aula.'
  ].filter(Boolean).join('\n');
  window.open(whatsappLink(c.phone, texto), '_blank', 'noopener');
}

/* =========================================================
   SCANNER DE QR CODE
   ========================================================= */

let scannerStream = null, scannerLoop = null;

function pararScanner(){
  if(scannerLoop){ cancelAnimationFrame(scannerLoop); scannerLoop = null; }
  if(scannerStream){ scannerStream.getTracks().forEach(t=>t.stop()); scannerStream = null; }
}

function alunoDoCodigo(texto){
  const t = String(texto||'').trim();
  if(!t) return null;

  if(t.toUpperCase().startsWith(QR_PREFIXO + ':')){
    const id = t.slice(QR_PREFIXO.length+1).split('|')[0].trim();
    return DB.clients.find(c=>String(c.id)===id) || null;
  }
  const curto = t.replace(/[^a-zA-Z0-9]/g,'').toUpperCase();
  if(curto.length >= 4){
    const achados = DB.clients.filter(c=>codigoCurto(c.id) === curto.padStart(6,'0'));
    if(achados.length === 1) return achados[0];
  }
  return null;
}

function openScannerModal(){
  if(!hasPermission('pilates','criar')){
    alert('Seu perfil não pode registrar check-in.'); return;
  }
  const seguro = window.isSecureContext !== false;
  const temCamera = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  const temDetector = typeof window.BarcodeDetector !== 'undefined';

  openModal({
    title: 'Ler carteirinha',
    onSave: null,
    bodyHtml: `
      ${(temCamera && seguro) ? `
        <div class="scanner-palco">
          <video id="scanner-video" playsinline muted></video>
          <div class="scanner-mira"><i></i></div>
          <div class="scanner-msg" id="scanner-msg">Iniciando a câmera...</div>
        </div>` : `
        <div class="agenda-rule-note">
          ${!seguro
            ? 'A câmera só funciona em endereços https://. Use o código do aluno abaixo.'
            : 'Este navegador não disponibiliza a câmera. Use o código do aluno abaixo.'}
        </div>`}

      <div class="field">
        <label>Código do aluno</label>
        <input type="text" id="scanner-codigo" placeholder="Os 6 caracteres abaixo do QR"
               style="text-transform:uppercase;letter-spacing:.14em;font-size:17px;text-align:center"
               onkeydown="if(event.key==='Enter'){event.preventDefault();buscarPorCodigo();}">
      </div>
      <button type="button" class="btn btn-primary" style="width:100%;justify-content:center"
              onclick="buscarPorCodigo()">Buscar aluno</button>
      <div id="scanner-resultado" style="margin-top:14px"></div>
      ${(temCamera && seguro && !temDetector) ? `
        <p class="password-hint">
          A leitura automática precisa de um navegador com suporte a código de barras
          (Chrome ou Edge atualizados). Nos demais, digite o código.
        </p>` : ''}
    `
  });

  if(temCamera && seguro) iniciarScanner();
}

async function iniciarScanner(){
  const video = document.getElementById('scanner-video');
  const msg = document.getElementById('scanner-msg');
  if(!video) return;

  try{
    scannerStream = await navigator.mediaDevices.getUserMedia({
      video:{facingMode:'environment'}, audio:false
    });
    video.srcObject = scannerStream;
    await video.play();
  }catch(e){
    if(msg) msg.textContent = 'Não foi possível abrir a câmera. Digite o código abaixo.';
    return;
  }

  if(typeof window.BarcodeDetector === 'undefined'){
    if(msg) msg.textContent = 'Aponte para o QR e digite o código abaixo.';
    return;
  }

  const detector = new window.BarcodeDetector({formats:['qr_code']});
  if(msg) msg.textContent = 'Aponte a câmera para o QR da carteirinha';

  const ler = async ()=>{
    if(!scannerStream) return;
    try{
      const achados = await detector.detect(video);
      if(achados && achados.length){
        const aluno = alunoDoCodigo(achados[0].rawValue);
        if(aluno){
          pararScanner();
          mostrarAlunoLido(aluno);
          return;
        }
        if(msg) msg.textContent = 'Código lido, mas o aluno não está cadastrado.';
      }
    }catch(e){ /* quadro ruim: tenta o próximo */ }
    scannerLoop = requestAnimationFrame(ler);
  };
  scannerLoop = requestAnimationFrame(ler);
}

function buscarPorCodigo(){
  const campo = document.getElementById('scanner-codigo');
  const aluno = alunoDoCodigo(campo.value);
  if(!aluno){
    const alvo = document.getElementById('scanner-resultado');
    alvo.className = 'agenda-rule-error active';
    alvo.textContent = 'Nenhum aluno com esse código. Confira os 6 caracteres da carteirinha.';
    return;
  }
  pararScanner();
  mostrarAlunoLido(aluno);
}

function mostrarAlunoLido(cliente){
  const plano = planoAtivoDo(cliente.id);
  const s = saldoDoPlano(plano);
  const alvo = document.getElementById('scanner-resultado');
  if(!alvo) return;

  alvo.className = '';
  alvo.innerHTML = `
    ${htmlAlertaClinico(cliente.id)}
    <div class="ficha-aluno">
      <div class="avatar"${cliente.foto?` data-foto="${escapeAttr(cliente.foto)}"`:''}>${escapeHtml(iniciais(cliente.name))}</div>
      <div class="info">
        <div class="nome">${escapeHtml(cliente.name)}</div>
        <div class="sub">${plano ? escapeHtml(plano.nomePlano||'Plano') : 'Sem plano ativo'}</div>
      </div>
      ${plano ? `<div class="num">${s.restantes}<small>restantes</small></div>` : ''}
    </div>
    ${plano && s.restantes === 0 ? `
      <div class="agenda-rule-error active">Plano sem saldo. Renove antes de registrar a presença.</div>` : ''}
    <div style="display:flex;gap:10px">
      <button type="button" class="btn btn-ghost" style="flex:1;justify-content:center"
              onclick="voltarAoScanner()">Ler outro</button>
      <button type="button" class="btn btn-primary" style="flex:1;justify-content:center"
              onclick="confirmarPresencaLida('${idJs(cliente.id)}')">Confirmar presença</button>
    </div>`;
  carregarFotos(alvo);
}

function voltarAoScanner(){
  const campo = document.getElementById('scanner-codigo');
  if(campo) campo.value = '';
  const alvo = document.getElementById('scanner-resultado');
  if(alvo){ alvo.innerHTML=''; alvo.className=''; }
  if(navigator.mediaDevices && window.isSecureContext !== false) iniciarScanner();
}

function confirmarPresencaLida(clientId){
  closeModal();
  openCheckinModal(clientId, {origem:'qrcode'});
}

/* =========================================================
   RELATÓRIO DO ALUNO
   ========================================================= */

const MEDIDAS = [
  {campo:'escalaDor',    rotulo:'Dor',          menorMelhor:true},
  {campo:'mobilidade',   rotulo:'Mobilidade',   menorMelhor:false},
  {campo:'flexibilidade',rotulo:'Flexibilidade',menorMelhor:false},
  {campo:'equilibrio',   rotulo:'Equilíbrio',   menorMelhor:false},
  {campo:'postura',      rotulo:'Postura',      menorMelhor:false},
  {campo:'forcaMuscular',rotulo:'Força',        menorMelhor:false}
];

function sparkline(valores){
  if(valores.length < 2) return '';
  const L = 100, A = 34, pad = 3;
  const passo = (L - pad*2) / (valores.length - 1);
  const y = (v)=> A - pad - (Math.max(0,Math.min(10,v)) / 10) * (A - pad*2);
  const pontos = valores.map((v,i)=> [pad + i*passo, y(v)]);
  const d = pontos.map((p,i)=> (i?'L':'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  const ultimo = pontos[pontos.length-1];

  return `<svg viewBox="0 0 ${L} ${A}" preserveAspectRatio="none" role="img" aria-hidden="true">
    <path d="${d}" fill="none" stroke="#0E7C63" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
    <circle cx="${ultimo[0].toFixed(1)}" cy="${ultimo[1].toFixed(1)}" r="3"
            fill="#0E7C63" stroke="#fff" stroke-width="1.5"/>
  </svg>`;
}

function htmlRelatorio(clientId){
  const c = DB.clients.find(x=>String(x.id)===String(clientId));
  if(!c) return '<div class="vazio-sec">Aluno não encontrado.</div>';

  const avs = avaliacoesDo(clientId).slice().reverse();
  const cks = checkinsDo(clientId);
  const plano = planoAtivoDo(clientId);
  const s = saldoDoPlano(plano);
  const taxa = taxaPresenca(cks);
  const presentes = cks.filter(x=>x.situacao==='presente').length;
  const faltas = cks.filter(x=>x.situacao==='falta_sem_aviso').length;
  const justificadas = cks.filter(x=>x.situacao==='falta_justificada').length;

  const evolucao = !avs.length ? '<div class="vazio-sec">Nenhuma avaliação registrada.</div>' : `
    <div class="rel-multiplos">
      ${MEDIDAS.map(m=>{
        const serie = avs.filter(a=> a[m.campo] !== undefined && a[m.campo] !== '').map(a=>normNum(a[m.campo]));
        if(!serie.length) return '';
        const atual = serie[serie.length-1];
        const inicial = serie[0];
        const bruto = atual - inicial;
        const ganho = m.menorMelhor ? -bruto : bruto;
        const classe = serie.length<2 ? 'igual' : ganho>0 ? 'melhora' : ganho<0 ? 'piora' : 'igual';
        const texto = serie.length<2 ? 'sem comparativo'
                    : ganho===0 ? 'sem mudança'
                    : `${ganho>0?'melhora':'piora'} de ${Math.abs(bruto)} ponto${Math.abs(bruto)>1?'s':''}`;
        return `
          <div class="rel-medida">
            <div class="topo">
              <span class="rot">${escapeHtml(m.rotulo)}</span>
              <span class="val">${atual}</span>
            </div>
            <div class="delta ${classe}">${escapeHtml(texto)}</div>
            ${sparkline(serie)}
          </div>`;
      }).join('')}
    </div>
    <p class="password-hint" style="margin-top:8px">
      Escala de 0 a 10 em todas as medidas. Em dor, valor menor é melhor;
      nas demais, maior é melhor. A linha mostra a ordem cronológica das avaliações.
    </p>`;

  const tabelaDor = !avs.length ? '' : `
    <table class="rel-tabela">
      <thead><tr><th>Data</th><th>Avaliação</th><th>Dor</th><th>Observações</th></tr></thead>
      <tbody>
        ${avs.slice().reverse().map(a=>`
          <tr>
            <td>${formatDateBR(String(a.data||'').slice(0,10))}</td>
            <td>${escapeHtml(TIPOS_AVALIACAO[a.tipo]||'Avaliação')}</td>
            <td>${a.escalaDor===''||a.escalaDor===undefined ? '—' : normNum(a.escalaDor)}</td>
            <td>${escapeHtml(a.observacoesFisio||'—')}</td>
          </tr>`).join('')}
      </tbody>
    </table>`;

  const ultimas = cks.slice(0,14);
  const tabelaFreq = !ultimas.length ? '<div class="vazio-sec">Nenhum check-in registrado.</div>' : `
    <table class="rel-tabela">
      <thead><tr><th>Data</th><th>Horário</th><th>Situação</th><th>Profissional</th></tr></thead>
      <tbody>
        ${ultimas.map(k=>{
          const prof = DB.staff.find(x=>String(x.id)===String(k.staffId));
          const sit = SITUACOES[k.situacao] || {rotulo:k.situacao, pill:'agendado'};
          return `<tr>
            <td>${formatDateBR(String(k.data).slice(0,10))}</td>
            <td>${escapeHtml(k.hora||'—')}</td>
            <td><span class="pill ${escapeAttr(sit.pill)}">${escapeHtml(sit.rotulo)}</span></td>
            <td>${escapeHtml(prof?prof.name:'—')}</td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>`;

  const obs = avs.slice().reverse().filter(a=>a.observacoesFisio);

  const ultimaComDiag = avs.slice().reverse()
    .find(a => String(a.diagnosticos||'').trim() || String(a.cid||'').trim());
  const blocoDiag = !ultimaComDiag ? '' : `
    <div class="rel-secao">
      <h4>Diagnóstico</h4>
      ${ultimaComDiag.diagnosticos ? `<p>${escapeHtml(ultimaComDiag.diagnosticos)}</p>` : ''}
      ${lerCID(ultimaComDiag.cid).length ? `
        <table class="rel-tabela">
          <thead><tr><th style="width:90px">CID</th><th>Descrição</th></tr></thead>
          <tbody>${lerCID(ultimaComDiag.cid).map(x=>`
            <tr><td><strong>${escapeHtml(x.codigo||'—')}</strong></td>
                <td>${escapeHtml(x.descricao||'—')}</td></tr>`).join('')}</tbody>
        </table>` : ''}
      <p class="password-hint">Registrado em ${formatDateBR(String(ultimaComDiag.data||'').slice(0,10))}.</p>
    </div>`;

  return `
    ${htmlAlertaClinico(clientId)}
    <div class="rel-secao">
      <div class="stat-grid">
        <div class="stat-card"><div class="stat-label">Aulas realizadas</div><div class="stat-value">${presentes}</div></div>
        <div class="stat-card"><div class="stat-label">Taxa de presença</div><div class="stat-value">${taxa===null?'—':taxa+'%'}</div></div>
        <div class="stat-card"><div class="stat-label">Faltas sem aviso</div><div class="stat-value">${faltas}</div></div>
        <div class="stat-card"><div class="stat-label">Saldo do plano</div><div class="stat-value">${plano?s.restantes:'—'}</div></div>
      </div>
      <p class="password-hint">
        ${escapeHtml(c.name)}${c.birth?' · '+formatDateBR(String(c.birth).slice(0,10)):''}
        ${plano?' · '+escapeHtml(plano.nomePlano||''):''}
        ${justificadas?' · '+justificadas+' falta(s) justificada(s)':''}
        · relatório gerado em ${formatDateBR(hojeISO())}
      </p>
    </div>

    ${blocoDiag}

    <div class="rel-secao">
      <h4>Evolução das avaliações</h4>
      ${evolucao}
    </div>

    ${avs.length ? `<div class="rel-secao"><h4>Histórico de dor e avaliações</h4>${tabelaDor}</div>` : ''}

    <div class="rel-secao">
      <h4>Frequência recente</h4>
      ${tabelaFreq}
    </div>

    ${obs.length ? `
      <div class="rel-secao">
        <h4>Observações dos profissionais</h4>
        ${obs.map(a=>{
          const prof = DB.staff.find(x=>String(x.id)===String(a.staffId));
          return `<div class="evento" style="padding-bottom:12px">
            <div class="evento-data">${formatDateBR(String(a.data||'').slice(0,10))}${prof?' · '+escapeHtml(prof.name):''}</div>
            <div class="evento-desc">${escapeHtml(a.observacoesFisio)}</div>
          </div>`;
        }).join('')}
      </div>` : ''}`;
}

function openRelatorioModal(clientId){
  if(!hasPermission('clientes','ver') && !hasPermission('pilates','ver')){ alert('Seu perfil não pode ver o relatório.'); return; }
  const c = DB.clients.find(x=>String(x.id)===String(clientId));
  openModal({
    title: 'Relatório · ' + (c ? c.name : ''),
    largo: true,
    saveLabel: 'Imprimir',
    bodyHtml: htmlRelatorio(clientId),
    onSave: ()=> window.print()
  });
}

/* =========================================================
   CONFIGURAÇÕES DO PILATES
   ========================================================= */
function openConfigPilatesModal(){
  if(!hasPermission('configuracoes','editar')){
    alert('Apenas quem edita as Configurações altera as regras do Pilates.'); return;
  }
  const p = PILATES_SETTINGS;
  const chave = (id, campo, rot, desc)=>`
    <label class="chip${p[campo]?' marcado':''}" id="chip-${id}" style="width:100%;justify-content:flex-start;margin-bottom:8px">
      <input type="checkbox" id="${id}" ${p[campo]?'checked':''}
        onchange="document.getElementById('chip-${id}').classList.toggle('marcado', this.checked)">
      <span><strong>${escapeHtml(rot)}</strong><br>
        <span style="font-size:11.5px;color:var(--cinza-texto);font-weight:400">${escapeHtml(desc)}</span></span>
    </label>`;

  openModal({
    title: 'Regras do Pilates',
    bodyHtml: `
      <h4 style="margin:0 0 4px;font-size:13.5px">O que desconta aula do saldo</h4>
      <p class="password-hint" style="margin-bottom:12px">
        Vale para todo check-in registrado a partir de agora. Registros anteriores
        não são recalculados.
      </p>
      ${chave('cfg-presente','consomePresente','Presença','O aluno compareceu e fez a aula.')}
      ${chave('cfg-falta-sem','consomeFaltaSemAviso','Falta sem aviso','Não veio e não avisou. Descontar é a prática mais comum em estúdios.')}
      ${chave('cfg-falta-just','consomeFaltaJustificada','Falta justificada','Avisou com antecedência combinada.')}
      ${chave('cfg-repos','consomeReposicao','Reposição','Aula extra para repor uma falta anterior.')}

      <h4 style="margin:18px 0 4px;font-size:13.5px">Quando avisar</h4>
      <div class="field-row">
        <div class="field"><label>Aluno ausente há (dias)</label>
          <input type="number" id="cfg-dias-sem" min="1" max="180" value="${normNum(p.diasSemAula)||14}"></div>
        <div class="field"><label>Plano vencendo em (dias)</label>
          <input type="number" id="cfg-dias-venc" min="1" max="90" value="${normNum(p.diasVencimento)||7}"></div>
      </div>
      <div class="field"><label>Frequência mínima aceitável (%)</label>
        <input type="number" id="cfg-freq-min" min="0" max="100" value="${normNum(p.frequenciaMinima)||60}">
        <p class="password-hint">Abaixo disso o aluno entra no alerta de frequência baixa,
          a partir de 4 aulas registradas.</p></div>
    `,
    onSave: async ()=>{
      const novo = {
        consomePresente:          document.getElementById('cfg-presente').checked,
        consomeFaltaSemAviso:     document.getElementById('cfg-falta-sem').checked,
        consomeFaltaJustificada:  document.getElementById('cfg-falta-just').checked,
        consomeReposicao:         document.getElementById('cfg-repos').checked,
        diasSemAula:      Number(document.getElementById('cfg-dias-sem').value)||14,
        diasVencimento:   Number(document.getElementById('cfg-dias-venc').value)||7,
        frequenciaMinima: Number(document.getElementById('cfg-freq-min').value)||60
      };
      DB.pilatesSettings = novo;
      const r = await save('pilatesSettings');
      if(r.ok){ PILATES_SETTINGS = novo; closeModal(); renderPilates(); }
      else DB.pilatesSettings = {...PILATES_SETTINGS};
    }
  });
}

function renderPilates(){
  renderPainelPilates();
  renderPlanosAluno();
  const plans=DB.pilatesPlans||[], classes=DB.pilatesClasses||[], contracts=DB.pilatesContracts||[];
  const podeCriar = hasPermission('pilates','criar'), podeExcluir = hasPermission('pilates','excluir');
  ['btn-novo-plano-aluno','btn-checkin-rapido','btn-scanner','btn-nova-turma-pilates']
    .forEach(id=>{ const el=document.getElementById(id); if(el) el.style.display = podeCriar ? '' : 'none'; });
  /* Preço do catálogo é a tabela oficial dos contratos: só o Financeiro altera. */
  const podePreco = hasPermission('financeiro','editar');
  document.getElementById('btn-novo-plano-pilates').style.display = podePreco ? '' : 'none';
  /* Contratos agora são emitidos na tela Contratos; a lista antiga fica só para consulta. */
  const btnLegado = document.getElementById('btn-novo-contrato-pilates'); if(btnLegado) btnLegado.style.display = 'none';
  document.getElementById('btn-config-pilates').style.display = hasPermission('configuracoes','editar') ? '' : 'none';
  const lixeira = (fn, id)=> podeExcluir ? `<button class="icon-btn danger" onclick="${fn}('${idJs(id)}')">${ICON_TRASH}</button>` : '';
  document.getElementById('pilates-planos-count').textContent=plans.length;
  document.getElementById('pilates-turmas-count').textContent=classes.length;
  document.getElementById('pilates-contratos-count').textContent=contracts.filter(c=>c.status==='Ativo').length;
  document.getElementById('tbody-planos-pilates').innerHTML=plans.map(p=>`
    <tr><td>${escapeHtml(p.nome)}<div style="font-size:11.5px;color:var(--cinza-texto)">${escapeHtml(p.modalidade||'Pilates')} · ${normNum(p.duracao)||60} min</div></td><td>${escapeHtml(p.frequencia)}</td><td>${escapeHtml(p.ciclo)}</td><td>${money(normNum(p.valorMensal)*pilatesCycleMonths(p.ciclo))}</td>
    <td>${podePreco ? `<button class="icon-btn danger" onclick="deletePilatesPlan('${idJs(p.id)}')">${ICON_TRASH}</button>` : ''}</td></tr>`).join('');
  document.getElementById('tbody-turmas-pilates').innerHTML=classes.map(t=>`
    <tr><td>${escapeHtml(t.nome)}</td><td>${escapeHtml(t.dia)}</td><td>${escapeHtml(t.horario)}</td><td>${normNum(t.alunos)}/${normNum(t.capacidade)}</td>
    <td>${lixeira('deletePilatesClass', t.id)}</td></tr>`).join('');
  document.getElementById('tbody-contratos-pilates').innerHTML=contracts.map(c=>{
    const p=plans.find(x=>x.id===c.planoId);
    return `<tr><td>${escapeHtml(c.aluno)}</td><td>${escapeHtml(p?p.nome:'')}</td><td>${escapeHtml(c.vencimento)}</td><td><span class="pill concluido">${escapeHtml(c.status)}</span></td><td>${lixeira('deletePilatesContract', c.id)}</td></tr>`;
  }).join('');
}
/* Plano novo nasce de um contrato (preço oficial, política, PDF e vagas).
   O cadastro direto só fica para quem não emite contratos. */
document.getElementById('btn-novo-plano-aluno')?.addEventListener('click', ()=>
  hasPermission('contratos','criar') && typeof abrirNovaContratacao === 'function' ? abrirNovaContratacao({}) : openPlanoAlunoModal(null));
document.getElementById('btn-checkin-rapido')?.addEventListener('click', ()=> openCheckinModal(null));
document.getElementById('btn-scanner')?.addEventListener('click', openScannerModal);
document.getElementById('btn-config-pilates')?.addEventListener('click', openConfigPilatesModal);
document.getElementById('pil-busca-aluno')?.addEventListener('input', renderPlanosAluno);
document.getElementById('pil-filtro-status')?.addEventListener('change', renderPlanosAluno);

document.getElementById('btn-novo-plano-pilates')?.addEventListener('click',()=>{
 openModal({title:'Novo plano de Pilates',bodyHtml:`
 <div class="field"><label>Nome do plano</label><input id="f-pilates-nome" maxlength="120"></div>
 <div class="field-row"><div class="field"><label>Frequência</label><select id="f-pilates-freq"><option>1x</option><option>2x</option><option>3x</option><option>4x ou mais</option><option>Personal</option></select></div>
 <div class="field"><label>Ciclo</label><select id="f-pilates-ciclo"><option>Mensal</option><option>Trimestral</option><option>Semestral</option><option>Anual</option></select></div></div>
 <div class="field-row"><div class="field"><label>Modalidade</label><input id="f-pilates-mod" maxlength="60" value="Pilates"></div>
 <div class="field"><label>Duração da aula (min)</label><input type="number" min="20" max="180" id="f-pilates-dur" value="60"></div></div>
 <div class="field"><label>Valor mensal</label><input type="number" min="0" step="0.01" id="f-pilates-valor" value="0"></div>
 <div class="field"><label>Cobrança</label><select id="f-pilates-cobranca"><option>Cartão recorrente</option><option>Boleto recorrente</option><option>PIX mensal</option><option>Cartão parcelado/cheque</option></select></div>`,
 onSave:async ()=>{
  const nome = f('f-pilates-nome').trim();
  if(!nome){ fieldError('f-pilates-nome'); return; }
  if(!(+f('f-pilates-valor') > 0)){ fieldError('f-pilates-valor','Informe o valor'); return; }
  const id=uid();
  const plan={id,nome,frequencia:f('f-pilates-freq'),ciclo:f('f-pilates-ciclo'),valorMensal:+f('f-pilates-valor')||0,cobranca:f('f-pilates-cobranca'),
    modalidade:f('f-pilates-mod').trim()||'Pilates',duracao:Math.min(180,Math.max(20,+f('f-pilates-dur')||60))};
  DB.pilatesPlans.push(plan);
  const r = await save('pilatesPlans'); if(!r.ok) return;
  /* O serviço espelho na agenda é criado pelo banco (gatilho). */
  await recarregarTabela('services');
  closeModal();renderPilates();
 }});
});
document.getElementById('btn-nova-turma-pilates')?.addEventListener('click',()=>{
 openModal({title:'Nova turma de Pilates',bodyHtml:`<div class="field"><label>Nome</label><input id="f-turma-nome" maxlength="120"></div><div class="field"><label>Dia da semana</label><input id="f-turma-dia" maxlength="40"></div><div class="field"><label>Horário</label><input type="time" id="f-turma-hora"></div><div class="field"><label>Capacidade</label><input type="number" min="1" id="f-turma-cap" value="10"></div>`,
 onSave:async ()=>{
  if(!f('f-turma-nome').trim()){ fieldError('f-turma-nome'); return; }
  DB.pilatesClasses.push({id:uid(),nome:f('f-turma-nome').trim(),dia:f('f-turma-dia'),horario:f('f-turma-hora'),capacidade:+f('f-turma-cap')||0,alunos:0});
  const r = await save('pilatesClasses'); if(!r.ok) return;
  closeModal();renderPilates();
 }});
});
document.getElementById('btn-novo-contrato-pilates')?.addEventListener('click',()=>{
 if(!(DB.pilatesPlans||[]).length){ alert('Cadastre um plano de Pilates antes do contrato.'); return; }
 openModal({title:'Contrato Pilates',bodyHtml:`<div class="field"><label>Aluno</label><input id="f-contrato-aluno" maxlength="150"></div><div class="field"><label>Plano</label><select id="f-contrato-plano">${(DB.pilatesPlans||[]).map(p=>`<option value="${escapeAttr(p.id)}">${escapeHtml(p.nome)}</option>`).join('')}</select></div><div class="field"><label>Dia de vencimento</label><input id="f-contrato-venc" type="number" min="1" max="31" value="10"></div>`,
 onSave:async ()=>{
  if(!f('f-contrato-aluno').trim()){ fieldError('f-contrato-aluno'); return; }
  DB.pilatesContracts.push({id:uid(),aluno:f('f-contrato-aluno').trim(),planoId:f('f-contrato-plano'),vencimento:f('f-contrato-venc'),status:'Ativo',dataInicial:fmtDate(new Date())});
  const r = await save('pilatesContracts'); if(!r.ok) return;
  closeModal();renderPilates();
 }});
});
function f(id){return document.getElementById(id)?.value||''}
async function deletePilatesPlan(id){
  if(!hasPermission('financeiro','editar')){ alert('Só o Financeiro altera a tabela de preços.'); return; }
  if(!confirm('Excluir este plano do catálogo?')) return;
  if(DB.appointments.some(a=>a.serviceId==='pilates-'+id)){ alert('Este plano tem agendamentos vinculados na agenda.'); return; }
  DB.pilatesPlans=DB.pilatesPlans.filter(x=>x.id!==id);
  const r = await save('pilatesPlans'); if(!r.ok) return;
  await recarregarTabela('services'); renderPilates();
}
async function deletePilatesClass(id){ if(!confirm('Excluir esta turma?')) return; DB.pilatesClasses=DB.pilatesClasses.filter(x=>x.id!==id); await save('pilatesClasses'); renderPilates(); }
async function deletePilatesContract(id){ if(!confirm('Excluir este contrato?')) return; DB.pilatesContracts=DB.pilatesContracts.filter(x=>x.id!==id); await save('pilatesContracts'); renderPilates(); }

/* =========================================================
   GERADOR DE QR CODE
   ---------------------------------------------------------
   Implementado aqui de propósito: sem depender de CDN que pode
   sair do ar. Modo byte, correção de erro nível M, versões 1 a 10.
   ========================================================= */
const QR = (function(){

  const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
  (function(){
    let x = 1;
    for(let i=0;i<255;i++){
      EXP[i] = x; LOG[x] = i;
      x <<= 1;
      if(x & 0x100) x ^= 0x11D;
    }
    for(let i=255;i<512;i++) EXP[i] = EXP[i-255];
  })();

  const mul = (a,b)=> (a===0||b===0) ? 0 : EXP[LOG[a] + LOG[b]];

  function gerador(n){
    let p = [1];
    for(let i=0;i<n;i++){
      const novo = new Array(p.length+1).fill(0);
      for(let j=0;j<p.length;j++){
        novo[j]   ^= mul(p[j], 1);
        novo[j+1] ^= mul(p[j], EXP[i]);
      }
      p = novo;
    }
    return p;
  }

  function corrigir(dados, nEcc){
    const gen = gerador(nEcc);
    const res = new Array(nEcc).fill(0);
    for(const b of dados){
      const fator = b ^ res[0];
      res.shift(); res.push(0);
      if(fator !== 0) for(let i=0;i<gen.length-1;i++) res[i] ^= mul(gen[i+1], fator);
    }
    return res;
  }

  /* [total de bytes, blocos g1, bytes/bloco g1, blocos g2, bytes/bloco g2, ecc/bloco] — nível M */
  const VERSOES = {
    1:[26,1,16,0,0,10],    2:[44,1,28,0,0,16],    3:[70,1,44,0,0,26],
    4:[100,2,32,0,0,18],   5:[134,2,43,0,0,24],   6:[172,4,27,0,0,16],
    7:[196,4,31,0,0,18],   8:[242,2,38,2,39,22],  9:[292,3,36,2,37,22],
    10:[346,4,43,1,44,26]
  };
  const capacidade = (v)=>{ const s=VERSOES[v]; return s[1]*s[2] + s[3]*s[4]; };

  const ALINHAMENTO = {
    1:[], 2:[6,18], 3:[6,22], 4:[6,26], 5:[6,30],
    6:[6,34], 7:[6,22,38], 8:[6,24,42], 9:[6,26,46], 10:[6,28,50]
  };

  const FORMATO = [0x5412,0x5125,0x5E7C,0x5B4B,0x45F9,0x40CE,0x4F97,0x4AA0];
  const VERSAO_BITS = {7:0x07C94, 8:0x085BC, 9:0x09A99, 10:0x0A4D3};

  function texto2bytes(txt){
    return Array.from(new TextEncoder().encode(txt));
  }

  function montarDados(bytes, versao){
    const bits = [];
    const push = (valor, n)=>{ for(let i=n-1;i>=0;i--) bits.push((valor>>i)&1); };

    push(0b0100, 4);
    push(bytes.length, versao<10 ? 8 : 16);
    bytes.forEach(b=> push(b,8));

    const capBits = capacidade(versao) * 8;
    for(let i=0;i<4 && bits.length<capBits;i++) bits.push(0);
    while(bits.length % 8 !== 0) bits.push(0);

    const dados = [];
    for(let i=0;i<bits.length;i+=8){
      let b = 0;
      for(let j=0;j<8;j++) b = (b<<1) | bits[i+j];
      dados.push(b);
    }
    const PAD = [0xEC, 0x11];
    let k = 0;
    while(dados.length < capacidade(versao)) dados.push(PAD[k++ % 2]);
    return dados;
  }

  function intercalar(dados, versao){
    const [,g1,c1,g2,c2,ecc] = VERSOES[versao];
    const blocos = [], eccs = [];
    let p = 0;
    for(let i=0;i<g1;i++){ blocos.push(dados.slice(p,p+c1)); p += c1; }
    for(let i=0;i<g2;i++){ blocos.push(dados.slice(p,p+c2)); p += c2; }
    blocos.forEach(b=> eccs.push(corrigir(b, ecc)));

    const saida = [];
    const maxD = Math.max(c1, c2);
    for(let i=0;i<maxD;i++) blocos.forEach(b=>{ if(i<b.length) saida.push(b[i]); });
    for(let i=0;i<ecc;i++) eccs.forEach(e=> saida.push(e[i]));
    return saida;
  }

  function novaMatriz(n){
    const m = [], reservado = [];
    for(let i=0;i<n;i++){ m.push(new Array(n).fill(0)); reservado.push(new Array(n).fill(false)); }
    return {m, reservado};
  }

  function colocarPadroes(mat, versao){
    const n = mat.m.length;
    const set = (r,c,v)=>{ if(r>=0&&r<n&&c>=0&&c<n){ mat.m[r][c]=v; mat.reservado[r][c]=true; } };

    const localizador = (lr,lc)=>{
      for(let r=-1;r<=7;r++) for(let c=-1;c<=7;c++){
        const dentro = r>=0&&r<=6&&c>=0&&c<=6;
        const borda  = r===0||r===6||c===0||c===6;
        const centro = r>=2&&r<=4&&c>=2&&c<=4;
        set(lr+r, lc+c, dentro && (borda||centro) ? 1 : 0);
      }
    };
    localizador(0,0); localizador(0,n-7); localizador(n-7,0);

    const al = ALINHAMENTO[versao];
    al.forEach(r=> al.forEach(c=>{
      if((r<=8&&c<=8) || (r<=8&&c>=n-9) || (r>=n-9&&c<=8)) return;
      for(let dr=-2;dr<=2;dr++) for(let dc=-2;dc<=2;dc++){
        const anel = Math.max(Math.abs(dr),Math.abs(dc));
        set(r+dr, c+dc, (anel===2||anel===0) ? 1 : 0);
      }
    }));

    for(let i=8;i<n-8;i++){ set(6,i,(i%2===0)?1:0); set(i,6,(i%2===0)?1:0); }
    set(n-8,8,1);

    for(let i=0;i<9;i++){ if(!mat.reservado[8][i]) set(8,i,0); if(!mat.reservado[i][8]) set(i,8,0); }
    for(let i=0;i<8;i++){ if(!mat.reservado[8][n-1-i]) set(8,n-1-i,0); if(!mat.reservado[n-1-i][8]) set(n-1-i,8,0); }

    if(versao >= 7){
      const bits = VERSAO_BITS[versao];
      for(let i=0;i<18;i++){
        const b = (bits >> i) & 1;
        set(Math.floor(i/3), n-11 + (i%3), b);
        set(n-11 + (i%3), Math.floor(i/3), b);
      }
    }
  }

  function preencher(mat, bytes){
    const n = mat.m.length;
    let bit = 0, subindo = true;
    const total = bytes.length * 8;
    const bitEm = (i)=> i<total ? (bytes[i>>3] >> (7-(i&7))) & 1 : 0;

    for(let col = n-1; col > 0; col -= 2){
      if(col === 6) col--;
      for(let i=0;i<n;i++){
        const linha = subindo ? n-1-i : i;
        for(let d=0; d<2; d++){
          const c = col - d;
          if(mat.reservado[linha][c]) continue;
          mat.m[linha][c] = bitEm(bit++);
        }
      }
      subindo = !subindo;
    }
  }

  const MASCARAS = [
    (r,c)=> (r+c)%2===0,          (r,c)=> r%2===0,
    (r,c)=> c%3===0,              (r,c)=> (r+c)%3===0,
    (r,c)=> (Math.floor(r/2)+Math.floor(c/3))%2===0,
    (r,c)=> (r*c)%2 + (r*c)%3 === 0,
    (r,c)=> ((r*c)%2 + (r*c)%3)%2===0,
    (r,c)=> ((r+c)%2 + (r*c)%3)%2===0
  ];

  function aplicarMascara(mat, k){
    const n = mat.m.length;
    const copia = mat.m.map(l=>l.slice());
    for(let r=0;r<n;r++) for(let c=0;c<n;c++){
      if(!mat.reservado[r][c] && MASCARAS[k](r,c)) copia[r][c] ^= 1;
    }
    return copia;
  }

  function colocarFormato(m, mat, k){
    const n = m.length, bits = FORMATO[k];
    const b = (i)=> (bits >> i) & 1;

    for(let i=0;i<=5;i++) m[8][i] = b(14-i);
    m[8][7] = b(8);  m[8][8] = b(7);  m[7][8] = b(6);
    for(let i=0;i<=5;i++) m[5-i][8] = b(5-i);

    for(let i=0;i<7;i++)  m[n-1-i][8] = b(14-i);
    for(let i=0;i<8;i++)  m[8][n-8+i] = b(7-i);

    m[n-8][8] = 1;
  }

  function penalidade(m){
    const n = m.length; let p = 0;

    for(let r=0;r<n;r++){
      for(let dir=0; dir<2; dir++){
        let cor = -1, run = 0;
        for(let c=0;c<n;c++){
          const v = dir ? m[c][r] : m[r][c];
          if(v === cor){ run++; }
          else{ if(run>=5) p += 3 + (run-5); cor = v; run = 1; }
        }
        if(run>=5) p += 3 + (run-5);
      }
    }
    for(let r=0;r<n-1;r++) for(let c=0;c<n-1;c++){
      const v = m[r][c];
      if(v===m[r][c+1] && v===m[r+1][c] && v===m[r+1][c+1]) p += 3;
    }
    const alvo = [1,0,1,1,1,0,1,0,0,0,0];
    for(let r=0;r<n;r++) for(let c=0;c<=n-11;c++){
      let h=true, v=true;
      for(let i=0;i<11;i++){
        if(m[r][c+i] !== alvo[i]) h=false;
        if(m[c+i][r] !== alvo[i]) v=false;
      }
      if(h) p += 40;
      if(v) p += 40;
    }
    let escuros = 0;
    m.forEach(l=> l.forEach(v=>{ if(v) escuros++; }));
    p += Math.floor(Math.abs(escuros*100/(n*n) - 50) / 5) * 10;
    return p;
  }

  function gerar(texto){
    const bytes = texto2bytes(texto);
    let versao = 0;
    for(let v=1; v<=10; v++){
      const extra = v<10 ? 2 : 3;
      if(bytes.length + extra <= capacidade(v)){ versao = v; break; }
    }
    if(!versao) throw new Error('conteúdo longo demais para o QR Code');

    const dados = intercalar(montarDados(bytes, versao), versao);
    const n = 17 + versao*4;
    const mat = novaMatriz(n);
    colocarPadroes(mat, versao);
    preencher(mat, dados);

    let melhor = null, melhorP = Infinity;
    for(let k=0;k<8;k++){
      const m = aplicarMascara(mat, k);
      colocarFormato(m, mat, k);
      const p = penalidade(m);
      if(p < melhorP){ melhorP = p; melhor = m; }
    }
    return melhor;
  }

  function svg(texto, tamanho, margem){
    const m = gerar(texto);
    const n = m.length;
    const q = margem === undefined ? 4 : margem;
    const total = n + q*2;
    let caminho = '';
    for(let r=0;r<n;r++) for(let c=0;c<n;c++){
      if(m[r][c]) caminho += `M${c+q} ${r+q}h1v1h-1z`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" ` +
           `width="${tamanho}" height="${tamanho}" shape-rendering="crispEdges">` +
           `<rect width="${total}" height="${total}" fill="#fff"/>` +
           `<path d="${caminho}" fill="#0A0A0A"/></svg>`;
  }

  return {gerar, svg};
})();

/* =========================================================
   LOGIN, PRIMEIRO ACESSO E SESSÃO (Supabase Auth)
   ---------------------------------------------------------
   O CPF vira o "e-mail" de login (cpf@dominio). A senha é
   conferida pelo Supabase (bcrypt, limite de tentativas) e
   nunca é processada nem guardada por este código.
   ========================================================= */
function normalizeCPF(v){return String(v||'').replace(/\D/g,'');}

function mostrarTela(qual){
  document.getElementById('tela-carregando').classList.add('oculta');
  document.getElementById('login-screen').style.display = qual==='login' ? 'flex' : 'none';
  document.getElementById('first-access-screen').style.display = qual==='primeiro' ? 'flex' : 'none';
  document.getElementById('app').style.visibility = qual==='app' ? 'visible' : 'hidden';
}

async function createFirstAdmin(){
 const name=document.getElementById('first-name').value.trim();
 const cpf=normalizeCPF(document.getElementById('first-cpf').value);
 const password=document.getElementById('first-password').value;
 const err=document.getElementById('first-error');
 const btn=document.getElementById('btn-first');
 err.textContent='';
 if(!name||!cpf||!password){err.textContent='Preencha todos os campos.';return;}
 if(cpf.length!==11){err.textContent='CPF deve ter 11 dígitos.';return;}
 const errors=validateStaffPassword(password);
 if(errors.length){err.textContent=errors.join(' ');return;}

 btn.disabled = true; btn.textContent = 'Criando...';
 try{
   const r = await chamarFuncao('primeiro-acesso', {nome:name, cpf, senha:password});
   if(!r.ok){ err.textContent = r.erro; return; }
   const login = await entrarComCpf(cpf, password);
   if(!login.ok){ err.textContent = login.erro; return; }
   await entrarComSessao(login.sessao);
 }finally{
   btn.disabled = false; btn.textContent = 'Criar administrador';
 }
}

/* Depois do login: identifica o funcionário, carrega os dados (que o
   banco só entrega com sessão válida e conforme o perfil) e libera a tela. */
async function entrarComSessao(sessao){
  let eu;
  try{ eu = await funcionarioDaSessao(sessao.user.id); }
  catch(e){ mostrarFalhaDeConexao(traduzirErro(e)); return false; }
  if(!eu){
    await sb.auth.signOut();
    mostrarTela('login');
    document.getElementById('login-error').textContent = 'Este usuário não tem acesso ativo ao sistema.';
    return false;
  }
  DB.staff = [eu];
  CURRENT_USER_ID = eu.id;

  const pronto = await loadAll();
  if(!pronto){ CURRENT_USER_ID = null; return false; }

  applyPermissions();
  initActiveUserSelect();
  document.getElementById('financeiro-mes').value = mesAtualISO();
  document.getElementById('painel-mes').value = mesAtualISO();
  mostrarTela('app');

  const inicial = hasPermission('calendario','ver') ? 'calendario' : ACCESS_SCREENS.find(s=>hasPermission(s,'ver'));
  if(inicial) switchView(inicial);
  assinarAlteracoes();
  /* Aniversariantes do dia: o banco decide se é a primeira entrada de hoje. */
  if(typeof verificarAniversariantesDoDia === 'function') verificarAniversariantesDoDia();
  return true;
}

async function performLogin(){
 const cpf=normalizeCPF(document.getElementById('login-cpf').value);
 const pass=document.getElementById('login-password').value;
 const err=document.getElementById('login-error');
 const botao=document.getElementById('btn-login');
 err.textContent='';

 if(cpf.length!==11 || !pass){ err.textContent='Informe CPF (11 dígitos) e senha.'; return; }

 botao.disabled=true; botao.textContent='Entrando...';
 try{
   const r = await entrarComCpf(cpf, pass);
   if(!r.ok){ err.textContent = r.erro; return; }
   document.getElementById('login-password').value='';
   await entrarComSessao(r.sessao);
 }catch(e){
   err.textContent = traduzirErro(e);
 }finally{
   botao.disabled=false; botao.textContent='Entrar';
 }
}

/* Limpa tudo da memória ao sair: dado de saúde não fica disponível no
   console do navegador depois do logout. */
function limparMemoria(){
  cancelarAssinatura();
  Object.keys(TABLE_MAP).forEach(k=>{ DB[k]=[]; });
  CONFIG_KEYS.forEach(k=>{ DB[k]=null; });
  ULTIMO_SYNC_REMOTO = {};
  REMOTO_OK = false;
  CURRENT_USER_ID = null;
  closeModal();
  if(typeof fecharAniversariantes === 'function') fecharAniversariantes();
  if(typeof limparCacheFotos === 'function') limparCacheFotos();
}

async function logoutCRM(motivo){
  limparMemoria();
  try{ await sb.auth.signOut(); }catch(e){ /* sessão já inválida */ }
  mostrarTela('login');
  document.getElementById('login-password').value='';
  document.getElementById('login-error').textContent = typeof motivo === 'string' ? motivo : '';
}

/* =========================================================
   INICIALIZAÇÃO
   ========================================================= */
(async function init(){
  limparCacheLegado();
  document.getElementById('app').style.visibility = 'hidden';
  /* Os scripts seguintes (contratos, fotos, aniversariantes) ainda não rodaram
     quando este arquivo termina; uma sessão restaurada rápido demais abriria
     o sistema sem eles (ex.: sem o pop-up de aniversariantes). */
  if(document.readyState === 'loading'){
    await new Promise(r => document.addEventListener('DOMContentLoaded', r, {once:true}));
  }

  if(!CONFIG_OK){
    mostrarFalhaDeConexao('Configuração do Supabase ausente (env.js). Rode "npm run build".');
    return;
  }

  setInterval(()=>{
    if(CURRENT_USER_ID && document.getElementById('view-calendario').classList.contains('active')
       && !overlay.classList.contains('active')) renderCalendar();
  }, 60000);

  /* Sessão revogada em outra aba ou expirada sem renovação: volta ao login. */
  sb.auth.onAuthStateChange((evento)=>{
    if(evento === 'SIGNED_OUT' && CURRENT_USER_ID){
      limparMemoria();
      mostrarTela('login');
    }
  });

  try{
    const { data:{ session } } = await sb.auth.getSession();
    if(session){
      if(await entrarComSessao(session)) return;
      if(document.getElementById('tela-falha-conexao')) return;
    }

    const estado = await rpc('estado_inicial');
    if(!estado.ok){ mostrarFalhaDeConexao(estado.erro); return; }
    mostrarTela(estado.dados && estado.dados.temFuncionarios ? 'login' : 'primeiro');
  }catch(e){
    mostrarFalhaDeConexao(traduzirErro(e));
  }
})();
