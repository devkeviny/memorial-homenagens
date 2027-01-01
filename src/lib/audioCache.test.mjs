import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUDIO_CACHE_NAME,
  audioCacheFootprint,
  cachedAudioBytes,
  isCacheableArtifactUrl,
  readCachedAudio,
  storeCachedAudio,
} from './audioCache.ts';

const URL_A = '/api/memorial/artifacts/artifact_0123456789abcdef0123456789abcdef';
const URL_B = '/api/memorial/artifacts/artifact_fedcba9876543210fedcba9876543210';

/** Cache API falsa (Map), com a mesma superfície que audioCache usa. */
function fakeCaches() {
  const store = new Map();
  const keyOf = (key) => (typeof key === 'string' ? key : key && typeof key.url === 'string' ? key.url : String(key));
  const api = {
    async open(name) {
      assert.equal(name, AUDIO_CACHE_NAME);
      return {
        async match(key) { const stored = store.get(keyOf(key)); return stored ? stored.clone() : undefined; },
        async put(key, response) { store.set(keyOf(key), response); },
        async keys() { return [...store.keys()].map((url) => ({ url })); },
      };
    },
    _store: store,
  };
  return api;
}

function withCaches(api, fn) {
  const previous = globalThis.caches;
  if (api === undefined) delete globalThis.caches; else globalThis.caches = api;
  return Promise.resolve().then(fn).finally(() => {
    if (previous === undefined) delete globalThis.caches; else globalThis.caches = previous;
  });
}

test('audioCache: só aceita URL canônica de artefato (nada de blob:/data: da aba)', () => {
  assert.equal(isCacheableArtifactUrl(URL_A), true);
  for (const bad of ['blob:https://x/1', 'data:audio/mpeg;base64,xx', 'https://x/api/memorial/artifacts/artifact_0123456789abcdef0123456789abcdef', '/api/memorial/artifacts/artifact_ZZZ', '', null, undefined]) {
    assert.equal(isCacheableArtifactUrl(bad), false, `não pode cachear: ${JSON.stringify(bad)}`);
  }
});

test('audioCache: miss vai à rede, guarda no cache e o replay não chama mais a rede', async () => {
  const caches = fakeCaches();
  await withCaches(caches, async () => {
    let network = 0;
    const fetchBytes = async (url) => {
      network += 1;
      assert.equal(url, URL_A);
      return new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' });
    };

    const first = await cachedAudioBytes(URL_A, fetchBytes);
    assert.equal(network, 1);
    assert.equal(first.size, 3);

    // O put é best-effort (void) — espera o microtask da gravação assentar.
    await new Promise((r) => setTimeout(r, 0));

    const replay = await cachedAudioBytes(URL_A, fetchBytes);
    assert.equal(network, 1, 'replay do cache local NÃO deve ir à rede');
    assert.equal(replay.size, 3);
    assert.equal(replay.type, 'audio/mpeg');
  });
});

test('audioCache: bytes ficam no Cache API com o content-type original', async () => {
  const caches = fakeCaches();
  await withCaches(caches, async () => {
    const bytes = new Blob(['RIFF....WAVE'], { type: 'audio/wav' });
    await storeCachedAudio(URL_A, bytes);
    assert.equal(caches._store.has(URL_A), true);
    const read = await readCachedAudio(URL_A);
    assert.ok(read);
    assert.equal(read.size, bytes.size);
    assert.equal(read.type, 'audio/wav');
    // URL de outro artefato: não existe.
    assert.equal(await readCachedAudio(URL_B), undefined);
    const footprint = await audioCacheFootprint();
    assert.equal(footprint.entries, 1);
    assert.equal(footprint.bytes, bytes.size);
  });
});

test('audioCache: URL fora do padrão nunca entra no cache nem é lida dele', async () => {
  const caches = fakeCaches();
  await withCaches(caches, async () => {
    await storeCachedAudio('blob:https://x/1', new Blob(['x']));
    assert.equal(caches._store.size, 0);
    assert.equal(await readCachedAudio('blob:https://x/1'), undefined);
  });
});

test('audioCache: sem Cache API (ou cache travado) o fluxo cai na rede — nunca falha', async () => {
  await withCaches(undefined, async () => {
    let network = 0;
    const bytes = await cachedAudioBytes(URL_A, async () => { network += 1; return new Blob(['abc']); });
    assert.equal(network, 1);
    assert.equal(bytes.size, 3);
    assert.equal(await readCachedAudio(URL_A), undefined);
  });

  const broken = { open: async () => { throw new Error('blocked'); } };
  await withCaches(broken, async () => {
    let network = 0;
    const bytes = await cachedAudioBytes(URL_A, async () => { network += 1; return new Blob(['abcd']); });
    assert.equal(network, 1);
    assert.equal(bytes.size, 4);
  });
});

test('audioCache: falha da rede no miss propaga (quem chama decide o aviso) e não cria cache falso', async () => {
  const caches = fakeCaches();
  await withCaches(caches, async () => {
    await assert.rejects(cachedAudioBytes(URL_A, async () => { throw new Error('offline'); }), /offline/);
    assert.equal(caches._store.size, 0);
    assert.equal(await readCachedAudio(URL_A), undefined);
  });
});
