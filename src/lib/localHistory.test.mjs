import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearDeviceConversation,
  mergeDeviceHistory,
  readDeviceArte,
  readDeviceConversation,
  readDeviceHistory,
  saveDeviceArte,
  saveDeviceConversation,
  saveDeviceHistory,
} from './localHistory.ts';

function memStorage(seed = {}) {
  const map = new Map(seed ? Object.entries(seed) : []);
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

const row = (id, extra = {}) => ({ job_id: id, status: 'done', artifact_url: '/api/memorial/artifacts/artifact_0123456789abcdef0123456789abcdef', ...extra });

test('conversa do dispositivo: persiste em localStorage e sobrevive a "fechar a aba" (nova instância, mesmo storage)', () => {
  const storage = memStorage();
  const messages = [
    { sender: 'user', text: 'Quero uma homenagem para minha mãe', at: 1 },
    { sender: 'assistant', text: 'Vamos lá.', at: 2 },
  ];
  saveDeviceConversation(storage, messages);
  // "Nova tela": outro objeto apontando para o MESMO localStorage.
  const reloaded = readDeviceConversation(memStorage(Object.fromEntries(storage.map)));
  assert.deepEqual(reloaded, messages);
});

test('conversa do dispositivo: lista vazia ou não-array não grava; sem storage não quebra', () => {
  const storage = memStorage();
  saveDeviceConversation(storage, []);
  assert.equal(storage.map.size, 0);
  saveDeviceConversation(storage, 'lixo');
  assert.equal(storage.map.size, 0);
  // Storage indisponível (modo restritivo): nada explode.
  const broken = { getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); }, removeItem() { throw new Error('no'); } };
  saveDeviceConversation(broken, [{ sender: 'user', text: 'oi' }]);
  assert.equal(readDeviceConversation(broken), undefined);
  clearDeviceConversation(broken);
});

test('conversa do dispositivo: limpa só a conversa (não toca no histórico nem no device-id)', () => {
  const storage = memStorage({ memorial_device_v1: '123e4567-e89b-42d3-a456-426614174000' });
  saveDeviceConversation(storage, [{ sender: 'user', text: 'oi', at: 1 }]);
  saveDeviceHistory(storage, [row('job_1')]);
  clearDeviceConversation(storage);
  assert.equal(readDeviceConversation(storage), undefined);
  assert.equal(readDeviceHistory(storage).length, 1);
  assert.equal(storage.map.get('memorial_device_v1'), '123e4567-e89b-42d3-a456-426614174000');
});

test('histórico do dispositivo: grava, lê e ordena do mais recente ao mais antigo', () => {
  const storage = memStorage();
  saveDeviceHistory(storage, [
    row('job_old', { created_at: '2026-12-01T10:00:00.000Z' }),
    row('job_new', { created_at: '2026-12-30T10:00:00.000Z' }),
  ]);
  const rows = readDeviceHistory(storage);
  assert.deepEqual(rows.map((r) => r.job_id), ['job_new', 'job_old']);
});

test('histórico do dispositivo: dedupe por job_id (o último vence) e referencia a arte pelo código', () => {
  const storage = memStorage();
  saveDeviceHistory(storage, [
    row('job_1', { title: 'Antigo' }),
    row('job_1', { title: 'Novo', arte: { template_id: 'gold-classic-feed', ratio: '3:4' } }),
    { lixo: true },
  ]);
  const rows = readDeviceHistory(storage);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, 'Novo');
  assert.deepEqual(rows[0].arte, { template_id: 'gold-classic-feed', ratio: '3:4' });
  // A imagem em si nunca é guardada: só a referência (código) no metadata.
  assert.equal(JSON.stringify(rows).includes('data:image'), false);
});

test('histórico do dispositivo: mescla servidor + local sem duplicar (o servidor ganha quando divergem)', () => {
  const merged = mergeDeviceHistory(
    [row('job_1', { title: 'Do servidor', created_at: '2026-12-31T00:00:00.000Z' }), row('job_2', { created_at: '2026-12-29T00:00:00.000Z' })],
    [row('job_1', { title: 'Local' }), row('job_0', { created_at: '2026-12-01T00:00:00.000Z', artifact_url: null })],
  );
  assert.deepEqual(merged.map((r) => r.job_id), ['job_1', 'job_2', 'job_0']);
  assert.equal(merged.find((r) => r.job_id === 'job_1').title, 'Do servidor');
});

test('histórico do dispositivo: linha sem data vai para o fim (ordem das mais recentes preservada)', () => {
  const merged = mergeDeviceHistory(
    [row('sem_data')],
    [row('antigo', { created_at: '2026-12-01T00:00:00.000Z' }), row('novo', { created_at: '2026-12-30T00:00:00.000Z' })],
  );
  assert.equal(merged[0].job_id, 'novo');
  assert.equal(merged[merged.length - 1].job_id, 'sem_data');
});

test('histórico do dispositivo: sem storage ou com quota estourada degrada em silêncio', () => {
  const full = { getItem() { return null; }, setItem() { throw new Error('quota'); }, removeItem() {} };
  saveDeviceHistory(full, [row('job_1')]);
  assert.deepEqual(readDeviceHistory(full), []);
  saveDeviceHistory(memStorage(), [row('job_1')]);
  const storage = memStorage();
  for (let i = 0; i < 150; i += 1) saveDeviceHistory(storage, [row(`job_${i}`, { created_at: `2026-12-${String((i % 28) + 1).padStart(2, '0')}T00:00:00.000Z` })]);
  // Teto de 100 linhas (o histórico não cresce sem limite no localStorage).
  assert.equal(JSON.parse(storage.map.get('memorial_device_history_v1')).length, 100);
});

test('código da arte: grava template/ratio/textos — NUNCA a imagem (C5, pedido do Kevinny)', () => {
  const storage = memStorage();
  saveDeviceArte(storage, {
    templateId: 'golden-hour-feed',
    ratio: '3:4',
    nome: 'Maria Aparecida',
    datas: '* 15/04/1954  † 20/11/2026',
    mensagem: 'Sua memória permanecerá viva.',
    cerimonia: 'Cemitério Municipal, 8h',
  });
  const raw = storage.map.get('memorial_device_arte_v1');
  assert.equal(raw.includes('data:image'), false, 'a imagem em si não é guardada');
  assert.equal(raw.includes('base64'), false);
  const arte = readDeviceArte(storage);
  assert.equal(arte.templateId, 'golden-hour-feed');
  assert.equal(arte.ratio, '3:4');
  assert.equal(arte.nome, 'Maria Aparecida');
  assert.equal(arte.mensagem, 'Sua memória permanecerá viva.');
});

test('código da arte: registro inválido não grava e não é lido', () => {
  const storage = memStorage();
  saveDeviceArte(storage, { templateId: '', ratio: '3:4', nome: 'x', datas: '', mensagem: '', cerimonia: '' });
  assert.equal(readDeviceArte(storage), undefined);
  saveDeviceArte(storage, { templateId: 't', ratio: '4:3', nome: 'x', datas: '', mensagem: '', cerimonia: '' });
  assert.equal(readDeviceArte(storage), undefined);
  assert.equal(readDeviceArte(memStorage({ memorial_device_arte_v1: 'lixo' })), undefined);
  // Storage restritivo: nada explode.
  const broken = { getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); }, removeItem() { throw new Error('no'); } };
  saveDeviceArte(broken, { templateId: 't', ratio: '3:4', nome: 'x', datas: '', mensagem: '', cerimonia: '' });
  assert.equal(readDeviceArte(broken), undefined);
});
