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
  interval: 15s
  timeout: 5s
  retries: 4
  start_period: 120s   # carregamento do modelo (medido: ~0,5–7 s)
# e no memorial-api: depends_on: memorial-voice: { condition: service_healthy }
# (a abertura do chat já pede voz ao sidecar)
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
qualquer motor):** a lista `PRONUNCIAS` troca `homenagens` (qualquer caixa —
`Homenagens`, `homenagens`, `HOMENAGENS`, preservando a caixa) → `omenagens`
**só no texto falado**; a tela continua escrita "Homenagens". `homenagem`,
`homenagear` e `homenageado` **não** são trocados (teste cobre). WAVs da
medição: `/opt/data/cache/scratch/phonon-prova/h_antes.wav` e `h_depois.wav`.

### O modelo lê todo "h" mudo como "r"? (A4 do revisor — medido)

O modelo é determinístico (a mesma frase sintetizada duas vezes dá o mesmo
áudio, distância 0), então qualquer diferença medida é do texto. Para cada
palavra, a mesma frase de luto foi sintetizada **com o H**, **sem o H** (o que a
pronúncia correta soaria) e **com R** (substituindo o H — `Romenagens`, não
`HRmenagens`).

**Métricas (declaradas).** Dois números por par, os dois no JSON:

- **`dist_frame`** — média do `|Δ log-espectro|` em 24 bandas, comparando
  **frame a frame** (quadros de 0,02 s). É sensível a alinhamento: exagera todas
  as distâncias, mas não inverte a ordem. É a escala das tabelas abaixo
  (0,2–1,1).
- **`dist_cos`** — `1 − cosseno` do **espectro médio** da frase. É ~0 quando é o
  mesmo som (0,00001–0,00013 sem H; 0,00025–0,0038 com R nos casos claros). É
  grosseira (média no tempo), então serve de contraprova, não de régua.

| palavra | `dist_frame` H × semH | H × R | H vira R? |
|---|---|---|---|
| hoje | 0,470 | 0,615 | não |
| hora | 0,648 | 0,637 | **H como consoante leve nessa palavra** (1/10; com H = 2,88 s, sem H = 3,04 s = com R) |
| homenagem | 0,280 | 0,922 | não |
| homenageado | 0,399 | 0,525 | não |
| história | 0,364 | 0,808 | não |
| humilde | 0,417 | 0,562 | não |
| honra | 0,300 | 1,143 | não |
| Homenagens | 0,314 | **0,408** | não |
| homenagens | 0,385 | **0,435** | não |
| HOMENAGENS | 0,273 | 0,887 | não |

(`Homenagens`/`homenagens` refeitos: a coluna "com R" antes era
`HRmenagens`/`hRmenagens` — o R era inserido depois do H.)

**As quatro palavras que faltavam** (H3), nas duas formas — em frase do
atendimento e isolada entre pausas:

| palavra | forma | `dist_frame` H × semH | H × R | `dist_cos` H × semH / H × R | leitura |
|---|---|---|---|---|---|
| horário | frase | 0,371 | 1,115 | 0,00006 / 0,00386 | H mudo |
| horário | isolada | 0,627 | 0,654 | 0,00060 / 0,00044 | como `hora`: H leve entre pausas |
| havia | frase | 0,226 | 1,091 | 0,00004 / 0,00111 | H mudo |
| havia | isolada | 0,316 | 0,387 | 0,00002 / 0,00002 | H mudo |
| homem | frase | 0,470 | 0,673 | 0,00003 / 0,00025 | H mudo |
| homem | isolada | 0,294 | 0,441 | 0,00002 / 0,00002 | H mudo |
| haver | frase | 0,555 | 1,134 | 0,00013 / 0,00300 | H mudo |
| haver | isolada | 0,463 | 0,745 | 0,00001 / 0,00055 | H mudo |

Conclusão: **não é todo "h" mudo** — no contexto de frase, H ≈ sem H e longe de
R em todas; entre pausas o H vira consoante leve em `hora`/`horário` (as de
"h + o") e nas outras não. **A pronúncia depende do contexto.** Na frase real da
abertura de produção (a nº 1 do #13, "Bem-vindo ao Memorial de Homenagens. Estou
aqui para caminhar com você…", texto falado pelo sidecar), `Homenagens` sai
**quase idêntico a `Romenagens`** e longe de `Omenagens`: `dist_frame` **H×O =
0,359 / H×R = 0,036 / O×R = 0,356**. Isolada, a palavra já sai igual a
`Omenagens` (**0,197 / 0,406**). Na frase curta de teste ("Olá! Eu sou o assistente
do Memorial de Homenagens…") a separação é menor, mas na mesma direção: **0,194 /
0,178 / 0,267**.

Em todas elas o `dist_cos` do espectro médio fica em **7e-07 a 5e-05** — no
espectro médio os três áudios são quase indistinguíveis; a diferença só aparece
frame a frame. Ela **começa na palavra e se propaga pela fala seguinte**, não se
concentra na palavra. Na abertura nº 1, "Homenagens" fica em **~0,7–1,9 s** (fim
da primeira frase falada, 0,12–1,86 s); dali em diante a divergência H×O toma
**15,7%** em 0–1,9 s e **77,9%** em **2,68–10,5 s** — o texto seguinte ("Estou aqui
para caminhar… Postagens do site."), depois de uma pausa real em 2,02–2,66 s. Os
quadros de maior divergência (2,62–3,02 s) ficam nessa fronteira: é onde a
pronúncia desalinhou e a forma com H recomeça a frase seguinte com outro
ritmo/timbre, não onde a palavra está. Depois de 10,5 s a divergência some (H×O =
0,000 de 10,64 a 17,52 s). Na frase curta o `dist_cos` de H×O (5e-06) fica até
abaixo do de H×R (1e-05): sozinho, esse número não separa nada — é a
contraprova, não a régua.

Por isso **não** se normaliza o H mudo em geral (seria trocar o som de palavras
que já saem certas) e a troca pontual de `homenagens → omenagens` na fala
**continua valendo** como rede de segurança barata: só o texto falado muda, a
tela segue "Homenagens", e mesmo num contexto em que o modelo tenderia ao R, o
que ele recebe é "omenagens". Os WAVs de produção do #13 (`pr13-h-homenagens.wav`)
já foram sintetizados **com** essa troca (o #13 já a tinha para `Homenagens`
capitalizado), e por isso batem com a forma sem H.

Artefatos (síntese nova, voz Davi, `ptts` 0.10.2, `phonon-40m-pt`, offline;
medidos em 24 bandas / 0,02 s): `/opt/data/cache/scratch/phonon-prova/pr15-abertura/`
— `ab_h.wav`/`ab_o.wav`/`ab_r.wav` (abertura nº 1), `cu_h.wav`/`cu_o.wav`/`cu_r.wav`
(frase curta), `w_h.wav`/`w_o.wav`/`w_r.wav` (palavra isolada), `sintese.json`
(textos e durações), `medida.json` (todas as distâncias), `sintese.py`/`medida.py`/
`medir.py` (pipeline). Piso de determinismo: a mesma frase 2× → `dist_frame`
0,00001 / `dist_cos` 6e-08. Na resolução da sonda do revisor (40 bandas / 0,01 s)
os mesmos WAVs da frase curta dão 0,243 / 0,195 / 0,309 — os números do parecer
r2, na mesma direção. Os WAVs e JSON das outras palavras continuam em
`/opt/data/cache/scratch/phonon-prova/h-mudo/` (`h_mudo.json`, `h_vs_r.json`,
`final/h_final.json`, `final/*.wav`) — vale o Kevinny ouvir `hoje` e `hora` para
confirmar.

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
