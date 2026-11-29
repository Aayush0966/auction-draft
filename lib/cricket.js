// Shared Cricket helpers (ratings, popularity ordering, auction rounds).
// Mirrors lib/football.js, minus formations: cricket has no fixed pitch shape.
'use strict';

const catalog = require('../shared/catalog.json');

const CRICKET_THEME = 'Cricket players';
const XI_SIZE = 11;
const BENCH_SIZE = 3;
const CRICKET_SQUAD_SIZE = XI_SIZE + BENCH_SIZE;
const RATINGS = catalog.cricketRatings || {};
// Auction rounds, in the order they are played: icons, today's
// superstars, then everyone else ("squad" has an empty list on purpose).
const STAGES = catalog.cricketStages || [];

const isCricket = theme => theme === CRICKET_THEME;

function roleGroup(pos) {
  if (pos === 'WK') return 'WK';
  if (pos === 'AR') return 'AR';
  if (pos === 'BOWL') return 'BOWL';
  return 'BAT';
}

function playerMeta(name) {
  const m = RATINGS[name];
  if (m) return { pos: m.pos, ovr: m.ovr, tier: m.tier || 2, group: roleGroup(m.pos) };
  return { pos: 'BAT', ovr: 84, tier: 3, group: 'BAT' };
}

function orderedCricketList(list, shuffleFn) {
  const t1 = [];
  const t2 = [];
  const t3 = [];
  for (const name of list) {
    const tier = playerMeta(name).tier;
    if (tier === 1) t1.push(name);
    else if (tier === 2) t2.push(name);
    else t3.push(name);
  }
  return [...shuffleFn(t1), ...shuffleFn(t2), ...shuffleFn(t3)];
}

const stageKeyOf = name => {
  const hit = STAGES.find(st => (st.players || []).includes(name));
  return hit ? hit.key : (STAGES[STAGES.length - 1] || {}).key;
};

/**
 * Split the cricket list into auction rounds (icons, superstars, squad
 * players), shuffled inside each round. Returns the flat lot order plus
 * each round's [from, to) range in that order. Rounds with no players drop out.
 */
function cricketAuctionRounds(list, shuffleFn) {
  const items = [];
  const stages = [];
  for (const st of STAGES) {
    const inStage = list.filter(name => stageKeyOf(name) === st.key);
    if (!inStage.length) continue;
    stages.push({ key: st.key, name: st.name, blurb: st.blurb || '', from: items.length, to: items.length + inStage.length });
    items.push(...shuffleFn(inStage));
  }
  return { items, stages };
}

module.exports = {
  CRICKET_THEME,
  XI_SIZE,
  BENCH_SIZE,
  CRICKET_SQUAD_SIZE,
  isCricket,
  roleGroup,
  playerMeta,
  orderedCricketList,
  cricketAuctionRounds,
};
