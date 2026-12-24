import { ApiError } from '../types.js';
import type {
  CardData,
  PublicVoice,
  VoiceCatalog,
  VoiceProfile,
} from '../types.js';

export class MemoryVoiceCatalog implements VoiceCatalog {
  private readonly profiles: Map<string, VoiceProfile>;

  constructor(profiles: VoiceProfile[] = []) {
    this.profiles = new Map(profiles.map((p) => [p.voice_profile_id, p]));
  }

  listPublicVoices(): PublicVoice[] {
    return [...this.profiles.values()]
      .filter((p) => p.status === 'homologado')
      .map((p) => ({
        voice_profile_id: p.voice_profile_id,
        label: p.label,
        voice_revision: p.voice_revision,
        engine: p.engine,
      }))
      .sort((a, b) => a.voice_profile_id.localeCompare(b.voice_profile_id));
  }

  getVoice(voiceProfileId: string): VoiceProfile | undefined {
    return this.profiles.get(voiceProfileId);
  }

  hasHomologatedVoices(): boolean {
    return this.listPublicVoices().length > 0;
  }
}

export function publicVoice(profile: VoiceProfile): PublicVoice {
  return {
    voice_profile_id: profile.voice_profile_id,
    label: profile.label,
    voice_revision: profile.voice_revision,
    engine: profile.engine,
  };
}

/**
 * Falha fechada: voz pendente/revogada/desconhecida nunca é aceita nem substituída
 * por voz padrão. Em `generate` a sessão já foi confirmada; uma voz que mudou
 * de status exigência nova confirmação (409 stale_confirmation).
 */
export function assertVoiceSelectable(
  data: CardData,
  catalog: VoiceCatalog,
  phase: 'write' | 'confirm' | 'generate',
): void {
  const profile = data.voice_profile_id;
  const revision = data.voice_revision;
  const engine = data.engine;
  if (profile === undefined || profile === null || revision === undefined || revision === null || engine === undefined || engine === null) {
    if (catalog.hasHomologatedVoices()) {
      throw new ApiError(
        'invalid_data',
        'Catálogo não vazio: selecione uma voz homologada',
        422,
      );
    }
    return; // PT-BR padrão explícito, sem voice_id inventado
  }
  const profileDoc = catalog.getVoice(profile);
  const available =
    profileDoc !== undefined &&
    profileDoc.status === 'homologado' &&
    profileDoc.voice_revision === revision &&
    profileDoc.engine === engine;
  if (available) return;
  if (phase === 'generate') {
    throw new ApiError(
      'stale_confirmation',
      'Voz não está homologada para esta combinação; gere um novo card e confirme',
      409,
    );
  }
  throw new ApiError(
    'invalid_data',
    'Voz pendente, revogada ou desconhecida',
    422,
  );
}