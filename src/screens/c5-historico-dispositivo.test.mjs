/**
 * C5/SPEC 007 (t_823c80d7): travas do fluxo "sem login, histórico no
 * navegador". São asserções sobre o texto-fonte das telas (mesma técnica dos
 * ct-ux/ct03) — provam o que o visitante vê e onde os dados moram.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const read = (relative) => readFile(new URL(relative, import.meta.url), 'utf8');

test('C5: a UI principal NÃO oferece login (sem botão Entrar/Sair, sem rota #entrar iniciada pela tela)', async () => {
  const historico = await read('./HistoricoScreen.tsx');
  for (const gone of ['signIn', 'signOut', '>Entrar<', '>Sair<', "onNavigate('login')", 'LogIn', 'LogOut']) {
    assert.equal(historico.includes(gone), false, `HistoricoScreen.tsx não deve mais conter ${gone}`);
  }
  // A rota de login (C3) continua existindo no App — como opção futura.
  const app = await read('../App.tsx');
  assert.ok(app.includes('LoginLeveScreen'), 'a rota de login permanece no código (documentada como opção/futura)');
  assert.ok(app.includes("'login'"), 'a rota #entrar continua registrada no App');
});

test('C5: o histórico do dispositivo aparece sempre que o visitante volta pelo mesmo navegador', async () => {
  const historico = await read('./HistoricoScreen.tsx');
  assert.ok(historico.includes('readDeviceHistory('), 'lê o histórico local quando não há servidor');
  assert.ok(historico.includes('saveDeviceHistory('), 'guarda o histórico local');
  assert.ok(historico.includes('cachedAudioBytes('), 'áudio: cache local primeiro, servidor como fallback');
  assert.ok(historico.includes("'Neste navegador'"), 'badge honesto quando a fonte é o próprio dispositivo');
  assert.ok(historico.includes('Salva neste navegador'), 'selo da linha local');
  // Nada de TTL de 7 dias prometido para quem está no mesmo navegador.
  assert.equal(historico.includes('guardadas por 7 dias'), false);
  // Travas antigas seguem de pé.
  for (const forbidden of ['Cópia guardada neste aparelho', 'cachedAt', 'Limpar cópia local', 'CACHE_KEY', 'supabase']) {
    assert.equal(historico.includes(forbidden), false, `HistoricoScreen.tsx não deve conter ${forbidden}`);
  }
  for (const needle of ['.getHistory()', 'fetchArtifactBytes(', 'describeError(']) {
    assert.ok(historico.includes(needle), `HistoricoScreen.tsx deveria usar ${needle}`);
  }
});

test('C5: a conversa mora no localStorage do dispositivo (sessionStorage da aba só na migração)', async () => {
  const chat = await read('./ChatScreen.tsx');
  assert.ok(chat.includes("const TRANSCRIPT_KEY = 'memorial_device_conversation_v1'"), 'chave do transcript é a do dispositivo');
  assert.ok(chat.includes('window.localStorage'), 'a conversa é persistida no localStorage');
  assert.ok(chat.includes('function transcriptArea'), 'helper de storage com migração do sessionStorage legado');
  assert.ok(chat.includes('LEGACY_TRANSCRIPT_KEY'), 'chave legada migrada uma vez');
  assert.ok(chat.includes('transcriptArea()'), 'leitura/escrita pela área do dispositivo');
  // Travas antigas (ct-ux/ct03) preservadas.
  for (const needle of ['function restoreMessageAudio', 'restoreTranscript', 'reconcilePendingAudio', "const [example, setExample] = useState<string | undefined>(undefined);"]) {
    assert.ok(chat.includes(needle), `ChatScreen.tsx deveria manter ${needle}`);
  }
  assert.ok(chat.includes('cachedAudioBytes('), 'áudio do chat usa o cache do dispositivo');
});

test('C5: a arte em imagem é guardada pelo CÓDIGO (template + textos), nunca pelos pixels', async () => {
  const templates = await read('./TemplatesArtesScreen.tsx');
  assert.ok(templates.includes('saveDeviceArte('), 'salva o código da arte ao baixar');
  assert.ok(templates.includes('readDeviceArte('), 're-renderiza a partir do código quando o visitante volta');
  assert.ok(templates.includes('api.hasSession()'), 'prefill do atendimento intacto (ct-ux)');
  const lib = await read('../lib/localHistory.ts');
  assert.equal(lib.includes('photoUrl'), false, 'a foto escolhida NÃO vai para o localStorage');
});

test('C5: nenhuma credencial no cliente — o device-id é âncora anônima e o source não cita segredo', async () => {
  const device = await read('../lib/deviceId.ts');
  assert.ok(device.includes("DEVICE_ID_KEY = 'memorial_device_v1'"));
  assert.ok(device.includes("DEVICE_ID_HEADER = 'x-memorial-device-id'"));
  for (const src of ['../lib/audioCache.ts', '../lib/localHistory.ts']) {
    const text = await read(src);
    assert.equal(/SUPABASE_|SERVICE_ROLE|API_KEY|secret/i.test(text), false, `${src} não pode citar credencial`);
  }
});
