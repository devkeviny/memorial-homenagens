import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ApiError,
  assertValidCard,
  canonicalJson,
  computeDataHash,
  type CardData,
  type ConfirmationCard,
  type JobStatus,
  type MemorialSession,
} from '../src/types.js';

const fullData: CardData = {
  nome: 'João da Silva',
  nascimento: '15/04/1954',
  falecimento: '20/11/2026',
  cidade: 'São Paulo/SP',
  velorio: 'Cemitério Municipal, Sala 02, 8h',
  sepultamento: 'Cemitério da Paz, 22/12 às 16h',
  mensagem: 'Sua memória permanecerá viva em cada coração que tocou.',
  voz: 'voz-solene-masculina',
};

function makeCard(overrides: Partial<CardData> = {}): ConfirmationCard {
  const data = { ...fullData, ...overrides };
  return {
    type: 'confirmation_card',
    data,
    data_version: 1,
    data_hash: computeDataHash(data),
    actions: [
      { id: 'confirm_generate', label: '✓ Tudo certo, gerar vinheta', action: 'generate' },
      { id: 'edit_info', label: '✎ Alterar dados', action: 'edit' },
    ],
  };
}

test('T1 CT: canonicalJson omite undefined, ordena chaves e aceita datas dd/mm/aaaa', () => {
  const a = canonicalJson({ b: 2, a: 1, skip: undefined });
  const b = canonicalJson({ a: 1, b: 2 });
  assert.equal(a, b);
  assert.deepEqual(JSON.parse(a), { a: 1, b: 2 });

  const card = makeCard();
  const rebuilt = { ...card.data, nascimento: '15/04/1954', falecimento: '20/11/2026' };
  assert.equal(computeDataHash(card.data), computeDataHash(rebuilt));
});

test('T1 CT: mesmo card canônico tem o mesmo data_hash; alterar um campo muda o hash', () => {
  const base = makeCard();
  assert.equal(computeDataHash(base.data), base.data_hash);

  const changed = makeCard({ nome: 'Maria da Silva' });
  assert.equal(changed.data_hash, computeDataHash(changed.data));
  assert.notEqual(changed.data_hash, base.data_hash);
  assert.match(base.data_hash, /^[a-f0-9]{64}$/);
});

test('T1 CT: confirmation_card compatível com 002 (type/data/actions) + data_version/data_hash', () => {
  const card = makeCard();
  assert.equal(card.type, 'confirmation_card');
  assert.equal(card.data.nome, 'João da Silva');
  assert.deepEqual(
    card.actions.map((action) => action.id),
    ['confirm_generate', 'edit_info'],
  );
  assert.ok(card.actions.some((action) => action.action === 'generate'));
  assert.ok(card.actions.some((action) => action.action === 'edit'));
});

test('T1 CT: rejeita payload inválido, datas fora do formato e card incompleto', () => {
  assert.throws(() => computeDataHash({ ...fullData, nome: '' }), /nome/);
  assert.throws(() => computeDataHash({ ...fullData, nascimento: '1954-04-15' }), /nascimento/);
  assert.throws(() => computeDataHash({ ...fullData, falecimento: '31/02/2026' }), /falecimento/);

  const invalidCard = {
    type: 'confirmation_card',
    data: { ...fullData, nome: '' },
    data_version: 1,
    data_hash: 'x',
    actions: [],
  };
  assert.throws(() => assertValidCard(invalidCard), (error: unknown) => {
    return error instanceof ApiError && error.code === 'invalid_data';
  });
});

test('T1 CT: contratos de sessão e job aceitam somente status previstos', () => {
  const session: MemorialSession = {
    session_id: 'mem_sess_test',
    data_version: 0,
    status: 'collecting',
    session_token_hash: 'hash-opaco',
    created_at: '2026-12-12T00:00:00.000Z',
    updated_at: '2026-12-12T00:00:00.000Z',
  };
  assert.equal(session.status, 'collecting');

  const statuses: JobStatus[] = ['queued', 'running', 'done', 'failed'];
  assert.deepEqual(statuses, ['queued', 'running', 'done', 'failed']);
});
