import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, createHmac } from 'node:crypto';

import { AudioServiceJobAdapter, isTestFixtureTrack, requestDigest } from '../src/adapters/audioServiceJob.js';
import { buildNarrationText, idadeNaDataDoFalecimento, ApiError, canonicalJson, type CardData, type MemorialJob } from '../src/types.js';

const CONFIRMATION_KEY = 'chave-de-recibos-com-mais-de-32-caracteres';

/** P0-4: faixa de teste do acervo nunca pode chegar ao visitante. */
test('P0-4 catálogo: fixture de teste fica de fora do listCatalog', async (t) => {
  const gateway = await mockGateway((path) => {
    if (path === '/v1/vinheta/catalog') {
      return {
        status: 200,
        json: {
          tracks: [
            { id: 'piano-prova-frente-c-e208ef45', title: 'Piano Prova Frente C', artist: 'Acervo Teste', duration_s: 44 },
            { id: 'piano_suave_solene', title: 'Piano Suave Solene', artist: 'Acervo Memorial', duration_s: 24, chorus: { start_s: 12, end_s: 20, confidence: 0.8 } },
            { id: 'cordas_serenas', title: 'Cordas Serenas', artist: 'Acervo Memorial', duration_s: 24 },
          ],
        },
      };
    }
    return { status: 502, json: {} };
  });
  t.after(() => gateway.close());

  const adapter = new AudioServiceJobAdapter({
    baseUrl: gateway.url,
    apiKey: 'chave-de-api-de-teste-com-32-caracteres',
    confirmationKey: CONFIRMATION_KEY,
  });
  const catalog = await adapter.listCatalog();
  assert.deepEqual(catalog.map((track) => track.id), ['piano_suave_solene', 'cordas_serenas']);
  assert.equal(catalog.some((track) => /teste|prova/i.test(`${track.title} ${track.artist ?? ''}`)), false);

  // O detector cobre as variações do que apareceu na auditoria.
  assert.equal(isTestFixtureTrack({ id: 'piano-prova-frente-c-e208ef45', title: 'Piano Prova Frente C', artist: 'Acervo Teste' }), true);
  assert.equal(isTestFixtureTrack({ id: 'x', title: 'Faixa de teste' }), true);
  assert.equal(isTestFixtureTrack({ id: 'y', title: 'Fixture demo' }), true);
  assert.equal(isTestFixtureTrack({ id: 'piano_suave_solene', title: 'Piano Suave Solene', artist: 'Acervo Memorial' }), false);
  assert.equal(isTestFixtureTrack({ id: 'violao_memorial', title: 'Violão Memorial', artist: 'Acervo Memorial' }), false);
  // "protestar"/"testemunho" são palavras reais em português: não podem ser confundidas.
  assert.equal(isTestFixtureTrack({ id: 'hino', title: 'Hino e testemunho de fé' }), false);
});

const baseData: CardData = {
  nome: 'João da Silva',
  nascimento: '15/04/1954',
  falecimento: '20/11/2026',
  cidade: 'São Paulo/SP',
  velorio: 'Cemitério Municipal, Sala 02, 8h',
  sepultamento: 'Cemitério da Paz, às 16h',
  mensagem: 'Sua memória permanecerá viva em cada coração que tocou.',
  voz: 'voz-solene-masculina',
  musica: { fonte: 'catalogo', catalog_id: 'piano_suave_solene', titulo: 'Piano Suave Solene' },
};

/** Verificação de recibo espelhando confirmation.py do gateway. */
function verifyReceiptLikeGateway(receipt: string, body: Record<string, unknown>): boolean {
  const [payloadB64, sigB64] = receipt.split('.');
  const payload = Buffer.from(payloadB64!.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  const signature = Buffer.from(sigB64!.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  const expected = createHmac('sha256', CONFIRMATION_KEY).update(payload).digest();
  if (signature.length !== 32 || !signature.equals(expected)) return false;
  const claims = JSON.parse(payload.toString('utf8')) as Record<string, unknown>;
  return (
    claims.v === 1 &&
    claims.event === 'confirm_generate' &&
    claims.request_sha256 === requestDigest(body) &&
    typeof claims.expires_at === 'number' &&
    typeof claims.nonce === 'string' &&
    (claims.nonce as string).length === 32
  );
}

test('F4 recibo: digest e assinatura batem com o vetor do Python (confirmation.py)', () => {
  const body = {
    preset_id: 'velorio',
    tts: {
      model: 'fish-v1',
      input: buildNarrationText(baseData),
      language: 'pt',
      response_format: 'wav',
    },
    music: { catalog_id: 'piano_suave_solene' },
    response_format: 'mp3',
    idempotency_key: 'memorial:abc123',
    overrides: { bed_pct: 10 },
  };
  // Vetor recalculado (27/12/2026) com o roteiro da identificação tripla
  // (fecho + idade); calculado com json.dumps(sort_keys=True, separators,
  // ensure_ascii=False) no lado do gateway.
  assert.equal(requestDigest(body), '6c98fe20401c70bce91ea347b5ddf0c1ae6393843e961e245cf92fbedbdeb52a');
  assert.equal(
    createHash('sha256').update(canonicalJson(body)).digest('hex'),
    '6c98fe20401c70bce91ea347b5ddf0c1ae6393843e961e245cf92fbedbdeb52a',
  );

  const adapter = new AudioServiceJobAdapter({
    baseUrl: 'http://127.0.0.1:9',
    apiKey: 'test-only-audio-key',
    confirmationKey: CONFIRMATION_KEY,
  });
  const receipt = adapter.signReceipt(body, 1797499760);
  assert.equal(verifyReceiptLikeGateway(receipt, body), true);
  // Corpo adulterado depois da assinatura não verifica.
  assert.equal(verifyReceiptLikeGateway(receipt, { ...body, preset_id: 'catedral' }), false);
});

interface MockGateway {
  url: string;
  jobs: Array<Record<string, unknown>>;
  close(): Promise<void>;
}

function mockGateway(handler: (path: string, body: Record<string, unknown>) => { status: number; json?: unknown; bytes?: Buffer }): Promise<MockGateway> {
  const jobs: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (path === '/v1/vinheta/jobs') jobs.push(body);
      const out = handler(path, body);
      if (out.bytes) {
        res.writeHead(out.status, { 'content-type': 'audio/mpeg' });
        res.end(out.bytes);
      } else {
        res.writeHead(out.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(out.json ?? {}));
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        jobs,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

function memorialJob(overrides: Partial<MemorialJob> = {}): MemorialJob {
  return {
    job_id: 'mem_job_teste',
    session_id: 'mem_sess_teste',
    data_version: 1,
    data_hash: 'a'.repeat(64),
    idempotency_key: 'idem-teste',
    status: 'queued',
    provider_job_id: 'vin_abc123',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    data: baseData,
    ...overrides,
  };
}

test('F4 adapter: dispatch assina recibo válido, poll baixa uma vez e devolve métricas', async (t) => {
  const gateway = await mockGateway((path) => {
    if (path === '/v1/vinheta/jobs') return { status: 202, json: { job_id: 'vin_abc123', status: 'queued' } };
    if (path === '/v1/jobs/vin_abc123') {
      return {
        status: 200,
        json: {
          job_id: 'vin_abc123',
          status: 'done',
          qc: { metrics: { lufs: -13.8, true_peak_dbtp: -1.4, duration_s: 31.2, cached: false, render_id: 'render123' } },
          artifacts: [{ kind: 'vinheta', download: '/v1/jobs/vin_abc123/download?kind=vinheta&token=uso-unico' }],
        },
      };
    }
    if (path === '/v1/jobs/vin_abc123/download') return { status: 200, bytes: Buffer.from('ID3-mp3-real') };
    return { status: 404, json: {} };
  });
  t.after(() => gateway.close());

  const adapter = new AudioServiceJobAdapter({
    baseUrl: gateway.url,
    apiKey: 'test-only-audio-key',
    confirmationKey: CONFIRMATION_KEY,
  });
  const providerId = await adapter.createJob({
    jobId: 'mem_job_teste',
    dataVersion: 1,
    dataHash: 'a'.repeat(64),
    data: baseData,
    idempotencyKey: 'idem-teste',
  });
  assert.equal(providerId, 'vin_abc123');
  assert.equal(gateway.jobs.length, 1);
  const sent = gateway.jobs[0]!;
  const { confirmation_receipt, ...bodyWithoutReceipt } = sent;
  assert.equal(typeof confirmation_receipt, 'string');
  assert.equal(verifyReceiptLikeGateway(confirmation_receipt as string, bodyWithoutReceipt), true);
  assert.equal((sent.tts as Record<string, unknown>).model, 'fish-v1', 'Fish primeiro');
  assert.deepEqual(sent.music, { catalog_id: 'piano_suave_solene' });

  const result = await adapter.pollJob(memorialJob());
  assert.equal(result.state, 'done');
  if (result.state !== 'done') throw new Error('esperava done');
  assert.equal(result.bytes.toString(), 'ID3-mp3-real');
  assert.equal(result.renderId, 'render123');
  assert.equal(result.engineUsed, 'fish-v1');
  assert.equal(adapter.counters.dispatch_calls, 1);
  assert.equal(adapter.counters.download_calls, 1);
});

test('F4 adapter: falha do Fish cai para OmniVoice com voice_design do gênero', async (t) => {
  let jobCount = 1; // vin_1 já existe (despacho original do Fish)
  const gateway = await mockGateway((path) => {
    if (path === '/v1/vinheta/jobs') {
      jobCount += 1;
      return { status: 202, json: { job_id: `vin_${jobCount}`, status: 'queued' } };
    }
    if (path === '/v1/jobs/vin_1') {
      return { status: 200, json: { job_id: 'vin_1', status: 'failed', error: { code: 'worker_unavailable' } } };
    }
    if (path === '/v1/jobs/vin_2') {
      return {
        status: 200,
        json: {
          job_id: 'vin_2',
          status: 'done',
          qc: { metrics: { lufs: -14.1, true_peak_dbtp: -1.6, duration_s: 29, cached: false, render_id: 'render-omni' } },
          artifacts: [{ kind: 'vinheta', download: '/v1/jobs/vin_2/download?kind=vinheta&token=x' }],
        },
      };
    }
    if (path === '/v1/jobs/vin_2/download') return { status: 200, bytes: Buffer.from('ID3-omni') };
    return { status: 404, json: {} };
  });
  t.after(() => gateway.close());

  const adapter = new AudioServiceJobAdapter({
    baseUrl: gateway.url,
    apiKey: 'test-only-audio-key',
    confirmationKey: CONFIRMATION_KEY,
  });
  const job = memorialJob({ provider_job_id: 'vin_1' });
  const first = await adapter.pollJob(job);
  assert.equal(first.state, 'pending');
  if (first.state !== 'pending') throw new Error('esperava pending');
  assert.equal(first.providerJobId, 'vin_2');
  assert.equal(first.engineUsed, 'omnivoice');
  const fallbackBody = gateway.jobs[0]!;
  const tts = fallbackBody.tts as Record<string, unknown>;
  assert.equal(tts.model, 'omnivoice');
  assert.deepEqual(tts.voice_design, { gender: 'male' });

  const second = await adapter.pollJob({ ...job, provider_job_id: 'vin_2' });
  assert.equal(second.state, 'done');
  if (second.state !== 'done') throw new Error('esperava done');
  assert.equal(second.engineUsed, 'omnivoice');
  assert.equal(adapter.counters.fallback_dispatches, 1);
});

test('F4 adapter: busca e catálogo mapeiam candidatos; erro vira 502 opaco', async (t) => {
  const gateway = await mockGateway((path, body) => {
    if (path === '/v1/vinheta/youtube/search' && body.query === 'falha') {
      return { status: 502, json: { error: { code: 'ytdlp_error', message: 'detalhe interno' } } };
    }
    if (path === '/v1/vinheta/youtube/search') {
      return {
        status: 200,
        json: {
          query: 'hallelujah',
          is_direct_url: false,
          confirmation_prompt: 'É essa música?',
          candidates: [
            { id: 'YrLk4vdY28Q', title: 'Leonard Cohen - Hallelujah', duration_s: 297, url: 'https://www.youtube.com/watch?v=YrLk4vdY28Q', uploader: 'LeonardCohenVEVO' },
          ],
        },
      };
    }
    if (path === '/v1/vinheta/catalog') {
      return { status: 200, json: { tracks: [{ id: 'piano_suave_solene', title: 'Piano Suave Solene', duration_s: 24, chorus: { start_s: 12, end_s: 20, confidence: 0.8 } }] } };
    }
    return { status: 502, json: { error: { code: 'ytdlp_error', message: 'detalhe interno' } } };
  });
  t.after(() => gateway.close());

  const adapter = new AudioServiceJobAdapter({
    baseUrl: gateway.url,
    apiKey: 'test-only-audio-key',
    confirmationKey: CONFIRMATION_KEY,
  });
  const search = await adapter.searchMusic('hallelujah');
  assert.equal(search.candidates[0]?.url, 'https://www.youtube.com/watch?v=YrLk4vdY28Q');
  const catalog = await adapter.listCatalog();
  assert.equal(catalog[0]?.chorus?.start_s, 12);
  await assert.rejects(
    adapter.searchMusic('falha'),
    (error: unknown) => error instanceof ApiError && error.code === 'music_search_failed' && !error.message.includes('interno'),
  );
});

// ---------------------------------------------------------------------------
// Identificação tripla (skill vinheta-nota-falecimento v2.0.0, §2/§6) — ordem
// do Kevinny de 25/12/2026: nome completo na abertura, nome/primeiro nome com
// idade no corpo, fecho literal com nome completo. Data de nascimento nunca
// narrada; idade calculada na data do falecimento.
// ---------------------------------------------------------------------------

test('roteiro: identificação tripla — fecho com nome completo e sem data de nascimento', () => {
  const text = buildNarrationText(baseData);
  // Abertura com nome completo.
  assert.match(text, /É com profundo pesar que comunicamos o falecimento de João da Silva, ocorrido em vinte de novembro de dois mil e vinte e seis, em São Paulo/);
  // Corpo com primeiro nome e idade calculada na data do falecimento (72).
  assert.match(text, /João da Silva parte aos setenta e dois anos de idade/);
  // Fecho literal com o nome completo.
  assert.ok(text.endsWith('Acabamos de comunicar o falecimento de João da Silva.'));
  // A data de nascimento NUNCA é narrada.
  assert.equal(text.includes('15/04/1954'), false);
  assert.equal(text.includes('nascimento'), false);
  assert.equal(text.includes('começou em'), false);
});

test('roteiro: idade usa a data do falecimento, não a data atual', () => {
  assert.equal(idadeNaDataDoFalecimento(baseData), 72);
  // Falecimento na véspera do aniversário: ainda não completou.
  assert.equal(
    idadeNaDataDoFalecimento({ ...baseData, nascimento: '15/04/1954', falecimento: '14/04/2026' }),
    71,
  );
  // No dia do aniversário: completa.
  assert.equal(
    idadeNaDataDoFalecimento({ ...baseData, nascimento: '15/04/1954', falecimento: '15/04/2026' }),
    72,
  );
  // Falecimento pouco depois do aniversário no mesmo ano.
  assert.equal(
    idadeNaDataDoFalecimento({ ...baseData, nascimento: '01/01/1954', falecimento: '02/01/2027' }),
    73,
  );
});

test('roteiro: texto entra no corpo TTS do dispatch (fecho presente no job)', async (t) => {
  const gateway = await mockGateway((path) => {
    if (path === '/v1/vinheta/jobs') return { status: 202, json: { job_id: 'vin_txt1', status: 'queued' } };
    return { status: 404, json: {} };
  });
  t.after(() => gateway.close());

  const adapter = new AudioServiceJobAdapter({
    baseUrl: gateway.url,
    apiKey: 'test-only-audio-key',
    confirmationKey: CONFIRMATION_KEY,
  });
  await adapter.createJob({
    jobId: 'mem_job_txt',
    dataVersion: 1,
    dataHash: 'a'.repeat(64),
    data: baseData,
    idempotencyKey: 'idem-txt',
  });
  const sent = gateway.jobs[0]!;
  const ttsInput = (sent.tts as Record<string, unknown>).input as string;
  assert.ok(ttsInput.endsWith('Acabamos de comunicar o falecimento de João da Silva.'));
  assert.ok(ttsInput.includes('parte aos setenta e dois anos de idade'));
  assert.equal(ttsInput.includes('15/04/1954'), false);
});

// ---------------------------------------------------------------------------
// Fallback determinístico de música (P2 do diagnóstico t_e7ccfa5f): sem
// `musica` confirmada, o bed padrão vem da flag AUDIO_DEFAULT_MUSIC_CATALOG_ID
// (vazio/ausente = comportamento atual, `type: none`).
// ---------------------------------------------------------------------------

test('fallback música: sem AUDIO_DEFAULT_MUSIC_CATALOG_ID o job sai com type none', async (t) => {
  delete process.env.AUDIO_DEFAULT_MUSIC_CATALOG_ID;
  const semMusica: CardData = { ...baseData, musica: undefined };
  const gateway = await mockGateway((path) => {
    if (path === '/v1/vinheta/jobs') return { status: 202, json: { job_id: 'vin_m1', status: 'queued' } };
    return { status: 404, json: {} };
  });
  t.after(() => gateway.close());

  const adapter = new AudioServiceJobAdapter({
    baseUrl: gateway.url,
    apiKey: 'test-only-audio-key',
    confirmationKey: CONFIRMATION_KEY,
  });
  await adapter.createJob({
    jobId: 'mem_job_m1',
    dataVersion: 1,
    dataHash: 'a'.repeat(64),
    data: semMusica,
    idempotencyKey: 'idem-m1',
  });
  assert.deepEqual(gateway.jobs[0]!.music, { type: 'none' });
});

test('fallback música: AUDIO_DEFAULT_MUSIC_CATALOG_ID vira catalog_id quando não há música', async (t) => {
  process.env.AUDIO_DEFAULT_MUSIC_CATALOG_ID = 'piano_suave_solene';
  t.after(() => delete process.env.AUDIO_DEFAULT_MUSIC_CATALOG_ID);
  const semMusica: CardData = { ...baseData, musica: undefined };
  const gateway = await mockGateway((path) => {
    if (path === '/v1/vinheta/jobs') return { status: 202, json: { job_id: 'vin_m2', status: 'queued' } };
    return { status: 404, json: {} };
  });
  t.after(() => gateway.close());

  const adapter = new AudioServiceJobAdapter({
    baseUrl: gateway.url,
    apiKey: 'test-only-audio-key',
    confirmationKey: CONFIRMATION_KEY,
  });
  await adapter.createJob({
    jobId: 'mem_job_m2',
    dataVersion: 1,
    dataHash: 'a'.repeat(64),
    data: semMusica,
    idempotencyKey: 'idem-m2',
  });
  assert.deepEqual(gateway.jobs[0]!.music, { catalog_id: 'piano_suave_solene' });
});

test('fallback música: música confirmada do visitante SEMPRE vence o default', async (t) => {
  process.env.AUDIO_DEFAULT_MUSIC_CATALOG_ID = 'cordas_serenas';
  t.after(() => delete process.env.AUDIO_DEFAULT_MUSIC_CATALOG_ID);
  const gateway = await mockGateway((path) => {
    if (path === '/v1/vinheta/jobs') return { status: 202, json: { job_id: 'vin_m3', status: 'queued' } };
    return { status: 404, json: {} };
  });
  t.after(() => gateway.close());

  const adapter = new AudioServiceJobAdapter({
    baseUrl: gateway.url,
    apiKey: 'test-only-audio-key',
    confirmationKey: CONFIRMATION_KEY,
  });
  await adapter.createJob({
    jobId: 'mem_job_m3',
    dataVersion: 1,
    dataHash: 'a'.repeat(64),
    data: baseData, // musica confirmada: piano_suave_solene
    idempotencyKey: 'idem-m3',
  });
  assert.deepEqual(gateway.jobs[0]!.music, { catalog_id: 'piano_suave_solene' });
});
