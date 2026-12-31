import { loadConfig, ConfigError } from './config/env.js';
import { createMemorialRuntime, createMemorialServer, type MemorialRuntime } from './app.js';
import { SqliteSessionStore } from './store/sqliteStore.js';
import { SqliteVoiceCatalog } from './catalog/sqliteVoiceCatalog.js';
import { DisabledJobPort } from './jobs/jobPort.js';
import { AudioServiceJobAdapter } from './adapters/audioServiceJob.js';
import { ProfileAtendimentoAdapter } from './adapters/profileAtendimento.js';
import { HttpReplyVoice } from './services/chatVoiceService.js';
import { PhononVoice } from './services/phononVoice.js';
import { WhisperTranscriber } from './services/whisperTranscribe.js';
import { createSafeLogger } from './http/safeLog.js';

async function main(): Promise<void> {
  const config = loadConfig();
  if (config.nodeEnv === 'production' && !config.gateway) {
    throw new ConfigError(
      'produção exige MEMORIAL_GATEWAY_URL/MEMORIAL_GATEWAY_API_KEY (F3/T3.3); falha fechado sem atendimento real',
    );
  }
  const dbPath = process.env.MEMORIAL_DB_PATH ?? './data/memorial.db';
  // Log estruturado do servidor (JSON por linha, só metadados enumerados).
  const logger = createSafeLogger();
  const store = new SqliteSessionStore(dbPath);
  const catalog = new SqliteVoiceCatalog(dbPath);
  const atendimento = config.gateway
    ? new ProfileAtendimentoAdapter({
        // Formato da resposta do agente e fallbacks no mesmo canal do runtime.
        logger,
        baseUrl: config.gateway.baseUrl,
        apiKey: config.gateway.apiKey,
        profile: config.gateway.profile,
      })
    : undefined;
  // Fase 4: áudio real ligado somente com a configuração completa
  // (loadConfig já falhou fechado se algo faltar). Sem áudio, a porta
  // segue desabilitada e o generate responde 503 sem consumir confirmação.
  const audioAdapter = config.audio.enabled
    ? new AudioServiceJobAdapter({
        baseUrl: config.audio.serviceUrl as string,
        apiKey: config.audio.apiKey as string,
        confirmationKey: config.audio.confirmationKey as string,
        presetId: config.audio.presetId,
      })
    : undefined;

  // Voz das respostas do agente no chat (25/dez/2026): engine `phonon` fala com
  // o sidecar `memorial-voice` do Memorial (ptts + gradium/phonon-40m-pt, voz
  // Davi); `audio-service` é o adaptador de sempre. Sem URL/chave o chat segue
  // só com texto — a fala nunca derruba a conversa.
  const replyVoice = !config.chatVoice.enabled
    ? undefined
    : config.chatVoice.engine === 'phonon'
      ? new PhononVoice({
          baseUrl: config.chatVoice.serviceUrl,
          apiKey: config.chatVoice.apiKey,
          voice: config.chatVoice.voice,
          timeoutMs: config.chatVoice.timeoutMs,
        })
      : new HttpReplyVoice({
          baseUrl: config.chatVoice.serviceUrl,
          apiKey: config.chatVoice.apiKey,
          model: config.chatVoice.model,
          voice: config.chatVoice.voice,
          format: config.chatVoice.format,
          timeoutMs: config.chatVoice.timeoutMs,
        });

  const runtime: MemorialRuntime = createMemorialRuntime({
    store,
    catalog,
    jobPort: audioAdapter ?? new DisabledJobPort(),
    audioAdapter,
    toolsKey: config.audio.toolsKey,
    replyVoice,
    atendimento,
    audioEnabled: config.audio.enabled,
    // C3/SPEC 007: Supabase do histórico por usuário (RF5). Os três juntos
    // ligam; ausentes, as rotas de usuário respondem 503 (fallback anônimo segue).
    supabaseUrl: config.supabase?.baseUrl,
    supabasePublishableKey: config.supabase?.publishableKey,
    supabaseSecretKey: config.supabase?.secretKey,
    // Voz do visitante (spec 006 Task 5): transcrição Whisper Groq via
    // OmniRoute quando o ambiente traz STT_BASE_URL/STT_API_KEY/STT_MODEL.
    whisper: config.whisper
      ? new WhisperTranscriber({
          baseUrl: config.whisper.baseUrl,
          apiKey: config.whisper.apiKey,
          model: config.whisper.model,
        })
      : undefined,
    artifactDir: process.env.MEMORIAL_ARTIFACT_DIR ?? './artifacts',
    nodeEnv: config.nodeEnv,
    logger: (line) => console.log(line),
  });
  if (config.audio.enabled) runtime.poller.start();
  // R3 §1: expurgo de retenção de 7 dias (roda no start e a cada 24h).
  runtime.retention.start();

  const port = Number(process.env.PORT ?? 3000);
  const server = createMemorialServer(runtime);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => {
      server.off('error', reject);
      resolve();
    });
  });
  console.log(JSON.stringify({ event: 'memorial_runtime_listening', port, audio: config.audio.enabled, chat_voice: config.chatVoice.enabled, catalog: 'sqlite', retention: '7d', atendimento: atendimento ? 'gateway' : 'indisponivel' }));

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