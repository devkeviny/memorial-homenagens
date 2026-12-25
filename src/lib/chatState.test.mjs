import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeError,
  formatDuration,
  hydrateSession,
  isTerminalJob,
  jobView,
  nextPollDecision,
  parseConfirmationCard,
  readChatResponse,
} from './chatState.ts';
import { MemorialApiError } from './memorialApi.ts';

const cardData = {
  nome: 'Maria Aparecida Souza',
  nascimento: '03/04/1948',
  falecimento: '10/12/2026',
  cidade: 'Teófilo Otoni',
  velorio: '12/12/2026 às 9h, Capela Central',
  sepultamento: '12/12/2026 às 15h, Cemitério Municipal',
  mensagem: 'Saudades eternas.',
  voz: 'voz-solene-feminina',
  voice_profile_id: 'voz_fish_solene',
  voice_revision: 2,
  engine: 'fish',
  musica: { fonte: 'catalogo', catalog_id: 'piano_suave_solene', titulo: 'Piano Suave Solene' },
};
const confirmationCard = {
  type: 'confirmation_card',
  data: cardData,
  data_version: 4,
  data_hash: 'a'.repeat(64),
  actions: [
    { id: 'confirm_generate', label: '✓ Tudo certo, gerar vinheta', action: 'generate' },
    { id: 'edit_info', label: '✎ Alterar dados', action: 'edit' },
  ],
};

test('readChatResponse extrai reply real, confirmation_card.data e versão', () => {
  const view = readChatResponse({ reply: 'Segue o cartão.', data_version: 4, status: 'awaiting_confirmation', confirmation_card: confirmationCard });
  assert.equal(view.reply, 'Segue o cartão.');
  assert.equal(view.invalidCard, false);
  assert.equal(view.version, 4);
  assert.equal(view.status, 'awaiting_confirmation');
  assert.equal(view.card.nome, 'Maria Aparecida Souza');
  assert.equal(view.card.musica.catalog_id, 'piano_suave_solene');
  assert.equal(view.confirmationCard.data_hash, 'a'.repeat(64));
});

test('confirmation_card malformado não é aplicado e vira erro honesto', () => {
  assert.equal(parseConfirmationCard({ type: 'confirmation_card', data: cardData, data_version: 0, data_hash: 'x', actions: [] }), null);
  assert.equal(parseConfirmationCard({ ...confirmationCard, data: { nome: 'só nome' } }), null);
  assert.equal(parseConfirmationCard({ ...confirmationCard, data_hash: 'not-hex' }), null);
  assert.equal(parseConfirmationCard(null), null);
  const view = readChatResponse({ reply: 'oi', data_version: 2, confirmation_card: { type: 'confirmation_card', data: cardData } });
  assert.equal(view.invalidCard, true);
  assert.equal(view.card, null);
  assert.equal(view.confirmationCard, null);
});

test('resposta sem card mantém versão e status sem inventar dados', () => {
  const view = readChatResponse({ reply: 'Como se chama a pessoa?', data_version: 1, status: 'collecting' });
  assert.equal(view.card, null);
  assert.equal(view.confirmationCard, null);
  assert.equal(view.version, 1);
  assert.equal(view.invalidCard, false);
});

const baseStateCard = {
  nome: 'Maria Aparecida Souza',
  nascimento: '03/04/1948',
  falecimento: '10/12/2026',
  cidade: 'Teófilo Otoni',
  velorio: '12/12/2026 às 9h, Capela Central',
  sepultamento: '12/12/2026 às 15h, Cemitério Municipal',
  mensagem: 'Saudades eternas.',
  voz: 'voz-solene-feminina',
};

test('contrato real com catálogo não vazio: state card-like sem confirmation_card vira card (v0, collecting)', () => {
  const view = readChatResponse({ reply: 'Confira os dados.', state: baseStateCard, data_version: 0, status: 'collecting' });
  assert.equal(view.invalidCard, false);
  assert.equal(view.confirmationCard, null);
  assert.equal(view.card.nome, 'Maria Aparecida Souza');
  assert.equal(view.version, 0);
  assert.equal(view.status, 'collecting');
  // Sem campos de voz: a seleção continua pendente (voiceSelectionState => choose).
  assert.equal('engine' in view.card, false);
  assert.equal('voice_profile_id' in view.card, false);
});

test('state parcial ou com campo vazio NÃO vira card (fail-closed)', () => {
  const partial = readChatResponse({ reply: 'Qual a cidade?', state: { nome: 'Maria' }, data_version: 0, status: 'collecting' });
  assert.equal(partial.card, null);
  assert.equal(partial.invalidCard, false);
  const blank = readChatResponse({ reply: 'x', state: { ...baseStateCard, cidade: '   ' }, data_version: 0, status: 'collecting' });
  assert.equal(blank.card, null);
  assert.equal(blank.invalidCard, false);
});

test('confirmation_card tem precedência sobre state; card malformado nunca cai para state', () => {
  const withCard = readChatResponse({
    reply: 'Segue o cartão.', state: baseStateCard, data_version: 4, status: 'awaiting_confirmation', confirmation_card: confirmationCard,
  });
  assert.equal(withCard.confirmationCard.data_version, 4);
  assert.equal(withCard.card.voice_profile_id, 'voz_fish_solene');
  assert.equal(withCard.version, 4);
  const malformed = readChatResponse({
    reply: 'x', state: baseStateCard, data_version: 4, confirmation_card: { type: 'confirmation_card' },
  });
  assert.equal(malformed.invalidCard, true);
  assert.equal(malformed.card, null);
});

test('hydrateSession usa estado real e reconhece confirmação ainda válida', () => {
  const now = Date.parse('2026-12-22T12:00:00Z');
  const hydrated = hydrateSession({
    session_id: 'mem_sess_1',
    data_version: 5,
    status: 'confirmed',
    data: cardData,
    confirmation_expires_at: '2026-12-22T12:10:00Z',
    receipt_id: 'rec_123',
  }, now);
  assert.equal(hydrated.card.nome, 'Maria Aparecida Souza');
  assert.equal(hydrated.version, 5);
  assert.equal(hydrated.status, 'confirmed');
  assert.equal(hydrated.receiptId, 'rec_123');
  assert.equal(hydrated.confirmationActive, true);

  const expired = hydrateSession({ session_id: 's', data_version: 5, status: 'confirmed', data: cardData, confirmation_expires_at: '2026-12-22T11:00:00Z' }, now);
  assert.equal(expired.confirmationActive, false);

  const empty = hydrateSession({ session_id: 's', data_version: 0, status: 'collecting' }, now);
  assert.equal(empty.card, null);
  assert.equal(empty.version, 0);
  assert.equal(empty.receiptId, null);
});

test('jobView mostra só métricas reais e status terminal', () => {
  const done = jobView({
    job_id: 'mem_job_1',
    status: 'done',
    artifact_url: '/api/memorial/artifacts/artifact_0123456789abcdef0123456789abcdef',
    engine_used: 'fish',
    duration_ms: 34872,
    metrics: { duck_measured_db: -20.29, lufs: -13.37, duration_s: 34.872 },
  });
  assert.equal(done.statusLabel, 'Vinheta pronta');
  assert.equal(done.duckMeasuredDb, -20.29);
  assert.equal(done.lufs, -13.37);
  assert.equal(done.durationSeconds, 34.872);
  assert.equal(done.engineUsed, 'fish');
  assert.equal(formatDuration(done.durationSeconds), '0:35');
  assert.equal(isTerminalJob(done.status), true);

  const running = jobView({ job_id: 'j2', status: 'running', artifact_url: null, metrics: null });
  assert.equal(running.duckMeasuredDb, null);
  assert.equal(running.durationSeconds, null);
  assert.equal(formatDuration(running.durationSeconds), 'Duração não informada');
  assert.equal(isTerminalJob(running.status), false);
});

test('polling controlado para em terminal ou ao esgotar tentativas', () => {
  const running = { job_id: 'j', status: 'running', artifact_url: null };
  const done = { job_id: 'j', status: 'done', artifact_url: '/api/memorial/artifacts/artifact_0123456789abcdef0123456789abcdef' };
  const failed = { job_id: 'j', status: 'failed', artifact_url: null, error: 'render falhou' };
  assert.equal(nextPollDecision(running, 1, 20), 'continue');
  assert.equal(nextPollDecision(running, 19, 20), 'continue');
  assert.equal(nextPollDecision(running, 20, 20), 'stop');
  assert.equal(nextPollDecision(done, 1, 20), 'stop');
  assert.equal(nextPollDecision(failed, 1, 20), 'stop');
});

test('describeError traduz erros em linguagem de gente, sem jargão de engenharia', () => {
  assert.match(describeError(new MemorialApiError('version_conflict', 409, 'Versão dos dados mudou')), /Atualizamos seus dados/);
  assert.match(describeError(new MemorialApiError('invalid_session', 401, 'Sessão inválida')), /atendimento expirou/);
  assert.match(describeError(new MemorialApiError('stale_confirmation', 409, 'x')), /confirme outra vez/);
  assert.match(describeError(new MemorialApiError('incomplete_data', 409, 'Card incompleto')), /Ainda falta alguma informação/);
  assert.match(describeError(new MemorialApiError('stale_version', 409, 'x')), /Atualizamos seus dados/);
  assert.match(describeError(new MemorialApiError('audio_unavailable', 503, 'x')), /preparar o áudio/);
  assert.match(describeError(new Error('rede caiu')), /rede caiu/);
  assert.match(describeError(undefined), /Algo deu errado/);
  // Jargão de engenharia nunca aparece nas mensagens tratadas.
  for (const code of ['version_conflict', 'invalid_session', 'stale_confirmation', 'incomplete_data', 'stale_version', 'audio_unavailable', 'artifact_not_found', 'forbidden', 'job_not_found']) {
    const message = describeError(new MemorialApiError(code, 400, ''));
    for (const jargon of ['servidor', 'memorial-api', 'catálogo', 'card', 'job', 'LUFS', 'duck', 'slug']) {
      assert.equal(message.toLowerCase().includes(jargon.toLowerCase()), false, `${code} vazou "${jargon}": ${message}`);
    }
  }
});
