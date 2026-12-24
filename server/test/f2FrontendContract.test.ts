/**
 * Contrato real F2 (frontend lib real × runtime real do memorial-api).
 *
 * Diferente dos testes unitários de `src/lib/*.test.mjs` (que usam mocks de
 * resposta), aqui a lib REAL do frontend (`src/lib/memorialApi.ts`,
 * `chatState.ts`, `voiceSelection.ts`, carregada por type-stripping do Node)
 * fala HTTP com `createMemorialRuntime` + `createMemorialServer` de verdade.
 *
 * Cobre o bloqueante da revisão round 1: com catálogo homologado NÃO vazio,
 * POST /chat devolve `state` completo sem `confirmation_card` (data_version 0,
 * status collecting) — o frontend precisa tratar esse state como card, manter a
 * confirmação bloqueada e só liberar depois da escolha explícita da voz Fish
 * via PATCH do card completo.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';

import { createMemorialRuntime, createMemorialServer } from '../src/app.js';
import { FakeAtendimentoAdapter } from '../src/services/atendimentoService.js';
import { FakeJobPort } from '../src/jobs/jobPort.js';
import { MemoryVoiceCatalog } from '../src/catalog/voiceCatalog.js';
import type { CardData, VoiceProfile } from '../src/types.js';

const baseData: CardData = {
  nome: 'Maria Aparecida Souza',
  nascimento: '03/04/1948',
  falecimento: '10/12/2026',
  cidade: 'Teófilo Otoni',
  velorio: '12/12/2026 às 9h, Capela Central',
  sepultamento: '12/12/2026 às 15h, Cemitério Municipal',
  mensagem: 'Saudades eternas.',
  voz: 'voz-solene-feminina',
};

const fishProfile: VoiceProfile = {
  voice_profile_id: 'voz_fish_solene',
  label: 'Voz Solene (Fish)',
  voice_revision: 2,
  engine: 'fish',
  status: 'homologado',
};

const omniProfile: VoiceProfile = {
  voice_profile_id: 'voz_omni_fem',
  label: 'OmniVoice Feminina',
  voice_revision: 1,
  engine: 'omnivoice',
  status: 'homologado',
};

type ClientLib = Record<string, any>;

/** Localiza `src/lib/<file>` subindo a partir do teste (fonte ou dist-server). */
function findClientFile(file: string): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = resolve(dir, 'src', 'lib', file);
    if (existsSync(candidate)) return candidate;
    dir = dirname(dir);
  }
  throw new Error(`src/lib/${file} não encontrado`);
}

async function loadClientLib(file: string): Promise<ClientLib> {
  return (await import(pathToFileURL(findClientFile(file)).href)) as ClientLib;
}

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
  };
}

async function boot(
  t: test.TestContext,
  options: Parameters<typeof createMemorialRuntime>[0],
): Promise<{ baseUrl: string }> {
  const runtime = createMemorialRuntime(options);
  const server = createMemorialServer(runtime);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>((resolveClose, reject) => server.close((error) => (error ? reject(error) : resolveClose())));
    runtime.close();
  });
  const address = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${address.port}` };
}

test('contrato real F2: catálogo não vazio => state card-like sem card, seleção Fish explícita via PATCH e confirmação', async (t) => {
  const memorialApi = await loadClientLib('memorialApi.ts');
  const chatState = await loadClientLib('chatState.ts');
  const voiceSelection = await loadClientLib('voiceSelection.ts');

  const { baseUrl } = await boot(t, {
    catalog: new MemoryVoiceCatalog([omniProfile, fishProfile]),
    atendimento: new FakeAtendimentoAdapter({ reply: 'Confira os dados da homenagem.', state: { ...baseData } }),
    jobPort: new FakeJobPort(),
    audioEnabled: true,
  });

  const api = new memorialApi.MemorialApi({ baseUrl: `${baseUrl}/api/memorial`, storage: memoryStorage() });

  const catalog = await api.getVoices();
  assert.equal(catalog.has_catalog, true);
  assert.equal(catalog.preselected, null);
  assert.deepEqual(catalog.voices.map((v: { voice_profile_id: string }) => v.voice_profile_id).sort(), [
    fishProfile.voice_profile_id,
    omniProfile.voice_profile_id,
  ]);

  // Prova do contrato do servidor real com catálogo populado: sem campos de
  // voz o POST /chat devolve state completo, SEM confirmation_card, v0/collecting.
  const chat = await api.sendChat('Esses são os dados da minha mãe.');
  assert.equal(chat.confirmation_card, undefined);
  assert.equal(chat.data_version, 0);
  assert.equal(chat.status, 'collecting');
  assert.equal(chat.state.nome, baseData.nome);
  assert.equal('voice_profile_id' in chat.state, false);

  // Frontend real: o state card-like vira o card da tela (sem voz pré-selecionada).
  const view = chatState.readChatResponse(chat);
  assert.equal(view.invalidCard, false);
  assert.equal(view.confirmationCard, null);
  assert.equal(view.card.nome, baseData.nome);
  assert.equal(view.version, 0);
  assert.equal(view.status, 'collecting');
  assert.equal('engine' in view.card, false);

  // Só Fish é oferecida; sem escolha explícita a confirmação fica bloqueada.
  const modeBefore = voiceSelection.voiceSelectionState(catalog, view.card);
  assert.equal(modeBefore.kind, 'choose');
  assert.deepEqual(modeBefore.options.map((v: { engine: string }) => v.engine), ['fish']);
  assert.equal(modeBefore.options[0].voice_profile_id, fishProfile.voice_profile_id);
  assert.equal(voiceSelection.canConfirmVoice(modeBefore), false);

  // Fail-closed do servidor real: sem card persistido, confirmar é rejeitado.
  await assert.rejects(
    api.confirm(0),
    (error: { code?: string }) => error.code === 'incomplete_data',
  );

  // Escolha explícita: PATCH do card COMPLETO com os três campos Fish na versão corrente (0).
  const chosenCard = voiceSelection.withVoiceSelection(view.card, modeBefore.options[0]);
  const saved = await api.patchData(chosenCard, 0);
  assert.equal(saved.data_version, 1);
  assert.equal(saved.status, 'awaiting_confirmation');
  assert.equal(saved.data.voice_profile_id, fishProfile.voice_profile_id);
  assert.equal(saved.data.voice_revision, fishProfile.voice_revision);
  assert.equal(saved.data.engine, 'fish');

  const modeAfter = voiceSelection.voiceSelectionState(catalog, saved.data);
  assert.equal(modeAfter.kind, 'selected');
  assert.equal(modeAfter.voice.engine, 'fish');
  assert.equal(voiceSelection.canConfirmVoice(modeAfter), true);

  const confirmation = await api.confirm(saved.data_version);
  assert.equal(typeof confirmation.confirmation_token, 'string');
  assert.equal(typeof confirmation.receipt_id, 'string');
  assert.equal(confirmation.data_version, 1);

  // Turno seguinte de conversa: a seleção explícita é preservada (mesmo hash, sem bump).
  const followUp = chatState.readChatResponse(await api.sendChat('Obrigado.'));
  assert.equal(followUp.confirmationCard?.data_version, 1);
  assert.equal(followUp.card.engine, 'fish');
  assert.equal(voiceSelection.voiceSelectionState(catalog, followUp.card).kind, 'selected');

  // Recarregar a página: hidratação real via GET /sessions/:id.
  const state = await api.getState();
  const hydrated = chatState.hydrateSession(state);
  assert.equal(hydrated.card.voice_profile_id, fishProfile.voice_profile_id);
  assert.equal(hydrated.card.engine, 'fish');
  assert.equal(hydrated.version, 1);
  assert.equal(hydrated.status, 'confirmed');
  assert.equal(hydrated.receiptId, confirmation.receipt_id);
  assert.equal(hydrated.confirmationActive, true);
});

test('contrato real F2: catálogo sem voz Fish => none aprovada, frontend bloqueia mesmo com OmniVoice homologada no PATCH', async (t) => {
  const memorialApi = await loadClientLib('memorialApi.ts');
  const chatState = await loadClientLib('chatState.ts');
  const voiceSelection = await loadClientLib('voiceSelection.ts');

  const { baseUrl } = await boot(t, {
    catalog: new MemoryVoiceCatalog([omniProfile]),
    atendimento: new FakeAtendimentoAdapter({ reply: 'Confira os dados.', state: { ...baseData } }),
    jobPort: new FakeJobPort(),
    audioEnabled: true,
  });

  const api = new memorialApi.MemorialApi({ baseUrl: `${baseUrl}/api/memorial`, storage: memoryStorage() });
  const catalog = await api.getVoices();
  assert.equal(catalog.has_catalog, true);
  assert.deepEqual(voiceSelection.approvedVoices(catalog.voices), []);

  const view = chatState.readChatResponse(await api.sendChat('Dados completos.'));
  assert.equal(view.card.nome, baseData.nome);
  const mode = voiceSelection.voiceSelectionState(catalog, view.card);
  assert.equal(mode.kind, 'blocked');
  assert.equal(voiceSelection.canConfirmVoice(mode), false);

  // O servidor aceita OmniVoice homologada no PATCH, mas o frontend segue fail-closed
  // (nunca oferece nem confirma com voz fora de Fish).
  const omniCard = voiceSelection.withVoiceSelection(view.card, {
    voice_profile_id: omniProfile.voice_profile_id,
    voice_revision: omniProfile.voice_revision,
    engine: omniProfile.engine,
    label: omniProfile.label,
  });
  const saved = await api.patchData(omniCard, 0);
  assert.equal(saved.status, 'awaiting_confirmation');
  const modeWithOmni = voiceSelection.voiceSelectionState(catalog, saved.data);
  assert.equal(modeWithOmni.kind, 'blocked');
  assert.equal(voiceSelection.canConfirmVoice(modeWithOmni), false);
});

test('contrato real F2: catálogo vazio => confirmation_card real vira card, modo padrão PT-BR e confirmação liberada', async (t) => {
  const memorialApi = await loadClientLib('memorialApi.ts');
  const chatState = await loadClientLib('chatState.ts');
  const voiceSelection = await loadClientLib('voiceSelection.ts');

  const { baseUrl } = await boot(t, {
    atendimento: new FakeAtendimentoAdapter({ reply: 'Segue o cartão.', state: { ...baseData } }),
    jobPort: new FakeJobPort(),
    audioEnabled: true,
  });

  const api = new memorialApi.MemorialApi({ baseUrl: `${baseUrl}/api/memorial`, storage: memoryStorage() });
  const catalog = await api.getVoices();
  assert.equal(catalog.has_catalog, false);
  assert.deepEqual(catalog.voices, []);

  const chat = await api.sendChat('Dados completos.');
  assert.ok(chat.confirmation_card);
  const view = chatState.readChatResponse(chat);
  assert.equal(view.invalidCard, false);
  assert.equal(view.card.nome, baseData.nome);
  assert.equal(view.version, chat.confirmation_card.data_version);
  assert.equal(view.confirmationCard.data_hash, chat.confirmation_card.data_hash);

  const mode = voiceSelection.voiceSelectionState(catalog, view.card);
  assert.equal(mode.kind, 'default');
  assert.equal(voiceSelection.canConfirmVoice(mode), true);

  const confirmation = await api.confirm(view.version);
  assert.equal(typeof confirmation.confirmation_token, 'string');

  const hydrated = chatState.hydrateSession(await api.getState());
  assert.equal(hydrated.card.nome, baseData.nome);
  assert.equal(hydrated.version, view.version);
  assert.equal(hydrated.confirmationActive, true);
  assert.equal(hydrated.receiptId, confirmation.receipt_id);
});
