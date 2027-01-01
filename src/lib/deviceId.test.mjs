import test from 'node:test';
import assert from 'node:assert/strict';
import { DEVICE_ID_KEY, DEVICE_ID_HEADER, deterministicDeviceId, getDeviceId, isValidDeviceId } from './deviceId.ts';

function memStorage(seed = {}) {
  const map = new Map(seed ? Object.entries(seed) : []);
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

test('device-id: primeiro acesso cria UUID v4 canônico e persiste no localStorage', () => {
  const storage = memStorage();
  const id = getDeviceId(storage);
  assert.equal(isValidDeviceId(id), true, `id gerado deve ser UUID v4 canônico: ${id}`);
  assert.equal(storage.map.get(DEVICE_ID_KEY), id, 'o id fica gravado no storage');
  assert.equal(DEVICE_ID_HEADER, 'x-memorial-device-id');
});

test('device-id: acessos seguintes reusam o MESMO id (vínculo do navegador)', () => {
  const storage = memStorage();
  const first = getDeviceId(storage);
  const second = getDeviceId(storage);
  const third = getDeviceId(storage);
  assert.equal(second, first);
  assert.equal(third, first);
  // Nova "instância" (outro objeto apontando para o mesmo storage) lê o mesmo id.
  const reloaded = getDeviceId(memStorage({ [DEVICE_ID_KEY]: first }));
  assert.equal(reloaded, first);
});

test('device-id: valor inválido no storage é substituído — nunca propaga texto livre', () => {
  const storage = memStorage({ [DEVICE_ID_KEY]: '<script>alert(1)</script>' });
  const id = getDeviceId(storage);
  assert.equal(isValidDeviceId(id), true);
  assert.notEqual(id, '<script>alert(1)</script>');
  assert.equal(storage.map.get(DEVICE_ID_KEY), id);
});

test('device-id: sem storage (ou storage travado) devolve vazio — fluxo segue sem header', () => {
  assert.equal(getDeviceId(undefined), '');
  const broken = { getItem() { throw new Error('disabled'); }, setItem() { throw new Error('disabled'); }, removeItem() {} };
  assert.equal(getDeviceId(broken), '');
});

test('device-id: dispositivos diferentes têm ids diferentes (sem vazamento entre dispositivos)', () => {
  const a = getDeviceId(memStorage());
  const b = getDeviceId(memStorage());
  assert.equal(isValidDeviceId(a) && isValidDeviceId(b), true);
  assert.notEqual(a, b);
});

test('device-id: validação aceita só UUID v4 canônico', () => {
  assert.equal(isValidDeviceId('123e4567-e89b-42d3-a456-426614174000'), true);
  for (const bad of ['', 'abc', '123e4567-e89b-12d3-a456-426614174000', '123e4567-e89b-42d3-c456-426614174000', '123E4567-E89B-42D3-A456-426614174000', null, 42, {}]) {
    assert.equal(isValidDeviceId(bad), false, `não deveria aceitar ${JSON.stringify(bad)}`);
  }
});

test('device-id: seed determinística gera UUID v4 estável (só para testes)', () => {
  const id = deterministicDeviceId('0123456789abcdef0123456789abcdef');
  assert.equal(isValidDeviceId(id), true);
  assert.equal(deterministicDeviceId('0123456789abcdef0123456789abcdef'), id);
});
