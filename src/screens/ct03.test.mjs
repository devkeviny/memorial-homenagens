import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';

test('CT03 Chat e Histórico não usam simulação ou áudio local', async () => {
  for (const file of ['ChatScreen.tsx', 'HistoricoScreen.tsx']) {
    const source = await readFile(new URL(`./${file}`, import.meta.url), 'utf8');
    for (const forbidden of ['simulateProcessingResponse', 'createSolemnAudioBlob', 'handleSendVoice', 'speechSynthesis', '00:42', 'audio:vinheta']) {
      assert.equal(source.includes(forbidden), false, `${file} contém ${forbidden}`);
    }
  }
});
