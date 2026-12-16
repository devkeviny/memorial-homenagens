# Memorial 005 — Especificação integrada (Spec Kit)

**Status:** proposta documental incremental; nenhuma implementação autorizada. Destino lógico posterior: `specs/005-memorial-ptbr/`.
**Fontes únicas:** `brief.md`, `audio.md` e `atendimento.md` desta pasta. Evidências citadas são históricas e não foram revalidadas.
**Regra de condução:** uma etapa por vez, terminando em evidência verificável + OK explícito de Kevinny. Nada de áudio, contato com serviços/perfis, segredos ou publicação nesta missão.

## 1. Objetivo e limites
- Oferecer conversa de coleta e homenagem digital com card revisável, artes, histórico e, somente se aprovado, narração PT-BR por voz brasileira clonada administrativamente.
- O `memorial-api` será a única borda entre navegador, perfil de atendimento isolado e `audio-service`; React nunca chama esses serviços diretamente.
- O perfil `memorial-atendimento` somente conversa/coleta: sem terminal, memória global, geração, clone ou acesso ao áudio.
- Vozes vêm de locutores brasileiros com autorização documentada, fornecidos administrativamente por Kevinny; **nunca** de familiares, visitantes, microfone de ditado ou upload público.
- Fora de escopo desta especificação: executar código, alterar infraestrutura, gerar/ouvir áudio, provisionar credenciais, recuperar dados por conta própria ou publicar.

## 2. Fatos históricos × propostas
### 2.1 Fatos relatados, ainda não revalidados
- Repositório histórico `devkeviny/memorial-homenagens`: React 19, Vite, TypeScript estrito, Node + `node:sqlite`; `main` observada `a49f189`.
- Checkpoint relatado: 12 commits locais, último `8dbde3aa84446f0f264d3f41f6725ab5a6deadeb` (T7B2), sem push; worktree `/tmp/hermes-memorial-api-t7` não encontrada na retomada.
- Staging `14f3abb`, Git `83a1c81` e diff parcial do Histórico são pistas de fonte/revisão, não prova de disponibilidade, ancestralidade ou perda.
- Testes relatados no checkpoint: 38 servidor, 6 cliente com mock, 1 estático e build; não reproduzidos nesta tarefa e insuficientes para declarar produto pronto.
- T1–T6: contratos/stores Memory/SQLite, confirmação, serviços fake, jobs fake/desativados e handlers soltos; runtime HTTP e integração ainda não comprovados.
- Gateway multiplex histórico: `POST http://127.0.0.1:8642/p/memorial-atendimento/v1/chat/completions`; perfil em `served_profiles`, listener somente loopback.
- Em 11/12, `.env` do perfil não tinha `API_SERVER_KEY` (401); gateway inacessível de Vercel/internet. Isso não comprova o estado atual.
- Contrato documental do `audio-service` descreve cadastro/listagem/exclusão de vozes, síntese por referência e jobs com download tokenizado de uso único; comportamento atual não foi inspecionado.
- Relatos históricos indicam OmniVoice local em CPU, jobs/resultados efêmeros (TTL 1800 s) e volumes nomeados para vozes/modelos; restart/restore não foram testados.
- Supabase anterior foi relatado indisponível; não há autorização para recriá-lo ou executar `DELETE` amplo.
### 2.2 Propostas abertas (não são fatos nem aprovação)
- [ ] Adotar `memorial-api` como borda única e montar runtime HTTP antes de validar fluxos integrados.
- [ ] Usar SQLite em volume no Coolify, backup cifrado restaurável e rewrite Vercel HTTPS; topologia e retenção dependem de OK.
- [ ] Criar catálogo privado de vozes versionadas `pendente`/`homologado`/`revogado`, sem pré-seleção e sem voz padrão.
- [ ] Priorizar OmniVoice local; Fish permanece bloqueado até compatibilidade **local** comprovada e autorização separada.
- [ ] Definir retenção alinhada à promessa de 7 dias, acesso ao player, exclusão/revogação e tratamento de falha após token consumido.
- [ ] Confirmar rotação da antiga credencial exposta sem acessá-la; provisionar novas credenciais apenas em etapa autorizada.

## 3. Jornadas e requisitos funcionais
### 3.1 Atendimento e retomada
- [ ] Navegador chama somente `POST /api/memorial/chat`; `memorial-api` chama o perfil isolado por canal privado autenticado (`POST /p/memorial-atendimento/v1/chat/completions`, contrato interno de `atendimento.md` não exposto ao navegador).
- [ ] Backend mapeia `atendimento_id` interno para `X-Hermes-Session-Id`/`X-Hermes-Session-Key`, persistindo o ID devolvido; navegador nunca fornece esses identificadores.
- [ ] MVP propõe `stream:false`, timeout de conexão 10 s/leitura 120 s, no máximo 1 retry idempotente em 5xx/timeout e nenhum retry cego em 4xx.
- [ ] No retorno interno do perfil, validar JSON e card: `atendimento_id`, `session_id`, `etapa`, `mensagem`, `coleta[]`, `pendencias[]`, `requer_confirmacao`, `versao_confirmacao?`, `audio:{habilitado:false,status:"desligado"}`; mapear para o envelope público `{reply,state,data_version,status,confirmation_card?}`.
- [ ] Rejeitar campos extras de geração/áudio; resposta inválida ou falha do gateway vira erro sanitizado (`atendimento_unavailable`, `invalid_atendimento_response`, ou `session_reset` quando sessão do gateway expirar e for recriada), sem stack, headers, chaves ou retry cego.
- [ ] Retomada após reinício deve preservar a sessão ou sinalizar quebra de continuidade explicitamente.
### 3.2 Card, dados e confirmação
- [ ] Manter contrato histórico sob `/api/memorial`: sessões, chat, `PATCH .../data`, `POST .../confirm`, `POST /vinheta/generate`, jobs e artefatos canônicos; reconciliar com o runtime antes de codificar.
- [ ] `CardData`: nome, nascimento, falecimento, cidade, velório, sepultamento, mensagem e voz selecionada (`voice_profile_id`, `voice_revision`, `engine`); calcular idade ao falecer, revisar voz, horários `America/Sao_Paulo`, roteiro solene PT-BR, sem inventar dados.
- [ ] Servidor retorna `confirmation_card.data`; UI não deve consumir card plano antigo. Edição de qualquer campo, inclusive voz, invalida confirmação por versão + hash canônico.
- [ ] Confirmação server-side, explícita e de uso único vincula sessão, versão/hash do conteúdo exibido, voz homologada + versão, motor, finalidade e prazo.
- [ ] Estados de sessão: `collecting`/`awaiting_confirmation`/`confirmed`/`generating`/`done`; jobs: `pending_dispatch`/`queued`/`running`/`done`/`failed`; mapear estados externos sem ambiguidade.
### 3.3 Vozes e geração (todas as etapas futuras e gated)
- [ ] Cadastro administrativo privado com gravação autorizada, consentimento/escopo versionados, proveniência, retenção, validação de formato/tamanho/duração e transcrição de referência protegida.
- [ ] Homologação por escuta de Kevinny/avaliador autorizado, com texto fictício contendo nomes, datas, horários e cidades; registrar avaliador, data, resultado e revisão. `language=pt-BR` ou nome não prova sotaque.
- [ ] Seleção explícita de voz homologada pelo usuário; revogação bloqueia novos jobs. Política sobre artefatos anteriores permanece decisão aberta.
- [ ] Áudio desligado por padrão (`AUDIO_SERVICE_ENABLED=false` ou equivalente): zero chamadas com flag off, sem confirmação, confirmação expirada/adulterada/repetida/stale, perfil não homologado/revogado ou referência inválida.
- [ ] Backend explicita motor/perfil ao gateway; worker falha fechado, sem voz padrão, fallback, troca de motor, `voice_design` substituto ou upload externo. Egress deve ser negado por política auditável.
- [ ] Idempotência verificada antes de consumir confirmação: duplo clique/concorrência retorna o mesmo job (`202`, `replayed:true`) após conferir posse; nunca novo dispatch.
- [ ] Validar/consumir token curto e inserir job na mesma transação, com unicidade por sessão + versão + hash; despachar somente após commit.
- [ ] Indisponibilidade prévia conhecida retorna `503 audio_unavailable`, sem consumo nem job; falha pós-commit é distinta e recuperável de forma explícita.
- [ ] Download do provedor é efêmero/único: backend baixa por canal privado, valida mídia/tamanho/hash, grava atomicamente com posse e só então marca pronto. Token nunca vai ao browser, logs ou analytics.
- [ ] Player usa endpoint próprio autorizado e bytes persistidos; nunca chime, duração inventada, `speechSynthesis` ou player em erro. Falha após consumir token não regenera sem decisão/nova confirmação.
- [ ] Narração pura e mixagem/trilha autorizada são validações separadas, cada uma com proteção e aprovação próprias.
### 3.4 UI, foto, artes, histórico, microfone e Pix
- [ ] Restaurar no Chat: anexo de foto, artes, reprodução/download quando `done`, consulta de geração manual, hidratação de sessão ao recarregar e tratamento de erros sem estado antigo do card.
- [ ] Histórico deixa de ser só local: gravar novas homenagens no servidor, recuperar sessão/homenagens e permitir replay de download persistido.
- [ ] Microfone serve apenas para ditado, com texto alternativo e permissão/erro acessíveis; nunca captura referência de voz nem aciona geração sozinho.
- [ ] Editor/artes: restaurar editor de foto de perfil, download Feed 1080×1440 e Stories 1080×1920 com margem segura de 150 px; validar navegação real e mobile.
- [ ] Doe Pix na barra, sem flutuante duplicado; não condicionar homenagem a pagamento.
- [ ] Não presumir produção atualizada; toda integração precisa de verificação no runtime e evidência visual real.

## 4. Recuperação do checkpoint local (sem presumir perda)
- [ ] Localizar e preservar objetos Git, fontes, staging, worktrees e diffs antes de qualquer reconstrução; registrar caminhos, SHAs e hashes.
- [ ] Verificar identidade/ancestralidade entre `a49f189`, `8dbde3aa…`, `14f3abb` e `83a1c81`; ausência de caminho não prova perda.
- [ ] Se faltarem deltas, reconstruir somente o ausente em novo SHA, preservando evidências; nunca reescrever ou apagar o checkpoint para “limpar”.
- [ ] Revisar o delta recuperado/reconstruído e reproduzir toolchain/testes em saída limpa antes de avançar; números históricos não substituem execução futura.

## 5. Segurança, privacidade, retenção e backup
- [ ] Segredos somente no backend/perfil autorizado: `MEMORIAL_GATEWAY_API_KEY` recebe a chave do perfil; `API_SERVER_KEY` forte (≥32 bytes aleatórios) é provisionada só em etapa própria.
- [ ] Nunca expor `OMNIROUTE_*`, `AUDIO_API_KEY`, tokens de download ou chaves no frontend/logs; canal privado backend→gateway com allowlist, sem publicar `127.0.0.1:8642`.
- [ ] Sessão Bearer opaca, autorização/posse em toda leitura/escrita e isolamento A/B; rejeitar IDs com CRLF/path e >256 caracteres.
- [ ] Referências, consentimentos, resultados, jobs e logs têm retenção separada; exclusão verificável inclui temporários/cópias e alcança backups por política documentada.
- [ ] Backup consistente de SQLite (inclusive WAL) + arquivos, cifrado, com acesso restrito, cópia fora do host e restore testado; volume nomeado não é backup.
- [ ] Nenhum cron, rotação, restore ou alteração de agendamento é executado por esta especificação.

## 6. Critérios de aceite e gates de publicação
- CT01: sem confirmação → 409 e zero chamadas; CT02: edição inclusive voz invalida por versão/hash.
- CT03: player real somente `done`, URL canônica de bytes persistidos; CT04: conversa real, coleta parcial e card; CT05: persistência/replay de download.
- CT06: duplo clique/concorrência → mesmo job `202 replayed:true`; Bearer inválido → 401; posse obrigatória antes de replay/leitura.
- Testes negativos de flag off, confirmação, fallback/egress, referências, revogação, worker direto, isolamento de sessão, schema/extras, timeout e indisponibilidade.
- Testes futuros de restart, TTL, falha intermediária, download único, restore consistente, exclusão/revogação e proteção de rotas/rede.
- E2E/visual: navegação real mobile, foto, editor/artes, histórico, microfone/texto alternativo, Pix, player e erros; screenshots reais de produção somente após deploy autorizado.
- Homologação de timbre/sotaque por escuta autorizada, separada de cadastro e de uso; sem amostra ou inferência nesta etapa.
- Gates finais e separados: OK de recuperação/revisão; OK de runtime; OK de voz/escuta; OK de retenção/backup; OK de merge; OK de deploy; smoke de produção + rollback.
- Publicação só após aprovações explícitas; nenhum gate é presumido pelo texto, por teste histórico ou por build verde.

## 7. Decisões que exigem Kevinny
Papéis e escopo de consentimento/revogação; vozes e textos de homologação; prazos por classe de dado; acesso ao player; falha pós-token; topologia privada e credenciais; retenção de 7 dias; política de backup/exclusão; compatibilidade local e eventual autorização do Fish; momento de merge/deploy/rollback.