// Dev server for the twin. Serves web/ on :3001 (web creater' owns :3000).
// POST /api/overrides lets the in-app editor write data/campus.overrides.json
// directly — accepted only from loopback, so a phone on the LAN can view but not write.
// GET /backend/public/* is passed through to the FastAPI backend (backend/, :8000) so the
// twin and phones can read its public live feed. Only that read-only path is forwarded.
//
//   node serve.mjs            localhost only
//   node serve.mjs --open     also open the browser (start.cmd uses this)
//   node serve.mjs --lan      also reachable from phones on the same Wi-Fi
import { createServer, get, request } from 'http';
import { spawn } from 'child_process';
import { networkInterfaces } from 'os';
import { readFile, writeFile, rename } from 'fs/promises';
import { extname, join, resolve, sep } from 'path';
import { fileURLToPath } from 'url';

const args = new Set(process.argv.slice(2));
const OPEN = args.has('--open');
const LAN = args.has('--lan');

const ROOT = resolve(fileURLToPath(new URL('./web', import.meta.url)));
const OVERRIDES = join(ROOT, 'data', 'campus.overrides.json');
const BASE_PORT = Number(process.env.PORT) || 3001;
const LAST_PORT = BASE_PORT + 9;
const HOST = process.env.HOST || (LAN ? '0.0.0.0' : '127.0.0.1');
const MAX_BODY = 2 * 1024 * 1024;
const PING = 'upes-twin'; // lets a second launch recognise a twin that is already running
const BACKEND = new URL(process.env.BACKEND_URL || 'http://127.0.0.1:8000');

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'text/javascript',
  '.mjs':  'text/javascript',
  '.css':  'text/css',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg':  'image/svg+xml',
  '.ico':  'image/x-icon',
  '.json': 'application/json',
  '.glb':  'model/gltf-binary',
  '.txt': 'text/plain; charset=utf-8',
};

const isLoopback = (addr) => addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';

async function saveOverrides(req, res) {
  if (!isLoopback(req.socket.remoteAddress)) {
    res.writeHead(403).end('editor saves are localhost-only');
    return;
  }
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) { res.writeHead(413).end('too large'); return; }
    chunks.push(c);
  }
  let doc;
  try {
    doc = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof doc !== 'object' || doc === null || doc.version !== 1) throw new Error('version must be 1');
  } catch (e) {
    res.writeHead(400).end(`bad overrides: ${e.message}`);
    return;
  }
  // write-then-rename so a crash mid-write never leaves half a file
  const tmp = OVERRIDES + '.tmp';
  await writeFile(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  await rename(tmp, OVERRIDES);
  res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
}

// Signed-in calls (staff mode in the twin, and /dashboard.html for every role) go to the whole backend API, but only
// from this PC. The backend checks the login and the role on every call; a phone on --lan only gets /backend/public.
const SIGNED_IN_METHODS = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);
const MAX_PROXY_BODY = 6 * 1024 * 1024;   // CSV imports are capped at 5 MiB by the backend
const isStaffRoute = (method, path) => SIGNED_IN_METHODS.has(method) && !path.includes('..')
  && !/^\/backend\/(docs|redoc|openapi\.json)/.test(path);

function proxyBackend(req, res, { staff = false } = {}) {
  if (!staff && req.method !== 'GET') { res.writeHead(405).end('read-only'); return; }
  const target = req.url.slice('/backend'.length); // keeps the query string
  const headers = { accept: 'application/json' };
  if (staff) {
    for (const h of ['authorization', 'content-type', 'content-length']) if (req.headers[h]) headers[h] = req.headers[h];
  }
  const up = request({
    host: BACKEND.hostname, port: BACKEND.port || 80, path: target, method: req.method,
    headers, timeout: staff ? 60000 : 4000,   // forecasts and simulations do real work: give them time
  }, (r) => {
    res.writeHead(r.statusCode || 502, {
      'Content-Type': r.headers['content-type'] || 'application/json',
      'Cache-Control': 'no-cache',
    });
    r.pipe(res);
  });
  const fail = () => {
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' }).end('{"detail":"backend offline"}');
  };
  up.on('timeout', () => { up.destroy(); fail(); });
  up.on('error', fail);
  if (staff && req.method !== 'GET') {
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > MAX_PROXY_BODY) { up.destroy(); req.destroy(); } });
    req.pipe(up);
  } else up.end();
}

const server = createServer(async (req, res) => {
  const path = decodeURIComponent(req.url.split('?')[0]);
  if (path.startsWith('/backend/public/') && !path.includes('..')) return proxyBackend(req, res);
  if (path.startsWith('/backend/')) {
    if (!isStaffRoute(req.method, path)) return res.writeHead(404).end('not found');
    if (!isLoopback(req.socket.remoteAddress)) return res.writeHead(403).end('staff mode is available on this PC only');
    return proxyBackend(req, res, { staff: true });
  }
  if (path === '/api/overrides' && req.method === 'POST') return saveOverrides(req, res);
  if (path === '/api/ping') return res.writeHead(200, { 'Content-Type': 'text/plain' }).end(PING);

  const filePath = resolve(join(ROOT, path === '/' ? '/index.html' : path));
  if (filePath !== ROOT && !filePath.startsWith(ROOT + sep)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  try {
    const data = await readFile(filePath);
    res.writeHead(200, {
      'Content-Type': mime[extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('404 Not Found');
  }
});

// ---------- startup ----------

/** true if a twin server already answers on this port */
function isTwin(port) {
  return new Promise((done) => {
    const req = get({ host: '127.0.0.1', port, path: '/api/ping', timeout: 1500 }, (r) => {
      let body = '';
      r.on('data', (c) => { body += c; });
      r.on('end', () => done(r.statusCode === 200 && body === PING));
    });
    req.on('timeout', () => { req.destroy(); done(false); });
    req.on('error', () => done(false));
  });
}

function listen(port) {
  return new Promise((ok, fail) => {
    const onError = (e) => { server.off('listening', onListening); fail(e); };
    const onListening = () => { server.off('error', onError); ok(); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, HOST);
  });
}

function openBrowser(url) {
  const [cmd, argv] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, argv, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => console.log(`  (couldn't open the browser; open ${url} yourself)`));
    child.unref();
  } catch {
    console.log(`  (couldn't open the browser; open ${url} yourself)`);
  }
}

function lanAddresses() {
  return Object.values(networkInterfaces()).flat()
    .filter((a) => a && (a.family === 'IPv4' || a.family === 4) && !a.internal && !a.address.startsWith('169.254.'))
    .map((a) => a.address);
}

function banner(port) {
  const url = `http://localhost:${port}/`;
  const lines = ['', '  Bidholi Twin is running', '', `  Open:    ${url}`, `  Editor:  ${url}#/edit`];
  if (LAN) {
    const ips = lanAddresses();
    for (const ip of ips) lines.push(`  Phone:   http://${ip}:${port}/   (same Wi-Fi)`);
    if (!ips.length) lines.push('  Phone:   no Wi-Fi/LAN address found on this PC');
    lines.push('           If Windows asks about the firewall, allow "Private networks".');
  } else {
    lines.push('  Phone:   restart with  start.cmd --lan  to open it on your phone');
  }
  if (port !== BASE_PORT) lines.push('', `  (port ${BASE_PORT} was taken by another app, so this run uses ${port})`);
  lines.push('', '  Keep this window open while you use the twin. Closing it (or Ctrl+C) stops it.', '');
  console.log(lines.join('\n'));
  if (OPEN) openBrowser(url);
}

async function start() {
  for (let port = BASE_PORT; port <= LAST_PORT; port++) {
    try {
      await listen(port);
      banner(port);
      return;
    } catch (e) {
      if (e.code !== 'EADDRINUSE') {
        console.error(`\n  Could not start the server on port ${port}: ${e.message}\n`);
        process.exit(1);
      }
      if (await isTwin(port)) {
        const url = `http://localhost:${port}/`;
        console.log(`\n  The twin is already running at ${url}`);
        if (LAN) console.log('  (it was started without --lan; close its window first if you need phone access)');
        console.log('');
        if (OPEN) openBrowser(url);
        return; // nothing left on the event loop, so the process exits 0
      }
      console.log(`  Port ${port} is used by another app, trying ${port + 1}…`);
    }
  }
  console.error(`\n  Ports ${BASE_PORT}-${LAST_PORT} are all in use. Close another dev server, or run with PORT=4001.\n`);
  process.exit(1);
}

start();
