# Verificação de produção — fluxo da vinheta com o frontend novo (F2)

Data: 24/dez/2026 (UTC). Ordem do Kevinny via Sage (~22:40Z).
Escopo: site publicado + memorial-api de produção (AUDIO_SERVICE_ENABLED=true)
+ audio-service (Fish `fish-audio/s3-pro:free`) + busca no YouTube via yt-dlp.
Nada de segredo neste documento: tokens/chaves nunca foram impressos.

## Imagens/commits medidos

| Componente | Identificador | Quando |
|---|---|---|
| Site Vercel | bundle `assets/index-D74ti2uC.js` = commit **341fbab** (marcadores `incomplete_data`/`stale_version` só existem a partir dele) | 22:48Z |
| memorial-api (1ª verificação) | imagem `sha256:b618dcb07e14…` | 21:38Z–22:53Z |
| memorial-api (2ª verificação, pós-deploy) | imagem `sha256:adfbd30b82c1d…` | 22:56Z–22:59Z |
| memorial-api (estado final medido) | imagem `sha256:f4f3a995e0de…` | 23:00Z |
| audio-service gateway | `SOURCE_COMMIT=eae1a5548cea…`, `/health` 200 (gateway/tts_worker) | 22:49Z |
| yt-dlp | `YTDLP_BASE_URL=https://yt-dlp.estudiopleiades.qzz.io` respondendo | 22:49Z–23:01Z |

## PASS/FAIL por etapa

| # | Etapa | Resultado | Evidência (sanitizada) |
|---|---|---|---|
| E1 | Site publicado carrega o frontend novo | **PASS** | `https://memorial-homenagens.vercel.app/#chat` monta "Assistente Solene"; rewrite `/api/memorial/*` funciona pelo domínio Vercel (`POST /sessions` 201, `GET /voices` 200) |
| E2 | memorial-api de produção saudável e fechado por padrão | **PASS** | `/healthz` 200; `GET /api/memorial/history` sem token → **401 `invalid_session`**; `POST /sessions` 201 |
| E3 | audio-service (gateway) no ar com Fish `s3-pro:free` | **PASS** | `http://gateway:8080/health` → `{"status":"ok","gateway":"ok","version":"1.0.0","queue":{"tts":0,"sep":0}}`; `DEFAULT_FISH_MODEL=fish-audio/s3-pro:free` |
| E4 | Catálogo de músicas do serviço | **PASS** | `listar_catalogo` → 4 faixas (`piano-prova-frente-c-e208ef45`, `piano_suave_solene`, `cordas_serenas`, `violao_memorial`); as 3 do acervo estão embarcadas na imagem (`/app/app/vinheta/assets/music/*.mp3`) |
| E5 | Busca no YouTube via gateway/yt-dlp | **PASS** | `buscar_musica("Ave Maria Schubert piano instrumental")` → 3 candidatos reais (ex.: "Ave Maria (Schubert) - Bb Major Piano Accompaniment - Karaoke", 295 s, All Things Piano) |
| E6 | Chat real de produção (agente) | **PASS** | 1º turno devolveu `confirmation_card` em 4,7–9,7 s (sem 502), com os 8 campos do card e `voz-solene-feminina` |
| E7 | Card + música do YouTube no card | **PASS** | `confirmar_musica(youtube_url=…/watch?v=p6uFJxLNZcs)` → `musica.fonte=youtube`, card versionado (v2) com `musica` no hash |
| E8 | Confirmação versionada | **PASS** | `POST /sessions/:id/confirm` 200 com `receipt_id` e `confirmation_token` |
| E9 | Geração no audio-service | **PASS** | `POST /vinheta/generate` 202 → job `mem_job_…` `queued`; poll até `done` em ~60 s |
| E10 | Motor de voz | **PASS** | `engine_used: "fish-v1"` nas duas execuções (Fish via `s3-pro:free`) |
| E11 | Métricas reais do job | **PASS** | 1ª: `duration_s 49.416`, duck −24,04 dB, LUFS −13,41 · 2ª: `duration_s 42.984`, duck −21,26 dB, LUFS −13,45 |
| E12 | Artefato é MP3 real e reproduzível | **PASS** | `content-type: audio/mpeg`, 1.186.604 bytes, magic `49443304` (ID3v2.4); `ffprobe`: mp3 / 48 kHz / estéreo / 192 kbps / 49,371 s; `volumedetect`: mean −16,5 dB, max −1,2 dB (sem clipping); no Chromium do site: `Audio.duration` 37,218 s no job do browser |
| E13 | Artefato exige sessão | **PASS** | `GET /artifacts/artifact_…` sem Bearer → **401** |
| E14 | Histórico | **PASS** | `GET /api/memorial/history` → 1 job `done` com `artifact_url` |
| E15 | Fluxo completo no SITE publicado (browser) | **PASS 9/10** | P1 site, P3 card real, P4 voz, P5 confirmação, P6 dispatch, P7 job `done` (`motor fish-v1`, LUFS −13,3), P8 player por bytes, P9 MP3 `audio/mpeg` decodificável (37,2 s, 894.572 bytes), P10 zero erro de console |
| E16 | Ações **"Eu quero a música"** e **"Eu quero a imagem"** no chat publicado | **PASS (após deploy)** | 1ª medição: FAIL no bundle de 341fbab. Implementadas em `a914afd`; @sysops abriu o PR #5 e mergeou em `main` = `d98f736f…`, deploy Vercel `dpl_A5hczZQ2CwW5HwQmGAGn8jnueGA8`, bundle publicado **`assets/index-Csa34FvP.js`**. Re-medido em Chromium real no domínio: **5/5 PASS** (A1–A4 abaixo) |
| A1–A4 | Ações rápidas **no site publicado** (bundle `index-Csa34FvP.js`, `main` = `d98f736f`) | **PASS 5/5** | A1 os dois rótulos existem; A2 "Eu quero a imagem" mostra aviso honesto e permanece em `#chat`; A2b "Abrir Postagens (imagens)" → `#postagens` ("Escolha o formato da sua homenagem"); A3 "Eu quero a música" gerou turno real do agente de produção (ofereceu as 3 trilhas do acervo — Piano Suave Solene, Cordas Serenas, Violão Memorial — e pediu nome/artista/link); A4 zero erro de console. Arquivo: `acoes_rapidas_posdeploy.json` |

## Observações que importam para o Kevinny

1. **Catálogo de vozes homologadas está VAZIO em produção.** `GET /api/memorial/voices` →
   `{"voices":[],"has_catalog":false}` e `listar_vozes` → `catalogo_homologado: []`,
   `vozes_servico: []`. O card opera em **modo PT-BR padrão declarado** (o site mostra
   "Narração padrão PT-BR — o catálogo não tem voz homologada"). A voz Fish é usada mesmo
   assim (`engine_used: fish-v1`), mas **não há escolha explícita de voz aprovada** na tela
   enquanto a Fish não for cadastrada (gate do Kevinny; `scripts/manage_voice_catalog.ts`).
2. **Faixa de prova no ar:** o acervo ainda lista `piano-prova-frente-c-e208ef45`
   ("Piano Prova Frente C"). Pendência já conhecida do handoff.
3. **Redeploys durante a verificação:** o memorial-api trocou de imagem 3× entre 22:56Z e
   23:00Z (b618dcb → adfbd30b → f4f3a995). Depois de cada troca as sondas continuaram
   PASSANDO (healthz 200, 401 sem token, catálogo 4 faixas, yt-dlp 3 candidatos). O build
   context do serviço Coolify passou de `#bot/hermes-mem005-r3` para **`#main`** (o
   memorial-api agora builda da main e já traz o expurgo de 7 dias — `retention:7d`).
4. **Deploy do site (fechado):** @sysops abriu o PR #5, mergeou em `main` (`d98f736f…`) e
   publicou na Vercel (`dpl_A5hczZQ2CwW5HwQmGAGn8jnueGA8`, alias
   `memorial-homenagens.vercel.app`), bundle **`assets/index-Csa34FvP.js`**. Re-checado em
   Chromium no domínio: ações presentes e funcionando (5/5 PASS). A Vercel **não** tem Git
   link nem auto-deploy neste projeto: cada publicação exige PR → `main` → deploy pelo
   @sysops.

## Arquivos de evidência (sanitizados)

- `prod_probe_interno.json`, `prod_probe_interno_imagem_atual.json` — sondas no container (healthz, 401, catálogo, vozes, yt-dlp)
- `prod_fluxo_vinheta.log`, `fluxo-prod.json` — fluxo completo via API (imagem b618dcb)
- `prod_fluxo_vinheta_posdeploy.log` — fluxo completo via API (imagem adfbd30b)
- `vinheta-prod.mp3`, `vinheta-prod.sha256`, `ffprobe-vinheta-prod.txt` — MP3 real da 1ª execução
- `prod_site_e2e.log`, `prod_site_e2e.json`, `prod-01-chat-vinheta.png` — E2E no site publicado
- `acoes_rapidas_e2e.json` — ações rápidas contra a API de produção (A1–A4)
