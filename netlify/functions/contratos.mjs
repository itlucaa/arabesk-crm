// Contratos: única porta de escrita.
//   calcular             confere tudo e devolve o resumo (nada é gravado)
//   previa               idem + PDF A4 com marca d'água (nada é gravado)
//   emitir               grava o contrato, gera o PDF final e guarda no bucket privado
//   arquivo              link temporário (2 min) do PDF ou da via assinada
//   anexar_via           guarda a via assinada digitalizada (PDF, JPG ou PNG)
//   confirmar_assinatura ativa: plano, turmas, parcelas e linha do tempo
//   cancelar             contrato ainda não assinado
// Quem chamou é identificado pelo token; a permissão é conferida aqui e de
// novo no banco. Arquivos e registros são gravados com a chave secreta.
import { createHash } from 'node:crypto';
import { handler, chamador, clienteAdmin, ErroHttp } from './_lib/comum.mjs';
import { montarContrato, valoresDoContrato, valoresFinais } from './_lib/contrato-termos.mjs';
import { gerarPdf } from './_lib/contrato-pdf.mjs';
import '../../public/js/contratos-regras.js';

const R = globalThis.ContratosRegras;
const BUCKET = 'contratos';
const LIMITE_VIA = 4 * 1024 * 1024;
const TIPOS_VIA = {
  'application/pdf': { ext: 'pdf', assinatura: [0x25, 0x50, 0x44, 0x46] },
  'image/jpeg': { ext: 'jpg', assinatura: [0xff, 0xd8, 0xff] },
  'image/png': { ext: 'png', assinatura: [0x89, 0x50, 0x4e, 0x47] }
};

function erroDoBanco(error) {
  const status = error.code === '42501' ? 403 : error.code === '40001' || error.code === '23P01' ? 409 : 400;
  return new ErroHttp(status, error.message || 'Erro no banco.');
}
async function rpc(admin, nome, args) {
  const { data, error } = await admin.rpc(nome, args);
  if (error) throw erroDoBanco(error);
  return data;
}

/* Lê do banco tudo o que o cálculo precisa e monta o contrato. */
async function calcular(eu, admin, form) {
  const ctx = await rpc(admin, 'contrato_contexto', { p_staff_id: eu.staff.id });
  const clientId = String(form.clientId || '');
  const [{ data: cli }, { data: plano }, { data: turmas }] = await Promise.all([
    admin.from('clients').select('id, data').eq('id', clientId).maybeSingle(),
    admin.from('pilates_plans').select('id, data').eq('id', String(form.planoId || '')).maybeSingle(),
    admin.from('pilates_classes').select('id, data')
  ]);
  const meses = { Mensal: 1, Trimestral: 3, Semestral: 6, Anual: 12 }[plano?.data?.ciclo] || 1;
  const inicio = R.dataValida(form.dataInicio) ? form.dataInicio : ctx.hoje;
  const ocupacao = await rpc(admin, 'turmas_ocupacao', { p_inicio: inicio, p_fim: R.fimDaVigencia(inicio, meses),
                                                         p_ignorar_contrato: form.anteriorId || null });
  const { data: podeAjustar } = await eu.comoUsuario.rpc('tenho_permissao', { p_tela: 'financeiro', p_acao: 'editar' });
  const r = montarContrato(ctx, {
    cliente: cli ? { ...cli.data, id: cli.id } : null, plano, turmas: turmas || [], ocupacao, podeAjustarPreco: podeAjustar === true
  }, form);
  return { ctx, ...r };
}

function resumo(r) {
  if (r.erros.length) return { erros: r.erros, avisos: r.avisos };
  return {
    erros: [], avisos: r.avisos, partes: r.partes, termos: r.termos,
    politica: { id: r.ctx.politica.id, version: r.ctx.politica.version, effective_from: r.ctx.politica.effective_from,
                config: r.ctx.politica.config },
    modelo: { id: r.ctx.modelo.id, version: r.ctx.modelo.version, nome: r.ctx.modelo.nome }
  };
}

async function previa(eu, admin, form) {
  const r = await calcular(eu, admin, form);
  if (r.erros.length) return resumo(r);
  const valores = valoresFinais(valoresDoContrato(r.ctx, r.partes, r.termos), 'PRÉVIA — sem número', r.ctx.modelo.arquivo_sha256);
  const pdf = await gerarPdf({ corpo: r.ctx.modelo.corpo, valores, previa: true });
  return { ...resumo(r), paginas: pdf.paginas, pdfBase64: pdf.bytes.toString('base64') };
}

async function emitir(eu, admin, corpo) {
  const chave = String(corpo.idempotencyKey || '');
  if (!/^[A-Za-z0-9-]{8,100}$/.test(chave)) throw new ErroHttp(400, 'Chave de idempotência inválida.');
  const form = corpo.form || {};
  const r = await calcular(eu, admin, form);
  if (r.erros.length) throw Object.assign(new ErroHttp(400, r.erros.map(e => e.mensagem).join(' ')), { detalhes: r.erros });

  const tipo = form.anteriorId ? 'nova_versao' : 'novo';
  let contrato = await rpc(admin, 'contrato_criar', { p_staff_id: eu.staff.id, p_dados: {
    idempotency_key: chave, client_id: String(form.clientId), tipo, anterior_id: form.anteriorId || null,
    template_id: r.ctx.modelo.id, policy_id: r.ctx.politica.id, partes: r.partes, termos: r.termos
  } });
  if (contrato.status !== 'gerando') return { contrato: semValores(contrato) };

  /* O PDF sai SEMPRE do que foi gravado (inclusive numa nova tentativa),
     nunca de um recálculo. */
  const { data: modelo, error: eMod } = await admin.from('contract_templates')
    .select('corpo, arquivo_sha256, version').eq('id', contrato.template_id).single();
  if (eMod) throw new ErroHttp(500, 'Modelo do contrato não encontrado.');
  const ctxGravado = { politica: contrato.policy_snapshot, modelo: { version: contrato.template_version }, catalogo: r.ctx.catalogo };
  const valores = valoresFinais(valoresDoContrato(ctxGravado, contrato.partes, contrato.termos), contrato.numero, modelo.arquivo_sha256);
  const pdf = await gerarPdf({ corpo: modelo.corpo, valores, numero: contrato.numero, previa: false,
                               criadoEm: new Date(contrato.created_at) });
  const sha = createHash('sha256').update(pdf.bytes).digest('hex');
  const caminho = `contratos/${contrato.id}/${contrato.numero}.pdf`;
  const { error: eUp } = await admin.storage.from(BUCKET).upload(caminho, pdf.bytes, { contentType: 'application/pdf', upsert: true });
  if (eUp) { console.error('upload contrato', eUp.message); throw new ErroHttp(502, 'Não foi possível guardar o PDF. Tente de novo: o contrato não será duplicado.'); }
  contrato = await rpc(admin, 'contrato_registrar_pdf', {
    p_staff_id: eu.staff.id, p_id: contrato.id, p_path: caminho, p_sha256: sha, p_bytes: pdf.bytes.length,
    p_paginas: pdf.paginas, p_conteudo_sha256: valores.documento_sha256, p_valores: valores
  });
  return { contrato: semValores(contrato) };
}

const semValores = ({ valores, ...resto }) => resto;

async function carregarContrato(admin, id) {
  const { data, error } = await admin.from('contracts').select('*').eq('id', String(id || '')).maybeSingle();
  if (error || !data) throw new ErroHttp(404, 'Contrato não encontrado.');
  return data;
}

async function arquivo(eu, admin, corpo) {
  const c = await carregarContrato(admin, corpo.id);
  const caminho = corpo.tipo === 'via' ? c.via_assinada_path : c.pdf_path;
  if (!caminho) throw new ErroHttp(404, 'Arquivo ainda não disponível.');
  const { data, error } = await admin.storage.from(BUCKET).createSignedUrl(caminho, 120);
  if (error) throw new ErroHttp(502, 'Não foi possível gerar o link.');
  await rpc(admin, 'contrato_registrar_acesso', { p_staff_id: eu.staff.id, p_id: c.id, p_tipo: corpo.tipo === 'via' ? 'via_assinada' : 'contrato_pdf' });
  return { url: data.signedUrl, sha256: corpo.tipo === 'via' ? c.via_assinada_sha256 : c.pdf_sha256 };
}

async function anexarVia(eu, admin, corpo) {
  const tipo = TIPOS_VIA[corpo.mime];
  if (!tipo) throw new ErroHttp(400, 'Envie a via assinada em PDF, JPG ou PNG.');
  const b64 = String(corpo.conteudoBase64 || '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new ErroHttp(400, 'Arquivo inválido.');
  const bytes = Buffer.from(b64, 'base64');
  if (!bytes.length || bytes.length > LIMITE_VIA) throw new ErroHttp(413, 'A via assinada precisa ter até 4 MB.');
  if (!tipo.assinatura.every((b, i) => bytes[i] === b)) throw new ErroHttp(400, 'O conteúdo do arquivo não corresponde ao tipo informado.');
  const c = await carregarContrato(admin, corpo.id);
  if (c.status !== 'aguardando_assinatura') throw new ErroHttp(409, 'Este contrato não está aguardando assinatura.');
  const sha = createHash('sha256').update(bytes).digest('hex');
  const caminho = `contratos/${c.id}/via-assinada-${sha.slice(0, 16)}.${tipo.ext}`;
  const { error } = await admin.storage.from(BUCKET).upload(caminho, bytes, { contentType: corpo.mime, upsert: true });
  if (error) { console.error('upload via', error.message); throw new ErroHttp(502, 'Não foi possível guardar a via assinada.'); }
  const contrato = await rpc(admin, 'contrato_anexar_via', { p_staff_id: eu.staff.id, p_id: c.id, p_path: caminho,
    p_sha256: sha, p_bytes: bytes.length, p_mime: corpo.mime });
  return { contrato: semValores(contrato) };
}

export default handler(async (req, corpo) => {
  const eu = await chamador(req);
  const admin = clienteAdmin();
  switch (corpo.acao) {
    case 'calcular':
      await eu.exige('contratos', 'criar');
      return resumo(await calcular(eu, admin, corpo.form || {}));
    case 'previa':
      await eu.exige('contratos', 'criar');
      return previa(eu, admin, corpo.form || {});
    case 'emitir':
      await eu.exige('contratos', 'criar');
      return emitir(eu, admin, corpo);
    case 'arquivo':
      await eu.exige('contratos', 'ver');
      return arquivo(eu, admin, corpo);
    case 'anexar_via':
      await eu.exige('contratos', 'editar');
      return anexarVia(eu, admin, corpo);
    case 'confirmar_assinatura':
      await eu.exige('contratos', 'editar');
      return { contrato: semValores(await rpc(admin, 'contrato_ativar', {
        p_staff_id: eu.staff.id, p_id: String(corpo.id || ''), p_data_assinatura: corpo.dataAssinatura || null })) };
    case 'cancelar':
      await eu.exige('contratos', 'editar');
      return { contrato: semValores(await rpc(admin, 'contrato_cancelar', {
        p_staff_id: eu.staff.id, p_id: String(corpo.id || ''), p_motivo: corpo.motivo || '' })) };
    default:
      throw new ErroHttp(400, 'Ação desconhecida.');
  }
}, { limite: 6 * 1024 * 1024 });

export const config = { path: '/api/contratos' };
