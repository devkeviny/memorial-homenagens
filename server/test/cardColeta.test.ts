import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateCardData } from '../src/types.js';

const BASE = {
  nome: 'Maria Aparecida de Souza',
  nascimento: '15/05/1950',
  falecimento: '20/12/2026',
  cidade: 'Belo Horizonte',
  velorio: 'Capela Mortuária Parque Renascer, 21/12 das 8h às 18h',
  sepultamento: '22/12 às 9h no Cemitério Jardim da Colina',
  mensagem: 'Que a luz a receba em paz.',
  voz: 'voz-solene-feminina',
};

test('card completo com local real e horário passa', () => {
  assert.doesNotThrow(() => validateCardData({ ...BASE }));
});

test('sepultamento com horário sozinho (sem local) é recusado', () => {
  assert.throws(
    () => validateCardData({ ...BASE, sepultamento: 'Sepultamento às 9h' }),
    /precisa do NOME real do local/,
  );
});

test('sepultamento "cemitério local" é recusado', () => {
  assert.throws(
    () => validateCardData({ ...BASE, sepultamento: 'Sepultamento no cemitério local às 9h' }),
    /não aceitamos 'cemitério local'/,
  );
  assert.throws(
    () => validateCardData({ ...BASE, sepultamento: 'Sepultamento no Cemitério da cidade, 9h' }),
    /não aceitamos 'cemitério local'/,
  );
});

test('sepultamento sem horário é recusado', () => {
  assert.throws(
    () => validateCardData({ ...BASE, sepultamento: 'Cemitério Jardim da Colina' }),
    /precisa de horário/,
  );
});

test('velório genérico (capela local / sem horário) é recusado', () => {
  assert.throws(
    () => validateCardData({ ...BASE, velorio: 'Capela local, 8h' }),
    /não aceitamos 'cemitério local'/,
  );
  assert.throws(
    () => validateCardData({ ...BASE, velorio: 'Velório hoje, das 8h às 18h' }),
    /precisa do NOME real do local/,
  );
});

test('«Não haverá sepultamento» / «Não haverá velório» ficam liberados', () => {
  assert.doesNotThrow(() => validateCardData({ ...BASE, sepultamento: 'Não haverá sepultamento' }));
  assert.doesNotThrow(() => validateCardData({ ...BASE, velorio: 'Não haverá velório' }));
});
