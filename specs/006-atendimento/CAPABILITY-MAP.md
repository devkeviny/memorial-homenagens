# Capability Map: Atendimento do Memorial — Fase "Spec + Correção" (28/12/2026)

Initiative: atendimento conversacional do Memorial de Homenagens (chat do site,
memorial-api, agente gateway, audio-service).

## Estado verificado hoje (base main@5b37ef8)

- **No ar:** variante B (PRs #17 audio-service + #24 merged, deploy Coolify OK),
  fecho com nome, fallback de música, revisão visual (#23 merged).
- **Já merged e citado como pendente no cartão** (atualização de estado):
  PR #10 (texto "Nota de falecimento" + versão do roteiro no hash) — merged 27/12 16:12.
  PR #16 (reenvio da mensagem do visitante + microfone escondido) — merged 26/12.
  PRs #25/#26 (tipo_peca e apelido no envelope + guard) — merged.
- **Baseline de provas desta spec:** `npm run test:server` = 206/206 pass,
  `npm run test:client` = 124/124 pass, `npm run build` verde.
- Revisor adversarial (t_91f24f28) em execução — achados dele entram como
  correção em PRs destes módulos, sem mudar o escopo da spec.

## Capability Map

| Módulo | Responsabilidade | Depende de |
|---|---|---|
| chat-flow | Fluxo do atendimento: tipos de peça, reinício, recusa, erro/reenvio | session-auth |
| chat-security | Rate limit, validação de entrada, headers/CORS, dados do falecido | session-auth |
| session-auth | Emissão e autenticação de sessão/token, posse de recursos | — |
| voice-upload | Áudio do visitante no chat (Whisper Groq via OmniRoute) | session-auth, chat-security |
| retention | TTL 7 dias: sessões, conversas, artefatos e órfãos | — |
| release | Publicação por PR com teste de prova + smoke em produção | todos |

Build order: session-auth → chat-security → chat-flow → voice-upload → retention → release.

Módulos session-auth/retention já têm implementação sólida no ar: para eles a
spec abaixo define **auditoria de prova**, não mudança.

## Decisões já tomadas (vale para todos os módulos)

1. **Card único de confirmação** permanece; "tipos de peça" (nota de falecimento /
   aviso de horário / aviso de sepultamento) **não** criam cards diferentes —
   são tipo do texto narrado (`tipo_peca`, já no envelope desde PR #25/#26).
   A 2ª vinheta na mesma sessão usa PATCH nos dados + nova confirmação.
2. **PRs separadas por frente** (um módulo ou sub-escopo por PR), cada uma com
   teste de prova no diff; merge/deploy autorizado sem nova consulta (Kevinny).
3. **Revisão do Kevinny só se o escopo mudar.** O escopo abaixo é o do cartão.
4. Sem segredos em log/payload/nota: logs só metadados enumerados (`safeLog`).
5. Prazo: cada frente landa na semana de 28/12–02/01, na ordem do build order.
