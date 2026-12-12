export type RuntimeEnvironment = 'development' | 'test' | 'production';

export interface AppConfig {
  readonly nodeEnv: RuntimeEnvironment;
  readonly sessionSecret?: string;
  readonly audio: {
    readonly enabled: boolean;
    readonly serviceUrl?: string;
    readonly apiKey?: string;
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
  if (audioEnabled) {
    serviceUrl = required(env, 'AUDIO_SERVICE_URL');
    apiKey = required(env, 'AUDIO_SERVICE_API_KEY');
    let parsed: URL;
    try {
      parsed = new URL(serviceUrl);
    } catch {
      throw new ConfigError('AUDIO_SERVICE_URL deve ser uma URL válida');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new ConfigError('AUDIO_SERVICE_URL deve usar http ou https');
    }
  }

  return {
    nodeEnv,
    sessionSecret,
    audio: { enabled: audioEnabled, serviceUrl, apiKey },
  };
}
