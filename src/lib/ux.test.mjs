import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DATE_FIELD_ERROR,
  artesPrefill,
  artesPrefillDaSessao,
  arteCodigoPrefill,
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

test('prefill da sessão (SPEC 008 p2): dados do AGENTE (progresso) voltam mesmo sem card', () => {
  // O agente coletou no chat, sem card completo (sem voz): o progresso da
  // conversa alimenta a página "Personalizar Homenagem" — nome, datas, frase
  // e cerimônia no mesmo lugar.
  const prefill = artesPrefillDaSessao({
    data: undefined,
    progress: {
      nome: 'Maria Aparecida Souza', nascimento: '03/04/1948', falecimento: '10/12/2026',
      velorio: 'Capela Central, 12/12 9h', sepultamento: 'Cemitério Municipal, 12/12 15h',
      mensagem: 'Saudades eternas.',
    },
  });
  assert.equal(prefill.nome, 'Maria Aparecida Souza');
  assert.equal(prefill.datas, '* 03/04/1948  † 10/12/2026');
  assert.equal(prefill.mensagem, 'Saudades eternas.');
  assert.equal(prefill.cerimonia, 'Capela Central, 12/12 9h — Cemitério Municipal, 12/12 15h');
});

test('prefill da sessão: card completo vence o progresso; sessão vazia não inventa nada', () => {
  const comCard = artesPrefillDaSessao({
    data: { nome: 'Ana', nascimento: '01/01/1950', falecimento: '02/02/2020', mensagem: 'Do card', velorio: 'Capela 1', sepultamento: 'Cemitério 2' },
    progress: { nome: 'Outro' },
  });
  assert.equal(comCard.nome, 'Ana');
  assert.equal(comCard.mensagem, 'Do card');
  assert.match(comCard.cerimonia, /Capela 1 — Cemitério 2/);
  assert.equal(artesPrefillDaSessao(null), null);
  assert.equal(artesPrefillDaSessao(undefined), null);
  assert.equal(artesPrefillDaSessao({}), null);
  assert.equal(artesPrefillDaSessao({ data: {}, progress: {} }), null);
  assert.equal(artesPrefillDaSessao({ progress: { nome: '   ' } }), null, 'só espaço não preenche');
});

test('código da arte salvo pelo agente volta com TODOS os campos (nome, datas, frase, cerimônia, modelo, enquadramento)', () => {
  const codigo = arteCodigoPrefill({
    template_id: 'estilo4-nota-de-pesar-preto',
    nome: 'Maria Aparecida Souza',
    datas: '* 03/04/1948 — † 10/12/2026',
    frase: 'Saudades eternas.',
    cerimonia: 'Capela Central — Cemitério Municipal',
    foto_zoom: 1.4,
    foto_pos_x: 60,
    foto_pos_y: 40,
    sessao_id: 'sess_abc',
    device_id: '11111111-1111-4111-8111-111111111111',
    gerada_em: '2027-01-02T10:00:00.000Z',
  });
  assert.equal(codigo.templateId, 'estilo4-nota-de-pesar-preto');
  assert.equal(codigo.nome, 'Maria Aparecida Souza');
  assert.equal(codigo.datas, '* 03/04/1948 — † 10/12/2026');
  assert.equal(codigo.mensagem, 'Saudades eternas.', 'frase vira a mensagem da página');
  assert.equal(codigo.cerimonia, 'Capela Central — Cemitério Municipal');
  assert.equal(codigo.fotoZoom, 1.4);
  assert.equal(codigo.fotoPosX, 60);
  assert.equal(codigo.fotoPosY, 40);
  assert.equal(/data:image/i.test(JSON.stringify(codigo)), false, 'nunca pixels no código');
});

test('código da arte: tolerante a campo ausente/tipo errado e vazio devolve null', () => {
  const parcial = arteCodigoPrefill({ template_id: 'estilo1-classico-dourado', nome: 'Ana', foto_zoom: 'x', foto_pos_x: NaN });
  assert.equal(parcial.nome, 'Ana');
  assert.equal(parcial.templateId, 'estilo1-classico-dourado');
  assert.equal(parcial.datas, '');
  assert.equal(parcial.mensagem, '');
  assert.equal(parcial.cerimonia, '');
  assert.equal(parcial.fotoZoom, undefined, 'zoom inválido fica de fora');
  assert.equal(parcial.fotoPosX, undefined, 'NaN fica de fora');
  assert.equal(arteCodigoPrefill(null), null);
  assert.equal(arteCodigoPrefill('texto'), null);
  assert.equal(arteCodigoPrefill({}), null);
  assert.equal(arteCodigoPrefill({ nome: '  ', frase: '' }), null);
});
