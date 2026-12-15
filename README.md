# Atas & Tarefas

Gera atas a partir de reuniões gravadas no **Google Meet** ou no **Microsoft Teams**: definições, tarefas, responsáveis e prazos, com um resumo curto. A partir da ata você controla projetos, tarefas, prazos e responsáveis, e dispara as tarefas para cada pessoa.

## Como rodar

```powershell
npm install
copy .env.example .env   # ajuste ADMIN_USER / ADMIN_PASSWORD e, se quiser, SMTP e IA
npm start
```

Abra http://localhost:3000. Requer **Node.js 22.13 ou mais novo** (usa o SQLite embutido do Node).

## Testes

```powershell
npm run check   # sintaxe de todos os arquivos
npm test        # sobe um servidor isolado com banco temporário e testa a API
```

O `npm test` cria duas empresas e confere isolamento entre elas, níveis de acesso, aprovação e suspensão de empresa, regras de prazo, deslocamento de projeto e avisos. Não toca no seu banco em `data/`. O GitHub Actions roda os dois a cada push e pull request (Node 22 e 24).

## Publicar na internet

O app precisa de um servidor Node rodando o tempo todo e de um **disco persistente** para o banco (`DATA_DIR`). O GitHub Pages não serve: ele só mostra páginas estáticas. Hospedagens sem disco (como planos grátis que apagam os arquivos a cada nova versão) perdem todos os dados.

### Opção 1: Render (mais simples)

1. Em [render.com](https://render.com), entre com o GitHub e clique em **New → Blueprint**.
2. Escolha este repositório. O Render lê o [render.yaml](render.yaml) e cria o serviço com Docker, disco de 1 GB em `/data` e a verificação de saúde.
3. Preencha os valores secretos que ele pedir:
   - `ADMIN_PASSWORD`: senha **forte e aleatória** (12+ caracteres) do administrador da plataforma. Senhas de exemplo são recusadas.
   - `APP_URL`: o endereço do serviço, por exemplo `https://atas-tarefas.onrender.com` (vai nos links dos e-mails).
   - `ANTHROPIC_API_KEY`: chave da API para gerar as atas com Claude. Sem ela, as atas saem no modo básico.
   - `SMTP_*`: para os avisos saírem por e-mail. Opcional.
4. Ao terminar o deploy, abra o endereço e entre com `admin` e a senha definida. A troca de senha é exigida no primeiro acesso.

O disco persistente exige o plano pago *Starter* do Render. Cada push na `main` publica uma nova versão automaticamente.

### Opção 2: Railway, Fly.io ou similar

Use o [Dockerfile](Dockerfile). Crie um **volume** montado em `/data` e defina as mesmas variáveis da opção 1. A verificação de saúde é `GET /api/saude`.

### Opção 3: servidor próprio (VPS)

```bash
cp .env.example .env      # ajuste ADMIN_PASSWORD, APP_URL, SMTP e ANTHROPIC_API_KEY
docker compose up -d
```

O [docker-compose.yml](docker-compose.yml) guarda o banco no volume `dados`. Coloque um proxy HTTPS na frente (Caddy ou nginx) apontando para a porta 3000.

### Cuidados em produção

- Sempre atrás de **HTTPS**, com `COOKIE_SECURE=true` (já é o padrão na imagem Docker).
- Faça **backup** do arquivo `/data/atas.db` regularmente (no Render: Disks → Snapshots).
- Na hospedagem, a IA só funciona com `ANTHROPIC_API_KEY`. O login `ant auth login` vale apenas para a sua máquina.
- Áudio/vídeo direto (`TRANSCRIBE_CMD`) não vem na imagem. Use as transcrições que o Meet e o Teams já geram.

## Fluxo

1. **Reuniões e atas → Nova ata**: envie a transcrição que a plataforma gera junto com a gravação, ou cole o texto.
   - **Teams**: a transcrição sai em `.vtt` ou `.docx`; os nomes de quem fala são reconhecidos.
   - **Meet**: a transcrição é salva no Google Docs; baixe como `.docx` ou `.txt`.
   - **Áudio/vídeo** (`.mp4`, `.m4a`, `.webm`…): funciona se você configurar `TRANSCRIBE_CMD`, por exemplo com o Whisper (veja o `.env.example`).
2. A ata é gerada pelo **Claude** (`claude-opus-5-5`): resumo, definições, tarefas, responsável, prazo (prazos relativos como "até sexta" viram datas) e palavras-chave.
   Sem credencial, um **modo básico** monta a ata com regras simples. Ele é menos preciso, por isso revise antes de confirmar.
3. **Revise** a ata. Ajuste responsáveis (quem ainda não está cadastrado entra automaticamente), prazos e prioridades, depois clique em **Confirmar ata**.
4. Ao confirmar, cada responsável recebe as suas tarefas e prazos. Também há **lembretes automáticos** para tarefas que vencem em até 2 dias ou que estão atrasadas (no máximo um por dia).
   Sem SMTP configurado, os disparos ficam registrados na tela **Notificações**.

### Cronograma (gráfico de Gantt)

- **Cronograma (Gantt)** no menu mostra todos os projetos visíveis. Cada projeto tem uma barra-resumo com o % concluído e pode ser expandido para mostrar as suas tarefas. Dá para filtrar por situação do projeto e por responsável.
- A página de cada projeto também tem o Gantt das suas tarefas.
- Cada barra vai da data de **início** até o **prazo** da tarefa. Tarefas criadas por uma ata começam na data da reunião, e você pode ajustar o início ao editar a tarefa. Tarefa sem prazo aparece como um losango.
- As cores indicam o status: pendente (azul-claro), em andamento (azul), concluída (verde ✓) e atrasada (vermelho listrado ⚠). Como verde e vermelho se confundem para daltônicos, o status também aparece escrito em cada linha, com ícone e textura.
- Zoom por dias, semanas ou meses. Uma linha vertical marca **hoje**. Passe o mouse sobre uma barra para ver os detalhes; clique para editar (Líder ou acima).
- **Arrastar para mudar datas** (quem tem permissão pela regra da empresa):
  - arraste a barra inteira para mover início e prazo juntos;
  - puxe a ponta esquerda para mudar só o início, ou a direita para mudar só o prazo;
  - arraste a barra-resumo do projeto para deslocar todas as tarefas em aberto e o prazo do projeto (pede confirmação e motivo).
- A cada mudança de datas, por arraste ou pelo formulário, os envolvidos recebem um aviso com o antes e o depois e o motivo. Quem recebe é definido pela empresa: o responsável, o líder do projeto e/ou gerentes e administradores. Quem fez a mudança não recebe o próprio aviso.
- Cada tarefa guarda o **histórico de datas** (quem mudou, quando, de/para e motivo). Ele aparece no formulário da tarefa.

## Várias empresas

Cada empresa tem seus próprios usuários, responsáveis, projetos, atas, tarefas, notificações e regras. Uma empresa não vê nem altera nada de outra.

- **Cadastrar empresa**: na tela de login, em "Cadastrar uma nova empresa". A empresa fica *pendente* até o administrador da plataforma aprovar. Na aprovação, quem pediu vira o **Administrador** da empresa.
- O administrador da plataforma também pode cadastrar uma empresa direto, já com o administrador dela (senha provisória, troca obrigatória).
- **Entrar numa empresa existente**: em "Criar conta na minha empresa", com o **código de convite** que o administrador da empresa vê em *Configurações da empresa*. A conta entra sempre como Usuário. O administrador também pode criar usuários direto, já com o nível.
- **Suspender** uma empresa corta o acesso de todos os usuários dela até ser reativada.

### Regras por empresa (Configurações da empresa)

| Regra | Quem altera |
|---|---|
| Lembretes ligados/desligados, quantos dias antes, e se lembra atrasadas todo dia, uma vez ou nunca | Gerente e Administrador |
| Prazo padrão para tarefa que vem sem prazo da ata | Gerente e Administrador |
| Só dias úteis (início no fim de semana vai para segunda; prazo volta para sexta) | Gerente e Administrador |
| Quem pode mudar datas: responsável, líder, só gerente ou só administrador | Gerente e Administrador |
| Exigir motivo ao mudar datas | Gerente e Administrador |
| Quem é avisado quando uma data muda | Gerente e Administrador |
| Nome, CNPJ, código de convite (pode gerar outro) | Administrador |
| Permitir autocadastro e restringir ao domínio de e-mail da empresa | Administrador |
| Tempo de inatividade até encerrar a sessão | Administrador |

Outras telas: **Painel** (KPIs, próximos prazos, carga por responsável), **Projetos** (cada projeto com progresso, tarefas, definições, atas e responsáveis), **Tarefas e prazos** (filtros por situação, projeto e responsável) e **Pesquisa** (palavra-chave em atas, definições, tarefas, projetos e na transcrição completa).

## IA (Claude)

Credencial: rode `ant auth login` na máquina do servidor ou defina `ANTHROPIC_API_KEY` no `.env`.
`IA_MODO=basico` desliga a IA.

## Acesso e níveis

Os níveis valem dentro de cada empresa.

| Nível | O que pode fazer |
|---|---|
| **Administrador** | Tudo na empresa. Acessa **Admin · Usuários** (cria usuários, muda nível, redefine senha, ativa e desativa contas, vê o log) e todas as **Configurações da empresa**. |
| **Gerente** | Vê e edita todos os projetos, atas e tarefas da empresa. Altera as **regras de prazos**. Dispara a verificação de lembretes. |
| **Líder** | Cria projetos e registra atas. Gerencia os projetos que lidera e as tarefas deles, inclusive as datas, se a regra da empresa permitir. Cadastra responsáveis. |
| **Usuário** | Vê as próprias tarefas e os projetos e atas onde tem tarefa. Altera o status das próprias tarefas, e as datas delas só se a empresa permitir. |

Acima das empresas fica o **administrador da plataforma**. Ele só aprova, suspende e cadastra empresas, e pode redefinir senha ou nível de usuários delas. Não vê os dados das empresas.

- O autocadastro sempre entra como **Usuário**, e o servidor ignora qualquer nível enviado. Se o e-mail já estiver em **Responsáveis** da empresa, a conta é vinculada a esse cadastro.
- **Primeiro acesso**: o administrador da plataforma é criado na primeira execução a partir de `ADMIN_USER` e `ADMIN_PASSWORD` do `.env`, com troca de senha exigida no primeiro login. Também dá para usar a linha de comando:
  - `npm run criar-admin -- <usuario> <senha>` cria ou redefine um administrador da plataforma;
  - `npm run promover-admin -- <usuario>` torna um usuário administrador da própria empresa.
- Segurança:
  - senhas com bcrypt;
  - sessão em cookie HttpOnly/SameSite que expira após o tempo sem uso definido pela empresa (padrão 8h);
  - bloqueio de 15 min depois de 5 tentativas erradas e mensagem genérica de login;
  - checagem de permissões e de empresa no servidor;
  - o sistema não deixa rebaixar nem desativar o último administrador de uma empresa.
- Bancos criados pela versão anterior são migrados sozinhos: os dados existentes vão para uma "Empresa principal".
- Em produção, use HTTPS e `COOKIE_SECURE=true`.

## Estrutura

- `src/server.js`: API, isolamento por empresa e regras de visibilidade por nível
- `src/db.js`: banco, migração e configurações padrão de cada empresa
- `src/auth.js`: login, sessões, níveis, bootstrap do administrador da plataforma
- `src/ai.js`: geração da ata (Claude + modo básico)
- `src/transcript.js`: leitura de .vtt/.srt/.sbv/.txt/.docx e transcrição de mídia
- `src/notify.js`: disparo por e-mail, avisos de mudança de datas e lembretes de prazo
- `public/gantt.js`: gráfico de Gantt com arraste
- `public/`: interface web
- `scripts/`: `criar-admin.js` (administradores) e `check.js` (verificação de sintaxe)
- `test/api.test.mjs`: teste de ponta a ponta da API
- `.github/`: CI (GitHub Actions), Dependabot e modelos de issue e pull request
- `Dockerfile`, `docker-compose.yml`, `render.yaml`: publicação na internet
- `data/atas.db`: banco SQLite, criado automaticamente (fora do git; a pasta pode ser trocada com `DATA_DIR`)
- `exemplos/reuniao-teams-exemplo.vtt`: transcrição de exemplo para teste

Segredos (`.env`) e dados (`data/`) nunca vão para o repositório. Veja [SECURITY.md](SECURITY.md).
