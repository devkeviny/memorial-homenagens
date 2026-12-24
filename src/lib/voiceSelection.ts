import type { MemorialCard, PublicVoice, VoicesResponse } from './memorialApi';

/**
 * Decisão do Kevinny (16/dez/2026, docs/HANDOFF-HERMES.md): só a voz Fish foi
 * aprovada por escuta. O frontend nunca oferece outra voz como aprovada e
 * nunca pré-seleciona nada — a escolha é sempre explícita do visitante.
 */
export const APPROVED_VOICE_ENGINES: readonly PublicVoice['engine'][] = ['fish'];

export interface VoiceOption {
  voice_profile_id: string;
  voice_revision: number;
  engine: PublicVoice['engine'];
  label: string;
}

export type VoiceMode =
  /** Catálogo sem voz homologada: card usa o modo PT-BR padrão declarado pelo servidor. */
  | { kind: 'default'; label: string }
  /** Há voz aprovada disponível: o visitante precisa escolher explicitamente. */
  | { kind: 'choose'; options: VoiceOption[] }
  /** Catálogo tem voz homologada, mas nenhuma aprovada (Fish): fail-closed. */
  | { kind: 'blocked'; reason: string }
  /** Seleção explícita já gravada no card e compatível com o catálogo atual. */
  | { kind: 'selected'; voice: VoiceOption };

export function isApprovedVoice(voice: PublicVoice): boolean {
  return APPROVED_VOICE_ENGINES.includes(voice.engine);
}

export function approvedVoices(voices: PublicVoice[]): PublicVoice[] {
  return voices.filter(isApprovedVoice);
}

export function sameVoice(a: VoiceOption, b: VoiceOption): boolean {
  return a.voice_profile_id === b.voice_profile_id
    && a.voice_revision === b.voice_revision
    && a.engine === b.engine;
}

export function cardVoice(card: MemorialCard | null | undefined): VoiceOption | null {
  if (!card) return null;
  const { voice_profile_id: profile, voice_revision: revision, engine } = card;
  if (typeof profile !== 'string' || !profile) return null;
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1) return null;
  if (engine !== 'fish' && engine !== 'omnivoice') return null;
  const label = typeof card.voz === 'string' ? card.voz : profile;
  return { voice_profile_id: profile, voice_revision: revision, engine, label };
}

/**
 * Estado da seleção de voz para a tela. Nunca pré-seleciona: sem escolha
 * explícita no card, devolve `choose` (quando há voz aprovada) ou o modo
 * padrão/ bloqueio honesto.
 */
export function voiceSelectionState(catalog: VoicesResponse, card: MemorialCard | null | undefined): VoiceMode {
  const options = approvedVoices(catalog.voices).map((voice) => ({
    voice_profile_id: voice.voice_profile_id,
    voice_revision: voice.voice_revision,
    engine: voice.engine,
    label: voice.label,
  }));
  const current = cardVoice(card);
  if (current) {
    const match = options.find((option) => sameVoice(option, current));
    if (match) return { kind: 'selected', voice: { ...match, label: current.label || match.label } };
    return {
      kind: 'blocked',
      reason: 'A voz gravada no card não é uma voz homologada e aprovada (Fish). Escolha uma voz aprovada antes de confirmar.',
    };
  }
  if (catalog.voices.length === 0) {
    return { kind: 'default', label: catalog.default_mode.label };
  }
  if (options.length === 0) {
    return {
      kind: 'blocked',
      reason: 'O catálogo tem voz homologada, mas nenhuma voz aprovada (Fish) está disponível. Confirmação bloqueada.',
    };
  }
  return { kind: 'choose', options };
}

/** Aplica a escolha explícita ao card sem tocar nos demais campos. */
export function withVoiceSelection(card: MemorialCard, voice: VoiceOption): MemorialCard {
  return {
    ...card,
    voice_profile_id: voice.voice_profile_id,
    voice_revision: voice.voice_revision,
    engine: voice.engine,
  };
}

/** Remove a seleção de voz (usado apenas quando o catálogo está vazio). */
export function withoutVoiceSelection(card: MemorialCard): MemorialCard {
  const { voice_profile_id: _profile, voice_revision: _revision, engine: _engine, ...rest } = card;
  void _profile; void _revision; void _engine;
  return rest as MemorialCard;
}

/** A confirmação só é liberada com voz explícita e aprovada (ou modo padrão sem catálogo). */
export function canConfirmVoice(mode: VoiceMode): boolean {
  return mode.kind === 'selected' || mode.kind === 'default';
}
