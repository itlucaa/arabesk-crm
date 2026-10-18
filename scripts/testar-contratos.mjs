// Testes do módulo de contratos (etapa 1):
//  1. regras puras: extenso, formatação, parcelas, encargos, rescisão;
//  2. leitor de DOCX com o modelo aprovado de verdade;
//  3. banco: políticas versionadas, permissões, imutabilidade, auditoria,
//     vigência por data, modelos e divergências com a política.
//
//   npm run test:contratos
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bancoComMigracoes, criarEquipe, executor, contador } from './_pglite.mjs';
import { lerCatalogo } from './_catalogo.mjs';
import { lerDocx, ErroModelo } from '../netlify/functions/_lib/modelo-docx.mjs';
import { zipSync, strToU8 } from 'fflate';
import '../public/js/contratos-regras.js';
import { montarContrato, valoresDoContrato, valoresFinais } from '../netlify/functions/_lib/contrato-termos.mjs';
import { gerarPdf, preencher, tokensDoCorpo } from '../netlify/functions/_lib/contrato-pdf.mjs';
import { contextoFicticio, DADOS_FICTICIOS, FORM_FICTICIO } from './demo-contrato.mjs';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const R = globalThis.ContratosRegras;
const { confere, ...placar } = contador();
const lanca = fn => { try { fn(); return null; } catch (e) { return e; } };

/* =================================================================== */
console.log('— Regras: extenso e formatação');
confere(R.extenso(1200, false) === 'mil e duzentos', '1200 → mil e duzentos');
confere(R.extenso(1230, false) === 'mil duzentos e trinta', '1230 → mil duzentos e trinta');
confere(R.extenso(2, true) === 'duas' && R.extenso(200, true) === 'duzentas', 'feminino: duas, duzentas');
confere(R.extenso(100, false) === 'cem' && R.extenso(101, false) === 'cento e um', 'cem / cento e um');
confere(R.moedaExtenso(120050) === 'mil e duzentos reais e cinquenta centavos', 'moeda por extenso com centavos');
confere(R.moedaExtenso(100) === 'um real' && R.moedaExtenso(1) === 'um centavo', 'singular de real e centavo');
confere(R.formatarParametro('percentual', 20) === '20% (vinte por cento)', 'percentual em número e extenso');
confere(R.formatarParametro('percentual', 2.5) === '2,5% (dois vírgula cinco por cento)', 'percentual decimal');
confere(R.formatarParametro('horas', 4) === '4 (quatro) horas' && R.formatarParametro('horas', 1) === '1 (uma) hora', 'horas com gênero e plural');
confere(R.formatarParametro('mensalidades', 1) === '1 (uma) mensalidade', 'teto em mensalidades');
confere(R.formatarParametro('remarcacoes', 2) === '2 (duas) remarcações', 'remarcações no feminino');
confere(!!lanca(() => R.formatarParametro('desconhecido', 1)), 'formato desconhecido é recusado');
confere(R.moedaBR(123456) === '1.234,56' && R.moedaBR(5) === '0,05', 'moeda no padrão brasileiro');

console.log('\n— Regras: parcelas e encargos (aritmética inteira)');
confere(JSON.stringify(R.dividirParcelas(100000, 3)) === '[33334,33333,33333]', 'diferença de centavos fica na 1ª parcela');
confere(R.dividirParcelas(100000, 3).reduce((a, b) => a + b) === 100000, 'parcelas somam o total exato');
confere(!!lanca(() => R.dividirParcelas(1000.5, 2)), 'centavos fracionados são recusados');
let enc = R.calcularEncargosAtraso({ parcelaCent: 30000, diasAtraso: 15, multaPct: 2, jurosMensalPct: 1 });
confere(enc.multaCent === 600 && enc.jurosCent === 150 && enc.totalCent === 30750, 'R$300 com 15 dias: multa 6,00 + juros 1,50', enc);
enc = R.calcularEncargosAtraso({ parcelaCent: 33333, diasAtraso: 1, multaPct: 2, jurosMensalPct: 1 });
confere(enc.multaCent === 667 && enc.jurosCent === 11, 'arredondamento meio-para-cima em centavos', enc);
enc = R.calcularEncargosAtraso({ parcelaCent: 30000, diasAtraso: 0, multaPct: 2, jurosMensalPct: 1 });
confere(enc.encargosCent === 0, 'sem atraso, sem encargos');
confere(enc.ipca === 'nao_aplicavel' && R.calcularEncargosAtraso({ parcelaCent: 1, diasAtraso: 1, multaPct: 0, jurosMensalPct: 0 }).ipca === 'a_apurar',
  'IPCA nunca é inventado: fica "a apurar"');
confere(!!lanca(() => R.calcularEncargosAtraso({ parcelaCent: 100, diasAtraso: 1, multaPct: 2.555, jurosMensalPct: 1 })),
  'percentual com mais de 2 casas é recusado');

console.log('\n— Regras: rescisão (cláusulas 8.2 a 8.4)');
const pol20 = { multa_cancelamento_percentual: 20, multa_cancelamento_teto_mensalidades: 1 };
const parc3 = (pagas) => R.dividirParcelas(90000, 3).map((v, i) => ({ vencimento: `2026-0${i + 1}-10`, valorCent: v, pagoCent: i < pagas ? v : 0 }));
let resc = R.calcularRescisao({ valorTotalCent: 90000, mesesPlano: 3, aulasPrevistas: 24, aulasDisponibilizadas: 8,
  parcelas: parc3(1), dataRescisao: '2026-01-15', politica: pol20 });
confere(resc.servicosPrestadosCent === 30000 && resc.vincendasCent === 60000 && resc.multa.multaCent === 12000 && resc.liquidoCent === 12000,
  'trimestral R$900, 1 paga, 8/24 aulas: multa 20% de 600 = 120; aluno paga 120', resc);
resc = R.calcularRescisao({ valorTotalCent: 90000, mesesPlano: 3, aulasPrevistas: 24, aulasDisponibilizadas: 8,
  parcelas: parc3(1), dataRescisao: '2026-01-15', politica: { multa_cancelamento_percentual: 20, multa_cancelamento_teto_mensalidades: 0.5 } });
confere(resc.multa.multaCent === 12000 && resc.multa.tetoCent === 15000 && !resc.multa.limitadaPeloTeto, 'teto de meia mensalidade não corta multa menor');
resc = R.calcularRescisao({ valorTotalCent: 360000, mesesPlano: 12, aulasPrevistas: 96, aulasDisponibilizadas: 8,
  parcelas: R.dividirParcelas(360000, 12).map((v, i) => ({ vencimento: `2026-${String(i + 1).padStart(2, '0')}-10`, valorCent: v, pagoCent: i < 1 ? v : 0 })),
  dataRescisao: '2026-01-15', politica: pol20 });
confere(resc.multa.limitadaPeloTeto && resc.multa.multaCent === 30000, 'anual: multa limitada a 1 mensalidade (R$300)', resc.multa);
resc = R.calcularRescisao({ valorTotalCent: 90000, mesesPlano: 3, aulasPrevistas: 24, aulasDisponibilizadas: 2,
  parcelas: [{ vencimento: '2026-01-10', valorCent: 90000, pagoCent: 90000 }], dataRescisao: '2026-01-15', politica: pol20 });
confere(resc.multa.multaCent === 0 && resc.resultado === 'a_restituir' && resc.liquidoCent === -82500,
  'plano pago à vista: sem vincendas, sem multa; restitui o não prestado', resc);
resc = R.calcularRescisao({ valorTotalCent: 90000, mesesPlano: 3, aulasPrevistas: 24, aulasDisponibilizadas: 8,
  parcelas: parc3(1), dataRescisao: '2026-01-15', politica: pol20, falhaDaClinica: true });
confere(resc.multa.multaCent === 0 && resc.revisaoHumana, 'falha da clínica: sem multa e vai para revisão humana');
resc = R.calcularRescisao({ valorTotalCent: 90000, mesesPlano: 3, aulasPrevistas: 24, aulasDisponibilizadas: 24,
  parcelas: parc3(0), dataRescisao: '2026-01-01', politica: pol20 });
confere(resc.devidoCent === 90000 && resc.limitadoAoTotal, 'nunca cobra mais que o contrato inteiro', resc);
confere(!!lanca(() => R.calcularRescisao({ valorTotalCent: 90000, mesesPlano: 3, aulasPrevistas: 24, aulasDisponibilizadas: 1,
  parcelas: [{ vencimento: '2026-01-10', valorCent: 1000, pagoCent: 0 }], dataRescisao: '2026-01-15', politica: pol20 })),
  'parcelas que não somam o total são recusadas');

/* =================================================================== */
console.log('\n— Leitor de DOCX (modelo aprovado)');
const docxV1 = readFileSync(join(raiz, 'modelos', 'Contrato_Pilates_Arabesk_Revisado.docx'));
const docxV2 = readFileSync(join(raiz, 'modelos', 'Contrato_Pilates_Arabesk_v2_PROPOSTA.docx'));
const v1 = lerDocx(docxV1), v2 = lerDocx(docxV2);
const textoDe = corpo => JSON.stringify(corpo);
const tokensDe = corpo => [...new Set(textoDe(corpo).match(/\{\{\s*[A-Za-z0-9_]+\s*\}\}/g))];
confere(tokensDe(v1.corpo).length === 29, 'modelo aprovado: 29 tokens (inclusive os que o Word partiu em pedaços)', tokensDe(v1.corpo).length);
confere(v1.corpo.blocos.filter(b => b.tipo === 'h1').length === 11 && v1.corpo.blocos[0].tipo === 'titulo', 'título e 11 seções reconhecidos');
confere(v1.corpo.blocos.filter(b => b.tipo === 'tabela').length === 2, 'quadro-resumo e bloco de assinaturas como tabelas');
confere(v1.alertas.some(a => a.tipo === 'tamanho_pagina' && /Carta/.test(a.mensagem)), 'avisa que o DOCX está em Carta, não A4');
confere(/Arabesk Fisioterapia & Saúde/.test(textoDe(v1.corpo)), 'entidades XML decodificadas (&amp; → &)');
confere(v1.corpo.rodape.length === 1, 'rodapé lido');
confere(tokensDe(v2.corpo).length === 42 && !v2.alertas.length, 'proposta v2: 42 tokens e página A4');
confere(!!lanca(() => lerDocx(Buffer.from('não é zip'))), 'arquivo que não é DOCX é recusado');
const comRevisao = zipSync({ 'word/document.xml': strToU8('<w:document><w:body><w:p><w:ins w:id="1"><w:r><w:t>x</w:t></w:r></w:ins></w:p></w:body></w:document>') });
confere(lanca(() => lerDocx(comRevisao)) instanceof ErroModelo, 'DOCX com alterações controladas pendentes é recusado');

/* =================================================================== */
console.log('\n— Catálogo único');
const cat = lerCatalogo();
const doContrato = cat.parametros.filter(p => p.no_contrato);
confere(doContrato.length === 11 && doContrato.every(p => p.token && p.padrao_literal && p.padrao !== undefined && p.formato),
  '11 parâmetros de cláusula com token, padrão, formato e valor inicial');
confere(doContrato.every(p => p.padrao >= p.min && p.padrao <= p.max), 'valores iniciais dentro das faixas');
confere(cat.parametros.filter(p => !p.no_contrato).every(p => p.padrao === undefined), 'regras internas não têm valor inventado');

/* =================================================================== */
console.log('\n— Banco: políticas');
const db = await bancoComMigracoes({ silencioso: true });
await criarEquipe(db);
const { tenta } = executor(db);
const hoje = (await db.query(`select app.hoje()::text as d`)).rows[0].d;
const mais = n => (new Date(Date.parse(hoje + 'T12:00:00Z') + n * 864e5)).toISOString().slice(0, 10);
const J = v => JSON.stringify(v);
const aprov = { responsavel: 'Dra. Fictícia de Teste', oab: 'PI 00000', data: hoje, referencia: 'Parecer fictício 1/2026' };

let r = await tenta('anon', `select public.politica_catalogo()`);
confere(!r.ok, 'anônimo não lê o catálogo');
r = await tenta('recep', `select public.politicas_listar() as l`);
const inicial = r.rows?.[0]?.l?.[0];
confere(r.ok && r.rows[0].l.length === 1 && inicial.estado === 'rascunho' && inicial.pendente_validacao && inicial.origem === 'migracao_inicial',
  'migração cria só um RASCUNHO pendente de validação (nada aplicável sem aprovação)', inicial);
confere(inicial.config.multa_cancelamento_percentual === 20 && inicial.config.prazo_aviso_falta_horas === 4,
  'valores iniciais = números do contrato aprovado (20% e 4 h)');
confere((await tenta('recep', `select public.politica_vigente() as v`)).rows[0].v === null, 'sem publicação, não há política vigente');
confere(!(await tenta('prof', `select public.politicas_listar()`)).ok, 'profissional de saúde não vê políticas');
confere((await tenta('fin', `select public.politicas_listar()`)).ok, 'financeiro vê políticas (somente leitura)');

r = await tenta('recep', `select public.politica_salvar_rascunho(null, $1::jsonb, 'tentativa da recepção')`, [J(inicial.config)]);
confere(!r.ok && /perfil/.test(r.erro), 'recepção não cria nem edita política', r.erro);
r = await tenta('recep', `update public.contract_policies set config = '{}' where id = 'politica-inicial'`);
confere(!r.ok, 'ninguém grava direto na tabela (só pelas funções)');

const salvar = (u, id, cfg, just, lido) => tenta(u, `select public.politica_salvar_rascunho($1, $2::jsonb, $3, $4) as p`, [id, J(cfg), just, lido || null]);
r = await salvar('admin', null, { ...inicial.config, multa_cancelamento_percentual: 25 }, 'teste de faixa');
confere(!r.ok && /fora da faixa/.test(r.erro), 'multa acima do teto aprovado (25% > 20%) é recusada', r.erro);
r = await salvar('admin', null, { ...inicial.config, prazo_reposicao_dias: -5 }, 'teste de prazo negativo');
confere(!r.ok && /fora da faixa/.test(r.erro), 'prazo negativo é recusado');
r = await salvar('admin', null, { ...inicial.config, juros_mora_mensal_percentual: 0.555 }, 'teste de casas decimais');
confere(!r.ok && /casa/.test(r.erro), 'mais casas decimais que o permitido é recusado');
r = await salvar('admin', null, { ...inicial.config, taxa_secreta: 5 }, 'teste de parâmetro desconhecido');
confere(!r.ok && /desconhecido/.test(r.erro), 'parâmetro fora do catálogo é recusado');
const { multa_atraso_percentual: _x, ...semMulta } = inicial.config;
r = await salvar('admin', null, semMulta, 'teste de obrigatório');
confere(!r.ok && /preencha/.test(r.erro), 'parâmetro de cláusula vazio é recusado');
r = await salvar('admin', null, inicial.config, 'curta');
confere(!r.ok && /justificativa/.test(r.erro), 'justificativa obrigatória');

const publicar = (u, id, vig, ap = aprov, conf = true) =>
  tenta(u, `select public.politica_publicar($1, $2::date, $3::jsonb, $4) as p`, [id, vig, J(ap), conf]);
r = await publicar('recep', 'politica-inicial', hoje);
confere(!r.ok && /administrador/.test(r.erro), 'só o administrador publica');
r = await publicar('admin', 'politica-inicial', hoje, {});
confere(!r.ok && /advogad|aprovação/.test(r.erro), 'publicar exige aprovação jurídica registrada', r.erro);
r = await publicar('admin', 'politica-inicial', hoje, { ...aprov, data: mais(3) });
confere(!r.ok && /futura/.test(r.erro), 'data de aprovação futura é recusada');
r = await publicar('admin', 'politica-inicial', mais(-1));
confere(!r.ok && /retroage/.test(r.erro), 'vigência no passado é recusada (sem retroatividade)');
r = await publicar('admin', 'politica-inicial', hoje, aprov, false);
confere(!r.ok && /Confirme/.test(r.erro), 'publicação exige confirmação explícita');
r = await publicar('admin', 'politica-inicial', hoje);
const v1pol = r.rows?.[0]?.p;
confere(r.ok && v1pol.version === 1 && v1pol.estado === 'vigente' && v1pol.pendente_validacao === false, 'admin publica v1 (20%, 4 h) vigente hoje', r.erro || v1pol);

r = await salvar('admin', 'politica-inicial', { ...inicial.config, multa_cancelamento_percentual: 10 }, 'tentando mudar a publicada');
confere(!r.ok && /rascunho|versão/.test(r.erro), 'política publicada não é editável pela tela');
r = await tenta('servico', `update public.contract_policies set config = config || '{"multa_cancelamento_percentual":15}' where id = 'politica-inicial'`);
confere(!r.ok && /imutável/.test(r.erro), 'nem a chave secreta altera política publicada (gatilho)', r.erro);
r = await tenta('servico', `delete from public.contract_policies where id = 'politica-inicial'`);
confere(!r.ok && /arquive/i.test(r.erro), 'política publicada não pode ser apagada');

console.log('\n— Banco: nova versão 15% e 6 h, agendada (só contratos novos)');
r = await salvar('admin', null, { ...inicial.config, multa_cancelamento_percentual: 15, prazo_aviso_falta_horas: 6 },
  'Redução da multa para 15% e aviso de 6 h (parecer fictício 2/2026)');
const rasc = r.rows?.[0]?.p;
confere(r.ok && rasc.estado === 'rascunho', 'rascunho da v2 salvo', r.erro);
r = await salvar('admin', rasc.id, { ...rasc.config, limite_remarcacoes_mes: 3 }, 'Ajuste de remarcações no rascunho', '2000-01-01T00:00:00Z');
confere(!r.ok && /outra pessoa/.test(r.erro), 'edição concorrente com dado velho é recusada');
r = await salvar('admin', rasc.id, { ...rasc.config, limite_remarcacoes_mes: 3 }, 'Ajuste de remarcações no rascunho', rasc.updated_at);
confere(r.ok && r.rows[0].p.config.limite_remarcacoes_mes === 3, 'edição com a versão lida é aceita');
r = await salvar('admin', rasc.id, { ...rasc.config }, 'Volta remarcações para 2 conforme parecer');
r = await publicar('admin', rasc.id, mais(10));
const v2pol = r.rows?.[0]?.p;
confere(r.ok && v2pol.version === 2 && v2pol.estado === 'agendada', 'v2 publicada com início futuro fica AGENDADA', r.erro || v2pol);
let vh = (await tenta('recep', `select public.politica_vigente() as v`)).rows[0].v;
let vf = (await tenta('recep', `select public.politica_vigente($1::date) as v`, [mais(10)])).rows[0].v;
confere(vh.version === 1 && vh.config.multa_cancelamento_percentual === 20 && vh.config.prazo_aviso_falta_horas === 4,
  'contrato firmado hoje usa v1: 20% e 4 h preservados');
confere(vf.version === 2 && vf.config.multa_cancelamento_percentual === 15 && vf.config.prazo_aviso_falta_horas === 6,
  'contrato firmado a partir da vigência usa v2: 15% e 6 h');
confere((await tenta('recep', `select public.politica_vigente($1::date) as v`, [mais(9)])).rows[0].v.version === 1,
  'véspera da vigência ainda usa v1');

console.log('\n— Banco: arquivamento e reversão');
r = await tenta('admin', `select public.politica_arquivar($1, 'curto')`, [v2pol.id]);
confere(!r.ok && /motivo/.test(r.erro), 'arquivar exige motivo');
r = await tenta('admin', `select public.politica_arquivar($1, 'Parecer revisto: manter regras da v1') as p`, [v2pol.id]);
confere(r.ok && r.rows[0].p.estado === 'arquivada', 'v2 arquivada', r.erro);
vf = (await tenta('recep', `select public.politica_vigente($1::date) as v`, [mais(10)])).rows[0].v;
confere(vf.version === 1, 'com a v2 arquivada, a v1 volta a valer também no futuro (reversão)');
r = await tenta('servico', `update public.contract_policies set status = 'publicada' where id = $1`, [v2pol.id]);
confere(!r.ok, 'arquivada não volta a ser publicada');

console.log('\n— Banco: auditoria das políticas');
r = await tenta('recep', `select public.politica_auditoria($1) as a`, [rasc.id]);
const aud = r.rows?.[0]?.a || [];
confere(r.ok && ['criar', 'editar', 'publicar', 'arquivar'].every(a => aud.some(x => x.acao === a)), 'registra criar, editar, publicar e arquivar', aud.map(a => a.acao));
const ed = aud.find(a => a.acao === 'editar');
confere(ed && ed.antes && ed.depois && ed.justificativa && ed.staff_nome === 'Ana Admin', 'edição guarda valores anteriores, novos, justificativa e autor');
confere(!aud.some(a => 'usuario' in a), 'auditoria exposta sem o identificador interno do usuário');
r = await tenta('servico', `delete from public.contract_policy_audit`);
confere(!r.ok, 'auditoria não pode ser apagada nem pela chave secreta');
r = await tenta('servico', `update public.contract_policy_audit set justificativa = 'x'`);
confere(!r.ok, 'auditoria não pode ser alterada');
confere(!(await tenta('prof', `select public.politica_auditoria($1)`, [rasc.id])).ok, 'profissional não lê a auditoria');

/* =================================================================== */
console.log('\n— Banco: modelos de contrato');
const registrar = (u, corpo, sha, nome = 'Modelo teste') =>
  tenta(u, `select public.modelo_registrar($1, $2, $3, $4, $5::jsonb, '[]'::jsonb) as m`, [nome, nome + '.docx', sha, 'modelos/' + sha + '.docx', J(corpo)]);
const sha = n => String(n).repeat(64).slice(0, 64);

r = await registrar('recep', v1.corpo, sha('a'));
confere(!r.ok && /administrador/.test(r.erro), 'só o administrador envia modelo');
r = await registrar('admin', v1.corpo, sha('a'), 'Contrato aprovado (original)');
const m1 = r.rows?.[0]?.m;
const lit = Object.fromEntries((m1?.analise?.literais || []).map(l => [l.chave, l]));
confere(r.ok && m1.tokens.length === 29, 'análise no banco: 29 tokens', r.erro);
confere(Object.keys(lit).length === 11 && Object.values(lit).every(l => l.modo === 'literal'), 'os 11 números das cláusulas localizados no texto');
confere(lit.multa_cancelamento_percentual.valor === 20 && lit.multa_cancelamento_teto_mensalidades.valor === 1 &&
        lit.prazo_aviso_falta_horas.valor === 4 && lit.prazo_reposicao_dias.valor === 30 && lit.alunos_por_horario.valor === 2,
  'valores lidos: 20%, uma mensalidade, 4 h, 30 dias, 2 alunos', Object.fromEntries(Object.entries(lit).map(([k, l]) => [k, l.valor])));
confere(m1.analise.bloqueios.some(b => b.tipo === 'nota_interna'), 'NOTA OPERACIONAL no texto bloqueia a publicação');
confere(m1.analise.alertas.some(a => a.tipo === 'hash_no_documento'), 'avisa que o hash do PDF não pode estar dentro do próprio PDF');
r = await tenta('admin', `select public.modelo_publicar($1, $2::jsonb, true)`, [m1.id, J(aprov)]);
confere(!r.ok && /nota interna/.test(r.erro), 'modelo com nota interna não publica', r.erro);
r = await registrar('admin', v1.corpo, sha('a'));
confere(r.ok && r.rows[0].m.repetido === true && r.rows[0].m.id === m1.id, 'mesmo arquivo enviado de novo não duplica');

const corpoCom = (corpo, f) => ({ ...corpo, blocos: f(JSON.parse(J(corpo.blocos))) });
const semNota = corpoCom(v1.corpo, bl => bl.filter(b => !(b.runs || []).some(x => /NOTA OPERACIONAL/.test(x.t))));
const inventado = corpoCom(semNota, bl => { bl.push({ tipo: 'p', runs: [{ t: 'Campo {{campo_inventado}} e {{quebrado' }] }); return bl; });
r = await registrar('admin', inventado, sha('b'));
const bl = r.rows?.[0]?.m?.analise?.bloqueios || [];
confere(bl.some(b => b.tipo === 'token_desconhecido' && b.token === 'campo_inventado'), 'token desconhecido bloqueia a publicação');
confere(bl.some(b => b.tipo === 'token_malformado'), 'chaves {{ incompletas bloqueiam a publicação');
const sem82 = corpoCom(semNota, bl2 => bl2.filter(b => !(b.runs || []).some(x => /^8\.2\./.test(x.t))));
r = await registrar('admin', sem82, sha('c'));
confere((r.rows?.[0]?.m?.analise?.bloqueios || []).some(b => b.tipo === 'clausula_nao_localizada' && b.chave === 'multa_cancelamento_percentual'),
  'cláusula 8.2 ausente bloqueia (texto mudou, precisa de revisão)');

r = await registrar('admin', semNota, sha('d'), 'Contrato aprovado sem nota');
const mLit = r.rows?.[0]?.m;
confere(r.ok && mLit.analise.bloqueios.length === 0, 'modelo com números fixos e sem nota não tem bloqueios', mLit?.analise?.bloqueios);
r = await tenta('admin', `select public.modelo_publicar($1, $2::jsonb, true) as m`, [mLit.id, J({})]);
confere(!r.ok, 'publicar modelo exige aprovação jurídica');
r = await tenta('admin', `select public.modelo_publicar($1, $2::jsonb, true) as m`, [mLit.id, J(aprov)]);
confere(r.ok && r.rows[0].m.version === 1 && r.rows[0].m.status === 'publicado', 'modelo com números fixos publicado (v1)', r.erro);
r = await tenta('servico', `update public.contract_templates set corpo = '{"blocos":[]}' where id = $1`, [mLit.id]);
confere(!r.ok && /não muda/.test(r.erro), 'conteúdo de modelo é imutável (gatilho)');

console.log('\n— Banco: divergência entre modelo e política');
const div = cfg => tenta('recep', `select public.politica_divergencias_modelo($1::jsonb) as d`, [J(cfg)]);
r = await div(inicial.config);
confere(r.ok && r.rows[0].d.divergencias.length === 0, 'política v1 (20%, 4 h) confere com os números do modelo');
r = await div({ ...inicial.config, multa_cancelamento_percentual: 15, prazo_aviso_falta_horas: 6 });
const dv = r.rows?.[0]?.d?.divergencias || [];
confere(dv.length === 2 && dv.some(d => d.clausula === '8.2' && d.valor_modelo === 20 && d.valor_politica === 15)
  && dv.some(d => d.clausula === '5.1' && d.valor_modelo === 4 && d.valor_politica === 6),
  'política 15%/6 h × modelo com 20%/4 h escritos: 2 divergências que bloqueiam a emissão', dv);

r = await registrar('admin', v2.corpo, sha('e'), 'Proposta v2 parametrizada');
const mTok = r.rows?.[0]?.m;
confere(r.ok && mTok.analise.bloqueios.length === 0 && mTok.analise.literais.every(l => l.modo === 'token'),
  'proposta v2: todas as cláusulas parametrizadas, sem bloqueios', mTok?.analise?.bloqueios);
r = await tenta('admin', `select public.modelo_publicar($1, $2::jsonb, true) as m`, [mTok.id, J(aprov)]);
confere(r.ok && r.rows[0].m.version === 2, 'modelo parametrizado publicado (v2)', r.erro);
r = await div({ ...inicial.config, multa_cancelamento_percentual: 15, prazo_aviso_falta_horas: 6 });
confere(r.ok && r.rows[0].d.modelo.version === 2 && r.rows[0].d.divergencias.length === 0,
  'com o modelo parametrizado, 15% e 6 h entram pelos tokens: nenhuma divergência');
r = await tenta('admin', `select public.modelo_arquivar($1, 'Volta ao modelo anterior para teste') as m`, [mTok.id]);
r = await div({ ...inicial.config, multa_cancelamento_percentual: 15 });
confere(r.rows?.[0]?.d?.modelo?.version === 1 && r.rows[0].d.divergencias.length === 1, 'arquivar o modelo em uso volta ao anterior');

console.log('\n— Banco: storage e permissões');
r = await tenta('admin', `insert into storage.objects (bucket_id, name) values ('contratos', 'modelos/x.docx')`);
confere(r.ok, 'admin guarda DOCX em contratos/modelos', r.erro);
r = await tenta('recep', `insert into storage.objects (bucket_id, name) values ('contratos', 'modelos/y.docx')`);
confere(!r.ok, 'recepção não envia modelo ao storage');
r = await tenta('admin', `insert into storage.objects (bucket_id, name) values ('contratos', 'contratos/z.pdf')`);
confere(!r.ok, 'navegador não grava fora de modelos/ (PDFs de contrato só pelo servidor)');
confere((await tenta('recep', `select * from storage.objects where bucket_id = 'contratos'`)).rows?.length === 0, 'recepção não lê os arquivos de contrato');
confere((await db.query(`select public from storage.buckets where id = 'contratos'`)).rows[0].public === false, 'bucket de contratos é privado');
r = await tenta('recep', `select app.has_perm('contratos','criar') as c, app.has_perm('politicas','editar') as e`);
confere(r.rows[0].c === true && r.rows[0].e === false, 'recepção: cria contratos, só vê políticas');
r = await tenta('prof', `select app.has_perm('contratos','ver') as c`);
confere(r.rows[0].c === false, 'profissional de saúde não acessa contratos');

console.log('\n— Banco: opções da contratação (só administrador)');
const opc = { assinaturaManual: true, exigirViaDigitalizada: true, gerarParcelasReceber: true, envioCopia: false,
  unidadeAtendimento: 'Arabesk Fisioterapia & Saúde — Rua Luíza Amélia, nº 960, Centro, Piracuruca/PI' };
r = await tenta('recep', `select valor from public.app_config where chave = 'contractSettings'`);
confere(r.ok && Object.keys(opc).every(k => r.rows[0].valor[k] === opc[k]) && Object.keys(r.rows[0].valor).length === 5, 'migração grava as decisões: assinatura manual, parcelas mês a mês, sem envio de cópia', r.rows?.[0]);
const salvarOpc = (u, v) => tenta(u, `select public.salvar_config('contractSettings', $1::jsonb) as v`, [J(v)]);
r = await salvarOpc('admin', { ...opc, envioCopia: true });
confere(r.ok && r.rows[0].v.envioCopia === true, 'administrador altera as opções', r.erro);
await tenta('admin', `select public.salvar_config('permissions', '{"Recepção":{"configuracoes":["ver","editar"]}}')`);
r = await salvarOpc('recep', opc);
confere(!r.ok && /administrador/.test(r.erro), 'recepção com "configurações: editar" ainda não altera as opções', r.erro);
r = await tenta('recep', `select public.salvar_config('clinicSettings', '{"buffer":5}')`);
confere(r.ok, 'mas continua podendo salvar as regras da clínica (comportamento antigo preservado)', r.erro);
await tenta('admin', `select public.salvar_config('permissions', '{}')`);
r = await salvarOpc('admin', { ...opc, assinaturaManual: false });
confere(!r.ok && /única modalidade/.test(r.erro), 'assinatura manuscrita não pode ser desligada (sem outra modalidade)');
r = await salvarOpc('admin', { ...opc, gerarParcelasReceber: 'sim' });
confere(!r.ok && /marcada ou desmarcada/.test(r.erro), 'opção precisa ser verdadeiro/falso');
r = await salvarOpc('admin', { ...opc, cobrarCartao: true });
confere(!r.ok && /desconhecida/.test(r.erro), 'opção desconhecida é recusada');
r = await salvarOpc('admin', { assinaturaManual: true });
confere(!r.ok, 'todas as opções precisam vir preenchidas');
r = await tenta('recep', `update public.app_config set valor = '{}' where chave = 'contractSettings'`);
confere(!r.ok, 'ninguém grava direto na tabela de configurações');

/* =================================================================== */
console.log('\n— Regras: CPF, telefone e datas');
confere(R.validarCPF('529.982.247-25') && !R.validarCPF('529.982.247-24') && !R.validarCPF('111.111.111-11'), 'CPF: dígitos verificadores e sequência repetida');
confere(R.mascararCPF('52998224725') === '***.982.247-**' && R.mascararTelefone('86999990000') === '(**) *****-0000', 'CPF e telefone mascarados na tela');
confere(R.fimDaVigencia('2026-10-20', 3) === '2027-01-19' && R.fimDaVigencia('2026-01-31', 1) === '2026-02-28', 'fim da vigência (inclusive fim de mês)');
confere(J(R.vencimentosMensais('2026-10-20', 10, 3)) === J(['2026-11-10', '2026-12-10', '2027-01-10']), '1º vencimento é o primeiro dia 10 a partir do início');
confere(J(R.vencimentosMensais('2026-01-31', 31, 3)) === J(['2026-01-31', '2026-02-28', '2026-03-31']), 'dia 31 vira o último dia em mês curto');
confere(R.idadeEm('2010-10-18', '2026-10-17') === 15 && R.idadeEm('2008-10-17', '2026-10-17') === 18, 'idade na data (menoridade)');

/* =================================================================== */
console.log('\n— Montagem do contrato (função pura do servidor)');
const ctxF = contextoFicticio(v2.corpo, cat);
const montar = (form, dados) => montarContrato(ctxF, { ...DADOS_FICTICIOS, ...(dados || {}) }, { ...FORM_FICTICIO, ...(form || {}) });
let mc = montar();
confere(!mc.erros.length && mc.termos.valor_total_cent === 90003 && mc.termos.parcelas.length === 3, 'contrato fictício monta sem erro: R$ 900,03 em 3x', mc.erros);
confere(mc.termos.dias_horarios.startsWith('Segunda') && mc.termos.data_fim === '2027-01-19' && mc.termos.aulas_previstas === 24,
  'turmas em ordem de dia, vigência e aulas previstas');
const temErro = (r, campo) => r.erros.some(e => e.campo === campo);
confere(temErro(montar({}, { cliente: { ...DADOS_FICTICIOS.cliente, birth: '2012-05-01' } }), 'contratante'), 'aluno menor sem responsável é bloqueado');
mc = montar({ contratante: 'responsavel', responsavel: { nome: 'Joana Responsável Fictícia', cpf: '111.444.777-35', nascimento: '1980-01-01',
  telefone: '86988887777', endereco: 'Rua X', numero: '1', cidade: 'Piracuruca', estado: 'PI' } },
  { cliente: { ...DADOS_FICTICIOS.cliente, birth: '2012-05-01', cpf: '' } });
confere(!mc.erros.length && mc.partes.menor && mc.partes.contratante.tipo === 'responsavel', 'aluno menor com responsável legal monta', mc.erros);
confere(temErro(montar({}, { cliente: { ...DADOS_FICTICIOS.cliente, cpf: '123.456.789-00' } }), 'aluno_cpf'), 'CPF inválido bloqueia');
confere(temErro(montar({ dataInicio: '2026-10-01' }), 'data_inicio'), 'início antes de hoje bloqueia');
confere(temErro(montar({ parcelas: 4 }), 'parcelas'), 'mais parcelas que meses bloqueia (uma por mês)');
confere(temErro(montar({}, { ocupacao: { 't-seg': { ocupadas: 2, limite: 2 }, 't-qua': { ocupadas: 0, limite: 2 } } }), 'turmas'), 'turma sem vaga bloqueia');
confere(temErro(montar({}, { plano: { id: 'x', data: { nome: 'Sem preço', frequencia: '2x', ciclo: 'Mensal', valorMensal: 0 } } }), 'plano'), 'plano sem preço bloqueia');
confere(temErro(montar({ ajuste: { valorCent: 80000, justificativa: 'Desconto de teste aprovado' } }), 'ajuste'), 'ajuste de preço sem permissão do Financeiro bloqueia');
mc = montar({ ajuste: { valorCent: 80000, justificativa: 'Desconto de teste aprovado' } }, { podeAjustarPreco: true });
confere(!mc.erros.length && mc.termos.valor_total_cent === 80000 && mc.termos.ajuste.tabela_cent === 90003, 'ajuste com permissão e justificativa fica registrado');
mc = montarContrato({ ...ctxF, divergencias: [{ clausula: '8.2', valor_modelo: 20, valor_politica: 15 }] }, DADOS_FICTICIOS, FORM_FICTICIO);
confere(temErro(mc, 'modelo'), 'divergência entre modelo e política bloqueia a emissão');
mc = montar({}, { cliente: { ...DADOS_FICTICIOS.cliente, address: '', number: '' } });
confere(temErro(mc, 'contratante_endereco'), 'endereço incompleto bloqueia');
mc = montar({ complementos: { address: 'Rua Complementada', number: '9', phone: '11999999999' } }, { cliente: { ...DADOS_FICTICIOS.cliente, address: '', number: '' } });
confere(!mc.erros.length && mc.partes.contratante.endereco.startsWith('Rua Complementada') && mc.partes.contratante.telefone === '86999990000',
  'complemento preenche só o que falta na ficha (telefone existente não é sobrescrito)');

console.log('\n— Tokens e PDF A4');
mc = montar();
for (const [nome, corpo] of [['modelo aprovado (v1)', v1.corpo], ['proposta parametrizada (v2)', v2.corpo]]) {
  const ctxX = contextoFicticio(corpo, cat);
  const vals = valoresFinais(valoresDoContrato(ctxX, mc.partes, mc.termos), 'ARB-2026-00001', '0'.repeat(64));
  const falta = tokensDoCorpo(corpo).filter(t => !(t in vals));
  confere(!falta.length, `${nome}: todos os tokens têm valor`, falta);
}
const valsV2 = valoresFinais(valoresDoContrato(ctxF, mc.partes, mc.termos), 'ARB-2026-00001', '0'.repeat(64));
const textoV2 = v2.corpo.blocos.flatMap(b => b.runs ? [b] : b.linhas.flatMap(l => l.celulas.flatMap(c => c.paragrafos))).map(p => preencher(p.runs.map(r => r.t).join(''), valsV2)).join('\n');
confere(!/\{\{|\}\}/.test(textoV2), 'nenhum {{token}} sobra no texto final');
confere(/multa compensatória de 20% \(vinte por cento\)/.test(textoV2) && /pelo menos 4 \(quatro\) horas/.test(textoV2), 'cláusulas com valor em número e por extenso');
confere(/R\$ 900,03 \(novecentos reais e três centavos\)/.test(textoV2), 'valor total em número e por extenso');
confere(/^[0-9a-f]{64}$/.test(valsV2.documento_sha256) && valsV2.data_assinatura.includes('____'), 'hash do conteúdo e data em branco para a assinatura manuscrita');
const vals15 = valoresFinais(valoresDoContrato(contextoFicticio(v2.corpo, cat, { config: { multa_cancelamento_percentual: 15, prazo_aviso_falta_horas: 6 } }), mc.partes, mc.termos), 'ARB-2026-00002', '0'.repeat(64));
const texto15 = v2.corpo.blocos.filter(b => b.runs).map(p => preencher(p.runs.map(r => r.t).join(''), vals15)).join('\n');
confere(/multa compensatória de 15% \(quinze por cento\)/.test(texto15) && /pelo menos 6 \(seis\) horas/.test(texto15), 'política 15% / 6 h aparece no novo contrato');
confere(vals15.documento_sha256 !== valsV2.documento_sha256, 'conteúdo diferente, hash diferente');
confere(!!lanca(() => preencher('{{campo_inexistente}}', valsV2)), 'token sem valor nunca sai em branco: gera erro');
const pdf = await gerarPdf({ corpo: v2.corpo, valores: valsV2, numero: 'ARB-2026-00001', previa: false, criadoEm: new Date('2026-10-17T12:00:00Z') });
const txtPdf = pdf.bytes.toString('latin1');
confere(txtPdf.startsWith('%PDF-') && pdf.paginas >= 3 && pdf.paginas <= 5, `PDF gerado com ${pdf.paginas} páginas`);
confere((txtPdf.match(/\/MediaBox \[0 0 595\.28 841\.89\]/g) || []).length === pdf.paginas, 'todas as páginas em A4 (595,28 × 841,89 pt)');
const nomeLongo = 'Maria '.repeat(25).trim();
const mcLongo = montar({}, { cliente: { ...DADOS_FICTICIOS.cliente, name: nomeLongo + ' Ção Ñúñez Ü' } });
const pdfLongo = await gerarPdf({ corpo: v1.corpo.blocos ? semNota : v1.corpo,
  valores: valoresFinais(valoresDoContrato(contextoFicticio(semNota, cat), mcLongo.partes, mcLongo.termos), 'ARB-2026-00003', '0'.repeat(64)), numero: 'ARB-2026-00003' });
confere(pdfLongo.paginas >= 3, 'nome longo com acentos e caracteres especiais gera o PDF sem erro');
const prev = await gerarPdf({ corpo: v2.corpo, valores: valsV2, previa: true });
confere(prev.paginas === pdf.paginas, 'prévia tem as mesmas páginas do PDF final');

/* =================================================================== */
console.log('\n— Banco: preços do catálogo (só Financeiro)');
const plano = { nome: 'Pilates 2x Trimestral', frequencia: '2x', ciclo: 'Trimestral', valorMensal: 300, modalidade: 'Pilates', duracao: 50 };
r = await tenta('recep', `insert into public.pilates_plans (id, data) values ('pl1', $1::jsonb)`, [J(plano)]);
confere(!r.ok, 'recepção não cria plano/preço');
r = await tenta('fin', `insert into public.pilates_plans (id, data) values ('pl1', $1::jsonb)`, [J(plano)]);
confere(r.ok, 'financeiro cria plano com preço', r.erro);
let sv = (await db.query(`select data from public.services where id = 'pilates-pl1'`)).rows[0]?.data;
confere(sv && sv.price === 300 && sv.duration === 50 && sv.source === 'pilates', 'serviço espelho criado pelo banco', sv);
r = await tenta('recep', `update public.pilates_plans set data = data || '{"valorMensal":1}' where id = 'pl1'`);
confere(r.ok && r.n === 0, 'recepção não altera o preço (RLS)');
r = await tenta('fin', `update public.pilates_plans set data = data || '{"valorMensal":320}' where id = 'pl1'`);
sv = (await db.query(`select data from public.services where id = 'pilates-pl1'`)).rows[0]?.data;
confere(r.ok && sv.price === 320, 'preço novo também no espelho da agenda');
await tenta('fin', `update public.pilates_plans set data = data || '{"valorMensal":300}' where id = 'pl1'`);
confere((await tenta('fin', `select app.has_perm('pilates','ver') as v`)).rows[0].v === true, 'financeiro passa a ver o Pilates (catálogo)');

console.log('\n— Banco: emissão, assinatura e ativação');
await db.exec(`
  insert into public.clients (id, data) values
    ('cli1', '{"name":"Aluna Fictícia Um","cpf":"529.982.247-25","birth":"1990-01-01","phone":"86999990001","address":"Rua A","number":"1","city":"Piracuruca","state":"PI"}'),
    ('cli2', '{"name":"Aluno Fictício Dois","cpf":"111.444.777-35","birth":"1985-02-02","phone":"86999990002","address":"Rua B","number":"2","city":"Piracuruca","state":"PI"}'),
    ('cli3', '{"name":"Aluna Fictícia Três","cpf":"390.533.447-05","birth":"1995-03-03","phone":"86999990003","address":"Rua C","number":"3","city":"Piracuruca","state":"PI"}');
  insert into public.pilates_classes (id, data) values
    ('tu1', '{"nome":"Manhã A","dia":"Segunda","horario":"07:00","capacidade":5}'),
    ('tu2', '{"nome":"Manhã B","dia":"Quarta","horario":"07:00","capacidade":5}');
`);
const servico = (sql, params) => tenta('servico', sql, params);
const contexto = async (staff = 's-recep') => (await servico(`select public.contrato_contexto($1) as c`, [staff])).rows?.[0]?.c;
confere(!(await tenta('recep', `select public.contrato_contexto('s-recep')`)).ok, 'RPCs de contrato só aceitam a chave secreta (servidor)');
const ctxDb = await contexto();
confere(ctxDb && ctxDb.politica.version === 1 && ctxDb.modelo.version === 1 && ctxDb.divergencias.length === 0, 'contexto: política v1, modelo v1, sem divergência', ctxDb && { p: ctxDb.politica?.version, m: ctxDb.modelo?.version, d: ctxDb.divergencias });
const ocup = async (ini, fim, ignorar) => (await servico(`select public.turmas_ocupacao($1::date, $2::date, $3) as o`, [ini, fim, ignorar || null])).rows[0].o;
async function montarDoBanco(clientId, turmas, extra = {}) {
  const c = await contexto();
  const cli = (await db.query(`select id, data from public.clients where id = $1`, [clientId])).rows[0];
  const pl = (await db.query(`select id, data from public.pilates_plans where id = 'pl1'`)).rows[0];
  const tu = (await db.query(`select id, data from public.pilates_classes`)).rows;
  const ini = extra.dataInicio || hoje;
  return { ctx: c, m: montarContrato(c, { cliente: { ...cli.data, id: cli.id }, plano: pl, turmas: tu,
    ocupacao: await ocup(ini, R.fimDaVigencia(ini, 3), extra.anterior), podeAjustarPreco: !!extra.podeAjustar },
    { clientId, contratante: 'aluno', planoId: 'pl1', turmaIds: turmas, dataInicio: ini, diaVencimento: 10, parcelas: 3, formaPagamento: 'PIX', duracaoMin: 50, ...extra.form }) };
}
const criar = (staff, ctx, m, chave, extra = {}) => servico(`select public.contrato_criar($1, $2::jsonb) as c`, [staff, J({
  idempotency_key: chave, client_id: m.partes.aluno.clientId, tipo: extra.anterior ? 'nova_versao' : 'novo', anterior_id: extra.anterior || null,
  template_id: ctx.modelo.id, policy_id: ctx.politica.id, partes: m.partes, termos: extra.termos || m.termos })]);
const registrarPdf = (staff, c, m, ctx) => {
  const vals = valoresFinais(valoresDoContrato({ politica: c.policy_snapshot, modelo: { version: c.template_version }, catalogo: ctx.catalogo }, c.partes, c.termos), c.numero, ctx.modelo.arquivo_sha256);
  return servico(`select public.contrato_registrar_pdf($1,$2,$3,$4,$5,$6,$7,$8::jsonb) as c`,
    [staff, c.id, `contratos/${c.id}/${c.numero}.pdf`, sha('f'), 1000, 4, vals.documento_sha256, J(vals)]);
};

let { ctx: cx1, m: m1c } = await montarDoBanco('cli1', ['tu1', 'tu2']);
confere(!m1c.erros.length, 'contrato calculado com dados do banco (preço oficial 3 × R$ 300)', m1c.erros);
r = await criar('s-prof', cx1, m1c, 'chave-prof-0001');
confere(!r.ok && /permissão/.test(r.erro), 'profissional de saúde não emite contrato');
r = await criar('s-recep', cx1, m1c, 'chave-teste-0001');
const c1 = r.rows?.[0]?.c;
confere(r.ok && /^ARB-\d{4}-00001$/.test(c1.numero) && c1.status === 'gerando' && c1.policy_version === 1, 'contrato criado com número do servidor', r.erro || c1);
r = await criar('s-recep', cx1, m1c, 'chave-teste-0001');
confere(r.ok && r.rows[0].c.id === c1.id && r.rows[0].c.repetido, 'mesma chave de idempotência não duplica (duplo clique / nova tentativa)');
r = await criar('s-recep', cx1, m1c, 'chave-preco-0001', { termos: { ...m1c.termos, preco_tabela_cent: 1000 } });
confere(!r.ok && /preço/.test(r.erro), 'preço de tabela adulterado é recusado');
r = await criar('s-recep', cx1, m1c, 'chave-preco-0002', { termos: { ...m1c.termos, valor_total_cent: 50000, parcelas: [{ n: 1, vencimento: hoje, valor_cent: 50000 }] } });
confere(!r.ok && /Financeiro/.test(r.erro), 'desconto sem permissão do Financeiro é recusado');
r = await criar('s-recep', cx1, m1c, 'chave-soma-0001', { termos: { ...m1c.termos, parcelas: [{ n: 1, vencimento: hoje, valor_cent: 1 }] } });
confere(!r.ok && /parcelas/.test(r.erro), 'parcelas que não somam o total são recusadas');

r = await registrarPdf('s-recep', c1, m1c, cx1);
let c1b = r.rows?.[0]?.c;
confere(r.ok && c1b.status === 'aguardando_assinatura' && c1b.valores.contrato_numero === c1.numero, 'PDF registrado: aguardando assinatura', r.erro);
r = await servico(`update public.contracts set termos = termos || '{"valor_total_cent":1}' where id = $1`, [c1.id]);
confere(!r.ok && /não muda/.test(r.erro), 'conteúdo do contrato é imutável (nem a chave secreta altera)');
r = await servico(`update public.contracts set pdf_sha256 = $2 where id = $1`, [c1.id, sha('9')]);
confere(!r.ok, 'PDF emitido não pode ser trocado');
r = await servico(`delete from public.contracts where id = $1`, [c1.id]);
confere(!r.ok, 'contrato não pode ser apagado');

const ativar = (staff, id, data) => servico(`select public.contrato_ativar($1, $2, $3::date) as c`, [staff, id, data]);
r = await ativar('s-recep', c1.id, hoje);
confere(!r.ok && /via assinada/.test(r.erro), 'sem a via assinada digitalizada, não conclui (opção ligada)');
r = await servico(`select public.contrato_anexar_via($1,$2,$3,$4,$5,$6) as c`, ['s-recep', c1.id, `contratos/${c1.id}/via.pdf`, sha('7'), 2000, 'application/pdf']);
confere(r.ok, 'via assinada anexada', r.erro);
r = await ativar('s-recep', c1.id, mais(1));
confere(!r.ok && /Data da assinatura/.test(r.erro), 'data de assinatura futura é recusada');
r = await ativar('s-recep', c1.id, hoje);
confere(r.ok && r.rows[0].c.status === 'assinado', 'assinatura confirmada', r.erro);
const pl1 = (await db.query(`select data from public.student_plans where id = $1`, ['ctr-' + c1.id])).rows[0]?.data;
confere(pl1 && pl1.status === 'ativo' && J(pl1.turmas) === J(['tu1', 'tu2']) && pl1.contratoNumero === c1.numero && pl1.aulasContratadas === 24,
  'plano do aluno ativo, vinculado às turmas e ao contrato', pl1);
let rec = (await db.query(`select data from public.receivables where data->>'contratoId' = $1 order by data->>'date'`, [c1.id])).rows.map(x => x.data);
confere(rec.length === 3 && rec.reduce((s, x) => s + Math.round(x.value * 100), 0) === 90000 && rec.every(x => x.status === 'aberto' && x.category === 'Mensalidade'),
  'três parcelas em Contas a Receber, mês a mês, somando R$ 900', rec.map(x => [x.date, x.value]));
confere(rec[0].date < rec[1].date && rec[1].date < rec[2].date, 'vencimentos mensais crescentes');
confere((await db.query(`select count(*)::int n from public.timeline where id = $1`, ['ctr-' + c1.id])).rows[0].n === 1, 'evento na linha do tempo do aluno');
r = await ativar('s-recep', c1.id, hoje);
const rec2 = (await db.query(`select count(*)::int n from public.receivables where data->>'contratoId' = $1`, [c1.id])).rows[0].n;
confere(r.ok && r.rows[0].c.repetido && rec2 === 3, 'confirmar de novo não duplica plano nem parcelas');
confere((await servico(`select public.contrato_cancelar('s-recep', $1, 'Tentativa de cancelar assinado')`, [c1.id])).ok === false, 'contrato assinado não se cancela (corrige-se com nova versão)');
r = await servico(`update public.contract_events set tipo = 'x' where contract_id = $1`, [c1.id]);
confere(!r.ok, 'trilha de auditoria do contrato só aceita inclusão');
const evs = (await db.query(`select tipo from public.contract_events where contract_id = $1 order by id`, [c1.id])).rows.map(x => x.tipo);
confere(J(evs) === J(['criado', 'pdf_gerado', 'via_assinada_anexada', 'assinado']), 'trilha: criado, PDF, via assinada, assinado', evs);

console.log('\n— Banco: vagas por turma (política: 2 alunos por horário)');
async function emitirAtivar(cli, turmas, chave, extra = {}) {
  const { ctx, m } = await montarDoBanco(cli, turmas, extra);
  if (m.erros.length) return { erroCalculo: m.erros };
  let rr = await criar('s-recep', ctx, m, chave, extra);
  if (!rr.ok) return { erro: rr.erro };
  const c = rr.rows[0].c;
  await registrarPdf('s-recep', c, m, ctx);
  await servico(`select public.contrato_anexar_via($1,$2,$3,$4,$5,$6)`, ['s-recep', c.id, `contratos/${c.id}/via.pdf`, sha('8'), 10, 'application/pdf']);
  rr = await ativar('s-recep', c.id, hoje);
  return { c, ativado: rr.ok, erro: rr.erro };
}
let e2 = await emitirAtivar('cli2', ['tu1'], 'chave-vaga-0002');
confere(e2.ativado, 'segundo aluno na turma Manhã A (2 de 2)', e2.erro || e2.erroCalculo);
const oc = await ocup(hoje, mais(80));
confere(oc.tu1.ocupadas === 2 && oc.tu1.limite === 2 && oc.tu2.ocupadas === 1, 'ocupação: Manhã A lotada (limite = menor entre capacidade 5 e política 2)', oc);
let e3 = await emitirAtivar('cli3', ['tu1'], 'chave-vaga-0003');
confere(e3.erroCalculo && e3.erroCalculo.some(x => x.campo === 'turmas'), 'turma lotada bloqueia já no cálculo');
/* Corrida: dois contratos emitidos com vaga e assinados depois — a trava do banco segura o segundo. */
await db.exec(`update public.pilates_classes set data = data || '{"capacidade":3}' where id = 'tu2'`);
const { ctx: cxA, m: mA } = await montarDoBanco('cli2', ['tu2']);
const { ctx: cxB, m: mB } = await montarDoBanco('cli3', ['tu2']);
const cA = (await criar('s-recep', cxA, mA, 'chave-corrida-a')).rows[0].c, cB = (await criar('s-recep', cxB, mB, 'chave-corrida-b')).rows[0].c;
for (const [c, m, cx] of [[cA, mA, cxA], [cB, mB, cxB]]) {
  await registrarPdf('s-recep', c, m, cx);
  await servico(`select public.contrato_anexar_via($1,$2,$3,$4,$5,$6)`, ['s-recep', c.id, `contratos/${c.id}/via.pdf`, sha('6'), 10, 'application/pdf']);
}
const rA = await ativar('s-recep', cA.id, hoje), rB = await ativar('s-recep', cB.id, hoje);
confere(rA.ok && !rB.ok && /vaga/.test(rB.erro), 'última vaga: o segundo a assinar é recusado no banco', [rA.erro, rB.erro]);
r = await servico(`select public.contrato_cancelar('s-recep', $1, 'Sem vaga na turma escolhida') as c`, [cB.id]);
confere(r.ok && r.rows[0].c.status === 'cancelado', 'contrato não assinado pode ser cancelado com motivo');

console.log('\n— Banco: política nova antes da assinatura');
await db.exec(`insert into public.pilates_classes (id, data) values ('tu3', '{"nome":"Tarde","dia":"Sexta","horario":"17:00","capacidade":5}')`);
const { ctx: cxP, m: mP } = await montarDoBanco('cli3', ['tu3']);
const cP = (await criar('s-recep', cxP, mP, 'chave-politica-1')).rows[0].c;
await registrarPdf('s-recep', cP, mP, cxP);
await servico(`select public.contrato_anexar_via($1,$2,$3,$4,$5,$6)`, ['s-recep', cP.id, `contratos/${cP.id}/via.pdf`, sha('5'), 10, 'application/pdf']);
r = await salvar('admin', null, { ...inicial.config, multa_cancelamento_percentual: 15 }, 'Teste: multa 15% a partir de hoje');
const v3 = r.rows[0].p;
r = await publicar('admin', v3.id, hoje);
confere(r.ok && r.rows[0].p.estado === 'vigente', 'nova política (15%) publicada valendo hoje', r.erro);
r = await ativar('s-recep', cP.id, hoje);
confere(!r.ok && /política contratual mudou/.test(r.erro), 'contrato emitido na política antiga não pode ser confirmado: exige recálculo', r.erro);
const cx15 = await contexto();
confere(cx15.divergencias.length === 1 && cx15.divergencias[0].clausula === '8.2', 'modelo com "20%" escrito × política 15%: divergência');
const { m: m15 } = await montarDoBanco('cli3', ['tu3']);
confere(m15.erros.some(e => e.campo === 'modelo'), 'emissão bloqueada até publicar um modelo compatível');
r = await criar('s-recep', cx15, mP, 'chave-politica-2');
confere(!r.ok, 'o banco também recusa (contexto mudou / divergência)');
const c1final = (await db.query(`select policy_snapshot from public.contracts where id = $1`, [c1.id])).rows[0].policy_snapshot;
confere(c1final.version === 1 && c1final.config.multa_cancelamento_percentual === 20, 'contrato assinado antes continua com a v1 (20%)');
await tenta('admin', `select public.politica_arquivar($1, 'Fim do teste da política de 15%')`, [v3.id]);
await servico(`select public.contrato_cancelar('s-recep', $1, 'Política mudou antes da assinatura')`, [cP.id]);

console.log('\n— Banco: nova versão (correção) substitui o contrato assinado');
const nv = await emitirAtivar('cli1', ['tu1', 'tu2'], 'chave-nova-versao-1', { anterior: c1.id, dataInicio: mais(15) });
confere(nv.ativado, 'nova versão emitida e assinada (usa a vaga do próprio aluno)', nv.erro || nv.erroCalculo);
const antigo = (await db.query(`select status from public.contracts where id = $1`, [c1.id])).rows[0].status;
const planoAntigo = (await db.query(`select data from public.student_plans where id = $1`, ['ctr-' + c1.id])).rows[0].data;
confere(antigo === 'substituido' && planoAntigo.status === 'encerrado' && planoAntigo.dataFim === mais(14), 'anterior substituído; plano antigo encerra na véspera do novo início');
rec = (await db.query(`select data from public.receivables where data->>'contratoId' = $1`, [c1.id])).rows.map(x => x.data);
confere(rec.filter(x => x.date >= mais(15)).every(x => x.status === 'cancelado') && rec.filter(x => x.date < mais(15)).every(x => x.status === 'aberto'),
  'parcelas futuras em aberto do contrato antigo canceladas (sem cobrança dupla)', rec.map(x => [x.date, x.status]));

console.log('\n— Banco: leitura e vínculos');
confere((await tenta('recep', `select count(*)::int n from public.contracts`)).rows?.[0]?.n >= 4, 'recepção lê contratos');
confere((await tenta('prof', `select count(*)::int n from public.contracts`)).rows?.[0]?.n === 0, 'profissional de saúde não vê contratos');
confere(!(await tenta('recep', `insert into public.contracts (numero) values ('x')`)).ok, 'navegador não grava contratos direto');
r = await tenta('recep', `delete from public.clients where id = 'cli1'`);
confere(!r.ok && ['23503', '23001'].includes(r.code), 'aluno com contrato não pode ser excluído (vínculo preservado)', r);

const { ok, falhas } = placar.resultado();
console.log(`\n${ok} ok, ${falhas} falha(s)`);
process.exit(falhas ? 1 : 0);
