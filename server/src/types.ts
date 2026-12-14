import { createHash, randomBytes, randomUUID } from 'node:crypto';

export type SessionStatus = 'collecting' | 'awaiting_confirmation' | 'confirmed' | 'generating' | 'done';
export type JobStatus = 'pending_dispatch' | 'queued' | 'running' | 'done' | 'failed';

/** Motor de síntese permitido no escopo R3. Fish fica bloqueado por decisão R3/F4. */
export type VoiceEngine = 'omnivoice';

export interface CardData {
  nome: string;
  nascimento: string;
  falecimento: string;
  cidade: string;
  velorio: string;
  sepultamento: string;
  mensagem: string;
  /** Legado: rótulo da voz para sessões anteriores. R3 cobra a combinação explícita abaixo. */
  voz: string;
  /** Modo padrão PT-BR: nenhum voice_id é inventado. */
  voice_profile_id?: string;
  voice_revision?: number;
  engine?: VoiceEngine;
}

export interface CardAction {
  id: 'confirm_generate' | 'edit_info';
  label: string;
  action: 'generate' | 'edit';
}

export interface ConfirmationCard {
  type: 'confirmation_card';
  data: CardData;
  data_version: number;
  data_hash: string;
  actions: CardAction[];
}

export interface MemorialSession {
  session_id: string;
  data_version: number;
  status: SessionStatus;
  data?: CardData;
  /** Hash SHA-256 do token de sessão; o valor bruto nunca é persistido. */
  session_token_hash: string;
  /** Hash SHA-256 do token de confirmação ativo; undefined quando não há confirmação válida. */
  confirmation_token_hash?: string;
  confirmation_data_hash?: string;
  confirmation_data_version?: number;
  confirmation_expires_at?: string;
  confirmed_at?: string;
  /** Registro do último consumo (para replay idempotente). */
  consumed_confirmation_token_hash?: string;
  consumed_confirmation_data_version?: number;
  consumed_confirmation_data_hash?: string;
  consumed_job_id?: string;
  created_at: string;
  updated_at: string;
}

export interface ArtifactMetadata {
  artifact_id: string;
  content_type: string;
  size: number;
  sha256: string;
  created_at: string;
}

export interface JobArtifact {
  artifact_id: string;
  content_type: string;
  duration_ms?: number;
}

export interface MemorialJob {
  job_id: string;
  session_id: string;
  data_version: number;
  data_hash: string;
  idempotency_key: string;
  status: JobStatus;
  provider_job_id?: string;
  created_at: string;
  updated_at: string;
  artifacts?: JobArtifact[];
  error?: string | null;
}

export type ApiErrorCode =
  | 'invalid_data'
  | 'invalid_session'
  | 'forbidden'
  | 'method_not_allowed'
  | 'not_found'
  | 'version_conflict'
  | 'incomplete_data'
  | 'stale_version'
  | 'confirmation_required'
  | 'stale_confirmation'
  | 'confirmation_mismatch'
  | 'job_not_found'
  | 'artifact_not_found'
  | 'audio_unavailable'
  | 'atendimento_unavailable';

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly httpStatus: number;
  readonly details?: Record<string, unknown>;

  constructor(code: ApiErrorCode, message: string, httpStatus: number, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

const DATE_RE = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const VOICE_RE = /^voz-solene-(masculina|feminina)$/;
const VOICE_ENGINES: readonly VoiceEngine[] = ['omnivoice'];
export const CONFIRMATION_TTL_MS = 15 * 60 * 1000;

export type VoiceSelection =
  | { mode: 'default_pt_br' }
  | { mode: 'catalog'; voice_profile_id: string; voice_revision: number; engine: VoiceEngine };

export type VoiceCatalogStatus = 'pendente' | 'homologado' | 'revogado';

export interface VoiceProfile {
  voice_profile_id: string;
  label: string;
  voice_revision: number;
  engine: VoiceEngine;
  status: VoiceCatalogStatus;
}

export interface PublicVoice {
  voice_profile_id: string;
  label: string;
  voice_revision: number;
  engine: VoiceEngine;
}

export interface VoiceCatalog {
  listPublicVoices(): PublicVoice[];
  getVoice(voiceProfileId: string): VoiceProfile | undefined;
  hasHomologatedVoices(): boolean;
}

/**
 * Modo explícito do card. Sem `voice_profile_id`/revisão/motor, o modo é PT-BR padrão
 * (não se inventa um voice_id). Com qualquer um dos três, todos são obrigatórios e o
 * resultado é uma seleção de catálogo.
 */
export function resolveVoiceSelection(data: CardData): VoiceSelection {
  const profile = data.voice_profile_id;
  const revision = data.voice_revision;
  const engine = data.engine;
  const hasProfile = profile !== undefined && profile !== null;
  const hasRevision = revision !== undefined && revision !== null;
  const hasEngine = engine !== undefined && engine !== null;
  if (!hasProfile && !hasRevision && !hasEngine) return { mode: 'default_pt_br' };
  if (!hasProfile || !hasRevision || !hasEngine) {
    throw new ApiError('invalid_data', 'Seleção de voz incompleta: voice_profile_id, voice_revision e engine devem ser fornecidos juntos', 422);
  }
  if (!Number.isInteger(revision) || (revision as number) < 1) {
    throw new ApiError('invalid_data', 'voice_revision deve ser inteiro >= 1', 422);
  }
  if (!VOICE_ENGINES.includes(engine as VoiceEngine)) {
    throw new ApiError('invalid_data', 'engine de voz não suportado', 422);
  }
  return {
    mode: 'catalog',
    voice_profile_id: profile,
    voice_revision: revision,
    engine,
  };
}

function toEpochDay(value: string): number {
  const [day, month, year] = value.split('/').map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

function isValidCalendarDate(value: string): boolean {
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const candidate = new Date(Date.UTC(year, month - 1, day));
  return (
    candidate.getUTCFullYear() === year &&
    candidate.getUTCMonth() === month - 1 &&
    candidate.getUTCDate() === day
  );
}

function canonicalize(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (value === null || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value instanceof Date) {
    throw new TypeError('Datas devem ser strings DD/MM/AAAA; Date não é aceito no hash canônico');
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const inner = canonicalize(record[key]);
      if (inner !== undefined) out[key] = inner;
    }
    return out;
  }
  throw new TypeError(`Tipo não suportado no hash canônico: ${typeof value}`);
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

export function hashToken(token: string): string {
  return sha256Hex(token);
}

export function validateCardData(data: unknown): asserts data is CardData {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new ApiError('invalid_data', 'Dados do card inválidos', 422);
  }
  const record = data as Record<string, unknown>;
  const required: Array<keyof CardData> = [
    'nome',
    'nascimento',
    'falecimento',
    'cidade',
    'velorio',
    'sepultamento',
    'mensagem',
    'voz',
  ];
  for (const field of required) {
    const value = record[field];
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new ApiError('invalid_data', `Campo obrigatório ausente ou vazio: ${field}`, 422);
    }
  }
  if (!isValidCalendarDate(record.nascimento as string)) {
    throw new ApiError('invalid_data', 'nascimento deve ser DD/MM/AAAA válido', 422);
  }
  if (!isValidCalendarDate(record.falecimento as string)) {
    throw new ApiError('invalid_data', 'falecimento deve ser DD/MM/AAAA válido', 422);
  }
  if (toEpochDay(record.falecimento as string) < toEpochDay(record.nascimento as string)) {
    throw new ApiError('invalid_data', 'falecimento não pode ser anterior ao nascimento', 422);
  }
  if (!VOICE_RE.test(record.voz as string)) {
    throw new ApiError('invalid_data', 'voz deve ser voz-solene-masculina ou voz-solene-feminina', 422);
  }
  // Valida a combinação explícita de voz (modo padrão ou catálogo). Sem catálogo,
  // o atendimento/serviço decide se o modo padrão é permitido; aqui só a forma.
  resolveVoiceSelection(data as CardData);
}

export function computeDataHash(data: CardData): string {
  validateCardData(data);
  return sha256Hex(canonicalJson(data));
}

export function buildCard(data: CardData, dataVersion: number): ConfirmationCard {
  validateCardData(data);
  if (!Number.isInteger(dataVersion) || dataVersion < 1) {
    throw new ApiError('invalid_data', 'data_version deve ser inteiro >= 1', 422);
  }
  return {
    type: 'confirmation_card',
    data: { ...data },
    data_version: dataVersion,
    data_hash: computeDataHash(data),
    actions: [
      { id: 'confirm_generate', label: '✓ Tudo certo, gerar vinheta', action: 'generate' },
      { id: 'edit_info', label: '✎ Alterar dados', action: 'edit' },
    ],
  };
}

export function assertValidCard(value: unknown): asserts value is ConfirmationCard {
  if (value === null || typeof value !== 'object') {
    throw new ApiError('invalid_data', 'Card inválido', 422);
  }
  const card = value as Partial<ConfirmationCard>;
  if (card.type !== 'confirmation_card') {
    throw new ApiError('invalid_data', 'type do card deve ser confirmation_card', 422);
  }
  if (!Number.isInteger(card.data_version) || (card.data_version as number) < 1) {
    throw new ApiError('invalid_data', 'data_version do card inválida', 422);
  }
  validateCardData(card.data);
  const expected = computeDataHash(card.data as CardData);
  if (card.data_hash !== expected) {
    throw new ApiError('invalid_data', 'data_hash do card não confere com data', 422);
  }
  if (!Array.isArray(card.actions) || card.actions.length < 2) {
    throw new ApiError('invalid_data', 'actions do card inválidas', 422);
  }
  const hasGenerate = card.actions.some(
    (a) => a && a.id === 'confirm_generate' && a.action === 'generate',
  );
  const hasEdit = card.actions.some((a) => a && a.id === 'edit_info' && a.action === 'edit');
  if (!hasGenerate || !hasEdit) {
    throw new ApiError('invalid_data', 'actions do card inválidas', 422);
  }
}

export function newSessionId(): string {
  return `mem_sess_${randomBytes(16).toString('hex')}`;
}

export function newSessionToken(): string {
  return `mem_tok_${randomBytes(24).toString('hex')}`;
}

export function newConfirmationToken(): string {
  return `mem_ct_${randomBytes(24).toString('hex')}`;
}

export function newJobId(): string {
  return `mem_job_${randomUUID().replace(/-/g, '')}`;
}

export function computeIdempotencyKey(sessionId: string, dataVersion: number, dataHash: string): string {
  return sha256Hex(`${sessionId}:${dataVersion}:${dataHash}`);
}
