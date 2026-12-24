import { DatabaseSync } from 'node:sqlite';

import type { PublicVoice, VoiceCatalog, VoiceProfile } from '../types.js';

/**
 * Catálogo privado/versionado persistido em SQLite. A API pública expõe somente
 * homologadas, sem áudio/transcrição/consentimento. Pendente/revogado são
 * internos e nunca chegam ao GET /voices nem são aceitos em geração.
 */
export class SqliteVoiceCatalog implements VoiceCatalog {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS voice_catalog (
        voice_profile_id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        voice_revision INTEGER NOT NULL,
        engine TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pendente','homologado','revogado')),
        consentimento_ref TEXT,
        avaliador TEXT,
        escopo TEXT,
        data_escuta TEXT,
        ref_gateway_id TEXT,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_voice_catalog_status ON voice_catalog(status);
    `);
  }

  listPublicVoices(): PublicVoice[] {
    const rows = this.db
      .prepare(
        `SELECT voice_profile_id, label, voice_revision, engine
         FROM voice_catalog WHERE status='homologado'
         ORDER BY voice_profile_id`,
      )
      .all() as Array<{ voice_profile_id: string; label: string; voice_revision: number; engine: string }>;
    return rows.map((row) => ({
      voice_profile_id: row.voice_profile_id,
      label: row.label,
      voice_revision: row.voice_revision,
      engine: row.engine as VoiceProfile['engine'],
    }));
  }

  getVoice(voiceProfileId: string): VoiceProfile | undefined {
    const row = this.db
      .prepare(
        `SELECT voice_profile_id, label, voice_revision, engine, status
         FROM voice_catalog WHERE voice_profile_id = ?`,
      )
      .get(voiceProfileId) as
      | { voice_profile_id: string; label: string; voice_revision: number; engine: string; status: string }
      | undefined;
    if (!row) return undefined;
    return {
      voice_profile_id: row.voice_profile_id,
      label: row.label,
      voice_revision: row.voice_revision,
      engine: row.engine as VoiceProfile['engine'],
      status: row.status as VoiceProfile['status'],
    };
  }

  hasHomologatedVoices(): boolean {
    const row = this.db.prepare("SELECT 1 FROM voice_catalog WHERE status='homologado' LIMIT 1").get();
    return row !== undefined;
  }

  close(): void {
    this.db.close();
  }
}