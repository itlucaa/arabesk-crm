// Gera uma PROPOSTA de modelo parametrizado a partir do DOCX aprovado,
// para revisão jurídica. Não publica nada: o arquivo gerado só vale
// depois de revisado, aprovado e enviado em Configurações > Modelos.
//
//   npm run parametrizar-modelo -- modelos/Contrato_Pilates_Arabesk_Revisado.docx
//
// Mudanças (todas listadas na saída):
//  1. Números das cláusulas ligados à política viram tokens, que o CRM
//     preenche em número e por extenso ("4 horas" → {{prazo_aviso_falta_horas}}
//     → "4 (quatro) horas"). O texto em volta não muda.
//  2. Linha com a versão e a vigência da política, abaixo da versão contratual.
//  3. Remove a NOTA OPERACIONAL (sairia no contrato do aluno).
//  4. "Hash do PDF" passa a "Hash SHA-256 do documento original": um PDF
//     não pode conter o próprio hash.
//  5. Página em A4 (o original está em Carta).
import { readFileSync, writeFileSync } from 'node:fs';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { lerCatalogo } from './_catalogo.mjs';
import '../public/js/contratos-regras.js';
const R = globalThis.ContratosRegras;

const entrada = process.argv[2];
if (!entrada) { console.error('Uso: npm run parametrizar-modelo -- caminho/do/modelo.docx'); process.exit(1); }
const saida = process.argv[3] || entrada.replace(/(_v\d+)?(_Revisado)?\.docx$/i, '_v2_PROPOSTA.docx');

/* Palavras que seguem o número e passam a ser escritas pelo token. */
const SUFIXO = {
  percentual: /^%/, mensalidades: /^ mensalidades?/, dias: /^ dias/, dias_uteis: /^ dias úteis/,
  horas: /^ horas?/, minutos: /^ minutos?/, alunos: /^ alunos?/, remarcacoes: /^ remarcaç(ão|ões)/
};

const decod = s => s.replace(/&(amp|lt|gt|quot|apos);/g, (m, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e]));
const cod = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* Nós <w:t> de um parágrafo com a posição de cada um no texto corrido. */
function nosDeTexto(pXml) {
  const nos = [];
  let pos = 0;
  for (const m of pXml.matchAll(/(<w:t(?=[\s>])[^>]*>)([\s\S]*?)(<\/w:t>)/g)) {
    const texto = decod(m[2]);
    nos.push({ ini: m.index, fim: m.index + m[0].length, abre: m[1], fecha: m[3], texto, pos });
    pos += texto.length;
  }
  return nos;
}

/* Troca [de, ate) do texto corrido do parágrafo por "novo", mexendo só
   nos nós <w:t> envolvidos (o Word pode ter partido o trecho). */
function substituirNoParagrafo(pXml, de, ate, novo) {
  const nos = nosDeTexto(pXml);
  let primeiro = true;
  for (const n of nos) {
    const a = Math.max(de, n.pos), b = Math.min(ate, n.pos + n.texto.length);
    if (a >= b) continue;
    n.texto = n.texto.slice(0, a - n.pos) + (primeiro ? novo : '') + n.texto.slice(b - n.pos);
    n.mudou = true;
    primeiro = false;
  }
  let out = '', cursor = 0;
  for (const n of nos) {
    out += pXml.slice(cursor, n.ini);
    out += n.mudou ? n.abre.replace(/^<w:t(?![^>]*xml:space)/, '<w:t xml:space="preserve"') + cod(n.texto) + n.fecha
                   : pXml.slice(n.ini, n.fim);
    cursor = n.fim;
  }
  return out + pXml.slice(cursor);
}

const textoDe = pXml => nosDeTexto(pXml).map(n => n.texto).join('');

const catalogo = lerCatalogo();
const partes = unzipSync(readFileSync(entrada));
let xml = strFromU8(partes['word/document.xml']);
const mudancas = [];

const paragrafos = () => [...xml.matchAll(/<w:p(?=[\s>])[^>]*>[\s\S]*?<\/w:p>/g)];

/* 1. Números → tokens */
for (const p of catalogo.parametros.filter(x => x.padrao_literal)) {
  const re = new RegExp(p.padrao_literal, 'i');
  let feito = false;
  for (const m of paragrafos()) {
    const texto = textoDe(m[0]);
    const r = re.exec(texto);
    if (!r) continue;
    const iniNum = r.index + r[0].indexOf(r[1]);
    const resto = texto.slice(iniNum + r[1].length);
    const suf = (resto.match(SUFIXO[p.formato]) || [''])[0];
    const antigo = texto.slice(iniNum, iniNum + r[1].length + suf.length);
    const novoP = substituirNoParagrafo(m[0], iniNum, iniNum + antigo.length, `{{${p.token}}}`);
    xml = xml.slice(0, m.index) + novoP + xml.slice(m.index + m[0].length);
    mudancas.push(`Cláusula ${p.clausula}: "${antigo}" → {{${p.token}}} (com o valor atual sai "${R.formatarParametro(p.formato, p.padrao)}")`);
    feito = true;
    break;
  }
  if (!feito) mudancas.push(`ATENÇÃO cláusula ${p.clausula}: não encontrei o número de "${p.rotulo}"`);
}

/* 2. Versão e vigência da política, abaixo da versão contratual */
{
  const m = paragrafos().find(x => /\{\{\s*versao_contrato\s*\}\}/.test(textoDe(x[0])));
  if (m) {
    const t = textoDe(m[0]);
    const novo = substituirNoParagrafo(m[0], 0, t.length,
      'Política contratual: versão {{politica_versao}}, vigente desde {{politica_vigencia_inicio}}');
    xml = xml.slice(0, m.index + m[0].length) + novo + xml.slice(m.index + m[0].length);
    mudancas.push('Incluída a linha "Política contratual: versão {{politica_versao}}, vigente desde {{politica_vigencia_inicio}}"');
  }
}

/* 3. Nota operacional */
{
  const m = paragrafos().find(x => /^\s*NOTA (OPERACIONAL|INTERNA)/i.test(textoDe(x[0])));
  if (m) {
    xml = xml.slice(0, m.index) + xml.slice(m.index + m[0].length);
    mudancas.push(`Removida a nota interna: "${textoDe(m[0]).slice(0, 90)}…"`);
  }
}

/* 4. Rótulo do hash */
{
  const m = paragrafos().find(x => /Hash do PDF:/.test(textoDe(x[0])));
  if (m) {
    const t = textoDe(m[0]);
    const i = t.indexOf('Hash do PDF:');
    const novo = substituirNoParagrafo(m[0], i, i + 'Hash do PDF:'.length, 'Hash SHA-256 do documento original:');
    xml = xml.slice(0, m.index) + novo + xml.slice(m.index + m[0].length);
    mudancas.push('"Hash do PDF:" → "Hash SHA-256 do documento original:" (um PDF não pode conter o próprio hash)');
  }
}

/* 5. A4 */
if (/<w:pgSz\b[^>]*w:w="12240"[^>]*w:h="15840"/.test(xml)) {
  xml = xml.replace(/(<w:pgSz\b[^>]*)w:w="12240"([^>]*)w:h="15840"/, '$1w:w="11906"$2w:h="16838"');
  mudancas.push('Página: Carta (US Letter) → A4');
}

partes['word/document.xml'] = strToU8(xml);
writeFileSync(saida, zipSync(partes, { level: 9 }));
console.log('Proposta gerada:', saida);
console.log('Mudanças para revisão jurídica:');
mudancas.forEach((m, i) => console.log(`  ${i + 1}. ${m}`));
