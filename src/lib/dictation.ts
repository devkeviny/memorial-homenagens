/**
 * Ditado por voz (T2.5). O microfone serve APENAS para transcrever fala em
 * texto no campo de mensagem, com alternativa em texto sempre disponível.
 *
 * Regra dura: nenhum áudio do microfone é gravado, guardado ou enviado pelo
 * memorial. Nada aqui cadastra voz ou referencia amostras: a transcrição usa
 * apenas o reconhecimento de fala do próprio navegador, quando existir.
 */
export type DictationPhase = 'idle' | 'requesting' | 'listening' | 'stopped' | 'denied' | 'unavailable' | 'error';

export interface DictationState {
  phase: DictationPhase;
  message: string;
}

export type DictationEvent =
  | { type: 'start' }
  | { type: 'permission-requested' }
  | { type: 'started' }
  | { type: 'result' }
  | { type: 'end' }
  | { type: 'stop' }
  | { type: 'unavailable'; reason?: string }
  | { type: 'denied'; reason?: string }
  | { type: 'error'; code?: string }
  | { type: 'reset' };

export const TEXT_ALTERNATIVE_HINT = 'Você pode continuar digitando normalmente — o ditado é opcional.';

export function initialDictationState(): DictationState {
  return { phase: 'idle', message: 'Ditado por voz desligado. Digite sua mensagem ou ative o ditado.' };
}

export function dictationErrorState(code: string | undefined): DictationState {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return {
        phase: 'denied',
        message: `Permissão de microfone negada pelo navegador. ${TEXT_ALTERNATIVE_HINT}`,
      };
    case 'audio-capture':
      return {
        phase: 'error',
        message: `Nenhum microfone disponível. ${TEXT_ALTERNATIVE_HINT}`,
      };
    case 'no-speech':
      return {
        phase: 'error',
        message: `Não captamos fala. Tente de novo ou digite. ${TEXT_ALTERNATIVE_HINT}`,
      };
    case 'network':
      return {
        phase: 'error',
        message: `O reconhecimento de fala do navegador ficou indisponível. ${TEXT_ALTERNATIVE_HINT}`,
      };
    case 'language-not-supported':
    case 'aborted':
    default:
      return {
        phase: 'error',
        message: `Ditado interrompido. ${TEXT_ALTERNATIVE_HINT}`,
      };
  }
}

export function reduceDictation(state: DictationState, event: DictationEvent): DictationState {
  switch (event.type) {
    case 'start':
      if (state.phase === 'listening' || state.phase === 'requesting') return state;
      return { phase: 'requesting', message: 'Ativando o ditado por voz…' };
    case 'permission-requested':
      return state.phase === 'requesting' ? state : { phase: 'requesting', message: 'Aguardando permissão do microfone…' };
    case 'started':
      return { phase: 'listening', message: 'Ouvindo… fale sua mensagem. O texto aparece no campo; nada é enviado sem você enviar.' };
    case 'result':
      return state.phase === 'listening' ? state : { phase: 'listening', message: 'Ouvindo… fale sua mensagem. O texto aparece no campo; nada é enviado sem você enviar.' };
    case 'end':
      if (state.phase === 'listening' || state.phase === 'requesting') {
        return { phase: 'idle', message: 'Ditado parado. Revise o texto antes de enviar.' };
      }
      return state;
    case 'stop':
      return { phase: 'stopped', message: 'Ditado desligado. Revise o texto antes de enviar.' };
    case 'unavailable':
      return {
        phase: 'unavailable',
        message: event.reason ?? `Ditado por voz indisponível neste navegador. ${TEXT_ALTERNATIVE_HINT}`,
      };
    case 'denied':
      return event.reason
        ? { phase: 'denied', message: event.reason }
        : dictationErrorState('not-allowed');
    case 'error':
      return dictationErrorState(event.code);
    case 'reset':
      return initialDictationState();
    default:
      return state;
  }
}

/**
 * Item de `event.results` do SpeechRecognition do navegador: array-like de
 * alternativas (a primeira é a transcrição) com flag `isFinal` no resultado.
 * A lista de resultados é CUMULATIVA na sessão de escuta: o mesmo enunciado
 * aparece como parcial e depois como final na MESMA posição.
 */
export type DictationResult = ArrayLike<{ transcript?: unknown }> & { isFinal?: boolean };

/** Transcrição acumulada dos resultados atuais, sem duplicar parciais/finais. */
export function dictationTranscript(results: ArrayLike<DictationResult> | null | undefined): string {
  if (!results) return '';
  const parts: string[] = [];
  for (let i = 0; i < results.length; i += 1) {
    const result = results[i];
    const alternative = result && result[0];
    const raw = alternative && typeof alternative.transcript === 'string' ? alternative.transcript.trim() : '';
    if (raw) parts.push(raw);
  }
  return parts.join(' ');
}

/**
 * Monta o texto do campo a partir do texto-base capturado ao iniciar o ditado
 * + os resultados atuais do reconhecimento. Sempre RECOMPÕE (substitui o
 * segmento ditado), nunca faz append — o onresult é cumulativo e dispara para
 * parciais e finais; somar ao campo duplicaria o texto ("olá olá tudo bem").
 */
export function composeDictationText(
  baseText: string,
  results: ArrayLike<DictationResult> | null | undefined,
): string {
  const base = typeof baseText === 'string' ? baseText.trim() : '';
  const spoken = dictationTranscript(results);
  if (!spoken) return base;
  return base ? `${base} ${spoken}` : spoken;
}

/** Detecta o reconhecimento de fala nativo do navegador (sem gravar áudio). */
export function dictationAvailable(scope: unknown = globalThis): boolean {
  if (!scope || typeof scope !== 'object') return false;
  const s = scope as Record<string, unknown>;
  return typeof s.SpeechRecognition === 'function' || typeof s.webkitSpeechRecognition === 'function';
}
