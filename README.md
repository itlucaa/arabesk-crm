# Arabesk CRM — Supabase + Netlify

CRM da clínica (agenda, clientes, Pilates, financeiro, funil e equipe), migrado do
Google Sheets/Apps Script para **Supabase** (banco Postgres + login) com hospedagem
no **Netlify**.

## Estrutura

```
public/                 site estático publicado no Netlify
  index.html            marcação
  css/app.css           estilos (os mesmos do sistema original)
  js/dados.js           camada de dados: login, leitura, gravação, tempo real, anexos
  js/app.js             telas e regras de interface
  js/fotos.js           fotos de perfil: avatar, recorte, compressão e envio
  js/aniversariantes.js pop-up do dia, seção do mês e configurações
  js/portal-aluno.js    acesso do aluno (código de ativação) e Configurações > Portal do Aluno
aluno/                  Portal do Aluno "Arabesk | Meu Pilates" (segundo site no Netlify)
  netlify.toml          build e funções do portal (Base directory = aluno)
  package.json          build do portal (instala as dependências da raiz e gera env.js)
  public/               app (index.html, css/aluno.css, js/portal.js, sw.js, manifesto, ícones)
  functions/            aluno-ativar (primeiro acesso/nova senha) e aluno-conta (contato, contrato)
  img/logo.png          logo (ver "Logo" abaixo)
netlify/functions/      funções do servidor (únicas que usam a chave secreta)
  primeiro-acesso.mjs   cria o 1º administrador (só com o banco vazio)
  funcionarios.mjs      criar/editar/desativar/excluir funcionário e senha
  acesso-aluno.mjs      suspender/redefinir o acesso do aluno ao app
supabase/migrations/    esquema do banco, regras de segurança (RLS) e funções
scripts/                build, servidor local, testes e importação da planilha
```

## O que mudou em segurança e estabilidade

| Antes (Sheets) | Agora (Supabase) |
|---|---|
| Senha com hash feito no navegador; token fixo no HTML | Login do Supabase Auth (bcrypt, limite de tentativas, sessão renovada) |
| Permissões só escondiam botões | Permissões aplicadas **no banco** (RLS), com a mesma matriz da tela |
| Qualquer um com o token podia regravar funcionários | Funcionários só pelas funções do servidor; ninguém se promove a admin |
| Prontuário copiado no `localStorage` | Nada de dado clínico no navegador; cache antigo é apagado na abertura |
| Duas recepcionistas podiam marcar o mesmo horário | Conflito de agenda checado também no banco, com trava por dia |
| Saldo de aulas era um contador editável | Saldo calculado pelo banco a partir dos check-ins |
| Leitura limitada sem aviso | Leitura paginada (sem perder registros acima de 1000) |
| Sem histórico de alterações | Auditoria de toda inclusão/alteração/exclusão (`app.audit_log`) |
| Anexos com link aberto no Drive | Bucket privado com link assinado que expira em 2 minutos |
| Outras estações só viam mudanças ao recarregar | Atualização em tempo real entre estações |
| Sem cabeçalhos de segurança | CSP, `X-Frame-Options`, HSTS, `Referrer-Policy` |

Correções de bugs que vieram junto: visão **Dia** do calendário quebrava; filtros de
contas do Financeiro também trocavam o modo da agenda; o botão de mostrar senha não
funcionava (alternava duas vezes); o campo de senha do funcionário aceitava só 6–12
caracteres enquanto a regra exigia 8+; valores vindos da planilha como texto eram
somados como texto; o vínculo do funcionário não era salvo; o check-in duplicava o
evento da linha do tempo; vários campos vindos do banco entravam no HTML sem escape.

## Configuração (uma vez)

### 1. Supabase
1. **SQL Editor** → cole e rode `supabase/migrations/20261016000000_esquema_inicial.sql`.
2. **Authentication → Sign In / Providers**: desligue **"Allow new users to sign up"**.
   (Mesmo ligado ninguém acessa dados sem cadastro de funcionário, mas não há motivo
   para deixar aberto.)
3. **Authentication → Policies/Passwords**: senha mínima 8 caracteres.

### 2. Variáveis de ambiente
Copie `.env.example` para `.env` (uso local) e cadastre as mesmas no Netlify
(**Site configuration → Environment variables**):

| Variável | Onde é usada |
|---|---|
| `SUPABASE_URL` | navegador e funções |
| `SUPABASE_PUBLISHABLE_KEY` | navegador (pública; quem protege os dados é o RLS) |
| `SUPABASE_SECRET_KEY` | **somente** funções do servidor — nunca no front-end |
| `LOGIN_EMAIL_DOMAIN` | domínio fictício que transforma CPF em login (`cpf@dominio`) |

O build se recusa a publicar se a chave secreta for colocada no lugar da pública.

### 3. Netlify
Conecte o repositório. O `netlify.toml` já define build (`npm run build`), pasta
publicada (`public`) e funções (`netlify/functions`).

### 4. Logo
O logo do sistema antigo estava embutido no HTML em base64. Para extraí-lo:
```bash
npm run extrair-logo -- arabesk-crm-google-sheets.html
```

## Rodar localmente

```bash
npm install
npm run dev          # http://localhost:8888 (site + funções, mesmos cabeçalhos do Netlify)
```

## Testes

```bash
npm test               # banco (PGlite, sem Docker) + contratos + interface (jsdom, Supabase simulado)
npm run test:contratos # só o módulo de contratos (regras, leitor de DOCX, políticas e modelos)
npm run test:supabase  # contra o projeto real; cria e apaga dados "teste-e2e"
```

## Migrar os dados da planilha

1. No Google Sheets, baixe cada aba como CSV e salve em `exportacao-planilha/`
   com o nome da aba (`Clientes.csv`, `Agendamentos.csv`, …).
2. `npm run importar` — simulação, mostra o que seria importado.
3. `npm run importar -- --gravar` — grava (pode repetir sem duplicar).

As senhas antigas não são reaproveitadas: cada funcionário recebe uma senha
temporária em `senhas-temporarias-AAAA-MM-DD.csv`. Entregue e **apague o arquivo**.

## Contratos — etapa 1: políticas e modelos

Configurações ganhou dois cartões: **Contratos e Multas** (multas, prazos e regras de
falta versionados) e **Modelos de contrato** (o DOCX aprovado, versionado). A emissão de
contratos (Nova contratação, PDF, aceite) é a etapa 2.

### Implantação
1. **SQL Editor** → rode `supabase/migrations/20261018000000_contratos_politicas.sql`.
   Só acrescenta tabelas, funções e o bucket privado `contratos`. Para desfazer:
   `supabase/rollback/20261018000000_contratos_politicas.down.sql` (leia o aviso no topo).
   Em seguida, rode `supabase/migrations/20261019000000_contratos_opcoes.sql` (opções da
   contratação; desfazer: `supabase/rollback/20261019000000_contratos_opcoes.down.sql`).
2. Faça o deploy do site (a função nova é `/api/modelos-contrato`).
3. Nenhuma variável de ambiente nova. A função de modelos age como o usuário logado e
   não usa `SUPABASE_SECRET_KEY`.

### Fluxo
1. A migração cria a política inicial como **rascunho pendente de validação**, com os
   números lidos do contrato aprovado (20% de multa, teto de uma mensalidade, 2% + 1% a.m.,
   7 dias, 4 h, 2 remarcações, 30 dias, 10 min, 2 alunos, 10 dias úteis).
2. O advogado revisa. O administrador publica, registrando nome, OAB, data e referência
   da aprovação, e escolhe a vigência (hoje ou futura, nunca passada).
3. O administrador envia o DOCX aprovado em Modelos de contrato. O banco confere os
   tokens, localiza os números das cláusulas e bloqueia a publicação se houver token
   desconhecido, cláusula não localizada ou nota interna no texto.
4. Política nova vale só para contratos novos. Se o modelo publicado tiver um número
   escrito diferente da política (ex.: "20%" no texto e 15% na política), a emissão fica
   bloqueada até sair um modelo compatível.

### Opções da contratação (só o Administrador altera)
No cartão Contratos e Multas, gravadas em `app_config` (chave `contractSettings`) e
validadas pelo banco:

| Opção | Valor inicial |
|---|---|
| Assinatura manuscrita após a impressão | ligada (única modalidade; não pode ser desligada) |
| Exigir a via assinada digitalizada para concluir | ligada |
| Gerar as parcelas em Contas a Receber, mês a mês | ligada |
| Enviar cópia ao aluno | desligada |

`npm run parametrizar-modelo -- modelos/Contrato_Pilates_Arabesk_Revisado.docx` gera
`modelos/Contrato_Pilates_Arabesk_v2_PROPOSTA.docx`, com os números trocados por tokens,
para revisão jurídica. A lista de mudanças sai no terminal.

### Tabelas
| Tabela | Conteúdo |
|---|---|
| `contract_policies` | Versão, estado (rascunho/publicada/arquivada; "agendada" e "vigente" são calculados), vigência, `config` validada pelo catálogo, aprovação jurídica. Imutável depois de publicada (gatilho). |
| `contract_policy_audit` | Quem criou, editou, publicou, arquivou ou excluiu, com valores antes/depois e justificativa. Só aceita inclusão. |
| `contract_templates` | DOCX: nome, SHA-256, caminho no bucket, corpo estruturado, tokens, análise e aprovação jurídica. O conteúdo nunca muda. |

O catálogo de parâmetros (rótulo, unidade, faixa, cláusula, token) fica em
`app.catalogo_politica()`. É a única fonte: a tela, os scripts e os testes leem dele.

### Permissões
| Perfil | Contratos e Multas | Modelos |
|---|---|---|
| Administrador | cria, edita, **publica**, arquiva | envia, **publica**, arquiva |
| Recepção, Financeiro | só leitura | só leitura |
| Profissional de Saúde | sem acesso | sem acesso |

As telas novas `contratos` e `politicas` aparecem na matriz de permissões. Dar
`politicas: editar` a um perfil libera criar e editar rascunhos; publicar continua
exclusivo do Administrador.

## Contratos — etapa 2: Nova contratação, PDF e assinatura

### Implantação
1. **SQL Editor** → rode `supabase/migrations/20261020000000_contratos_emissao.sql` (depois das
   duas migrações da etapa 1). Desfazer: `supabase/rollback/20261020000000_contratos_emissao.down.sql`.
2. Deploy. A função `/api/contratos` usa `SUPABASE_SECRET_KEY` (grava contratos e PDFs).
   Nenhuma variável nova. O `netlify.toml` já leva as fontes do contrato
   (`netlify/functions/_lib/fontes`, Carlito, licença OFL) e o pacote `pdfkit`.
3. Para testar localmente a emissão, a `SUPABASE_SECRET_KEY` precisa estar no `.env`.

### Fluxo
1. **Contratos → Nova contratação**, **ficha do aluno → 📄 Nova contratação** ou
   **Pilates → Contratar plano**.
2. **Aluno**: busca por nome, telefone ou CPF (CPF e telefone mascarados) ou cadastro
   mínimo, com detecção de duplicidade. CPF igual bloqueia; nome + nascimento ou telefone
   iguais pedem confirmação. Dados que faltam na ficha são completados no formulário e
   gravados só onde a ficha estava vazia. Dados clínicos nunca entram no contrato.
3. **Contratante**: o aluno ou o responsável. Aluno menor exige o responsável.
4. **Plano e horários**: preço da tabela oficial (`pilates_plans`, que só o Financeiro
   altera), turmas com vagas (limite = menor entre a capacidade da turma e o "alunos por
   horário" da política), início, vencimento, parcelas (uma por mês, no máximo) e forma.
   Ajuste de preço só com permissão do Financeiro, com justificativa registrada.
5. **Revisão**: o servidor recalcula tudo e mostra erros e avisos. **Gerar prévia A4** não
   grava nada. **Emitir contrato** grava, numera (`ARB-AAAA-00001`), gera o PDF final e o
   guarda no bucket privado. Uma chave de idempotência impede emissão em duplicidade.
6. **Ficha do contrato**: **Imprimir A4** e **Baixar PDF** (link de 2 minutos; cada acesso
   fica na trilha). Assinatura manuscrita: imprimir, assinar, anexar a via digitalizada
   (PDF/JPG/PNG) e **Confirmar assinatura**. A confirmação ativa numa transação o plano do
   aluno, o vínculo com as turmas (com trava de vagas), as parcelas mês a mês em Contas a
   Receber (sem cobrança automática) e o evento na linha do tempo.
7. Contrato assinado não muda. Correção = **Nova versão**: ao ser assinada, encerra o plano
   antigo e cancela as parcelas futuras em aberto dele. Contrato não assinado pode ser
   cancelado, com motivo. Se a política mudou entre a emissão e a assinatura, a confirmação
   é recusada e é preciso emitir de novo.

`npm run demo-contrato` gera em `modelos/demonstracao/` a prévia e o PDF final de um contrato
**fictício**, com o mesmo código do servidor.

### Tabelas
| Tabela | Conteúdo |
|---|---|
| `contracts` | Número, aluno, estado (gerando → aguardando_assinatura → assinado → substituído; ou cancelado), cópias de partes, termos, política e opções, valores dos tokens, hashes do PDF e do conteúdo, via assinada, assinatura. Conteúdo imutável (gatilho). |
| `contract_events` | Trilha de auditoria: criado, PDF gerado, arquivo acessado, via anexada, assinado, cancelado, substituído. Só inclusão. |
| `contract_files` | Cada arquivo guardado (PDF e vias), com SHA-256 e tamanho. Só inclusão. |

### Hashes
- **Hash do conteúdo**: SHA-256 do modelo mais os valores. É impresso no documento, no lugar
  de `{{documento_sha256}}`.
- **SHA-256 do arquivo PDF**: registrado no banco e na trilha. Um arquivo não pode conter o
  próprio hash.

## Fotos de perfil, aniversariantes e nova listagem de clientes

### Implantação
1. **SQL Editor** → rode `supabase/migrations/20261021000000_fotos_aniversariantes.sql` (depois das
   migrações de contratos). Só acrescenta: bucket privado `fotos`, gatilho de validação da foto,
   configuração `birthdaySettings`, duas tabelas de controle e as funções abaixo. Nenhum cadastro
   muda. Desfazer: `supabase/rollback/20261021000000_fotos_aniversariantes.down.sql` (leia o topo:
   rode antes dos rollbacks de contratos; os arquivos do bucket ficam e são apagados pelo painel).
2. Deploy do site e da função `funcionarios` (ganhou nascimento e foto). Nenhuma variável nova.

### O que mudou na tela
- **Clientes**: busca em destaque (nome, CPF ou telefone, sem acento), filtros de situação, plano e
  aniversário, **10 por página** com Anterior/Próxima, página atual e total. A busca e a paginação
  rodam no banco (`listar_clientes`), sobre todos os registros que o perfil pode ler. Colunas: foto,
  nome, telefone, plano ativo, status e ações. No celular e no tablet, telefone e plano vão para
  baixo do nome.
- **Situação do cadastro** (Ativo/Inativo) na ficha. Cadastro antigo, sem o campo, é ativo.
- **Foto de perfil** na ficha do cliente e no cadastro do funcionário: JPG, PNG ou WebP até 10 MB,
  prévia circular, arrastar/zoom (mouse, toque ou teclado), trocar, remover. O navegador recorta e
  comprime para 512 px (WebP, ou JPEG onde não houver WebP) antes de enviar. Sem foto, iniciais.
  A foto aparece na listagem, na ficha, no check-in, no leitor de QR, no pop-up e na seção do mês.
- **Aniversariantes do mês**, abaixo da listagem: clientes do mês corrente em ordem de dia, com
  destaque para hoje e botão de WhatsApp. Lista própria, independente dos filtros.
- **Pop-up do dia** na primeira entrada de cada usuário no dia (clientes e funcionários). O botão
  🎂 no topo consulta de novo a qualquer momento. Não abre por cima de um formulário aberto.
- **Enviar felicitações 🎂** abre `https://wa.me/<número>?text=<mensagem>` só depois do clique.
  Telefone sem DDI ganha o 55; número inválido desabilita o botão com aviso. O clique fica no
  histórico (e na linha do tempo do cliente) como **acionamento**: o CRM não envia nem confirma
  entrega.
- **Configurações → Aniversariantes** (só Administrador): pop-up liga/desliga, incluir
  funcionários, incluir clientes inativos, seção do mês liga/desliga, mostrar idade (desligado por
  padrão), regra de 29/02 (28/02, 01/03 ou só em ano bissexto) e a mensagem, com prévia.

### Banco
| Objeto | Conteúdo |
|---|---|
| bucket `fotos` | Privado, 2 MB, WebP/JPEG. `clientes/<id>/<uuid>.webp` e `funcionarios/<id>/<uuid>.webp`. Link assinado de 1 hora. |
| `clients.data.foto`, `staff.data.foto` | Só o caminho. Gatilho recusa caminho de outro cadastro. |
| `clients.data.status` | `ativo` ou `inativo` (gatilho recusa outro valor). |
| `staff.data.birth` | Data de nascimento do funcionário (AAAA-MM-DD). |
| `birthday_popup_views` | Usuário × dia em que o pop-up já apareceu. Sem acesso direto pela API. |
| `birthday_greetings` | Cada clique em "Enviar felicitações". Só o Administrador consulta. |
| `listar_clientes(filtros)` | Página de clientes + total + planos, com o RLS de quem chama. Não devolve CPF. |
| `aniversariantes('dia'\|'mes')` | Datas no fuso America/Fortaleza. Sem ano de nascimento; idade só se habilitada. |
| `popup_aniversariantes()` | Devolve a lista só na primeira chamada do dia de cada usuário (reserva atômica). |
| `registrar_felicitacao(tipo, id)` | Registra o acionamento. |

### Permissões
| Ação | Quem |
|---|---|
| Ver fotos de clientes | Quem vê Clientes ou Pilates |
| Enviar/trocar/remover foto de cliente | Clientes: criar ou editar (remover: editar ou excluir) |
| Enviar/trocar/remover foto de funcionário | Funcionários: editar; foto de Administrador só o Administrador |
| Telefone no pop-up | Cliente: quem vê Clientes ou Pilates. Funcionário: quem vê Funcionários |
| Configurações de aniversariantes | Só Administrador (tela e banco) |

## Portal do Aluno — "Arabesk | Meu Pilates" (fase 1)

App instalável (PWA) para o aluno acompanhar plano, aulas, mensalidades e contrato. Mesmo banco
do CRM, sem cadastro duplicado. Design System do CRM (`public/css/app.css`, copiado no build).

### Implantação
1. **SQL Editor** → rode `supabase/migrations/20261022000000_portal_aluno.sql` (depois da
   20261021). Desfazer: `supabase/rollback/20261022000000_portal_aluno.down.sql`.
2. **Segundo site no Netlify**, a partir do mesmo repositório:
   *Add new site → Import an existing project →* `itlucaa/arabesk-crm`. Em
   *Build settings* (ou depois, em *Site configuration → Build & deploy → Build settings →
   Configure*): **Base directory** = `aluno`, com Build command, Publish directory e Functions
   directory **em branco** — o `aluno/netlify.toml` define tudo. Cadastre as **mesmas quatro
   variáveis** do CRM (marque como secreta só a `SUPABASE_SECRET_KEY`).
3. Deploy do CRM também (função `acesso-aluno` reescrita e o cartão Portal do Aluno).
4. Nada a configurar no Supabase Auth: o portal entra com CPF e senha (sem link por e-mail).
5. Domínio: o Netlify dá um endereço `*.netlify.app`; para um domínio próprio
   (ex.: `aluno.seudominio.com.br`), *Domain management → Add a domain* e crie o CNAME indicado.
   HTTPS é automático.

Local: `npm run dev:aluno` → http://localhost:8889 (o CRM continua em `npm run dev`).
Ícones: `npm run icones-aluno -- caminho/logo-grande.png` regenera todos a partir da logomarca.

### Acesso do aluno
1. Na ficha do cliente, **🔑 Acesso ao app → Gerar código de ativação** (exige CPF, nascimento e
   cadastro ativo). O código aparece uma vez, vale 24 h e é de uso único; o banco guarda só o hash.
2. A recepção entrega o código pessoalmente, depois de conferir o documento.
3. No app, **Primeiro acesso**: CPF + dia/mês do nascimento (DDMM) + código + senha nova (forte).
   O DDMM sozinho nunca dá acesso. Esqueceu a senha: novo código na recepção.
4. Proteções: 5 tentativas erradas por CPF e 20 por IP a cada 15 min; a mesma resposta para CPF
   inexistente e dado errado (não revela quem tem cadastro); código anulado após 5 erros; sessão
   encerra após 30 min sem uso; suspender na ficha corta o acesso na hora.

### Isolamento
O aluno não lê nenhuma tabela: as políticas existentes só atendem funcionários. O portal usa
apenas as funções `aluno_*`, que descobrem o aluno pela sessão (`student_accounts.auth_user_id`)
e não aceitam id vindo do navegador. Login técnico separado (`<cpf>@aluno.<domínio>`): um aluno não
alcança o CRM, e um funcionário que também é aluno tem dois acessos. Testes no banco provam que um
aluno não vê dados, fotos ou parcelas de outro.

### Telas
Início (plano, aulas, financeiro, próxima aula) · Aulas (calendário do mês, histórico com
realizada/falta/reposição/agendada/cancelada; aulas futuras pelos dias das turmas do plano) ·
Financeiro (situação, próximo vencimento, histórico com filtros) · Meu Plano (dados, horários,
regras de falta/reposição do contrato, PDF do contrato e via assinada com link de 2 min) · Perfil
(foto com o mesmo editor do CRM, endereço, telefone/e-mail com confirmação de senha, alterar
senha, privacidade, instalar o app, sair) · "Falar com a Arabesk" e WhatsApp oficial (se cadastrado).

### Tabelas e funções
| Objeto | Conteúdo |
|---|---|
| `student_accounts` | Aluno ↔ login, situação (pendente/ativo/suspenso), hash do código, ativação, último acesso. Sem acesso direto pela API. |
| `student_auth_attempts` | Tentativas de ativação por hash de CPF e de IP (limpas após 1 dia). |
| `studentPortalSettings` | Em `app_config`; só o Administrador altera (Configurações → Portal do Aluno). |
| `aluno_resumo`, `aluno_aulas`, `aluno_financeiro`, `aluno_plano`, `aluno_perfil` | Leituras do aluno da sessão. |
| `aluno_ativacao_validar` / `_concluir`, `aluno_contato_servidor`, `aluno_contrato_arquivo` | Só pelas funções do servidor (chave secreta). |

### Fase 2 — feedback, avaliações, solicitações e notificações
Implantação: **SQL Editor** → `supabase/migrations/20261023000000_portal_aluno_fase2.sql` e deploy
(os dois sites). Desfazer: `supabase/rollback/20261023000000_portal_aluno_fase2.down.sql` (apaga
feedbacks, avaliações, pedidos, notificações e comunicados — leia o topo).

| Recurso | Na clínica (CRM) | No app do aluno |
|---|---|---|
| Feedback do profissional | Check-in: "Feedback para o aluno" + **Mostrar no app do aluno**; ou no Histórico da ficha, em cada aula (💬). "Observações da sessão" continuam internas. | Aparece na aula só se marcado como compartilhável |
| Avaliação da aula | Histórico da ficha e **Pilates › App do aluno** (média de 90 dias e comentários) | 1 a 5 estrelas + comentário, uma vez por aula realizada, até 30 dias |
| Remarcação | **Pilates › App do aluno**: aprovar/recusar (recusa exige resposta). Aprovar **não muda a agenda**. | Pedido numa aula futura; respeita antecedência e limite mensal do contrato |
| Renovação / cancelamento | Mesma fila. Nada é renovado ou cancelado sozinho. | Pedido em Meu Plano (cancelamento pede motivo e ciência) |
| Notificações | Geradas por eventos: horário alterado ou aula cancelada na agenda, pagamento confirmado, resposta a pedido, novo feedback compartilhado. **Comunicados** em Configurações › Portal do Aluno. | Sino com contador; lembretes de aula nas próximas 24 h, vencimento e fim do plano |

Opções em Configurações › Portal do Aluno: avaliações, feedbacks, remarcações (desligada por
padrão), renovação/cancelamento e notificações. Tabelas novas (`class_feedbacks`, `class_ratings`,
`student_requests`, `student_notifications`, `portal_announcements`) sem acesso direto pela API.

**Ainda não:** notificações push no celular (exigem serviço de envio e autorização do aluno) e
**pagamento online** (depende de contratar um provedor de cobrança).

## Pendências conhecidas

- Contratos, etapa 3: demonstrativo de rescisão na ficha do contrato (o cálculo já existe em
  `contratos-regras.js`) e relatórios por período e por versão de política.
- O app do aluno (`arabesk-aluno.html`) ainda não foi migrado; o CRM já guarda o
  vínculo (`alunoAuthId`) e a função `acesso-aluno` já suspende/redefine o acesso.
- `script-src 'unsafe-inline'` continua na CSP por causa dos `onclick` no HTML.
  Trocar por `addEventListener` permitiria remover.
- Lembretes de WhatsApp continuam manuais (o envio automático exige a API oficial).
