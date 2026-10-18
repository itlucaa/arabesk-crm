// Gera o PDF A4 do contrato a partir do corpo do modelo (DOCX lido) e
// dos valores já validados dos {{tokens}}. Só substitui tokens: nenhuma
// palavra do texto aprovado é criada ou alterada aqui.
//
// A4 (210 × 297 mm), margens de 16 mm (topo/base) e 20 mm (laterais),
// fonte Carlito (métrica da Calibri, licença OFL, em ./fontes), rodapé
// do modelo + número do contrato + "Página X de Y". Na prévia, marca
// d'água "PRÉVIA — SEM VALOR" em todas as páginas.
import PDFDocument from 'pdfkit';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const MM = 72 / 25.4;
const MARGEM = { top: 16 * MM, bottom: 16 * MM, left: 20 * MM, right: 20 * MM };
const RODAPE_ALTURA = 22;               // espaço reservado acima da margem inferior
const CORPO = 10, TITULO = 15, SECAO = 11.5;
const AZUL = '#2F5496', LINHA = '#8EAADB', FAIXA = '#DCE6F2', TEXTO = '#1a1a1a';

function pastaFontes() {
  const candidatas = [
    join(process.cwd(), 'netlify', 'functions', '_lib', 'fontes'),
    join(dirname(fileURLToPath(import.meta.url)), 'fontes')
  ];
  const achou = candidatas.find(p => existsSync(join(p, 'Carlito-Regular.ttf')));
  if (!achou) throw new Error('Fontes do contrato não encontradas (netlify/functions/_lib/fontes).');
  return achou;
}

const RE_TOKEN = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

/* Troca os tokens de um texto. Token sem valor é erro (nunca sai em branco). */
export function preencher(texto, valores) {
  return texto.replace(RE_TOKEN, (_, nome) => {
    if (!Object.prototype.hasOwnProperty.call(valores, nome)) throw new Error(`Token sem valor: {{${nome}}}`);
    return String(valores[nome]);
  });
}

/* Tokens usados no corpo (para conferir antes de gerar). */
export function tokensDoCorpo(corpo) {
  const achados = new Set();
  JSON.stringify(corpo).replace(RE_TOKEN, (_, n) => { achados.add(n); return ''; });
  return [...achados];
}

function fonteDo(run) { return run.b && run.i ? 'bi' : run.b ? 'b' : run.i ? 'i' : 'r'; }

/* { corpo, valores, numero, previa, titulo, criadoEm } → { bytes, paginas } */
export async function gerarPdf({ corpo, valores, numero, previa, titulo, criadoEm }) {
  const faltando = tokensDoCorpo(corpo).filter(t => !Object.prototype.hasOwnProperty.call(valores, t));
  if (faltando.length) throw new Error('Tokens sem valor: ' + faltando.join(', '));

  const fontes = pastaFontes();
  const doc = new PDFDocument({
    size: 'A4', margins: { ...MARGEM, bottom: MARGEM.bottom + RODAPE_ALTURA },
    bufferPages: true, autoFirstPage: true, lang: 'pt-BR', displayTitle: true,
    font: join(fontes, 'Carlito-Regular.ttf'),
    info: { Title: titulo || 'Contrato de Prestação de Serviços de Pilates', Author: 'Arabesk Fisioterapia & Saúde',
            Creator: 'Arabesk CRM', Subject: numero ? 'Contrato ' + numero : 'Prévia de contrato',
            CreationDate: criadoEm || new Date() }
  });
  doc.registerFont('r', join(fontes, 'Carlito-Regular.ttf'));
  doc.registerFont('b', join(fontes, 'Carlito-Bold.ttf'));
  doc.registerFont('i', join(fontes, 'Carlito-Italic.ttf'));
  doc.registerFont('bi', join(fontes, 'Carlito-BoldItalic.ttf'));

  const partes = [];
  doc.on('data', c => partes.push(c));
  const fim = new Promise((ok, erro) => { doc.on('end', ok); doc.on('error', erro); });

  const x0 = MARGEM.left;
  const largura = doc.page.width - MARGEM.left - MARGEM.right;
  const limiteY = () => doc.page.height - doc.page.margins.bottom;
  const cabe = h => doc.y + h <= limiteY();
  const ALINHA = { justificado: 'justify', centro: 'center', direita: 'right' };

  const runsPreenchidos = par => par.runs.map(r => ({ ...r, t: preencher(r.t, valores) })).filter(r => r.t);

  function escreverParagrafo(par, opcoes) {
    const o = { tamanho: CORPO, depois: 5, ...opcoes };
    const runs = runsPreenchidos(par);
    if (!runs.length) { doc.y += o.tamanho * 1.15; return; }
    const alinhamento = o.alinhamento || ALINHA[par.alinhamento] || 'left';
    doc.fillColor(o.cor || TEXTO).fontSize(o.tamanho);
    runs.forEach((r, i) => {
      doc.font(o.fonte || fonteDo(r)).text(r.t, i === 0 ? (o.x ?? x0) : undefined, i === 0 ? doc.y : undefined, {
        width: o.largura ?? largura, align: alinhamento, continued: i < runs.length - 1, lineGap: 1.6
      });
    });
    doc.y += o.depois;
  }

  /* Altura de um parágrafo com uma largura dada (medida conservadora:
     o trecho todo na fonte mais larga usada). */
  function alturaParagrafo(par, w, tamanho, fonteForcada) {
    const runs = runsPreenchidos(par);
    if (!runs.length) return tamanho * 1.15;
    const negrito = fonteForcada === 'b' || runs.some(r => r.b);
    doc.font(negrito ? 'b' : 'r').fontSize(tamanho);
    return doc.heightOfString(runs.map(r => r.t).join(''), { width: w, lineGap: 1.6 });
  }

  function escreverTabela(tab) {
    const total = tab.colunas.reduce((s, c) => s + c, 0) || 1;
    const larguras = tab.colunas.map(c => largura * c / total);
    const pad = tab.bordas ? 4 : 2;
    const destaque = tab.bordas && tab.primeiraColunaDestaque;
    const medirLinha = linha => Math.max(...linha.celulas.map((cel, i) => {
      const w = larguras.slice(i, i + (cel.span || 1)).reduce((s, x) => s + x, 0) - pad * 2;
      return cel.paragrafos.reduce((h, p) => h + alturaParagrafo(p, w, CORPO, destaque && i === 0 ? 'b' : null) + 1, 0);
    })) + pad * 2 + (tab.bordas ? 0 : 8);

    /* Bloco de assinaturas (tabela sem bordas) não se divide entre páginas. */
    if (!tab.bordas) {
      const h = tab.linhas.reduce((s, l) => s + medirLinha(l), 0);
      if (!cabe(h)) doc.addPage();
    }
    if (tab.bordas) doc.moveTo(x0, doc.y).lineTo(x0 + largura, doc.y).lineWidth(0.8).strokeColor(AZUL).stroke();

    tab.linhas.forEach((linha, li) => {
      const h = medirLinha(linha);
      if (!cabe(h)) {
        doc.addPage();
        if (tab.bordas) doc.moveTo(x0, doc.y).lineTo(x0 + largura, doc.y).lineWidth(0.8).strokeColor(AZUL).stroke();
      }
      const y = doc.y;
      if (tab.bordas && li % 2 === 1) doc.rect(x0, y, largura, h).fill(FAIXA);
      let x = x0;
      linha.celulas.forEach((cel, ci) => {
        const w = larguras.slice(ci, ci + (cel.span || 1)).reduce((s, v) => s + v, 0);
        if (cel.bordaSuperior) {
          doc.moveTo(x + w * 0.06, y + 6).lineTo(x + w * 0.94, y + 6).lineWidth(0.6).strokeColor('#333').stroke();
        }
        doc.y = y + pad + (tab.bordas ? 0 : 8);
        cel.paragrafos.forEach(p => escreverParagrafo(p, {
          x: x + pad, largura: w - pad * 2, depois: 1, fonte: destaque && ci === 0 ? 'b' : undefined
        }));
        x += w;
      });
      doc.y = y + h;
      if (tab.bordas) doc.moveTo(x0, doc.y).lineTo(x0 + largura, doc.y).lineWidth(0.3).strokeColor(LINHA).stroke();
    });
    if (tab.bordas) doc.moveTo(x0, doc.y).lineTo(x0 + largura, doc.y).lineWidth(0.8).strokeColor(AZUL).stroke();
    doc.y += 8;
  }

  const blocos = corpo.blocos || [];
  const LINHA_CORPO = CORPO * 1.2 + 1.6;

  /* Fecho do contrato: o bloco de assinaturas (tabela sem bordas), os
     parágrafos à direita ou vazios logo antes dele (local, data, versão)
     e o que vem depois dele até o fim ficam na mesma página. */
  const iAssin = blocos.findIndex(b => b.tipo === 'tabela' && !b.bordas);
  let iFecho = iAssin;
  while (iFecho > 0 && blocos[iFecho - 1].tipo === 'p'
         && (blocos[iFecho - 1].alinhamento === 'direita' || !blocos[iFecho - 1].runs.length)) iFecho--;
  /* A seção das declarações (título + texto) assina junto. */
  if (iFecho > 1 && blocos[iFecho - 1].tipo === 'p' && blocos[iFecho - 2].tipo === 'h1') iFecho -= 2;
  const iFimFecho = iAssin >= 0 && blocos.slice(iAssin + 1).every(b => b.tipo === 'p') ? blocos.length - 1 : iAssin;
  function alturaFecho() {
    let h = 0;
    for (let k = iFecho; k <= iFimFecho; k++) {
      const b = blocos[k];
      if (b.tipo !== 'tabela') { h += alturaParagrafo(b, largura, CORPO) + 5; continue; }
      const total = b.colunas.reduce((s, c) => s + c, 0) || 1;
      for (const l of b.linhas) {
        h += Math.max(...l.celulas.map((cel, ci) => cel.paragrafos.reduce((s, p) =>
          s + alturaParagrafo(p, largura * (b.colunas[ci] || total) / total - 4, CORPO) + 1, 0))) + 12;
      }
    }
    return h;
  }

  /* Página sem conteúdo ainda: parágrafos vazios (espaçamento) não descem
     o texto, para não começar página com um branco. */
  let paginaVazia = true;
  doc.on('pageAdded', () => { paginaVazia = true; });

  blocos.forEach((b, i) => {
    if (iAssin > 0 && i === iFecho && !cabe(alturaFecho())) doc.addPage();
    if (b.tipo !== 'tabela' && !runsPreenchidos(b).length && paginaVazia) return;
    paginaVazia = false;
    if (b.tipo === 'tabela') return escreverTabela(b);
    if (b.tipo === 'titulo') {
      escreverParagrafo(b, { tamanho: TITULO, fonte: 'b', alinhamento: 'left', depois: 3 });
      doc.moveTo(x0, doc.y).lineTo(x0 + largura, doc.y).lineWidth(1).strokeColor(AZUL).stroke();
      doc.y += 12;
      return;
    }
    if (b.tipo === 'h1' || b.tipo === 'h2') {
      /* Título de seção nunca fica sozinho no pé da página: precisa caber
         com pelo menos 2 linhas do texto seguinte. */
      const precisa = 7 + alturaParagrafo(b, largura, SECAO) + 3 + 2 * LINHA_CORPO;
      if (!cabe(precisa)) doc.addPage(); else doc.y += 7;
      escreverParagrafo(b, { tamanho: b.tipo === 'h1' ? SECAO : CORPO + 0.5, fonte: 'b', alinhamento: 'left', depois: 3 });
      return;
    }
    /* Parágrafo longo continua na página seguinte (o pdfkit quebra
       sozinho), desde que ao menos 2 linhas caibam nesta. */
    const h = alturaParagrafo(b, largura, CORPO);
    if (!cabe(Math.min(h, 2 * LINHA_CORPO + 1))) doc.addPage();
    escreverParagrafo(b);
  });

  /* Rodapé e marca d'água em todas as páginas (escritos no fim, quando
     o total de páginas já é conhecido). */
  const intervalo = doc.bufferedPageRange();
  const rodape = (corpo.rodape || []).map(p => preencher(p.runs.map(r => r.t).join(''), valores)).join(' · ');
  for (let i = intervalo.start; i < intervalo.start + intervalo.count; i++) {
    doc.switchToPage(i);
    const margemInferior = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;                    // escrever no rodapé sem criar página nova
    const yRod = doc.page.height - MARGEM.bottom - 14;
    doc.moveTo(x0, yRod - 5).lineTo(x0 + largura, yRod - 5).lineWidth(0.4).strokeColor(LINHA).stroke();
    doc.font('r').fontSize(8).fillColor('#555');
    doc.text(rodape, x0, yRod, { width: largura * 0.62, align: 'left', lineBreak: false });
    doc.text(`${numero ? 'Contrato ' + numero + ' · ' : ''}Página ${i - intervalo.start + 1} de ${intervalo.count}`,
             x0 + largura * 0.62, yRod, { width: largura * 0.38, align: 'right', lineBreak: false });
    if (previa) {
      doc.save();
      doc.rotate(-35, { origin: [doc.page.width / 2, doc.page.height / 2] });
      doc.font('b').fontSize(54).fillColor('#C7594A').opacity(0.12)
         .text('PRÉVIA — SEM VALOR', 0, doc.page.height / 2 - 30, { width: doc.page.width, align: 'center', lineBreak: false });
      doc.restore();
      doc.opacity(1);
    }
    doc.page.margins.bottom = margemInferior;
  }

  doc.end();
  await fim;
  return { bytes: Buffer.concat(partes), paginas: intervalo.count };
}
