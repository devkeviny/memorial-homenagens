import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DATE_FIELD_ERROR,
  artesPrefill,
  VOZ_FEMININA,
  VOZ_MASCULINA,
  asciiFilename,
  collectedFieldLabels,
  dateFieldError,
  humanStatus,
  isVersionConflict,
  isValidDateBR,
  maskDateBR,
  resumeNotice,
  voiceGenderFromVoz,
  voiceGenderLabel,
} from './ux.ts';

test('status interno nunca chega em inglês ao cabeçalho', () => {
  assert.equal(humanStatus('collecting'), 'Coletando os dados');
  assert.equal(humanStatus('awaiting_confirmation'), 'Confira os dados');
  assert.equal(humanStatus('generating'), 'Preparando o áudio');
  assert.equal(humanStatus('done'), 'Homenagem pronta');
  assert.equal(humanStatus(''), '');
  for (const raw of ['collecting', 'awaiting_confirmation', 'generating', 'confirmed', 'done']) {
    const label = humanStatus(raw);
    assert.equal(label.includes(raw), false, `status ${raw} vazou no rótulo`);
    assert.equal(label.includes('_'), false, `status ${raw} vazou com underscore`);
  }
});

test('job concluído/falho manda no rótulo (generating não fica preso)', () => {
  assert.equal(humanStatus('generating', 'done'), 'Homenagem pronta');
  assert.equal(humanStatus('generating', 'failed'), 'Não conseguimos gerar o áudio');
  assert.equal(humanStatus('generating', 'running'), 'Preparando o áudio');
});

test('slug de voz vira rótulo humano', () => {
  assert.equal(voiceGenderFromVoz(VOZ_FEMININA), 'feminina');
  assert.equal(voiceGenderFromVoz(VOZ_MASCULINA), 'masculina');
  assert.equal(voiceGenderFromVoz('qualquer-coisa'), 'padrao');
  assert.equal(voiceGenderLabel(VOZ_MASCULINA), 'Masculina');
  assert.equal(voiceGenderLabel(''), 'Padrão');
  assert.equal(voiceGenderLabel(VOZ_MASCULINA).includes('voz-solene'), false);
});

test('retomada lista só o que já foi recolhido, em português', () => {
  const labels = collectedFieldLabels({ nome: 'Maria', nascimento: '05/05/1945', cidade: '', voz: VOZ_FEMININA });
  assert.deepEqual(labels, ['o nome', 'a data de nascimento', 'a voz']);
  assert.match(resumeNotice(labels), /Retomamos seu atendimento — você já havia informado o nome, a data de nascimento e a voz/);
  assert.equal(collectedFieldLabels(null).length, 0);
  assert.match(resumeNotice([]), /Pode continuar de onde parou/);
});

test('máscara de data formata enquanto digita e limita a 8 dígitos', () => {
  assert.equal(maskDateBR('05'), '05');
  assert.equal(maskDateBR('0505'), '05/05');
  assert.equal(maskDateBR('05051945'), '05/05/1945');
  assert.equal(maskDateBR('05/05/1945'), '05/05/1945');
  assert.equal(maskDateBR('abc050519459999'), '05/05/1945');
  assert.equal(maskDateBR(''), '');
});

test('validação de data recusa calendário impossível e aceita data real', () => {
  assert.equal(isValidDateBR('05/05/1945'), true);
  assert.equal(isValidDateBR('29/02/2024'), true);
  assert.equal(isValidDateBR('31/02/2024'), false);
  assert.equal(isValidDateBR('32/13/2024'), false);
  assert.equal(isValidDateBR('5/5/1945'), false);
  assert.equal(isValidDateBR(''), false);
  assert.equal(dateFieldError(''), null);
  assert.equal(dateFieldError('05/05/1945'), null);
  assert.equal(dateFieldError('31/02/2024'), DATE_FIELD_ERROR);
  assert.match(DATE_FIELD_ERROR, /ex\.: 05\/05\/1945/);
});

test('nome de arquivo baixado perde acento e símbolos', () => {
  assert.equal(asciiFilename('José Antônio Pereira'), 'jose-antonio-pereira');
  assert.equal(asciiFilename('  Ação & Coração!!  '), 'acao-coracao');
  assert.equal(asciiFilename(''), 'memorial');
  assert.equal(asciiFilename('---'), 'memorial');
  assert.equal(asciiFilename('Maria', 'homenagem'), 'maria');
});

test('artes herdam os dados do atendimento (nada de redigitar tudo)', () => {
  const prefill = artesPrefill({
    nome: 'Maria Aparecida Souza', nascimento: '03/04/1948', falecimento: '10/12/2026',
    mensagem: 'Saudades eternas.', velorio: '12/12 às 9h, Capela Central', sepultamento: '15h, Cemitério Municipal',
  });
  assert.equal(prefill.nome, 'Maria Aparecida Souza');
  assert.equal(prefill.datas, '* 03/04/1948  † 10/12/2026');
  assert.equal(prefill.mensagem, 'Saudades eternas.');
  assert.match(prefill.cerimonia, /Capela Central — 15h, Cemitério Municipal/);
  const empty = artesPrefill(null);
  assert.deepEqual(empty, { nome: '', datas: '', mensagem: '', cerimonia: '' });
});

test('409 de versão é reconhecido pelo código do erro', () => {
  assert.equal(isVersionConflict({ code: 'version_conflict' }), true);
  assert.equal(isVersionConflict({ code: 'stale_version' }), true);
  assert.equal(isVersionConflict({ code: 'invalid_data' }), false);
  assert.equal(isVersionConflict(null), false);
  assert.equal(isVersionConflict(new Error('x')), false);
});
