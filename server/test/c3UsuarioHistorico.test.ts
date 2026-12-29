/**
 * C3/SPEC 007 (RF5): login leve (magic link) + histórico por usuário no
 * Supabase. As rotas são provadas contra portas falsas injetadas — o contrato
 * com o Supabase real é validado separadamente em E2E contra o projeto de
 * produção (ver specs/007 …/c3-evidencias).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';
import { createMemorialRuntime, type MemorialRuntime } from '../src/app.js';
import type { SupabaseAuthPort, SupabaseSession, SupabaseUser } from '../src/services/supabaseAuth.js';
import type { UserHistoryPort, UserVinhetaRow } from '../src/services/supabaseHistory.js';

const data = { nome: 'Ana', nascimento: '01/01/1950', falecimento: '01/01/2020', cidade: 'Salvador', velorio: 'Capela Municipal, 21/12 às 8h', sepultamento: 'Cemitério Parque da Paz, 22/12 às 9h', mensagem: 'Saudades', voz: 'voz-solene-feminina' };

function makeServer(overrides?: {
  auth?: Partial<SupabaseAuthPort>;
  history?: Partial<UserHistoryPort>;
}): { runtime: MemorialRuntime; close: () => void; savedVinhetas: Array<Record<string, unknown>>; magicLinks: string[] } {
  const dir = mkdtempSync(join(tmpdir(), 'mem-c3-'));
  const savedVinhetas: Array<Record<string, unknown>> = [];
  const magicLinks: string[] = [];
  const auth: SupabaseAuthPort = {
    sendMagicLink: async (email) => { magicLinks.push(email); return true; },
    verifyOtpToken: async (tokenHash): Promise<SupabaseSession | null> => {
      if (tokenHash === 'token_valido') {
        return {
          user: { user_id: '00000000-0000-4000-8000-0000000000c3', email: 'teste@example.com' },
          access_token: 'access_c3', refresh_token: 'refresh_c3', expires_at: 9999999999,
        };
      }
      return null;
    },
    getUser: async (accessToken): Promise<SupabaseUser | null> => {
      if (accessToken === 'access_c3') return { user_id: '00000000-0000-4000-8000-0000000000c3', email: 'teste@example.com' };
      return null;
    },
    ...overrides?.auth,
  };
  const history: UserHistoryPort = {
    saveVinheta: async (input) => { savedVinhetas.push({ ...input }); return true; },
    listVinhetas: async () => [],
    getVinheta: async () => null,
    ...overrides?.history,
  };
  const runtime = createMemorialRuntime({
    store: new SqliteSessionStore(join(dir, 'state.db')),
    supabaseAuth: auth,
    supabaseHistory: history,
    allowedOrigin: 'https://memorial.example',
  });
  return {
    runtime,
    close: () => { runtime.store.close(); rmSync(dir, { recursive: true, force: true }); },
    savedVinhetas,
    magicLinks,
  };
}

function request(runtime: MemorialRuntime, method: string, path: string, body?: unknown, token?: string): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = {
      method, url: path,
      socket: { remoteAddress: '127.0.0.1' },
      headers: {
        ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      on: (event: string, cb: (chunk?: Buffer) => void) => {
        if (event === 'data' && payload) cb(payload);
        if (event === 'end') cb?.();
      },
    } as never;
    const chunks: Buffer[] = [];
    const res = {
      writeHead: (status: number) => { (res as any).status = status; return status; },
      setHeader: () => {},
      end: (out?: Buffer | string) => {
        if (out) chunks.push(Buffer.isBuffer(out) ? out : Buffer.from(out));
        try {
          const text = Buffer.concat(chunks).toString() || '{}';
          resolve({ status: (res as any).status ?? 200, json: JSON.parse(text) });
        } catch (e) { reject(e); }
      },
    } as never;
    runtime.handler(req, res as never);
    void Promise.resolve().catch(reject);
  });
}

test('C3.1 magic link: e-mail válido → 200 e porta chamada; inválido → 422', async (t) => {
  const srv = makeServer();
  t.after(srv.close);
  const ok = await request(srv.runtime, 'POST', '/api/memorial/auth/magiclink', { email: 'teste@example.com' });
  assert.equal(ok.status, 200);
  assert.ok(ok.json.ok);
  assert.deepEqual(srv.magicLinks, ['teste@example.com']);
  const ruim = await request(srv.runtime, 'POST', '/api/memorial/auth/magiclink', { email: 'nao-e-email' });
  assert.equal(ruim.status, 422);
  assert.equal(ruim.json.error.code, 'invalid_email');
});

test('C3.2 verify: token válido → sessão; token inválido → 401', async (t) => {
  const srv = makeServer();
  t.after(srv.close);
  const ok = await request(srv.runtime, 'POST', '/api/memorial/auth/verify', { token_hash: 'token_valido', type: 'magiclink' });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.user.user_id, '00000000-0000-4000-8000-0000000000c3');
  assert.equal(ok.json.access_token, 'access_c3');
  const ruim = await request(srv.runtime, 'POST', '/api/memorial/auth/verify', { token_hash: 'token_expirado', type: 'magiclink' });
  assert.equal(ruim.status, 401);
  assert.equal(ruim.json.error.code, 'invalid_login');
});

test('C3.3 histórico do usuário: 401 sem JWT; 200 com; vazio quando sem linhas', async (t) => {
  const srv = makeServer();
  t.after(srv.close);
  const semAuth = await request(srv.runtime, 'GET', '/api/memorial/user/history', undefined);
  assert.equal(semAuth.status, 401);
  const jwtRuim = await request(srv.runtime, 'GET', '/api/memorial/user/history', undefined, 'jwt_falso');
  assert.equal(jwtRuim.status, 401);
  const ok = await request(srv.runtime, 'GET', '/api/memorial/user/history', undefined, 'access_c3');
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.vinhetas, []);
});

test('C3.4 salvar vinheta do usuário: job done da própria sessão → 201; job de outra sessão → 403; job pendente → 409', async (t) => {
  const srv = makeServer();
  t.after(srv.close);
  // Sessão real + job real concluído
  const created = srv.runtime.store.createSession();
  const card = srv.runtime.store.updateCardData(created.session.session_id, created.session_token, data as never, 0);
  assert.equal(card.status, 'updated');
  const confirmed = srv.runtime.store.confirm(created.session.session_id, created.session_token, 1);
  if (confirmed.status !== 'confirmed') throw new Error('confirmação falhou');
  const job = srv.runtime.store.createJobWithConsumedToken({
    sessionId: created.session.session_id,
    sessionToken: created.session_token,
    dataVersion: 1,
    confirmationToken: confirmed.confirmation_token,
    audioEnabled: true,
  });
  if (job.status !== 'created') throw new Error(`job não criado: ${job.status === 'rejected' ? job.error.code : '?'}`);
  const done = srv.runtime.store.completeJob(job.job.job_id, {
    artifacts: [{ artifact_id: 'a'.repeat(32), content_type: 'audio/mpeg', duration_ms: 1234 }],
  });
  assert.equal(done.status, 'done');  const artifactUrl = `/api/memorial/artifacts/artifact_${'a'.repeat(32)}`;

  const ok = await request(srv.runtime, 'POST', '/api/memorial/user/vinhetas', {
    job_id: done.job_id, title: 'Ana', artifact_url: artifactUrl, duration_ms: 1234,
    session_token: created.session_token,
  }, 'access_c3');
  assert.equal(ok.status, 201);
  assert.deepEqual(srv.savedVinhetas.map((v) => (v as any).job_id), [done.job_id]);
  assert.equal((srv.savedVinhetas[0] as any).user_id, '00000000-0000-4000-8000-0000000000c3');
  assert.equal((srv.savedVinhetas[0] as any).artifact_url, artifactUrl);

  // Job de OUTRA sessão (nunca promovido): 403
  const other = srv.runtime.store.createSession();
  const otherCard = srv.runtime.store.updateCardData(other.session.session_id, other.session_token, data as never, 0);
  assert.equal(otherCard.status, 'updated');
  const otherConfirmed = srv.runtime.store.confirm(other.session.session_id, other.session_token, 1);
  if (otherConfirmed.status !== 'confirmed') throw new Error('confirmação falhou');
  const otherJob = srv.runtime.store.createJobWithConsumedToken({
    sessionId: other.session.session_id,
    sessionToken: other.session_token,
    dataVersion: 1,
    confirmationToken: otherConfirmed.confirmation_token,
    audioEnabled: true,
  });
  if (otherJob.status !== 'created') throw new Error('job não criado');
  // Job de outra sessão: 403 (o session_token é da própria sessão do ladrão,
  // o job não é dela — nunca é promovido ao histórico do usuário).
  const roubado = await request(srv.runtime, 'POST', '/api/memorial/user/vinhetas', { job_id: otherJob.job.job_id, session_token: created.session_token }, 'access_c3');
  assert.equal(roubado.status, 403);

  // Job em andamento (não done) da PRÓPRIA sessão: 409, sem gravar nada.
  const emAndamento = await request(srv.runtime, 'POST', '/api/memorial/user/vinhetas', { job_id: otherJob.job.job_id, session_token: other.session_token }, 'access_c3');
  assert.equal(emAndamento.status, 409);
});

test('C3.5 portas desligadas (produção sem Supabase): rotas 503, servidor vivo', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mem-c3-off-'));
  const runtime = createMemorialRuntime({
    store: new SqliteSessionStore(join(dir, 'state.db')),
    allowedOrigin: 'https://memorial.example',
  });
  t.after(() => { runtime.store.close(); rmSync(dir, { recursive: true, force: true }); });
  const login = await request(runtime, 'POST', '/api/memorial/auth/magiclink', { email: 'x@example.com' });
  assert.equal(login.status, 503);
  const hist = await request(runtime, 'GET', '/api/memorial/user/history', undefined, 'access_c3');
  assert.equal(hist.status, 503);
  // O fallback anônimo segue vivo
  const anon = await request(runtime, 'GET', '/api/memorial/voices');
  assert.equal(anon.status, 200);
});

test('C3.6 história lista linhas do Supabase na ordem retornada (mais recente primeiro)', async (t) => {
  const linhas: UserVinhetaRow[] = [
    { id: '1', job_id: 'job_b', title: 'B', artifact_url: '/api/memorial/artifacts/artifact_b', duration_ms: 200, metadata: {}, created_at: '2026-12-29T10:00:00Z' },
    { id: '2', job_id: 'job_a', title: 'A', artifact_url: null, duration_ms: null, metadata: {}, created_at: '2026-12-28T10:00:00Z' },
  ];
  const srv = makeServer({ history: { listVinhetas: async () => linhas } });
  t.after(srv.close);
  const ok = await request(srv.runtime, 'GET', '/api/memorial/user/history', undefined, 'access_c3');
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.vinhetas.map((v: UserVinhetaRow) => v.job_id), ['job_b', 'job_a']);
});
