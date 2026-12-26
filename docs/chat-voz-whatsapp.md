# Chat: fala do agente, WhatsApp e limites (25/dez/2026)

Cobre o PR #9 (`feat/chat-whatsapp-voz`) e as correções do parecer do `@reviewer`
(B1–B4, E1, E2).

> **25/dez/2026 — motor novo:** a fala do agente pode vir do sidecar
> `memorial-voice` (Phonon 40m-pt, voz Davi), selecionado por
> `MEMORIAL_CHAT_VOICE_ENGINE=phonon`. Ver `docs/chat-voz-phonon.md`. O
> `audio-service` continua como alternativa (`engine=audio-service`).

## Voz do agente no chat (E1)

O chat devolve `reply_audio` em toda resposta do agente: `pending` → polling em
`GET /api/memorial/chat/audio/:key` → `ready` (`url` do artefato da sessão).
A fala é gerada pelo `audio-service` (`POST /v1/audio/speech`) e guardada como
artefato da própria sessão (posse: outra sessão leva 404 na chave e 403 no
artefato).

**Motor e voz SÃO configuração — não há modelo nem voz fixos no código:**

| variável | o que é |
|---|---|
| `MEMORIAL_CHAT_VOICE_MODEL` | modelo no audio-service. **Phonon:** `phonon-v1`. Enquanto o Phonon não existe no audio-service: `piper-v1`. |
| `MEMORIAL_CHAT_VOICE` | voz. **Phonon:** `Davi`. Enquanto Piper: `pt_BR-faber-medium`. |
| `MEMORIAL_CHAT_VOICE_ENABLED` | `off` desliga a fala mesmo com o serviço configurado. |
| `MEMORIAL_CHAT_VOICE_URL` / `MEMORIAL_CHAT_VOICE_API_KEY` | opcionais; caem em `AUDIO_SERVICE_URL` / `AUDIO_SERVICE_API_KEY`. |
| `MEMORIAL_CHAT_VOICE_FORMAT` / `MEMORIAL_CHAT_VOICE_TIMEOUT_MS` | `mp3` (padrão) / `20000` (padrão). |

Sem `MODEL` **ou** sem `VOICE` a fala não liga (o chat segue só com texto e
responde `reply_audio.status = "unavailable"`, `reason = "voice_disabled"`).
`MEMORIAL_CHAT_VOICE_ENABLED=true` com configuração incompleta falha fechado
(`ConfigError`).

**O que falta no audio-service para a voz homologada ("Davi" do Phonon,
`gradium/phonon-40m-pt`, CPU):** um motor `phonon-v1` no `tts-worker` (carga do
modelo, `language=pt-BR`, voz "Davi", unload após ~5 min sem uso) e o gateway
aceitando esse nome em `main.py`. Hoje o gateway só aceita `omnivoice`,
`piper-v1` e `fish-v1|v2|v3`. Até lá, a produção aponta as duas variáveis acima
para o Piper.

## Limites da fala (B1, B2, B3)

Rota anônima não pode virar minerador de TTS. Padrões (todos por ambiente):

| variável | padrão | efeito |
|---|---|---|
| `MEMORIAL_CHAT_VOICE_MAX_CHARS` | `700` | teto do texto enviado ao TTS; corta em fim de frase (≥50% do teto) ou em espaço, nunca no meio da palavra |
| `MEMORIAL_CHAT_VOICE_CONCURRENCY` | `2` | sínteses simultâneas |
| `MEMORIAL_CHAT_VOICE_QUEUE_MAX` | `8` | fila de espera além da concorrência |
| `MEMORIAL_CHAT_VOICE_SESSION_QUOTA` | `60` | falas por sessão (a sessão vive 7 dias) |
| `MEMORIAL_CHAT_VOICE_FAILURE_TTL_MS` | `60000` | cache de falha do motor: a mesma resposta não é re-sintetizada a cada turno |

Quando estoura cota ou fila, a fala é recusada na hora com
`reply_audio = {status: "unavailable", reason: "rate_limited"}` e o polling
responde **429** com `Retry-After: 30`. A conversa continua **200** com o texto
do agente — o limite é da fala, não do atendimento.

## Botões de resposta e exemplos (25/dez/2026)

O contrato do agente ganhou dois campos **opcionais**:

```json
{ "reply": "Você confere: **Maria Aparecida de Souza**, falecida em 20/12/2026?",
  "state": { "nome": "Maria Aparecida de Souza" },
  "choices": [
    { "label": "Sim, está certo" },
    { "label": "Quero ajustar" }
  ],
  "example": "Maria Aparecida de Souza" }
```

- **`choices`** — pergunta fechada (2 a 4 opções), **só com `label`** (até 60
  caracteres), que é o texto do botão. **O clique envia o `label`** — o
  visitante envia exatamente o que leu; não existe `message` no contrato (se o
  agente ainda mandar, o servidor **ignora**). `id` é opcional (o servidor
  numera `c1..c4`). Rótulos repetidos descartam o conjunto; tag HTML e
  caractere invisível (bidi/zero-width) são limpos; `<` e `>` soltos permanecem
  (`Idade > 80` é botão). **Se vier inválido, é descartado e a resposta do
  agente segue só com o texto** — botão mal formado nunca derruba o turno.
  Pergunta aberta (nome, trajetória) vai sem `choices`. Um clique só: o
  primeiro toque desabilita os botões daquela mensagem.
- **`example`** — dica discreta que acompanha a pergunta (até 160 caracteres). Se
  o agente não mandar, o servidor manda o exemplo do próximo campo que falta
  coletar — **só quando o `state` é um prefixo puro da ordem de coleta**
  (`nome → nascimento → falecimento → cidade → velório → sepultamento →
  mensagem`); fora de ordem (ex.: cidade antes do nascimento), **não manda
  exemplo**. **O exemplo nunca é enviado como resposta.**
- Na abertura (`/chat/greeting`) valem os `choices` do agente quando válidos; sem
  eles, entram os atalhos fixos `CHAT_CHOICES`.

### Guarda do progresso e `correct` (26/dez/2026)

**Campo já preenchido não muda sozinho.** O `state` do envelope é aplicado sobre
o progresso salvo com uma guarda: campo vazio recebe o valor do agente; campo
já preenchido **só muda se o visitante pediu a correção nesse turno**. Sem isso,
uma segunda tentativa do agente poderia trocar `cidade: Salvador` por `Rio de
Janeiro` depois de o visitante já ter respondido (caso reproduzido pelo revisor
no PR #17).

O sinal de correção vem do agente, que é quem leu a mensagem — campo opcional
**`correct`**, lista com os nomes dos campos corrigidos:

```json
{ "reply": "Corrigido: Rio de Janeiro.",
  "state": { "cidade": "Rio de Janeiro" },
  "correct": ["cidade"] }
```

- Sem `correct`, o valor antigo prevalece e o servidor registra
  `atendimento.progress_guard` com a **contagem** de campos mantidos
  (`fields`) e corrigidos (`corrected`) — nunca o valor nem a conversa.
- Nome fora da lista fechada de campos é ignorado; `correct` malformado
  (`"cidade"`, `42`, `[]`, `["inexistente"]`) **não derruba o turno**: o
  `reply` do agente segue, a correção não entra e o valor antigo prevalece
  (mesma regra de `choices`). A lista de chaves do envelope é **uma só**
  (`ENVELOPE_KEYS` em `agentEnvelope.ts`), lida pela porta estrita do adapter
  e pelo serviço — para as duas portas não voltarem a divergir.
- O campo bloqueado continua no `state` da resposta com o valor antigo, para o
  visitante ver o que segue válido.
- A correção feita pelo card (`PATCH /sessions/:id/data`) **não passa** por aqui.

## Abertura e ação da imagem (E2)

A abertura (`POST /api/memorial/chat/greeting`) agora é **do agente**: o
memorial-api manda um kickoff interno (`OPENING_KICKOFF`) e devolve a resposta
do agente (`opened_by: "agent"`). A constante `CHAT_GREETING` ficou só como
reserva (`opened_by: "server_fallback"`) para o caso de o agente não responder —
a conversa nunca nasce vazia. Sessão que já tem conversa devolve a primeira
fala gravada, sem chamar o agente de novo.

**A saudação inicial varia entre atendimentos** (25/dez/2026): o memorial-api
não manda mais sempre a mesma instrução de partida — `openingKickoff(sessionId)`
sorteia entre 4 formulações (`OPENING_KICKOFFS`) pelo hash da sessão, então cada
atendimento recebe um tom/construção diferente e a mesma sessão mantém o seu
(retry não troca a instrução). Toda partida pede uma abertura **nova**, escrita
na hora pelo agente, com a primeira pergunta da coleta e sem inventar dados, e
orienta o agente a usar **negrito** nas palavras-chave e algum emoji com
moderação. A reserva `CHAT_GREETING` continua fixa — só entra se o agente cair.

As escolhas (`CHAT_CHOICES`) mandam mensagem real pelo chat; a ação
**"Eu quero a imagem"** (`data-action="quero-imagem"`) voltou: com os dados
coletados abre Postagens (`artes-submenu`), que herda o card pelo estado da
sessão; sem eles, o chat avisa e oferece o botão "Abrir Postagens (imagens)"
(`data-action="abrir-postagens"`). O antigo "Eu quero a música" continua fora —
música agora é conversa.

## Cliente (B4)

- A espera da fala é de ~3 min (`REPLY_AUDIO_MAX_ATTEMPTS = 90` × 2 s), não
  21 s; respostas definitivas encerram na hora (`isTerminalAudioStatus`: 429
  limite, 404 chave alheia ou fala expirada, 403 artefato de outra sessão) —
  antes um 404 repetia a cada 2 s por ~3 min com "gravando áudio…" na tela.
- A transcrição guarda a **chave** do áudio (`restoreMessageAudio`, validada
  contra `^chataudio_[a-f0-9]{32}$`); ao recarregar, `reconcilePendingAudio`
  volta a consultar o servidor para as falas que ficaram `pending`.
