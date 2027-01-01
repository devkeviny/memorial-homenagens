/**
 * C5/SPEC 007 (t_823c80d7): identidade anônima do dispositivo no cliente.
 *
 * Prova:
 *  - device-id nasce no 1º acesso (UUID v4) em localStorage e é o MESMO em
 *    instâncias novas (fechar/abrir a aba não troca o dispositivo);
 *  - TODO request leva `x-memorial-device-id` (inclusive o POST /sessions,
 *    sem Authorization — o contrato do C1/C4 continua: criar sessão não manda
 *    Bearer);
 *  - o download de artefato também leva o header (posse por dispositivo);
 *  - sem storage de device (deviceStorage: null) nada quebra: header ausente;
 *  - device-id inválido na opção é substituído pelo do storage (nunca um
 *    valor arbitrário vai para o servidor).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemorialApi } from './memorialApi.ts';
import { DEVICE_ID_HEADER, DEVICE_ID_KEY, isValidDeviceId } from './deviceId.ts';

const session = { session_id: 'sess_test', session_token: 'test-token' };
const ARTIFACT = '/api/memorial/artifacts/artifact_0123456789abcdef0123456789abcdef';

function memStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => map.clear(),
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
  };
}

function harness(responses, { deviceStorage, storage, deviceId } = {}) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    const [status, body] = responses.shift();
    if (body instanceof Uint8Array) return new Response(body, { status, headers: { 'content-type': 'audio/mpeg' } });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  const api = new MemorialApi({ baseUrl: '/api/memorial', fetcher, storage: storage ?? memStorage(), deviceStorage, deviceId });
  return { api, calls };
}

/** Corpo JSON do request (o fetcher recebe string) — para asserções legíveis. */
function sentBody(call) {
  return call.init.body ? JSON.parse(call.init.body) : undefined;
}

test('C5: primeiro acesso cria o device-id (UUID v4) em localStorage e ele é reenviado em toda chamada', async () => {
  const deviceStorage = memStorage();
  const { api, calls } = harness([[200, session], [200, { reply: 'Olá', state: 'collecting' }], [200, { reply: 'Oi' }]], { deviceStorage });

  const id = api.getDeviceId();
  assert.ok(isValidDeviceId(id), `device-id deveria ser UUID v4: ${id}`);
  assert.equal(deviceStorage.getItem(DEVICE_ID_KEY), id, 'o id fica no storage do dispositivo');

  await api.sendChat('bom dia');
  await api.sendChat('boa tarde');

  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, '/api/memorial/sessions');
  assert.equal(calls[0].init.headers.Authorization, undefined, 'criar sessão NÃO manda Bearer (contrato preservado)');
  for (const call of calls) assert.equal(call.init.headers[DEVICE_ID_HEADER], id, 'toda chamada leva o device-id');
  assert.deepEqual(sentBody(calls[1]), { session_id: 'sess_test', message: 'bom dia' }, 'device-id não polui o corpo');
});

test('C5: fechar e reabrir (nova instância) usa o MESMO device-id do navegador', async () => {
  const deviceStorage = memStorage();
  const first = harness([[200, session], [200, { reply: 'Olá', state: 'collecting' }]], { deviceStorage });
  await first.api.sendChat('oi');

  const second = harness([[200, session], [200, { reply: 'Olá de novo', state: 'collecting' }]], { deviceStorage, storage: memStorage() });
  await second.api.sendChat('de novo');
  assert.equal(second.api.getDeviceId(), first.api.getDeviceId(), 'o dispositivo é o mesmo depois de fechar a aba');
  assert.equal(second.calls[0].init.headers[DEVICE_ID_HEADER], first.api.getDeviceId());
});

test('C5: fetchArtifactBytes também manda o device-id (posse por dispositivo no servidor)', async () => {
  const deviceStorage = memStorage({ [DEVICE_ID_KEY]: '01234567-89ab-4cde-8f01-23456789abcd' });
  const { api, calls } = harness([[200, session], [200, new Uint8Array([1, 2, 3])]], { deviceStorage });
  // a sessão inicial é carregada por sendChat (ou pelo storage); aqui criamos na 1ª chamada.
  const bytes = await api.fetchArtifactBytes(ARTIFACT);
  assert.equal(bytes.size, 3);
  assert.equal(calls[0].url, '/api/memorial/sessions');
  const download = calls.find((c) => c.url.includes('/artifacts/'));
  assert.ok(download, 'deveria ter baixado o artefato');
  assert.equal(download.init.headers[DEVICE_ID_HEADER], '01234567-89ab-4cde-8f01-23456789abcd');
  assert.equal(download.init.headers.Authorization, 'Bearer test-token');
});

test('C5: sem storage de dispositivo (modo restritivo) nada quebra e o header fica de fora', async () => {
  const { api, calls } = harness([[200, session], [200, { reply: 'Olá' }]], { deviceStorage: null });
  assert.equal(api.getDeviceId(), '');
  await api.sendChat('oi');
  for (const call of calls) assert.equal(DEVICE_ID_HEADER in call.init.headers, false);
});

test('C5: device-id explícito inválido é ignorado em favor do storage (valor arbitrário nunca vai ao servidor)', async () => {
  const deviceStorage = memStorage({ [DEVICE_ID_KEY]: 'fedcba98-7654-4321-8abc-def012345678' });
  const { api, calls } = harness([[200, session], [200, { reply: 'Olá' }]], { deviceStorage, deviceId: 'injected value' });
  assert.equal(api.getDeviceId(), 'fedcba98-7654-4321-8abc-def012345678');
  await api.sendChat('oi');
  assert.equal(calls[0].init.headers[DEVICE_ID_HEADER], 'fedcba98-7654-4321-8abc-def012345678');

  const second = harness([[200, session], [200, { reply: 'Olá' }]], { deviceStorage, deviceId: '01234567-89ab-4cde-8f01-23456789abcd' });
  await second.api.sendChat('oi');
  assert.equal(second.calls[0].init.headers[DEVICE_ID_HEADER], '01234567-89ab-4cde-8f01-23456789abcd', 'valor válido explícito é respeitado');
});
