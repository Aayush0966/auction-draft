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

  // --- football XI + 3 bench ($120, popular first, pitch/bench swap & hidden opponent rosters) ---
  await act(host, 'theme', 'Football players');
  await act(host, 'rounds', 1);
  v = await get(host.code, host.pid);
  check('football auto-switches to 14-pick XI + Bench $120', v.theme === 'Football players' && v.slots === 14 && v.budget === 120 && v.players.every(p => p.money === 120), { slots: v.slots, budget: v.budget });
  v = await act(host, 'start');
  const catalogData = require('../shared/catalog.json');
  const legendNames = catalogData.footballStages.find(st => st.key === 'legends').players;
  check('football starts with a Legend & all 96 players in lot', v.phase === 'auction' && v.lot?.of === 96 && legendNames.includes(v.lot?.name) && v.players.every(p => p.pitch === undefined || v.players.indexOf(p) === v.you), { lot: v.lot });
  check(
    'football auction is split into Legends, Superstars, then Squad players rounds',
    JSON.stringify((v.auctionRounds || []).map(r => [r.name, r.pool.length])) === JSON.stringify([['Legends', 37], ['Superstars', 30], ['Squad players', 29]]) && v.auctionRound === 0,
    (v.auctionRounds || []).map(r => [r.name, r.pool.length]),
  );
  check('round 1 opens with its pool on show and no turn yet', v.roundIntro && v.roundIntro.round === 0 && v.turn === -1 && v.auctionRounds[0].pool.every(x => x.status !== 'sold'), v.roundIntro);
  for (const pl of players) await act(pl, 'bid', 3);
  v = await get(host.code, host.pid);
  check('nobody can bid while a round intro is showing', v.bid === 0 && v.lead === -1 && v.roundIntro, { bid: v.bid, lead: v.lead });
  v = await act(host, 'next');
  check('host can open bidding early', !v.roundIntro && v.turn >= 0, { intro: v.roundIntro, turn: v.turn });
  let testedFootballBenchAndSell = false;
  const introsSeen = new Set([0]);
  let checkedMinePool = false;
  for (let g = 0; g < 1100; g++) {
    v = await get(host.code, host.pid);
    if (v.phase !== 'auction') break;
    if (v.roundIntro) {
      introsSeen.add(v.roundIntro.round);
      await act(host, 'next');
      continue;
    }
    if (!checkedMinePool && v.players[v.you].slots.length) {
      const mine = v.auctionRounds.flatMap(r => r.pool).filter(x => x.mine);
      check('the pool marks lots you bought as yours (with price)', mine.length === v.players[v.you].slots.length && mine.every(x => x.status === 'sold' && x.price > 0), mine);
      checkedMinePool = true;
    }
    if (v.sold) {
      await act(host, 'next');
      continue;
    }
    const tp = players[v.turn];
    const tv = await get(tp.code, tp.pid);
    if (tv.phase !== 'auction' || tv.sold || tv.turn !== tv.you) continue;
    if (tv.bid === 0) await act(tp, 'bid', g < 4 ? 4 : 2);
    else await act(tp, 'pass');
    // Check bench swap + half-price sell back once Bob owns at least 1 player and is not holding the leading bid
    const checkOther = await get(bob.code, bob.pid);
    if (
      !testedFootballBenchAndSell &&
      checkOther.phase === 'auction' &&
      !checkOther.sold &&
      checkOther.lead !== checkOther.you &&
      checkOther.players[checkOther.you].slots.length >= 1
    ) {
      const me = checkOther.players[checkOther.you];
      const starterIdx = me.pitch.slice(0, 11).findIndex(x => x >= 0);
      await act(bob, 'formation', '4-2-3-1');
      if (starterIdx >= 0) await act(bob, 'swap', { a: starterIdx, b: 11 });
      const afterSwap = await get(bob.code, bob.pid);
      check('football can swap starter onto bench slot (11)', afterSwap.players[afterSwap.you].pitch[11] >= 0, afterSwap.players[afterSwap.you].pitch);
      const preMoney = afterSwap.players[afterSwap.you].money;
      const soldPrice = afterSwap.players[afterSwap.you].slots[0].p;
      const afterSell = await act(bob, 'sell', 0);
      check(
        'selling won pick refunds half price & opens slot cleanly',
        afterSell.players[afterSell.you].slots.length === me.slots.length - 1 &&
          afterSell.players[afterSell.you].money === preMoney + Math.floor(soldPrice / 2),
        { preMoney, soldPrice, newMoney: afterSell.players[afterSell.you].money },
      );
      testedFootballBenchAndSell = true;
    } else if (checkOther.phase === 'auction' && checkOther.players[checkOther.you].slots.length >= 1) {
      await act(bob, 'formation', '4-2-3-1');
      const myIdx = checkOther.players[checkOther.you].pitch.findIndex(x => x >= 0);
      if (myIdx >= 0) await act(bob, 'swap', { a: myIdx, b: myIdx === 11 ? 0 : 11 });
    }
  }
  v = await get(bob.code, bob.pid);
  check('football finished to vote with 14-slot XI+Bench squads & formation persisted', v.phase === 'vote' && v.players.every(p => p.slots.length === 14) && v.players[v.you].formation === '4-2-3-1', { phase: v.phase, formation: v.players[v.you].formation, counts: v.players.map(p => p.slots.length) });
  check('football vote exposes opponent full 14-slot XI + Bench for comparison', v.players.every(p => p.slots.every(s => !!s.t) && Array.isArray(p.pitch) && p.pitch.length === 14));
  check('the Superstars round opened with its own pool intro', introsSeen.has(1), [...introsSeen]);
  v = await act(bob, 'formation', '3-4-3');
  check('formation can still change during the vote', v.players[v.you].formation === '3-4-3', v.players[v.you].formation);
  {
    const F = require('../lib/football');
    const squad = ['Pelé', 'Paolo Maldini', 'Manuel Neuer', 'Xavi Hernández', 'Cafu'].map(t => ({ t, p: 1 }));
    const pitch = [0, 1, 2, 3, 4, -1, -1, -1, -1, -1, -1, -1, -1, -1];
    const seat = (form) => {
      const out = F.arrangeForFormation(pitch, squad, form);
      return Object.fromEntries(out.slice(0, 11).map((s, n) => [s, F.FORMATIONS[form][n].label]).filter(([s]) => s >= 0));
    };
    const a = seat('4-3-3');
    check('changing formation re-seats players in their natural spots', a[0] === 'ST' && a[2] === 'GK' && a[4] === 'RB' && /CB$/.test(a[1]) && /CM$/.test(a[3]), a);
    const b = seat('5-3-2');
    check('every new formation keeps the keeper in goal', b[2] === 'GK' && /ST$/.test(b[0]), b);
    check('all formations have 11 spots with exactly one keeper', F.FORMATION_NAMES.length === 8 && F.FORMATION_NAMES.every(f => F.FORMATIONS[f].length === 11 && F.FORMATIONS[f].filter(n => n.group === 'GK').length === 1));
  }
  for (let k = 0; k < players.length; k++) {
    const pv = await get(players[k].code, players[k].pid);
    await act(players[k], 'vote', (pv.you + 1) % players.length);
  }
  await act(host, 'next'); // results -> final
  v = await act(host, 'again');
  check('football play again -> lobby', v.phase === 'lobby' && v.players.length === 3, v.phase);

  // --- closed-tab disconnect grace & reconnect in Lobby and Auction ------------
  const G = require('../lib/game');
  const { handle } = require('../lib/handler');
  const recHost = (await handle('POST', {}, { a: 'create', name: 'RecHost' }))[1];
  const recGuest = (await handle('POST', {}, { a: 'join', code: recHost.code, name: 'RecGuest' }))[1];
  const recThird = (await handle('POST', {}, { a: 'join', code: recHost.code, name: 'RecThird' }))[1];
  const { store } = require('../lib/store');
  const recRoom = await store.getRoom(recHost.code);
  recRoom.ps[1].lastSeen = Date.now() - G.LOBBY_GRACE_MS - 10_000;
  G.step(recRoom, Date.now());
  await store.saveRoom(recRoom);
  check('lobby preserves closed-tab seat even after lobby grace expires', recRoom.ps.length === 3 && recRoom.ps.some(x => x.id === recGuest.pid), recRoom.ps.map(x => x.name));
  const recBackLobby = (await handle('POST', {}, { a: 'rejoin', code: recHost.code, pid: recGuest.pid }))[1];
  check('closed-tab guest reconnects straight into lobby', recBackLobby.phase === 'lobby' && recBackLobby.players[recBackLobby.you].on === true, recBackLobby.err || recBackLobby.phase);
  // Start game, sell while leading check + disconnect/reconnect mid-auction
  await handle('POST', {}, { a: 'act', code: recHost.code, pid: recHost.pid, t: 'start' });
  const preDisc = (await handle('GET', { code: recHost.code, pid: recGuest.pid }))[1];
  const turnP = [recHost, recGuest, recThird][preDisc.turn];
  await handle('POST', {}, { a: 'act', code: recHost.code, pid: turnP.pid, t: 'bid', v: 4 });
  for (let q = 0; q < 2; q++) {
    const sv = (await handle('GET', { code: recHost.code, pid: recHost.pid }))[1];
    if (sv.sold) break;
    await handle('POST', {}, { a: 'act', code: recHost.code, pid: [recHost, recGuest, recThird][sv.turn].pid, t: 'pass' });
  }
  await handle('POST', {}, { a: 'act', code: recHost.code, pid: recHost.pid, t: 'next' });
  const rMid = await store.getRoom(recHost.code);
  rMid.ps[2].lastSeen = Date.now() - G.GAME_GRACE_MS - 10_000;
  G.step(rMid, Date.now());
  await store.saveRoom(rMid);
  const recBackGame = (await handle('POST', {}, { a: 'rejoin', code: recHost.code, pid: recThird.pid }))[1];
  check('closed-tab player reconnects straight into live game after grace expires', recBackGame.phase === 'auction' && recBackGame.players[recBackGame.you].on === true, recBackGame.err || recBackGame.phase);
  // Verify reject selling when holding the leading bid on current lot
  const curTurnV = (await handle('GET', { code: recHost.code, pid: recHost.pid }))[1];
  const curLeadP = [recHost, recGuest, recThird][curTurnV.turn];
  await handle('POST', {}, { a: 'act', code: recHost.code, pid: curLeadP.pid, t: 'bid', v: 2 });
  const blockedSell = (await handle('POST', {}, { a: 'act', code: recHost.code, pid: curLeadP.pid, t: 'sell', v: 0 }))[1];
  check('sell rejected while holding active highest bid', typeof blockedSell.err === 'string' && blockedSell.err.includes('highest bid'), blockedSell);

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
