// Importa os dados da planilha antiga (Google Sheets) para o Supabase.
//
// 1. No Google Sheets, baixe CADA aba como CSV (Arquivo → Fazer download →
//    Valores separados por vírgula) e salve todas na pasta
//    "exportacao-planilha/" com o nome da aba: Clientes.csv, Agendamentos.csv...
// 2. Rode:  npm run importar            (simulação: só mostra o que faria)
//           npm run importar -- --gravar (grava de verdade)
//
// Funcionários ganham login novo com senha temporária, gravada em
// senhas-temporarias-AAAA-MM-DD.csv. Entregue a cada um e APAGUE o arquivo.
// Os hashes de senha da planilha não são aproveitados (esquema antigo).
//
// Pode rodar de novo sem duplicar nada: grava por id (upsert).
import { createClient } from '@supabase/supabase-js';
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomInt } from 'node:crypto';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const pasta = resolve(raiz, process.argv.find(a => a.startsWith('--pasta='))?.slice(8) || 'exportacao-planilha');
const GRAVAR = process.argv.includes('--gravar');

for (const linha of (existsSync(join(raiz, '.env')) ? readFileSync(join(raiz, '.env'), 'utf8') : '').split(/\r?\n/)) {
  const m = linha.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}
const { SUPABASE_URL, SUPABASE_SECRET_KEY } = process.env;
const DOMINIO = process.env.LOGIN_EMAIL_DOMAIN || 'login.arabesk.app';
if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) { console.error('Defina SUPABASE_URL e SUPABASE_SECRET_KEY no .env'); process.exit(1); }
if (!existsSync(pasta)) { console.error('Pasta não encontrada: ' + pasta); process.exit(1); }

const sb = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, { auth: { persistSession: false } });

/* aba da planilha → tabela no Supabase */
const ABAS = {
  Funcionarios: 'staff', Clientes: 'clients', Agendamentos: 'appointments', Salas: 'rooms',
  Servicos: 'services', Financeiro: 'ledger', FormasPagamento: 'payment_methods', Contas: 'accounts',
  Comissoes: 'commissions', Receber: 'receivables', Pagar: 'payables', Funil: 'leads', Pacotes: 'packages',
  PilatesPlanos: 'pilates_plans', PilatesTurmas: 'pilates_classes', PilatesContratos: 'pilates_contracts',
  ClienteAvaliacao: 'client_assessments', PilatesPlanosAluno: 'student_plans',
  CheckinPilates: 'checkins', EvolucaoCliente: 'timeline'
};
/* Ordem: cadastros antes de quem aponta para eles. */
const ORDEM = ['Salas','Servicos','Clientes','Funcionarios','PilatesPlanos','PilatesTurmas','PilatesContratos',
  'PilatesPlanosAluno','Agendamentos','ClienteAvaliacao','CheckinPilates','EvolucaoCliente','Funil',
  'Financeiro','Receber','Pagar','FormasPagamento','Contas','Comissoes','Pacotes'];

const NUMERICOS = new Set(['price','duration','capacity','value','valorMensal','valorEstimado','valor',
  'aulasContratadas','aulasUtilizadas','frequenciaSemanal','escalaDor','mobilidade','flexibilidade',
  'equilibrio','postura','forcaMuscular','remaining','capacidade','alunos','total','sessions']);
const BOOLEANOS = new Set(['consent','active','consumiuAula','reminderSent','reminderReady']);
const DATAS = new Set(['date','data','dataInicio','dataFim','birth','createdAt','paidAt','etapaEm',
  'criadoEm','atualizadoEm','dataInicial']);
const HORAS = new Set(['start','hora','horario']);
const SENHA_LEGADA = new Set(['passwordHash','passwordSalt','passwordAlgo','senha','password']);
const PERFIS = ['Administrador','Recepção','Financeiro','Profissional de Saúde'];

function lerCSV(texto) {
  texto = texto.replace(/^﻿/, '');
  const linhas = []; let campo = '', linha = [], aspas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (aspas) {
      if (c === '"' && texto[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') aspas = false;
      else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === ',') { linha.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && texto[i + 1] === '\n') i++;
      linha.push(campo); linhas.push(linha); linha = []; campo = '';
    } else campo += c;
  }
  if (campo || linha.length) { linha.push(campo); linhas.push(linha); }
  const [cab, ...resto] = linhas.filter(l => l.some(v => v !== ''));
  return (resto || []).map(l => Object.fromEntries(cab.map((h, i) => [h.trim(), l[i] ?? ''])));
}

function converter(campo, v) {
  if (v === '') return v;
  const t = String(v).trim();
  if (NUMERICOS.has(campo)) {
    const n = Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t);
    return Number.isFinite(n) ? n : v;
  }
  if (BOOLEANOS.has(campo)) return /^(true|verdadeiro|sim|1)$/i.test(t);
  if (DATAS.has(campo)) {
    let m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` + (t.length > 10 && /T/.test(t) ? t.slice(t.indexOf('T')) : '');
    return v;
  }
  if (HORAS.has(campo)) {
    const m = t.match(/^(\d{1,2}):(\d{2})/);
    return m ? `${m[1].padStart(2, '0')}:${m[2]}` : v;
  }
  return v;
}

function registroDe(linha) {
  const data = {};
  for (const [k, v] of Object.entries(linha)) {
    if (k === 'id' || SENHA_LEGADA.has(k)) continue;
    data[k] = converter(k, v);
  }
  return { id: String(linha.id || '').trim(), data };
}

function senhaTemporaria() {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ', b = 'abcdefghijkmnpqrstuvwxyz', n = '23456789';
  const pega = s => s[randomInt(s.length)];
  return [pega(a), pega(a), pega(b), pega(b), pega(b), pega(n), pega(n), pega(n), pega(b), pega(a)].join('');
}

async function gravarLotes(tabela, linhas) {
  for (let i = 0; i < linhas.length; i += 500) {
    const { error } = await sb.from(tabela).upsert(linhas.slice(i, i + 500), { onConflict: 'id' });
    if (error) throw new Error(`${tabela}: ${error.message}`);
  }
}

console.log(GRAVAR ? '⚠ MODO GRAVAÇÃO\n' : 'Simulação (nada será gravado). Use --gravar para gravar.\n');
const arquivos = readdirSync(pasta).filter(f => f.endsWith('.csv') && !f.startsWith('.'));
const porAba = Object.fromEntries(arquivos.map(f => [f.replace(/\.csv$/i, '').split(' - ').pop().trim(), f]));
const senhas = [];

for (const aba of ORDEM) {
  if (!porAba[aba]) continue;
  const linhas = lerCSV(readFileSync(join(pasta, porAba[aba]), 'utf8'));
  const tabela = ABAS[aba];
  const semId = linhas.filter(l => !String(l.id || '').trim()).length;
  const validas = linhas.filter(l => String(l.id || '').trim());

  if (tabela === 'staff') {
    const problemas = [];
    const registros = validas.map(l => {
      const { id, data } = registroDe(l);
      const cpf = String(l.cpf || '').replace(/\D/g, '').padStart(11, '0');
      const role = PERFIS.includes(l.role) ? l.role : 'Profissional de Saúde';
      if (!PERFIS.includes(l.role)) problemas.push(`${data.name || id}: perfil "${l.role}" virou "${role}"`);
      delete data.cpf; delete data.role; delete data.active;
      return { id, cpf, role, active: !/^(false|falso|0|nao|não)$/i.test(String(l.active ?? 'true')), data };
    });
    console.log(`${aba}: ${registros.length} funcionário(s)`);
    problemas.forEach(p => console.log('   · ' + p));
    if (GRAVAR) {
      for (const r of registros) {
        const { data: existente } = await sb.from('staff').select('auth_user_id').eq('id', r.id).maybeSingle();
        let authId = existente?.auth_user_id;
        if (!authId) {
          const senha = senhaTemporaria();
          const { data: u, error } = await sb.auth.admin.createUser({
            email: `${r.cpf}@${DOMINIO}`, password: senha, email_confirm: true, app_metadata: { staff_id: r.id } });
          if (error) { console.log(`   ✗ ${r.data.name}: ${error.message}`); continue; }
          authId = u.user.id;
          senhas.push([r.data.name || '', r.cpf, senha]);
        }
        const { error } = await sb.from('staff').upsert({ ...r, auth_user_id: authId }, { onConflict: 'id' });
        if (error) console.log(`   ✗ ${r.data.name}: ${error.message}`);
      }
    }
    continue;
  }

  const registros = validas.map(registroDe);
  if (tabela === 'clients') registros.forEach(r => {
    for (const k of ['cpf', 'responsibleCpf']) {
      const d = String(r.data[k] || '').replace(/\D/g, '');
      if (d && d.length < 11 && /^\d+$/.test(String(r.data[k]))) r.data[k] = d.padStart(11, '0');
    }
  });
  console.log(`${aba} → ${tabela}: ${registros.length} registro(s)${semId ? ` (${semId} linha(s) sem id ignorada(s))` : ''}`);
  if (GRAVAR && registros.length) await gravarLotes(tabela, registros);
}

if (porAba.Configuracoes) {
  const linhas = lerCSV(readFileSync(join(pasta, porAba.Configuracoes), 'utf8'));
  for (const l of linhas) {
    const chave = l.chave || l.key || Object.values(l)[0];
    const bruto = l.valor || l.value || Object.values(l)[1];
    if (!['clinicSettings', 'whatsappSettings', 'pilatesSettings', 'permissions'].includes(chave)) continue;
    let valor; try { valor = JSON.parse(bruto); } catch { console.log(`Configuracoes: "${chave}" não é JSON válido, ignorada`); continue; }
    console.log(`Configuracoes: ${chave}`);
    if (GRAVAR) {
      const { error } = await sb.from('app_config').upsert({ chave, valor }, { onConflict: 'chave' });
      if (error) console.log('   ✗ ' + error.message);
    }
  }
}

const ignoradas = Object.keys(porAba).filter(a => !ABAS[a] && a !== 'Configuracoes');
if (ignoradas.length) console.log('\nArquivos sem tabela correspondente (ignorados): ' + ignoradas.join(', '));

if (senhas.length) {
  const arq = join(raiz, `senhas-temporarias-${new Date().toISOString().slice(0, 10)}.csv`);
  writeFileSync(arq, 'nome,cpf,senha_temporaria\n' + senhas.map(s => s.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n') + '\n', { mode: 0o600 });
  console.log(`\nSenhas temporárias em ${arq}\nEntregue a cada funcionário e APAGUE este arquivo.`);
}
console.log('\nPronto.');
