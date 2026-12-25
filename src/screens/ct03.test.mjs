import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(here, '..');

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) files.push(full);
  }
  return files;
}

test('CT03 Chat e Histórico não usam simulação ou áudio local', async () => {
  for (const file of ['ChatScreen.tsx', 'HistoricoScreen.tsx']) {
    const source = await readFile(new URL(`./${file}`, import.meta.url), 'utf8');
    for (const forbidden of ['simulateProcessingResponse', 'createSolemnAudioBlob', 'handleSendVoice', 'speechSynthesis', '00:42', 'audio:vinheta', 'audio:vinheta_solene_generica']) {
      assert.equal(source.includes(forbidden), false, `${file} contém ${forbidden}`);
    }
  }
});

test('CT03 Chat usa o contrato real: hidratação, card, edição, voz aprovada, polling e bytes autenticados', async () => {
  const source = await readFile(new URL('./ChatScreen.tsx', import.meta.url), 'utf8');
  const required = [
    'hydrateSession(',        // hidratação ao recarregar
    'readChatResponse(',      // conversa real / confirmation_card.data
    '.getState()',            // estado real do servidor
    '.getHistory()',          // restaura a última geração
    '.patchData(',            // edição invalida a versão
    '.confirm(',              // confirmação versionada
    '.generate(',             // geração real
    '.getVoices()',           // catálogo homologado
    'fetchArtifactBytes(',    // player por bytes baixados (não por URL pública)
    'nextPollDecision(',      // polling controlado com limite
    'voiceSelectionState(',   // seleção explícita
    'canConfirmVoice(',       // trava quando não há voz aprovada
    'composeDictationText(',  // ditado recompõe o texto (sem duplicar parcial+final)
    'describeError(',         // erros honestos
  ];
  for (const needle of required) {
    assert.ok(source.includes(needle), `ChatScreen.tsx deveria usar ${needle}`);
  }
  // Nenhum atalho: sem dados de card fake, sem duração fixa, sem URL pública de áudio.
  for (const forbidden of ['Maria Aparecida', 'const fake', 'mockJob', 'setTimeout(() => setJob', 'artifact_url: \'blob']) {
    assert.equal(source.includes(forbidden), false, `ChatScreen.tsx não deve conter ${forbidden}`);
  }
});

test('CT03 Histórico usa GET /history, cópia local rotulada e replay autenticado — sem Supabase', async () => {
  const source = await readFile(new URL('./HistoricoScreen.tsx', import.meta.url), 'utf8');
  for (const needle of ['.getHistory()', 'fetchArtifactBytes(', 'Cópia guardada neste aparelho', 'cachedAt', 'describeError(']) {
    assert.ok(source.includes(needle), `HistoricoScreen.tsx deveria usar ${needle}`);
  }
  for (const forbidden of ["from '../lib/supabase'", 'saveHomenagem', 'supabase']) {
    assert.equal(source.includes(forbidden), false, `HistoricoScreen.tsx não deve conter ${forbidden}`);
  }
});

test('Bloco B: o legado Supabase saiu do front (arquivo, imports, dependência e script)', async () => {
  // Nenhum arquivo do front pode falar com Supabase (anon) direto do navegador.
  const files = await walk(srcRoot);
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    assert.equal(/@supabase\/supabase-js|from ['"]\.\/supabase['"]|from ['"]\.\.\/lib\/supabase['"]|saveHomenagem/.test(source), false, `${file} ainda fala com Supabase`);
  }
  // src/lib/supabase.ts removido do disco
  await assert.rejects(readFile(new URL('../lib/supabase.ts', import.meta.url), 'utf8'), /ENOENT/);
  const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(Object.keys(pkg.dependencies).some((name) => name.includes('supabase')), false, 'package.json ainda depende de supabase');
  assert.equal('test:supabase' in pkg.scripts, false, 'script test:supabase ainda existe');
  // O teste do schema/RLS do servidor continua no repo (não tocamos em RLS/Supabase do servidor).
  const rls = await readFile(new URL('../../scripts/verify_supabase_rls.sh', import.meta.url), 'utf8');
  assert.ok(rls.length > 0, 'harness de RLS do servidor deve continuar existindo');
});

test('microfone é só ditado: nenhum envio de áudio do mic para /v1/voices em todo o src', async () => {
  const files = await walk(srcRoot);
  assert.ok(files.length > 0);
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    assert.equal(/\/v1\/voices/.test(source), false, `${file} referencia /v1/voices`);
    assert.equal(/ref_audio|refAudio|voiceClone|clonagem/i.test(source), false, `${file} menciona clonagem/ref_audio`);
  }
  const chat = await readFile(new URL('./ChatScreen.tsx', import.meta.url), 'utf8');
  assert.equal(/MediaRecorder|getUserMedia|AudioContext/.test(chat), false, 'ChatScreen não deve capturar áudio do microfone');
  for (const needle of ['dictationAvailable(', 'reduceDictation(', 'webkitSpeechRecognition', 'SpeechRecognition']) {
    assert.ok(chat.includes(needle), `ChatScreen.tsx deveria usar ${needle}`);
  }
});

test('CT03 ações rápidas: "Eu quero a música" conversa de verdade e "Eu quero a imagem" leva às artes', async () => {
  const source = await readFile(new URL('./ChatScreen.tsx', import.meta.url), 'utf8');
  // Rótulos exatos pedidos pelo Kevinny (24/dez/2026) e botões ligados a handlers reais.
  for (const needle of [
    "MUSIC_ACTION_LABEL = 'Eu quero a música'",
    "IMAGE_ACTION_LABEL = 'Eu quero a imagem'",
    'aria-label={MUSIC_ACTION_LABEL}',
    'aria-label={IMAGE_ACTION_LABEL}',
    'onClick={requestMusic}',
    'onClick={requestImage}',
    'sendText(MUSIC_ACTION_TEXT)',
    "onNavigate('artes-submenu')",
  ]) {
    assert.ok(source.includes(needle), `ChatScreen.tsx deveria conter ${needle}`);
  }
  // A ação de música usa o MESMO caminho real de conversa (sendChat), nunca atalho local.
  assert.ok(/const requestMusic = \(\) => \{[\s\S]{0,200}sendText\(MUSIC_ACTION_TEXT\)/.test(source), 'requestMusic deve enviar mensagem real pelo chat');
  // A ação de imagem não simula geração de arte: sem resumo, mostra o aviso
  // honesto no chat; com o resumo em mãos (P0-5/P1-7), abre as Postagens com os
  // dados já preenchidos — que é exatamente o que o visitante pediu.
  const imageFn = source.slice(source.indexOf('const requestImage'), source.indexOf('const requestImage') + 400);
  assert.equal(/fetch\(|setArtFeed|setArtStory|renderSolemnArt/.test(imageFn), false, 'requestImage não pode simular geração de arte');
  assert.ok(imageFn.includes('setImageHint(true)'), 'sem resumo, requestImage deve mostrar o aviso honesto de imagem');
  assert.ok(imageFn.includes("onNavigate('artes-submenu')"), 'com resumo, requestImage leva às Postagens (dados preenchidos)');
  assert.ok(source.includes('Abrir Postagens (imagens)'), 'o aviso deve oferecer o botão Abrir Postagens (imagens)');
  assert.ok(source.includes("onClick={() => onNavigate('artes-submenu')}"), 'o botão deve abrir a área de artes de verdade');
});
