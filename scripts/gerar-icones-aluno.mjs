// Gera os ícones do Portal do Aluno e a logomarca da tela de login a partir
// da logomarca oficial.
//
//   npm run icones-aluno                  (usa marca/arabesk-logo-original.png)
//   npm run icones-aluno -- outra-logo.png
//
// A logo original (símbolo + "arabesk" + "Fisioterapia & Saúde", cor única
// sobre fundo branco) é tratada assim:
//  * o fundo branco vira transparente, preservando a suavização das bordas
//    (cada pixel vira a cor da marca com a opacidade correspondente);
//  * o SÍMBOLO (figura com as asas) é separado do texto pela faixa vazia
//    entre eles — só ele vai nos ícones, onde o texto ficaria ilegível;
//  * a logo completa, recortada e transparente, vai para o login do app.
// Roda localmente com o Google Chrome (variável CHROME para outro caminho) e
// grava em aluno/public/img/. Os PNGs vão para o repositório; o build do
// Netlify não precisa do Chrome.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const origem = resolve(process.argv[2] || join(raiz, 'marca/arabesk-logo-original.png'));
const destino = join(raiz, 'aluno/public/img');
const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// escala = fração do lado ocupada pelo símbolo. "maskable" deixa o símbolo
// dentro do círculo seguro de 80% (o Android recorta em círculo/gota).
const ICONES = [
  { arq: 'icon-192.png',          lado: 192, escala: 0.74, fundo: true },
  { arq: 'icon-512.png',          lado: 512, escala: 0.74, fundo: true },
  { arq: 'icon-maskable-192.png', lado: 192, escala: 0.56, fundo: true },
  { arq: 'icon-maskable-512.png', lado: 512, escala: 0.56, fundo: true },
  { arq: 'apple-touch-icon.png',  lado: 180, escala: 0.72, fundo: true },
  { arq: 'favicon-32.png',        lado: 32,  escala: 1.00, fundo: false }
];
const LOGO_LOGIN = { arq: 'logo-arabesk.png', largura: 720 };

const logo = 'data:image/png;base64,' + readFileSync(origem).toString('base64');
const html = `<!doctype html><meta charset="utf-8"><body><script>
const icones = ${JSON.stringify(ICONES)}, logoLogin = ${JSON.stringify(LOGO_LOGIN)};
const img = new Image();
img.onload = () => {
  const W = img.naturalWidth, H = img.naturalHeight;
  const base = document.createElement('canvas'); base.width = W; base.height = H;
  const bx = base.getContext('2d'); bx.drawImage(img, 0, 0);
  const px = bx.getImageData(0, 0, W, H), d = px.data;

  /* Cor da marca: média dos pixels bem escuros (o miolo da tinta). */
  let n = 0, cr = 0, cg = 0, cb = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] > 250 && d[i] + d[i + 1] + d[i + 2] < 480) { cr += d[i]; cg += d[i + 1]; cb += d[i + 2]; n++; }
  }
  cr = Math.round(cr / n); cg = Math.round(cg / n); cb = Math.round(cb / n);

  /* Fundo branco -> transparente: opacidade pela distância até o branco,
     no canal em que a cor da marca mais se afasta do branco. */
  const canal = [255 - cr, 255 - cg, 255 - cb].indexOf(Math.max(255 - cr, 255 - cg, 255 - cb));
  const cor = [cr, cg, cb][canal];
  for (let i = 0; i < d.length; i += 4) {
    const a0 = d[i + 3] / 255;
    const v = d[i + canal] * a0 + 255 * (1 - a0);   /* sobre branco */
    const a = Math.max(0, Math.min(1, (255 - v) / (255 - cor)));
    d[i] = cr; d[i + 1] = cg; d[i + 2] = cb; d[i + 3] = Math.round(a * 255);
  }
  bx.putImageData(px, 0, 0);

  /* Linhas e colunas com tinta. */
  const tinta = (x, y) => d[(y * W + x) * 4 + 3] > 24;
  const linhaTem = y => { for (let x = 0; x < W; x++) if (tinta(x, y)) return true; return false; };
  const caixa = (y0, y1) => {
    let x0 = W, x1 = -1, t = H, b = -1;
    for (let y = y0; y <= y1; y++) for (let x = 0; x < W; x++) if (tinta(x, y)) {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < t) t = y; if (y > b) b = y;
    }
    return { x: x0, y: t, w: x1 - x0 + 1, h: b - t + 1 };
  };
  let topo = 0; while (topo < H && !linhaTem(topo)) topo++;
  /* Símbolo: da primeira tinta até a primeira faixa vazia de 2% da altura. */
  let fim = topo, vazio = 0;
  for (let y = topo; y < H; y++) {
    if (linhaTem(y)) { fim = y; vazio = 0; } else if (++vazio > H * 0.02) break;
  }
  const simbolo = caixa(topo, fim);
  const tudo = caixa(0, H - 1);

  const out = { _cor: [cr, cg, cb], _simbolo: simbolo, _tudo: tudo };
  for (const i of icones) {
    const c = document.createElement('canvas'); c.width = c.height = i.lado;
    const x = c.getContext('2d');
    if (i.fundo) {
      const g = x.createLinearGradient(0, 0, i.lado, i.lado);
      g.addColorStop(0, '#FFFFFF'); g.addColorStop(1, '#E4F5F0');   /* branco -> --verde-claro */
      x.fillStyle = g; x.fillRect(0, 0, i.lado, i.lado);
    }
    const r = Math.min(i.lado * i.escala / simbolo.w, i.lado * i.escala / simbolo.h);
    const w = simbolo.w * r, h = simbolo.h * r;
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.drawImage(base, simbolo.x, simbolo.y, simbolo.w, simbolo.h, (i.lado - w) / 2, (i.lado - h) / 2, w, h);
    out[i.arq] = c.toDataURL('image/png');
  }
  const L = document.createElement('canvas');
  L.width = logoLogin.largura; L.height = Math.round(tudo.h * logoLogin.largura / tudo.w);
  const lx = L.getContext('2d'); lx.imageSmoothingEnabled = true; lx.imageSmoothingQuality = 'high';
  lx.drawImage(base, tudo.x, tudo.y, tudo.w, tudo.h, 0, 0, L.width, L.height);
  out[logoLogin.arq] = L.toDataURL('image/png');
  document.body.textContent = JSON.stringify(out);
};
img.src = ${JSON.stringify(logo)};
</script>`;

const tmp = mkdtempSync(join(tmpdir(), 'icones-'));
try {
  const pagina = join(tmp, 'icones.html');
  writeFileSync(pagina, html);
  const dom = execFileSync(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${join(tmp, 'perfil')}`,
    '--virtual-time-budget=15000', '--dump-dom', 'file://' + pagina],
    { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  const json = dom.slice(dom.indexOf('{'), dom.lastIndexOf('}') + 1).replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const { _cor, _simbolo, _tudo, ...imagens } = JSON.parse(json);
  console.log(`cor da marca rgb(${_cor.join(', ')}) · símbolo ${_simbolo.w}×${_simbolo.h} px · logo completa ${_tudo.w}×${_tudo.h} px`);
  for (const [arq, url] of Object.entries(imagens)) {
    writeFileSync(join(destino, arq), Buffer.from(url.split(',')[1], 'base64'));
    console.log('✓', arq);
  }
  const largura = readFileSync(origem).readUInt32BE(16);
  if (largura < 512) console.warn(`\n⚠ A logo de origem tem ${largura}px de largura: os ícones grandes ficam desfocados.`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
