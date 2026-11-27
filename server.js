// Local dev server. Production runs on Vercel (api/*.js + public/).
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { handle } = require('./lib/handler');
const { usingRedis } = require('./lib/store');
const { loadManifest, buildThemes, IMAGE_EXTS } = require('./lib/images');

const PORT = process.env.PORT || 3000;
const PUB = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};
const ip = () => {
  for (const l of Object.values(os.networkInterfaces()))
    for (const a of l) if (a.family === 'IPv4' && !a.internal) return a.address;
  return 'localhost';
};

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/images') {
    const manifest = loadManifest();
    const themes = buildThemes(manifest);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(JSON.stringify({ byName: manifest.byName, byFolder: manifest.byFolder, themes }));
  }
  if (u.pathname === '/api/game' || u.pathname === '/api/room') {
    let body = '';
    req.on('data', d => { body += d; if (body.length > 1e5) req.destroy(); });
    req.on('end', async () => {
      let b = {};
      try { b = body ? JSON.parse(body) : {}; } catch { b = {}; }
      const [status, json] = await handle(req.method, Object.fromEntries(u.searchParams), b);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(json));
    });
    return;
  }
  const rel = u.pathname === '/' ? 'index.html' : u.pathname.replace(/^\/+/, '');
  const f = path.resolve(PUB, rel);
  if (!f.startsWith(PUB + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    res.writeHead(404);
    return res.end('Not found');
  }
  const ext = path.extname(f).toLowerCase();
  const isImage = IMAGE_EXTS.has(ext);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': isImage ? 'public, max-age=86400, stale-while-revalidate=604800' : 'no-cache',
  });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, () => console.log(
  `Auction Draft is running locally. Open http://${ip()}:${PORT} and host a game.` +
  (usingRedis ? ' (Upstash Redis)' : ' (in-memory rooms, set Upstash vars to persist)'),
));
