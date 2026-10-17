// Extrai o logo (que no HTML antigo estava embutido em base64) para
// public/img/logo.png. Coloque o arquivo antigo na pasta do projeto e rode:
//   npm run extrair-logo -- arabesk-crm-google-sheets.html
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const origem = process.argv[2] || 'arabesk-crm-google-sheets.html';
const html = readFileSync(join(raiz, origem), 'utf8');
const m = html.match(/<img[^>]+src="data:image\/png;base64,([A-Za-z0-9+/=]+)"/);
if (!m) { console.error('Nenhuma imagem PNG em base64 encontrada em ' + origem); process.exit(1); }
mkdirSync(join(raiz, 'public/img'), { recursive: true });
const destino = join(raiz, 'public/img/logo.png');
writeFileSync(destino, Buffer.from(m[1], 'base64'));
console.log('✓ Logo salvo em public/img/logo.png');
