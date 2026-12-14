// Tiny HTTP framework: JSON routes, static files, SQLite. Zero dependencies (Node >= 22.5).
import http from 'node:http';
import path from 'node:path';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const MAX_BODY = 1024 * 1024; // 1 MiB

// Secrets (API keys etc.) live in .env next to server.js — gitignored, loaded at startup.
if (existsSync('.env')) process.loadEnvFile('.env');

/** Open (and create if needed) the app's SQLite database in DATA_DIR. */
export function openDb(file = 'app.db') {
  const dataDir = process.env.DATA_DIR ?? path.resolve('data');
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, file));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  return db;
}

function compile(pattern) {
  const src = pattern
    .split('/')
    .map((seg) => (seg.startsWith(':') ? `(?<${seg.slice(1)}>[^/]+)` : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/');
  return new RegExp(`^${src}/?$`);
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
  res.end(data);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

async function serveStatic(req, res, publicDir, pathname, head) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    throw new HttpError(400, 'bad path');
  }
  let file = path.join(publicDir, rel);
  if (file !== publicDir && !file.startsWith(publicDir + path.sep)) throw new HttpError(403, 'forbidden');

  let info = await stat(file).catch(() => null);
  if (info?.isDirectory()) {
    file = path.join(file, 'index.html');
    info = await stat(file).catch(() => null);
  }
  if (!info) {
    // SPA fallback: extensionless paths get index.html
    if (path.extname(rel)) throw new HttpError(404, 'not found');
    file = path.join(publicDir, 'index.html');
    info = await stat(file).catch(() => null);
    if (!info) throw new HttpError(404, 'not found');
  }

  const ext = path.extname(file).toLowerCase();
  // Always revalidate (so a deploy shows up on the next load), but answer 304 when unchanged
  // so it costs a round trip, not a download.
  const etag = `W/"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}"`;
  const headers = { 'Cache-Control': 'no-cache', ETag: etag };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  res.writeHead(200, {
    ...headers,
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Content-Length': info.size,
  });
  if (head) return res.end();
  res.end(await readFile(file));
}

/**
 * Start an app.
 * routes: array of [method, '/api/path/:param', async ({ req, url, params, body }) => result]
 *   - return value is sent as JSON (undefined → { ok: true })
 *   - throw new HttpError(status, msg) for errors
 *   - body() parses the JSON request body
 */
export function serve({ name, routes = [], publicDir }) {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? '127.0.0.1';
  const compiled = routes.map(([method, pattern, handler]) => [method.toUpperCase(), compile(pattern), handler]);
  const pub = publicDir && path.resolve(publicDir);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      for (const [method, re, handler] of compiled) {
        if (method !== req.method) continue;
        const m = url.pathname.match(re);
        if (!m) continue;
        const result = await handler({ req, url, params: m.groups ?? {}, body: () => readJson(req) });
        return sendJson(res, 200, result ?? { ok: true });
      }
      if (url.pathname === '/api/health') return sendJson(res, 200, { ok: true, name });
      if (url.pathname.startsWith('/api/')) throw new HttpError(404, 'not found');
      if (!pub) throw new HttpError(404, 'not found');
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method not allowed');
      await serveStatic(req, res, pub, url.pathname, req.method === 'HEAD');
    } catch (err) {
      const known = err instanceof HttpError;
      const status = known ? err.status : 500;
      if (!known) console.error(`[${name}]`, err);
      if (!res.headersSent) sendJson(res, status, { error: known ? err.message : 'internal error' });
      else res.end();
    }
  });

  server.listen(port, host, () => console.log(`[${name}] listening on http://${host}:${port}`));

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  return server;
}
