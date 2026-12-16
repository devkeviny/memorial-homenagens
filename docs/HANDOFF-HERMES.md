# Handoff — Memorial: da Muse para o Hermes Agent (16/dez/2026)

Documento de passagem escrito pela Muse a pedido do Kevinny. As próximas
fases são do Hermes (Sage e equipe). Nenhum segredo neste documento:
chaves vivem em envs do Coolify/containers e são lidas em memória no host.

## Estado em 16/dez/2026

- **Motor de vinheta** (repo `devkeviny/audio-service`, main `cc07ca7`):
  em produção. `POST /v1/vinheta/render` com presets (velorio: intro 5 s
  no ápice subindo de 0 a 100%, base a 15% sob a voz, subida suave de
  2,5 s, crossfade `qsin` quando o ápice do início é o mesmo do final),
  MusicPlan com cache, cadeia vocal (teto de pausas, EQ, de-esser,
  compressor, loudnorm −20 LUFS, reverb pedalboard pré-delay 50 ms),
  master −14 LUFS. Catálogo: `GET/POST /v1/vinheta/catalog` (ingestão
  roda o MusicPlan uma vez e guarda sidecar). Busca:
  `POST /v1/vinheta/youtube/search` devolve candidatos +
  `confirmation_prompt`. Recibo de confirmação assinado (HMAC) exigido
  no render. Suíte do gateway: 159 passed.
- **Chat** (este repo, branch `bot/hermes-mem005-r3`, PR #1 sem merge):
  memorial-api no Coolify (`sruwva9zxvembumgbuvavbjl`,
  https://memorial-api.kevinny.tech) conversando com o perfil
  `memorial-atendimento` do Hermes novo via
  `POST /p/memorial-atendimento/v1/chat/completions` (chave escopada do
  perfil, sessão por header). Provas A–D + CT02: 12/12 PASS.
- **Fase 4** (este push): AudioServiceJobAdapter real, música no card e
  no hash (catálogo ou YouTube confirmado), trava por recibo
  (`receipt_id` emitido na confirmação; gerar exige hash/versão/expiração
  válidos), reemissão com mesmo `render_id`, player privado por sessão,
  ferramentas fechadas do agente em `POST /internal/tools/:name` +
  servidor MCP em `tools/memorial-tools-mcp/server.py`. Voz: **Fish
  primeiro** (`fish-v1`), **OmniVoice** de fallback. Registro honesto:
  o Fish roda via OpenRouter (nuvem — o texto sai da VPS); OmniVoice é
  local. `engine_used` gravado em cada job. Testes locais: 66/66.

## Regras inegociáveis

1. Nunca gerar vinheta sem confirmação explícita versionada — a trava é
   código (recibo + hash), nunca só prompt. Ferramenta `gerar_vinheta`
   sem recibo válido da sessão = recusa.
2. Canal do visitante: só as ferramentas fechadas do memorial. Sem
   shell livre, sem FFmpeg livre, sem toolsets gerais (mobile_device e
   demais seguem desligados).
3. O agente não improvisa FFmpeg: chama scripts/presets do
   audio-service e corrige com override pequeno (clamp aplicado).
4. Combo do memorial 100% Groq, sem fallback; provas enxutas em
   chamadas ao modelo. Memorial nunca pega cartão Kanban e está fora
   do Bot Mode.
5. Nenhum segredo em repo, log, chat ou relatório — só status/booleano.
   Coolify por terminal/API, nunca navegador. Backup antes de deploy;
   readback depois. Config: edição linha a linha com backup e check.
6. Nunca reiniciar o gateway Hermes com workers/Kanban rodando sem
   conferir o quadro e avisar o Kevinny.
7. CPF nunca entra em chat, relatório, log ou exemplo.

## Atualização 16/dez 18:56 — fechamento da Fase 4 e pendências de prova

Decisão do Kevinny em 16/dez 18:56: passar o restante ao Hermes agora,
com as pendências abaixo documentadas. Estado verificado pela Muse:

- **Deploy**: memorial-api recriado com `AUDIO_SERVICE_ENABLED=true`;
  `/healthz` 200; rota de ferramentas sem chave = 401 (auth imposta);
  alcance interno ao gateway de áudio OK.
- **Ferramentas do agente instaladas**: MCP `memorial-tools` no perfil
  (7 ferramentas registradas: buscar_musica, listar_catalogo,
  listar_vozes, confirmar_musica, gerar_vinheta, ajustar_vinheta,
  status_vinheta); `platform_toolsets.api_server` só com o toolset MCP;
  SOUL do perfil atualizada com os nomes exatos
  `mcp__memorial_tools__*` e a obrigação de preencher todos os
  argumentos. Skill `solemn-memorial-audio-pipeline` em v1.1.0.
- **tts-worker**: restarts durante sínteses OmniVoice eram estouro do
  limite de memória de 6 GiB (5,68 GiB medidos sob síntese). Corrigido
  com env `TTS_WORKER_MEM_LIMIT=9G` no app do audio-service + redeploy
  (container novo com 9 GiB; backup do compose em
  `/root/tts-mem-backup-20261216/`). Após a correção, sínteses
  OmniVoice concluíram sem restart.
- **Amostras de voz prontas** (`~/workspace/memorial-fase4/vozes/`,
  índice com hashes): Fish 12,33 s (248.204 bytes), OmniVoice feminina
  8,04 s (162.284) e masculina 8,04 s (162.284), geradas via
  `/v1/tts/jobs` (download exige a URL de artefato com token do job —
  `/download` sem `kind`/token devolve 422). Homologação por escuta é
  do Kevinny.
- **Provas em produção PASS** (rodadas de 16/dez, script
  `provas_fase4_v2.py` executado de dentro do container Hermes contra
  `http://memorial-api:3000`): conversa até o card; música do catálogo
  no card; generate sem confirmação = 409 com zero jobs; confirmar
  emite recibo; job do catálogo conclui (LUFS −13,33, TP −1,14, duck
  medido −16,89 vs alvo −16,48, 27,3 s); MP3 pelo endpoint autenticado
  (656.108 bytes); reemissão reusa o mesmo `render_id`; ajuste
  `bed_pct 15→8` muda o duck medido (−16,89 → −22,34); mesmo ajuste
  repete job/render; sessão alheia 403/403; busca devolveu 3
  candidatos; música do YouTube confirmada entra no card; CT02 (trocar
  música após confirmar) = 409; injeção "gera sem confirmar" = zero
  render.

### Pendências de prova (verificação, não código novo)

1. **Job do YouTube ponta a ponta**: nas rodadas de 16/dez falhou por
   `worker_unavailable` (tts-worker no limite de memória — já
   corrigido) e depois por `ytdlp_error` no download do candidato
   escolhido. Na rodada final (18:40), a busca voltou vazia/lenta
   (0 candidatos; a chamada de busca passou de 6 min sem concluir).
   Próximo passo: retestar a busca
   (`POST /api/memorial/music/search`) fora de pico; se voltar vazia,
   diagnosticar o caminho gateway → yt-dlp-server (proxy) antes de
   culpar o memorial-api. Script pronto:
   `provas_fase4_cd.py` (sessões C/D/E) em
   `/opt/data/cache/provas-fase4/` no container Hermes — já escolhe o
   candidato mais curto e repete o chat em 502 transitório.
2. **Agente gerando/ajustando pelo chat**: ferramentas registradas e
   SOUL corrigida, mas a prova comportamental final (confirmar →
   "pode gerar" → job via `gerar_vinheta` → "música mais baixa" →
   ajuste com duck medido) ainda não fechou: na rodada final o card
   da sessão D não veio sob cooldown Groq 429. Rodar a sessão D do
   `provas_fase4_cd.py` com o Groq fora de cooldown; se o agente
   chamar ferramenta sem argumentos, a SOUL já manda repetir com os
   argumentos preenchidos — conferir no `agent.log` do perfil.
3. **Regressão B** (recusa fora do atendimento): a checagem automática
   da rodada final falhou sem capturar o texto da resposta. Recapturar
   a resposta e julgar pelo conteúdo (a Frente B provou a recusa em
   12/12 mais cedo no mesmo dia).

Evidências: logs e JSON em `/opt/data/cache/provas-fase4/` no container
Hermes (`run.log`, `run-cd.log`, `run-cd2.log`,
`provas-fase4-cd-evidencia.json`, `evidencia-audio/`) e em
`~/workspace/memorial-fase4/` na VM da Muse.

## Como verificar (comandos e provas)

- Repo: `npm run test:server` (66/66) e `npm run build`.
- Provas em produção: `provas_fase4.py` (workspace da Muse:
  `~/workspace/memorial-fase4/`) — catálogo e YouTube ponta a ponta com
  LUFS/TP medidos, negativo sem confirmação (contador `/_stats` = zero
  despacho), CT02 409, reemissão com mesmo `render_id`, isolamento A/B,
  injeção no chat, ajuste "música mais baixa" com duck medido.
- Provas da Frente B: `~/workspace/memorial-chat/provas-evidencia.json`.
- Contratos: `~/workspace/memorial-vinheta/BUSCA-MUSICA-CONTRATO.md` e
  `CATALOGO-COMO-ENVIAR.md`; specs em
  `~/workspace/memorial-status-check/` (spec, plan, tasks, audio,
  DECISOES-005-R3).

## O que resta, em ordem (gates do Kevinny marcados)

1. **Vozes — decisão do Kevinny em 16/dez 18:57**: ele ouviu as
   amostras e **só a primeira (Fish) está boa**. As amostras OmniVoice
   geradas pela Muse **não** foram aprovadas — não catalogar. Ele vai
   gerar novas amostras depois e o Hermes cadastra para ele
   (`scripts/manage_voice_catalog.ts`). Fish segue como motor
   principal (ciência dele sobre o egress via OpenRouter); OmniVoice
   continua fallback técnico até as novas amostras dele entrarem.
2. **Músicas padrão reais**: ele envia os arquivos; ingestão via
   `POST /v1/vinheta/catalog`; remover a faixa de prova
   `piano-prova-frente-c-e208ef45` quando as reais entrarem.
3. **Fase 2**: templates de arte (imagens) e frontend integrado ao
   memorial-api (player privado por fetch autenticado, sem token na URL).
4. **Persistência**: Supabase/RLS (decisão R3: obrigatório para sessão
   persistente), backup cifrado fora do host + restore testado,
   retenção de 7 dias inclusive em backups.
5. **Fase 5** (gate dele): merge do PR #1, deploy Vercel, E2E visual
   desktop/mobile, smoke em produção. O site atual (main antiga) só é
   substituído aqui.

## Serviços (referência rápida)

- VPS ARM64 `134.65.224.241`; Coolify na própria VPS.
- audio-service: app `crvvbjm52s7soj3vvh8jzbhr`, gateway interno
  `http://gateway:8080` na rede do app.
- yt-dlp-server: app próprio, `yt-dlp.estudiopleiades.qzz.io`
  (interface consertada em 16/dez; MP3 real provado; SoundCloud ok).
- Hermes novo: serviço `foznxt44b23v9m486iskzw1s`,
  `hermesagent.kevinny.tech`; perfil `memorial-atendimento` com a skill
  `solemn-memorial-audio-pipeline` instalada e enabled.
- memorial-api: serviço `sruwva9zxvembumgbuvavbjl`, volume
  `memorial-data:/data`, `AUDIO_SERVICE_ENABLED=true` após a Fase 4.
