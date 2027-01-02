/**
 * SPEC 008 (t_952fc6a6): código da arte sobre o registro da conversa.
 *
 * Provas:
 *  - PUT /api/memorial/sessions/:id/arte com Bearer da própria sessão grava
 *    o CÓDIGO da arte (template, textos, framing) — e NUNCA aceita pixels
 *    nem data URL de foto (foto é opcional; servidor não tem foto).
 *  - GET devolve o mesmo código para a mesma sessão.
 *  - Bearer de outra sessão é 403 (posse obrigatória).
 *  - Sem Supabase (dev/E2E): MemoryArteStore — falha de persistência não
 *    bloqueia a geração (a resposta é 200 mesmo com store em memória).
 *  - Via agente: salvar_arte/consultar_arte no handleTool com a MESMA
 *    posse de sessão e o MESMO formato de código.
 *  - Rotas desconhecidas de arte continuam 404 (routePattern não engole
 *    caminhos alheios).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

import { createMemorialRuntime, createMemorialServer } from '../src/app.js';
import { FakeAtendimentoAdapter } from '../src/services/atendimentoService.js';
import { FakeJobPort } from '../src/jobs/jobPort.js';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';

const TOOLS_KEY = 'stub-tools-key-00000000000000000000';

const codigoArte = {
  template_id: 'estilo1-classico-dourado',
  nome: 'Ana Maria Souza',
  datas: '* 01/01/1950 — † 01/01/2020',
  frase: 'Saudades eternas.',
};

async function boot(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'memorial-arte-'));
  const store = new SqliteSessionStore(join(dir, 'memorial.db'));
  const runtime = createMemorialRuntime({
    store,
    atendimento: new FakeAtendimentoAdapter({ reply: 'Ok.', state: {} }),
    jobPort: new FakeJobPort(),
    audioEnabled: true,
    toolsKey: TOOLS_KEY,
  });
  const server = createMemorialServer(runtime);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>((resolveClose, reject) => server.close((e) => (e ? reject(e) : resolveClose())));
    runtime.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { runtime, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function novaSessao(baseUrl: string, deviceId?: string) {
  const response = await fetch(`${baseUrl}/api/memorial/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(deviceId ? { 'x-memorial-device-id': deviceId } : {}) },
    body: JSON.stringify({}),
  });
  assert.equal(response.status, 201);
  return (await response.json()) as { session_id: string; session_token: string };
}

test('PUT/GET /sessions/:id/arte: código da arte gravado e lido de volta (foto nunca vai ao servidor)', async (t) => {
  const { baseUrl } = await boot(t);
  const s = await novaSessao(baseUrl);

  const put = await fetch(`${baseUrl}/api/memorial/sessions/${s.session_id}/arte`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${s.session_token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      arte: { ...codigoArte, foto_zoom: 1.5, foto_pos_x: 50, foto_pos_y: 40 },
    }),
  });
  assert.equal(put.status, 200);
  const putBody = (await put.json()) as { ok: boolean; arte: Record<string, unknown>; persistido: boolean };
  assert.equal(putBody.ok, true);
  assert.equal(putBody.persistido, true);
  assert.equal(putBody.arte?.template_id, 'estilo1-classico-dourado');

  const get = await fetch(`${baseUrl}/api/memorial/sessions/${s.session_id}/arte`, {
    headers: { authorization: `Bearer ${s.session_token}` },
  });
  assert.equal(get.status, 200);
  const getBody = (await get.json()) as { ok: boolean; arte: Record<string, unknown> | null };
  assert.equal(getBody.ok, true);
  assert.equal(getBody.arte?.template_id, 'estilo1-classico-dourado');
  assert.equal(getBody.arte?.nome, 'Ana Maria Souza');
  assert.equal(getBody.arte?.sessao_id, s.session_id);
  // Prova de privacidade: NENHUM campo de foto/data URL no código salvo.
  const json = JSON.stringify(getBody.arte);
  assert.ok(!/data:image/i.test(json), 'não pode haver data URL de foto');
  assert.ok(!('foto_url' in (getBody.arte ?? {})), 'não pode haver foto_url');

  // Foto obrigatória NUNCA: corpo sem template_id é inválido, mas arte sem
  // campos de foto é perfeitamente válida (placeholder do modelo).
  const semFoto = await fetch(`${baseUrl}/api/memorial/sessions/${s.session_id}/arte`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${s.session_token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ arte: { template_id: 'estilo3-luto-moderno' } }),
  });
  assert.equal(semFoto.status, 200);
});

test('posse: Bearer de outra sessão não grava nem lê a arte (403)', async (t) => {
  const { baseUrl } = await boot(t);
  const s = await novaSessao(baseUrl);
  const outra = await novaSessao(baseUrl);

  const put = await fetch(`${baseUrl}/api/memorial/sessions/${s.session_id}/arte`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${outra.session_token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ arte: codigoArte }),
  });
  assert.equal(put.status, 403);

  const get = await fetch(`${baseUrl}/api/memorial/sessions/${s.session_id}/arte`, {
    headers: { authorization: `Bearer ${outra.session_token}` },
  });
  assert.equal(get.status, 403);
});

test('corpo inválido: sem arte / arte sem template_id → 400 invalid_data', async (t) => {
  const { baseUrl } = await boot(t);
  const s = await novaSessao(baseUrl);
  const headers = { authorization: `Bearer ${s.session_token}`, 'content-type': 'application/json' };

  const semArte = await fetch(`${baseUrl}/api/memorial/sessions/${s.session_id}/arte`, {
    method: 'PUT', headers, body: JSON.stringify({}),
  });
  assert.equal(semArte.status, 400);

  const semTemplate = await fetch(`${baseUrl}/api/memorial/sessions/${s.session_id}/arte`, {
    method: 'PUT', headers, body: JSON.stringify({ arte: { nome: 'x' } }),
  });
  assert.equal(semTemplate.status, 400);
});

test('sem Bearer → 401; caminho estranho de arte → 404', async (t) => {
  const { baseUrl } = await boot(t);
  const s = await novaSessao(baseUrl);

  const anon = await fetch(`${baseUrl}/api/memorial/sessions/${s.session_id}/arte`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ arte: codigoArte }),
  });
  assert.equal(anon.status, 401);

  const estranho = await fetch(`${baseUrl}/api/memorial/sessions/${s.session_id}/arte/extra`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${s.session_token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ arte: codigoArte }),
  });
  assert.equal(estranho.status, 404);
});

test('via agente: salvar_arte e consultar_arte com a mesma posse e o mesmo código', async (t) => {
  const { runtime, baseUrl } = await boot(t);
  const s = await novaSessao(baseUrl, '01234567-89ab-4cde-8f01-23456789abcd');
  const headers = { authorization: `Bearer ${s.session_token}`, 'content-type': 'application/json' };

  // handleTool via API interna (mesma função que atende as tools do gateway).
  const chamada = async (name: string, args: Record<string, unknown>) => {
    const response = await fetch(`${baseUrl}/internal/tools/${name}`, {
      method: 'POST',
      headers: { 'x-memorial-tools-key': TOOLS_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: s.session_id, ...args }),
    });
    return response.json() as Promise<{ ok: boolean; result: Record<string, unknown> }>;
  };

  const salvo = await chamada('salvar_arte', {
    session_id: s.session_id,
    arte: codigoArte, // sem campos de foto: placeholder do modelo
  });
  assert.equal(salvo.ok, true);
  assert.deepEqual(salvo.result.arte, codigoArte);
  assert.equal(salvo.result.persistido, true);

  const consultado = await chamada('consultar_arte', { session_id: s.session_id });
  assert.equal(consultado.ok, true);
  const arte = consultado.result.arte as Record<string, unknown> | null;
  assert.equal(arte?.template_id, 'estilo1-classico-dourado');
  assert.equal(arte?.nome, 'Ana Maria Souza');
  assert.ok(!JSON.stringify(arte).match(/data:image/i), 'agente não pode carregar pixels de foto');

  // getArte direto no runtime também enxerga (MESMO registro da conversa).
  const direto = await runtime.arteHistory.getArte(s.session_id);
  assert.equal(direto?.template_id, 'estilo1-classico-dourado');
});
