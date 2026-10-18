// Monta um contrato a partir do que está no banco e do formulário.
// Função pura: não lê banco nem relógio (tudo chega em "ctx"/"dados").
// O navegador só envia escolhas (aluno, plano, turmas, datas); preço,
// política, modelo e vagas vêm do banco, e os valores dos {{tokens}}
// saem daqui — validados — para o PDF.
import { createHash } from 'node:crypto';
import '../../../public/js/contratos-regras.js';

const R = globalThis.ContratosRegras;

export const FORMAS_PAGAMENTO = ['PIX', 'Dinheiro', 'Cartão de crédito', 'Cartão de débito', 'Boleto', 'TED', 'Crediário'];
const MESES_DO_CICLO = { Mensal: 1, Trimestral: 3, Semestral: 6, Anual: 12 };
const ORDEM_DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

/* Texto que vai para o contrato: sem caracteres de controle nem emoji,
   espaços normalizados e tamanho limitado. */
export function limpar(v, max = 200) {
  return String(v == null ? '' : v).normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\p{Extended_Pictographic}|️/gu, '')
    .replace(/\s+/g, ' ').trim().slice(0, max);
}
const digitos = v => String(v == null ? '' : v).replace(/\D/g, '');

function enderecoDe(c) {
  const linha = [limpar(c.address, 150), limpar(c.number, 20)].filter(Boolean).join(', ');
  const cidade = [limpar(c.city, 80), limpar(c.state, 30)].filter(Boolean).join('/');
  const cep = digitos(c.cep).length === 8 ? 'CEP ' + digitos(c.cep).replace(/(\d{5})(\d{3})/, '$1-$2') : '';
  return { texto: [linha, limpar(c.district, 80), cidade, cep].filter(Boolean).join(', '),
           completo: !!(limpar(c.address) && limpar(c.number) && limpar(c.city)) };
}

function ordemDia(texto) {
  const t = String(texto || '').toLowerCase().normalize('NFC');
  const i = ORDEM_DIAS.findIndex(d => t.startsWith(d));
  return i < 0 ? 9 : i;
}

/* ctx:   { hoje, politica, modelo, divergencias, opcoes, catalogo }
   dados: { cliente, plano, turmas, ocupacao, podeAjustarPreco }
   form:  escolhas do formulário (ver contratos.js)                       */
export function montarContrato(ctx, dados, form) {
  const erros = [], avisos = [];
  const erro = (campo, msg) => erros.push({ campo, mensagem: msg });

  if (!ctx.politica) erro('politica', 'Não há política contratual em vigor. Publique uma em Configurações > Contratos e Multas.');
  if (!ctx.modelo) erro('modelo', 'Não há modelo de contrato publicado.');
  for (const d of ctx.divergencias || []) {
    erro('modelo', `Cláusula ${d.clausula}: o modelo diz ${R.numeroCurto(d.valor_modelo)} e a política vigente ${R.numeroCurto(d.valor_politica)}. Emissão bloqueada até publicar um modelo compatível.`);
  }

  /* ---------- aluno ---------- */
  const c = dados.cliente;
  if (!c) { erro('aluno', 'Aluno não encontrado.'); return { erros, avisos }; }
  /* Complementos só preenchem o que está VAZIO na ficha; nunca sobrescrevem. */
  const comp = form.complementos || {};
  const campo = (k) => (limpar(c[k], 300) || limpar(comp[k], 300));
  const ficha = {};
  for (const k of ['cpf', 'birth', 'phone', 'email', 'address', 'number', 'district', 'city', 'state', 'cep']) ficha[k] = campo(k);

  const aluno = { clientId: c.id, nome: limpar(c.name, 150), cpf: digitos(ficha.cpf), nascimento: ficha.birth.slice(0, 10) };
  if (!aluno.nome) erro('aluno', 'O aluno precisa ter nome completo na ficha.');
  if (!R.dataValida(aluno.nascimento)) erro('aluno_nascimento', 'Informe a data de nascimento do aluno.');
  else if (aluno.nascimento > ctx.hoje) erro('aluno_nascimento', 'Data de nascimento do aluno no futuro.');
  if (aluno.cpf && !R.validarCPF(aluno.cpf)) erro('aluno_cpf', 'CPF do aluno inválido.');
  const idade = R.dataValida(aluno.nascimento) && aluno.nascimento <= ctx.hoje ? R.idadeEm(aluno.nascimento, ctx.hoje) : null;
  const menor = idade !== null && idade < 18;

  /* ---------- contratante ---------- */
  let contratante;
  if (form.contratante === 'responsavel') {
    const r = form.responsavel || {};
    contratante = {
      tipo: 'responsavel', nome: limpar(r.nome, 150), cpf: digitos(r.cpf), nascimento: limpar(r.nascimento, 10),
      telefone: digitos(r.telefone), email: limpar(r.email, 120),
      endereco: enderecoDe({ address: r.endereco, number: r.numero, district: r.bairro, city: r.cidade, state: r.estado, cep: r.cep })
    };
    if (contratante.cpf && contratante.cpf === aluno.cpf) erro('responsavel_cpf', 'O responsável precisa ser outra pessoa (CPF igual ao do aluno).');
  } else {
    if (menor) erro('contratante', `O aluno tem ${idade} anos: o contrato precisa ser firmado pelo responsável legal.`);
    contratante = { tipo: 'aluno', nome: aluno.nome, cpf: aluno.cpf, nascimento: aluno.nascimento,
                    telefone: digitos(ficha.phone), email: ficha.email, endereco: enderecoDe(ficha) };
    if (!aluno.cpf) erro('aluno_cpf', 'Informe o CPF do aluno (ele é o contratante).');
  }
  const rotC = contratante.tipo === 'aluno' ? 'do aluno' : 'do responsável';
  if (!contratante.nome) erro('contratante', `Informe o nome ${rotC}.`);
  if (contratante.tipo === 'responsavel' && !R.validarCPF(contratante.cpf)) erro('responsavel_cpf', 'CPF do responsável inválido.');
  if (!R.dataValida(contratante.nascimento)) erro('contratante_nascimento', `Informe a data de nascimento ${rotC}.`);
  else if (R.idadeEm(contratante.nascimento, ctx.hoje) < 18) erro('contratante_nascimento', 'O contratante precisa ser maior de idade.');
  if (contratante.telefone.length < 10) erro('contratante_telefone', `Informe o telefone ${rotC} com DDD.`);
  if (contratante.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contratante.email)) erro('contratante_email', 'E-mail do contratante inválido.');
  if (!contratante.endereco.completo) erro('contratante_endereco', `Complete o endereço ${rotC} (logradouro, número e cidade).`);

  /* ---------- plano (preço oficial do banco) ---------- */
  const p = dados.plano;
  let meses = 0, tabela = 0, freq = 0;
  if (!p) erro('plano', 'Escolha um plano do catálogo.');
  else {
    meses = MESES_DO_CICLO[p.data.ciclo] || 0;
    if (!meses) erro('plano', `Ciclo do plano desconhecido: ${limpar(p.data.ciclo)}.`);
    tabela = Math.round(Number(p.data.valorMensal) * 100) * meses;
    if (!Number.isSafeInteger(tabela) || tabela <= 0) erro('plano', 'O plano não tem preço na tabela. Peça ao Financeiro para cadastrar o valor.');
    freq = parseInt(String(p.data.frequencia || '').replace(/\D/g, ''), 10) || 0;
    if (!freq || /ou mais|personal/i.test(String(p.data.frequencia))) freq = Number(form.frequencia) || freq;
    if (!Number.isInteger(freq) || freq < 1 || freq > 7) erro('frequencia', 'Informe a frequência semanal (1 a 7 aulas).');
  }

  /* ---------- turmas e vagas ---------- */
  const ids = [...new Set((form.turmaIds || []).map(String))];
  const turmas = [];
  if (!ids.length) erro('turmas', 'Escolha ao menos uma turma (dia e horário).');
  for (const id of ids) {
    const t = (dados.turmas || []).find(x => String(x.id) === id);
    if (!t) { erro('turmas', 'Uma das turmas escolhidas não existe mais.'); continue; }
    const oc = (dados.ocupacao || {})[id] || { ocupadas: 0, limite: 0 };
    if (oc.ocupadas + 1 > oc.limite) erro('turmas', `A turma ${limpar(t.data.nome)} está sem vaga (${oc.ocupadas} de ${oc.limite}).`);
    turmas.push({ id, nome: limpar(t.data.nome, 80), dia: limpar(t.data.dia, 40), horario: limpar(t.data.horario, 5) });
  }
  turmas.sort((a, b) => ordemDia(a.dia) - ordemDia(b.dia) || a.horario.localeCompare(b.horario));
  if (freq && turmas.length && turmas.length !== freq) {
    avisos.push(`O plano é de ${freq} aula(s) por semana e foram escolhidas ${turmas.length} turma(s). Confira se cada turma corresponde a um dia.`);
  }

  /* ---------- datas, parcelas e pagamento ---------- */
  const inicio = String(form.dataInicio || '');
  if (!R.dataValida(inicio)) erro('data_inicio', 'Informe a data de início.');
  else if (inicio < ctx.hoje) erro('data_inicio', 'A data de início não pode ser anterior a hoje.');
  const dia = Number(form.diaVencimento);
  if (!Number.isInteger(dia) || dia < 1 || dia > 31) erro('dia_vencimento', 'Dia de vencimento entre 1 e 31.');
  const nParc = Number(form.parcelas);
  if (meses && (!Number.isInteger(nParc) || nParc < 1 || nParc > meses)) erro('parcelas', `Número de parcelas entre 1 e ${meses} (uma por mês, no máximo).`);
  const forma = limpar(form.formaPagamento, 40);
  if (!FORMAS_PAGAMENTO.includes(forma)) erro('forma_pagamento', 'Escolha a forma de pagamento.');
  const duracao = Number(form.duracaoMin);
  if (!Number.isInteger(duracao) || duracao < 20 || duracao > 180) erro('duracao', 'Duração da aula entre 20 e 180 minutos.');

  /* ---------- ajuste de preço ---------- */
  let total = tabela, ajuste = null;
  if (form.ajuste && form.ajuste.valorCent !== undefined && form.ajuste.valorCent !== null && form.ajuste.valorCent !== '') {
    const v = Number(form.ajuste.valorCent);
    const just = limpar(form.ajuste.justificativa, 500);
    if (!dados.podeAjustarPreco) erro('ajuste', 'Ajuste de preço exige permissão do Financeiro.');
    else if (!Number.isSafeInteger(v) || v <= 0) erro('ajuste', 'Valor ajustado inválido.');
    else if (just.length < 10) erro('ajuste', 'Justifique o ajuste de preço (ao menos 10 caracteres).');
    else if (v !== tabela) { total = v; ajuste = { valor_cent: v, tabela_cent: tabela, justificativa: just }; }
  }

  if (erros.length) return { erros, avisos };

  const fim = R.fimDaVigencia(inicio, meses);
  const valores = R.dividirParcelas(total, nParc);
  const vencs = R.vencimentosMensais(inicio, dia, nParc);
  if (vencs[vencs.length - 1] > fim) avisos.push('A última parcela vence depois do fim da vigência. Confira o dia de vencimento.');
  const parcelas = valores.map((v, i) => ({ n: i + 1, vencimento: vencs[i], valor_cent: v }));

  const partes = {
    contratante: { tipo: contratante.tipo, nome: contratante.nome, cpf: contratante.cpf, nascimento: contratante.nascimento,
                   telefone: contratante.telefone, email: contratante.email, endereco: contratante.endereco.texto },
    aluno: { clientId: aluno.clientId, nome: aluno.nome, cpf: aluno.cpf, nascimento: aluno.nascimento },
    menor
  };
  const termos = {
    plano_id: p.id, plano_nome: limpar(p.data.nome, 120), meses, frequencia_semanal: freq,
    modalidade: limpar(p.data.modalidade || 'Pilates', 60), duracao_aula_minutos: duracao,
    turmas, dias_horarios: turmas.map(t => `${t.dia} às ${t.horario}${t.nome ? ' (' + t.nome + ')' : ''}`).join('; '),
    data_inicio: inicio, data_fim: fim, aulas_previstas: freq * 4 * meses,
    preco_tabela_cent: tabela, valor_total_cent: total, ajuste,
    parcelas, quantidade_parcelas: nParc, dia_vencimento: dia, forma_pagamento: forma,
    unidade: limpar(ctx.opcoes?.unidadeAtendimento, 300)
  };
  if (!termos.unidade) return { erros: [{ campo: 'unidade', mensagem: 'Configure a unidade de atendimento nas opções da contratação.' }], avisos };
  return { erros, avisos, partes, termos };
}

/* Valores dos {{tokens}} (exceto número e hash, que nascem na emissão). */
export function valoresDoContrato(ctx, partes, termos) {
  const cat = ctx.catalogo || {};
  const C = partes.contratante, A = partes.aluno;
  const moeda = cent => `${R.moedaBR(cent)} (${R.moedaExtenso(cent)})`;
  const ps = termos.parcelas;
  const iguais = ps.every(x => x.valor_cent === ps[0].valor_cent);
  const v = {
    versao_contrato: String(ctx.modelo.version),
    contratante_nome: C.nome, contratante_cpf: R.formatarCPF(C.cpf), contratante_nascimento: R.dataBR(C.nascimento),
    contratante_telefone: R.formatarTelefone(C.telefone), contratante_email: C.email || 'não informado',
    contratante_endereco: C.endereco,
    aluno_nome: A.nome, aluno_cpf: A.cpf ? R.formatarCPF(A.cpf) : 'não informado', aluno_nascimento: R.dataBR(A.nascimento),
    plano_nome: termos.plano_nome, plano_meses: String(termos.meses), frequencia_semanal: String(termos.frequencia_semanal),
    modalidade: termos.modalidade, dias_horarios: termos.dias_horarios,
    duracao_aula_minutos: String(termos.duracao_aula_minutos),
    data_inicio: R.dataBR(termos.data_inicio), data_fim: R.dataBR(termos.data_fim),
    valor_total: moeda(termos.valor_total_cent),
    valor_parcela: iguais ? moeda(ps[0].valor_cent)
      : `${moeda(ps[0].valor_cent)} na 1ª parcela e R$ ${moeda(ps[1].valor_cent)} nas demais`,
    quantidade_parcelas: `${termos.quantidade_parcelas} (${R.extenso(termos.quantidade_parcelas, true)})`,
    dia_vencimento: String(termos.dia_vencimento), forma_pagamento: termos.forma_pagamento,
    unidade_atendimento: termos.unidade,
    politica_versao: String(ctx.politica.version), politica_vigencia_inicio: R.dataBR(ctx.politica.effective_from),
    /* Assinatura manuscrita: data preenchida à mão; sem assinatura eletrônica. */
    data_assinatura: '_____ de ____________________ de ________',
    assinatura_id: 'não se aplica (assinatura manuscrita)',
    assinatura_timestamp: 'não se aplica'
  };
  for (const p of (cat.parametros || []).filter(x => x.token && x.formato)) {
    const val = ctx.politica.config[p.chave];
    if (val !== undefined && val !== null) v[p.token] = R.formatarParametro(p.formato, val);
  }
  return v;
}

/* Valores finais: número do contrato e o hash do CONTEÚDO (modelo +
   valores), que pode ser impresso no próprio documento. O hash do
   arquivo PDF fica registrado à parte, no banco. */
export function valoresFinais(base, numero, modeloSha) {
  const v = { ...base, contrato_numero: numero };
  const canonico = JSON.stringify({ modelo: modeloSha, valores: Object.keys(v).sort().map(k => [k, v[k]]) });
  v.documento_sha256 = createHash('sha256').update(canonico).digest('hex');
  return v;
}
