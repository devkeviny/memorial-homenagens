import type { CardData } from '../types.js';

export interface CreateSessionResult {
  session: import('../types.js').MemorialSession;
  session_token: string;
}

export type ConfirmResult =
  | {
      status: 'confirmed';
      confirmation_token: string;
      /** Recibo público da confirmação (o agente o apresenta à ferramenta). */
      receipt_id: string;
      data_version: number;
      data_hash: string;
      confirmed_at: string;
    }
  | { status: 'not_found' };

export type UpdateDataResult =
  | { status: 'updated'; session: import('../types.js').MemorialSession }
  | { status: 'not_found' }
  | { status: 'version_conflict'; current_version: number };

export type BeginGenerationResult =
  | { status: 'created'; job: import('../types.js').MemorialJob; replayed: false }
  | { status: 'existing'; job: import('../types.js').MemorialJob; replayed: true }
  | { status: 'rejected'; error: import('../types.js').ApiError };

export interface CreateJobTxInput {
  sessionId: string;
  sessionToken: string;
  dataVersion: number;
  /**
   * Caminho do visitante (clique no card): token bruto da confirmação.
   * Exatamente um entre confirmationToken e receiptId.
   */
  confirmationToken?: string;
  /**
   * Caminho do agente (ferramenta gerar_vinheta): recibo público emitido
   * na confirmação. A trava é a mesma — hash/versão/expiração conferem
   * dentro da transação; só muda a credencial apresentada.
   */
  receiptId?: string;
  audioEnabled: boolean;
  now?: string;
  /**
   * Callback executado dentro da mesma transação/imutável estado, antes de consumir
   * a confirmação e inserir o job. Serve para revalidar voz (homologada, combinação
   * perfil+revisão+motor) sem abrir nova janela entre validação e escrita.
   */
  beforeCommit?: (data: CardData) => void;
}

export type ChatAudioStatus = 'pending' | 'ready' | 'unavailable';

export interface ChatAudioRecord {
  audio_key: string;
  session_id: string;
  status: ChatAudioStatus;
  artifact_id?: string | null;
  engine?: string | null;
  voice?: string | null;
  reason?: string | null;
  created_at?: string;
  /** Última transição de estado (base do TTL do cache de falha). */
  updated_at?: string | null;
}

export interface PurgeArtifactRef {
  artifact_id: string;
  content_type: string;
}

export interface PurgeOptions {
  /** ISO UTC: sessões/artefatos com recência anterior a este instante expiram. */
  cutoff: string;
}

export interface PurgeResult {
  cutoff: string;
  sessions_removed: number;
  chat_removed: number;
  chat_progress_removed: number;
  jobs_removed: number;
  artifacts_removed: number;
  /** Artefatos cujo metadado saiu; o chamador remove os arquivos do disco. */
  artifacts: PurgeArtifactRef[];
}

export interface SessionStore {
  readonly kind: 'memory' | 'sqlite';
  /**
   * C5/SPEC 007: `deviceId` é a âncora anônima do dispositivo (header
   * `x-memorial-device-id`, já validado pelo chamador). Sempre opcional.
   */
  createSession(now?: string, deviceId?: string): CreateSessionResult;
  getSession(sessionId: string): import('../types.js').MemorialSession | undefined;
  authenticate(sessionId: string, sessionToken: string): boolean;
  /** Lookup por hash de token (Bearer opaco); não expõe hash. */
  findSessionByToken(tokenHash: string): import('../types.js').MemorialSession | undefined;
  /**
   * C5/SPEC 007: sessões ancoradas no mesmo dispositivo anônimo (mais
   * recentes primeiro). Base do histórico permanente do navegador.
   */
  listSessionsByDevice(deviceId: string): import('../types.js').MemorialSession[];
  updateCardData(
    sessionId: string,
    sessionToken: string,
    data: import('../types.js').CardData,
    expectedVersion: number,
    now?: string,
  ): UpdateDataResult;
  confirm(
    sessionId: string,
    sessionToken: string,
    dataVersion: number,
    now?: string,
  ): ConfirmResult;
  /** Busca por (session_id, idempotency_key) sem efeitos colaterais. */
  findJob(sessionId: string, idempotencyKey: string): import('../types.js').MemorialJob | undefined;
  /**
   * Transação única: revalida token, consome e insere job; se a chave
   * idempotente já existir, apenas devolve o job (sem consumir token).
   * Nunca chama JobPort.
   */
  createJobWithConsumedToken(input: CreateJobTxInput): BeginGenerationResult;
  markJobDispatched(
    jobId: string,
    providerJobId: string,
    status: 'queued' | 'running' | 'done' | 'failed',
    now?: string,
    artifacts?: import('../types.js').JobArtifact[],
  ): import('../types.js').MemorialJob;
  getJob(jobId: string, sessionToken?: string): import('../types.js').MemorialJob | undefined;
  listJobs(sessionId: string): import('../types.js').MemorialJob[];
  /** Sessão dona de um recibo de confirmação ativo (caminho das ferramentas). */
  findSessionByReceipt(receiptId: string): import('../types.js').MemorialSession | undefined;
  /**
   * Grava a música confirmada: com card completo, versiona e invalida a
   * confirmação anterior (CT02); sem card, entra no progresso da conversa.
   */
  setMusicSelection(
    sessionId: string,
    sessionToken: string,
    musica: import('../types.js').MusicSelection | null,
    now?: string,
  ): { session: import('../types.js').MemorialSession; versioned: boolean };
  /** Mesmo efeito sem token de sessão (caminho interno das ferramentas). */
  setMusicSelectionBySession(
    sessionId: string,
    musica: import('../types.js').MusicSelection | null,
    now?: string,
  ): { session: import('../types.js').MemorialSession; versioned: boolean };
  /**
   * Job de ajuste de apresentação sobre um job concluído da mesma sessão.
   * Idempotente por (job original + overrides canônicos).
   */
  createAdjustmentJob(input: {
    sessionId: string;
    sourceJobId: string;
    overrides: Record<string, number>;
    now?: string;
  }): BeginGenerationResult;
  /** Jobs que o poller precisa acompanhar (pending_dispatch/queued/running). */
  listActiveJobs(): import('../types.js').MemorialJob[];
  completeJob(
    jobId: string,
    input: {
      artifacts: import('../types.js').JobArtifact[];
      renderId?: string;
      engineUsed?: string;
      metrics?: Record<string, unknown>;
      now?: string;
    },
  ): import('../types.js').MemorialJob;
  failJob(jobId: string, errorCode: string, now?: string): import('../types.js').MemorialJob;
  /**
   * Fala do agente no chat (25/dez/2026): estado do áudio da resposta.
   * `audioKey` é derivado de sessão + texto da resposta (idempotente).
   */
  upsertChatAudio(entry: { audioKey: string; sessionId: string; status: ChatAudioStatus }): ChatAudioRecord;
  getChatAudio(audioKey: string): ChatAudioRecord | undefined;
  completeChatAudio(audioKey: string, input: { artifactId: string; engine: string; voice: string }): void;
  failChatAudio(audioKey: string, reason: string): void;
  /** Posse do artefato de fala do chat (rota de download dos artefatos). */
  sessionOwnsChatAudio(sessionId: string, artifactId: string): boolean;
  /**
   * Quantas falas da sessão estão vivas (`pending`/`ready`) — é a base da cota
   * (B1/N2 do parecer): recusas e falhas não gastam a cota, senão uma rajada
   * deixa a própria sessão muda e um motor fora do ar bloqueia para sempre.
   */
  countChatAudio(sessionId: string): number;
  /**
   * Abre o atendimento sem "mensagem do visitante": grava só a fala do agente
   * (a abertura é do agente — E2 do parecer).
   */
  appendAssistantMessage(
    sessionId: string,
    token: string,
    version: number,
    reply: string,
  ): import('../types.js').MemorialSession;
  /**
   * Expurgo de retenção (R3 §1): remove sessões expiradas (recência anterior ao
   * corte) com seus filhos e artefatos sem referência restante; sessões com job
   * em andamento são preservadas.
   */
  purgeExpired(options: PurgeOptions): PurgeResult;
  close(): void;
}
