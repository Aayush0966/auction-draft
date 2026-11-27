// End-to-end HTTP test for the serverless port. Boots `node server.js`
// (in-memory store) on a scratch port, plays a full game over /api/game,
// and checks phases, scoring and error messages along the way.
// Run with: npm test
'use strict';

const { spawn } = require('child_process');
const path = require('path');

const PORT = process.env.PORT || 3217;
const B = `http://localhost:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

let failures = 0;
function check(label, cond, extra) {
  if (cond) console.log('ok   -', label);
  else { failures++; console.log('FAIL -', label, extra !== undefined ? JSON.stringify(extra) : ''); }
}

const post = async body => {
  const res = await fetch(`${B}/api/game`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.json();
};
const get = async (code, pid) => (await fetch(`${B}/api/game?code=${code}&pid=${pid}`)).json();
const info = async code => (await fetch(`${B}/api/room?code=${code}`)).json();
const act = async (p, t, v) => post({ a: 'act', code: p.code, pid: p.pid, t, v });

async function main() {
  const html = await (await fetch(`${B}/`)).text();
  check('index.html served', html.includes('Auction Draft'));

  // --- room setup -----------------------------------------------------------
  const badJoin = await post({ a: 'join', code: 'ZZZZ', name: 'Nobody' });
  check('join bad code error', badJoin.err === 'Party not found. Check the code.' && badJoin.reason === 'no-room', badJoin);
  check('room info for missing room', (await info('ZZZZ')).ok === false);

  const hostView = await post({ a: 'create', name: 'Alice' });
  check('create returns lobby view', hostView.phase === 'lobby' && !!hostView.pid && !!hostView.code, hostView);
  const host = { code: hostView.code, pid: hostView.pid };
  const bobView = await post({ a: 'join', code: host.code, name: 'Bob' });
  const carolView = await post({ a: 'join', code: host.code, name: 'Carol' });
  check('join returns views', bobView.phase === 'lobby' && carolView.phase === 'lobby', { bobView, carolView });
  const bob = { code: host.code, pid: bobView.pid };
  const carol = { code: host.code, pid: carolView.pid };

  const inf = await info(host.code);
  check('/api/room info', inf.ok === true && inf.players === 3 && inf.max === 8 && inf.host === 'Alice' && inf.phase === 'lobby', inf);

  const dupe = await post({ a: 'join', code: host.code, name: 'alice' });
  check('duplicate name gets unique suffix', dupe.players?.some(p => p.name.toLowerCase() === 'alice 2'), dupe);
  await post({ a: 'leave', code: host.code, pid: dupe.pid }); // back to 3 players

  await act(host, 'theme', 'Food menu');
  await act(host, 'rounds', 1);
  let v = await get(host.code, host.pid);
  check('host set theme/rounds and classic 4 picks $20', v.theme === 'Food menu' && v.rounds === 1 && v.slots === 4 && v.players.every(p => p.money === 20), { theme: v.theme, rounds: v.rounds, slots: v.slots });

  const earlyStart = await act(bob, 'start');
  check('non-host start is ignored', earlyStart.phase === 'lobby', earlyStart.phase);

  const imgs = await (await fetch(`${B}/api/images`)).json();
  check('/api/images lists all new themes', imgs?.themes?.Pokemon?.length >= 34 && imgs?.themes?.['Idaten Jump Bikes']?.length >= 34 && imgs?.themes?.['Doraemon Gadgets']?.length >= 34 && imgs?.themes?.['Cartoon characters']?.length >= 34 && imgs?.themes?.['Football players']?.length >= 66, Object.keys(imgs?.themes || {}));

  v = await act(host, 'start');
  check('host start -> auction with full lot pool & hidden bidder names', v.phase === 'auction' && !!v.lot && v.lot.of === imgs.themes['Food menu'].length && v.players.filter((_, idx) => idx !== v.you).every(p => p.name.startsWith('Bidder ')), { lot: v.lot, foodCount: imgs.themes['Food menu']?.length, names: v.players.map(p => p.name) });

  const lateJoin = await post({ a: 'join', code: host.code, name: 'Dave' });
  check('join after start error', lateJoin.err === 'That game has already started.', lateJoin);

  // --- auction --------------------------------------------------------------
  const players = [host, bob, carol];
  // Verify early pass before turn comes works on non-leading player
  const earlyView = await get(host.code, host.pid);
  const earlyPassIdx = (earlyView.turn + 1) % players.length;
  const earlyPassRes = await act(players[earlyPassIdx], 'pass');
  check('player can pass early before their turn comes', earlyPassRes.phase === 'auction' && earlyPassRes.turn === earlyView.turn && earlyPassRes.players[earlyPassIdx].passed === true, { turnBefore: earlyView.turn, turnAfter: earlyPassRes.turn, passed: earlyPassRes.players[earlyPassIdx]?.passed });

  const bidLots = new Set();
  let capChecked = false;
  let guard = 0;
  while (guard++ < 600) {
    v = await get(host.code, host.pid);
    if (v.phase !== 'auction') break;
    if (v.sold) { await act(host, 'next'); continue; }
    const turnP = players[v.turn];
    if (!turnP) throw new Error('no player for turn ' + v.turn);
    const tv = await get(turnP.code, turnP.pid);
    if (tv.phase !== 'auction' || tv.sold || tv.turn !== tv.you) continue; // stale read; re-poll
    if (!capChecked) {
      const bad = await act(turnP, 'bid', tv.cap + 5);
      check('bid above cap rejected', bad.err === 'That bid is not allowed.', bad);
      capChecked = true;
    }
    if (tv.bid === 0 && !bidLots.has(tv.lot.n)) {
      bidLots.add(tv.lot.n);
      await act(turnP, 'bid', 1); // opening bid $1, everyone else passes
    } else {
      await act(turnP, 'pass');
    }
  }
  check('auction finished directly to vote', v.phase === 'vote', v.phase);
  check('cap enforcement was exercised', capChecked);
  check('everyone has 4 slots after leftovers fill', v.players.every(p => p.slots.length === 4), v.players.map(p => p.slots.length));
  const spent = v.players.reduce((s, p) => s + p.slots.reduce((a, x) => a + x.p, 0), 0);
  check('winning bids were paid from $20 budget', spent === bidLots.size && v.players.every(p => p.money === 20 - p.slots.reduce((a, x) => a + x.p, 0)), { spent, lots: bidLots.size });

  // --- vote -----------------------------------------------------------------

  const selfVote = await act(host, 'vote', hostView.you ?? 0);
  check('self-vote ignored', selfVote.phase === 'vote' && selfVote.myVote === -1, selfVote.myVote);

  // Cyclic votes: each player votes for the next, so everyone gets 1 vote.
  for (let k = 0; k < players.length; k++) {
    const pv = await get(players[k].code, players[k].pid);
    await act(players[k], 'vote', (pv.you + 1) % players.length);
  }
  v = await get(host.code, host.pid);
  check('all voted -> results', v.phase === 'results', v.phase);
  const totalVotes = Array.isArray(v.votes) ? v.votes.reduce((s, x) => s + x, 0) : 0;
  check('AI extra vote picks a valid best lineup (+1 vote)', v.aiVote >= 0 && v.aiVote < players.length && typeof v.aiReason === 'string' && v.aiReason.length > 0 && totalVotes === players.length + 1, { aiVote: v.aiVote, aiReason: v.aiReason, votes: v.votes });
  check('tally breaks cyclic tie with AI +1 vote & awards points cleanly', v.votes[v.aiVote] === 2 && v.gain[v.aiVote] === 3 && v.players[v.aiVote].pts === 3 && v.players.every((p, idx) => p.pts === v.gain[idx]), { votes: v.votes, gain: v.gain, pts: v.players.map(p => p.pts) });

  v = await act(host, 'next');
  check('results -> final (1 round)', v.phase === 'final', v.phase);

  v = await act(host, 'again');
  check('play again -> lobby', v.phase === 'lobby' && v.players.length === 3 && v.slots === 4, v.phase);

  await act(host, 'slots', 7);
  v = await get(host.code, host.pid);
  check('7-a-side option removed on non-football categories', v.slots === 4 && v.players.every(p => p.money === 20), v.slots);

  // --- football 11-a-side ($100, popular first, pitch swap & hidden opponent rosters) ---
  await act(host, 'theme', 'Football players');
  await act(host, 'rounds', 1);
  v = await get(host.code, host.pid);
  check('football auto-switches to 11-a-side $100', v.theme === 'Football players' && v.slots === 11 && v.budget === 100 && v.players.every(p => p.money === 100), { slots: v.slots, budget: v.budget });
  v = await act(host, 'start');
  const ratings = require('../shared/catalog.json').footballRatings;
  check('football starts with Tier-1 popular player & all 96 players in lot', v.phase === 'auction' && v.lot?.of === 96 && ratings[v.lot?.name]?.tier === 1 && v.players.every(p => p.pitch === undefined || v.players.indexOf(p) === v.you), { lot: v.lot });
  for (let g = 0; g < 900; g++) {
    v = await get(host.code, host.pid);
    if (v.phase !== 'auction') break;
    if (v.sold) {
      await act(host, 'next');
      continue;
    }
    const tp = players[v.turn];
    const tv = await get(tp.code, tp.pid);
    if (tv.phase !== 'auction' || tv.sold || tv.turn !== tv.you) continue;
    if (tv.bid === 0) await act(tp, 'bid', 2);
    else await act(tp, 'pass');
    // Check opponent slots hidden during football bidding once first win lands, plus test pitch swap/formation
    const checkOther = await get(bob.code, bob.pid);
    if (checkOther.phase === 'auction' && checkOther.players[checkOther.you].slots.length >= 1) {
      const myIdx = checkOther.players[checkOther.you].pitch.findIndex(x => x >= 0);
      const otherIdx = (myIdx + 1) % 11;
      await act(bob, 'formation', '4-2-3-1');
      await act(bob, 'swap', { a: myIdx, b: otherIdx });
    }
  }
  v = await get(bob.code, bob.pid);
  check('football finished to vote with 11-slot squads & formation persisted', v.phase === 'vote' && v.players.every(p => p.slots.length === 11) && v.players[v.you].formation === '4-2-3-1', { phase: v.phase, formation: v.players[v.you].formation, counts: v.players.map(p => p.slots.length) });
  check('football vote exposes opponent full XI for comparison', v.players.every(p => p.slots.every(s => !!s.t) && Array.isArray(p.pitch) && p.pitch.length === 11));
  for (let k = 0; k < players.length; k++) {
    const pv = await get(players[k].code, players[k].pid);
    await act(players[k], 'vote', (pv.you + 1) % players.length);
  }
  await act(host, 'next'); // results -> final
  v = await act(host, 'again');
  check('football play again -> lobby', v.phase === 'lobby' && v.players.length === 3, v.phase);

  // --- kick + leave -----------------------------------------------------------
  const carolIdx = v.players.findIndex(p => p.name === 'Carol');
  await act(host, 'kick', carolIdx);
  const carolAfter = await get(carol.code, carol.pid);
  check('kicked player discovers it on next poll', carolAfter.err === 'You were removed from the lobby.' && carolAfter.fatal === true && carolAfter.reason === 'kicked', carolAfter);

  await post({ a: 'leave', code: bob.code, pid: bob.pid });
  v = await get(host.code, host.pid);
  check('explicit leave removes lobby seat', v.players.length === 1 && v.players[0].name === 'Alice', v.players.map(p => p.name));

  await post({ a: 'leave', code: host.code, pid: host.pid });
  check('last leave deletes the room', (await info(host.code)).ok === false);

  console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL TESTS PASSED');
  process.exitCode = failures ? 1 : 0;
}

const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: 'pipe',
});
let serverLog = '';
server.stdout.on('data', d => { serverLog += d; });
server.stderr.on('data', d => { serverLog += d; });

(async () => {
  try {
    for (let i = 0; i < 50; i++) {
      try { const r = await fetch(`${B}/`); if (r.ok) break; } catch { /* not up yet */ }
      await sleep(100);
    }
    await main();
  } catch (e) {
    console.error('TEST CRASHED:', e);
    console.log('server log:', serverLog);
    process.exitCode = 1;
  } finally {
    server.kill();
  }
})();
