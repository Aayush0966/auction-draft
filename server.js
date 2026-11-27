// Local dev server. Production runs on Vercel (api/game.js, api/room.js +
// public/); this file just adapts the same handler to a plain Node http
// server and serves public/ statically, so `npm start` runs the whole game
// locally with the in-memory store. The legacy TypeScript/WebSocket server
// in server/index.ts is untouched and still available via `npm run start:legacy`.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { handle } = require('./lib/handler');
const { usingRedis } = require('./lib/store');

const PORT = process.env.PORT || 3000;
const PUB = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};
const ip = () => {
  for (const l of Object.values(os.networkInterfaces()))
    for (const a of l) if (a.family === 'IPv4' && !a.internal) return a.address;
  return 'localhost';
};

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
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
  const f = path.join(PUB, u.pathname === '/' ? 'index.html' : path.normalize(u.pathname));
  if (!f.startsWith(PUB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    res.writeHead(404);
    return res.end('Not found');
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(f)] || 'application/octet-stream',
    'Cache-Control': f.endsWith('.webp') ? 'public, max-age=86400' : 'no-cache',
  });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, () => console.log(
  `Auction Draft is running locally. Open http://${ip()}:${PORT} and host a game.` +
  (usingRedis ? ' (Upstash Redis)' : ' (in-memory rooms, set Upstash vars to persist)'),
));
