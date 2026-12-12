import type { IncomingMessage, ServerResponse } from 'node:http';
import { ApiError } from '../types.js';
import type { AtendimentoService } from '../services/atendimentoService.js';

export function createChatHandler(service: AtendimentoService) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, {'content-type':'application/json; charset=utf-8', 'cache-control':'no-store'});
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST' || req.url !== '/api/memorial/chat') { send(404, {error:{code:'not_found',message:'Não encontrado'}}); return; }
    const token = /^Bearer ([^\s]+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) { send(401, {error:{code:'invalid_session',message:'Sessão inválida'}}); return; }
    try {
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of req) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.length;
        if (size > 16384) throw new ApiError('invalid_data', 'Corpo muito grande', 413);
        chunks.push(bytes);
      }
      let body: unknown;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { throw new ApiError('invalid_data', 'JSON inválido', 400); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('invalid_data', 'Corpo inválido', 400);
      const {session_id, message} = body as Record<string, unknown>;
      if (typeof session_id !== 'string' || typeof message !== 'string') throw new ApiError('invalid_data', 'Corpo inválido', 400);
      send(200, await service.chat(session_id, token, message));
    } catch (error) {
      if (error instanceof ApiError) send(error.httpStatus, {error:{code:error.code,message:error.message}});
      else send(500, {error:{code:'internal_error',message:'Erro interno'}});
    }
  };
}
