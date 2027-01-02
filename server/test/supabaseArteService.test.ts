/**
 * SPEC 008 r2 (parecer, item 4): contrato REST do SupabaseArteService com fetch
 * mockado — é a única porta de produção da arte (MemoryArteStore só cobre o
 * contrato das rotas em dev/E2E).
 *
 * Provas:
 *  - a query usa `artes->>sessao_id` (o vínculo vive DENTRO do JSON, a tabela
 *    `homenagens` não tem coluna de sessão);
 *  - escreve/README sempre com a secret key (apikey + Authorization Bearer);
 *  - linha existente → PATCH `?id=eq.<id>` com `{ artes: payload }`;
 *  - sem linha → POST `homenagens` com `nome_falecido` + `artes`;
 *  - leitura: linha inexistente/vazia → null; `artes` inválido → null;
 *  - código inválido (sem template_id) nunca vira request (false);
 *  - falha de rede propaga? NÃO: as rotas chamam dentro de try/catch; aqui só
 *    se garante o que o serviço promete: status 5xx → false / null.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { SupabaseArteService, type ArteCodigo } from '../src/services/arteHistory.js';

const BASE = 'https://supabase.example.test';
const SECRET = 'sb_secret_test_only_000000000000000000';
const SESSAO = 'sessao-123/abc'; // caracteres que precisam de encodeURIComponent

const codigo: ArteCodigo = {
  template_id: 'estilo6-lirio-lateral',
  nome: 'Ana Maria Souza',
  datas: '* 01/01/1950 — † 01/01/2020',
  frase: 'Saudades eternas.',
  cerimonia: 'Capela 1',
  foto_zoom: 1.5,
  foto_pos_x: 50,
  foto_pos_y: 40,
};

interface Chamada {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function resposta(status: number, body: unknown): Response {
  if (body === undefined) return new Response(null, { status });
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function fakeFetch(pilha: Array<Response | Error>) {
  const chamadas: Chamada[] = [];
  const fetcher = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    let body: unknown;
    if (typeof init?.body === 'string') { try { body = JSON.parse(init.body); } catch { body = init.body; } }
    chamadas.push({ url, method, headers, body });
    const next = pilha.shift();
    if (next === undefined) throw new Error(`fetch inesperado: ${method} ${url}`);
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { fetcher, chamadas };
}

test('getArte: query filtra por artes->>sessao_id, com secret key, e devolve o código salvo', async () => {
  const { fetcher, chamadas } = fakeFetch([
    resposta(200, [{ artes: { ...codigo, sessao_id: SESSAO, device_id: 'dev-1', gerada_em: '2027-01-02T00:00:00.000Z' } }]),
  ]);
  const svc = new SupabaseArteService({ baseUrl: `${BASE}/`, secretKey: SECRET, fetcher });

  const salvo = await svc.getArte(SESSAO);
  assert.equal(chamadas.length, 1);
  const c = chamadas[0]!;
  assert.equal(c.method, 'GET');
  assert.ok(c.url.startsWith(`${BASE}/rest/v1/homenagens?select=artes`), `url: ${c.url}`);
  assert.ok(c.url.includes(`artes->>sessao_id=eq.${encodeURIComponent(SESSAO)}`), `query sem o filtro do vínculo: ${c.url}`);
  assert.ok(c.url.includes('limit=1'));
  assert.equal(c.headers.apikey, SECRET);
  assert.equal(c.headers.Authorization, `Bearer ${SECRET}`);

  assert.equal(salvo?.template_id, codigo.template_id);
  assert.equal(salvo?.nome, codigo.nome);
  assert.equal(salvo?.foto_zoom, 1.5);
  assert.equal(salvo?.sessao_id, SESSAO);
  assert.equal(salvo?.device_id, 'dev-1');
  assert.equal(salvo?.gerada_em, '2027-01-02T00:00:00.000Z');
});

test('getArte: sem linha, artes inválido ou 5xx → null (nunca lança)', async () => {
  const casos: Array<{ nome: string; resposta: Response }> = [
    { nome: 'sem linha', resposta: resposta(200, []) },
    { nome: 'artes sem template_id', resposta: resposta(200, [{ artes: { nome: 'Ana' } }]) },
    { nome: 'artes null', resposta: resposta(200, [{ artes: null }]) },
    { nome: '5xx', resposta: resposta(503, { message: 'down' }) },
  ];
  for (const caso of casos) {
    const { fetcher } = fakeFetch([caso.resposta]);
    const svc = new SupabaseArteService({ baseUrl: BASE, secretKey: SECRET, fetcher });
    assert.equal(await svc.getArte('s1'), null, caso.nome);
  }
});

test('saveArte: linha existente → PATCH ?id=eq.<id> com { artes: payload } (inclui sessao_id e device_id)', async () => {
  const { fetcher, chamadas } = fakeFetch([
    resposta(200, [{ id: 'row-1' }]), // encontrarLinha
    resposta(204, undefined),         // PATCH
  ]);
  const svc = new SupabaseArteService({ baseUrl: BASE, secretKey: SECRET, fetcher });

  const ok = await svc.saveArte({ sessionId: 's1', deviceId: 'dev-1', arte: codigo });
  assert.equal(ok, true);
  assert.equal(chamadas.length, 2);

  const busca = chamadas[0]!;
  assert.equal(busca.method, 'GET');
  assert.ok(busca.url.includes('select=id'));
  assert.ok(busca.url.includes('artes->>sessao_id=eq.s1'));

  const patch = chamadas[1]!;
  assert.equal(patch.method, 'PATCH');
  assert.equal(patch.url, `${BASE}/rest/v1/homenagens?id=eq.row-1`);
  assert.equal(patch.headers.apikey, SECRET);
  assert.equal(patch.headers.Authorization, `Bearer ${SECRET}`);
  const corpo = patch.body as { artes: Record<string, unknown> };
  assert.ok(corpo.artes, 'corpo do PATCH precisa ter artes');
  assert.equal(corpo.artes.sessao_id, 's1');
  assert.equal(corpo.artes.device_id, 'dev-1');
  assert.equal(corpo.artes.template_id, codigo.template_id);
  assert.equal(corpo.artes.foto_pos_y, 40);
  assert.ok(!('foto' in corpo.artes) && !('imagem' in corpo.artes) && !('png' in corpo.artes), 'só código, nunca pixels');
  assert.equal(typeof corpo.artes.gerada_em, 'string');
});

test('saveArte: sem linha existente → POST em /rest/v1/homenagens com nome_falecido + artes', async () => {
  const { fetcher, chamadas } = fakeFetch([
    resposta(200, []),     // encontrarLinha: nada
    resposta(201, undefined), // POST
  ]);
  const svc = new SupabaseArteService({ baseUrl: BASE, secretKey: SECRET, fetcher });

  const ok = await svc.saveArte({ sessionId: 's2', arte: codigo });
  assert.equal(ok, true);
  const post = chamadas[1]!;
  assert.equal(post.method, 'POST');
  assert.equal(post.url, `${BASE}/rest/v1/homenagens`);
  const corpo = post.body as { nome_falecido: string; artes: Record<string, unknown> };
  assert.equal(corpo.nome_falecido, codigo.nome);
  assert.equal(corpo.artes.sessao_id, 's2');
  assert.equal(corpo.artes.device_id, null);
});

test('saveArte: código inválido nunca chama o fetch; resposta 4xx/5xx → false', async () => {
  const { fetcher, chamadas } = fakeFetch([]);
  const svc = new SupabaseArteService({ baseUrl: BASE, secretKey: SECRET, fetcher });
  assert.equal(await svc.saveArte({ sessionId: 's1', arte: { ...codigo, template_id: '' } }), false);
  assert.equal(chamadas.length, 0, 'código inválido não pode virar request');

  const falha = fakeFetch([resposta(500, { message: 'down' })]);
  const svc2 = new SupabaseArteService({ baseUrl: BASE, secretKey: SECRET, fetcher: falha.fetcher });
  assert.equal(await svc2.saveArte({ sessionId: 's1', arte: codigo }), false);
});

test('saveArte: erro de rede/timeout vira false (e getArte → null) — a arte nunca bloqueia pela rede', async () => {
  // encontrarLinha também falha (rede caiu) → cai no POST, que também falha → false.
  const { fetcher, chamadas } = fakeFetch([new Error('ECONNREFUSED'), new Error('ECONNREFUSED')]);
  const svc = new SupabaseArteService({ baseUrl: BASE, secretKey: SECRET, fetcher });
  assert.equal(await svc.saveArte({ sessionId: 's1', arte: codigo }), false, 'status 0 → false');
  assert.ok(chamadas.length >= 1, 'a tentativa aconteceu (não é bypass silencioso)');
  assert.equal(chamadas[0]!.method, 'GET');

  const leitura = fakeFetch([new Error('timeout')]);
  const svc2 = new SupabaseArteService({ baseUrl: BASE, secretKey: SECRET, fetcher: leitura.fetcher });
  assert.equal(await svc2.getArte('s1'), null);
});
