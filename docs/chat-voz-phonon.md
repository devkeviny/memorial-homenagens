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
| `GET /health` | `{status, modelo, voz, modelo_carregado, concorrencia, threads, offline, metricas}` — sem chave |
| `POST /synthesize` | corpo `{text, voice}`; exige `x-internal-key`; devolve `audio/wav` (24 kHz mono 16-bit) |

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
