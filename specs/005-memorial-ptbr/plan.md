# Memorial 005 — Plano técnico (proposta para revisão)

**Status:** documento de planejamento; nenhuma implementação ou publicação autorizada. A `spec.md` é a fonte de requisitos. Fatos de código e infraestrutura são históricos até a recuperação e verificação do baseline. Cada fase termina com evidência e gate explícito de Kevinny.

## 1. Decisões de arquitetura

1. **Uma borda pública:** a SPA React chama apenas `/api/memorial/*`. O contrato auxiliar `POST /api/atendimento/mensagem` do documento de atendimento **não será exposto**; ele vira detalhe interno do adaptador do perfil. Não haverá duas APIs de conversa.
2. **Backend persistente:** `memorial-api` em Node/TypeScript no Coolify, uma réplica inicialmente, com SQLite e artefatos em volume próprio. Vercel continua servindo a SPA e faz rewrite HTTPS para a API. A topologia e o domínio/TLS são gates de infraestrutura.
3. **Dois canais privados e independentes:** `memorial-api → gateway do perfil memorial-atendimento` para conversa; `memorial-api → audio-service do nosso container` para síntese. O navegador e o perfil nunca falam diretamente com o audio-service.
4. **Sem Supabase nesta fatia:** não recriar o projeto antigo nem reutilizar suas políticas. O histórico será recuperado da API para a sessão autenticada; conta de usuário e histórico entre dispositivos ficam fora deste corte.
5. **Segurança fechada por padrão:** `AUDIO_SERVICE_ENABLED=false` no início. Nenhum provedor real é chamado até existir canal privado, voz homologada, persistência, testes e autorização específica.

```text
SPA/Vercel ──HTTPS──> memorial-api/Coolify ──rede privada──> gateway do perfil
                              │                              (só conversa/coleta)
                              ├─ SQLite + artefatos/volume
                              └─rede privada──> audio-service ─> OmniVoice local
```

## 2. Sequência de entrega

- **F0 — Baseline:** localizar/preservar objetos Git e fontes do checkpoint; verificar identidade, diffs e toolchain; revisar o que existir antes de editar.
- **F1 — Runtime local:** montar as rotas existentes e os adapters fake, provar fluxo HTTP em loopback sem rede externa.
- **F2 — Frontend real:** ligar cliente, Chat e Histórico ao runtime; restaurar foto, artes, player e estados honestos.
- **F3 — Produção mínima:** privacidade, volume, backup, rede privada, domínio/TLS e credenciais, cada item com aprovação.
- **F4 — Vozes e áudio real:** cadastro administrativo, escuta, homologação e só então ativação controlada do adaptador OmniVoice.
- **F5 — Aceite/publicação:** revisão independente, E2E real, merge, deploy e smoke/rollback, todos com gates separados.

Não se começa F4 por completar F3: fornecer áudios e aprovar uma voz são ações humanas distintas. O catálogo não nasce com voz pré-selecionada.

## 3. Contrato HTTP canônico

Todas as respostas de erro usam `{error:{code,message}}`. Regra de autenticação/posse: `401` para Bearer ausente/inválido; `403` para sessão autenticada sem posse do recurso (ou `404` se política de opacidade aprovada); `404` quando o recurso não existe. Limite de `16 KB` aplica-se a payloads JSON da API (anexo de foto do editor de perfil/artes permanece local no canvas do navegador, salvo rota própria futura). `session_token` vai via Bearer e é persistido apenas como hash no SQLite.

| Rota | Resultado principal |
|---|---|
| `POST /api/memorial/sessions` | 201 `{session_id,session_token,data_version:0,status:"collecting"}` |
| `GET /api/memorial/sessions/:id` | estado público da sessão, conversa e card; 401/403 |
| `POST /api/memorial/chat` | `{reply,state,data_version,status,confirmation_card?}` |
| `PATCH /api/memorial/sessions/:id/data` | novo card/versão; confirmação anterior invalidada |
| `POST /api/memorial/sessions/:id/confirm` | token curto de uso único ligado a sessão+versão+hash+voz/revisão+motor |
| `POST /api/memorial/vinheta/generate` | 202 `{job_id,status,replayed}` ou erro sem efeito colateral |
| `GET /api/memorial/jobs/:id` | status; `artifact_url` somente após bytes persistidos e autorizados |
| `GET /api/memorial/voices` | lista apenas vozes `homologado` (`voice_profile_id`, `label`, `voice_revision`, `engine`), sem áudio/transcrição |
| `GET /api/memorial/history` | somente itens da sessão autenticada; sem histórico público |
| `GET /api/memorial/artifacts/:id` | bytes reais, Content-Type/Length e posse validados |
| `GET /healthz` | `{status:"ok"}`, sem dados sensíveis |

`createMemorialRuntime(options)` monta stores, serviços e handlers em `server/src/app.ts`, sem abrir listener dentro da fábrica. Testes sobem servidor efêmero em loopback. A aplicação real tem entrypoint separado.

## 4. Atendimento isolado

1. `ProfileAtendimentoAdapter` chama `POST /p/memorial-atendimento/v1/chat/completions`, nunca o modelo diretamente. Envia Bearer do perfil e `X-Hermes-Session-Id`/`X-Hermes-Session-Key` derivados no servidor; o cliente não fornece esses valores.
2. No MVP usa `stream:false`. O conteúdo OpenAI é convertido para um resultado interno validado; a rota pública continua devolvendo `reply/state/data_version/status/confirmation_card`. O formato auxiliar de card de `atendimento.md` precisa ser reconciliado com esse envelope antes da implementação.
3. Persistir o mapeamento entre sessão do Memorial e sessão do gateway para retomada. Não misturar usuários nem aceitar IDs arbitrários. Se o `session_id` do gateway expirar/desaparecer, recriar sessão no gateway e sinalizar `session_reset` no envelope da resposta.
4. Timeout inicial proposto: conexão 10 s, leitura 120 s. Sem retry em 401/4xx; no máximo um retry idempotente em falha de transporte. Resposta vazia/schema inválido não vira mensagem inventada.
5. `FakeAtendimentoAdapter` é exclusivo de testes. Em produção, configuração ausente, gateway indisponível ou chave inválida resulta em `atendimento_unavailable` sanitizado.
6. O perfil continua sem terminal, memória global, geração de áudio/imagem ou ferramentas externas. Não há contato com ele até gate de provisionamento.

## 5. Card, confirmação e jobs

1. O card completo contém nome, nascimento, falecimento, cidade, velório, sepultamento, mensagem e seleção explícita de voz (`voice_profile_id`, `voice_revision`, `engine`). A idade é calculada na data do falecimento; datas/horas seguem `America/Sao_Paulo`.
2. O servidor emite `confirmation_card.data`, `data_version` e `data_hash`. O hash canônico cobre também `voice_profile_id`, `voice_revision` e motor. Trocar qualquer dado, inclusive voz, incrementa a versão e invalida a confirmação.
3. O token é aleatório, curto, de uso único e ligado à sessão, versão/hash e finalidade. Replay devolve apenas o job ativo/concluído da mesma sessão+versão+hash após validar posse.
4. Criação: consultar idempotência antes de consumir confirmação (ignorando jobs já encerrados em `failed` se houver nova confirmação); revalidar na mesma transação que o par `(voice_profile_id, voice_revision, engine)` segue `homologado` (não revogado), validar/consumir token e inserir job com índice único parcial para jobs não-`failed` (permitindo reconfirmação explícita após `failed`); chamar o `JobPort` somente após commit.
5. Áudio desligado ou indisponível conhecido antes da transação retorna `503 audio_unavailable`, sem consumir token nem criar job. Falha após commit deixa o job em `pending_dispatch` (exibido na UI como aguardando recuperação); reconciliador administrativo ou retry idempotente posterior conclui o dispatch com a mesma `idempotency_key` ou encerra em `failed` após limite, nunca abrindo uma segunda síntese paralela.
6. Duplo clique e concorrência convergem para um único `job_id`, `202 replayed:true`, sem erro 5xx. CT01–CT06 permanecem obrigatórios.

## 6. Vozes brasileiras e audio-service

1. **Cadastro administrativo offline:** Kevinny fornece amostras autorizadas de locutores brasileiros. Não se aceita áudio do visitante para clone; microfone do produto serve somente para ditado. Não existe upload de referência na SPA. Cadastro, registro da aprovação por escuta e revogação são feitos via CLI/script administrativo local (`scripts/manage_voice_catalog.ts` ou equivalente protegido, nunca exposto na rota pública).
2. **Catálogo privado versionado:** persistido em tabela SQLite `voice_catalog` no volume do `memorial-api` (ID opaco, `voice_revision`, `engine`, `status` `pendente|homologado|revogado`, `consentimento_ref`, `escopo`, `avaliador`, `data_escuta`, `ref_gateway_id`). `GET /api/memorial/voices` retorna apenas opções `homologado`, sem áudio ou transcrição de referência.
3. **Motor inicial proposto:** OmniVoice local com áudio e transcrição de referência. Não confiar em `language=pt-BR` ou `voice_design`. O backend exige motor e perfil explícitos e falha fechado se a referência não resolver; nunca trocar narrador/motor automaticamente.
4. **Homologação humana:** texto fictício com nomes, datas, horários e cidades; avaliar sotaque, inteligibilidade, timbre e adequação solene. A aprovação vale para a combinação perfil+revisão+motor ouvida. Kevinny aprova por escuta antes do uso.
5. **Fish:** bloqueado nesta etapa. Só reavaliar se a compatibilidade real com referência e o destino dos dados forem comprovados e houver consentimento e autorização separados. Não enviar amostras ou IDs ao exterior implicitamente.
6. **Síntese:** `POST /v1/tts/jobs`, polling com orçamento de até 600 s para CPU/cold start. Idempotência derivada de sessão+versão+hash+voz/revisão. Limites de upload, payload e concorrência serão confirmados antes do gate real.
7. **Persistência obrigatória:** após `done`, o backend baixa imediatamente o artefato de uso único, valida mídia/tamanho/hash/duração e grava atomicamente no volume. Só então publica `artifact_url` e marca o job pronto.
8. **Narração e mixagem:** trilha, refrão, FFmpeg e `/v1/vinheta/*` não fazem parte do primeiro fluxo. Qualquer mixagem posterior exige contrato e confirmação próprios.

## 7. Player e downloads privados

A rota canônica do artefato exige a mesma sessão autorizada. Como `<audio>` não envia Bearer, o frontend usará **fetch autenticado dos bytes reais**, validará a resposta e criará um object URL temporário apenas para reprodução/download na memória do navegador. Esse object URL não é `artifact_url`, não é persistido nem apresentado como origem do servidor. Alternativa futura: cookie HttpOnly/SameSite com proteção CSRF. Token de download nunca vai em query string, log ou analytics.

Downloads repetidos devem devolver os mesmos bytes depois de o provedor temporário expirar. Sem `speechSynthesis`, chime, duração inventada ou player antes de `done`.

## 8. Frontend e dados

- `src/lib/memorialApi.ts`: manter sessão lazy, Bearer, erros tipados, URLs canônicas e timeout; acrescentar estado, histórico e fetch autenticado de áudio. Resolver concorrência de instâncias e rejeição persistente de sessão antes da integração.
- `ChatScreen.tsx`: hidratar sessão ao abrir/recarregar, conversa real, card do servidor, edição com nova versão, confirmação somente em `awaiting_confirmation`, polling do job e player somente com bytes baixados. Nenhum exemplo hardcoded.
- `HistoricoScreen.tsx`: consultar a API; localStorage apenas cache rotulado, nunca fonte de verdade. Excluir local não promete exclusão remota sem endpoint específico.
- Foto/artes: restaurar anexo e geração com dados reais. Feed 1080×1440 e Stories 1080×1920, margem segura de 150 px, PNGs reais e auditoria visual mobile/desktop.
- Microfone: etapa separada de ditado/transcrição, com fallback textual e estados de permissão/erro; não clona voz nem dispara geração sozinho.
- PIX: manter `Doe Pix` na barra, sem botão flutuante duplicado; nunca condicionar homenagem a pagamento.

## 9. Dados, retenção e operação

SQLite guarda sessões, versões, confirmações, jobs, histórico e metadados; arquivos ficam em `MEMORIAL_ARTIFACT_DIR`. Referências de voz têm política separada de retenção e revogação. A proposta de retenção de homenagens/artefatos em 7 dias deve ser aprovada e refletida na tela de Privacidade antes de valer.

Antes de abrir tráfego: volume persistente, backup consistente incluindo WAL, criptografia, cópia fora do host e restauração testada; retenção e exclusão incluindo temporários/cópias; logs apenas com IDs opacos, status e latência. Variáveis previstas somente por nome: `MEMORIAL_DB_PATH`, `MEMORIAL_ARTIFACT_DIR`, `MEMORIAL_GATEWAY_URL`, `MEMORIAL_GATEWAY_API_KEY`, `AUDIO_SERVICE_ENABLED`, `AUDIO_SERVICE_URL`, `AUDIO_SERVICE_API_KEY`, `MEMORIAL_PUBLIC_BASE_URL`. `API_SERVER_KEY` fica no perfil; nenhuma chave vai ao bundle.

## 10. Verificação e gates

1. F0: identidade Git, diffs e fontes preservados; toolchain reproduzível; revisão do baseline.
2. F1/F2: `npm run test:server`, `node --test src/lib/memorialApi.test.mjs src/screens/ct03.test.mjs`, `npm run build`; testes loopback, negativos, concorrência e UI real com mocks identificados.
3. Integração real: chat A/B, confirmação/edição, job real autorizado, bytes, replay de download, restart/persistência, restore e ausência de egress/fallback.
4. Visual/E2E: screenshots reais desktop/mobile dos fluxos, artes nos tamanhos exatos, histórico, erros e navegação. Mocks não contam como produção.
5. Voz: amostra autorizada e aprovação por escuta registrada por perfil/revisão/motor.
6. Revisão independente no SHA final e árvore limpa; só depois push/PR. Merge, credenciais, restart, deploy e rollback exigem OK específico de Kevinny; validar produção com smoke real e evidência.

## 11. Riscos e pendências

- Checkpoint pode estar incompleto ou indisponível; ausência de `/tmp` não prova perda nem integridade. Reconstruir só deltas com evidência.
- O contrato real de card do gateway ainda não foi exercitado; fake não prova compatibilidade.
- Rede privada, TLS e `API_SERVER_KEY` continuam bloqueios externos.
- Histórico entre dispositivos exige autenticação e não está incluído.
- Retenção, acesso ao player, política de revogação, recuperação após token consumido e restauração de backup exigem decisão/validação.
- Testes históricos (38 servidor, 6 cliente, 1 estático) não são evidência de produto pronto.
