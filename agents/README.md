# agents/ — Memorial Homenagens: documentação completa do sistema

> **Nota de arquivo (01/01/2027):** previsto como `agents/agents.md`; o Hermes
> trata qualquer `agents.md`/`AGENTS.md` como instrução de agente e exige
> aprovação humana interativa para gravar (popup não chega no app mobile).

> Criado no ciclo C5 do SPEC 007 (cartão t_823c80d7, 01/01/2027).
> Documento vivo: atualize ao mudar arquitetura, fluxo de dados ou variáveis de
> ambiente. O guia de **como contribuir** (comandos, convenções, commits) fica
> no `AGENTS.md` da raiz — este arquivo documenta **o sistema em si**.

## Visão geral

Aplicação web para criação de homenagens memoriais: conversa com um agente
acolhedor que coleta dados do falecido, gera uma **vinheta fúnebre narrada**
(áudio) e **artes para postagens** (imagens 9:16 / 1:1), sem cadastro
obrigatório.

```
Visitante (site) ── HTTPS ── memorial-api (Node) ── gateway Hermes (LLM)
                                    │                └─ audio-service (TTS/música)
                                    └─ Supabase (histórico por usuário)
```

- **Site**: `https://memorial-homenagens.vercel.app` (Vercel, React 19 + Vite 8 +
  Tailwind 4).
- **API**: `https://memorial-api.kevinny.tech` (Coolify, `Dockerfile` do repo;
  o rewrite `/api/memorial/:path*` do site aponta para cá).
- Repositório: https://github.com/devkeviny/memorial-homenagens

## Arquitetura

### Frontend (`src/`)

| Camada | Arquivos | Papel |
|---|---|---|
| Telas | `src/screens/*Screen.tsx` | Home, Chat, Histórico, Templates de Artes, Editor de Perfil, Sobre, Privacidade, ArtesSubmenu, LoginLeve (inativo, ver §Fluxo) |
| API client | `src/lib/memorialApi.ts` | Todo o HTTP; cria sessão, guarda token, manda `Authorization: Bearer` e `x-memorial-device-id` |
| Identidade do dispositivo | `src/lib/deviceId.ts` | UUID v4 anônimo em `localStorage` (`memorial_device_v1`), header `x-memorial-device-id` |
| Persistência local | `src/lib/localHistory.ts` | Conversa, histórico e código da arte do dispositivo em `localStorage` (§Persistência) |
| Cache de áudio | `src/lib/audioCache.ts` | Bytes de áudio na Cache API (`memorial-audio-v1`) |
| Histórico por usuário | `src/lib/userAuth.ts` | Login leve por magic link (C3) — opção futura, fora da UI principal |
| Voz | `src/lib/voiceSelection.ts` | Catálogo de vozes; só engine `fish` homologada (decisão Kevinny 16/12/2026) |

### Backend (`server/`)

| Camada | Arquivos | Papel |
|---|---|---|
| HTTP | `server/src/app.ts`, `routes/` | `node:http` sem framework; rate limit, CORS, posse |
| Serviços | `server/src/services/` | `atendimentoService` (turno do agente), `vinhetaService`, `chatVoiceService` (voz do chat), `supabaseAuth`/`supabaseHistory`, `retentionPurge` |
| Adapters | `server/src/adapters/` | `profileAtendimento` (gateway Hermes), `audioServiceJob` (TTS/música) |
| Stores | `server/src/store/` | Sessões, conversas, jobs e artifacts em SQLite (TTL 7 dias) |
| Segurança | `server/src/http/` | `safeLog` — log só com metadados, nunca conteúdo de conversa |

## Fluxo do visitante (sem login)

1. **1º acesso**: ao abrir `#chat`, o site cria um `device_id` UUID anônimo e
   uma sessão anônima na API; o agente abre com a greeting pronta do servidor
   (sem LLM, < 500 ms) e botões em linguagem leiga.
2. **Conversa**: cada turno vai ao gateway Hermes
   (`ProfileAtendimentoAdapter`), que responde um envelope JSON
   `{reply, state, data_version, choices?}`; o estado coletado
   (nome, datas, cidade, mensagem, música, voz) é validado e guardado no
   servidor com `data_version` (bloqueio de escrita concorrente, 409).
3. **Vinheta**: o visitante confirma o resumo → `POST /vinheta/generate` cria
   um job (polling até `done`); o MP3 fica em `MEMORIAL_ARTIFACT_DIR` e é
   servido por `GET /artifacts/:id` (posse verificada).
4. **Arte para postagem**: `TemplatesArtesScreen` renderiza no canvas
   (foto opcional) e baixa `homenagem-<nome>-<stories|feed>.png` — o servidor
   guarda só o **código** (template/ratio/textos), nunca a foto.
5. **Sempre que voltar (mesmo navegador)**: conversa, histórico e áudio voltam
   do dispositivo mesmo sem sessão no servidor (§Persistência).
6. **Login leve (opcional, rota `#entrar`)**: magic link por e-mail vincula
   vinhetas a um `user_id` no Supabase — histórico permanente por usuário.
   **Não é iniciável pela UI principal** (pedido do Kevinny: 1º acesso é
   conversa direta, sem cadastro).

## Persistência local no dispositivo (C5 / sem login)

Três camadas, cada uma com chave explícita:

| Chave | O quê | Teto |
|---|---|---|
| `memorial_device_v1` | UUID v4 anônimo do dispositivo | — |
| `memorial_api_session` | token da sessão anônima da API | sobrevive a fechar a aba (era `sessionStorage` antes do C5) |
| `memorial_device_conversation_v1` | transcrição completa da conversa + referências de áudio | 400 itens |
| `memorial_device_history_v1` | metadados de vinhetas (job, status, duração) | 100 linhas |
| `memorial_device_arte_v1` | **código** da arte (template, ratio, textos) — nunca a foto nem data URL | — |
| Cache API `memorial-audio-v1` | bytes de MP3 das vinhetas e falas do agente | quota do navegador; degrada silenciosamente |

Regras:

- O `device_id` vai em **toda** chamada da API no header
  `x-memorial-device-id`; o servidor amarra sessão, jobs e artifacts a ele e
  aceita posse de artefato pelo device (além da posse por token de sessão).
- `GET /history` exige Bearer e agrega jobs de todas as sessões do mesmo
  `device_id` (deduplicação por `job_id`); sem vazamento entre dispositivos.
- Reprodução de áudio: Cache API primeiro (replay instantâneo, funciona
  offline), servidor como fallback (URL canônica).
- O TTL de 7 dias do servidor não apaga o que o visitante criou no navegador:
  a conversa e os metadados ficam em `localStorage`; os **bytes** de áudio só
  continuam se a Cache API os tiver (URL canônica cobre o restante do prazo).
- Se a sessão do servidor expirar (`invalid_session`), a transcrição do
  dispositivo **não** é apagada — a próxima mensagem cria uma sessão nova e o
  histórico volta do servidor pelo `device_id`.

## API memorial-api

Base: `/api/memorial`. Autenticação: token de sessão anônima
(`Authorization: Bearer <session_token>`) + `x-memorial-device-id` (UUID v4,
validado por regex nos dois lados; inválido é ignorado).

| Método e rota | Papel |
|---|---|
| `GET /healthz` | sonda do Coolify |
| `GET /voices` | catálogo de vozes + `default_mode` (`default_pt_br`) |
| `POST /sessions` | cria sessão anônima (rate por IP) e grava o device |
| `GET/PATCH /sessions/:id` | estado do resumo; PATCH valida dados e aplica 409 `version_conflict` |
| `POST /sessions/:id/confirm` | recibo HMAC da confirmação |
| `POST /chat` | turno do agente (rate por sessão) |
| `POST /chat/greeting` | boas-vindas pronta, sem LLM |
| `POST /vinheta/generate` | cria o job de áudio |
| `GET /artifacts/:id` | bytes do MP3 (posse por sessão **ou** device; `private, no-store`) |
| `GET /history` | jobs de todas as sessões do device (dedup por `job_id`) |
| `POST /user/vinhetas` | salva vinheta no histórico do usuário (Supabase; exige JWT do C3) |
| `PUT /sessions/:id/arte` | SPEC 008: salva o **código** da arte (`{ arte: { template_id, nome, datas, frase, cerimonia?, foto_zoom?, foto_pos_x?, foto_pos_y? } }`) vinculado à sessão (tabela `homenagens.artes`; vínculo por `sessao_id`/`device_id` dentro do JSON). A **foto nunca vai ao servidor** — só o framing |
| `GET /sessions/:id/arte` | devolve `{ ok, arte }` do código salvo para a sessão (null quando não há) |

### Ferramentas internas do agente (SPEC 008)

Chave escopada `x-memorial-tools-key` em `POST /internal/tools/:name` (rede interna):

| Ferramenta | Papel |
|---|---|
| `salvar_arte` | grava o **código** da arte (`session_id`, `arte` com `template_id`, `nome`, `datas`, `frase`, framing opcional) — nunca pixels nem data URL. Sem foto é válido: o modelo usa o placeholder |
| `consultar_arte` | lê o código da arte salvo na sessão |

A foto é **opcional, por sugestão** (regra do operador 01/01/2027): o agente pode
sugerir ("se você quiser, pode me enviar uma foto dele(a)"), nunca exigir; sem foto
a vinheta sai com o espaço reservado do modelo — nada bloqueia a geração. O agente
não envia foto por conta própria.

**Pedindo a foto no chat (SPEC 008 p2, 02/01/2027):** na mesma resposta em que
sugere a foto, o agente manda `"pedir_foto": true` no envelope (chave opcional,
tolerante: só o booleano `true` liga; ausente = comportamento de antes). O chat
abre uma zona de upload leiga no fluxo ("Toque aqui para enviar a foto dele(a)" —
toque único, `accept="image/*"`); a foto escolhida passa pelo modal de
enquadramento (arrastar + zoom, sem X/Y) e viaja como o "Anexar foto" de sempre.
O agente **não recebe pixels**: a foto vem sempre do visitante no chat; o
servidor guarda só o código da arte.

**Dados completos na página:** `GET /sessions/:id` devolve `progress` (o que o
agente já coletou, mesmo sem card completo); a página "Personalizar Homenagem"
preenche nome, datas, frase e cerimônia pelo card **ou** pelo `progress`, e
modelo/enquadramento pelo código da arte (`salvar_arte`) — o visitante ajusta e
gera sem redigitar.

## Variáveis de ambiente (servidor)

Sem segredos no cliente: o site só fala com a API própria; credenciais ficam
só no servidor (Coolify) e nos deploys. Referência de nomes (valores ficam no
painel do Coolify / `.vercel` — nunca no git):

| Variável | Para quê |
|---|---|
| `NODE_ENV`, `PORT` | ambiente e porta (3000) |
| `SESSION_SECRET` | HMAC dos recibos de sessão (produção) |
| `MEMORIAL_GATEWAY_URL`, `MEMORIAL_GATEWAY_API_KEY`, `MEMORIAL_GATEWAY_PROFILE` | gateway Hermes do agente (`memorial-atendimento`) |
| `AUDIO_SERVICE_ENABLED` | liga TTS/música (off → `vinheta/generate` responde 503) |
| `AUDIO_SERVICE_URL`, `AUDIO_SERVICE_API_KEY` | audio-service (TTS Fish, música) |
| `VINHETA_CONFIRMATION_KEY` | HMAC dos recibos de vinheta (≥ 32, ≠ API key) |
| `MEMORIAL_TOOLS_KEY` | ferramentas MCP do agente (≥ 32) |
| `MEMORIAL_PRESET_ID` | preset de narração (default `velorio`) |
| `MEMORIAL_CHAT_VOICE_*`, `MEMORIAL_VOICE_*` | voz do chat (engine `phonon` ou `audio-service`) |
| `STT_BASE_URL`, `STT_API_KEY`, `STT_MODEL` | transcrição de voz (whisper via OmniRoute) |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` | login leve + histórico por usuário (C3) |
| `MEMORIAL_ARTIFACT_DIR` | pasta dos MP3 persistidos |

## Deploy

- **Site (Vercel, manual — regra do Kevinny)**: `python3
  /opt/data/profiles/sysops/scripts/deploy_memorial_site.py [--ref <sha>]
  [--dry-run]` (build do repo + upload). Sem deploy automático.
- **API (Coolify)**: rebuild do `Dockerfile` a partir da `main` via
  `POST /api/v1/deploy?uuid=<app>&force=true&cleanup=true` (merge da PR
  primeiro). `GET /healthz` é a sonda.

## Testes e verificação

- Servidor: `npm run test:server` (`node --test`, contrato HTTP real em socket).
- Cliente: `npm run test:client` (`node --test` sobre `src/**/*.test.mjs`).
- Build: `npm run build` (tsc + vite), `npm run build:server`.
- E2E real (Playwright/Chromium, 390×844) e screenshots por ciclo em
  `evidence/`; latência medida em todo E2E (abertura < 500 ms, R6).
- Nada simulado: prova é saída real de comando ou screenshot.

## Histórico de ciclos (SPEC 007)

| Ciclo | Escopo | Estado |
|---|---|---|
| C1 | Greeting pronta do servidor + trava de rótulos leigos + invalidação de transcript | entregue |
| C2 | Correções visuais do chat + padronização de páginas (remoção da cópia local) | entregue |
| C3 | Histórico por usuário (Supabase + login leve por magic link) | entregue |
| C4 | Animações estilo WhatsApp (balões, choices, indicador de espera) | entregue |
| C5 | Histórico permanente do dispositivo (device-id, sem login) + esta documentação | entregue |
