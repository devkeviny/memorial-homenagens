/**
 * Zona de upload no chat (SPEC 008 p2, 02/01/2027, pedido do Kevinny).
 *
 * O agente SUGERE a foto — nunca exige (decisão de 01/01/2027): a resposta do
 * envelope ganha a chave opcional `pedir_foto` e o ChatScreen abre uma área
 * grande de envio no próprio fluxo da conversa ("Toque aqui para enviar a foto
 * dele(a)"). A foto em si continua vindo SEMPRE do visitante no chat — o
 * agente não recebe pixels nem ganhou ferramenta nova.
 *
 * Contrato (opcional) na resposta do agente:
 *   { "reply": "Se você quiser, pode me enviar uma foto dele(a).", "pedir_foto": true }
 *
 * Tolerante como `choices`/`example`/`correct`: só o booleano `true` liga a
 * zona. Ausente, `false` ou malformado (texto, número, objeto) é ignorado — o
 * turno nunca quebra e envelope antigo continua idêntico (chave ausente = sem
 * zona, comportamento atual).
 */
export function parseAgentPedirFoto(value: unknown): true | undefined {
  return value === true ? true : undefined;
}
