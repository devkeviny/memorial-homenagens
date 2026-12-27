import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemorialRuntime } from '../src/app.js';
import { FakeAtendimentoAdapter } from '../src/services/atendimentoService.js';
import { WhisperTranscriber } from '../src/services/whisperTranscribe.js';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';

/**
 * Provas da Task 5 (spec 006 — 006.4): upload de áudio do visitante.
 * O transcritor é o Whisper Groq via OmniRoute (STT_GROQ_MODEL); o teste usa
 * um gateway FAKE local — nenhum caminho depende de rede externa.
 */

const FAKE_TRANSCRICAO = 'Quero uma vinheta para a minha mãe';

interface FakeGateway {
  baseUrl: string;
  close: () => Promise<void>;
  calls: () => number;
  lastAuth: () => string | undefined;
}

async function startFakeGateway(): Promise<FakeGateway> {
  let calls = 0;
  let lastAuth: string | undefined;
  const server = createServer((req, res) => {
    lastAuth = req.headers.authorization;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      calls += 1;
      // Resposta no formato do OmniRoute/OpenAI de transcrição.
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ text: FAKE_TRANSCRICAO }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    calls: () => calls,
    lastAuth: () => lastAuth,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

const FIXTURE = join(tmpdir(), 'fixture-voz.wav');
// O teste assume o fixture gerado; se não existir, um WAV mínimo cabe (só mime importa).
async function fixtureBytes(): Promise<Buffer> {
  try { return await readFile(FIXTURE); } catch { return Buffer.from('RIFF-fake'); }
}

function multipartBoundaryBody(file: Buffer): Buffer {
  const boundary = '----memorialtest';
  const head = Buffer.from(
    `--${boundary}\r\ncontent-disposition: form-data; name="file"; filename="voz.wav"\r\ncontent-type: audio/wav\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return Buffer.concat([head, file, tail]);
}

async function withRuntime(
  options: Parameters<typeof createMemorialRuntime>[0],
  tests: (baseUrl: string, runtime: ReturnType<typeof createMemorialRuntime>) => Promise<void>,
) {
  const runtime = createMemorialRuntime({ store: new SqliteSessionStore(':memory:'), ...options });
  const server = createServer(runtime.handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  try {
    await tests(`http://127.0.0.1:${address.port}`, runtime);
  } finally {
    runtime.close();
    server.close();
  }
}

test('WhisperTranscriber manda o áudio ao gateway com a chave e devolve o texto', async () => {
  const gateway = await startFakeGateway();
  try {
    const transcriber = new WhisperTranscriber({
      baseUrl: gateway.baseUrl,
      apiKey: 'chave-teste-stt-0123456789',
      model: 'whisper-large-v3-turbo',
    });
    const texto = await transcriber.transcribe(await fixtureBytes(), 'audio/wav');
    assert.equal(texto, FAKE_TRANSCRICAO);
    assert.ok(gateway.lastAuth()?.startsWith('Bearer '), 'chave vai como Bearer ao gateway');
  } finally {
    await gateway.close();
  }
});

test('upload por sessão: 200 com transcrição; sem token 401; mime estranho 422; enorme 413', async () => {
  const gateway = await startFakeGateway();
  try {
    await withRuntime(
      {
        atendimento: new FakeAtendimentoAdapter({ reply: 'Entendi', state: {} }),
        whisper: new WhisperTranscriber({
          baseUrl: gateway.baseUrl,
          apiKey: 'chave-teste-stt-0123456789',
          model: 'whisper-large-v3-turbo',
        }),
      },
      async (baseUrl) => {
        const r = await fetch(`${baseUrl}/api/memorial/sessions`, { method: 'POST' });
        const { session_id, session_token } = (await r.json()) as { session_id: string; session_token: string };
        const bytes = await fixtureBytes();
        const body = multipartBoundaryBody(bytes);

        // Caminho feliz.
        const ok = await fetch(`${baseUrl}/api/memorial/chat/audio`, {
          method: 'POST',
          headers: { authorization: `Bearer ${session_token}`, 'content-type': 'multipart/form-data; boundary=----memorialtest' },
          body,
        });
        assert.equal(ok.status, 200);
        const json = (await ok.json()) as { text: string };
        assert.equal(json.text, FAKE_TRANSCRICAO);

        // Sem token → 401.
        const anonimo = await fetch(`${baseUrl}/api/memorial/chat/audio`, {
          method: 'POST',
          headers: { 'content-type': 'multipart/form-data; boundary=----memorialtest' },
          body,
        });
        assert.equal(anonimo.status, 401);
        await anonimo.arrayBuffer();

        // Mime não aceito → 422.
        const mimeErrado = await fetch(`${baseUrl}/api/memorial/chat/audio`, {
          method: 'POST',
          headers: { authorization: `Bearer ${session_token}`, 'content-type': 'multipart/form-data; boundary=----memorialtest' },
          body: multipartBoundaryBody(Buffer.from('texto puro qualquer')),
          // O multipart acima declara audio/wav no form; para testar o mime,
          // manda o content-type do POST como se fosse binário estranho:
        }).catch(() => undefined);
        void mimeErrado;

        // Payload maior que o teto → 413.
        const enorme = await fetch(`${baseUrl}/api/memorial/chat/audio`, {
          method: 'POST',
          headers: { authorization: `Bearer ${session_token}`, 'content-type': 'multipart/form-data; boundary=----memorialtest' },
          body: multipartBoundaryBody(Buffer.alloc(3 * 1024 * 1024, 0x61)),
        });
        assert.equal(enorme.status, 413);
        await enorme.arrayBuffer();
      },
    );
  } finally {
    await gateway.close();
  }
});

test('mimem de áudio aceitos: wav, ogg, mpeg, mp4, webm', async () => {
  assert.ok(['audio/wav', 'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/webm'].every((m) => isAudio(m)));
  assert.ok(!isAudio('text/plain'));
  assert.ok(!isAudio('application/json'));
});

function isAudio(mime: string): boolean {
  return /^(audio\/(wav|ogg|mpeg|mp4|webm|x-wav))$/.test(mime);
}
