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
    enabled: boolean;
    /** Onde a fala é sintetizada: sidecar Phonon do Memorial ou audio-service. */
    engine: 'phonon' | 'audio-service';
    serviceUrl?: string;
    apiKey?: string;
    model?: string;
    voice?: string;
    format?: 'mp3' | 'wav';
    timeoutMs?: number;
  };
  /** Transcrição do áudio do visitante (spec 006 Task 5): Whisper Groq via OmniRoute. */
  readonly whisper?: {
    readonly baseUrl: string;
    readonly apiKey: string;
    readonly model: string;
  };
  /** Gateway Hermes do atendimento (F3/T3.3); ausente fora de produção. */
  readonly gateway?: {
    readonly baseUrl: string;
    readonly apiKey: string;
    readonly profile: string;
  };
  /**
   * Supabase do histórico por usuário (C3/SPEC 007 RF5). Ausente = porta
   * desligada: as rotas de login/histórico do usuário respondem 503 e o
   * fallback anônimo segue sozinho (fail-closed, sem quebrar o servidor).
   */
  readonly supabase?: {
    readonly baseUrl: string;
    readonly publishableKey: string;
    readonly secretKey: string;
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
  // Motor do chat (25/dez/2026): `phonon` = sidecar `memorial-voice` do Memorial
  // (ptts + gradium/phonon-40m-pt, voz Davi); `audio-service` = o adaptador de
  // sempre. Ausente ⇒ audio-service quando houver URL/chave de serviço, senão
  // phonon quando houver MEMORIAL_VOICE_URL.
  const chatVoiceEngineRaw = (env.MEMORIAL_CHAT_VOICE_ENGINE ?? '').trim().toLowerCase();
  if (chatVoiceEngineRaw && chatVoiceEngineRaw !== 'phonon' && chatVoiceEngineRaw !== 'audio-service') {
    throw new ConfigError('MEMORIAL_CHAT_VOICE_ENGINE deve ser "phonon" ou "audio-service"');
  }
  const chatVoiceEngine: 'phonon' | 'audio-service' = chatVoiceEngineRaw === 'phonon' || chatVoiceEngineRaw === 'audio-service'
    ? chatVoiceEngineRaw
    : (env.MEMORIAL_VOICE_URL?.trim() && !env.AUDIO_SERVICE_URL?.trim() ? 'phonon' : 'audio-service');
  const chatVoiceUrl = chatVoiceEngine === 'phonon'
    ? env.MEMORIAL_VOICE_URL?.trim() || undefined
    : env.MEMORIAL_CHAT_VOICE_URL?.trim() || serviceUrl || env.AUDIO_SERVICE_URL?.trim() || undefined;
  const chatVoiceKey = chatVoiceEngine === 'phonon'
    ? env.MEMORIAL_VOICE_API_KEY?.trim() || undefined
    : env.MEMORIAL_CHAT_VOICE_API_KEY?.trim() || apiKey || env.AUDIO_SERVICE_API_KEY?.trim() || undefined;
  // E1: modelo e voz SÃO configuração (nada de constante no código). No Phonon o
  // modelo é o do sidecar (hf://gradium/phonon-40m-pt); o servidor só manda a voz.
  // No Phonon o modelo é o do sidecar (hf://gradium/phonon-40m-pt): o servidor
  // não escolhe modelo — só a voz. Nenhum nome de modelo fixo no código.
  const chatVoiceModel = chatVoiceEngine === 'phonon' ? undefined : env.MEMORIAL_CHAT_VOICE_MODEL?.trim() || undefined;
  const chatVoiceName = env.MEMORIAL_CHAT_VOICE?.trim() || undefined;
  const chatVoiceFormat = env.MEMORIAL_CHAT_VOICE_FORMAT === 'wav' ? 'wav' : 'mp3';
  const chatVoiceTimeoutMs = Number(env.MEMORIAL_CHAT_VOICE_TIMEOUT_MS ?? 20000);
  // 3 do parecer do PR #11: a chave interna do sidecar é segredo de verdade —
  // mínimo de 32 caracteres (o sidecar também recusa subir abaixo disso).
  if (chatVoiceEngine === 'phonon' && chatVoiceKey && chatVoiceKey.length < 32) {
    throw new ConfigError('MEMORIAL_VOICE_API_KEY precisa de pelo menos 32 caracteres (chave interna do sidecar)');
  }
  const chatVoiceReady = Boolean(chatVoiceUrl && chatVoiceKey && chatVoiceName && (chatVoiceEngine === 'phonon' || chatVoiceModel));
  if (chatVoiceForcedOn && !chatVoiceReady) {
    const missing = chatVoiceEngine === 'phonon'
      ? 'MEMORIAL_VOICE_URL, MEMORIAL_VOICE_API_KEY e MEMORIAL_CHAT_VOICE (voz, ex.: Davi)'
      : 'MEMORIAL_CHAT_VOICE_URL (ou AUDIO_SERVICE_URL), a chave de API, MEMORIAL_CHAT_VOICE_MODEL (ex.: piper-v1) e MEMORIAL_CHAT_VOICE (voz)';
    throw new ConfigError(`MEMORIAL_CHAT_VOICE_ENABLED=true com engine "${chatVoiceEngine}" exige ${missing}`);
  }
  const chatVoiceEnabled = !chatVoiceOff && chatVoiceReady;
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
      engine: chatVoiceEngine,
      serviceUrl: chatVoiceEnabled ? (chatVoiceUrl as string).replace(/\/+$/, '') : undefined,
      apiKey: chatVoiceEnabled ? chatVoiceKey : undefined,
      model: chatVoiceModel,
      voice: chatVoiceName,
      format: chatVoiceFormat,
      timeoutMs: Number.isFinite(chatVoiceTimeoutMs) && chatVoiceTimeoutMs > 0 ? chatVoiceTimeoutMs : 20000,
    },
    gateway,
    // Transcrição do áudio do visitante (spec 006, Task 5): os três valores
    // juntos ligam; qualquer um ausente deixa a rota desligada (503), sem
    // falhar o servidor — a voz do visitante é um extra, não um pré-requisito.
    whisper: env.STT_BASE_URL?.trim() && env.STT_API_KEY?.trim() && env.STT_MODEL?.trim()
      ? {
          baseUrl: (env.STT_BASE_URL.trim()).replace(/\/+$/, ''),
          apiKey: env.STT_API_KEY.trim(),
          model: env.STT_MODEL.trim(),
        }
      : undefined,
    // C3/SPEC 007: Supabase do histórico por usuário. Os três juntos ligam;
    // qualquer um ausente deixa a porta desligada (rotas 503) sem derrubar o
    // servidor — login é um extra, não um pré-requisito (mesma regra do whisper).
    // trimAspas: .env escritos à mão costumam ter valores entre aspas.
    supabase: (() => {
      const baseUrl = trimAspas(env.SUPABASE_URL);
      const publishableKey = trimAspas(env.SUPABASE_PUBLISHABLE_KEY);
      const secretKey = trimAspas(env.SUPABASE_SECRET_KEY);
      return baseUrl && publishableKey && secretKey
        ? { baseUrl: baseUrl.replace(/\/+$/, ''), publishableKey, secretKey }
        : undefined;
    })(),
  };
}

/** Remove aspas envolventes de um valor de .env ("valor" → valor). */
function trimAspas(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (trimmed === undefined || trimmed === '') return undefined;
  const dequoted = trimmed
    .replace(/^"+|"+$/g, '')
    .replace(/^'+|'+$/g, '');
  return dequoted === '' ? undefined : dequoted;
}
