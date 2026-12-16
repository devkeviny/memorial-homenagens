import type { IncomingMessage, ServerResponse } from 'node:http';
import { ApiError, type MemorialJob } from '../types.js';
import type { SqliteSessionStore } from '../store/sqliteStore.js';
import type { FileArtifactStore } from '../artifacts/fileArtifactStore.js';

const JOB_PATH = /^\/api\/memorial\/jobs\/([a-z0-9_]+)$/;
const ARTIFACT_PATH = /^\/api\/memorial\/artifacts\/([a-z0-9_]+)$/;

interface Runtime {
  store: SqliteSessionStore;
  artifacts: FileArtifactStore;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function tokenOf(req: IncomingMessage): string {
  const header = req.headers.authorization ?? '';
  return header.startsWith('Bearer ') ? header.slice(7) : '';
}

function publicJob(job: MemorialJob): Record<string, unknown> {
  const first = job.artifacts?.[0];
  return {
    job_id: job.job_id,
    status: job.status,
    error: job.error ?? null,
    duration_ms: first?.duration_ms ?? null,
    artifact_url: first?.artifact_id
      ? `/api/memorial/artifacts/${encodeURIComponent(first.artifact_id)}`
      : null,
  };
}

function route(req: IncomingMessage, res: ServerResponse, runtime: Runtime): void {
  try {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    const jobMatch = JOB_PATH.exec(path);
    const artifactMatch = ARTIFACT_PATH.exec(path);
    if (req.method !== 'GET' || (!jobMatch && !artifactMatch)) {
      return json(res, 404, { error: { code: 'not_found', message: 'Rota não encontrada' } });
    }
    const token = tokenOf(req);
    if (jobMatch) {
      const job = runtime.store.getJob(jobMatch[1]!, token);
      if (!job) return json(res, 404, { error: { code: 'job_not_found', message: 'Job não encontrado' } });
      return json(res, 200, publicJob(job));
    }
    const artifact = runtime.artifacts.get(artifactMatch![1]!);
    if (!artifact) return json(res, 404, { error: { code: 'artifact_not_found', message: 'Artefato não encontrado' } });
    res.writeHead(200, {
      'content-type': artifact.contentType,
      'content-length': artifact.bytes.length,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(artifact.bytes);
  } catch (error) {
    if (error instanceof ApiError) {
      return json(res, error.httpStatus, { error: { code: error.code, message: error.message } });
    }
    return json(res, 500, { error: { code: 'internal_error', message: 'Erro interno' } });
  }
}

export function createJobHandlers(runtime: Runtime) {
  return (req: IncomingMessage, res: ServerResponse): void => route(req, res, runtime);
}