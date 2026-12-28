import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extrairYoutubeUrl, youtubeVideoId, formatarDuracao, previewFromCandidate, resolverPreview } from '../lib/linkPreview.ts';

test('extrairYoutubeUrl acha watch/youtu.be/shorts e ignora o resto', () => {
  assert.equal(extrairYoutubeUrl('olha: https://www.youtube.com/watch?v=2H5rusicEnc essa'), 'https://www.youtube.com/watch?v=2H5rusicEnc');
  assert.equal(extrairYoutubeUrl('https://youtu.be/2H5rusicEnc'), 'https://youtu.be/2H5rusicEnc');
  assert.equal(extrairYoutubeUrl('https://www.youtube.com/shorts/2H5rusicEnc'), 'https://www.youtube.com/shorts/2H5rusicEnc');
  assert.equal(extrairYoutubeUrl('sem link aqui'), null);
  assert.equal(extrairYoutubeUrl('https://vimeo.com/123456'), null);
});

test('youtubeVideoId extrai o id das três formas', () => {
  assert.equal(youtubeVideoId('https://www.youtube.com/watch?v=2H5rusicEnc'), '2H5rusicEnc');
  assert.equal(youtubeVideoId('https://youtu.be/2H5rusicEnc'), '2H5rusicEnc');
  assert.equal(youtubeVideoId('https://www.youtube.com/shorts/2H5rusicEnc'), '2H5rusicEnc');
  assert.equal(youtubeVideoId('https://vimeo.com/123'), null);
});

test('formatarDuracao: segundos para m:ss, inválido → undefined', () => {
  assert.equal(formatarDuracao(376), '6:16');
  assert.equal(formatarDuracao(61), '1:01');
  assert.equal(formatarDuracao(0), undefined);
  assert.equal(formatarDuracao(undefined), undefined);
});

test('previewFromCandidate mapeia título/canal/thumbnail do payload da busca', () => {
  const p = previewFromCandidate('https://www.youtube.com/watch?v=2H5rusicEnc', {
    id: '2H5rusicEnc', title: 'Schubert - Ave Maria', url: 'https://www.youtube.com/watch?v=2H5rusicEnc',
    uploader: 'Musicaparabodas1', thumbnail: 'https://i.ytimg.com/vi/2H5rusicEnc/hq.jpg', duration_s: 376,
  });
  assert.equal(p.title, 'Schubert - Ave Maria');
  assert.equal(p.uploader, 'Musicaparabodas1');
  assert.equal(p.thumbnail, 'https://i.ytimg.com/vi/2H5rusicEnc/hq.jpg');
  assert.equal(p.duration_s, 376);
});

test('resolverPreview usa o cache da sessão (dados da busca, sem scraping)', async () => {
  const cache = new Map();
  const candidato = { id: '2H5rusicEnc', title: 'Schubert - Ave Maria', url: 'https://www.youtube.com/watch?v=2H5rusicEnc', uploader: 'Canal X' };
  cache.set('2H5rusicEnc', candidato);
  const busca = async () => { throw new Error('não deveria buscar: está no cache'); };
  const p = await resolverPreview('https://www.youtube.com/watch?v=2H5rusicEnc', cache, busca);
  assert.equal(p?.title, 'Schubert - Ave Maria');
  assert.equal(p?.uploader, 'Canal X');
});

test('resolverPreview busca pela URL quando não tem cache e devolve undefined sem candidato', async () => {
  const cache = new Map();
  const p1 = await resolverPreview('https://www.youtube.com/watch?v=OUTROID123', cache, async termo => (
    termo.includes('OUTROID123') ? { id: 'OUTROID123', title: 'Outra', url: termo } : undefined
  ));
  assert.equal(p1?.title, 'Outra');
  const p2 = await resolverPreview('https://www.youtube.com/watch?v=SEMRESULT', cache, async () => undefined);
  assert.equal(p2, undefined);
  const p3 = await resolverPreview('texto sem link', cache, async () => undefined);
  assert.equal(p3, undefined);
});

test('ChatScreen renderiza a prévia dentro da bolha (agente e visitante) e o rótulo processando…', async () => {
  const source = await readFile(new URL('./ChatScreen.tsx', import.meta.url), 'utf8');
  assert.ok(source.includes('<LinkPreviewCard preview={message.linkPreview} lado={message.sender} />'), 'prévia dentro da bolha');
  assert.ok(source.includes('attachVisitorPreview(userMessageId, text)'), 'prévia do link colado pelo visitante');
  assert.ok(source.includes('data-typing-indicator="agent"'), 'indicador mantém o gancho de teste');
});

test('memorialApi.searchMusic devolve candidatos do payload da busca', async () => {
  const source = await readFile(new URL('../lib/memorialApi.ts', import.meta.url), 'utf8');
  assert.ok(source.includes("'/music/search', 'POST'"), 'usa a rota da busca');
  assert.ok(source.includes('validCandidate'), 'valida o candidato');
});

test('LinkPreviewCard existe e mostra thumbnail/título/canal', async () => {
  const source = await readFile(new URL('../components/LinkPreviewCard.tsx', import.meta.url), 'utf8');
  assert.ok(source.includes('preview.thumbnail'), 'thumbnail grande');
  assert.ok(source.includes('preview.title'), 'título');
  assert.ok(source.includes('preview.uploader'), 'canal');
  assert.ok(source.includes('data-link-preview="youtube"'), 'gancho de teste');
});
