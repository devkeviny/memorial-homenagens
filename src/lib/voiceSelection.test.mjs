import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APPROVED_VOICE_ENGINES,
  approvedVoices,
  canConfirmVoice,
  cardVoice,
  voiceSelectionState,
  withVoiceSelection,
  withoutVoiceSelection,
} from './voiceSelection.ts';

const fish = { voice_profile_id: 'voz_fish_solene', label: 'Voz Solene (Fish)', voice_revision: 2, engine: 'fish' };
const omni = { voice_profile_id: 'voz_omni_fem', label: 'OmniVoice Feminina', voice_revision: 1, engine: 'omnivoice' };
const catalog = (voices) => ({
  voices,
  default_mode: { mode: 'default_pt_br', label: 'Narração padrão PT-BR' },
  preselected: null,
  has_catalog: voices.length > 0,
});
const card = (extra = {}) => ({
  nome: 'Maria Aparecida Souza',
  nascimento: '03/04/1948',
  falecimento: '10/12/2026',
  cidade: 'Teófilo Otoni',
  velorio: '12/12/2026 às 9h',
  sepultamento: '12/12/2026 às 15h',
  mensagem: 'Saudades eternas.',
  voz: 'voz-solene-feminina',
  ...extra,
});

test('só Fish é voz aprovada (decisão do Kevinny)', () => {
  assert.deepEqual(APPROVED_VOICE_ENGINES, ['fish']);
  assert.deepEqual(approvedVoices([fish, omni]), [fish]);
});

test('sem escolha explícita nunca há pré-seleção: estado é choose', () => {
  const mode = voiceSelectionState(catalog([omni, fish]), card());
  assert.equal(mode.kind, 'choose');
  assert.deepEqual(mode.options.map(v => v.voice_profile_id), [fish.voice_profile_id]);
  assert.equal(canConfirmVoice(mode), false);
});

test('catálogo vazio => modo PT-BR padrão declarado pelo servidor', () => {
  const mode = voiceSelectionState(catalog([]), card());
  assert.deepEqual(mode, { kind: 'default', label: 'Narração padrão PT-BR' });
  assert.equal(canConfirmVoice(mode), true);
});

test('catálogo só com voz não aprovada => bloqueado (fail-closed)', () => {
  const mode = voiceSelectionState(catalog([omni]), card());
  assert.equal(mode.kind, 'blocked');
  assert.match(mode.reason, /não é possível confirmar/i);
  // O motivo nunca expõe jargão ("homologada", "Fish", "catálogo") ao visitante.
  assert.equal(/homologad|Fish|catálogo/i.test(mode.reason), false);
  assert.equal(canConfirmVoice(mode), false);
});

test('seleção explícita no card precisa bater com catálogo atual (perfil+revisão+motor)', () => {
  const selected = voiceSelectionState(catalog([fish]), card({ voice_profile_id: fish.voice_profile_id, voice_revision: 2, engine: 'fish' }));
  assert.equal(selected.kind, 'selected');
  assert.equal(canConfirmVoice(selected), true);

  const staleRevision = voiceSelectionState(catalog([fish]), card({ voice_profile_id: fish.voice_profile_id, voice_revision: 1, engine: 'fish' }));
  assert.equal(staleRevision.kind, 'blocked');

  const unknown = voiceSelectionState(catalog([fish]), card({ voice_profile_id: 'voz_revogada', voice_revision: 1, engine: 'fish' }));
  assert.equal(unknown.kind, 'blocked');

  const omnivoice = voiceSelectionState(catalog([omni]), card({ voice_profile_id: omni.voice_profile_id, voice_revision: 1, engine: 'omnivoice' }));
  assert.equal(omnivoice.kind, 'blocked');
});

test('withVoiceSelection grava os três campos juntos e withoutVoiceSelection limpa só eles', () => {
  const chosen = withVoiceSelection(card(), { ...fish, label: fish.label });
  assert.equal(chosen.voice_profile_id, 'voz_fish_solene');
  assert.equal(chosen.voice_revision, 2);
  assert.equal(chosen.engine, 'fish');
  assert.equal(chosen.nome, 'Maria Aparecida Souza');
  const cleared = withoutVoiceSelection(chosen);
  assert.equal('voice_profile_id' in cleared, false);
  assert.equal('engine' in cleared, false);
  assert.equal(cardVoice(cleared), null);
});
