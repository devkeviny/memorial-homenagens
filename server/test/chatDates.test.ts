import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dataCerimoniaFiel,
  estadoComDatasFieis,
  extraiDatas,
  anosPorExtenso,
  replyComDatasFieis,
} from '../src/services/chatDates.js';

test('datas: ano só fica quando o visitante deu (conversa real, passos 6 e 7)', () => {
  const anterior = 'Igreja Nossa Senhora Aparecida, dia 21/12';
  // Passo 7: o modelo completou o ano do falecimento; o visitante só falou do sepultamento.
  const passo7 = 'Igreja Nossa Senhora Aparecida, 21/12/2026';
  assert.equal(
    dataCerimoniaFiel(anterior, passo7, 'Sepultamento no Cemitério São Pedro, dia 22/12'),
    'Igreja Nossa Senhora Aparecida, 21/12',
  );
  // Passo 7: o sepultamento novo também veio "arrumado" com o ano.
  assert.equal(
    dataCerimoniaFiel(undefined, 'Cemitério São Pedro, 22/12/2026', 'Sepultamento no Cemitério São Pedro, dia 22/12'),
    'Cemitério São Pedro, 22/12',
  );
  // Passo 6: o modelo já teria "completado" no turno em que o visitante deu o velório.
  assert.equal(
    dataCerimoniaFiel(undefined, 'Igreja Nossa Senhora Aparecida, 21/12/2026', 'Velório na Igreja Nossa Senhora Aparecida, dia 21/12'),
    'Igreja Nossa Senhora Aparecida, 21/12',
  );
});

test('datas: ano dado pelo visitante fica (com a data, solto na frase ou já gravado)', () => {
  assert.equal(
    dataCerimoniaFiel(undefined, 'Capela do Planalto, 21/12/2026, das 8h às 18h', 'Velório na Capela do Planalto, 21/12/2026, das 8h às 18h'),
    'Capela do Planalto, 21/12/2026, das 8h às 18h',
  );
  assert.equal(
    dataCerimoniaFiel('Capela, dia 21/12', 'Capela, 21/12/2026', 'é dia 21/12, em 2026'),
    'Capela, 21/12/2026',
  );
  assert.equal(
    dataCerimoniaFiel('Capela, 21/12/2026', 'Capela, 21/12/2026, das 8h às 18h', 'das 8h às 18h'),
    'Capela, 21/12/2026, das 8h às 18h',
  );
  // Ano de dois dígitos vindo do visitante.
  assert.equal(
    dataCerimoniaFiel(undefined, 'Cemitério, 22/12/26', 'Cemitério, 22/12/26 às 9h'),
    'Cemitério, 22/12/26',
  );
});

test('datas: uma data com ano não libera o ano de outra, e o ano do falecimento não conta', () => {
  // Visitante deu o sepultamento COM ano; o velório continua sem ano.
  assert.equal(
    dataCerimoniaFiel('Igreja, dia 21/12', 'Igreja, 21/12/2026', 'Sepultamento no Cemitério São Pedro, dia 22/12/2026'),
    'Igreja, 21/12',
  );
  // Ano solto de OUTRA data (nascimento/falecimento) não atesta o da cerimônia:
  // isso só dá para saber com o estado em mãos (ver teste de estadoComDatasFieis).
  assert.equal(
    dataCerimoniaFiel(undefined, 'Igreja, 21/12/2026', 'o velório vai ser em 1950, na Igreja dia 21/12'),
    'Igreja, 21/12',
  );
});

test('datas: sem ano no estado novo, nada muda; edição de conteúdo passa direto', () => {
  assert.equal(dataCerimoniaFiel('Igreja, dia 21/12', 'Igreja, 21/12', 'ok'), 'Igreja, 21/12');
  assert.equal(dataCerimoniaFiel('Igreja, 21/12', 'Capela, 21/12', 'muda para a Capela, dia 21/12'), 'Capela, 21/12');
  // Sem data nenhuma no campo ("a definir"): intacto.
  assert.equal(dataCerimoniaFiel(undefined, 'a combinar com a família', 'ainda não sei'), 'a combinar com a família');
});

test('datas: estado inteiro — só velorio/sepultamento são conferidos', () => {
  const anterior = { nome: 'Maria', falecimento: '20/12/2026', velorio: 'Igreja, dia 21/12' } as const;
  const novo = {
    nome: 'Maria',
    falecimento: '20/12/2026',
    velorio: 'Igreja, 21/12/2026',
    sepultamento: 'Cemitério, 22/12/2026',
    mensagem: 'Foi professora por 35 anos',
  };
  const saida = estadoComDatasFieis(anterior, novo, 'Sepultamento no Cemitério, dia 22/12');
  // Com falecimento 20/12/2026 já gravado, um "2026" solto na frase não atesta o velório.
  assert.equal(
    estadoComDatasFieis(
      anterior,
      { velorio: 'Igreja, 21/12/2026' },
      'ela faleceu em 2026; velório na Igreja dia 21/12',
    ).velorio,
    'Igreja, 21/12',
  );
  assert.deepEqual(saida, { velorio: 'Igreja, 21/12', sepultamento: 'Cemitério, 22/12' });
  assert.equal('falecimento' in saida, false);
  assert.equal('nome' in saida, false);
  assert.deepEqual(extraiDatas('das 8h às 18h'), []);
});

test('datas: ano falado por extenso ("dois mil e vinte e seis") conta como dado', () => {
  assert.deepEqual(anosPorExtenso('dia vinte e um de dezembro de dois mil e vinte e seis'), ['2026']);
  assert.deepEqual(anosPorExtenso('nasceu em mil novecentos e cinquenta'), ['1950']);
  // Ano por extenso de OUTRA data não atesta; número solto que não é ano, também não.
  assert.deepEqual(anosPorExtenso('nasceu em mil novecentos e cinquenta, faleceu neste ano'), ['1950']);
  assert.deepEqual(anosPorExtenso('cem pessoas, mil pessoas'), []);
  assert.deepEqual(anosPorExtenso('dia vinte e um de dezembro'), []);
  assert.equal(
    dataCerimoniaFiel(undefined, 'Igreja, 21/12/2026', 'velório na Igreja dia vinte e um de dezembro de dois mil e vinte e seis'),
    'Igreja, 21/12/2026',
  );
  // Ditado que não traz ano nenhum: o ano que o modelo pôs não fica.
  assert.equal(
    dataCerimoniaFiel(undefined, 'Igreja, 21/12/2026', 'velório na igreja dia vinte e um de dezembro'),
    'Igreja, 21/12',
  );
});

test('datas: texto da resposta não afirma o ano que o visitante não deu', () => {
  const estado = { falecimento: '20/12/2026', velorio: 'Igreja Nossa Senhora Aparecida, 21/12', sepultamento: 'Cemitério São Pedro, 22/12' };
  // Passo 7 real: "o velório será ... em 21/12/2026 e o sepultamento ... em 22/12/2026".
  const reply = 'Então, **o velório será na Igreja Nossa Senhora Aparecida em 21/12/2026 e o sepultamento no Cemitério São Pedro em 22/12/2026**, correto?';
  assert.equal(
    replyComDatasFieis(reply, estado, 'Sepultamento no Cemitério São Pedro, dia 22/12'),
    'Então, **o velório será na Igreja Nossa Senhora Aparecida em 21/12 e o sepultamento no Cemitério São Pedro em 22/12**, correto?',
  );
  // Falecimento com o mesmo dia/mês não é tocado; nem datas com ano já gravado.
  assert.equal(
    replyComDatasFieis('faleceu em 20/12/2026; velório em 21/12/2026', { ...estado, velorio: 'Igreja, 21/12/2026' }, 'sim'),
    'faleceu em 20/12/2026; velório em 21/12/2026',
  );
  assert.equal(
    replyComDatasFieis('faleceu em 20/12/2026', { falecimento: '20/12/2026', velorio: 'Igreja, 20/12' }, 'velório dia 20/12'),
    'faleceu em 20/12/2026',
  );
  // Resposta que só confirma o que o visitante acabou de dizer: intacta.
  assert.equal(replyComDatasFieis('Certo, dia 21/12/2026.', estado, 'o velório é dia 21/12/2026'), 'Certo, dia 21/12/2026.');
});
