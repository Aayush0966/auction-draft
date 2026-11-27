import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { THEMES } from '../shared/themes';
import type { View, Phase, Pick } from '../shared/types';

export interface P {
  id: string;
  name: string;
  money: number;
  slots: Pick[];
  pts: number;
  on: boolean;
  dropped?: boolean;
  vote: number;
  ws?: WebSocket;
  dropTimer?: NodeJS.Timeout;
}

export interface Room {
  code: string;
  ps: P[];
  host: string;
  theme: string;
  round: number;
  rounds: number;
  slots: number;
  aliases?: string[];
  phase: Phase;
  items: string[];
  pool: string[];
  idx: number;
  bid: number;
  lead: number;
  turn: number;
  pass: number[];
  sold: View['sold'];
  rv: number;
  votes: number[] | null;
  gain: number[] | null;
  updatedAt: number;
  timer?: NodeJS.Timeout;
  idleTimer?: NodeJS.Timeout;
}

interface PersistedRoom {
  code: string;
  host: string;
  theme: string;
  round: number;
  rounds: number;
  slots?: number;
  aliases?: string[];
  phase: Phase;
  items: string[];
  pool: string[];
  idx: number;
  bid: number;
  lead: number;
  turn: number;
  pass: number[];
  sold: View['sold'];
  rv: number;
  votes: number[] | null;
  gain: number[] | null;
  updatedAt: number;
  ps: Array<{ id: string; name: string; money: number; slots: Pick[]; pts: number; vote: number; dropped?: boolean }>;
}

export interface ServerOptions {
  port?: number;
  lobbyGraceMs?: number;
  gameGraceMs?: number;
  roomIdleMs?: number;
  lotSoldDelayMs?: number;
  storeFile?: string | null;
}

const DEFAULT_SLOTS = 7;
const uid = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
const shuffle = <T,>(a: T[]) => a.map(x => [Math.random(), x] as const).sort((a, b) => a[0] - b[0]).map(x => x[1]);
const slotsOf = (r: { slots?: number }) => (r.slots === 4 ? 4 : DEFAULT_SLOTS);
const budgetOf = (r: { slots?: number }) => (slotsOf(r) === 7 ? 40 : 20);
const left = (r: Room, p: P) => slotsOf(r) - p.slots.length;
const cap = (r: Room, p: P) => p.money - (left(r, p) - 1); // keep $1 for every other empty slot

const PUB_DIR = path.resolve(__dirname, '..', 'public');
const { loadManifest, buildThemes, lookupPhoto, IMAGE_EXTS } = require('../lib/images') as {
  loadManifest: () => { byName: Record<string, string>; byFolder: Record<string, Array<{ name: string; url: string }>> };
  buildThemes: (m?: any) => Record<string, string[]>;
  lookupPhoto: (m: any, name: string, theme?: string) => string;
  IMAGE_EXTS: Set<string>;
};
const LIVE_MANIFEST = loadManifest();
const LIVE_THEMES = buildThemes(LIVE_MANIFEST);
const TYPES: Record<string, string> = {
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
  '.json': 'application/json; charset=utf-8',
};

export function createAuctionServer(opts: ServerOptions = {}) {
  const port = opts.port ?? (Number(process.env.PORT) || 3000);
  const lobbyGraceMs = opts.lobbyGraceMs ?? 25_000;
  const gameGraceMs = opts.gameGraceMs ?? 10_000;
  const roomIdleMs = opts.roomIdleMs ?? 5 * 60_000;
  const lotSoldDelayMs = opts.lotSoldDelayMs ?? 4_000;
  const storeFile =
    opts.storeFile !== undefined
      ? opts.storeFile
      : process.env.AUCTION_STORE === 'none' || port === 0
        ? null
        : process.env.AUCTION_STORE || path.join(os.tmpdir(), `auction-draft-rooms-${port}.json`);

  const rooms = new Map<string, Room>();

  function saveRooms() {
    if (!storeFile) return;
    try {
      const payload: { version: number; rooms: PersistedRoom[] } = {
        version: 1,
        rooms: [...rooms.values()].map(r => ({
          code: r.code,
          host: r.host,
          theme: r.theme,
          round: r.round,
          rounds: r.rounds,
          slots: slotsOf(r),
          aliases: r.aliases,
          phase: r.phase,
          items: r.items,
          pool: r.pool,
          idx: r.idx,
          bid: r.bid,
          lead: r.lead,
          turn: r.turn,
          pass: r.pass,
          sold: r.sold,
          rv: r.rv,
          votes: r.votes,
          gain: r.gain,
          updatedAt: r.updatedAt,
          ps: r.ps.map(({ id, name, money, slots, pts, vote, dropped }) => ({
            id, name, money, slots, pts, vote, dropped,
          })),
        })),
      };
      const tmp = `${storeFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload));
      fs.renameSync(tmp, storeFile);
    } catch {
      // Ignore non-fatal persistence errors
    }
  }

  function clearDropTimer(p: P) {
    if (p.dropTimer) {
      clearTimeout(p.dropTimer);
      p.dropTimer = undefined;
    }
  }

  function clearIdleTimer(r: Room) {
    if (r.idleTimer) {
      clearTimeout(r.idleTimer);
      r.idleTimer = undefined;
    }
  }

  function deleteRoom(r: Room) {
    if (r.timer) {
      clearTimeout(r.timer);
      r.timer = undefined;
    }
    clearIdleTimer(r);
    for (const p of r.ps) clearDropTimer(p);
    rooms.delete(r.code);
    saveRooms();
  }

  function scheduleIdleCleanup(r: Room) {
    clearIdleTimer(r);
    if (r.ps.some(x => x.on)) return;
    r.idleTimer = setTimeout(() => {
      if (!r.ps.some(x => x.on)) deleteRoom(r);
    }, roomIdleMs);
  }

  function loadRooms() {
    if (!storeFile) return;
    try {
      if (!fs.existsSync(storeFile)) return;
      const raw = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
      if (raw?.version !== 1 || !Array.isArray(raw.rooms)) return;
      const cutoff = Date.now() - 30 * 60_000;
      for (const sr of raw.rooms as PersistedRoom[]) {
        if (!sr?.code || !Array.isArray(sr.ps) || !sr.ps.length || sr.updatedAt < cutoff) continue;
        if (!THEMES[sr.theme]) continue;
        const r: Room = {
          code: sr.code,
          host: sr.host,
          theme: sr.theme,
          round: sr.round,
          rounds: sr.rounds,
          slots: sr.slots === 4 ? 4 : DEFAULT_SLOTS,
          aliases: Array.isArray(sr.aliases) ? sr.aliases : [],
          phase: sr.phase,
          items: sr.items,
          pool: sr.pool,
          idx: sr.idx,
          bid: sr.bid,
          lead: sr.lead,
          turn: sr.turn,
          pass: sr.pass,
          sold: sr.sold,
          rv: sr.rv,
          votes: sr.votes,
          gain: sr.gain,
          updatedAt: sr.updatedAt,
          ps: sr.ps.map(sp => ({
            id: sp.id,
            name: sp.name,
            money: sp.money,
            slots: sp.slots,
            pts: sp.pts,
            vote: sp.vote,
            dropped: sp.dropped,
            on: false,
          })),
        };
        rooms.set(r.code, r);
        scheduleIdleCleanup(r);
      }
    } catch {
      // Ignore corrupt store file
    }
  }

  function view(r: Room, p: P): View {
    const i = r.ps.indexOf(p);
    const showVotes = r.phase === 'results' || r.phase === 'final';
    const hideNames = r.phase === 'auction';
    return {
      pid: p.id,
      code: r.code,
      phase: r.phase,
      you: i,
      host: r.ps.findIndex(x => x.id === r.host),
      theme: r.theme,
      themes: Object.keys(LIVE_THEMES),
      round: r.round,
      rounds: r.rounds,
      slots: slotsOf(r),
      lot: r.phase === 'auction' ? { n: r.idx + 1, of: r.items.length, name: r.items[r.idx] } : null,
      bid: r.bid,
      lead: r.lead,
      turn: r.turn,
      cap: cap(r, p),
      sold: r.sold,
      rv: r.rv,
      players: r.ps.map((x, k) => ({
        name: hideNames && k !== i ? ((r.aliases && r.aliases[k]) || `Bidder ${k + 1}`) : x.name,
        money: x.money,
        slots: x.slots,
        pts: x.pts,
        on: x.on,
        reconnecting: !x.on && Boolean(x.dropTimer),
        voted: x.vote >= 0,
        passed: r.pass.includes(k),
      })),
      myVote: p.vote,
      votes: showVotes ? r.votes : null,
      gain: showVotes ? r.gain : null,
    };
  }

  function send(r: Room) {
    r.updatedAt = Date.now();
    for (const p of r.ps) {
      if (p.ws?.readyState === WebSocket.OPEN) {
        p.ws.send(JSON.stringify(view(r, p)));
      }
    }
    saveRooms();
  }

  function can(r: Room, i: number) {
    const p = r.ps[i];
    return left(r, p) > 0 && !r.pass.includes(i) && cap(r, p) > r.bid && i !== r.lead;
  }

  function step(r: Room): void {
    const n = r.ps.length;
    for (let k = 1; k <= n; k++) {
      const t = (r.turn + k) % n;
      if (!can(r, t)) continue;
      r.turn = t;
      const p = r.ps[t];
      // Wait for players within their reconnect grace window; auto-pass settled offline players
      if (!p.on && !p.dropTimer) {
        r.pass.push(t);
        return step(r);
      }
      return send(r);
    }
    closeLot(r);
  }

  function closeLot(r: Room) {
    r.turn = -1;
    if (r.lead >= 0) {
      const p = r.ps[r.lead];
      p.money -= r.bid;
      p.slots.push({ t: r.items[r.idx], p: r.bid });
      r.sold = { w: r.lead, price: r.bid };
    } else {
      r.pool.push(r.items[r.idx]);
      r.sold = { w: -1, price: 0 };
    }
    if (r.timer) {
      clearTimeout(r.timer);
      r.timer = undefined;
    }
    send(r);
    if (r.ps.some(x => x.on)) {
      r.timer = setTimeout(() => nextLot(r), lotSoldDelayMs);
    }
  }

  function nextLot(r: Room) {
    if (r.timer) {
      clearTimeout(r.timer);
      r.timer = undefined;
    }
    r.idx++;
    if (r.ps.every(p => !left(r, p)) || r.idx >= r.items.length) return finish(r);
    Object.assign(r, {
      bid: 0,
      lead: -1,
      pass: [],
      sold: null,
      turn: (r.idx + r.ps.length - 1) % r.ps.length,
    });
    step(r);
  }

  function finish(r: Room) {
    const pool = shuffle([...r.pool, ...r.items.slice(r.idx)]);
    for (const p of r.ps) {
      while (left(r, p) > 0 && pool.length) p.slots.push({ t: pool.pop()!, p: 0 });
    }
    Object.assign(r, { phase: 'vote', rv: 0, sold: null, turn: -1 });
    send(r);
  }

  function begin(r: Room) {
    const startMoney = budgetOf(r);
    const aliases = shuffle(r.ps.map((_, idx) => `Bidder ${idx + 1}`));
    r.ps.forEach(p => {
      p.money = startMoney;
      p.slots = [];
      p.vote = -1;
    });
    const list = LIVE_THEMES[r.theme] || THEMES[r.theme] || Object.values(LIVE_THEMES)[0];
    Object.assign(r, {
      aliases,
      items: shuffle(list),
      pool: [],
      idx: -1,
      phase: 'auction',
      votes: null,
      gain: null,
    });
    nextLot(r);
  }

  function tally(r: Room) {
    const v = r.ps.map(() => 0);
    r.ps.forEach(p => {
      if (p.vote >= 0) v[p.vote]++;
    });
    const top = Math.max(...v);
    const second = Math.max(0, ...v.filter(x => x < top));
    r.gain = v.map(x => (top === 0 ? 0 : x === top ? 3 : x === second && second > 0 ? 1 : 0));
    r.ps.forEach((p, i) => (p.pts += r.gain![i]));
    r.votes = v;
    r.phase = 'results';
    send(r);
  }

  const allVoted = (r: Room) => r.ps.every(p => (!p.on && !p.dropTimer) || p.vote >= 0);

  function uniqueName(r: Room, raw: unknown): string {
    const base = String(raw || '').trim().slice(0, 14) || 'Player';
    if (!r.ps.some(x => x.name.toLowerCase() === base.toLowerCase())) return base;
    for (let n = 2; n <= 99; n++) {
      const suffix = ` ${n}`;
      const candidate = base.slice(0, 14 - suffix.length).trimEnd() + suffix;
      if (!r.ps.some(x => x.name.toLowerCase() === candidate.toLowerCase())) return candidate;
    }
    return base;
  }

  function startDropTimer(r: Room, p: P) {
    clearDropTimer(p);
    const graceMs = r.phase === 'lobby' ? lobbyGraceMs : gameGraceMs;
    p.dropTimer = setTimeout(() => {
      p.dropTimer = undefined;
      if (!p.on) finalizeDrop(r, p);
    }, graceMs);
  }

  function finalizeDrop(r: Room, p: P) {
    if (!rooms.has(r.code) || !r.ps.includes(p) || p.on) return;
    const idx = r.ps.indexOf(p);
    const online = r.ps.filter(x => x.on);
    if (!online.length) {
      // Keep seats intact while entire room is empty; idleTimer will clean up if nobody returns
      return;
    }
    p.dropped = true;
    if (r.phase === 'lobby') {
      r.ps.splice(idx, 1);
      if (r.host === p.id) r.host = online[0].id;
      send(r);
      return;
    }
    if (r.host === p.id) r.host = online[0].id;
    if (r.phase === 'auction' && !r.sold && r.turn === idx) {
      if (!r.pass.includes(idx)) r.pass.push(idx);
      return step(r);
    }
    if (r.phase === 'vote' && allVoted(r)) {
      return tally(r);
    }
    send(r);
  }

  function disconnect(r: Room, p: P) {
    p.on = false;
    p.ws = undefined;
    startDropTimer(r, p);
    if (!r.ps.some(x => x.on)) {
      if (r.phase === 'auction' && r.sold && r.timer) {
        clearTimeout(r.timer);
        r.timer = undefined;
      }
      scheduleIdleCleanup(r);
    }
    send(r);
  }

  function explicitLeave(r: Room, p: P) {
    clearDropTimer(p);
    p.on = false;
    p.dropped = true;
    p.ws = undefined;
    const idx = r.ps.indexOf(p);
    if (idx < 0) return;
    if (r.phase === 'lobby') {
      r.ps.splice(idx, 1);
      if (!r.ps.length) {
        deleteRoom(r);
        return;
      }
      const online = r.ps.filter(x => x.on);
      if (r.host === p.id) r.host = (online[0] || r.ps[0]).id;
      if (!online.length) scheduleIdleCleanup(r);
      send(r);
      return;
    }
    const online = r.ps.filter(x => x.on);
    if (!online.length) {
      if (r.phase === 'auction' && r.sold && r.timer) {
        clearTimeout(r.timer);
        r.timer = undefined;
      }
      scheduleIdleCleanup(r);
      send(r);
      return;
    }
    if (r.host === p.id) r.host = online[0].id;
    if (r.phase === 'auction' && !r.sold && r.turn === idx) {
      if (!r.pass.includes(idx)) r.pass.push(idx);
      return step(r);
    }
    if (r.phase === 'vote' && allVoted(r)) {
      return tally(r);
    }
    send(r);
  }

  function act(r: Room, p: P, m: any, err: (e: string, fatal?: boolean, reason?: string) => void) {
    const i = r.ps.indexOf(p);
    if (i < 0) return;
    const host = r.host === p.id;
    const auction = r.phase === 'auction' && !r.sold;
    switch (m.t) {
      case 'theme':
        if (host && r.phase === 'lobby' && (LIVE_THEMES[m.v] || THEMES[m.v])) r.theme = m.v;
        break;
      case 'rounds':
        if (host && r.phase === 'lobby' && [1, 3, 5].includes(m.v)) r.rounds = m.v;
        break;
      case 'slots':
        if (host && r.phase === 'lobby' && (m.v === 4 || m.v === 7)) {
          r.slots = m.v;
          const startMoney = budgetOf(r);
          r.ps.forEach(x => {
            x.money = startMoney;
          });
        }
        break;
      case 'kick': {
        if (!host || r.phase !== 'lobby') return;
        const targetIdx = Number(m.v);
        const target = r.ps[targetIdx];
        if (!target || target.id === p.id) return;
        clearDropTimer(target);
        const targetWs = target.ws;
        target.ws = undefined;
        target.on = false;
        target.dropped = true;
        r.ps.splice(targetIdx, 1);
        if (targetWs?.readyState === WebSocket.OPEN) {
          targetWs.send(JSON.stringify({ err: 'You were removed from the lobby.', fatal: true, reason: 'kicked' }));
        }
        break;
      }
      case 'start': {
        if (!host || r.phase !== 'lobby') return;
        if (r.ps.some(x => !x.on)) return err('Wait for disconnected players to reconnect, or remove them.');
        if (r.ps.length < 3) return err('You need at least 3 players to start.');
        const list = LIVE_THEMES[r.theme] || THEMES[r.theme] || Object.values(LIVE_THEMES)[0];
        const slots = slotsOf(r);
        if (list.length < r.ps.length * slots) {
          return err(`${r.theme} has ${list.length} items — choose Football players or Mixed collection, or switch to 4 picks for ${r.ps.length} players.`);
        }
        r.round = 1;
        r.ps.forEach(x => (x.pts = 0));
        return begin(r);
      }
      case 'bid': {
        if (!auction || r.turn !== i) return;
        const a = Math.floor(Number(m.v));
        if (!Number.isFinite(a) || !(a > r.bid && a <= cap(r, p))) return err('That bid is not allowed.');
        r.bid = a;
        r.lead = i;
        return step(r);
      }
      case 'pass':
        if (auction && r.turn === i) {
          if (!r.pass.includes(i)) r.pass.push(i);
          return step(r);
        }
        break;
      case 'skip':
        if (host && auction && r.turn >= 0) {
          if (!r.pass.includes(r.turn)) r.pass.push(r.turn);
          return step(r);
        }
        break;
      case 'next':
        if (!host) return;
        if (r.phase === 'auction' && r.sold) {
          if (r.timer) {
            clearTimeout(r.timer);
            r.timer = undefined;
          }
          return nextLot(r);
        }
        if (r.phase === 'reveal') {
          r.phase = 'vote';
        } else if (r.phase === 'results') {
          if (r.round < r.rounds) {
            r.round++;
            return begin(r);
          }
          r.phase = 'final';
        }
        break;
      case 'vote':
        if (r.phase !== 'vote' || !Number.isInteger(m.v) || m.v === i || !r.ps[m.v]) return;
        p.vote = m.v;
        if (allVoted(r)) return tally(r);
        break;
      case 'again':
        if (host && r.phase === 'final') {
          r.ps = r.ps.filter(x => x.on || Boolean(x.dropTimer));
          r.phase = 'lobby';
          r.round = 1;
          r.ps.forEach(x => {
            x.pts = 0;
            x.money = budgetOf(r);
            x.slots = [];
            x.vote = -1;
          });
        }
        break;
    }
    send(r);
  }

  const server = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://localhost');
    if (u.pathname === '/api/room') {
      const code = (u.searchParams.get('code') || '').trim().toUpperCase();
      const r = rooms.get(code);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      if (!r) {
        return res.end(JSON.stringify({ ok: false, reason: 'not-found' }));
      }
      const hostPlayer = r.ps.find(x => x.id === r.host) || r.ps[0];
      return res.end(
        JSON.stringify({
          ok: true,
          code: r.code,
          phase: r.phase,
          players: r.ps.length,
          max: 8,
          host: hostPlayer?.name || 'Host',
          theme: r.theme,
        }),
      );
    }

    if (u.pathname === '/api/images') {
      const manifest = loadManifest();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(JSON.stringify({ byName: manifest.byName, byFolder: manifest.byFolder, themes: buildThemes(manifest) }));
    }

    const rel = u.pathname === '/' ? 'index.html' : u.pathname.replace(/^\/+/, '');
    const full = path.resolve(PUB_DIR, rel);
    if (!full.startsWith(PUB_DIR + path.sep) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404);
      return res.end('Not found');
    }
    const ext = path.extname(full).toLowerCase();
    fs.readFile(full, (err, data) => {
      if (err) {
        res.writeHead(500);
        return res.end('Asset unavailable');
      }
      res.writeHead(200, {
        'Content-Type': TYPES[ext] || 'application/octet-stream',
        'Cache-Control': IMAGE_EXTS.has(ext) ? 'public, max-age=86400, stale-while-revalidate=604800' : 'no-cache',
      });
      res.end(data);
    });
  });

  const wss = new WebSocketServer({ server });
  wss.on('connection', ws => {
    let room: Room | undefined;
    let me: P | undefined;
    const err = (e: string, fatal = false, reason?: string) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ err: e, fatal, reason }));
      }
    };

    ws.on('message', raw => {
      let m: any;
      try {
        m = JSON.parse(String(raw));
      } catch {
        return;
      }

      if (m.t === 'leave') {
        if (room && me) {
          const r = room;
          const p = me;
          room = undefined;
          me = undefined;
          explicitLeave(r, p);
        }
        return;
      }

      if (m.t === 'create' || m.t === 'join' || m.t === 'rejoin') {
        if (room && me) {
          explicitLeave(room, me);
          room = undefined;
          me = undefined;
        }
        if (m.t === 'create') {
          let code = '';
          do {
            code = Array.from({ length: 4 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ'[Math.floor(Math.random() * 23)]).join('');
          } while (rooms.has(code));
          const name = String(m.name || '').trim().slice(0, 14) || 'Player';
          me = { id: uid(), name, money: 40, slots: [], pts: 0, on: true, vote: -1, ws };
          room = {
            code,
            ps: [me],
            host: me.id,
            theme: Object.keys(THEMES)[0],
            round: 1,
            rounds: 3,
            slots: DEFAULT_SLOTS,
            aliases: [],
            phase: 'lobby',
            items: [],
            pool: [],
            idx: 0,
            bid: 0,
            lead: -1,
            turn: -1,
            pass: [],
            sold: null,
            rv: 0,
            votes: null,
            gain: null,
            updatedAt: Date.now(),
          };
          rooms.set(code, room);
          return send(room);
        }

        const code = String(m.code || '').trim().toUpperCase();
        const r = rooms.get(code);
        if (!r) return err('Party not found. Check the code.', true, 'no-room');

        if (m.t === 'rejoin') {
          const p = r.ps.find(x => x.id === m.pid);
          if (!p) return err('Your seat is no longer in this party.', true, 'no-seat');
          const wasEmpty = !r.ps.some(x => x.on);
          clearDropTimer(p);
          clearIdleTimer(r);
          const oldWs = p.ws;
          p.ws = ws;
          p.on = true;
          p.dropped = false;
          me = p;
          room = r;
          if (oldWs && oldWs !== ws && oldWs.readyState <= WebSocket.OPEN) {
            try {
              oldWs.close(4000, 'Replaced by reconnecting session');
            } catch {
              // ignore
            }
          }
          if (wasEmpty) {
            for (const other of r.ps) {
              if (!other.on && !other.dropped && !other.dropTimer) {
                startDropTimer(r, other);
              }
            }
          }
          if (r.phase === 'auction' && r.sold && !r.timer) {
            r.timer = setTimeout(() => nextLot(r), Math.min(2000, lotSoldDelayMs));
          }
          return send(r);
        }

        if (r.phase !== 'lobby') return err('That game has already started.', false, 'started');
        if (r.ps.length >= 8) return err('That party is full (8/8 players).', false, 'full');
        clearIdleTimer(r);
        const name = uniqueName(r, m.name);
        me = { id: uid(), name, money: budgetOf(r), slots: [], pts: 0, on: true, vote: -1, ws };
        r.ps.push(me);
        room = r;
        return send(r);
      }

      if (room && me) act(room, me, m, err);
    });

    ws.on('close', () => {
      if (room && me && me.ws === ws) disconnect(room, me);
    });
  });

  loadRooms();

  return {
    server,
    wss,
    rooms,
    closeAll: () =>
      new Promise<void>(resolve => {
        for (const r of rooms.values()) {
          if (r.timer) clearTimeout(r.timer);
          if (r.idleTimer) clearTimeout(r.idleTimer);
          for (const p of r.ps) clearDropTimer(p);
        }
        wss.close(() => server.close(() => resolve()));
      }),
  };
}

const isEntrypoint = (() => {
  if (process.env.AUCTION_NO_AUTOSTART === '1' || !process.argv[1]) return false;
  try {
    const entry = fs.realpathSync(path.resolve(process.argv[1]));
    const self = typeof __filename === 'string' ? fs.realpathSync(__filename) : '';
    if (self) return entry === self;
  } catch {
    // ignore
  }
  return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
})();

if (isEntrypoint) {
  const port = Number(process.env.PORT) || 3000;
  const app = createAuctionServer({ port });
  app.server.listen(port, () => console.log(`Auction Draft running at http://localhost:${port}`));
}
