export type RuntimeEnvironment = 'development' | 'test' | 'production';

export interface AppConfig {
  readonly nodeEnv: RuntimeEnvironment;
  readonly sessionSecret?: string;
  readonly audio: {
    readonly enabled: boolean;
    readonly serviceUrl?: string;
    readonly apiKey?: string;
    /** HMAC dos recibos confirm_generate (mesma chave do gateway). */
    readonly confirmationKey?: string;
    /** Chave escopada das ferramentas internas do agente (MCP). */
    readonly toolsKey?: string;
    readonly presetId?: string;
  };
  /** Fala do agente no chat (25/dez/2026): voz PT-BR pelo audio-service. */
  readonly chatVoice: {
    readonly enabled: boolean;
    readonly serviceUrl?: string;
    readonly apiKey?: string;
    readonly model?: string;
    readonly voice?: string;
    readonly format?: 'mp3' | 'wav';
    readonly timeoutMs?: number;
  };
  /** Gateway Hermes do atendimento (F3/T3.3); ausente fora de produção. */
  readonly gateway?: {
    readonly baseUrl: string;
    readonly apiKey: string;
    readonly profile: string;
  };
}

export type EnvInput = Readonly<Record<string, string | undefined>>;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function required(env: EnvInput, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new ConfigError(`${name} é obrigatório`);
  return value;
}

function parseBoolean(env: EnvInput, name: string, defaultValue: boolean): boolean {
  const raw = env[name];
  if (raw === undefined || raw === '') return defaultValue;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new ConfigError(`${name} deve ser "true" ou "false"`);
}

function parseNodeEnv(env: EnvInput): RuntimeEnvironment {
  const value = env.NODE_ENV ?? 'development';
  if (value === 'development' || value === 'test' || value === 'production') return value;
  throw new ConfigError('NODE_ENV deve ser development, test ou production');
}

/**
 * Lê apenas variáveis de ambiente. Não inicia servidores, não faz rede e
 * nunca registra valores de segredos.
 */
export function loadConfig(env: EnvInput = process.env): AppConfig {
  const nodeEnv = parseNodeEnv(env);
  const audioEnabled = parseBoolean(env, 'AUDIO_SERVICE_ENABLED', false);
  const sessionSecret = nodeEnv === 'production'
    ? required(env, 'SESSION_SECRET')
    : env.SESSION_SECRET?.trim() || undefined;

  let serviceUrl: string | undefined;
  let apiKey: string | undefined;
  let confirmationKey: string | undefined;
  let toolsKey: string | undefined;
  let presetId: string | undefined;
  if (audioEnabled) {
    serviceUrl = required(env, 'AUDIO_SERVICE_URL');
    apiKey = required(env, 'AUDIO_SERVICE_API_KEY');
    confirmationKey = required(env, 'VINHETA_CONFIRMATION_KEY');
    toolsKey = required(env, 'MEMORIAL_TOOLS_KEY');
    presetId = env.MEMORIAL_PRESET_ID?.trim() || 'velorio';
    let parsed: URL;
    try {
      parsed = new URL(serviceUrl);
    } catch {
      throw new ConfigError('AUDIO_SERVICE_URL deve ser uma URL válida');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new ConfigError('AUDIO_SERVICE_URL deve usar http ou https');
    }
    if (confirmationKey.length < 32) {
      throw new ConfigError('VINHETA_CONFIRMATION_KEY deve ter ao menos 32 caracteres');
    }
    if (confirmationKey === apiKey) {
      throw new ConfigError('VINHETA_CONFIRMATION_KEY deve ser distinta de AUDIO_SERVICE_API_KEY');
    }
    if (toolsKey.length < 32) {
      throw new ConfigError('MEMORIAL_TOOLS_KEY deve ter ao menos 32 caracteres');
    }
  }

  // F3/T3.3: gateway Hermes do perfil memorial-atendimento. Produção exige
  // URL + chave (fail-closed); fora de produção, ou os dois ou nenhum.
  const gatewayUrl = env.MEMORIAL_GATEWAY_URL?.trim() || undefined;
  const gatewayApiKey = env.MEMORIAL_GATEWAY_API_KEY?.trim() || undefined;
  let gateway: AppConfig['gateway'];
  if (nodeEnv === 'production') {
    if (!gatewayUrl) throw new ConfigError('MEMORIAL_GATEWAY_URL é obrigatório');
    if (!gatewayApiKey) throw new ConfigError('MEMORIAL_GATEWAY_API_KEY é obrigatório');
  }
  if (gatewayUrl || gatewayApiKey) {
    if (!gatewayUrl) throw new ConfigError('MEMORIAL_GATEWAY_URL é obrigatório');
    if (!gatewayApiKey) throw new ConfigError('MEMORIAL_GATEWAY_API_KEY é obrigatório');
    let parsedGateway: URL;
    try {
      parsedGateway = new URL(gatewayUrl);
    } catch {
      throw new ConfigError('MEMORIAL_GATEWAY_URL deve ser uma URL válida');
    }
    if (parsedGateway.protocol !== 'https:' && parsedGateway.protocol !== 'http:') {
      throw new ConfigError('MEMORIAL_GATEWAY_URL deve usar http ou https');
    }
    if (gatewayApiKey.length < 16) {
      throw new ConfigError('MEMORIAL_GATEWAY_API_KEY deve ter ao menos 16 caracteres');
    }
    gateway = {
      baseUrl: gatewayUrl.replace(/\/+$/, ''),
      apiKey: gatewayApiKey,
      profile: env.MEMORIAL_GATEWAY_PROFILE?.trim() || 'memorial-atendimento',
    };
  }

  // Fala do agente no chat: usa o mesmo audio-service da vinheta por padrão,
  // sem exigir a chave HMAC da vinheta. `MEMORIAL_CHAT_VOICE=off` desliga.
  const chatVoiceOff = ['off', 'false', '0'].includes((env.MEMORIAL_CHAT_VOICE_ENABLED ?? '').trim().toLowerCase());
  const chatVoiceForcedOn = ['on', 'true', '1'].includes((env.MEMORIAL_CHAT_VOICE_ENABLED ?? '').trim().toLowerCase());
  const chatVoiceUrl = env.MEMORIAL_CHAT_VOICE_URL?.trim() || serviceUrl || env.AUDIO_SERVICE_URL?.trim() || undefined;
  const chatVoiceKey = env.MEMORIAL_CHAT_VOICE_API_KEY?.trim() || apiKey || env.AUDIO_SERVICE_API_KEY?.trim() || undefined;
  // E1: modelo e voz SÃO configuração (nada de constante no código).
  const chatVoiceModel = env.MEMORIAL_CHAT_VOICE_MODEL?.trim() || undefined;
  const chatVoiceName = env.MEMORIAL_CHAT_VOICE?.trim() || undefined;
  const chatVoiceFormat = env.MEMORIAL_CHAT_VOICE_FORMAT === 'wav' ? 'wav' : 'mp3';
  const chatVoiceTimeoutMs = Number(env.MEMORIAL_CHAT_VOICE_TIMEOUT_MS ?? 20000);
  if (chatVoiceForcedOn && (!chatVoiceUrl || !chatVoiceKey || !chatVoiceModel || !chatVoiceName)) {
    throw new ConfigError(
      'MEMORIAL_CHAT_VOICE_ENABLED=true exige MEMORIAL_CHAT_VOICE_URL (ou AUDIO_SERVICE_URL), a chave de API, ' +
      'MEMORIAL_CHAT_VOICE_MODEL (ex.: phonon-v1) e MEMORIAL_CHAT_VOICE (voz, ex.: Davi)',
    );
  }
  const chatVoiceEnabled = !chatVoiceOff && Boolean(chatVoiceUrl && chatVoiceKey && chatVoiceModel && chatVoiceName);
  if (chatVoiceEnabled) {
    let parsedVoice: URL;
    try {
      parsedVoice = new URL(chatVoiceUrl as string);
    } catch {
      throw new ConfigError('MEMORIAL_CHAT_VOICE_URL deve ser uma URL válida');
    }
    if (parsedVoice.protocol !== 'https:' && parsedVoice.protocol !== 'http:') {
      throw new ConfigError('MEMORIAL_CHAT_VOICE_URL deve usar http ou https');
    }
  }

  return {
    nodeEnv,
    sessionSecret,
    audio: { enabled: audioEnabled, serviceUrl, apiKey, confirmationKey, toolsKey, presetId },
    chatVoice: {
      enabled: chatVoiceEnabled,
      serviceUrl: chatVoiceEnabled ? (chatVoiceUrl as string).replace(/\/+$/, '') : undefined,
      apiKey: chatVoiceEnabled ? chatVoiceKey : undefined,
      model: chatVoiceModel,
      voice: chatVoiceName,
      format: chatVoiceFormat,
      timeoutMs: Number.isFinite(chatVoiceTimeoutMs) && chatVoiceTimeoutMs > 0 ? chatVoiceTimeoutMs : 20000,
    },
    gateway,
  };
}
