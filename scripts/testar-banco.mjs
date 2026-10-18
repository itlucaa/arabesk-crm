// Testa a migração do banco num Postgres em WebAssembly (PGlite), sem
// Docker. Simula o mínimo do Supabase (papéis, auth.uid(), storage,
// publicação do Realtime) e confere as regras de segurança que o
// navegador não pode garantir sozinho.
//
//   npm run test:banco
import { bancoComMigracoes, criarEquipe, executor, contador, U } from './_pglite.mjs';

const { confere, ...placar } = contador();
const db = await bancoComMigracoes();
await criarEquipe(db);
const { tenta } = executor(db);

console.log('\n— Acesso básico');
confere((await tenta('anon', 'select * from public.clients')).ok === false, 'anon não lê clientes');
confere((await tenta('anon', 'select public.estado_inicial() as e')).rows?.[0]?.e?.temFuncionarios === true,
  'anon consulta estado_inicial');
confere((await tenta('estranho', 'select * from public.staff')).rows?.length === 0,
  'usuário autenticado sem cadastro de funcionário não vê nada');
confere((await tenta('inat', 'select * from public.staff')).rows?.length === 0, 'funcionário inativo não vê nada');
confere((await tenta('recep', 'select * from public.staff')).rows?.length === 5, 'recepção lê a lista de funcionários');

console.log('\n— Escalada de privilégio');
let r = await tenta('recep', `update public.staff set role = 'Administrador' where id = 's-recep'`);
confere(!r.ok, 'recepção não consegue virar administradora', r);
r = await tenta('recep', `insert into public.staff (id,cpf,role,data) values ('x','99999999999','Administrador','{}')`);
confere(!r.ok, 'recepção não insere funcionário direto');
r = await tenta('recep', `select public.salvar_config('permissions', '{"Recepção":{"configuracoes":["ver","editar"]}}')`);
confere(!r.ok, 'recepção não altera matriz de permissões');
r = await tenta('admin', `select public.salvar_config('permissions', '{"Recepção":{"salas":["ver","criar"]}}')`);
confere(r.ok, 'admin altera matriz de permissões', r);
r = await tenta('recep', `insert into public.rooms (id,data) values ('sala-x','{"name":"Sala X"}')`);
confere(r.ok, 'matriz personalizada libera recepção a criar sala', r);
r = await tenta('recep', `insert into public.clients (id,data) values ('c-por-padrao','{"name":"Padrão"}')`);
confere(r.ok, 'tela ausente da matriz salva cai no padrão do perfil', r);
await tenta('admin', `select public.salvar_config('permissions', '{}')`);

console.log('\n— Permissões por tela');
r = await tenta('recep', `insert into public.clients (id,data) values ('c1','{"name":"Maria"}'),('c2','{"name":"João"}')`);
confere(r.ok, 'recepção cria clientes', r);
r = await tenta('prof', `insert into public.clients (id,data) values ('c3','{"name":"X"}')`);
confere(!r.ok, 'profissional não cria cliente');
r = await tenta('prof', `update public.clients set data = data || '{"name":"Y"}' where id='c1'`);
confere(r.ok && r.n === 0, 'update sem permissão não altera nada (RLS)', r);
r = await tenta('fin', `insert into public.ledger (id,data) values ('l1','{"value":100,"type":"entrada","date":"2026-10-01"}')`);
confere(r.ok, 'financeiro lança no caixa', r);
confere((await tenta('recep', 'select * from public.ledger')).rows?.length === 0, 'recepção não lê o financeiro');
confere((await tenta('prof', 'select * from public.client_assessments')).ok, 'profissional lê avaliação (Clientes:ver)');
r = await tenta('fin', `insert into public.client_assessments (id,data) values ('a1','{"clientId":"c1"}')`);
confere(!r.ok, 'financeiro não grava avaliação clínica');
r = await tenta('recep', `insert into public.client_assessments (id,data) values ('a1','{"clientId":"c1","id":"lixo"}')`);
confere(r.ok, 'recepção grava avaliação', r);
confere((await db.query(`select data ? 'id' as tem from public.client_assessments where id='a1'`)).rows[0].tem === false,
  'campo "id" dentro do JSON é removido');

console.log('\n— Agenda');
await db.exec(`
  insert into public.rooms (id,data) values ('r1','{"name":"Sala 1"}'),('r2','{"name":"Sala 2"}');
  insert into public.services (id,data) values ('sv1','{"name":"Fisio","type":"servico","duration":60,"price":120}');
`);
const ag = (id, extra) => JSON.stringify({ date: '2026-10-20', start: '08:00', duration: 60, clientId: 'c1',
  staffId: 's-prof', roomId: 'r1', serviceId: 'sv1', status: 'agendado', ...extra });
r = await tenta('recep', `insert into public.appointments (id,data) values ('ag1',$1)`, [ag('ag1')]);
confere(r.ok, 'recepção marca atendimento', r);
r = await tenta('recep', `insert into public.appointments (id,data) values ('ag2',$1)`, [ag('ag2', { start: '08:30', clientId: 'c2', roomId: 'r2' })]);
confere(!r.ok && /Profissional indispon/.test(r.erro), 'bloqueia profissional em dois horários', r.erro);
r = await tenta('recep', `insert into public.appointments (id,data) values ('ag3',$1)`, [ag('ag3', { start: '08:30', staffId: 's-admin', clientId: 'c2' })]);
confere(!r.ok && /Sala indispon/.test(r.erro), 'bloqueia sala em uso', r.erro);
r = await tenta('recep', `insert into public.appointments (id,data) values ('ag4',$1)`, [ag('ag4', { start: '09:00', clientId: 'c2' })]);
confere(r.ok, 'horário encostado (09:00) é permitido', r);
r = await tenta('recep', `insert into public.appointments (id,data) values ('ag5',$1)`, [ag('ag5', { start: '08:30', status: 'cancelado' })]);
confere(r.ok, 'cancelado não ocupa recurso', r);
r = await tenta('recep', `update public.appointments set data = data || '{"reminderSent":true}' where id='ag1'`);
confere(r.ok && r.n === 1, 'atualizar campo não relacionado ao horário não revalida', r);
r = await tenta('prof', `update public.appointments set data = data || '{"status":"concluido"}' where id='ag1'`);
confere(r.ok && r.n === 1, 'profissional conclui atendimento', r);
r = await tenta('prof', `insert into public.appointments (id,data) values ('ag6',$1)`, [ag('ag6', { date: '2026-10-21' })]);
confere(!r.ok, 'profissional não cria agendamento (sem "criar" em calendario)');
r = await db.transaction(async tx => {
  await tx.exec(`set local role service_role; select set_config('request.jwt.claim.role','service_role',true);`);
  return tx.query(`insert into public.appointments (id,data) values ('legado',$1)`, [ag('legado', { start: '08:15' })]);
}).then(() => ({ ok: true }), e => ({ ok: false, erro: e.message }));
confere(r.ok, 'importação com chave secreta aceita sobreposição legada', r);
r = await tenta('recep', `update public.appointments set data = data || '{"start":"08:20"}' where id='legado'`);
confere(!r.ok && /indispon/.test(r.erro), 'mas editar esse registro pelo navegador revalida', r.erro);
r = await tenta('recep', `insert into public.appointments (id,data) values ('ag7',$1)`, [ag('ag7', { start: 'xx' })]);
confere(!r.ok && /inválido/.test(r.erro), 'rejeita horário inválido', r.erro);

console.log('\n— Pilates: check-in e saldo');
await tenta('recep', `insert into public.student_plans (id,data) values ('p1','{"clientId":"c1","aulasContratadas":10,"aulasUtilizadas":99}')`);
confere((await db.query(`select data->'aulasUtilizadas' as u from public.student_plans where id='p1'`)).rows[0].u === 0,
  'saldo inicial é recalculado (ignora valor enviado)');
const ck = (extra) => JSON.stringify({ clientId: 'c1', planoAlunoId: 'p1', data: '2026-10-20', hora: '08:00', situacao: 'presente', ...extra });
r = await tenta('recep', `select public.registrar_checkin($1) as r`, [ck()]);
confere(r.ok && r.rows[0].r.sucesso && r.rows[0].r.plano.aulasUtilizadas === 1, 'presença desconta 1 aula', r);
r = await tenta('recep', `select public.registrar_checkin($1) as r`, [ck()]);
confere(r.ok && r.rows[0].r.sucesso === false, 'check-in duplicado é recusado', r);
r = await tenta('recep', `select public.registrar_checkin($1) as r`, [ck({ hora: '10:00', situacao: 'falta_justificada' })]);
confere(r.ok && r.rows[0].r.checkin.consumiuAula === false && r.rows[0].r.plano.aulasUtilizadas === 1,
  'falta justificada não desconta (padrão)', r);
r = await tenta('prof', `select public.registrar_checkin($1) as r`, [ck({ hora: '11:00' })]);
confere(!r.ok, 'profissional sem "criar" em pilates não registra check-in');
r = await tenta('recep', `insert into public.checkins (id,data) values ('falso','{"planoAlunoId":"p1","consumiuAula":true}')`);
confere(!r.ok, 'check-in não entra direto na tabela');
r = await tenta('recep', `update public.student_plans set data = data || '{"aulasUtilizadas":0,"nomePlano":"2x"}' where id='p1'`);
confere((await db.query(`select data->'aulasUtilizadas' as u from public.student_plans where id='p1'`)).rows[0].u === 1,
  'editar o plano com saldo velho não apaga aulas consumidas');
await db.exec(`delete from public.checkins where data->>'situacao' = 'presente'`);
confere((await db.query(`select data->'aulasUtilizadas' as u from public.student_plans where id='p1'`)).rows[0].u === 0,
  'remover check-in devolve a aula');
confere((await db.query(`select count(*)::int as n from public.timeline where data->>'tipo'='aula_pilates'`)).rows[0].n === 2,
  'check-in gera evento na linha do tempo');

console.log('\n— Configurações');
r = await tenta('recep', `select public.salvar_config('clinicSettings', '{"buffer":10}')`);
confere(!r.ok, 'recepção não altera regras da clínica');
r = await tenta('admin', `select public.salvar_config('clinicSettings', '{"buffer":15,"blockStaff":true}')`);
confere(r.ok, 'admin altera regras da clínica', r);
r = await tenta('recep', `insert into public.appointments (id,data) values ('ag8',$1)`, [ag('ag8', { start: '10:10', clientId: 'c2', roomId: 'r2' })]);
confere(!r.ok && /Profissional/.test(r.erro), 'intervalo mínimo (buffer) é respeitado no servidor', r.erro);

console.log('\n— Anexos (storage)');
r = await tenta('recep', `insert into storage.objects (bucket_id,name) values ('anexos','c1/abc-foto.jpg')`);
confere(r.ok, 'recepção anexa arquivo de cliente existente', r);
r = await tenta('recep', `insert into storage.objects (bucket_id,name) values ('anexos','naoexiste/abc.jpg')`);
confere(!r.ok, 'não anexa em pasta de cliente inexistente');
r = await tenta('fin', `select * from storage.objects where bucket_id='anexos'`);
confere(r.ok && r.rows.length === 1, 'financeiro com Clientes:ver vê anexos', r);

console.log('\n— Primeiro administrador');
r = await tenta('admin', `select public.registrar_primeiro_admin('${U.estranho}','novo','66666666666','{}')`);
confere(!r.ok, 'usuário comum não chama registrar_primeiro_admin');

console.log('\n— Auditoria');
const aud = (await db.query(`select count(*)::int as n from app.audit_log where tabela='appointments'`)).rows[0].n;
confere(aud >= 3, 'alterações ficam registradas na auditoria', aud);
r = await tenta('admin', 'select * from app.audit_log');
confere(!r.ok, 'auditoria não é acessível pela API');

const { ok, falhas } = placar.resultado();
console.log(`\n${ok} ok, ${falhas} falha(s)`);
process.exit(falhas ? 1 : 0);
