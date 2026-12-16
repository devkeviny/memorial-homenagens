/**
 * Administração do catálogo de vozes do memorial (Fase 4/T4.2).
 *
 * Uso (dentro do container do memorial-api ou com MEMORIAL_DB_PATH apontando
 * para o banco):
 *   node dist-server/scripts/manage_voice_catalog.js listar-servico
 *   node dist-server/scripts/manage_voice_catalog.js listar-catalogo
 *   node dist-server/scripts/manage_voice_catalog.js homologar <voice_profile_id> <label> <engine> <revisao> <avaliador>
 *   node dist-server/scripts/manage_voice_catalog.js revogar <voice_profile_id>
 *
 * Homologação é decisão de escuta do Estúdio: este comando só registra a
 * ata (quem ouviu, quando, qual revisão). Nenhuma voz entra no card sem
 * status 'homologado' — o memorial-api falha fechado.
 * Segredos só via env (AUDIO_SERVICE_URL/AUDIO_SERVICE_API_KEY); nada é
 * impresso além de nomes/ids públicos de voz.
 */
import { DatabaseSync } from 'node:sqlite';

const DB_PATH = process.env.MEMORIAL_DB_PATH ?? './data/memorial.db';

function openCatalog(): DatabaseSync {
  const db = new DatabaseSync(DB_PATH);
  db.exec(`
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
  `);
  return db;
}

async function listServiceVoices(): Promise<void> {
  const baseUrl = process.env.AUDIO_SERVICE_URL?.replace(/\/+$/, '');
  const apiKey = process.env.AUDIO_SERVICE_API_KEY;
  if (!baseUrl || !apiKey) {
    console.error('AUDIO_SERVICE_URL/AUDIO_SERVICE_API_KEY são obrigatórios');
    process.exit(1);
  }
  for (const path of ['/v1/voices', '/v1/profiles']) {
    const response = await fetch(`${baseUrl}${path}`, {
      headers: { authorization: `Bearer ${apiKey}` },
    });
    console.log(`${path}: HTTP ${response.status}`);
    if (!response.ok) continue;
    const parsed: unknown = await response.json().catch(() => null);
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).voices)
        ? ((parsed as Record<string, unknown>).voices as unknown[])
        : [];
    for (const item of list) {
      if (item && typeof item === 'object') {
        const v = item as Record<string, unknown>;
        console.log(`  - ${String(v.id ?? v.voice_id ?? '?')} | ${String(v.name ?? '')} | ${String(v.language ?? '')} | ${String(v.kind ?? '')}`);
      }
    }
    if (list.length === 0) console.log('  (nenhuma voz cadastrada)');
  }
  console.log('Motores PT-BR sem cadastro: fish-v1 (padrão, OpenRouter) e omnivoice (voice_design feminino/masculino).');
}

function listCatalog(): void {
  const db = openCatalog();
  const rows = db
    .prepare('SELECT voice_profile_id, label, voice_revision, engine, status, avaliador, data_escuta FROM voice_catalog ORDER BY voice_profile_id')
    .all() as Array<Record<string, unknown>>;
  if (rows.length === 0) {
    console.log('Catálogo vazio: o card usa o modo PT-BR padrão (Fish → OmniVoice).');
    return;
  }
  for (const row of rows) {
    console.log(`- ${row.voice_profile_id} | ${row.label} | rev ${row.voice_revision} | ${row.engine} | ${row.status} | escuta: ${row.avaliador ?? '-'} ${row.data_escuta ?? ''}`);
  }
}

function homologate(args: string[]): void {
  const [voiceProfileId, label, engine, revisionRaw, avaliador] = args;
  const revision = Number(revisionRaw);
  if (!voiceProfileId || !label || !['omnivoice', 'fish'].includes(engine ?? '') || !Number.isInteger(revision) || revision < 1 || !avaliador) {
    console.error('Uso: homologar <voice_profile_id> <label> <omnivoice|fish> <revisao> <avaliador>');
    process.exit(1);
  }
  const db = openCatalog();
  db.prepare(
    `INSERT INTO voice_catalog (voice_profile_id, label, voice_revision, engine, status, avaliador, data_escuta, updated_at)
     VALUES (?, ?, ?, ?, 'homologado', ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(voice_profile_id) DO UPDATE SET label=excluded.label, voice_revision=excluded.voice_revision,
       engine=excluded.engine, status='homologado', avaliador=excluded.avaliador, data_escuta=excluded.data_escuta,
       updated_at=CURRENT_TIMESTAMP`,
  ).run(voiceProfileId, label, revision, engine, avaliador, new Date().toISOString().slice(0, 10));
  console.log(`Homologada: ${voiceProfileId} (rev ${revision}, ${engine}) por ${avaliador}`);
}

function revoke(args: string[]): void {
  const [voiceProfileId] = args;
  if (!voiceProfileId) {
    console.error('Uso: revogar <voice_profile_id>');
    process.exit(1);
  }
  const db = openCatalog();
  const result = db
    .prepare(`UPDATE voice_catalog SET status='revogado', updated_at=CURRENT_TIMESTAMP WHERE voice_profile_id = ?`)
    .run(voiceProfileId);
  console.log(result.changes > 0 ? `Revogada: ${voiceProfileId}` : `Não encontrada: ${voiceProfileId}`);
}

const [command, ...args] = process.argv.slice(2);
switch (command) {
  case 'listar-servico':
    await listServiceVoices();
    break;
  case 'listar-catalogo':
    listCatalog();
    break;
  case 'homologar':
    homologate(args);
    break;
  case 'revogar':
    revoke(args);
    break;
  default:
    console.error('Comandos: listar-servico | listar-catalogo | homologar | revogar');
    process.exit(1);
}
