import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  ABERTURA, CONFORTO, CONVITE, NARRATION_VERSION, buildNarrationText, dataPorExtenso,
  idadeNaData, numeroPorExtenso, textoFalado,
} from '../src/narration.js';
import { canonicalJson, computeDataHash, type CardData } from '../src/types.js';

/**
 * Texto da vinheta no padrão "Nota de falecimento" (skill
 * `skill-vinhetas-nota-falecimento` v2.0.0, Kevinny 25/dez/2026).
 * Evidência em `docs/skill-vinhetas-nota-falecimento.md`.
 */

const FULL: CardData = {
  nome: 'Antônio Carlos Ferreira',
  nascimento: '12/03/1947',
  falecimento: '25/12/2026',
  cidade: 'São Paulo/SP',
  velorio: 'Capela da Paz • 09h00',
  sepultamento: 'Cemitério Municipal • 16h',
  mensagem: '"Sua lembrança continuará brilhando."',
  voz: 'voz-solene-masculina',
};

test('padrão completo: abertura, pesar, nome+idade, cerimônia, convite, conforto e fecho', () => {
  const texto = buildNarrationText(FULL);
  assert.ok(texto.startsWith(`${ABERTURA} É com profundo pesar que comunicamos o falecimento de Antônio Carlos Ferreira, ocorrido em`), texto.slice(0, 160));
  assert.ok(texto.includes('ocorrido em vinte e cinco de dezembro de dois mil e vinte e seis, em São Paulo/SP.'));
  assert.ok(texto.includes('Antônio Carlos Ferreira, aos setenta e nove anos de idade.'), 'nome repetido com a idade');
  assert.ok(texto.includes('O velório será realizado em Capela da Paz, às nove horas da manhã.'), texto.slice(texto.indexOf('O velório'), texto.indexOf('O velório') + 80));
  assert.ok(texto.includes('O sepultamento será em Cemitério Municipal, às dezesseis horas.'));
  assert.ok(texto.includes(FULL.mensagem), 'mensagem da família verbatim');
  assert.ok(texto.includes(CONVITE));
  assert.ok(texto.includes(CONFORTO));
  assert.ok(texto.endsWith('Acabamos de comunicar o falecimento de Antônio Carlos Ferreira.'), 'fecho');
  // ordem dos blocos
  const ordem = [ABERTURA, 'profundo pesar', 'setenta e nove anos', 'O velório', 'O sepultamento', FULL.mensagem, CONVITE, CONFORTO, 'Acabamos de comunicar'];
  const posicoes = ordem.map(trecho => texto.indexOf(trecho));
  assert.deepEqual([...posicoes].sort((a, b) => a - b), posicoes, `blocos fora de ordem: ${JSON.stringify(posicoes)}`);
  assert.equal(texto.includes('Sua história começou'), false, 'não narra mais a data de nascimento');
  assert.equal(texto.includes('12/03/1947'), false, 'data de nascimento nunca é narrada');
  assert.equal(/\d{2}\/\d{2}\/\d{4}/.test(texto), false, 'nenhuma data numérica no texto falado');
  assert.equal(/\d+\s*h/i.test(texto), false, 'nenhum horário numérico no texto falado');
});

test('dado faltante é omitido e nada é inventado', () => {
  const texto = buildNarrationText({ nome: 'Maria Aparecida Souza', nascimento: '03/04/1950', falecimento: '01/11/2026' });
  assert.ok(texto.startsWith(`${ABERTURA} É com profundo pesar que comunicamos o falecimento de Maria Aparecida Souza, ocorrido em primeiro de novembro de dois mil e vinte e seis.`), texto);
  assert.ok(texto.includes('Maria Aparecida Souza, aos setenta e seis anos de idade.'));
  assert.equal(texto.includes('em ,'), false);
  assert.equal(texto.includes('O velório'), false, 'sem velório o bloco some');
  assert.equal(texto.includes('O sepultamento'), false, 'sem sepultamento o bloco some');
  // sem mensagem da família: nenhum bloco vazio/quebra de frase
  assert.ok(texto.includes(`${CONVITE} ${CONFORTO} Acabamos de comunicar o falecimento de Maria Aparecida Souza.`), texto);
  assert.equal(/\.\s*\./.test(texto), false, 'ponto duplo por bloco vazio');
});

test('sem nascimento ou sem falecimento: sem idade inventada e sem "ocorrido em" pela metade', () => {
  const semNascimento = buildNarrationText({ nome: 'João da Silva', falecimento: '20/11/2026', cidade: 'Curitiba/PR' });
  assert.equal(semNascimento.includes('anos de idade'), false, 'sem nascimento não há idade');
  assert.equal(semNascimento.includes(', em Curitiba/PR'), true, 'cidade segue no bloco de comunicação');

  const semFalecimento = buildNarrationText({ nome: 'João da Silva', nascimento: '10/05/1946' });
  assert.equal(semFalecimento.includes('ocorrido'), false, 'sem data não diz "ocorrido"');
  assert.equal(semFalecimento.includes('anos de idade'), false);
  assert.ok(semFalecimento.includes('comunicamos o falecimento de João da Silva.'));
  assert.ok(semFalecimento.endsWith('Acabamos de comunicar o falecimento de João da Silva.'));

  const vazio = buildNarrationText({});
  assert.equal(vazio.startsWith(ABERTURA), true);
  assert.equal(vazio.includes('falecimento de'), false, 'sem nome não inventa homenageado');
});

test('idade: correta antes e depois do aniversário (ano a ano)', () => {
  assert.equal(idadeNaData('10/05/1946', '09/05/2026'), 79, 'véspera do aniversário');
  assert.equal(idadeNaData('10/05/1946', '10/05/2026'), 80, 'no dia do aniversário já conta');
  assert.equal(idadeNaData('10/05/1946', '11/05/2026'), 80, 'depois do aniversário');
  assert.equal(idadeNaData('31/12/1947', '01/01/2026'), 78, 'aniversário no fim do ano');
  assert.equal(idadeNaData('01/01/1947', '31/12/2026'), 79);
  assert.equal(idadeNaData('03/04/1950', '03/04/2026'), 76);
  assert.equal(idadeNaData('03/04/1950', '02/04/2026'), 75);
  // casos inválidos: nunca chuta
  assert.equal(idadeNaData('', '20/11/2026'), null);
  assert.equal(idadeNaData('10/05/1946', ''), null);
  assert.equal(idadeNaData('10/05/1950', '09/05/1946'), null, 'óbito antes do nascimento');
  assert.equal(idadeNaData('32/13/1950', '09/05/2026'), null, 'data inválida');
});

test('idade aos 100 anos usa a fórmula do padrão; 101 não vira "século de vida"', () => {
  const cem = buildNarrationText({ nome: 'Rosa Maria', nascimento: '01/02/1926', falecimento: '15/11/2026' });
  assert.ok(cem.includes('Rosa Maria, aos cem anos de idade, alcançando um século de vida.'), cem);
  const centoUm = buildNarrationText({ nome: 'Rosa Maria', nascimento: '01/02/1925', falecimento: '15/11/2026' });
  assert.ok(centoUm.includes('Rosa Maria, aos cento e um anos de idade.'));
  assert.equal(centoUm.includes('século de vida'), false);
});

test('número e data por extenso em PT-BR', () => {
  assert.equal(numeroPorExtenso(0), 'zero');
  assert.equal(numeroPorExtenso(1), 'um');
  assert.equal(numeroPorExtenso(7), 'sete');
  assert.equal(numeroPorExtenso(16), 'dezesseis');
  assert.equal(numeroPorExtenso(21), 'vinte e um');
  assert.equal(numeroPorExtenso(79), 'setenta e nove');
  assert.equal(numeroPorExtenso(100), 'cem');
  assert.equal(numeroPorExtenso(101), 'cento e um');
  assert.equal(numeroPorExtenso(1947), 'mil novecentos e quarenta e sete');
  assert.equal(numeroPorExtenso(2026), 'dois mil e vinte e seis');
  assert.equal(numeroPorExtenso(2005), 'dois mil e cinco');
  assert.equal(numeroPorExtenso(-1), '');

  assert.equal(dataPorExtenso('25/12/2026'), 'vinte e cinco de dezembro de dois mil e vinte e seis');
  assert.equal(dataPorExtenso('01/01/2026'), 'primeiro de janeiro de dois mil e vinte e seis');
  assert.equal(dataPorExtenso('31/02/2026'), '');
  assert.equal(dataPorExtenso(''), '');
});

test('horários e datas dentro do campo de cerimônia são falados por extenso', () => {
  assert.equal(textoFalado('Capela da Paz • 09h00'), 'Capela da Paz, às nove horas da manhã');
  assert.equal(textoFalado('Cemitério Municipal • 16h'), 'Cemitério Municipal, às dezesseis horas');
  assert.equal(textoFalado('Capela da Paz'), 'Capela da Paz', 'sem bullet/horário fica igual');
  assert.match(textoFalado('Salão, 08h30'), /oito horas e trinta minutos da manhã/);
  assert.match(textoFalado('Igreja 17h30'), /dezessete horas e trinta minutos/);
  assert.match(textoFalado('Missa às 07:00'), /sete horas da manhã/);
  assert.match(textoFalado('Avenida Brasil, 25/11'), /vinte e cinco de novembro/);
  assert.equal(textoFalado('Velório na Capela'), 'Velório na Capela', 'texto sem número fica igual');
  assert.equal(textoFalado(undefined), '');
});

test('o roteiro está na versão 2 e o hash do card carrega essa versão', () => {
  assert.equal(NARRATION_VERSION, 2, 'mudou o texto? então NARRATION_VERSION sobe junto');
  const hash = computeDataHash(FULL);
  const hashComVersao = createHash('sha256').update(canonicalJson({ ...FULL, narration_version: 2 })).digest('hex');
  const hashSemVersao = createHash('sha256').update(canonicalJson(FULL)).digest('hex');
  assert.equal(hash, hashComVersao, 'o hash do card inclui narration_version');
  assert.notEqual(hash, hashSemVersao, 'card emitido com o texto antigo não pode ser aceito');
});

test('mudar um dado muda o hash (o pedido assinado acompanha o texto)', () => {
  const base = computeDataHash(FULL);
  assert.notEqual(base, computeDataHash({ ...FULL, nome: 'Outro Nome' }));
  assert.notEqual(base, computeDataHash({ ...FULL, velorio: 'Outra capela • 10h' }));
  // e o texto realmente muda quando o dado muda
  assert.notEqual(buildNarrationText(FULL), buildNarrationText({ ...FULL, nome: 'Outro Nome' }));
});
