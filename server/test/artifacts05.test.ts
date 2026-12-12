import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';
import { FileArtifactStore } from '../src/artifacts/fileArtifactStore.js';
import type { CardData } from '../src/types.js';

const data: CardData = { nome:'Ana', nascimento:'01/01/1950', falecimento:'01/01/2020', cidade:'Salvador', velorio:'Sala 1', sepultamento:'Cemitério', mensagem:'Saudades', voz:'voz-solene-feminina' };
test('CT-05d FileArtifactStore salva bytes reais, metadados reais e bloqueia traversal/tipo', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mem-art-')); t.after(() => rmSync(dir, {recursive:true,force:true}));
  const db = new SqliteSessionStore(join(dir,'db.sqlite')); t.after(() => db.close());
  const store = new FileArtifactStore(join(dir,'artifacts'), db);
  const bytes = Buffer.from('RIFF....WAVEfmt real bytes', 'utf8');
  const meta = await store.save({bytes, contentType:'audio/wav'});
  assert.equal(meta.content_type,'audio/wav'); assert.equal(meta.size,bytes.length);
  assert.deepEqual(readFileSync(store.getPath(meta.artifact_id)), bytes);
  assert.deepEqual(store.get(meta.artifact_id)?.bytes,bytes);
  assert.equal(store.get(meta.artifact_id)?.contentType,'audio/wav');
  assert.deepEqual({...db.getArtifact(meta.artifact_id)!}, meta);
  const metric = {'sha256':meta.sha256}; assert.equal(metric['sha256'], createHash('sha256').update(bytes).digest('hex'));
  const rawDb = new DatabaseSync(join(dir,'db.sqlite'));
  assert.deepEqual({...rawDb.prepare('SELECT artifact_id, content_type, size, sha256 FROM memorial_artifacts').get()!}, {artifact_id:meta.artifact_id,content_type:'audio/wav',size:bytes.length,sha256:meta.sha256});
  rawDb.close();
  for (const bad of ['../escape', '..\\escape', '/etc/passwd', '%2e%2e%2fescape', 'a/b', 'a\\b', 'artifact_0123456789abcdef0123456789abcdef']) {
    assert.throws(() => store.getPath(bad), (e: any) => e.httpStatus >= 400 && e.httpStatus < 500);
  }
  await assert.rejects(store.save({bytes, contentType:'application/octet-stream'}), (e:any) => e.httpStatus === 415);
});
