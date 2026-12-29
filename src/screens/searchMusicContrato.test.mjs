// Testes do contrato real de /music/search: a API responde o objeto PLANO
// MusicSearchResult ({query, is_direct_url, confirmation_prompt, candidates}),
// SEM wrapper {result: ...} (t_2ac23140 — card de prévia não aparecia porque o
// cliente exigia payload.result.candidates, formato de uma API falsa do review).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { MemorialApi } from '../lib/memorialApi.ts';

const SESSAO = { session_id: 'sess_teste0000000000000000000000', session_token: 'tok-xyz' };

/**
 * Stub da resposta REAL da rota /api/memorial/music/search (mesma forma de
 * server/src/adapters/audioServiceJob.ts MusicSearchResult, provada em produção
 * pelo achado_search.json do t_868e0e42: keys top-level, sem 'result').
 */
const RESPOSTA_REAL = {
  query: 'https://www.youtube.com/watch?v=2H5rusicEnc',
  is_direct_url: true,
  confirmation_prompt: 'Encontrei: Schubert - Ave Maria. Posso usar esta música?',
  candidates: [
    {
      id: '2H5rusicEnc',
      title: 'Schubert - Ave Maria',
      duration_s: 376,
      url: 'https://www.youtube.com/watch?v=2H5rusicEnc',
      thumbnail: 'https://i.ytimg.com/vi/2H5rusicEnc/hqdefault.jpg',
      uploader: 'Musicaparabodas1',
    },
  ],
};

/** MemorialApi com fetcher falso: /sessions devolve SESSAO, /music/search devolve o payload dado. */
function criarApi(payload) {
  const api = new MemorialApi({
    baseUrl: 'https://api.teste.local',
    storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    fetcher: async url => {
      const json = String(url).includes('/music/search') ? payload : SESSAO;
      return { ok: true, status: 200, json: async () => json, headers: new Map([['content-type', 'application/json']]) };
    },
  });
  return api;
}

test('searchMusic aceita a resposta PLANA da API real (candidates no topo, sem wrapper result)', async () => {
  const api = criarApi(RESPOSTA_REAL);
  const resposta = await api.searchMusic('https://www.youtube.com/watch?v=2H5rusicEnc');
  assert.equal(resposta.query, 'https://www.youtube.com/watch?v=2H5rusicEnc');
  assert.equal(resposta.candidates.length, 1);
  assert.equal(resposta.candidates[0].title, 'Schubert - Ave Maria');
  assert.equal(resposta.candidates[0].uploader, 'Musicaparabodas1');
});

test('searchMusic rejeita payload sem candidates (resposta inválida → degradação suave no chamador)', async () => {
  const api = criarApi({ error: 'invalid_response' });
  await assert.rejects(() => api.searchMusic('x'), /Resposta inválida/);
});

test('fonte: searchMusic valida candidates no TOPO do payload (não payload.result.candidates)', async () => {
  const source = await readFile(new URL('../lib/memorialApi.ts', import.meta.url), 'utf8');
  assert.ok(source.includes('Array.isArray(payload.candidates)'), 'valida payload.candidates direto');
  assert.ok(!source.includes('payload.result.candidates'), 'não espera mais o wrapper {result}');
  assert.ok(source.includes("'/music/search', 'POST'"), 'mantém a rota da busca');
});

test('fonte: ChatScreen usa searchMusic e o cache de prévia (regressão do card)', async () => {
  const source = await readFile(new URL('./ChatScreen.tsx', import.meta.url), 'utf8');
  assert.ok(source.includes('attachVisitorPreview(userMessageId, text)'), 'prévia do link colado pelo visitante');
  assert.ok(source.includes('getApi().searchMusic'), 'busca de música alimenta a prévia');
});
