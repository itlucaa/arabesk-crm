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
import { lerCatalogo } from './_catalogo.mjs';
import { lerDocx } from '../netlify/functions/_lib/modelo-docx.mjs';
import { montarContrato } from '../netlify/functions/_lib/contrato-termos.mjs';
import { contextoFicticio } from './demo-contrato.mjs';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = join(raiz, 'public');

/* ---------------- Supabase falso ---------------- */
function criarSupabaseFalso() {
  const tabelas = {};
  const tab = n => (tabelas[n] ||= []);
  const usuarios = [];          // {id, email, password}
  let sessao = null;
  const ouvintesAuth = [];
  const armazenamento = { enviados: [], removidos: [] };
  const felicitacoes = [];
  const acessosAluno = {};
  /* Fase 2 do portal: feedbacks, avaliações, solicitações e comunicados. */
  const feedbacks = {}, avaliacoes = {}, comunicados = [];
  const solicitacoes = [{ id: 'sol1', tipo: 'remarcacao', status: 'pendente', clientId: 'x', aluno: 'Aluna do App', aulaData: '2026-10-22',
    aulaHora: '07:00', sugestao: 'Sexta cedo', mensagem: 'Consulta médica', criadaEm: '2026-10-18T12:00:00Z' }];
  const popupVistos = new Set();
  /* "Hoje" fixo para as regras de aniversário simuladas. */
  const HOJE = '2026-10-18';
  const semAcento = v => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const digitos = v => String(v ?? '').replace(/\D/g, '');
  const clienteAtivo = d => String(d.status || 'ativo').toLowerCase() !== 'inativo';
  const cfgAniv = () => ({ popupAtivo: true, incluirFuncionarios: true, incluirInativos: false, secaoMesAtiva: true,
    mostrarIdade: false, regra29Fev: '28fev', ...(tab('app_config').find(c => c.chave === 'birthdaySettings')?.valor || {}) });
  const planoDe = id => {
    const p = tab('student_plans').filter(x => x.data.clientId === id && !['cancelado', 'encerrado'].includes(String(x.data.status || '').toLowerCase()))
      .sort((a, b) => String(b.data.dataInicio || '').localeCompare(String(a.data.dataInicio || '')))[0];
    return p ? (p.data.nomePlano || 'Plano ativo') : null;
  };
  /* Mesma regra de public.aniversariantes (sem 29/02, que o teste do banco cobre). */
  function aniversariantesFalso(escopo) {
    const cfg = cfgAniv();
    const [ano, mes, dia] = HOJE.split('-').map(Number);
    if (escopo === 'mes' && !cfg.secaoMesAtiva) return { hoje: HOJE, ativo: false, itens: [] };
    const pessoas = [
      ...tab('clients').filter(c => cfg.incluirInativos || clienteAtivo(c.data))
        .map(c => ({ tipo: 'cliente', id: c.id, nome: c.data.name, foto: c.data.foto || null, telefone: c.data.phone || null, podeVerTelefone: true, birth: c.data.birth })),
      ...(escopo === 'dia' && cfg.incluirFuncionarios ? tab('staff').filter(s => s.active)
        .map(s => ({ tipo: 'funcionario', id: s.id, nome: s.data.name, foto: s.data.foto || null, telefone: s.data.phone || null, podeVerTelefone: true, birth: s.data.birth })) : [])
    ];
    const itens = pessoas.filter(p => /^\d{4}-\d{2}-\d{2}$/.test(p.birth || '')).map(({ birth, ...p }) => {
      const [a, m, d] = birth.split('-').map(Number);
      return { ...p, dia: d, mes: m, nascDia: d, nascMes: m, hoje: m === mes && d === dia, idade: cfg.mostrarIdade ? ano - a : null };
    }).filter(p => escopo === 'dia' ? p.hoje : p.mes === mes).sort((x, y) => x.dia - y.dia || x.nome.localeCompare(y.nome));
    return { hoje: HOJE, ativo: true, itens };
  }
  /* Políticas contratuais: imitação simples das RPCs do banco. */
  const catalogo = lerCatalogo();
  const politicas = [{ id: 'politica-inicial', status: 'rascunho', estado: 'rascunho', origem: 'migracao_inicial',
    pendente_validacao: true, justificativa: 'Valores do contrato aprovado', updated_at: '2026-10-17T00:00:00Z',
    config: Object.fromEntries(catalogo.parametros.filter(p => 'padrao' in p).map(p => [p.chave, p.padrao])) }];
  const rpcs = {
    politica_catalogo: () => ({ ...catalogo, hoje: '2026-10-17' }),
    politicas_listar: () => JSON.parse(JSON.stringify(politicas)),
    politica_divergencias_modelo: () => ({ modelo: null, divergencias: [] }),
    politica_vigente: () => ({ id: 'pol-demo', version: 1, effective_from: '2026-10-17' }),
    turmas_ocupacao: () => Object.fromEntries(tab('pilates_classes').map(t => [t.id, { ocupadas: 0, capacidade: t.data.capacidade, limite: Math.min(2, t.data.capacidade) }])),
    politica_auditoria: () => [],
    politica_salvar_rascunho: ({ p_id, p_config, p_justificativa }) => {
      if (String(p_justificativa || '').trim().length < 10) throw new Error('Escreva a justificativa da alteração (ao menos 10 caracteres).');
      const p = politicas.find(x => x.id === p_id);
      Object.assign(p, { config: p_config, justificativa: p_justificativa, updated_at: new Date().toISOString() });
      return p;
    },
    estado_inicial: () => ({ temFuncionarios: tab('staff').length > 0 }),
    listar_clientes: ({ p_filtros: f = {} }) => {
      const b = semAcento(f.busca).trim(), dg = digitos(f.busca);
      const mesHoje = Number(HOJE.slice(5, 7)), diaHoje = Number(HOJE.slice(8, 10));
      const lista = tab('clients').map(c => ({ c, plano: planoDe(c.id) })).filter(({ c, plano }) => {
        const x = c.data;
        if (b && !semAcento(x.name).includes(b) && !(dg.length >= 3 && (digitos(x.cpf).includes(dg) || digitos(x.phone).includes(dg)))) return false;
        if (f.situacao === 'ativos' && !clienteAtivo(x)) return false;
        if (f.situacao === 'inativos' && clienteAtivo(x)) return false;
        if (f.plano === '__sem_plano__' ? plano : (f.plano && plano !== f.plano)) return false;
        const m = /^\d{4}-(\d{2})-(\d{2})/.exec(x.birth || '');
        if (f.aniversario === 'hoje' && !(m && +m[1] === mesHoje && +m[2] === diaHoje)) return false;
        if (f.aniversario === 'mes' && !(m && +m[1] === mesHoje)) return false;
        return true;
      }).sort((p, q) => semAcento(p.c.data.name).localeCompare(semAcento(q.c.data.name)));
      const por = Math.min(50, Math.max(1, Number(f.porPagina) || 10));
      const total = lista.length;
      const pagina = Math.min(Math.max(1, Number(f.pagina) || 1), Math.max(1, Math.ceil(total / por)));
      const itens = lista.slice((pagina - 1) * por, pagina * por).map(({ c, plano }) => ({
        id: c.id, nome: c.data.name, telefone: c.data.phone || null, foto: c.data.foto || null, cor: c.data.color || null,
        alergias: c.data.allergies || null, plano, status: clienteAtivo(c.data) ? 'ativo' : 'inativo' }));
      const planos = [...new Set(tab('clients').map(c => planoDe(c.id)).filter(Boolean))].sort();
      return { total, totalGeral: tab('clients').length, pagina, porPagina: por, itens, planos };
    },
    aniversariantes: ({ p_escopo }) => aniversariantesFalso(p_escopo),
    popup_aniversariantes: () => {
      if (!cfgAniv().popupAtivo) return { mostrar: false };
      const r = aniversariantesFalso('dia');
      if (!r.itens.length) return { mostrar: false };
      const k = sessao.user.id + '|' + HOJE;
      if (popupVistos.has(k)) return { mostrar: false };
      popupVistos.add(k);
      return { ...r, mostrar: true };
    },
    registrar_felicitacao: (a) => { felicitacoes.push(a); return null; },
    aluno_acesso_status: ({ p_client_id }) => ({ status: acessosAluno[p_client_id]?.status || 'pendente', ativadoEm: null, ultimoAcesso: null,
      codigoPendente: !!acessosAluno[p_client_id]?.codigo, codigoExpira: acessosAluno[p_client_id]?.codigo ? '2026-10-19T15:00:00Z' : null }),
    feedback_aula_salvar: ({ p_checkin, p_texto, p_compartilhado }) => {
      if (!String(p_texto || '').trim()) { delete feedbacks[p_checkin]; return null; }
      feedbacks[p_checkin] = { texto: p_texto.trim(), compartilhado: !!p_compartilhado };
      return feedbacks[p_checkin];
    },
    aulas_app_do_cliente: () => ({ podeEditar: true, feedbacks: JSON.parse(JSON.stringify(feedbacks)), avaliacoes: JSON.parse(JSON.stringify(avaliacoes)) }),
    portal_solicitacoes: ({ p_situacao }) => solicitacoes.filter(x => p_situacao === 'todas' || x.status === 'pendente'),
    portal_solicitacao_responder: ({ p_id, p_status, p_resposta }) => {
      if (p_status === 'recusada' && !String(p_resposta || '').trim()) throw new Error('Explique ao aluno o motivo da recusa.');
      const x = solicitacoes.find(y => y.id === p_id); x.status = p_status; x.resposta = p_resposta; return { id: x.id, status: x.status };
    },
    portal_avaliacoes_resumo: () => ({ media90: 4.5, total90: 2, recentes: [
      { nota: 5, comentario: 'Adorei a aula!', em: '2026-10-18T12:00:00Z', aluno: 'Aluna do App', aula: '17/10 às 07:00', profissional: 'Paulo Fisio' },
      { nota: 4, comentario: null, em: '2026-10-17T12:00:00Z', aluno: 'Outro Aluno', aula: '16/10 às 08:00', profissional: null }] }),
    portal_comunicados: () => JSON.parse(JSON.stringify(comunicados)),
    portal_comunicado_salvar: ({ p_titulo, p_texto, p_expira }) => {
      if (!String(p_titulo || '').trim() || !String(p_texto || '').trim()) throw new Error('Preencha o título e o texto do comunicado.');
      const c = { id: 'com' + (comunicados.length + 1), titulo: p_titulo, texto: p_texto, expiraEm: p_expira, em: '2026-10-18T12:00:00Z', vigente: true };
      comunicados.unshift(c); return { id: c.id };
    },
    portal_comunicado_excluir: ({ p_id }) => { comunicados.splice(comunicados.findIndex(c => c.id === p_id), 1); return null; },
    aluno_acesso_resumo: () => ({ ativos: 0, suspensos: Object.values(acessosAluno).filter(a => a.status === 'suspenso').length,
      aguardando: Object.values(acessosAluno).filter(a => a.codigo).length }),
    salvar_config: ({ p_chave, p_valor }) => {
      const t = tab('app_config'); const i = t.findIndex(r => r.chave === p_chave);
      if (i >= 0) t[i].valor = p_valor; else t.push({ chave: p_chave, valor: p_valor });
      return p_valor;
    },
    registrar_checkin: ({ dados }) => {
      const id = 'ck' + Math.random().toString(36).slice(2);
      const ck = { ...dados, consumiuAula: dados.situacao === 'presente' && !!dados.planoAlunoId };
      tab('checkins').push({ id, data: ck });
      const tl = { clientId: dados.clientId, data: dados.data, tipo: 'aula_pilates', titulo: 'Presente', referenciaId: id };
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
    storage: { from: (bucket) => ({
      async upload(path) { armazenamento.enviados.push({ bucket, path }); return { data: { path }, error: null }; },
      async createSignedUrl() { return { data: { signedUrl: 'https://exemplo/assinado' }, error: null }; },
      async createSignedUrls(paths) {
        return { data: paths.map(p => ({ path: p, signedUrl: 'https://falso.supabase.co/assinado/' + p, error: null })), error: null };
      },
      async remove(paths) { armazenamento.removidos.push(...paths.map(path => ({ bucket, path }))); return { error: null }; }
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
      const linha = { id, cpf: corpo.registro.cpf, role: corpo.registro.role, active: true,
        data: { name: corpo.registro.name, color: corpo.registro.color, phone: corpo.registro.phone, birth: corpo.registro.birth } };
      tab('staff').push(linha);
      return [200, { sucesso: true, funcionario: { ...linha.data, id, cpf: linha.cpf, role: linha.role, active: true } }];
    }
    if (rota === '/api/funcionarios' && corpo.acao === 'atualizar') {
      const linha = tab('staff').find(x => x.id === corpo.id);
      if (!linha) return [404, { erro: 'Funcionário não encontrado.' }];
      const { role, cpf, active, ...resto } = corpo.registro || {};
      const fotoAntiga = linha.data.foto;
      Object.assign(linha.data, resto);
      if (role) linha.role = role;
      if (cpf) linha.cpf = cpf;
      if (active !== undefined) linha.active = active;
      /* O servidor apaga a foto anterior ao trocar ou remover. */
      if (fotoAntiga && fotoAntiga !== linha.data.foto) armazenamento.removidos.push({ bucket: 'fotos', path: fotoAntiga });
      return [200, { sucesso: true, funcionario: { ...linha.data, id: linha.id, cpf: linha.cpf, role: linha.role, active: linha.active } }];
    }
    if (rota === '/api/contratos') return apiContratos(corpo);
    if (rota === '/api/acesso-aluno') {
      const a = (acessosAluno[corpo.clientId] ||= { status: 'pendente' });
      if (corpo.acao === 'gerar_codigo') { a.codigo = 'K7QM2XPA'; return [200, { sucesso: true, codigo: a.codigo, expira: '2026-10-19T15:00:00Z', redefinicao: false }]; }
      if (corpo.acao === 'suspender') { a.status = 'suspenso'; a.codigo = null; return [200, { sucesso: true, status: 'suspenso' }]; }
      if (corpo.acao === 'reativar') { a.status = 'pendente'; return [200, { sucesso: true, status: 'pendente' }]; }
    }
    return [400, { erro: 'rota não simulada' }];
  }

  /* /api/contratos: cálculo de verdade (mesmo módulo do servidor) sobre o
     banco falso, com política e modelo fictícios. */
  const corpoModelo = lerDocx(readFileSync(join(raiz, 'modelos', 'Contrato_Pilates_Arabesk_v2_PROPOSTA.docx'))).corpo;
  function calcularFalso(form) {
    const ctx = { ...contextoFicticio(corpoModelo, catalogo), hoje: '2026-10-17' };
    const cli = tab('clients').find(c => c.id === form.clientId);
    const pl = tab('pilates_plans').find(p => p.id === form.planoId);
    const ocup = rpcs.turmas_ocupacao();
    const r = montarContrato(ctx, { cliente: cli ? { ...cli.data, id: cli.id } : null, plano: pl, turmas: tab('pilates_classes'), ocupacao: ocup }, form);
    return { ctx, ...r };
  }
  function apiContratos(corpo) {
    const resumo = r => r.erros.length ? { erros: r.erros, avisos: r.avisos }
      : { erros: [], avisos: r.avisos, partes: r.partes, termos: r.termos, politica: r.ctx.politica, modelo: { id: 'mod-demo', version: 1 } };
    const c = id => tab('contracts').find(x => x.id === id);
    switch (corpo.acao) {
      case 'calcular': return [200, resumo(calcularFalso(corpo.form))];
      case 'previa': { const r = calcularFalso(corpo.form); return [200, { ...resumo(r), paginas: 4, pdfBase64: 'JVBERi0xLjQK' }]; }
      case 'emitir': {
        const repetido = tab('contracts').find(x => x.chave === corpo.idempotencyKey);
        if (repetido) return [200, { contrato: repetido }];
        const r = calcularFalso(corpo.form);
        if (r.erros.length) return [400, { erro: r.erros.map(e => e.mensagem).join(' ') }];
        const linha = { id: 'ctr' + (tab('contracts').length + 1), chave: corpo.idempotencyKey, numero: 'ARB-2026-0000' + (tab('contracts').length + 1),
          client_id: corpo.form.clientId, status: 'aguardando_assinatura', tipo: 'novo', template_version: 1, policy_id: 'pol-demo', policy_version: 1,
          policy_snapshot: r.ctx.politica, opcoes_snapshot: r.ctx.opcoes, partes: r.partes, termos: r.termos,
          pdf_sha256: 'a'.repeat(64), conteudo_sha256: 'b'.repeat(64), pdf_paginas: 4, created_at: '2026-10-17T12:00:00Z' };
        tab('contracts').push(linha);
        return [200, { contrato: linha }];
      }
      case 'arquivo': return [200, { url: 'https://exemplo.supabase.co/assinado/contrato.pdf' }];
      case 'anexar_via': Object.assign(c(corpo.id), { via_assinada_path: 'via.pdf', via_assinada_sha256: 'c'.repeat(64) }); return [200, { contrato: c(corpo.id) }];
      case 'confirmar_assinatura': {
        const x = c(corpo.id);
        if (x.opcoes_snapshot.exigirViaDigitalizada && !x.via_assinada_path) return [400, { erro: 'Anexe a via assinada digitalizada antes de confirmar.' }];
        Object.assign(x, { status: 'assinado', data_assinatura: corpo.dataAssinatura, assinado_em: '2026-10-17T13:00:00Z' });
        tab('student_plans').push({ id: 'ctr-' + x.id, data: { clientId: x.client_id, nomePlano: x.termos.plano_nome, contratoId: x.id, contratoNumero: x.numero,
          aulasContratadas: 24, aulasUtilizadas: 0, status: 'ativo', dataInicio: x.termos.data_inicio, dataFim: x.termos.data_fim } });
        x.termos.parcelas.forEach(p => tab('receivables').push({ id: `ctr-${x.id}-p${p.n}`, data: { clientId: x.client_id, value: p.valor_cent / 100, date: p.vencimento, status: 'aberto', contratoId: x.id } }));
        return [200, { contrato: x }];
      }
    }
    return [400, { erro: 'ação não simulada' }];
  }

  return { cliente, tabelas, api, politicas, armazenamento, felicitacoes, acessosAluno, feedbacks, avaliacoes, solicitacoes, comunicados };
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
const aberturas = [];
w.open = (...a) => { aberturas.push(a); return null; };
w.print = () => {};
if (!w.TextEncoder) w.TextEncoder = TextEncoder;
if (!w.crypto.randomUUID) w.crypto.randomUUID = () => crypto.randomUUID();
w.URL.createObjectURL = () => 'blob:http://localhost:8888/falso';
w.URL.revokeObjectURL = () => {};
if (!w.CSS) w.CSS = {};
if (!w.CSS.escape) w.CSS.escape = s => String(s).replace(/["\\]/g, '\\$&');
w.fetch = async (url, opt) => {
  /* Link assinado do storage: devolve um "PDF". */
  if (!String(url).includes('/api/')) return { ok: true, status: 200, blob: async () => new w.Blob(['%PDF-1.4'], { type: 'application/pdf' }) };
  const [status, corpo] = await falso.api(new URL(url, w.location.href).pathname, JSON.parse(opt.body || '{}'));
  return { ok: status < 400, status, json: async () => corpo };
};
w.ARABESK_ENV = { SUPABASE_URL: 'https://falso.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_teste', LOGIN_EMAIL_DOMAIN: 'login.arabesk.app' };
w.supabase = { createClient: () => falso.cliente };
const alertas = [];

/* Tags <script> de verdade: scripts clássicos dividem o escopo global
   (um const de dados.js é visível em app.js), coisa que eval() não faz. */
for (const arq of ['js/dados.js', 'js/app.js', 'js/contratos-regras.js', 'js/contratos.js', 'js/contratos-emissao.js', 'js/fotos.js', 'js/aniversariantes.js', 'js/portal-aluno.js']) {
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
/* O nome também vai para os aria-label dos botões; o serializador do DOM não
   escapa "<" dentro de atributos, por isso a prova é a ausência do elemento. */
confere(!$('tbody-clientes').querySelector('script') && /Maria <script>x<\/script>/.test($('tbody-clientes').textContent)
  && $('tbody-clientes').querySelector('.marca-alergia'),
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
clicar($('btn-novo-plano-aluno')); await espera(20);
confere(modalAberto() && /Nova contratação/.test($('modal-title').textContent), '"Contratar plano" abre a Nova contratação (com contrato)');
w.closeModal();
w.openPlanoAlunoModal(null);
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

console.log('\n— Contratos e Multas');
w.switchView('configuracoes'); await espera(80);
confere($('card-politicas').style.display === 'block' && /Nenhuma política em vigor/.test($('politicas-resumo').textContent),
  'admin vê Contratos e Multas, com o aviso de que não há política em vigor');
confere(/Nenhum modelo publicado/.test($('modelos-lista').textContent), 'aviso de que não há modelo de contrato publicado');
w.abrirPoliticaModal('politica-inicial'); await espera(30);
confere(modalAberto() && /Pendente de validação jurídica/.test($('modal-body').textContent), 'rascunho inicial abre com o aviso de validação jurídica');
confere(/R\$ 120,00/.test($('sim-resultado').textContent), 'simulação: multa rescisória de exemplo (20% de R$ 600 = R$ 120)', $('sim-resultado').textContent);
$('pol-multa_cancelamento_percentual').value = '15';
$('pol-multa_cancelamento_percentual').dispatchEvent(new w.Event('input', { bubbles: true }));
confere(/R\$ 90,00/.test($('sim-resultado').textContent), 'simulação acompanha a mudança para 15% (R$ 90)');
await salvarModal();
confere(modalAberto() && /justificativa/.test($('ct-erro').textContent), 'sem justificativa, o erro aparece e o modal continua aberto');
preencher('pol-just', 'Redução da multa para teste de interface');
await salvarModal();
confere(!modalAberto() && falso.politicas[0].config.multa_cancelamento_percentual === 15, 'rascunho gravado pela RPC com o novo valor');
await w.abrirPublicarPolitica('politica-inicial'); await espera(30);
confere(modalAberto() && $('pub-confirmo') && $('ap-oab') && $('pub-vig').min === '2026-10-17',
  'publicação pede vigência (sem passado), aprovação jurídica e confirmação');
await salvarModal();
confere(modalAberto() && /confirmação/.test($('ct-erro').textContent), 'publicar sem confirmar é barrado na tela');
w.closeModal();
w.eval("DB.contractSettings = {assinaturaManual:true,exigirViaDigitalizada:true,gerarParcelasReceber:true,envioCopia:false}");
w.renderContratosConfig(); await espera(30);
const opc = k => d.querySelector(`#contrato-opcoes-lista [data-opcao="${k}"]`);
confere(opc('assinaturaManual').checked && opc('assinaturaManual').disabled && opc('gerarParcelasReceber').checked && !opc('envioCopia').checked,
  'opções mostram as decisões: manuscrita (fixa), parcelas mês a mês, sem envio de cópia');
confere($('btn-salvar-opcoes').style.display === '' && !opc('envioCopia').disabled, 'administrador pode alterar as opções');
opc('envioCopia').checked = true; opc('envioCopia').dispatchEvent(new w.Event('change', { bubbles: true }));
w.renderContratosConfig(); await espera(20);
confere(opc('envioCopia').checked, 'um redesenho (tempo real) não apaga a marcação ainda não salva');
clicar($('btn-salvar-opcoes')); await espera(40);
confere(falso.tabelas.app_config.find(c => c.chave === 'contractSettings')?.valor.envioCopia === true && /salvas/.test($('contrato-opcoes-status').textContent),
  'opções gravadas na configuração');
confere(erros.length === 0, 'Contratos e Multas sem erro de JavaScript', erros);

console.log('\n— Nova contratação');
falso.tabelas.pilates_plans = [{ id: 'pl1', data: { nome: 'Pilates 2x Trimestral', frequencia: '2x', ciclo: 'Trimestral', valorMensal: 300, modalidade: 'Pilates', duracao: 50 } }];
falso.tabelas.pilates_classes = [{ id: 'tu1', data: { nome: 'Manhã A', dia: 'Segunda', horario: '07:00', capacidade: 2 } },
                                 { id: 'tu2', data: { nome: 'Manhã B', dia: 'Quarta', horario: '07:00', capacidade: 2 } }];
await w.recarregarTabela('pilatesPlans'); await w.recarregarTabela('pilatesClasses'); await espera(400);
w.switchView('clientes'); w.openClientModal(cli); await espera(30);
const btnNC = [...d.querySelectorAll('#modal-body button')].find(b => /Nova contratação/.test(b.textContent));
confere(!!btnNC, 'ficha do aluno tem o botão Nova contratação');
clicar(btnNC); await espera(30);
confere(/Nova contratação/.test($('modal-title').textContent) && /Maria &lt;script&gt;/.test($('nc').innerHTML), 'abre com o aluno da ficha já escolhido (nome escapado)');
const comp = k => d.querySelector(`#nc [data-comp="${k}"]`);
confere(comp('cpf') && comp('birth') && comp('address') && !comp('phone'), 'pede só os dados que faltam na ficha (telefone já existe)');
comp('cpf').value = '529.982.247-25'; comp('birth').value = '1990-04-04'; comp('address').value = 'Rua Fictícia'; comp('number').value = '10'; comp('city').value = 'Piracuruca';
clicar($('nc-continuar')); await espera(20);
confere(/O próprio aluno é o contratante/.test($('nc').textContent), 'passo 2: contratante');
clicar($('nc-continuar')); await espera(20);
preencher('nc-plano', 'pl1'); await espera(60);
confere(/R\$ 900,00/.test($('nc').textContent) && /2 vaga\(s\) de 2/.test($('nc').textContent), 'passo 3: preço da tabela e vagas por turma', $('nc').textContent.slice(0, 300));
d.querySelector('#nc [data-turma="tu1"]').checked = true; d.querySelector('#nc [data-turma="tu2"]').checked = true;
clicar($('nc-continuar')); await espera(120);
const rev = $('nc-revisao').textContent;
confere(/Política aplicada: versão 1/.test(rev) && /R\$ 900,00/.test(rev) && /\*\*\*\.982\.247-\*\*/.test(rev), 'revisão: política, valores e CPF mascarado', rev.slice(0, 400));
confere(!/529\.982\.247-25/.test($('nc').innerHTML), 'CPF completo não aparece na tela');
clicar($('nc-btn-previa')); await espera(80);
confere(!!d.querySelector('#nc-previa iframe.ctr-pdf') && /4 página/.test($('nc-previa').textContent), 'prévia A4 exibida com contagem de páginas');
confere(!falso.tabelas.contracts?.length, 'prévia não grava contrato');
clicar($('nc-btn-emitir')); await espera(40);
confere(/Confirme que conferiu/.test($('ct-erro').textContent) && !falso.tabelas.contracts?.length, 'emitir exige a conferência com o contratante');
$('nc-conferi').checked = true;
clicar($('nc-btn-emitir')); clicar($('nc-btn-emitir')); await espera(200);
confere(falso.tabelas.contracts.length === 1, 'clique duplo emite um contrato só');
confere(/Contrato ARB-2026-00001/.test($('modal-title').textContent) && /Aguardando assinatura/.test($('modal-body').textContent), 'ficha do contrato aberta após a emissão');
confere(w.eval('DB.clients').find(c => c.id === cli).cpf === '529.982.247-25', 'dados que faltavam foram gravados na ficha do aluno');
const btnConf = [...d.querySelectorAll('#modal-body button')].find(b => /Confirmar assinatura/.test(b.textContent));
confere(btnConf && btnConf.disabled, 'confirmação bloqueada até anexar a via assinada');
const idC = falso.tabelas.contracts[0].id;
const arq = new w.File(['%PDF-1.4 via assinada'], 'via.pdf', { type: 'application/pdf' });
await w.ctrAnexarVia(idC, { files: [arq], value: '' }); await espera(120);
$('ctr-confirmo').checked = true;
await w.ctrConfirmarAssinatura(idC); await espera(150);
confere(/Assinado/.test($('modal-body').textContent) && /manuscrita/.test($('modal-body').textContent), 'assinatura manuscrita confirmada');
confere(w.eval('DB.studentPlans').some(p => p.contratoId === idC) && w.eval('DB.receivables').filter(r => r.contratoId === idC).length === 3,
  'plano do aluno e 3 parcelas mês a mês aparecem no CRM');
w.ctrVerArquivo(idC, 'contrato'); await espera(60);
confere(!!d.querySelector('#ctr-visualizador iframe') && /Imprimir A4/.test($('ctr-visualizador').textContent) && /Baixar PDF/.test($('ctr-visualizador').textContent),
  'PDF do contrato com Imprimir A4 e Baixar PDF');
w.closeModal();
w.switchView('contratos'); $('ctr-filtro').value = 'todos'; $('ctr-filtro').dispatchEvent(new w.Event('change')); await espera(60);
confere(/ARB-2026-00001/.test($('tbody-contratos').textContent), 'contrato listado em Contratos');
w.openClientModal(cli); await espera(80);
confere(/ARB-2026-00001/.test($('ficha-contratos')?.textContent || ''), 'contrato aparece no histórico da ficha do aluno');
w.closeModal();
confere(erros.length === 0, 'Nova contratação sem erro de JavaScript', erros);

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

console.log('\n— Clientes: listagem paginada e filtros');
/* 24 cadastros a mais, direto no banco falso: 4 inativos, 1 com acento,
   2 aniversariantes de hoje (18/10) e 1 do mês. */
for (let i = 1; i <= 24; i++) {
  const n = String(i).padStart(2, '0');
  falso.tabelas.clients.push({ id: 'cx' + n, data: {
    name: i === 7 ? 'Conceição Araújo' : 'Cliente ' + n,
    phone: i === 3 ? '' : '(86) 9' + n + '00-00' + n,
    cpf: '000000000' + n,
    status: i % 6 === 0 ? 'inativo' : 'ativo',
    birth: i === 3 ? '1990-10-18' : i === 5 ? '1985-10-18' : i === 9 ? '1970-10-02' : '1980-0' + ((i % 9) + 1) + '-15'
  } });
}
await w.recarregarTabela('clients'); await espera(400);
w.switchView('clientes'); await espera(60);
const linhas = () => [...$('tbody-clientes').querySelectorAll('tr')];
confere(linhas().length === 10, 'mostra 10 clientes por página', linhas().length);
confere(/21 clientes encontrados/.test($('pag-clientes-total').textContent) && /Página 1 de 3/.test($('pag-clientes-atual').textContent),
  'total (só ativos, por padrão) e página atual', $('pag-clientes-total').textContent + ' / ' + $('pag-clientes-atual').textContent);
confere($('pag-clientes-ant').disabled && !$('pag-clientes-prox').disabled, 'Anterior desabilitado na primeira página');
confere(!!$('tbody-clientes').querySelector('.avatar-foto .avatar-iniciais') && !!$('tbody-clientes').querySelector('.pill.concluido'),
  'linha com avatar de iniciais e status');
clicar($('pag-clientes-prox')); await espera(40);
confere(/Página 2 de 3/.test($('pag-clientes-atual').textContent) && linhas().length === 10, 'Próxima leva à página 2');
clicar($('pag-clientes-prox')); await espera(40);
confere(/Página 3 de 3/.test($('pag-clientes-atual').textContent) && linhas().length === 1 && $('pag-clientes-prox').disabled,
  'última página com o restante e Próxima desabilitado');
const busca = $('busca-cliente');
busca.value = 'conceicao'; busca.dispatchEvent(new w.Event('input', { bubbles: true }));
await espera(100);
confere(/Página 3/.test($('pag-clientes-atual').textContent), 'busca espera a pausa na digitação (debounce)');
await espera(350);
confere(linhas().length === 1 && /Conceição Araújo/.test($('tbody-clientes').textContent) && /Página 1 de 1/.test($('pag-clientes-atual').textContent),
  'busca sem acento acha "Conceição" em toda a base e volta à página 1');
confere(!$('btn-limpar-filtros-clientes').hidden, 'botão Limpar filtros aparece com filtro ativo');
busca.value = '000000000 11'; busca.dispatchEvent(new w.Event('input', { bubbles: true })); await espera(400);
confere(linhas().length === 1 && /Cliente 11/.test($('tbody-clientes').textContent), 'busca por CPF');
busca.value = '91100'; busca.dispatchEvent(new w.Event('input', { bubbles: true })); await espera(400);
confere(linhas().length === 1 && /Cliente 11/.test($('tbody-clientes').textContent), 'busca por telefone');
clicar($('btn-limpar-filtros-clientes')); await espera(40);
confere(busca.value === '' && /21 clientes/.test($('pag-clientes-total').textContent) && $('btn-limpar-filtros-clientes').hidden, 'Limpar filtros restaura a lista');
preencher('filtro-cliente-situacao', 'inativos'); await espera(40);
confere(linhas().length === 4 && linhas().every(l => /Inativo/.test(l.textContent)), 'filtro de situação: inativos');
preencher('filtro-cliente-situacao', 'todos'); await espera(40);
confere(/25 clientes/.test($('pag-clientes-total').textContent), 'filtro de situação: todos');
preencher('filtro-cliente-aniversario', 'hoje'); await espera(40);
confere(linhas().length === 2, 'filtro combinado: aniversariantes de hoje', linhas().length);
preencher('filtro-cliente-aniversario', 'mes'); preencher('filtro-cliente-plano', '__sem_plano__'); await espera(40);
confere(linhas().length === 3, 'filtros combinados: aniversariantes do mês sem plano', linhas().length);
preencher('filtro-cliente-plano', '2x semana'); await espera(40);
confere(/Nenhum cliente encontrado/.test($('tbody-clientes').textContent), 'sem resultado mostra aviso amigável');
clicar($('btn-limpar-filtros-clientes')); await espera(40);
confere([...$('filtro-cliente-plano').options].some(o => o.value === '2x semana'), 'filtro de plano lista os planos ativos');

console.log('\n— Aniversariantes do mês');
confere(!$('card-aniv-mes').hidden && $('aniv-mes-lista').querySelectorAll('.aniv-item').length === 3,
  'seção do mês lista os 3 clientes ativos de outubro', $('aniv-mes-lista').textContent.slice(0, 200));
const itensMes = [...$('aniv-mes-lista').querySelectorAll('.aniv-item')];
confere(/^02/.test(itensMes[0].querySelector('.aniv-dia').textContent) && itensMes.filter(i => i.classList.contains('hoje')).length === 2,
  'ordem por dia e destaque de quem faz aniversário hoje');
confere(/Outubro/.test($('aniv-mes-sub').textContent) && !/anos/.test($('aniv-mes-lista').textContent), 'mês vigente e idade oculta');
confere(/Sem WhatsApp válido/.test(itensMes.find(i => /Cliente 03/.test(i.textContent)).textContent),
  'cliente sem telefone não ganha link (aviso no lugar)');
preencher('filtro-cliente-situacao', 'inativos'); await espera(40);
confere($('aniv-mes-lista').querySelectorAll('.aniv-item').length === 3, 'filtro da listagem não mexe na seção do mês');
clicar($('btn-limpar-filtros-clientes')); await espera(40);

console.log('\n— Pop-up de aniversariantes');
await w.logoutCRM(); await espera(40);
preencher('login-cpf', '111.111.111-11'); preencher('login-password', 'SenhaForte123');
await w.performLogin(); await espera(150);
confere(!$('aniv-overlay').hidden && /Hoje é dia de celebrar/.test($('aniv-titulo').textContent), 'pop-up abre na primeira entrada do dia');
const cards = [...$('aniv-lista').querySelectorAll('.aniv-card')];
confere(cards.length === 2 && cards.every(c => /Aluno/.test(c.textContent)), 'um cartão por aniversariante, identificado como aluno');
const cardSem = cards.find(c => /Cliente 03/.test(c.textContent));
const cardCom = cards.find(c => /Cliente 05/.test(c.textContent));
confere(cardSem.querySelector('button[disabled]') && /Atualize o contato/.test(cardSem.textContent), 'sem telefone válido: botão desabilitado e aviso');
aberturas.length = 0;
clicar(cardCom.querySelector('.btn-felicitar')); await espera(30);
const url = aberturas[0]?.[0] || '';
const texto = decodeURIComponent(url.split('?text=')[1] || '');
confere(url.startsWith('https://wa.me/5586905000005?text=') && aberturas[0][1] === '_blank', 'WhatsApp com DDI 55 e número normalizado', url.slice(0, 60));
confere(/^🎉 Feliz aniversário, Cliente! 🎂/.test(texto) && /Equipe Arabesk Fisioterapia & Saúde 💚$/.test(texto), 'mensagem padrão com o primeiro nome', texto.slice(0, 60));
confere(falso.felicitacoes.length === 1 && falso.felicitacoes[0].p_id === 'cx05', 'acionamento registrado (sem envio automático)');
confere(/WhatsApp aberto/.test(cardCom.querySelector('.btn-felicitar').textContent), 'botão indica que o WhatsApp foi aberto');
clicar($('aniv-fechar')); await espera(20);
confere($('aniv-overlay').hidden, 'fechar esconde o pop-up');
await w.logoutCRM(); await espera(40);
preencher('login-password', 'SenhaForte123');
await w.performLogin(); await espera(150);
confere($('app').style.visibility === 'visible' && $('aniv-overlay').hidden, 'não reabre sozinho no mesmo dia para o mesmo usuário');
clicar($('btn-aniversariantes')); await espera(40);
confere(!$('aniv-overlay').hidden && $('aniv-lista').querySelectorAll('.aniv-card').length === 2, 'botão 🎂 do topo consulta de novo');
$('aniv-overlay').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await espera(20);
confere($('aniv-overlay').hidden, 'Esc fecha o pop-up');

console.log('\n— Foto de perfil');
w.switchView('clientes'); await espera(40);
w.openClientModal('cx05'); await espera(20);
confere(!!$('foto-palco') && /Adicionar foto/.test($('foto-escolher-rotulo').textContent), 'ficha mostra o editor de foto');
w.lerArquivoFoto(new w.File(['x'], 'animacao.gif', { type: 'image/gif' }));
confere(/Formato não aceito/.test($('foto-erro').textContent), 'recusa formato fora de JPG/PNG/WebP');
w.lerArquivoFoto(new w.File([new Uint8Array(11 * 1024 * 1024)], 'grande.jpg', { type: 'image/jpeg' }));
confere(/10 MB/.test($('foto-erro').textContent), 'recusa arquivo acima de 10 MB');
w.iniciarEnquadramento({ naturalWidth: 800, naturalHeight: 600 }, 'blob:http://localhost:8888/falso');
const rec = () => d.querySelector('#foto-palco .foto-recorte');
confere(rec() && rec().style.width === '176px' && rec().style.left === '-22px' && !$('foto-zoom').hidden,
  'prévia cobre o círculo, centralizada, com zoom disponível', rec()?.style.cssText);
w.zoomFoto(2);
confere(rec().style.width === '352px', 'zoom amplia a imagem');
$('foto-palco').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
confere(rec().style.left !== '-110px', 'enquadramento ajustável pelo teclado');
w.exportarFotoRecortada = async () => new w.Blob(['webp'], { type: 'image/webp' });
await salvarModal(); await espera(40);
const enviado = falso.armazenamento.enviados.at(-1);
const fotoCx05 = () => falso.tabelas.clients.find(c => c.id === 'cx05').data.foto;
confere(enviado && enviado.bucket === 'fotos' && /^clientes\/cx05\/[0-9a-f-]{36}\.webp$/.test(enviado.path) && fotoCx05() === enviado.path && !modalAberto(),
  'foto enviada para a pasta do cliente e caminho gravado na ficha', enviado);
await espera(40);
confere(!!$('tbody-clientes').querySelector(`[data-foto="${enviado.path}"] img.foto-img`), 'listagem exibe a foto (link assinado)');
w.openClientModal('cx05'); await espera(20);
confere(/Trocar foto/.test($('foto-escolher-rotulo').textContent) && !$('foto-remover').hidden, 'ficha com foto oferece trocar e remover');
w.alternarRemocaoFoto();
confere(/Desfazer remoção/.test($('foto-remover').textContent), 'remoção pode ser desfeita antes de salvar');
await salvarModal(); await espera(40);
confere(fotoCx05() === '' && falso.armazenamento.removidos.some(r => r.path === enviado.path), 'remover apaga a referência e o arquivo');

w.switchView('funcionarios'); await espera(20);
const prof2 = falso.tabelas.staff[1];
w.openStaffModal(prof2.id); await espera(20);
preencher('f-nascimento', '1988-10-18');
w.iniciarEnquadramento({ naturalWidth: 600, naturalHeight: 900 }, 'blob:http://localhost:8888/falso');
await salvarModal(); await espera(60);
confere(prof2.data.birth === '1988-10-18' && /^funcionarios\/[^/]+\/[0-9a-f-]{36}\.webp$/.test(prof2.data.foto || '') && !modalAberto(),
  'funcionário: nascimento e foto gravados pela função do servidor', prof2.data);
confere(!!$('tbody-funcionarios').querySelector(`[data-foto="${prof2.data.foto}"]`), 'foto do funcionário na listagem');

console.log('\n— Configurações > Aniversariantes');
w.switchView('configuracoes'); await espera(60);
confere($('card-aniversariantes').style.display === 'block' && d.querySelectorAll('#aniv-config [data-aniv-opcao]').length === 5,
  'administrador vê as opções de aniversariantes');
d.querySelector('#aniv-config [data-aniv-opcao="mostrarIdade"]').checked = true;
preencher('aniv-regra29', '1mar');
$('aniv-mensagem').value = 'Parabéns, {primeiro_nome}! Equipe Arabesk';
$('aniv-mensagem').dispatchEvent(new w.Event('input', { bubbles: true }));
confere($('aniv-previa').textContent === 'Parabéns, Maria! Equipe Arabesk', 'prévia da mensagem com o nome de exemplo');
clicar($('btn-salvar-aniv')); await espera(40);
const cfgSalva = falso.tabelas.app_config.find(c => c.chave === 'birthdaySettings')?.valor || {};
confere(cfgSalva.mostrarIdade === true && cfgSalva.regra29Fev === '1mar' && /salvas/.test($('aniv-config-status').textContent),
  'configurações gravadas', cfgSalva);
await w.recarregarTabela('staff'); await espera(400);
clicar($('btn-aniversariantes')); await espera(40);
const cardFunc = [...$('aniv-lista').querySelectorAll('.aniv-card')].find(c => /Funcionário/.test(c.textContent));
confere(cardFunc && /38 anos/.test(cardFunc.textContent), 'funcionário aparece no pop-up e a idade, habilitada, aparece');
aberturas.length = 0;
clicar([...$('aniv-lista').querySelectorAll('.btn-felicitar')][0]); await espera(20);
confere(/Parab%C3%A9ns%2C%20Cliente!/.test(aberturas[0]?.[0] || ''), 'mensagem editada é usada no WhatsApp', aberturas[0]?.[0]);
clicar($('aniv-ok')); await espera(20);

console.log('\n— Portal do Aluno (lado da clínica)');
w.switchView('clientes'); await espera(30);
w.openClientModal('cx05'); await espera(20);
const btnAcesso = [...d.querySelectorAll('#modal-body button')].find(b => /Acesso ao app/.test(b.textContent));
clicar(btnAcesso); await espera(60);
confere(/Ainda não ativou/.test($('acesso-area').textContent) && !/senha atual/i.test($('acesso-area').textContent), 'ficha mostra a situação do acesso ao app');
clicar([...d.querySelectorAll('#acesso-area button')].find(b => /Gerar código de ativação/.test(b.textContent))); await espera(60);
confere(/K7QM 2XPA/.test($('acesso-area').textContent) && /pessoalmente/.test($('acesso-area').textContent) && /DDMM/.test($('acesso-area').textContent),
  'código de ativação aparece uma vez, com as instruções de entrega');
clicar([...d.querySelectorAll('#acesso-area button')].find(b => /Suspender/.test(b.textContent))); await espera(60);
confere(/Suspenso/.test($('acesso-area').textContent) && [...d.querySelectorAll('#acesso-area button')].some(b => /Reativar/.test(b.textContent)),
  'suspender e reativar pela ficha');
w.closeModal();
falso.tabelas.clients.find(c => c.id === 'cx03').data.birth = '';
await w.recarregarTabela('clients'); await espera(400);
w.openAcessoAlunoModal('cx03'); await espera(60);
confere(/data de nascimento/.test($('acesso-area').textContent) && [...d.querySelectorAll('#acesso-area button')].find(b => /Gerar código/.test(b.textContent)).disabled,
  'sem data de nascimento, o código não é gerado');
w.closeModal();
w.switchView('configuracoes'); await espera(60);
confere($('card-portal-aluno').style.display === 'block' && d.querySelector('#portal-config [data-portal-opcao="pagamentosOnline"]').disabled
  && /suspenso/.test($('portal-resumo').textContent), 'administrador vê o Portal do Aluno; pagamento online travado sem provedor');
$('portal-zap').value = '(86) 99999-0000'; $('portal-zap').dispatchEvent(new w.Event('input', { bubbles: true }));
clicar($('btn-salvar-portal')); await espera(40);
confere(falso.tabelas.app_config.find(c => c.chave === 'studentPortalSettings')?.valor.whatsapp === '(86) 99999-0000' && /salvas/.test($('portal-config-status').textContent),
  'configurações do portal gravadas');

console.log('\n— Portal do Aluno, fase 2 (lado da clínica)');
w.switchView('pilates'); await espera(30);
w.openCheckinModal('cx05'); await espera(30);
confere(/nunca aparece no app/.test($('modal-body').textContent) && !!$('f-ck-feedback'), 'check-in separa anotação interna do feedback ao aluno');
preencher('f-ck-hora', '06:30'); $('f-ck-feedback').value = 'Excelente evolução na mobilidade.'; $('f-ck-compartilhar').checked = true;
await salvarModal(); await espera(60);
const ckNovo = falso.tabelas.checkins.at(-1).id;
confere(falso.feedbacks[ckNovo]?.compartilhado === true && /mobilidade/.test(falso.feedbacks[ckNovo].texto), 'feedback compartilhável gravado junto com a presença');
falso.avaliacoes[ckNovo] = { nota: 4, comentario: 'Muito boa!' };
await w.recarregarTabela('timeline'); await espera(400);
w.openClientModal('cx05'); await espera(80);
const evApp = () => d.querySelector(`#modal-body .evento-app[data-checkin="${ckNovo}"]`);
confere(/Visível no app/.test(evApp()?.textContent || '') && /Muito boa!/.test(evApp().textContent) && evApp().querySelector('.estrelas'),
  'histórico da ficha mostra o feedback e a avaliação do aluno', evApp()?.textContent);
clicar([...evApp().querySelectorAll('button')].find(b => /Editar feedback/.test(b.textContent))); await espera(20);
evApp().querySelector('textarea').value = 'Continue trabalhando a respiração.'; evApp().querySelector('input[type=checkbox]').checked = false;
clicar([...evApp().querySelectorAll('button')].find(b => /Salvar/.test(b.textContent))); await espera(60);
confere(falso.feedbacks[ckNovo].compartilhado === false && /Só interno/.test(evApp().textContent), 'feedback editado na própria ficha (agora só interno)');
w.closeModal();
w.switchView('pilates'); await espera(60);
confere($('pil-app-qtd').textContent === '1' && !$('pil-app-qtd').hidden, 'aba App do aluno mostra quantos pedidos aguardam');
w.trocarAbaPilates('app'); await espera(80);
confere(/Remarcação de aula/.test($('pil-app').textContent) && /Sexta cedo/.test($('pil-app').textContent) && /não muda a agenda/.test($('pil-app').textContent),
  'pedido de remarcação com motivo, preferência e o aviso sobre a agenda');
confere(/4,5/.test($('pil-app').textContent) && /Adorei a aula!/.test($('pil-app').textContent), 'avaliações com média e comentários');
const itemSol = () => d.querySelector('#pil-app [data-sol="sol1"]');
clicar([...itemSol().querySelectorAll('button')].find(b => /Recusar/.test(b.textContent))); await espera(40);
confere(/motivo da recusa/.test(itemSol().querySelector('.agenda-rule-error').textContent), 'recusar exige uma resposta ao aluno');
itemSol().querySelector('textarea').value = 'Remarcada para sexta 07:00.';
clicar([...itemSol().querySelectorAll('button')].find(b => /Aprovar/.test(b.textContent))); await espera(80);
confere(falso.solicitacoes[0].status === 'aprovada' && /Nenhum pedido aguardando/.test($('pil-app').textContent) && $('pil-app-qtd').hidden,
  'aprovar responde o aluno e tira o pedido da fila');
w.switchView('configuracoes'); await espera(60);
confere(d.querySelectorAll('#portal-config [data-portal-opcao]').length === 9 && !/Em preparação/.test($('portal-config').textContent),
  'opções da fase 2 ativas nas configurações (inclui renovação/cancelamento)');
preencher('com-titulo', 'Feriado'); $('com-texto').value = 'A clínica fecha na sexta.';
clicar($('btn-publicar-comunicado')); await espera(60);
confere(falso.comunicados.length === 1 && /Feriado/.test($('com-lista').textContent) && /No app/.test($('com-lista').textContent), 'administrador publica comunicado no app');
clicar([...$('com-lista').querySelectorAll('button')].find(b => /Remover/.test(b.textContent))); await espera(60);
confere(falso.comunicados.length === 0, 'administrador remove comunicado');

console.log('\n— Erros de JavaScript');
confere(erros.length === 0, 'nenhum erro de JavaScript durante o roteiro', erros);
const inesperados = alertas.filter(a => !/sem WhatsApp/.test(a));
confere(inesperados.length === 0, 'nenhum alerta inesperado', inesperados);

console.log(`\n${ok} ok, ${falhas} falha(s)`);
w.close();
process.exit(falhas ? 1 : 0);
