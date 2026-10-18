// Servidor local que imita o Netlify: serve public/ com os mesmos
// cabeçalhos de segurança (_headers) e roda as funções de
// netlify/functions nas mesmas rotas /api/*.
//
//   npm run dev        →  CRM em http://localhost:8888
//   npm run dev:aluno  →  Portal do Aluno em http://localhost:8889 (--aluno)
import { createServer } from 'node:http';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const ALUNO = process.argv.includes('--aluno');
const pub = join(raiz, ALUNO ? 'aluno/public' : 'public');
const PORTA = Number(process.env.PORT || (ALUNO ? 8889 : 8888));

// .env para as funções
for (const linha of (existsSync(join(raiz, '.env')) ? readFileSync(join(raiz, '.env'), 'utf8') : '').split(/\r?\n/)) {
  const m = linha.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}

const rotas = {};
const pastaFn = join(raiz, ALUNO ? 'aluno/functions' : 'netlify/functions');
for (const arq of readdirSync(pastaFn).filter(f => f.endsWith('.mjs') && !f.startsWith('.'))) {
  const mod = await import(pathToFileURL(join(pastaFn, arq)).href);
  if (mod.config?.path) rotas[mod.config.path] = mod.default;
}

const cabecalhos = {};
const hdr = join(pub, '_headers');
if (existsSync(hdr)) {
  for (const l of readFileSync(hdr, 'utf8').split('\n').slice(1)) {
    const m = l.match(/^\s+([^:]+):\s*(.+)$/);
    if (m && m[1] !== 'Strict-Transport-Security') cabecalhos[m[1]] = m[2];
  }
}

const TIPOS = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.png':'image/png', '.svg':'image/svg+xml', '.ico':'image/x-icon',
  '.json':'application/json', '.webmanifest':'application/manifest+json' };

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    const fn = rotas[url.pathname];
    if (fn) {
      const corpo = ['GET','HEAD'].includes(req.method) ? undefined : Readable.toWeb(req);
      const resp = await fn(new Request(url, { method: req.method, headers: req.headers, body: corpo, duplex: 'half' }), {});
      res.writeHead(resp.status, Object.fromEntries(resp.headers));
      res.end(Buffer.from(await resp.arrayBuffer()));
      console.log(req.method, url.pathname, resp.status);
      return;
    }
    let caminho = normalize(join(pub, decodeURIComponent(url.pathname)));
    if (!caminho.startsWith(pub)) { res.writeHead(403).end(); return; }
    if (existsSync(caminho) && statSync(caminho).isDirectory()) caminho = join(caminho, 'index.html');
    // Rotas do app (ex.: /aulas) voltam para o index, como no Netlify.
    if (!existsSync(caminho) && !extname(caminho)) caminho = join(pub, 'index.html');
    const nome = caminho.split('/').pop();
    if (!existsSync(caminho) || nome.startsWith('.') || nome === '_headers') { res.writeHead(404, cabecalhos).end('Não encontrado'); return; }
    res.writeHead(200, { ...cabecalhos, 'Content-Type': TIPOS[extname(caminho)] || 'application/octet-stream' });
    res.end(readFileSync(caminho));
  } catch (e) {
    console.error(e);
    res.writeHead(500).end('Erro');
  }
}).listen(PORTA, () => {
  console.log(`${ALUNO ? 'Portal do Aluno' : 'CRM'} rodando em http://localhost:${PORTA}`);
  console.log('Funções:', Object.keys(rotas).join(', '));
});
