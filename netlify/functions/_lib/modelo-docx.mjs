// Lê um modelo de contrato .docx e devolve o "corpo": blocos (título,
// seções, parágrafos, tabelas) com trechos de texto e negrito/itálico.
// É esse corpo que o banco analisa (tokens e números das cláusulas) e
// que o gerador de PDF usa. O DOCX original é guardado à parte, intacto.
//
// O leitor cobre o que um contrato usa: parágrafos, estilos de título,
// alinhamento, negrito/itálico/sublinhado, tabelas simples e rodapé.
// O que ele não entende (imagens, campos, caixas de texto) é ignorado,
// e alterações controladas pendentes recusam o arquivo — o texto que
// vale não pode depender de quem aceitou ou não uma revisão no Word.
import { unzipSync, strFromU8 } from 'fflate';

export class ErroModelo extends Error {}

const LIMITE_PARTE = 8 * 1024 * 1024;      // por arquivo XML descompactado
const LIMITE_TOTAL = 15 * 1024 * 1024;     // soma das partes lidas
const LIMITE_TEXTO = 300000;               // caracteres de texto do contrato
const A4 = { largura: 11906, altura: 16838 }; // twips (1/20 de ponto)

const ENTIDADES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodificar(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    return ENTIDADES[e] ?? m;
  });
}

const atributo = (xml, tag, attr) => {
  const m = xml.match(new RegExp(`<${tag}\\b[^>]*\\b${attr}="([^"]*)"`));
  return m ? m[1] : null;
};

/* Propriedade liga/desliga do Word (<w:b/>, <w:b w:val="0"/>). */
function ligado(rPr, tag) {
  const m = rPr.match(new RegExp(`<w:${tag}(\\s[^>]*)?/?>`));
  if (!m) return false;
  const v = (m[1] || '').match(/w:val="([^"]*)"/);
  return !v || !['0', 'false', 'none'].includes(v[1]);
}

/* Trechos (runs) de um parágrafo, na ordem, juntando vizinhos com a mesma
   formatação. O Word costuma partir um mesmo token em vários runs. */
function lerRuns(pXml) {
  const runs = [];
  const reRun = /<w:r(?=[\s>])[^>]*>([\s\S]*?)<\/w:r>/g;
  let m;
  while ((m = reRun.exec(pXml))) {
    const r = m[1];
    const rPr = (r.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/) || ['', ''])[1];
    let texto = '';
    const reItem = /<w:t(?=[\s>])[^>]*>([\s\S]*?)<\/w:t>|<w:t\s*\/>|<w:(tab|br|cr|noBreakHyphen|softHyphen)\b[^>]*\/>/g;
    let it;
    while ((it = reItem.exec(r))) {
      if (it[1] !== undefined) texto += decodificar(it[1]);
      else if (it[2] === 'tab') texto += '\t';
      else if (it[2] === 'br' || it[2] === 'cr') texto += '\n';
      else if (it[2] === 'noBreakHyphen') texto += '‑';
    }
    if (!texto) continue;
    const run = { t: texto };
    if (ligado(rPr, 'b')) run.b = true;
    if (ligado(rPr, 'i')) run.i = true;
    if (ligado(rPr, 'u')) run.u = true;
    const ant = runs[runs.length - 1];
    if (ant && !!ant.b === !!run.b && !!ant.i === !!run.i && !!ant.u === !!run.u) ant.t += run.t;
    else runs.push(run);
  }
  return runs;
}

const ALINHAMENTOS = { both: 'justificado', distribute: 'justificado', center: 'centro', right: 'direita', end: 'direita' };

function lerParagrafo(pXml, estilos) {
  const pPr = (pXml.match(/<w:pPr>([\s\S]*?)<\/w:pPr>/) || ['', ''])[1];
  const nomeEstilo = (estilos[atributo(pPr, 'w:pStyle', 'w:val')] || '').toLowerCase();
  const tipo = nomeEstilo === 'title' ? 'titulo'
    : /^heading [1]$/.test(nomeEstilo) ? 'h1'
    : /^heading [2-9]$/.test(nomeEstilo) ? 'h2' : 'p';
  const par = { tipo, runs: lerRuns(pXml) };
  const jc = atributo(pPr, 'w:jc', 'w:val');
  if (ALINHAMENTOS[jc]) par.alinhamento = ALINHAMENTOS[jc];
  return par;
}

function lerTabela(tXml, estilos) {
  if (/<w:tbl>[\s\S]*<w:tbl>/.test(tXml.slice(7))) {
    throw new ErroModelo('O modelo tem tabela dentro de tabela, que não é suportada. Simplifique no Word.');
  }
  const bordas = (tXml.match(/<w:tblBorders>([\s\S]*?)<\/w:tblBorders>/) || [null, null])[1];
  const semBordas = bordas !== null && !/w:val="(?!none|nil)[^"]+"/.test(bordas);
  const colunas = [...tXml.matchAll(/<w:gridCol\b[^>]*w:w="(\d+)"/g)].map(m => Number(m[1]));
  const linhas = [...tXml.matchAll(/<w:tr(?=[\s>])[^>]*>([\s\S]*?)<\/w:tr>/g)].map(tr => ({
    celulas: [...tr[1].matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)].map(tc => {
      const celula = {
        paragrafos: [...tc[1].matchAll(/<w:p(?=[\s>])[^>]*>[\s\S]*?<\/w:p>|<w:p\s*\/>/g)]
          .map(p => lerParagrafo(p[0], estilos))
      };
      const span = Number(atributo(tc[1], 'w:gridSpan', 'w:val')) || 1;
      if (span > 1) celula.span = span;
      /* Linha de assinatura: no Word é a borda superior da célula. */
      const tcBordas = (tc[1].match(/<w:tcBorders>([\s\S]*?)<\/w:tcBorders>/) || [null, ''])[1];
      if (/<w:top\b[^>]*w:val="(?!none|nil)[^"]+"/.test(tcBordas)) celula.bordaSuperior = true;
      return celula;
    })
  }));
  /* Estilo de tabela com a 1ª coluna destacada (rótulos do quadro-resumo). */
  const destaque = /<w:tblLook\b[^>]*w:firstColumn="(1|true)"/.test(tXml);
  return { tipo: 'tabela', bordas: !semBordas, primeiraColunaDestaque: destaque, colunas, linhas };
}

function lerEstilos(xml) {
  const mapa = {};
  if (!xml) return mapa;
  for (const m of xml.matchAll(/<w:style\b[^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g)) {
    const nome = atributo(m[2], 'w:name', 'w:val');
    if (nome) mapa[m[1]] = nome;
  }
  return mapa;
}

function textoDoCorpo(blocos) {
  let n = 0;
  const somar = p => { for (const r of p.runs) n += r.t.length; };
  for (const b of blocos) {
    if (b.tipo === 'tabela') b.linhas.forEach(l => l.celulas.forEach(c => c.paragrafos.forEach(somar)));
    else somar(b);
  }
  return n;
}

/* bytes do .docx → { corpo, alertas }.
   alertas: avisos que não impedem o envio (o banco decide os bloqueios). */
export function lerDocx(bytes) {
  bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new ErroModelo('O arquivo não é um .docx válido.');
  }
  let total = 0;
  let partes;
  try {
    partes = unzipSync(bytes, {
      filter(f) {
        const quer = f.name === 'word/document.xml' || f.name === 'word/styles.xml'
          || /^word\/(footer|header)\d*\.xml$/.test(f.name);
        if (!quer) return false;
        total += f.originalSize;
        if (f.originalSize > LIMITE_PARTE || total > LIMITE_TOTAL) {
          throw new ErroModelo('O .docx descompactado é grande demais para um contrato.');
        }
        return true;
      }
    });
  } catch (e) {
    if (e instanceof ErroModelo) throw e;
    throw new ErroModelo('Não consegui abrir o .docx. O arquivo pode estar corrompido.');
  }
  if (!partes['word/document.xml']) throw new ErroModelo('O .docx não tem o documento principal (word/document.xml).');

  const xml = strFromU8(partes['word/document.xml']);
  if (/<w:(ins|del|moveFrom|moveTo)\b/.test(xml)) {
    throw new ErroModelo('O .docx tem alterações controladas pendentes. No Word, aceite ou rejeite todas (Revisão → Aceitar) e envie de novo.');
  }
  const estilos = lerEstilos(partes['word/styles.xml'] ? strFromU8(partes['word/styles.xml']) : '');
  const corpoXml = (xml.match(/<w:body>([\s\S]*)<\/w:body>/) || [null, ''])[1];

  const blocos = [];
  const reBloco = /<w:tbl>[\s\S]*?<\/w:tbl>|<w:p(?=[\s>])[^>]*>[\s\S]*?<\/w:p>|<w:p\s*\/>/g;
  let m;
  while ((m = reBloco.exec(corpoXml))) {
    blocos.push(m[0].startsWith('<w:tbl>') ? lerTabela(m[0], estilos) : lerParagrafo(m[0], estilos));
  }
  if (!blocos.length) throw new ErroModelo('O .docx não tem texto.');
  if (textoDoCorpo(blocos) > LIMITE_TEXTO) throw new ErroModelo('O texto do modelo é longo demais para um contrato.');

  const lerPartes = prefixo => Object.keys(partes).filter(n => n.startsWith('word/' + prefixo)).sort()
    .flatMap(n => [...strFromU8(partes[n]).matchAll(/<w:p(?=[\s>])[^>]*>[\s\S]*?<\/w:p>/g)])
    .map(p => lerParagrafo(p[0], estilos)).filter(p => p.runs.length);
  const rodape = lerPartes('footer');
  const cabecalho = lerPartes('header');

  const sect = (corpoXml.match(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/) || [''])[0];
  const pagina = {
    largura: Number(atributo(sect, 'w:pgSz', 'w:w')) || null,
    altura: Number(atributo(sect, 'w:pgSz', 'w:h')) || null
  };

  const alertas = [];
  if (pagina.largura && (Math.abs(pagina.largura - A4.largura) > 30 || Math.abs(pagina.altura - A4.altura) > 30)) {
    const carta = Math.abs(pagina.largura - 12240) < 30 && Math.abs(pagina.altura - 15840) < 30;
    alertas.push({ tipo: 'tamanho_pagina',
      mensagem: `O DOCX está em tamanho ${carta ? 'Carta (US Letter)' : 'diferente de A4'}. O CRM gera o PDF sempre em A4; as quebras de página não serão as mesmas do Word.` });
  }
  if (/<w:(drawing|pict|object)\b/.test(xml)) {
    alertas.push({ tipo: 'imagem_ignorada', mensagem: 'Imagens e objetos do DOCX não entram no PDF gerado pelo CRM.' });
  }

  return { corpo: { formato: 1, pagina, cabecalho, rodape, blocos }, alertas };
}
