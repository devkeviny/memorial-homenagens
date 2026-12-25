import test from 'node:test';
import assert from 'node:assert/strict';
import { ConfigError, loadConfig } from '../src/config/env.js';

/**
 * Voz do agente no chat (25/dez/2026): configuração da fala pelo audio-service.
 * Reaproveita AUDIO_SERVICE_URL/AUDIO_SERVICE_API_KEY da vinheta, sem exigir a
 * chave HMAC nem a tools key — e desliga limpo quando não há serviço.
 */
const BASE = {
  NODE_ENV: 'development',
};

test('sem URL/chave a voz do chat fica desligada (chat só com texto)', () => {
  const config = loadConfig({ ...BASE });
  assert.equal(config.chatVoice.enabled, false);
  assert.equal(config.chatVoice.model, 'piper-v1');
  assert.equal(config.chatVoice.voice, 'pt_BR-faber-medium');
  assert.equal(config.chatVoice.format, 'mp3');
});

test('reaproveita AUDIO_SERVICE_URL/API_KEY da vinheta', () => {
  const config = loadConfig({
    ...BASE,
    AUDIO_SERVICE_URL: 'https://audio.exemplo.com/',
    AUDIO_SERVICE_API_KEY: 'chave-qualquer',
  });
  assert.equal(config.chatVoice.enabled, true);
  assert.equal(config.chatVoice.serviceUrl, 'https://audio.exemplo.com');
  assert.equal(config.chatVoice.apiKey, 'chave-qualquer');
});

test('variáveis próprias vencem e permitem voz/modelo diferentes', () => {
  const config = loadConfig({
    ...BASE,
    AUDIO_SERVICE_URL: 'https://vinheta.exemplo.com',
    AUDIO_SERVICE_API_KEY: 'chave-vinheta',
    MEMORIAL_CHAT_VOICE_URL: 'http://127.0.0.1:8080',
    MEMORIAL_CHAT_VOICE_API_KEY: 'chave-chat',
    MEMORIAL_CHAT_VOICE_MODEL: 'piper-v1',
    MEMORIAL_CHAT_VOICE: 'pt_BR-outra-medium',
    MEMORIAL_CHAT_VOICE_FORMAT: 'wav',
    MEMORIAL_CHAT_VOICE_TIMEOUT_MS: '9000',
  });
  assert.equal(config.chatVoice.serviceUrl, 'http://127.0.0.1:8080');
  assert.equal(config.chatVoice.apiKey, 'chave-chat');
  assert.equal(config.chatVoice.voice, 'pt_BR-outra-medium');
  assert.equal(config.chatVoice.format, 'wav');
  assert.equal(config.chatVoice.timeoutMs, 9000);
});

test('MEMORIAL_CHAT_VOICE_ENABLED=off desliga mesmo com serviço configurado', () => {
  const config = loadConfig({
    ...BASE,
    AUDIO_SERVICE_URL: 'https://audio.exemplo.com',
    AUDIO_SERVICE_API_KEY: 'chave',
    MEMORIAL_CHAT_VOICE_ENABLED: 'off',
  });
  assert.equal(config.chatVoice.enabled, false);
});

test('forçar voz sem URL/chave falha fechado', () => {
  assert.throws(
    () => loadConfig({ ...BASE, MEMORIAL_CHAT_VOICE_ENABLED: 'true' }),
    (error: unknown) => error instanceof ConfigError && /MEMORIAL_CHAT_VOICE/.test((error as Error).message),
  );
});

test('URL de voz inválida falha fechado', () => {
  assert.throws(
    () => loadConfig({ ...BASE, MEMORIAL_CHAT_VOICE_URL: 'ftp://x', MEMORIAL_CHAT_VOICE_API_KEY: 'k' }),
    (error: unknown) => error instanceof ConfigError,
  );
});
