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

console.log('\n— Fotos de perfil (storage e cadastro)');
const F1 = '0b6f9a3e-1c2d-4e5f-8a9b-0c1d2e3f4a5b', F2 = '1c7a8b9c-2d3e-4f50-9a1b-2c3d4e5f6a7b';
const foto = (pasta, id, arq = F1 + '.webp') => `insert into storage.objects (bucket_id,name) values ('fotos','${pasta}/${id}/${arq}')`;
r = await tenta('recep', foto('clientes', 'c1'));
confere(r.ok, 'recepção envia foto de cliente existente', r);
confere(!(await tenta('recep', foto('clientes', 'naoexiste'))).ok, 'não envia foto para cliente inexistente');
confere(!(await tenta('recep', foto('clientes', 'c1', 'foto.png'))).ok, 'nome de arquivo fora do padrão (uuid.webp/jpg) é recusado');
confere(!(await tenta('prof', foto('clientes', 'c1', F2 + '.webp'))).ok, 'profissional (Clientes só ver) não envia foto');
confere(!(await tenta('recep', foto('funcionarios', 's-prof'))).ok, 'recepção sem Funcionários não envia foto de funcionário');
confere((await tenta('admin', foto('funcionarios', 's-prof'))).ok, 'admin envia foto de funcionário');
confere((await tenta('fin', `select name from storage.objects where bucket_id='fotos'`)).rows?.length === 2, 'financeiro (Clientes: ver) vê as fotos');
confere((await tenta('estranho', `select name from storage.objects where bucket_id='fotos'`)).rows?.length === 0, 'usuário sem cadastro não vê fotos');
await tenta('admin', `select public.salvar_config('permissions', '{"Recepção":{"funcionarios":["ver","editar"]}}')`);
confere((await tenta('recep', foto('funcionarios', 's-prof', F2 + '.jpg'))).ok, 'com Funcionários: editar, recepção envia foto de profissional');
confere(!(await tenta('recep', foto('funcionarios', 's-admin'))).ok, 'mas foto de administrador só o administrador envia');
await tenta('admin', `select public.salvar_config('permissions', '{}')`);
r = await tenta('recep', `update public.clients set data = data || '{"foto":"clientes/c2/${F1}.webp"}' where id='c1'`);
confere(!r.ok && /não pertence/.test(r.erro), 'ficha não aceita foto da pasta de outro cliente', r.erro);
r = await tenta('recep', `update public.clients set data = data || '{"foto":"clientes/c1/${F1}.webp"}' where id='c1'`);
confere(r.ok && r.n === 1, 'ficha grava o caminho da própria foto', r);
r = await tenta('servico', `update public.staff set data = data || '{"foto":"funcionarios/s-recep/${F1}.webp"}' where id='s-prof'`);
confere(!r.ok, 'nem a chave secreta grava foto de outro funcionário');
r = await tenta('recep', `update public.clients set data = data || '{"status":"pausado"}' where id='c1'`);
confere(!r.ok && /Situação/.test(r.erro), 'situação do cliente só aceita ativo/inativo', r.erro);
r = await tenta('prof', `delete from storage.objects where bucket_id='fotos' and name like 'clientes/c1/%' returning name`);
confere(r.ok && r.rows.length === 0, 'profissional não apaga foto de cliente');
r = await tenta('recep', `delete from storage.objects where bucket_id='fotos' and name like 'clientes/c1/%' returning name`);
confere(r.ok && r.rows.length === 1, 'recepção apaga foto de cliente', r);

console.log('\n— Listagem de clientes (paginada no banco)');
const hojeClinica = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const [aH, mH, dH] = hojeClinica.split('-');
const anoNasc = Number(aH) - 28;
const outroMes = String(Number(mH) % 12 + 1).padStart(2, '0');
const outroDia = dH === '01' ? '02' : '01';
const novos = [
  ['lc01', { name: 'Ana Lima', birth: `1990-${outroMes}-15` }],
  ['lc02', { name: 'Conceição Araújo', cpf: '123.456.789-09', phone: '(86) 98888-7777' }],
  ['lc03', { name: 'Bruno Hoje', birth: `${anoNasc}-${mH}-${dH}`, phone: '(86) 99999-0000' }],
  ['lc04', { name: 'Carla Inativa', birth: `${dH}/${mH}/${anoNasc}`, status: 'inativo', phone: '86999990001' }],
  ['lc05', { name: 'Davi Mês', birth: `1999-${mH}-${outroDia}` }]
];
for (let i = 6; i <= 23; i++) novos.push(['lc' + String(i).padStart(2, '0'), { name: 'Pessoa ' + String(i).padStart(2, '0'), status: i % 6 === 0 ? 'inativo' : 'ativo' }]);
for (const [id, data] of novos) await db.query(`insert into public.clients (id, data) values ($1, $2)`, [id, JSON.stringify(data)]);
await db.query(`insert into public.student_plans (id, data) values ('pl-lc01', '{"clientId":"lc01","nomePlano":"2x semana","dataInicio":"2026-01-01"}'),
  ('pl-lc02', '{"clientId":"lc02","nomePlano":"Antigo","status":"cancelado"}')`);
const lista = async (f, quem = 'recep') => (await tenta(quem, `select public.listar_clientes($1) as r`, [JSON.stringify(f)])).rows?.[0]?.r;
let L = await lista({});
confere(L.total === 26 && L.totalGeral === 26 && L.itens.length === 10 && L.porPagina === 10 && L.pagina === 1, '10 por página, com o total encontrado', { total: L.total, n: L.itens.length });
confere(L.itens[0].nome === 'Ana Lima' && L.itens[3].nome === 'Conceição Araújo', 'ordem alfabética ignorando acentos', L.itens.slice(0, 4).map(i => i.nome));
confere(!('cpf' in L.itens[0]) && 'telefone' in L.itens[0] && 'foto' in L.itens[0], 'a listagem não devolve CPF (só o necessário para a tela)');
L = await lista({ pagina: 3 });
confere(L.pagina === 3 && L.itens.length === 6, 'página 3 com os 6 restantes');
L = await lista({ pagina: 99 });
confere(L.pagina === 3, 'página além do fim volta à última');
L = await lista({ porPagina: 500 });
confere(L.itens.length === 26 && L.porPagina === 50, 'tamanho de página limitado a 50');
confere((await lista({ situacao: 'ativos' })).total === 22 && (await lista({ situacao: 'inativos' })).total === 4, 'filtro de situação (sem o campo = ativo)');
L = await lista({ busca: 'conceicao' });
confere(L.total === 1 && L.itens[0].id === 'lc02', 'busca por nome parcial, sem acento', L.total);
confere((await lista({ busca: '12345678909' })).itens?.[0]?.id === 'lc02', 'busca por CPF (só dígitos)');
confere((await lista({ busca: '98888' })).itens?.[0]?.id === 'lc02', 'busca por telefone');
L = await lista({ plano: '2x semana' });
confere(L.total === 1 && L.itens[0].plano === '2x semana', 'filtro por plano ativo');
confere((await lista({ plano: '__sem_plano__' })).total === 24, 'filtro "sem plano ativo" (plano cancelado não conta)');
confere(JSON.stringify((await lista({})).planos) === JSON.stringify(['2x', '2x semana']), 'lista de planos ativos para o filtro', (await lista({})).planos);
confere((await lista({ aniversario: 'hoje' })).total === 2 && (await lista({ aniversario: 'hoje', situacao: 'ativos' })).total === 1,
  'filtro de aniversariantes de hoje combinado com situação (inclui data DD/MM/AAAA)');
confere((await lista({ aniversario: 'mes' })).total === 3, 'filtro de aniversariantes do mês');
confere(!(await tenta('anon', `select public.listar_clientes('{}')`)).ok, 'anon não lista clientes');
confere(!(await tenta('estranho', `select public.listar_clientes('{}')`)).ok, 'usuário sem cadastro não lista clientes');
confere(!(await tenta('recep', `select public.listar_clientes('{"situacao":"x"}')`)).ok, 'filtro inválido é recusado');

console.log('\n— Aniversariantes');
const q1 = async (sql) => Object.values((await db.query(sql)).rows[0])[0];
const dt = v => v instanceof Date ? v.toISOString().slice(0, 10) : v;
confere(dt(await q1(`select app.aniversario_em('2000-02-29', 2027, '28fev')`)) === '2027-02-28', '29/02 em ano comum: regra 28/02');
confere(dt(await q1(`select app.aniversario_em('2000-02-29', 2027, '1mar')`)) === '2027-03-01', '29/02 em ano comum: regra 01/03');
confere(await q1(`select app.aniversario_em('2000-02-29', 2027, 'somente29')`) === null, '29/02 em ano comum: regra "só bissexto"');
confere(dt(await q1(`select app.aniversario_em('2000-02-29', 2028, '28fev')`)) === '2028-02-29', '29/02 em ano bissexto é 29/02');
confere(dt(await q1(`select app.data_nascimento('18/10/1990')`)) === '1990-10-18' && await q1(`select app.data_nascimento('1990-02-30')`) === null
  && await q1(`select app.data_nascimento('lixo')`) === null, 'data de nascimento: dois formatos aceitos, inválida vira nula');
await db.query(`update public.staff set data = data || $1 where id = 's-prof'`, [JSON.stringify({ birth: `${anoNasc}-${mH}-${dH}`, phone: '(86) 97777-0000' })]);
const aniv = async (quem, escopo) => (await tenta(quem, `select public.aniversariantes($1) as r`, [escopo])).rows?.[0]?.r;
let A = await aniv('recep', 'dia');
const ids = a => a.itens.map(i => i.tipo + ':' + i.id).sort().join(',');
confere(ids(A) === 'cliente:lc03,funcionario:s-prof', 'do dia: cliente ativo e funcionário ativo (inativo fica de fora)', ids(A));
const pf = A.itens.find(i => i.tipo === 'funcionario'), pc = A.itens.find(i => i.tipo === 'cliente');
confere(pc.telefone === '(86) 99999-0000' && pf.telefone === null && pf.podeVerTelefone === false,
  'telefone do funcionário só para quem vê Funcionários');
confere((await aniv('admin', 'dia')).itens.find(i => i.tipo === 'funcionario').telefone === '(86) 97777-0000', 'administrador vê o telefone do funcionário');
confere(pc.idade === null && pc.hoje === true && !('birth' in pc), 'idade oculta por padrão e ano de nascimento não sai');
A = await aniv('recep', 'mes');
confere(ids(A) === 'cliente:lc03,cliente:lc05' && A.itens.every(i => i.tipo === 'cliente'), 'do mês: só clientes ativos do mês corrente', ids(A));
confere(A.itens[0].dia <= A.itens[1].dia, 'do mês: em ordem de dia');
confere(!(await tenta('anon', `select public.aniversariantes('dia')`)).ok && !(await tenta('estranho', `select public.aniversariantes('dia')`)).ok,
  'anon e usuário sem cadastro não consultam aniversariantes');

r = await tenta('recep', `select public.salvar_config('birthdaySettings', $1)`, [JSON.stringify({ popupAtivo: false })]);
confere(!r.ok && /administrador/.test(r.erro), 'só o administrador altera as configurações de aniversariantes');
const cfgBase = (await db.query(`select app.config_aniversario_padrao() as c`)).rows[0].c;
const salvarCfg = (extra) => tenta('admin', `select public.salvar_config('birthdaySettings', $1)`, [JSON.stringify({ ...cfgBase, ...extra })]);
confere(!(await salvarCfg({ outra: 1 })).ok, 'opção desconhecida é recusada');
confere(!(await salvarCfg({ regra29Fev: '30fev' })).ok, 'regra de 29/02 inválida é recusada');
confere(!(await salvarCfg({ mensagem: '   ' })).ok && !(await salvarCfg({ mensagem: 'x'.repeat(1001) })).ok, 'mensagem vazia ou longa demais é recusada');
confere(!(await salvarCfg({ mostrarIdade: 'sim' })).ok, 'opção precisa ser booleana');
r = await salvarCfg({ incluirInativos: true, mostrarIdade: true, incluirFuncionarios: false });
confere(r.ok, 'administrador grava as configurações', r);
A = await aniv('recep', 'dia');
confere(ids(A) === 'cliente:lc03,cliente:lc04' && A.itens[0].idade === 28, 'configuração: inclui inativos, tira funcionários, mostra idade', A.itens);
await salvarCfg({ secaoMesAtiva: false });
confere((await aniv('recep', 'mes')).ativo === false, 'seção do mês desligada');
await salvarCfg({});

console.log('\n— Pop-up do dia e felicitações');
const popup = async quem => (await tenta(quem, `select public.popup_aniversariantes() as r`)).rows?.[0]?.r;
let P = await popup('recep');
confere(P.mostrar === true && P.itens.length === 2, 'primeira entrada do dia mostra o pop-up', P);
P = await popup('recep');
confere(P.mostrar === false && P.motivo === 'ja_exibido', 'segunda entrada no mesmo dia não mostra');
confere((await popup('admin')).mostrar === true, 'outro usuário vê o seu próprio pop-up');
confere(!(await tenta('recep', `select * from public.birthday_popup_views`)).ok && !(await tenta('recep', `insert into public.birthday_popup_views values ('s-recep', current_date)`)).ok,
  'controle do pop-up não é acessível direto pela API');
await salvarCfg({ popupAtivo: false });
confere((await popup('prof')).motivo === 'desativado', 'pop-up desligado nas configurações');
await salvarCfg({});
r = await tenta('recep', `select public.registrar_felicitacao('cliente','lc03')`);
await tenta('recep', `select public.registrar_felicitacao('cliente','lc03')`);
confere(r.ok, 'clique em "Enviar felicitações" é registrado', r);
confere((await db.query(`select count(*)::int n from public.birthday_greetings where pessoa_id='lc03'`)).rows[0].n === 2
  && (await db.query(`select count(*)::int n from public.timeline where data->>'clientId'='lc03' and data->>'tipo'='aniversario'`)).rows[0].n === 1,
  'cada clique fica no histórico; a linha do tempo do cliente recebe um evento por dia');
confere((await tenta('recep', `select * from public.birthday_greetings`)).rows?.length === 0 && (await tenta('admin', `select * from public.birthday_greetings`)).rows?.length === 2,
  'histórico de felicitações: só o administrador consulta');
confere(!(await tenta('recep', `insert into public.birthday_greetings (pessoa_tipo,pessoa_id,dia) values ('cliente','lc03',current_date)`)).ok,
  'histórico não aceita inclusão direta');
confere(!(await tenta('recep', `select public.registrar_felicitacao('cliente','naoexiste')`)).ok
  && !(await tenta('recep', `select public.registrar_felicitacao('outro','lc03')`)).ok, 'cadastro inexistente ou tipo inválido é recusado');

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
