import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ABERTURA, CONFORTO, CONVITE, NARRATION_VERSION, buildNarrationText, dataPorExtenso,
  horaPorExtenso, idadeNaData, numeroPorExtenso, parseWhen, textoFalado,
} from '../src/narration.js';
import { canonicalJson, computeDataHash, type CardData } from '../src/types.js';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';

/**
 * Texto da vinheta no modelo editorial da skill
 * `skill-vinhetas-nota-falecimento` v2.0.0 (§6) — ordem do Kevinny, 25/dez/2026:
 * "não é pra adequar a skill, é pra deixar seguindo quase exatamente ela".
 * Cópia rastreável: `docs/skill-vinhetas-nota-falecimento.md`.
 */

const BASE: CardData = {
  nome: 'Maria Aparecida de Souza',
  nascimento: '15/05/1950',
  falecimento: '20/12/2026',
  cidade: 'Belo Horizonte',
  velorio: 'Capela do Planalto dia 21/12 das 8h às 18h',
  sepultamento: '22/12/2026 às 9h no Cemitério Parque da Paz',
  mensagem: 'sua doçura fica para sempre em nossos corações',
  voz: 'voz-solene-feminina',
};

test('os 9 blocos, na ordem da skill, com as fórmulas dela', () => {
  const texto = buildNarrationText(BASE);
  assert.equal(
    texto,
    'Nota de falecimento.'
    + ' É com profundo pesar que comunicamos o falecimento de Maria Aparecida de Souza, ocorrido em vinte de dezembro de dois mil e vinte e seis, em Belo Horizonte.'
    + ' Maria Aparecida de Souza parte aos setenta e seis anos de idade, deixando saudades entre familiares e amigos.'
    + ' O velório de Maria Aparecida de Souza será realizado na Capela do Planalto, no dia vinte e um de dezembro, das oito horas da manhã às dezoito horas da noite.'
    + ' O sepultamento será realizado no dia vinte e dois de dezembro de dois mil e vinte e seis, às nove horas da manhã, no Cemitério Parque da Paz.'
    + ` ${CONVITE}`
    + ' sua doçura fica para sempre em nossos corações.'
    + ` ${CONFORTO}`
    + ' Acabamos de comunicar o falecimento de Maria Aparecida de Souza.',
  );
  const ordem = [ABERTURA, 'profundo pesar', 'parte aos setenta e seis', 'O velório', 'O sepultamento', CONVITE, 'sua doçura', CONFORTO, 'Acabamos de comunicar'];
  const posicoes = ordem.map(trecho => texto.indexOf(trecho));
  assert.ok(posicoes.every((p) => p >= 0), `bloco ausente: ${JSON.stringify(posicoes)}`);
  assert.deepEqual([...posicoes].sort((a, b) => a - b), posicoes, `blocos fora de ordem: ${JSON.stringify(posicoes)}`);
  // data de nascimento nunca é narrada e não sobra número cru
  assert.equal(texto.includes('15/05/1950'), false);
  assert.equal(texto.includes('quinze de maio'), false, 'nascimento não é narrado');
  assert.equal(/\d/.test(texto), false, 'nenhum dígito no texto falado');
});

test('apelido entra nos blocos 2, 3 e 9 quando existe', () => {
  const texto = buildNarrationText({ ...BASE, apelido: 'Dona Cida' });
  assert.ok(texto.includes('falecimento de Maria Aparecida de Souza, conhecido carinhosamente como Dona Cida, ocorrido em vinte de dezembro de dois mil e vinte e seis, em Belo Horizonte.'), texto.slice(0, 220));
  assert.ok(texto.includes('Maria Aparecida de Souza, Dona Cida parte aos setenta e seis anos de idade, deixando saudades entre familiares e amigos.'));
  assert.ok(texto.endsWith('Acabamos de comunicar o falecimento de Maria Aparecida de Souza, Dona Cida.'));

  const sem = buildNarrationText(BASE);
  assert.equal(sem.includes('conhecido carinhosamente'), false, 'sem apelido o bloco não aparece');
  assert.equal(buildNarrationText({ ...BASE, apelido: '   ' }).includes('carinhosamente'), false);
});

test('bloco sem dado é omitido e nada é inventado', () => {
  const texto = buildNarrationText({ nome: 'João da Silva', nascimento: '10/05/1946', falecimento: '11/05/2026' });
  assert.ok(texto.includes('comunicamos o falecimento de João da Silva, ocorrido em onze de maio de dois mil e vinte e seis.'), texto);
  assert.ok(texto.includes('João da Silva parte aos oitenta anos de idade, deixando saudades entre familiares e amigos.'));
  assert.equal(texto.includes('O velório'), false);
  assert.equal(texto.includes('O sepultamento'), false);
  // sem cidade, o bloco 2 fecha logo depois da data
  assert.ok(texto.includes('comunicamos o falecimento de João da Silva, ocorrido em onze de maio de dois mil e vinte e seis. João da Silva parte'), texto);
  assert.equal(texto.includes('Belo Horizonte'), false);
  assert.equal(texto.includes('conhecido carinhosamente'), false);
  assert.ok(texto.includes(`${CONVITE} ${CONFORTO} Acabamos de comunicar o falecimento de João da Silva.`), texto);
  assert.equal(/\.\s*\./.test(texto), false, 'ponto duplo por bloco vazio');

  const semNada = buildNarrationText({});
  assert.ok(semNada.startsWith(ABERTURA));
  assert.equal(semNada.includes('falecimento de'), false, 'sem nome não inventa homenageado');
});

test('sem nascimento ou sem ano no falecimento: idade não é inventada', () => {
  const semNascimento = buildNarrationText({ nome: 'Ana', falecimento: '20/12/2026' });
  assert.equal(semNascimento.includes('anos de idade'), false);

  const semAnoFalecimento = buildNarrationText({ nome: 'Ana', nascimento: '15/05/1950', falecimento: '20/12' });
  assert.equal(semAnoFalecimento.includes('anos de idade'), false, 'sem ano não calcula idade sem chutar');
  assert.ok(semAnoFalecimento.includes('ocorrido em vinte de dezembro.'), semAnoFalecimento);
});

test('idade: correta antes e depois do aniversário (ano a ano)', () => {
  assert.equal(idadeNaData('15/05/1950', '20/12/2026'), 76, 'aniversário já passou');
  assert.equal(idadeNaData('15/05/1950', '14/05/2026'), 75, 'véspera do aniversário');
  assert.equal(idadeNaData('15/05/1950', '15/05/2026'), 76, 'no dia do aniversário já conta');
  assert.equal(idadeNaData('15/05/1950', '16/05/2026'), 76);
  assert.equal(idadeNaData('31/12/1947', '01/01/2026'), 78, 'aniversário no fim do ano');
  assert.equal(idadeNaData('01/01/1947', '31/12/2026'), 79);
  assert.equal(idadeNaData('', '20/12/2026'), null);
  assert.equal(idadeNaData('15/05/1950', ''), null);
  assert.equal(idadeNaData('15/05/1960', '01/01/1950'), null, 'óbito antes do nascimento');
  assert.equal(idadeNaData('31/02/1950', '20/12/2026'), null, 'data inexistente');
});

test('tempo verbal do velório segue o estado real do evento', () => {
  const mesmoDia = buildNarrationText({ ...BASE, velorio: 'Capela do Planalto, 20/12/2026 às 15h' });
  assert.ok(mesmoDia.includes('O velório de Maria Aparecida de Souza está sendo realizado na Capela do Planalto, no dia vinte de dezembro de dois mil e vinte e seis, às quinze horas da tarde.'), mesmoDia);

  const diaSeguinte = buildNarrationText({ ...BASE, velorio: 'Capela do Planalto, 21/12/2026 às 8h' });
  assert.ok(diaSeguinte.includes('O velório de Maria Aparecida de Souza será realizado'));

  const hoje = buildNarrationText({ ...BASE, velorio: 'Capela do Planalto hoje às 8h' });
  assert.ok(hoje.includes('O velório de Maria Aparecida de Souza está sendo realizado na Capela do Planalto, hoje, às oito horas da manhã.'), hoje);
});

test('sepultamento: data absoluta sem transmissão, relativa quando veio do dado', () => {
  assert.ok(buildNarrationText(BASE).includes('O sepultamento será realizado no dia vinte e dois de dezembro de dois mil e vinte e seis, às nove horas da manhã, no Cemitério Parque da Paz.'));
  const amanha = buildNarrationText({ ...BASE, sepultamento: 'amanhã às 9h no Cemitério Parque da Paz' });
  assert.ok(amanha.includes('O sepultamento será realizado amanhã, às nove horas da manhã, no Cemitério Parque da Paz.'), amanha);
  const mesmoDia = buildNarrationText({ ...BASE, sepultamento: '20/12/2026 às 16h no Cemitério Parque da Paz' });
  assert.ok(mesmoDia.includes('O sepultamento será realizado hoje, às dezesseis horas da tarde, no Cemitério Parque da Paz.'), mesmoDia);
});

test('campo livre sem data/hora reconhecível: usa como veio, sem inventar', () => {
  const texto = buildNarrationText({ ...BASE, velorio: 'na capela da família, a confirmar, 8h', sepultamento: 'Cemitério Municipal • 16h' });
  assert.ok(texto.includes('O velório de Maria Aparecida de Souza será realizado na capela da família, a confirmar, às oito horas da manhã.'), texto.slice(texto.indexOf('O velório'), texto.indexOf('O velório') + 190));
  assert.ok(texto.includes('O sepultamento será realizado às dezesseis horas da tarde, no Cemitério Municipal.'), texto.slice(texto.indexOf('O sepultamento'), texto.indexOf('O sepultamento') + 140));
  assert.equal(texto.includes('undefined'), false);
  assert.equal(texto.includes('NaN'), false);
  assert.equal(texto.includes('16h'), false, 'horário não fica cru no texto');
});

test('conversores: número, data e hora por extenso', () => {
  assert.equal(numeroPorExtenso(0), 'zero');
  assert.equal(numeroPorExtenso(16), 'dezesseis');
  assert.equal(numeroPorExtenso(76), 'setenta e seis');
  assert.equal(numeroPorExtenso(100), 'cem');
  assert.equal(numeroPorExtenso(101), 'cento e um');
  assert.equal(numeroPorExtenso(1947), 'mil novecentos e quarenta e sete');
  assert.equal(numeroPorExtenso(2026), 'dois mil e vinte e seis');
  assert.equal(numeroPorExtenso(-1), '');

  assert.equal(dataPorExtenso('20/12/2026'), 'vinte de dezembro de dois mil e vinte e seis');
  assert.equal(dataPorExtenso('21/12'), 'vinte e um de dezembro');
  assert.equal(dataPorExtenso('01/01/2026'), 'primeiro de janeiro de dois mil e vinte e seis');
  assert.equal(dataPorExtenso('31/02/2026'), '');
  assert.equal(dataPorExtenso(''), '');

  assert.equal(horaPorExtenso(9), 'nove horas da manhã');
  assert.equal(horaPorExtenso(8, 30), 'oito horas e trinta minutos da manhã');
  assert.equal(horaPorExtenso(15), 'quinze horas da tarde');
  assert.equal(horaPorExtenso(16, 30), 'dezesseis horas e trinta minutos da tarde');
  assert.equal(horaPorExtenso(18), 'dezoito horas da noite');
  assert.equal(horaPorExtenso(1), 'uma hora da manhã');
  assert.equal(horaPorExtenso(24), '');

  assert.equal(textoFalado('Capela da Paz • 09h00'), 'Capela da Paz, às nove horas da manhã');
  assert.equal(textoFalado('25/11'), 'vinte e cinco de novembro');
  assert.equal(textoFalado(undefined), '');
});

test('parseWhen separa data, faixa de horário e local sem comer o nome do lugar', () => {
  assert.deepEqual(parseWhen('Capela do Planalto dia 21/12 das 8h às 18h'), {
    local: 'Capela do Planalto', date: { day: 21, month: 12 }, from: { hours: 8, minutes: 0 }, to: { hours: 18, minutes: 0 },
  });
  assert.deepEqual(parseWhen('22/12/2026 às 9h no Cemitério Parque da Paz'), {
    local: 'Cemitério Parque da Paz', date: { day: 22, month: 12, year: 2026 }, from: { hours: 9, minutes: 0 },
  });
  assert.equal(parseWhen('Capela da Paz • 09h00').local, 'Capela da Paz');
  assert.equal(parseWhen('Capela da Paz • 09h00').from?.hours, 9);
  assert.equal(parseWhen('').local, '');
});

test('o roteiro está na versão 3 e o hash do card carrega essa versão', () => {
  assert.equal(NARRATION_VERSION, 3, 'mudou o texto? então NARRATION_VERSION sobe junto');
  const hash = computeDataHash(BASE);
  assert.equal(hash, createHash('sha256').update(canonicalJson({ ...BASE, narration_version: 3 })).digest('hex'));
  assert.notEqual(hash, createHash('sha256').update(canonicalJson(BASE)).digest('hex'), 'card com o texto antigo não pode valer');
  assert.notEqual(hash, computeDataHash({ ...BASE, apelido: 'Dona Cida' }), 'apelido entra no hash');
  assert.notEqual(hash, computeDataHash({ ...BASE, nome: 'Outro Nome' }));
});

test('migração: sessão com card sobe de data_version e perde a confirmação antiga, uma vez só', () => {
  const dir = mkdtempSync(join(tmpdir(), 'memorial-narr-'));
  const dbPath = join(dir, 'memorial.db');

  const store = new SqliteSessionStore(dbPath);
  const created = store.createSession();
  const token = created.session_token;
  const saved = store.saveChatTurn(created.session.session_id, token, 0, 'oi', 'ok', { ...BASE }, { ...BASE });
  const sessionId = saved.session_id;
  assert.equal(saved.data_version, 1);
  store.close();

  // Simula o banco gravado pela versão anterior do roteiro: sem o marco de
  // versão e com confirmação ativa da família (o card antigo valia).
  const raw = new DatabaseSync(dbPath);
  raw.exec("DELETE FROM memorial_meta WHERE key = 'narration_version'");
  raw.exec(`UPDATE memorial_sessions SET status='awaiting_confirmation',
    confirmation_token_hash='tok_antigo', confirmation_data_hash='hash_antigo',
    confirmation_data_version=1, confirmation_expires_at='2030-01-01T00:00:00.000Z',
    confirmed_at='2026-12-25T00:00:00.000Z', confirmation_receipt_id='rec_antigo'`);
  raw.close();

  // Reabrir com o roteiro novo = rodar a migração uma vez.
  const reopen = new SqliteSessionStore(dbPath);
  const after = reopen.getSession(sessionId)!;
  assert.equal(after.data_version, 2, 'data_version sobe junto com o roteiro novo');
  assert.equal(after.confirmation_token_hash ?? null, null);
  assert.equal(after.confirmation_data_hash ?? null, null);
  assert.equal(after.confirmation_receipt_id ?? null, null);
  assert.equal(after.status, 'collecting', 'a confirmação antiga não vale mais: volta a coletar');
  reopen.close();

  // Reabrir de novo não sobe outra vez (idempotente).
  const again = new SqliteSessionStore(dbPath);
  assert.equal(again.getSession(sessionId)!.data_version, 2);
  again.close();
});

test('cerimônia ausente: "Não haverá sepultamento" sai do roteiro sem frase quebrada', () => {
  const text = buildNarrationText({ ...BASE, sepultamento: 'Não haverá sepultamento' });
  assert.equal(text.includes('Não haverá sepultamento.'), false);
  assert.equal(text.includes('será realizado no Não'), false);
  assert.equal(text.includes('será em Não'), false);
  assert.match(text, /O velório de Maria Aparecida de Souza será realizado/);
  assert.ok(text.endsWith('Acabamos de comunicar o falecimento de Maria Aparecida de Souza.'));
});

test('cerimônia ausente: "Não haverá velório" também sai do roteiro', () => {
  const text = buildNarrationText({ ...BASE, velorio: 'Não haverá velório' });
  assert.equal(text.includes('Não haverá velório.'), false);
  assert.match(text, /O sepultamento será realizado/);
});

test('tipo de peça aviso_horario: roteiro curto, sem nota de falecimento', () => {
  const texto = buildNarrationText({
    nome: 'Maria Aparecida de Souza',
    falecimento: '20/12/2026',
    velorio: 'Capela do Planalto dia 22/12 das 14h às 20h',
    mensagem: 'Contamos com a compreensão de todos.',
    tipo_peca: 'aviso_horario',
  });
  assert.ok(texto.startsWith('Atenção, avisamos mudança de horário.'));
  assert.match(texto, /passará a ser realizado na Capela do Planalto, no dia vinte e dois de dezembro, das quatorze horas da tarde às vinte horas da noite/);
  // Nada da nota entra no aviso.
  assert.equal(texto.includes('falecimento'), false);
  assert.equal(texto.includes('Nota de falecimento.'), false);
  assert.equal(texto.includes('Acabamos de comunicar'), false);
  assert.ok(texto.includes('Contamos com a compreensão de todos.'));
});

test('tipo de peça aviso_sepultamento: roteiro curto, sem nota de falecimento', () => {
  const texto = buildNarrationText({
    nome: 'Maria Aparecida de Souza',
    falecimento: '20/12/2026',
    sepultamento: '23/12/2026 às 9h no Cemitério Parque da Paz',
    mensagem: 'A despedida será às 9h.',
    tipo_peca: 'aviso_sepultamento',
  });
  assert.ok(texto.startsWith('Avisamos o sepultamento.'));
  assert.match(texto, /O sepultamento de Maria Aparecida de Souza será realizado no dia vinte e três de dezembro de dois mil e vinte e seis, às nove horas da manhã, no Cemitério Parque da Paz/);
  assert.equal(texto.includes('Acabamos de comunicar'), false);
});

test('sem tipo de peça: nota de falecimento como sempre (retrocompatível)', () => {
  const texto = buildNarrationText(BASE);
  assert.ok(texto.startsWith('Nota de falecimento.'));
});
