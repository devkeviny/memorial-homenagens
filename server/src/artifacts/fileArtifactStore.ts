import { createHash } from 'node:crypto';
import { mkdirSync, openSync, closeSync, writeFileSync, readFileSync, realpathSync, readdirSync, lstatSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { ApiError, type ArtifactMetadata } from '../types.js';

export interface ArtifactRecord { artifactId: string; bytes: Buffer; contentType: string }
export interface ArtifactMetadataStore {
  saveArtifact(meta: ArtifactMetadata): void;
  getArtifact(artifactId: string): ArtifactMetadata | undefined;
}
interface SaveInput { bytes: Buffer; contentType: string; artifactId?: string }

const MIME_EXT: Record<string, string> = {
  'audio/wav':'wav', 'audio/mpeg':'mp3', 'audio/ogg':'ogg',
  'video/mp4':'mp4', 'image/png':'png', 'image/jpeg':'jpg', 'application/json':'json',
};

/** Local-only store. IDs reference the metadata DB; never accept a caller path. */
export class FileArtifactStore {
  private readonly root: string;
  constructor(root: string, private readonly metadata: ArtifactMetadataStore) {
    this.root = resolve(root);
    mkdirSync(this.root, {recursive:true});
    this.root = realpathSync(this.root);
  }

  private canonicalId(id: string): string {
    if (!/^artifact_[a-f0-9]{32}$/.test(id)) throw new ApiError('artifact_not_found', 'Artefato não encontrado', 404);
    return id;
  }

  getPath(id: string): string {
    const canonical = this.canonicalId(id);
    const meta = this.metadata.getArtifact(canonical);
    if (!meta) throw new ApiError('artifact_not_found', 'Artefato não encontrado', 404);
    const ext = MIME_EXT[meta.content_type];
    if (!ext) throw new ApiError('invalid_data', 'Tipo de artefato inválido', 400);
    const path = resolve(this.root, `${canonical}.${ext}`);
    if (!path.startsWith(this.root + '/') || !realpathSync(path).startsWith(this.root + '/')) {
      throw new ApiError('invalid_data', 'Caminho de artefato inválido', 400);
    }
    return path;
  }

  async save({bytes, contentType, artifactId}: SaveInput): Promise<ArtifactMetadata> {
    const ext = MIME_EXT[contentType];
    if (!ext) throw new ApiError('invalid_data', 'Tipo de conteúdo não permitido', 415);
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new ApiError('invalid_data', 'Artefato vazio', 400);
    const id = artifactId === undefined ? `artifact_${createHash('sha256').update(bytes).update(contentType).digest('hex').slice(0,32)}` : this.canonicalId(artifactId);
    const path = resolve(this.root, `${id}.${ext}`);
    if (!path.startsWith(this.root + '/')) throw new ApiError('invalid_data', 'Caminho de artefato inválido', 400);
    // Mesmos bytes + mesmo tipo = mesmo artifact_id: a fala do chat repete
    // ("digitando…" várias vezes com a mesma resposta) e o arquivo já existe.
    // EEXIST com metadado presente devolve o artefato existente sem reescrever.
    let fd: number;
    try {
      fd = openSync(path, 'wx', 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const existing = this.metadata.getArtifact(id);
      if (existing) return existing;
      unlinkSync(path);
      fd = openSync(path, 'wx', 0o600);
    }
    try { writeFileSync(fd, bytes); } finally { closeSync(fd); }
    const meta = {
      artifact_id: id, content_type: contentType, size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'), created_at: new Date().toISOString(),
    };
    this.metadata.saveArtifact(meta);
    return meta;
  }

  get(id: string): ArtifactRecord | undefined {
    const meta = this.metadata.getArtifact(this.canonicalId(id));
    if (!meta) return undefined;
    return { artifactId: meta.artifact_id, bytes: readFileSync(this.getPath(meta.artifact_id)), contentType: meta.content_type };
  }

  getMetadata(id: string): ArtifactMetadata | undefined {
    return this.metadata.getArtifact(this.canonicalId(id));
  }

  /**
   * Remove o arquivo de um artefato expirado. O metadado pode já ter sido
   * purgado do banco; por isso o caminho é derivado do id + content_type.
   */
  remove(id: string, contentType: string): boolean {
    const canonical = this.canonicalId(id);
    const ext = MIME_EXT[contentType];
    if (!ext) return false;
    const path = resolve(this.root, `${canonical}.${ext}`);
    if (!path.startsWith(this.root + '/')) throw new ApiError('invalid_data', 'Caminho de artefato inválido', 400);
    try {
      unlinkSync(path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }

  /**
   * Remove arquivos de artefato sem metadado e com mtime anterior ao corte
   * (órfãos de crash entre escrita e commit, ou sobras de expurgo anterior).
   */
  pruneOrphans(cutoffMs: number): string[] {
    const removed: string[] = [];
    for (const name of readdirSync(this.root)) {
      const match = /^(artifact_[a-f0-9]{32})\.[a-z0-9]+$/.exec(name);
      if (!match) continue;
      const id = match[1]!;
      const path = resolve(this.root, name);
      if (!path.startsWith(this.root + '/')) continue;
      try {
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.mtimeMs >= cutoffMs) continue;
        if (this.metadata.getArtifact(id)) continue;
        unlinkSync(path);
        removed.push(id);
      } catch {
        continue;
      }
    }
    return removed;
  }
}
