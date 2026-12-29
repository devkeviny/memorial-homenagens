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

test('CT03 Histórico usa GET /history e replay autenticado — sem Supabase (revisto 29/dez: cópia local saiu)', async () => {
  const source = await readFile(new URL('./HistoricoScreen.tsx', import.meta.url), 'utf8');
  for (const needle of ['.getHistory()', 'fetchArtifactBytes(', 'describeError(']) {
    assert.ok(source.includes(needle), `HistoricoScreen.tsx deveria usar ${needle}`);
  }
  // RF4 (SPEC 007, 29/dez/2026): a "cópia local" deixou de existir — decisão do
  // Kevinny. Nenhum rastro de cache local no Histórico.
  for (const gone of ['Cópia guardada neste aparelho', 'cachedAt', 'Limpar cópia local', 'CACHE_KEY']) {
    assert.equal(source.includes(gone), false, `HistoricoScreen.tsx não deve mais conter ${gone}`);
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

test('CT03 (revisto 25/dez) abertura com escolhas do servidor substitui os botões antigos', async () => {
  const source = await readFile(new URL('./ChatScreen.tsx', import.meta.url), 'utf8');
  // Os botões antigos "Eu quero a música"/"Eu quero a imagem" saíram (ordem do
  // Kevinny, 25/dez/2026): o agente abre dizendo o que faz e oferece escolhas
  // de verdade, vindas do servidor, que mandam mensagem real pelo chat.
  for (const needle of [
    'getGreeting()',
    'aria-label="Escolhas do atendimento"',
    'data-choices-for=',
    'onClick={() => chooseOnMessage(message.id, choice)}',
    'sendText(choice.label)',
    'data-choices-for=',
    'CHAT_TYPING_LABEL',
    'CHAT_RECORDING_LABEL',
    'VoiceNote',
    'parseBold(',
    'CHAT_FONT',
  ]) {
    assert.ok(source.includes(needle), `ChatScreen.tsx deveria conter ${needle}`);
  }
  // E2 do parecer do PR #9: a ação da imagem voltou (abre Postagens com os
  // dados; sem dados avisa e oferece o botão). A música continua só na conversa.
  assert.ok(source.includes('data-action="quero-imagem"'), 'a ação da imagem precisa estar no chat');
  assert.ok(source.includes("onNavigate('artes-submenu')"), 'a ação da imagem abre Postagens');
  assert.equal(source.includes('Eu quero a música'), false);
  const chooseFn = source.slice(source.indexOf('const chooseOnMessage ='), source.indexOf('const chooseOnMessage =') + 300);
  assert.ok(/sendText\(choice\.label\)/.test(chooseFn), 'C3: o clique envia o rótulo que o visitante leu, pelo caminho real de conversa');
  // A abertura não pode simular nada: o texto vem do servidor e o áudio do
  // balão só aparece quando o artefato existe (nada de chime/speechSynthesis).
  assert.equal(/speechSynthesis|AudioContext|data:audio/.test(source), false, 'nada de áudio simulado no chat');
  // SPEC 007 RF1 (29/dez/2026): a abertura PRONTA nasce no primeiro paint; a
  // confirmação do servidor anexa a fala nela — nunca acrescenta outra.
  assert.ok(source.includes("useState<Message[]>(() => mensagemInicial())"), 'a greeting pronta é o estado inicial (1º paint, sem rede)');
  const greeting = source.slice(source.indexOf('const loadGreeting'), source.indexOf('const stopReplyAudio'));
  assert.ok(/getApi\(\)\.getGreeting\(\)/.test(greeting), 'abertura vem do memorial-api');
  assert.ok(/previous\.map\(\(m\) =>/.test(greeting), 'a fala entra na greeting que já está na tela (sem duplicar)');
  assert.ok(/pollReplyAudio\(audio\.key, id\)/.test(greeting), 'a fala da abertura é acompanhada por polling');
});
