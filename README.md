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
npm test               # banco (PGlite, sem Docker) + interface (jsdom, Supabase simulado)
npm run test:supabase  # contra o projeto real; cria e apaga dados "teste-e2e"
```

## Migrar os dados da planilha

1. No Google Sheets, baixe cada aba como CSV e salve em `exportacao-planilha/`
   com o nome da aba (`Clientes.csv`, `Agendamentos.csv`, …).
2. `npm run importar` — simulação, mostra o que seria importado.
3. `npm run importar -- --gravar` — grava (pode repetir sem duplicar).

As senhas antigas não são reaproveitadas: cada funcionário recebe uma senha
temporária em `senhas-temporarias-AAAA-MM-DD.csv`. Entregue e **apague o arquivo**.

## Pendências conhecidas

- O app do aluno (`arabesk-aluno.html`) ainda não foi migrado; o CRM já guarda o
  vínculo (`alunoAuthId`) e a função `acesso-aluno` já suspende/redefine o acesso.
- `script-src 'unsafe-inline'` continua na CSP por causa dos `onclick` no HTML.
  Trocar por `addEventListener` permitiria remover.
- Lembretes de WhatsApp continuam manuais (o envio automático exige a API oficial).
