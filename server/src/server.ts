import { loadConfig, ConfigError } from './config/env.js';
import { createMemorialRuntime, createMemorialServer, type MemorialRuntime } from './app.js';
import { SqliteSessionStore } from './store/sqliteStore.js';
import { SqliteVoiceCatalog } from './catalog/sqliteVoiceCatalog.js';
import { DisabledJobPort } from './jobs/jobPort.js';
import { ProfileAtendimentoAdapter } from './adapters/profileAtendimento.js';

async function main(): Promise<void> {
  const config = loadConfig();
  if (config.nodeEnv === 'production' && !config.gateway) {
    throw new ConfigError(
      'produção exige MEMORIAL_GATEWAY_URL/MEMORIAL_GATEWAY_API_KEY (F3/T3.3); falha fechado sem atendimento real',
    );
  }
  if (config.audio.enabled) {
    throw new ConfigError('cliente de áudio real é a Fase 4; AUDIO_SERVICE_ENABLED deve ser false');
  }

  const dbPath = process.env.MEMORIAL_DB_PATH ?? './data/memorial.db';
  const store = new SqliteSessionStore(dbPath);
  const catalog = new SqliteVoiceCatalog(dbPath);
  const atendimento = config.gateway
    ? new ProfileAtendimentoAdapter({
        baseUrl: config.gateway.baseUrl,
        apiKey: config.gateway.apiKey,
        profile: config.gateway.profile,
      })
    : undefined;
  const runtime: MemorialRuntime = createMemorialRuntime({
    store,
    catalog,
    jobPort: new DisabledJobPort(),
    atendimento,
    audioEnabled: false,
    artifactDir: process.env.MEMORIAL_ARTIFACT_DIR ?? './artifacts',
    nodeEnv: config.nodeEnv,
  });

  const port = Number(process.env.PORT ?? 3000);
  const server = createMemorialServer(runtime);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => {
      server.off('error', reject);
      resolve();
    });
  });
  console.log(JSON.stringify({ event: 'memorial_runtime_listening', port, audio: false, catalog: 'sqlite', atendimento: atendimento ? 'gateway' : 'indisponivel' }));

  const shutdown = (signal: string) => {
    console.log(JSON.stringify({ event: 'memorial_runtime_shutdown', signal }));
    server.close(() => {
      catalog.close();
      runtime.close();
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

void main().catch((error: unknown) => {
  console.error(JSON.stringify({ event: 'memorial_runtime_fatal', message: error instanceof Error ? error.message : 'erro' }));
  process.exit(1);
});