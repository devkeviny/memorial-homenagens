/** Serve o dist/ (build de produção) + repassa /api para o memorial-api. */
import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const WEB_ROOT = '/opt/projects/memorial-homenagens/.worktrees/t_894b9827/dist';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json', '.woff2': 'font/woff2', '.jxl': 'image/jxl' };

/** Proxy estático (dist) + repasse /api → memorial-api local. */
export function startStaticWithProxy({ webRoot = WEB_ROOT, apiPort, port }) {
  const server = http.createServer(async (req, res) => {
    if (req.url.startsWith('/api/')) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks);
      const proxied = http.request(
        { host: '127.0.0.1', port: apiPort, path: req.url, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${apiPort}` } },
        (up) => {
          res.writeHead(up.statusCode ?? 502, up.headers);
          up.pipe(res);
        },
      );
      proxied.on('error', () => { res.writeHead(502); res.end('{"error":{"code":"api_down"}}'); });
      proxied.end(body.length ? body : undefined);
      return;
    }
    let path = req.url.split('?')[0].split('#')[0];
    if (path === '/') path = '/index.html';
    let file = join(webRoot, path);
    if (!existsSync(file) || statSync(file).isDirectory()) {
      file = join(webRoot, 'index.html'); // SPA fallback
    }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}
