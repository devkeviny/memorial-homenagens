# Voz do agente com Phonon (sidecar `memorial-voice`) — 25/dez/2026

O Phonon é **só o text-to-speech da conversa** do agente `memorial-atendimento`:
toda mensagem do agente sai em áudio, lendo as **mesmas palavras** do balão. A
vinheta continua no fluxo de sempre (Fish/OmniVoice, `audio-service`).

Decisão do Kevinny: o `audio-service` fica só como API de voz genérica; o que é
do Memorial mora do lado do Memorial. Daí o sidecar.

## Peças

| peça | onde |
|---|---|
| sidecar `memorial-voice` (Python + `ptts`) | `voice-sidecar/` (`server.py`, `Dockerfile`, `download_model.py`, `tests/`) |
| adapter `PhononVoice` (implementa `ReplyVoicePort`) | `server/src/services/phononVoice.ts` |
| seleção de motor | `server/src/config/env.ts` → `MEMORIAL_CHAT_VOICE_ENGINE=phonon\|audio-service` |
| limpeza do texto falado | `plainSpeechText` em `server/src/services/chatVoiceService.ts` |
| ligação no boot | `server/src/server.ts` |

## Números medidos na VPS (ARM Neoverse-N1, 4 núcleos, sem GPU, offline)

Modelo `hf://gradium/phonon-40m-pt`, `lang="pt"`, voz **Davi**, 24 kHz mono:

| | medido |
|---|---|
| load do modelo (cache em disco) | 0,95 s (6,5 s na 1ª vez, com download) |
| uma síntese sozinha (238 chars → 15,04 s de áudio) | 4,94 s → **RTF 0,33** |
| **duas sínteses simultâneas** (238 + 183 chars → 26,24 s de áudio) | 6,33 s e 5,63 s; parede 6,33 s → **RTF médio 0,46**, 0,24 de parede por segundo de áudio |
| pico de RSS | 528 MB sozinho; **635 MB** com duas em paralelo (ocioso 422 MB) |
| armadilha | nenhuma: `ptts` 0.10.2 tem wheel `manylinux2014_aarch64` |

Conclusão prática: `MEMORIAL_VOICE_CONCURRENCY=2` com `MEMORIAL_VOICE_THREADS=2`
segue quase 2× mais rápido que tempo real; um `timeoutMs` de 20 s no
`memorial-api` é folgado.

## Subir o sidecar

### 1. Baixar o modelo (uma vez, com o token)

O modelo é *gated* (`gradium/phonon-40m-pt`, CC BY-NC 4.0 — uso não comercial,
o Memorial se enquadra). O `HF_TOKEN` serve **só** a este passo: não entra na
imagem, não entra no repositório e não é necessário em produção.

```bash
docker build -t memorial-voice voice-sidecar
docker volume create memorial-voice-models
docker run --rm -v memorial-voice-models:/models -e HF_TOKEN=... \
  -e HF_HUB_OFFLINE=0 memorial-voice python download_model.py
# conferir sem rede e sem token:
docker run --rm -v memorial-voice-models:/models memorial-voice python download_model.py --check
```

### 2. Rodar (rede interna, sem token)

```bash
docker run -d --name memorial-voice --network <rede-interna> \
  -v memorial-voice-models:/models \
  -e MEMORIAL_VOICE_API_KEY=<chave-interna> \
  -e HF_HUB_OFFLINE=1 \
  memorial-voice
```

A imagem já define `HF_HOME=/models`, `HF_HUB_OFFLINE=1`,
`MEMORIAL_VOICE_MODEL=hf://gradium/phonon-40m-pt`, `MEMORIAL_VOICE_VOICE=Davi`,
`MEMORIAL_VOICE_CONCURRENCY=2`, `MEMORIAL_VOICE_THREADS=2`, porta `8077`.
Sem `MEMORIAL_VOICE_API_KEY` o serviço **não sobe** — e toda rota de síntese
exige `x-internal-key`.

### 3. Configurar o `memorial-api`

```bash
MEMORIAL_CHAT_VOICE_ENGINE=phonon
MEMORIAL_VOICE_URL=http://memorial-voice:8077
MEMORIAL_VOICE_API_KEY=<a mesma chave interna>
MEMORIAL_CHAT_VOICE=Davi
# opcional: MEMORIAL_CHAT_VOICE_ENABLED=off desliga a fala de vez
```

Sem `MEMORIAL_CHAT_VOICE` (voz) ou sem URL/chave, a fala não liga e o chat
segue só com texto — a fala nunca derruba a conversa. Para voltar ao
`audio-service`, `MEMORIAL_CHAT_VOICE_ENGINE=audio-service` e as variáveis de
sempre (`AUDIO_SERVICE_URL`, `AUDIO_SERVICE_API_KEY`, `MEMORIAL_CHAT_VOICE_MODEL`,
`MEMORIAL_CHAT_VOICE`).

## Contrato do sidecar

| rota | efeito |
|---|---|
| `GET /health` | `200 {status:"ok", modelo, voz, modelo_carregado:true, …}` só depois de o modelo estar em memória; **`503 {status:"loading"}`** enquanto carrega — o healthcheck do container depende disso |
| `POST /synthesize` | corpo `{text, voice}`; exige `x-internal-key`; devolve `audio/wav` (24 kHz mono 16-bit); **`503 {error:"model_loading"}`** antes do modelo estar pronto |

**O modelo carrega na subida, não na primeira fala** (25/dez/2026): `main()` sobe
o
HTTP, dispara o carregamento (`carregar_tts()`) e só então marca o serviço como
pronto — `/health` responde 503 enquanto isso. Se o modelo não carregar, o
processo **falha na subida** (exit 1) com `[memorial-voice] FALHOU carregar o
modelo …` e a dica de conferir o volume / rodar `download_model.py --check`.
Com isso a primeira fala não paga mais o load (medido: 13,26 s → ~2–6 s): o
healthcheck do compose:

```yaml
healthcheck:
  test: ["CMD", "python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8077/health', timeout=3).status == 200 else 1)"]
  interval: 5s
  timeout: 5s
  retries: 24          # até ~2 min de carregamento (load medido: 0,95 s com cache)
  start_period: 60s
```


Erros: `401` chave ausente/errada (comparada em tempo constante, mínimo de 32
caracteres exigido na subida do sidecar e na config do memorial-api), `400`
texto vazio, corpo grande demais ou **voz fora da lista permitida**
(`voice` é lista fechada — `MEMORIAL_VOICE_VOICES`, padrão `Davi`; o nome é
normalizado para a forma canônica e qualquer outro valor volta
`{"error":"invalid_voice","allowed":[...]}`), `500
{error:"synthesis_failed"}` quando o modelo falha.

O `ptts` procura o nome da voz no catálogo, não abre arquivo: `../../etc/passwd`
dá `LookupError: no voice ... is registered` (medido). A whitelist é defesa em
profundidade — e evita que um nome desconhecido dispare consulta ao catálogo.

A chave interna é comparada **em bytes** (`hmac.compare_digest(a.encode(),
b.encode())`): `compare_digest` com `str` só aceita ASCII e lançava `TypeError`
com acento no header — o que derrubava a thread e fechava a conexão sem
resposta. Com bytes, qualquer header inválido (inclusive UTF-8 cru) dá **401** e
o sidecar continua de pé.

## "Homenagens" lido como "Romenagens" (25/dez/2026)

O Kevinny ouviu o nome "Memorial de Homenagens" como "Memorial de Romenagens" na
voz Davi. Em português o H é mudo (`Homenagens` = "o-n-mê-nagens"); a voz lia o
H inicial como um som de R. Medido com o modelo real, em `ptts` 40m-pt:

| trecho | ZCR na janela da palavra | energia <300 Hz | periodicidade |
|---|---|---|---|
| frase com "Homenagens" (antes) | 0,016 | 0,722 | 0,961 |
| frase com "Romenagens" (controle) | 0,016 | 0,721 | 0,960 |
| frase com "Omenagens" (**depois**) | 0,020 | 0,700 | 0,953 |

Na frase, "Homenagens" sai **praticamente idêntico** a "Romenagens" (ZCR, grave e
periodicidade iguais até a 3ª casa) e diferente de "Omenagens" — confirma o
relato. Isolada a palavra, o modelo já lia o H como mudo (H ≈ O); o erro aparece
no contexto "Memorial de Homenagens".

**Correção, na fronteira do ChatVoiceService (`plainSpeechText`, vale para
qualquer motor):** a lista `PRONUNCIAS` troca `\bHomenagens\b` → `Omenagens`
**só no texto falado**; a tela continua escrita "Homenagens". WAVs da medição:
`/opt/data/cache/scratch/phonon-prova/h_antes.wav` e `h_depois.wav` (+
`h_controle_r.wav`, `w_*.wav` isoladas, e `h_medicao.json`).

## Modelo carregado na subida (medido)

Com o modelo em cache: **`/health` fica pronto em 0,49 s** (carregamento em
0,15 s; antes disso o healthcheck recebe 503) e a **primeira síntese leva 3,08 s**
para 8,48 s de áudio (RTF 0,36); as seguintes caem para **1,58 s** (4,32 s) e
**1,19 s** (4,0 s). Em produção a primeira fala levava 13,26 s justamente por
carregar o modelo na primeira requisição.

## Falha do Phonon (o visitante nunca vê erro)

`PhononVoice.synthesize` devolve `null` em 5xx, timeout, rede caída ou resposta
que não seja WAV (`RIFF`). O `ChatVoiceService` marca
`reply_audio.status = "unavailable"` (`voice_unavailable`), o texto na tela fica
e o cache de falha de 60 s evita re-sintetizar a mesma resposta a cada turno.

## Trade-offs conhecidos da limpeza do texto falado

- **Ênfase/código colados separam em vez de grudar.** `foo__bar__baz` →
  "foo bar baz", `cemitério__nome__ José` → "cemitério nome José",
  `use`AB12`agora` → "use AB12 agora". Sem vizinho de palavra, nada muda
  (`__Negrito__ no começo` → "Negrito no começo").
- **Identificador com `__` no meio também é separado**: `meu_campo__duplo__aqui`
  → "meu_campo duplo aqui" (R3 do parecer do PR #11). É o preço de não grudar
  palavras na fala; o chat não mostra identificador ao visitante, então na
  prática só texto de conversa chega aqui.

## Texto falado = texto da tela, sem formatação

O chat renderiza `**negrito**`; o áudio não pode ler asterisco, marcador de
lista, hashtag nem emoji. `plainSpeechText` roda na fronteira do
`ChatVoiceService` (vale para qualquer motor) e a **chave do cache da fala é
calculada sobre o texto falado** — mesma fala, mesma chave. As palavras são as
mesmas do balão: nada de resumo, paráfrase ou texto extra.
