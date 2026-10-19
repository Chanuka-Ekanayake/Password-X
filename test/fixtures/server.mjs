// Dependency-free static server for the login fixtures.
// Exports start()/stop() so the E2E suite can run it in-process.
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, normalize, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)));

export const PORT = 8711;
export const ORIGIN = `http://127.0.0.1:${PORT}`;

/** Every request path the fixtures served, newest last. Lets a test count
 *  full-page-reload login attempts, which no in-page counter can survive. */
export const requests = [];

export function resetRequests() {
  requests.length = 0;
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

let server = null;

function handle(req, res) {
  requests.push(req.url);
  const pathname = new URL(req.url, ORIGIN).pathname;
  let file;
  try {
    file = resolve(join(ROOT, normalize(decodeURIComponent(pathname))));
  } catch {
    res.writeHead(400).end('bad request');
    return;
  }
  // Trust boundary: never serve anything outside the fixtures directory.
  if (file !== ROOT && !file.startsWith(ROOT + (process.platform === 'win32' ? '\\' : '/'))) {
    res.writeHead(403).end('forbidden');
    return;
  }

  stat(file).then((info) => {
    if (!info.isFile()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, {
      'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': info.size,
      // Failover reloads the same URL repeatedly; a cached page would hide bugs.
      'cache-control': 'no-store',
    });
    createReadStream(file).pipe(res);
  }, () => {
    res.writeHead(404).end('not found');
  });
}

export function start(port = PORT) {
  if (server) return Promise.resolve(ORIGIN);
  server = createServer(handle);
  // Keep-alive is what hangs `node --test` on Windows, so cap idle sockets hard.
  server.keepAliveTimeout = 1000;
  return new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => {
      // Do not hold the event loop open on our own: the test runner decides when
      // the process is finished, not the listening socket.
      server.unref();
      ok(ORIGIN);
    });
  });
}

export function stop() {
  if (!server) return Promise.resolve();
  const s = server;
  server = null;
  return new Promise((ok) => {
    s.close(() => ok());
    // close() alone waits forever for live keep-alive sockets (Chrome holds
    // several); destroying them is what actually lets the process exit.
    s.closeAllConnections?.();
  });
}

// `node test/fixtures/server.mjs` serves the fixtures for manual poking.
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  await start();
  server.ref();
  console.log(`fixtures on ${ORIGIN} (ctrl-c to stop)`);
}
