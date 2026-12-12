import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, ConfigError } from '../src/config/env.js';

const SECRET = 'test-only-secret-do-not-log';

test('T6 config: defaults seguros não habilitam áudio e não exigem segredo fora de produção', () => {
  const config = loadConfig({ NODE_ENV: 'development' });
  assert.equal(config.nodeEnv, 'development');
  assert.equal(config.sessionSecret, undefined);
  assert.equal(config.audio.enabled, false);
  assert.equal(config.audio.serviceUrl, undefined);
  assert.equal(config.audio.apiKey, undefined);
});

test('T6 config: produção sem SESSION_SECRET aborta boot com erro sem valor de segredo', () => {
  assert.throws(
    () => loadConfig({ NODE_ENV: 'production' }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.equal(error.message, 'SESSION_SECRET é obrigatório');
      assert.equal(error.message.includes(SECRET), false);
      return true;
    },
  );
  const config = loadConfig({ NODE_ENV: 'production', SESSION_SECRET: `  ${SECRET}  ` });
  assert.equal(config.sessionSecret, SECRET);
});

test('T6 config: áudio só liga com configuração completa; flag inválida aborta', () => {
  assert.throws(
    () => loadConfig({ NODE_ENV: 'test', AUDIO_SERVICE_ENABLED: 'true' }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.match(error.message, /AUDIO_SERVICE_URL/);
      return true;
    },
  );
  assert.throws(
    () => loadConfig({ NODE_ENV: 'test', AUDIO_SERVICE_ENABLED: 'sim' }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.match(error.message, /AUDIO_SERVICE_ENABLED/);
      return true;
    },
  );
  const config = loadConfig({
    NODE_ENV: 'test',
    AUDIO_SERVICE_ENABLED: 'true',
    AUDIO_SERVICE_URL: 'http://127.0.0.1:18080',
    AUDIO_SERVICE_API_KEY: 'test-only-audio-key',
  });
  assert.deepEqual(config.audio, {
    enabled: true,
    serviceUrl: 'http://127.0.0.1:18080',
    apiKey: 'test-only-audio-key',
  });
});
