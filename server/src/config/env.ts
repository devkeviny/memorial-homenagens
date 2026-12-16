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

  return {
    nodeEnv,
    sessionSecret,
    audio: { enabled: audioEnabled, serviceUrl, apiKey, confirmationKey, toolsKey, presetId },
    gateway,
  };
}
