import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';
import { FileArtifactStore } from '../src/artifacts/fileArtifactStore.js';

function plain<T extends object>(row: T): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row));
}

test('CT-05d FileArtifactStore salva bytes reais, metadados reais e bloqueia traversal/tipo', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mem-art-')); t.after(() => rmSync(dir, {recursive:true,force:true}));
  const db = new SqliteSessionStore(join(dir,'db.sqlite')); t.after(() => db.close());
  const store = new FileArtifactStore(join(dir,'artifacts'), db);
  const bytes = Buffer.from('RIFF....WAVEfmt real bytes', 'utf8');
  const meta = await store.save({bytes, contentType:'audio/wav'});
  assert.equal(meta.content_type,'audio/wav'); assert.equal(meta.size,bytes.length);
  assert.deepEqual(readFileSync(store.getPath(meta.artifact_id)), bytes);
  assert.deepEqual(store.get(meta.artifact_id)?.bytes, bytes);
  assert.equal(store.get(meta.artifact_id)?.contentType, 'audio/wav');
  assert.deepEqual(plain(db.getArtifact(meta.artifact_id)!), plain(meta));
  const expectedHash = createHash('sha256').update(bytes).digest('hex');
  assert.equal(meta.sha256, expectedHash);
  const rawDb = new DatabaseSync(join(dir,'db.sqlite'));
  const stored = rawDb.prepare('SELECT artifact_id, content_type, size, sha256 FROM memorial_artifacts').get()!;
  assert.deepEqual(plain(stored), {
    artifact_id: meta.artifact_id, content_type: 'audio/wav', size: bytes.length, sha256: expectedHash,
  });
  rawDb.close();
  for (const bad of ['../escape', '..\\escape', '/etc/passwd', '%2e%2e%2fescape', 'a/b', 'a\\b', 'artifact_0123456789abcdef0123456789abcdef']) {
    assert.throws(() => store.getPath(bad), (e: any) => e.httpStatus >= 400 && e.httpStatus < 500);
  }
  await assert.rejects(store.save({bytes, contentType:'application/octet-stream'}), (e:any) => e.httpStatus === 415);
});
