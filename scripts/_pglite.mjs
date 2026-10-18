// Postgres em WebAssembly (PGlite) com o mínimo do Supabase simulado
// (papéis, auth.uid(), storage, publicação do Realtime) e todas as
// migrações aplicadas. Usado pelos testes de banco.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const pastaMig = join(raiz, 'supabase', 'migrations');

const STUB_SUPABASE = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean,
  file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as
  $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'),1)-1] $$;
create publication supabase_realtime;
grant usage on schema public, auth, storage to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
grant all on storage.objects to authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`;

export async function bancoComMigracoes({ silencioso } = {}) {
  const db = new PGlite();
  await db.exec(STUB_SUPABASE);
  for (const arq of readdirSync(pastaMig).filter(f => f.endsWith('.sql') && !f.startsWith('.')).sort()) {
    // O PGlite recusa mensagens muito grandes; aplica por seção do arquivo.
    for (const bloco of readFileSync(join(pastaMig, arq), 'utf8').split(/\n(?=-- -{10,})/)) {
      await db.exec(bloco);
    }
    if (!silencioso) console.log('Migração aplicada:', arq);
  }
  return db;
}

// Usuários de teste (um por perfil)
export const U = {
  admin: '00000000-0000-0000-0000-00000000000a',
  recep: '00000000-0000-0000-0000-00000000000b',
  prof:  '00000000-0000-0000-0000-00000000000c',
  fin:   '00000000-0000-0000-0000-00000000000d',
  inat:  '00000000-0000-0000-0000-00000000000e',
  estranho: '00000000-0000-0000-0000-00000000000f'
};

export async function criarEquipe(db) {
  await db.exec(`insert into auth.users (id) values ${Object.values(U).map(u => `('${u}')`).join(',')};`);
  await db.exec(`
    insert into public.staff (id, auth_user_id, cpf, role, active, data) values
     ('s-admin','${U.admin}','11111111111','Administrador',true,'{"name":"Ana Admin"}'),
     ('s-recep','${U.recep}','22222222222','Recepção',true,'{"name":"Rita Recepção"}'),
     ('s-prof', '${U.prof}', '33333333333','Profissional de Saúde',true,'{"name":"Paulo Fisio"}'),
     ('s-fin',  '${U.fin}',  '44444444444','Financeiro',true,'{"name":"Fábio Fin"}'),
     ('s-inat', '${U.inat}', '55555555555','Recepção',false,'{"name":"Inês Inativa"}');
  `);
}

// Executa SQL como um usuário autenticado, anon ou a chave secreta
// ("servico"), dentro de uma transação.
export function executor(db) {
  async function como(usuario, sql, params) {
    return db.transaction(async tx => {
      if (usuario === 'servico') {
        await tx.exec(`set local role service_role; select set_config('request.jwt.claim.role','service_role',true);`);
      } else {
        await tx.exec(`set local role ${usuario === 'anon' ? 'anon' : 'authenticated'};`);
        if (usuario !== 'anon') await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [U[usuario]]);
      }
      return tx.query(sql, params);
    });
  }
  async function tenta(usuario, sql, params) {
    try { const r = await como(usuario, sql, params); return { ok: true, rows: r.rows, n: r.affectedRows }; }
    catch (e) { return { ok: false, erro: e.message, code: e.code }; }
  }
  return { como, tenta };
}

export function contador() {
  const c = { ok: 0, falhas: 0 };
  c.confere = (cond, nome, extra) => {
    if (cond) { c.ok++; console.log('  ✓', nome); }
    else { c.falhas++; console.log('  ✗', nome, extra !== undefined ? '→ ' + JSON.stringify(extra) : ''); }
  };
  c.resultado = () => ({ ok: c.ok, falhas: c.falhas });
  return c;
}
