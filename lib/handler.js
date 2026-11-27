// Shared handler behind /api/game and /api/room (see api/*.js). Follows the
// big-fat-lie / zingerbread pattern: handle(method, query, body) resolves to
// [status, json]. Clients poll GET /api/game?code&pid about once a second;
// that poll is the heartbeat (it refreshes the player's lastSeen) and it
// drives every lazy deadline in lib/game.js via step().
'use strict';

const { store } = require('./store');
const G = require('./game');

const clean = c => String(c || '').trim().toUpperCase();
const noRoom = () => [200, { err: 'Party not found. Check the code.', fatal: true, reason: 'no-room' }];
const noSeat = () => [200, { err: 'Your seat is no longer in this party.', fatal: true, reason: 'no-seat' }];
const kicked = () => [200, { err: 'You were removed from the lobby.', fatal: true, reason: 'kicked' }];

function roomInfo(r) {
  if (!r) return [200, { ok: false, reason: 'not-found' }];
  const hostPlayer = r.ps.find(x => x.id === r.host) || r.ps[0];
  return [200, {
    ok: true,
    code: r.code,
    phase: r.phase,
    players: r.ps.length,
    max: 8,
    host: hostPlayer ? hostPlayer.name : 'Host',
    theme: r.theme,
  }];
}

async function handle(method, query, body) {
  const now = Date.now();
  try {
    if (typeof body === 'string') { try { body = JSON.parse(body || '{}'); } catch { body = {}; } }
    query = query || {};

    if (method === 'GET') {
      const code = clean(query.code);
      const pid = query.pid ? String(query.pid) : '';
      // No pid: the room-info lookup the client's invite screen uses.
      if (!pid) {
        if (!code) return [200, { ok: false, reason: 'not-found' }];
        return roomInfo(await store.getRoom(code));
      }
      if (!code) return noRoom();
      return await store.withLock(code, async () => {
        const r = await store.getRoom(code);
        if (!r) return noRoom();
        if (r.kicked && r.kicked[pid]) return kicked();
        const p = r.ps.find(x => x.id === pid);
        if (!p) return noSeat();
        // Heartbeat + rejoin: polling revives the seat (the original
        // WebSocket rejoin cleared dropped the same way).
        p.lastSeen = now;
        p.dropped = false;
        G.step(r, now);
        const me = r.ps.find(x => x.id === pid);
        if (!me) { await store.saveRoom(r); return noSeat(); }
        await store.saveRoom(r);
        return [200, G.view(r, me, now)];
      });
    }

    const b = body || {};

    if (b.a === 'create') {
      const name = String(b.name || '').trim().slice(0, 14) || 'Player';
      for (let attempt = 0; attempt < 10; attempt++) {
        const r = G.newRoom(G.newCode(), now);
        const p = G.newPlayer(name, now);
        r.ps.push(p);
        r.host = p.id;
        if (await store.createRoom(r)) return [200, G.view(r, p, now)];
      }
      return [200, { err: 'Could not create a room. Try again.' }];
    }

    const code = clean(b.code);
    if (!code) return noRoom();

    return await store.withLock(code, async () => {
      const r = await store.getRoom(code);
      if (!r) return noRoom();
      r.kicked = r.kicked || {};

      if (b.a === 'join') {
        G.step(r, now);
        if (r.phase !== 'lobby') { await store.saveRoom(r); return [200, { err: 'That game has already started.', reason: 'started' }]; }
        if (r.ps.length >= 8) { await store.saveRoom(r); return [200, { err: 'That party is full (8/8 players).', reason: 'full' }]; }
        const p = G.newPlayer(G.uniqueName(r, b.name), now);
        r.ps.push(p);
        await store.saveRoom(r);
        return [200, G.view(r, p, now)];
      }

      const pid = b.pid ? String(b.pid) : '';
      if (r.kicked[pid]) return kicked();
      const p = r.ps.find(x => x.id === pid);
      if (!p) return noSeat();

      if (b.a === 'rejoin') {
        p.lastSeen = now;
        p.dropped = false;
        G.step(r, now);
        const me = r.ps.find(x => x.id === pid);
        if (!me) { await store.saveRoom(r); return noSeat(); }
        await store.saveRoom(r);
        return [200, G.view(r, me, now)];
      }

      if (b.a === 'leave') {
        p.lastSeen = now;
        const signal = G.explicitLeave(r, p, now);
        if (signal === 'delete') { await store.deleteRoom(code); return [200, { ok: true }]; }
        await store.saveRoom(r);
        return [200, { ok: true }];
      }

      if (b.a === 'act') {
        p.lastSeen = now;
        G.step(r, now);
        const me = r.ps.find(x => x.id === pid);
        if (!me) { await store.saveRoom(r); return noSeat(); }
        const err = G.act(r, me, { t: b.t, v: b.v }, now);
        if (err) { await store.saveRoom(r); return [200, { err }]; }
        G.step(r, now);
        const after = r.ps.find(x => x.id === pid);
        await store.saveRoom(r);
        if (!after) return [200, { ok: true }];
        return [200, G.view(r, after, now)];
      }

      return [200, { err: 'Unknown action.' }];
    });
  } catch (e) {
    return [500, { err: 'Server error. Try again.' }];
  }
}

module.exports = { handle };
