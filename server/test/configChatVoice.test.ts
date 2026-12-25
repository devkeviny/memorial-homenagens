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

/**
 * E1 do parecer do PR #9: o motor e a voz do chat SÃO configuração — a voz
 * homologada é a "Davi" do Phonon (gradium/phonon-40m-pt, CPU), e enquanto o
 * audio-service não a tiver, a produção aponta para o Piper por variável de
 * ambiente. Nada de modelo/voz fixos no código.
 */
const VOZ_PHONON = { MEMORIAL_CHAT_VOICE_MODEL: 'phonon-v1', MEMORIAL_CHAT_VOICE: 'Davi' };

test('nenhum modelo/voz fixo no código: sem as variáveis a fala não liga', () => {
  const config = loadConfig({ ...BASE });
  assert.equal(config.chatVoice.enabled, false);
  assert.equal(config.chatVoice.model, undefined, 'modelo vem do ambiente, não do código');
  assert.equal(config.chatVoice.voice, undefined, 'voz vem do ambiente, não do código');
  assert.equal(config.chatVoice.format, 'mp3');

  // com serviço mas sem MODEL/VOICE continua desligada (não inventa motor)
  const semModelo = loadConfig({
    ...BASE, AUDIO_SERVICE_URL: 'https://audio.exemplo.com/', AUDIO_SERVICE_API_KEY: 'chave',
    MEMORIAL_CHAT_VOICE_MODEL: 'phonon-v1',
  });
  assert.equal(semModelo.chatVoice.enabled, false, 'sem MEMORIAL_CHAT_VOICE não liga');
  const semVoz = loadConfig({
    ...BASE, AUDIO_SERVICE_URL: 'https://audio.exemplo.com/', AUDIO_SERVICE_API_KEY: 'chave',
    MEMORIAL_CHAT_VOICE: 'Davi',
  });
  assert.equal(semVoz.chatVoice.enabled, false, 'sem MEMORIAL_CHAT_VOICE_MODEL não liga');
});

test('reaproveita AUDIO_SERVICE_URL/API_KEY da vinheta', () => {
  const config = loadConfig({
    ...BASE,
    AUDIO_SERVICE_URL: 'https://audio.exemplo.com/',
    AUDIO_SERVICE_API_KEY: 'chave-qualquer',
    ...VOZ_PHONON,
  });
  assert.equal(config.chatVoice.enabled, true);
  assert.equal(config.chatVoice.serviceUrl, 'https://audio.exemplo.com');
  assert.equal(config.chatVoice.apiKey, 'chave-qualquer');
  assert.equal(config.chatVoice.model, 'phonon-v1');
  assert.equal(config.chatVoice.voice, 'Davi');
});

test('a produção pode apontar para o Piper enquanto o Phonon não existe no audio-service', () => {
  const config = loadConfig({
    ...BASE,
    AUDIO_SERVICE_URL: 'https://audio.exemplo.com/',
    AUDIO_SERVICE_API_KEY: 'chave',
    MEMORIAL_CHAT_VOICE_MODEL: 'piper-v1',
    MEMORIAL_CHAT_VOICE: 'pt_BR-faber-medium',
  });
  assert.equal(config.chatVoice.enabled, true);
  assert.equal(config.chatVoice.model, 'piper-v1');
  assert.equal(config.chatVoice.voice, 'pt_BR-faber-medium');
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
    ...VOZ_PHONON,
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
    () => loadConfig({ ...BASE, MEMORIAL_CHAT_VOICE_URL: 'ftp://x', MEMORIAL_CHAT_VOICE_API_KEY: 'k', ...VOZ_PHONON }),
    (error: unknown) => error instanceof ConfigError,
  );
});
