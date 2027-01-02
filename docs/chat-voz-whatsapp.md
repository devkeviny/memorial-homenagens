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

## Casca visual: comportamento de WhatsApp, cores e fonte do site (26/dez/2026)

"Estilo WhatsApp" é **comportamento** (bolhas, hora, nota de voz, "digitando…",
"Tentar novamente"), nunca paleta. O PR #9 (`6be42d0`) tinha trocado as cores do
chat por hexadecimais do WhatsApp (`#0b141a`, `#202c33`, `#005c4b`, `#d9fdd3`,
`#00a884`…) e a fonte por `Segoe UI/Helvetica`; voltamos aos tokens do site
(`src/index.css`): fundo `bg-canvas`, bolha do agente `bg-surface` + hairline,
bolha do visitante `var(--btn-action-bg)`, acento pontual `--accent-wine`,
fonte `font-sans` (Plus Jakarta Sans). Tudo nomeado em `src/lib/chatShell.ts`
(`CHAT_PALETTE`), com teste que proíbe hexadecimal do WhatsApp no chat.

- **Nota de voz** (`src/components/VoiceNote.tsx`): bolha própria, depois do
  texto. Waveform de 36 barras tirada da **amplitude real** do áudio
  (`analyzeAudio`, via `AudioContext.decodeAudioData`, até 4096 amostras — não
  trava com áudio longo; uma única decodificação serve para a waveform e para a
  duração); duração real antes de tocar; progresso pinta a
  waveform; seek por leitor de tela. Enquanto gera: "gravando áudio…". Se a fala
  falhar (`unavailable`), a bolha some e **o texto fica**.
- **"digitando…"** só enquanto o agente responde. Ordem: digitando → texto →
  nota "gravando áudio…" → nota pronta.
- **Aviso do sistema** (`SystemNotice`): centrado, texto inteiro, sem animação
  letra a letra (o `BlurText` saiu do chat).
- **Falha de envio**: a bolha do visitante fica, com "Tentar novamente" que
  reenvia a mesma mensagem. O balão **não** é esmaecido (A1 do parecer do PR
  #16): a bolha do visitante é branca/grafite, invertida em relação ao site, e a
  70% de opacidade o link ficava em 5,33:1 (dark) e 4,26:1 (light). A falha é
  marcada pelo ícone `!` + link sublinhado na cor de texto da própria bolha
  (`CHAT_PALETTE.erroNaBolha` = `--btn-action-text`): 19,9:1 / 17,72:1.
  O botão "Ouvir" da nota de voz tem alvo de toque de 44×44 px (B3), com o
  círculo desenhado de 40 px — a bolha não muda de tamanho. O botão leva
  `isolate` (isolation: isolate): é o contexto de empilhamento que faz o
  círculo (`-z-10`) ser pintado **acima** do fundo da bolha; sem ele o disco
  some e sobra só o triângulo solto (R1/B4 do parecer do PR #16, medido por
  pixel: 0/16 → 16/16 no anel r=18, dark e light).
- **Microfone**: o do ditado do navegador (só transcreve para o campo) ficou
  **escondido** até o PR do áudio do visitante.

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

O envelope completo aceita **seis** chaves: `reply`, `state`, `choices`,
`example`, `correct` e `pedir_foto` — a lista `ENVELOPE_KEYS` em
`server/src/services/agentEnvelope.ts` é a **fonte única** (chave fora dela é
`campo_invalido`).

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

## O agente pede a foto no chat (SPEC 008 p2, 02/01/2027)

O agente **sugere** a foto do ente querido e o chat abre uma zona de upload no
próprio fluxo da conversa. Campo **opcional** do envelope:

```json
{ "reply": "Anotei, **Maria**. Se você quiser, pode me enviar uma foto dela.",
  "state": { "nome": "Maria" },
  "pedir_foto": true }
```

- **`pedir_foto`** — booleano. Só o `true` liga a zona; `false`, ausente ou
  malformado (texto, número, objeto) é **ignorado** e o turno segue inteiro —
  mesmo padrão tolerante de `choices`/`example`/`correct` ("opção inválida não
  derruba o turno"). **Envelope antigo sem a chave = comportamento de antes**
  (resposta sem `pedir_foto`, nenhuma zona). Parser isolado em
  `server/src/services/chatPedirFoto.ts` (`parseAgentPedirFoto`); a resposta do
  turno só ganha `"pedir_foto": true` quando o envelope trouxe a chave. Falha de
  gateway (acolhimento) não carrega o pedido do turno anterior.
- **Chat (leigo, zero X/Y)**: com `pedir_foto: true`, o `ChatScreen` mostra uma
  zona grande no fluxo ("Toque aqui para enviar a foto dele(a)" — toque único,
  `accept="image/*"`, nota "É opcional — se preferir, pode seguir sem foto."),
  além do botão "Anexar foto" de sempre. A foto escolhida abre o modal de
  enquadramento (arrastar + zoom, **sem slider de X/Y**) e viaja como hoje
  (`attachedPhoto` → `fotoUrl` no payload). A zona **some** quando a foto já
  está anexada e não passa de um turno para o outro (o agente pede de novo se
  ainda quiser a foto). Parser no cliente: `readPedirFoto` em
  `src/lib/whatsappChat.ts`.
- **Sugestão, nunca exigência (regra do operador 01/01/2027)**: o agente sugere
  ("se você quiser, pode me enviar uma foto dele(a)"), nunca exige; sem foto, o
  fluxo segue normal e a vinheta sai com o espaço reservado do modelo —
  nada bloqueia a geração. O visitante pode ignorar a zona.
- **O agente não recebe pixels**: a foto sempre vem do visitante no chat; o
  servidor guarda só o **código** da arte (`salvar_arte`/`PUT /sessions/:id/arte`).
  Nenhuma ferramenta MCP nova, nenhuma credencial nova.
- **Dados completos na página**: `GET /sessions/:id` (e o PATCH) devolve
  `progress` — o que o agente já coletou no atendimento, mesmo sem card
  completo. A página "Personalizar Homenagem" preenche nome, datas, frase e
  cerimônia a partir do card **ou** do `progress` (`artesPrefillDaSessao`) e,
  do código salvo pelo agente, também modelo e enquadramento
  (`arteCodigoPrefill`) — a pessoa ajusta e gera sem redigitar.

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
  **Exceção: correção falada** (abaixo) — o pedido do visitante também vale.
- Nome fora da lista fechada de campos é ignorado; `correct` malformado
  (`"cidade"`, `42`, `["inexistente"]`, `null`, `{…}`) **não derruba o
  turno**: o `reply` do agente segue e o valor antigo prevalece (mesma regra
  de `choices`) — **a menos que o visitante tenha falado o valor novo**
  (correção falada, abaixo). O descarte **não é silencioso**
  (26/dez/2026, ressalva do parecer do PR #20):
  - o servidor registra `atendimento.correct_dropped` com a `phase` e o
    `reason` — rótulo fechado: `nao_lista` (veio algo que não é lista) ou
    `nome_desconhecido` (lista com nome fora da lista fechada). **Nunca o
    valor do campo, nem o nome inválido**: o `correct` pode trazer dado
    pessoal, e o logger estrito derruba qualquer `reason` fora desses dois.
  - quando **nada** do sinal pôde ser aproveitado **e nenhum campo entrou**
    (nem pelo sinal válido, nem pelo ano do T3.3, nem pela fala do visitante),
    a resposta do turno ganha o campo separado **`correct_notice`** (texto do
    servidor, fora do `reply` do agente, que pode dizer "Corrigi"): a correção
    não pôde ser aplicada, os dados anteriores continuam valendo, pode dizer
    de novo. Com um campo válido no meio (`["cidade", "musica"]`) ou com a
    correção falada aplicada, a correção pedida entrou e **não há**
    `correct_notice` — só o registro do que caiu fora.
    `[]` é contrato válido: sem registro e sem aviso.
  - o chat mostra `correct_notice` como nota discreta logo abaixo da última
    resposta do agente (`SystemNotice`, `role="status"`), nunca dentro do
    balão; some quando o visitante envia a próxima mensagem. O cliente
    valida o campo antes (`readCorrectNotice`: texto puro, até 240
    caracteres, sem HTML).
  A lista de chaves do envelope é **uma só**
  (`ENVELOPE_KEYS` em `agentEnvelope.ts`), lida pela porta estrita do adapter
  e pelo serviço — para as duas portas não voltarem a divergir.
- O campo bloqueado continua no `state` da resposta com o valor antigo, para o
  visitante ver o que segue válido.
- A correção feita pelo card (`PATCH /sessions/:id/data`) **não passa** por aqui.
- **Data de velório/sepultamento (PR #19)**: quando o visitante dá o ano que
  faltava para uma data já gravada ("o velório é dia 21/12/2026" sobre
  "…, 21/12"), o guard de datas confere o ano e o campo entra como corrigido
  pelo visitante — não precisa de `correct` do agente (T3.3).

### Correção FALADA pelo visitante (26/dez/2026, t_fe73412f)

**O `correct` do agente não é a única prova de que o visitante pediu correção.**
Na prova ponta a ponta em produção (depois do PR #21) o agente respondeu "Fica
registrado: de **Campinas**" e "Atualizei o **nascimento** para **15/03/1940**"
com o valor novo no `state` — e **sem `correct` no envelope** (o contrato do
perfil não o documenta). O guard mantinha o valor antigo (`corrected: 0`, sem
`correct_dropped`): o visitante lia "corrigi" com o dado velho no card e no
banco. Pior: no turno seguinte o agente devolvia o valor antigo de volta.

Regra (`camposCorrigidosNaFala` em `chatProgressGuard.ts`, 3ª porta do guard,
somada às outras duas; revisada em 26/dez/2026 pelo parecer do PR #22, cartão
t_74344dc3):

1. o `state` do agente propõe valor **novo** para um campo já preenchido **e** a
   mensagem do visitante **deste turno** contém esse valor novo — em
   `velorio`/`sepultamento` exigido como **texto** (o local), não só pela data:
   as duas cerimônias costumam cair no mesmo dia e casar pela data trocava o
   sepultamento quando o visitante falava do velório;
2. **perto do valor novo** tem de haver sinal de correção, na mesma cláusula
   (cortada em `,`, `mas`, `porque`…): marca de correção até ~6 palavras antes
   (`na verdade a cidade é…`, `Muda a cidade para…`, `Corrigindo:`), o rótulo do
   campo (`a cidade é…`, `ele nasceu em…`, `O velório será na…`), ou o antigo
   **negado** junto do novo (`não é Sorocaba, é Campinas`);
3. o antigo citado **afirmado** barra (`morou em Sorocaba`, mesmo com uma marca
   em outra cláusula do mesmo período — `"na real ele morava em Sorocaba mas
   trabalhava em Campinas"` não corrige a cidade) — citado junto da negação não
   barra.

Vale para `nome`, `cidade`, `nascimento`, `falecimento`, `velorio` e
`sepultamento` (texto ou data em qualquer grafia: `15/03/1940`, `15 de março de
1940`, `quinze de marco de 1940`, `15/03/40`, `1940-03-15`, `1º de maio`).
Ficam de fora `mensagem` (texto longo que o agente reformula) e voz (não é
texto do visitante).

- Acentos, abreviaturas de endereço (`Av.` ↔ `Avenida`, `R.` ↔ `Rua`…) e
  espaços são normalizados nos **dois** lados (`São Paulo` no banco vs `Sao
  Paulo` na fala). O que ficou de fora do N1: grafias sem acento de meses no
  meio de data por extenso só casam com o mesmo dígito.
- O valor novo **ausente** da fala não é correção: o guard segue valendo
  contra o agente que troca campo sozinho (caso do PR #17) **e** contra o turno
  seguinte que tenta devolver o valor antigo.
- Revisado contra o histórico real do gateway (26/dez/2026): as 7 correções
  legítimas continuam entrando (inclusive as duas da prova) e as 3
  "des-correções" continuam barradas; dado de parente (`meu filho Pedro
  Henrique Andrade vai fazer o discurso`, `somos de Belo Horizonte`) não troca
  mais o campo (era falso positivo do B2).
- Com `correct` malformado **e** o valor novo na fala, a correção entra (erro
  de formato do agente não recusa pedido legítimo); o `correct_dropped` segue
  no log, sem `correct_notice`.

### Botão "Ouvir" da nota de voz nunca fica morto (26/dez/2026, t_fe73412f)

Na mesma prova o botão "Ouvir a nota de voz" da fala mais recente ficava
`disabled` e **não voltava** até recarregar a página. Causa: o download do
artefato (`fetchArtifactBytes`) não tinha prazo em nenhum ponto
(`createSession` → `fetch` → corpo), e o `VoiceNote` só limpava o `disabled`
no `finally` — requisição pendurada = botão morto, sem mensagem. Em falha, o
`onUnavailable` ainda fazia o chat marcar a nota como `unavailable` e a bolha
**sumia**.

- `fetchArtifactBytes` tem prazo (20 s; `artifactTimeoutMs`): aborta o
  `fetch` **e** fecha a promise por `withTimeout` mesmo se o fetcher ignorar o
  `signal`. Estourado vira `MemorialApiError('artifact_timeout')`. O prazo cobre
  também a **criação da sessão** (`POST /sessions` dentro do mesmo controller;
  sem sessão — aba nova ou depois de 401 — um `/sessions` pendurado travava o
  botão de novo, B4 do parecer do PR #22); estourado o prazo, um "Tentar de
  novo" cria sessão nova (a promise pendurada é esquecida).
- `VoiceNote` baixa os bytes **uma vez por nota** (waveform e clique
  compartilham a mesma promise) e tenta a waveform uma vez por url (sem loop
  de GET). `disabled` só enquanto o download roda (`estadoDoBotaoDeVoz` em
  `chatShell.ts`, pura e testada).
- Se o áudio falha depois de pronto, a bolha **não some**: mostra o motivo
  ("O áudio demorou demais para chegar." / "Não foi possível carregar o
  áudio.") e o mesmo botão vira **"Tentar de novo"**, que refaz o download.
  `unavailable` vindo do servidor (voz desligada, limite, expirada) continua
  sem player — é uma resposta só-texto, não um erro de exibição.
- Testes: `src/lib/memorialApi.test.mjs` (timeout), `src/lib/chatShell.test.mjs`
  (`withTimeout`), `src/components/VoiceNote.test.mjs` (fluxo + HTML real do
  componente via jiti + `react-dom/server`).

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
