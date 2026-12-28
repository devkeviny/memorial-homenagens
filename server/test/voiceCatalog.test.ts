import test from 'node:test';
import assert from 'node:assert/strict';

import { MemoryVoiceCatalog, assertVoiceSelectable } from '../src/catalog/voiceCatalog.js';
import { ApiError, computeDataHash, type CardData, type VoiceProfile } from '../src/types.js';

const base: CardData = {
  nome: 'Ana',
  nascimento: '01/01/1950',
  falecimento: '01/01/2020',
  cidade: 'Salvador',
  velorio: 'Sala 1 da Capela Municipal, 21/12 às 8h',
  sepultamento: 'Cemitério Parque da Paz, 22/12 às 9h',
  mensagem: 'Saudades',
  voz: 'voz-solene-feminina',
};

const homologated: VoiceProfile = {
  voice_profile_id: 'voz-solene-feminina',
  label: 'Voz solene feminina',
  voice_revision: 1,
  engine: 'omnivoice',
  status: 'homologado',
};
const pending: VoiceProfile = {
  ...homologated,
  voice_profile_id: 'voz-pendente',
  label: 'Voz pendente',
  status: 'pendente',
};
const revoked: VoiceProfile = {
  ...homologated,
  voice_profile_id: 'voz-revogada',
  label: 'Voz revogada',
  status: 'revogado',
};

test('F1 catálogo: somente homologadas são públicas; modo padrão explícito no catálogo vazio', () => {
  const empty = new MemoryVoiceCatalog();
  assert.deepEqual(empty.listPublicVoices(), []);
  assert.equal(empty.hasHomologatedVoices(), false);
  assert.doesNotThrow(() => assertVoiceSelectable(base, empty, 'write'));
  assert.deepEqual(resolveDefault(base), { mode: 'default_pt_br' });

  const catalog = new MemoryVoiceCatalog([homologated, pending, revoked]);
  assert.deepEqual(catalog.listPublicVoices(), [
    { voice_profile_id: 'voz-solene-feminina', label: 'Voz solene feminina', voice_revision: 1, engine: 'omnivoice' },
  ]);
  assert.equal(catalog.hasHomologatedVoices(), true);
  assert.throws(
    () => assertVoiceSelectable(base, catalog, 'write'),
    (error: unknown) => error instanceof ApiError && error.httpStatus === 422,
  );
});

function resolveDefault(data: CardData) {
  const profile = data.voice_profile_id;
  const revision = data.voice_revision;
  const engine = data.engine;
  if (profile === undefined || revision === undefined || engine === undefined) return { mode: 'default_pt_br' };
  return { mode: 'catalog', voice_profile_id: profile, voice_revision: revision, engine };
}

test('F1 catálogo: voz homologada entra no hash canônico e qualquer edição de voz muda o hash', () => {
  const selected: CardData = {
    ...base,
    voice_profile_id: 'voz-solene-feminina',
    voice_revision: 1,
    engine: 'omnivoice',
  };
  assert.notEqual(computeDataHash(base), computeDataHash(selected));
  assert.notEqual(computeDataHash(selected), computeDataHash({ ...selected, voice_revision: 2 }));
  // Decisão do Estúdio (16/dez/2026): Fish é motor permitido (primeiro,
  // com OmniVoice de fallback); motor desconhecido segue inválido.
  assert.notEqual(computeDataHash(selected), computeDataHash({ ...selected, engine: 'fish' }));
  assert.throws(
    () => computeDataHash({ ...selected, engine: 'desconhecido' as never }),
    (error: unknown) => error instanceof ApiError && error.httpStatus === 422,
  );
});

test('F1 catálogo: pendente/revogada/desconhecida nunca é aceita; generate exige novo card', () => {
  const catalog = new MemoryVoiceCatalog([homologated, pending, revoked]);
  for (const profile of [pending, revoked]) {
    const data: CardData = {
      ...base,
      voice_profile_id: profile.voice_profile_id,
      voice_revision: profile.voice_revision,
      engine: profile.engine,
    };
    assert.throws(
      () => assertVoiceSelectable(data, catalog, 'write'),
      (error: unknown) => error instanceof ApiError && error.httpStatus === 422,
    );
    assert.throws(
      () => assertVoiceSelectable(data, catalog, 'confirm'),
      (error: unknown) => error instanceof ApiError && error.httpStatus === 422,
    );
    assert.throws(
      () => assertVoiceSelectable(data, catalog, 'generate'),
      (error: unknown) => error instanceof ApiError && error.httpStatus === 409 && error.code === 'stale_confirmation',
    );
  }
  const unknown: CardData = { ...base, voice_profile_id: 'voz-inexistente', voice_revision: 1, engine: 'omnivoice' };
  assert.throws(
    () => assertVoiceSelectable(unknown, catalog, 'generate'),
    (error: unknown) => error instanceof ApiError && error.httpStatus === 409,
  );
});

test('F1 catálogo: voz revogada após confirmação invalida geração e exige reconfirmação', () => {
  const mutable = new Map<string, VoiceProfile>([[homologated.voice_profile_id, { ...homologated }]]);
  const catalog = {
    listPublicVoices: () => [...mutable.values()].filter((p) => p.status === 'homologado').map((p) => ({
      voice_profile_id: p.voice_profile_id,
      label: p.label,
      voice_revision: p.voice_revision,
      engine: p.engine,
    })),
    getVoice: (id: string) => mutable.get(id),
    hasHomologatedVoices: () => [...mutable.values()].some((p) => p.status === 'homologado'),
  };
  const data: CardData = {
    ...base,
    voice_profile_id: homologated.voice_profile_id,
    voice_revision: homologated.voice_revision,
    engine: homologated.engine,
  };
  assert.doesNotThrow(() => assertVoiceSelectable(data, catalog, 'confirm'));
  mutable.set(homologated.voice_profile_id, { ...homologated, status: 'revogado' });
  assert.equal(catalog.hasHomologatedVoices(), false);
  assert.throws(
    () => assertVoiceSelectable(data, catalog, 'generate'),
    (error: unknown) => error instanceof ApiError && error.httpStatus === 409 && error.code === 'stale_confirmation',
  );
});