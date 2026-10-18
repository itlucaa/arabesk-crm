// Lê o catálogo de parâmetros da política direto da migração SQL, para
// que scripts e testes usem a mesma fonte que o banco, sem cópia.
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const pasta = join(dirname(fileURLToPath(import.meta.url)), '..', 'supabase', 'migrations');

export function lerCatalogo() {
  /* A definição mais recente vence, como no banco. */
  let ultimo = null;
  for (const arq of readdirSync(pasta).filter(f => f.endsWith('.sql')).sort()) {
    const sql = readFileSync(join(pasta, arq), 'utf8');
    const m = sql.match(/function app\.catalogo_politica\(\)[\s\S]*?select '(\{[\s\S]*?\})'::jsonb/);
    if (m) ultimo = m[1];
  }
  if (!ultimo) throw new Error('app.catalogo_politica() não encontrado nas migrações');
  return JSON.parse(ultimo.replace(/''/g, "'"));
}
