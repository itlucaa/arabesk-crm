// Build do site (roda no Netlify e no "npm run dev"):
//  1. gera public/env.js com a URL e a chave PÚBLICA do Supabase;
//  2. copia o supabase-js para public/vendor (sem depender de CDN);
//  3. gera public/_headers com CSP restrita ao seu projeto Supabase.
// Recusa o build se alguém colocar a chave secreta no lugar da pública.
//
// Com --aluno, gera o Portal do Aluno (aluno/public) e copia do CRM o
// Design System (css/app.css), o editor de fotos (js/fotos.js) e o logo —
// uma fonte só, sem cópia no repositório. A CSP do portal não aceita
// script inline (o portal não usa onclick no HTML).
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const ALUNO = process.argv.includes('--aluno');
const pub = join(raiz, ALUNO ? 'aluno/public' : 'public');

export function carregarDotEnv() {
  const arq = join(raiz, '.env');
  if (!existsSync(arq)) return;
  for (const linha of readFileSync(arq, 'utf8').split(/\r?\n/)) {
    const m = linha.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

function falhar(msg) { console.error('\n✗ ' + msg + '\n'); process.exit(1); }

function ehChaveSecreta(chave) {
  if (chave.startsWith('sb_secret_')) return true;
  const partes = chave.split('.');
  if (partes.length === 3) {
    try {
      const corpo = JSON.parse(Buffer.from(partes[1], 'base64url').toString('utf8'));
      return corpo.role === 'service_role';
    } catch { /* não é JWT */ }
  }
  return false;
}

carregarDotEnv();
const url = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const chave = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '';
const dominio = process.env.LOGIN_EMAIL_DOMAIN || 'login.arabesk.app';

if (!/^https:\/\/[a-z0-9.-]+$/i.test(url)) falhar('SUPABASE_URL ausente ou inválida.');
if (!chave) falhar('SUPABASE_PUBLISHABLE_KEY ausente.');
if (ehChaveSecreta(chave)) falhar('A chave configurada como pública é SECRETA. Use a publishable/anon key.');
if (process.env.NETLIFY && !process.env.SUPABASE_SECRET_KEY) {
  console.warn('⚠ SUPABASE_SECRET_KEY não definida: as funções de funcionários não vão funcionar.');
}

writeFileSync(join(pub, 'env.js'),
  '/* Gerado por scripts/gerar-env.mjs — não editar. */\n' +
  'window.ARABESK_ENV = ' + JSON.stringify({
    SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: chave, LOGIN_EMAIL_DOMAIN: dominio
  }) + ';\n');

mkdirSync(join(pub, 'vendor'), { recursive: true });
copyFileSync(join(raiz, 'node_modules/@supabase/supabase-js/dist/umd/supabase.js'),
             join(pub, 'vendor/supabase.js'));
if (ALUNO) {
  for (const arq of ['css/app.css', 'js/fotos.js', 'img/logo.png']) {
    mkdirSync(dirname(join(pub, arq)), { recursive: true });
    copyFileSync(join(raiz, 'public', arq), join(pub, arq));
  }
}

const host = new URL(url).host;
// 'unsafe-inline' em script-src ainda é necessário pelos onclick="" do HTML;
// o restante bloqueia scripts e conexões de qualquer outra origem.
const csp = [
  "default-src 'self'",
  ALUNO ? "script-src 'self'" : "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  `img-src 'self' data: blob: https://${host}`,
  `connect-src 'self' https://${host} wss://${host}`,
  "media-src 'self' blob:",
  // Prévia e impressão do contrato: o PDF é aberto num quadro a partir da memória.
  "frame-src 'self' blob:",
  ...(ALUNO ? ["manifest-src 'self'", "worker-src 'self'"] : []),
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

writeFileSync(join(pub, '_headers'), `/*
  Content-Security-Policy: ${csp}
  X-Frame-Options: DENY
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Strict-Transport-Security: max-age=63072000; includeSubDomains
  Permissions-Policy: camera=(${ALUNO ? '' : 'self'}), microphone=(), geolocation=(), payment=()
  Cross-Origin-Opener-Policy: same-origin
  Cache-Control: no-cache
`);

console.log(`✓ ${ALUNO ? '[portal do aluno] ' : ''}env.js, vendor/supabase.js e _headers gerados para ${host}`);
