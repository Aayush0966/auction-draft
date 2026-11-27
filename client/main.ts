import type { View } from '../shared/types';
import {
  art,
  brand,
  closeDialog,
  esc,
  getThemeItems,
  hasPhoto,
  home,
  isRoomDialogOpen,
  itemDescription,
  mergeManifest,
  preloadImages,
  showDialog,
} from './presentation';

const $ = document.getElementById('app')!;
const toast = document.getElementById('toast')!;

interface SavedSession {
  code: string;
  pid: string;
}

let V: View | null = null;
let name = localStorage.getItem('ad-name') || '';
let amt = 1;
let key = '';
let pick = -1;
let lastPhase = '';
let tt = 0;
let pollTimer = 0;
let pollInFlight = false;
let isDisconnected = false;
let copyFeedback: 'link' | 'code' | '' = '';
let copyFeedbackTimer = 0;
let pendingSubmit: { t: string; name: string; code: string } | null = null;
let pendingSubmitTimer = 0;
let mutEpoch = 0;
let pendingBtn = '';
let lastRenderSig = '';
let lastLotKey = '';

function extractRoomCode(raw: string): string {
  const s = raw.trim();
  const match = s.match(/[?&](?:room|code)=([A-Za-z0-9]{4})\b/i);
  if (match) return match[1].toUpperCase();
  const clean = s.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return clean.length === 4 ? clean : s.toUpperCase().slice(0, 4);
}

function urlRoomCode(): string {
  const p = new URLSearchParams(location.search);
  const c = (p.get('room') || p.get('code') || '').trim().toUpperCase();
  return /^[A-Z0-9]{4}$/.test(c) ? c : '';
}

function inviteUrl(code: string): string {
  const u = new URL(location.href);
  u.search = '';
  u.hash = '';
  u.searchParams.set('room', code);
  return u.toString();
}

function syncRoomUrl(code: string) {
  const u = new URL(location.href);
  u.searchParams.delete('code');
  if (code) u.searchParams.set('room', code);
  else u.searchParams.delete('room');
  const next = u.pathname + u.search + u.hash;
  if (next !== location.pathname + location.search + location.hash) {
    history.replaceState(null, '', next);
  }
}

function getSavedSession(): SavedSession | null {
  try {
    const raw = sessionStorage.getItem('ad-s');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.code === 'string' && typeof parsed.pid === 'string') return parsed;
  } catch {
    // ignore corrupt storage
  }
  return null;
}

const initialUrlCode = urlRoomCode();
const initialSession = getSavedSession();
let pendingRejoin = Boolean(initialSession && (!initialUrlCode || initialUrlCode === initialSession.code));
let handledInitialInvite = false;

type OutMsg = { t: string; v?: unknown; name?: string; code?: string };

const send = (o: object, btnId = '') => {
  const msg = o as OutMsg;
  if (msg.t === 'create' || msg.t === 'join') void submitRoom(msg.t, msg.name || name, msg.code || '');
  else if (msg.t === 'leave') postLeave();
  else void postAct(msg.t, msg.v, btnId);
};

function say(t: string) {
  toast.textContent = t;
  toast.classList.add('on');
  clearTimeout(tt);
  tt = window.setTimeout(() => toast.classList.remove('on'), 3200);
}

async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to execCommand fallback
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

function handleCopy(kind: 'link' | 'code', text: string, okMsg: string, failMsg: string) {
  copyText(text).then(ok => {
    if (!ok) return say(failMsg);
    copyFeedback = kind;
    clearTimeout(copyFeedbackTimer);
    copyFeedbackTimer = window.setTimeout(() => {
      copyFeedback = '';
      draw();
    }, 2000);
    draw();
    say(okMsg);
  });
}

async function openInvite(code: string) {
  try {
    const res = await fetch(`./api/room?code=${encodeURIComponent(code)}`, { cache: 'no-store' });
    const info = await res.json();
    if (!info?.ok) {
      say(`Party ${code} wasn't found or has closed.`);
      syncRoomUrl('');
      return;
    }
    if (info.phase !== 'lobby') {
      say(`Party ${code} has already started.`);
      syncRoomUrl('');
      return;
    }
    if (info.players >= info.max) {
      say(`Party ${code} is full (${info.players}/${info.max} players).`);
      syncRoomUrl('');
      return;
    }
    showDialog('open-join', name, 0, {
      code,
      subtitle: `${info.host}'s party · ${info.players}/${info.max} players · ${info.theme}`,
    });
  } catch {
    showDialog('open-join', name, 0, { code });
  }
}

function clearPendingSubmit() {
  pendingSubmit = null;
  clearTimeout(pendingSubmitTimer);
  const btn = document.querySelector<HTMLButtonElement>(
    'dialog[open] form[data-room] button[type="submit"], dialog[open] form[data-room] button.primary',
  );
  if (btn) {
    btn.disabled = false;
    const form = btn.closest('form');
    if (form?.dataset.room === 'join') btn.textContent = 'Join room';
    else if (form?.dataset.room === 'create') btn.textContent = 'Create room';
  }
}

async function postJson(body: object): Promise<any> {
  const res = await fetch('./api/game', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  return res.json();
}

function handleError(m: any) {
  pendingRejoin = false;
  clearPendingSubmit();
  pendingBtn = '';
  const inForm = isRoomDialogOpen();
  const error = document.querySelector<HTMLElement>('dialog[open] .form-error');
  if (error) {
    error.hidden = false;
    error.textContent = m.err;
  } else {
    say(m.err);
  }
  if (m.fatal) {
    const failedCode = getSavedSession()?.code || urlRoomCode();
    sessionStorage.removeItem('ad-s');
    V = null;
    document.title = 'Auction Draft';
    stopPolling();
    if (inForm && m.reason === 'no-room') return;
    if (m.reason === 'no-seat' && failedCode) {
      draw(true);
      openInvite(failedCode);
      return;
    }
    syncRoomUrl('');
    draw(true);
  } else {
    draw();
  }
}

function handleView(m: any, fromMutation = false) {
  if (!fromMutation && V?.ver && typeof m.ver === 'number' && m.ver < V.ver) {
    return;
  }
  pendingRejoin = false;
  clearPendingSubmit();
  if (fromMutation) pendingBtn = '';
  if (isRoomDialogOpen()) closeDialog();
  V = m;
  if (fromMutation || m.phase !== 'vote' || pick < 0) {
    pick = typeof m.myVote === 'number' ? m.myVote : -1;
  }
  sessionStorage.setItem('ad-s', JSON.stringify({ code: m.code, pid: m.pid }));
  syncRoomUrl(m.code);
  document.title =
    m.phase === 'auction' && !m.sold && m.turn === m.you
      ? 'Your bid! · Auction Draft'
      : `Room ${m.code} · Auction Draft`;
  draw();
  startPolling();
}

function handleResponse(m: any, fromMutation = false) {
  if (!m || typeof m !== 'object') return;
  if (m.err) return handleError(m);
  if (typeof m.pid === 'string') handleView(m, fromMutation);
}

function notePollFailure() {
  if (!isDisconnected && (V || pendingRejoin)) {
    say('Connection lost. Reconnecting…');
  }
  isDisconnected = true;
}

async function poll() {
  if (pollInFlight) return;
  const s = getSavedSession();
  if (!s) {
    stopPolling();
    return;
  }
  pollInFlight = true;
  const epoch = mutEpoch;
  try {
    const res = await fetch(`./api/game?code=${encodeURIComponent(s.code)}&pid=${encodeURIComponent(s.pid)}`, {
      cache: 'no-store',
    });
    const m = await res.json();
    const wasDisconnected = isDisconnected;
    isDisconnected = false;
    // Discard stale non-fatal poll responses if a newer user click ran while this poll was in flight
    if (epoch !== mutEpoch && !m?.fatal) return;
    handleResponse(m, false);
    if (wasDisconnected && V) say('Reconnected.');
  } catch {
    notePollFailure();
  } finally {
    pollInFlight = false;
  }
}

function startPolling() {
  if (pollTimer) return;
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
  pollTimer = window.setInterval(() => void poll(), 900);
}

function stopPolling() {
  clearInterval(pollTimer);
  pollTimer = 0;
}

function pollNow() {
  if (getSavedSession()) {
    startPolling();
    void poll();
  }
}

async function postAct(t: string, v: unknown, btnId = '') {
  const s = getSavedSession();
  if (!s) return;
  const myEpoch = ++mutEpoch;
  if (btnId) {
    pendingBtn = btnId;
    draw();
  }
  try {
    const m = await postJson({ a: 'act', code: s.code, pid: s.pid, t, v });
    isDisconnected = false;
    if (myEpoch === mutEpoch) {
      pendingBtn = '';
      handleResponse(m, true);
    }
  } catch {
    if (myEpoch === mutEpoch) {
      pendingBtn = '';
      draw();
    }
    notePollFailure();
  }
}

async function submitRoom(kind: string, nm: string, code: string) {
  mutEpoch++;
  try {
    const m = await postJson({ a: kind, name: nm, code });
    isDisconnected = false;
    handleResponse(m, true);
  } catch {
    if (!pendingSubmit) return;
    clearPendingSubmit();
    const error = document.querySelector<HTMLElement>('dialog[open] .form-error');
    if (error) {
      error.hidden = false;
      error.textContent = 'Unable to connect to the server. Make sure it is running and try again.';
    } else {
      say('Unable to connect to the server. Make sure it is running and try again.');
    }
  }
}

function postLeave() {
  const s = getSavedSession();
  if (!s) return;
  mutEpoch++;
  const body = JSON.stringify({ a: 'leave', code: s.code, pid: s.pid });
  try {
    if (navigator.sendBeacon) {
      navigator.sendBeacon('./api/game', new Blob([body], { type: 'application/json' }));
      return;
    }
  } catch {
    // fall through to fetch
  }
  void fetch('./api/game', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: true,
  }).catch(() => {});
}

function joinNames(names: string[]) {
  if (names.length <= 1) return names[0] || '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

const curatedPreviews: Record<string, string[]> = {
  'Mixed collection': ['Hot air balloon ride', 'Burger', 'Games room', 'Classic vintage car'],
  'Dream house': ['Mansion', 'Recording studio', 'Cinema room', 'Pool'],
  'Food menu': ['Tacos', 'Pancakes', 'Pizza', 'Sushi'],
  'Avengers': ['Iron Man', 'Thor', 'Hulk', 'Captain America'],
};

function previewItemsFor(theme: string): string[] {
  if (curatedPreviews[theme]) return curatedPreviews[theme];
  const all = getThemeItems(theme);
  const withImg = all.filter(x => hasPhoto(x, theme));
  const withoutImg = all.filter(x => !hasPhoto(x, theme));
  return [...withImg, ...withoutImg].slice(0, 4);
}

function bar(right: string) {
  return `<div class="bar"><div class="bar-l">${brand()}${V ? `<span class="room-pill">Room ${V.code}</span>` : ''}</div><div class="r">${right}</div></div>`;
}

function lobby(v: View) {
  const h = v.you === v.host;
  const link = inviteUrl(v.code);
  const allOnline = v.players.every(p => p.on);
  const hostName = v.players[v.host]?.name || 'the host';
  const slots = v.slots || 7;
  const themeCount = getThemeItems(v.theme).length;
  const needSlots = v.players.length * slots;
  const tooFewItems = themeCount < needSlots;
  const previewList = previewItemsFor(v.theme);
  preloadImages(previewList, v.theme);
  const starting = pendingBtn === 'start-btn';
  const statusText = !allOnline
    ? 'Waiting for disconnected players to reconnect (or remove them).'
    : v.players.length < 3
      ? `Need ${3 - v.players.length} more player${3 - v.players.length === 1 ? '' : 's'} to start.`
      : tooFewItems
        ? `${esc(v.theme)} has ${themeCount} items (${needSlots} needed for ${v.players.length} players at ${slots} picks). Choose Football players, Mixed collection, or switch to 4 picks.`
        : h
          ? 'You are the host. Start when everyone is in.'
          : `Waiting for ${esc(hostName)} to start.`;

  return `<div class="wrap">${bar(
    `<button class="btn ghost sm" id="help-btn" data-a="help">How to play</button><button class="btn ghost sm" id="leave-btn" data-a="leave">Leave</button>`,
  )}<div class="two"><div class="panel lobby-settings">
<div class="invite-card">
  <div class="invite-code-col">
    <p class="eyebrow">Room code</p>
    <div class="code-row"><div class="code">${v.code}</div><button class="btn ghost sm" id="copy-code" data-a="copy-code">${copyFeedback === 'code' ? 'Copied!' : 'Copy'}</button></div>
  </div>
  <div class="invite-box"><label class="eyebrow" for="inv-url">Invite link</label><div class="invite-row"><input id="inv-url" readonly value="${esc(link)}" aria-label="Invite link"><button class="btn sm" id="copy-link" data-a="copy-link">${copyFeedback === 'link' ? 'Copied!' : 'Copy link'}</button></div></div>
</div>
<h2 class="sec-h">Theme</h2><div class="chips">${v.themes
    .map(
      (t, k) =>
        `<button class="chip" id="theme-${k}" aria-pressed="${t === v.theme}" ${h ? `data-a="theme" data-v="${esc(t)}"` : 'disabled'}>${esc(t)}</button>`,
    )
    .join('')}</div>
<div class="theme-preview">${previewList
    .map(n => {
      const a = art(n, v.theme);
      return `<figure class="${a ? '' : 'text-only'}">${a}<figcaption>${esc(n)}</figcaption></figure>`;
    })
    .join('')}</div>
<h3 class="sec-h-sm">Lineup size</h3><div class="chips">${[
    { v: 7, label: '7-a-side ($40)' },
    { v: 4, label: '4 picks ($20)' },
  ]
    .map(
      opt =>
        `<button class="chip" id="slots-${opt.v}" aria-pressed="${opt.v === slots}" ${h ? `data-a="slots" data-v="${opt.v}"` : 'disabled'}>${opt.label}</button>`,
    )
    .join('')}</div>
<h3 class="sec-h-sm">Rounds</h3><div class="chips">${[1, 3, 5]
    .map(
      n =>
        `<button class="chip" id="rounds-${n}" aria-pressed="${n === v.rounds}" ${h ? `data-a="rounds" data-v="${n}"` : 'disabled'}>${n}</button>`,
    )
    .join('')}</div>
<p class="mute">${statusText}</p>
<div class="cta"><button class="btn big${starting ? ' busy' : ''}" id="start-btn" ${h && v.players.length >= 3 && allOnline && !tooFewItems && !starting ? '' : 'disabled'} data-a="start">${starting ? 'Starting…' : 'Start round 1'}</button></div></div>
<div class="panel players-panel"><div class="panel-head"><h3>Players</h3><span class="count-pill">${v.players.length}/8</span></div><ul class="plist">${v.players
    .map((p, i) => {
      const initial = esc((p.name.trim()[0] || '?').toUpperCase());
      const badgeClass = i === v.host ? 'st-pill host' : p.reconnecting ? 'st-pill warn' : !p.on ? 'st-pill off' : 'st-pill';
      const badgeText = i === v.host ? 'Host' : p.reconnecting ? 'Reconnecting…' : !p.on ? 'Offline' : 'Ready';
      return `<li class="${!p.on ? 'dim' : ''}"><span class="p-id"><span class="avatar" aria-hidden="true">${initial}</span><span>${esc(p.name)}${i === v.you ? ' <span class="badge-you">You</span>' : ''}</span></span><span class="p-meta"><span class="${badgeClass}">${badgeText}</span>${h && i !== v.you ? `<button class="link-btn" id="kick-${i}" data-a="kick" data-v="${i}">Remove</button>` : ''}</span></li>`;
    })
    .join('')}</ul></div></div></div>`;
}

function auctionOrderAndLabels(v: View) {
  const order = seededOrder(
    `${v.code}:${v.round}:bid`,
    v.players.map((_, idx) => idx),
  );
  const labels = v.players.map(() => '');
  let bidderNum = 1;
  for (const idx of order) {
    labels[idx] = idx === v.you ? 'You' : `Bidder ${bidderNum++}`;
  }
  return { order, labels };
}

function buildBidConsole(v: View, labels: string[]) {
  const me = v.players[v.you];
  const maxSlots = v.slots || 7;
  if (!me || me.slots.length >= maxSlots || v.sold) return '';
  const turn = v.turn === v.you;
  const passing = pendingBtn === 'bid-pass';
  const bidding = pendingBtn === 'bid-go';

  if (me.passed) {
    return `<section class="bid-console passed"><div class="ctl-status"><span class="st-pill">Passed</span><span class="mute">You passed on this lot — watching the table finish.</span></div></section>`;
  }

  const turnHeader = turn
    ? `<div class="turn-banner">Your turn to bid or pass</div>`
    : v.turn >= 0
      ? `<div class="ctl-status"><span class="st-pill">On deck</span><span class="mute">Waiting for ${esc(labels[v.turn])}${v.players[v.turn].reconnecting ? ' (reconnecting…)' : ''}.</span></div>`
      : '';

  if (v.cap <= v.bid) {
    return `<section class="bid-console${turn ? ' active' : ''}"><div class="bid-console-top">${turnHeader}<span class="mute">Max bid <b>$${v.cap}</b> ($1 kept per empty slot)</span></div><div class="ctl"><div class="btns single"><button class="btn ghost${passing ? ' busy' : ''}" id="bid-pass" data-a="pass" ${turn && !passing ? '' : 'disabled'}>${passing ? 'Passing…' : 'Pass on lot'}</button></div></div></section>`;
  }

  const minBid = v.bid + 1;
  const quick =
    v.cap > minBid
      ? `<div class="qstep"><button class="qbtn" id="bid-q2" data-a="q2" ${amt >= v.cap ? 'disabled' : ''}>+$2</button><button class="qbtn" id="bid-q5" data-a="q5" ${amt >= v.cap ? 'disabled' : ''}>+$5</button><button class="qbtn" id="bid-max" data-a="qmax" ${amt >= v.cap ? 'disabled' : ''}>Max $${v.cap}</button></div>`
      : '';

  return `<section class="bid-console${turn ? ' active' : ''}">
    <div class="bid-console-top">${turnHeader}<span class="ctl-cap">Budget <b>$${me.money}</b> · Max bid <b>$${v.cap}</b></span></div>
    <div class="ctl ctl-bar">
      <div class="ctl-adjust">
        <div class="step"><button id="bid-dec" data-a="dec" aria-label="Lower bid" ${amt <= minBid ? 'disabled' : ''}>-</button><output id="bid-amt">$${amt}</output><button id="bid-inc" data-a="inc" aria-label="Raise bid" ${amt >= v.cap ? 'disabled' : ''}>+</button></div>
        ${quick}
      </div>
      <div class="btns"><button class="btn${bidding ? ' busy' : ''}" id="bid-go" data-a="bid" ${turn && !bidding && !passing ? '' : 'disabled'}>${bidding ? 'Bidding…' : `Bid $${amt}`}</button><button class="btn ghost${passing ? ' busy' : ''}" id="bid-pass" data-a="pass" ${turn && !bidding && !passing ? '' : 'disabled'}>${passing ? 'Passing…' : 'Pass'}</button></div>
    </div>
  </section>`;
}

function updateControlsInPlace() {
  if (!V || V.phase !== 'auction' || V.sold) return false;
  const ctl = document.querySelector('.ctl');
  if (!ctl) return false;
  const minBid = V.bid + 1;
  amt = Math.max(minBid, Math.min(amt, Math.max(V.cap, minBid)));
  const out = document.getElementById('bid-amt');
  if (out) out.textContent = `$${amt}`;
  const bidGo = document.getElementById('bid-go') as HTMLButtonElement | null;
  if (bidGo && pendingBtn !== 'bid-go') bidGo.textContent = `Bid $${amt}`;
  const dec = document.getElementById('bid-dec') as HTMLButtonElement | null;
  if (dec) dec.disabled = amt <= minBid;
  for (const id of ['bid-inc', 'bid-q2', 'bid-q5', 'bid-max']) {
    const el = document.getElementById(id) as HTMLButtonElement | null;
    if (el) el.disabled = amt >= V.cap;
  }
  return true;
}

function panel(v: View, p: View['players'][0], i: number, label: string) {
  const maxSlots = v.slots || 7;
  const full = p.slots.length >= maxSlots;
  const turn = v.turn === i && !v.sold;
  const leading = !v.sold && !full && v.lead === i && Boolean(v.lot);
  let previewShown = false;
  const mine = i === v.you;
  const st = !p.on
    ? p.reconnecting
      ? 'Reconnecting…'
      : 'Offline'
    : full
      ? 'Lineup full'
      : turn
        ? mine
          ? 'Your turn'
          : 'Bidding now'
        : v.lead === i
          ? 'Holding bid'
          : p.passed
            ? 'Passed'
            : 'Ready';

  const stClass = !p.on
    ? 'st-pill off'
    : full
      ? 'st-pill full'
      : turn
        ? 'st-pill turn'
        : v.lead === i
          ? 'st-pill lead'
          : 'st-pill';

  const rows = Array.from({ length: maxSlots }, (_, k) => {
    const s = p.slots[k];
    if (s) return `<div class="pk">${art(s.t, v.theme)}<span class="pk-name">${esc(s.t)}</span><b>${s.p ? '$' + s.p : 'Free'}</b></div>`;
    if (leading && !previewShown) {
      previewShown = true;
      const lotName = v.lot!.name;
      return `<div class="pk pending" role="note" aria-label="Currently leading ${esc(lotName)} at $${v.bid} — not won yet" title="Pending: ${esc(label)} holds the highest bid so far"><div class="pk-top"><span class="pending-tag">Leading</span><span class="pending-hint">if ends</span><b>$${v.bid}</b></div><div class="pk-main">${art(lotName, v.theme)}<span class="pending-name">${esc(lotName)}</span></div></div>`;
    }
    return `<div class="pk e"><span class="pk-num">${String(k + 1).padStart(2, '0')}</span><span>Empty pick</span></div>`;
  }).join('');

  return `<section class="pc${turn ? ' turn' : ''}${mine ? ' mine' : ''}${leading ? ' leading' : ''}${!p.on ? ' dim' : ''}"><div class="hd"><h3>${esc(label)}</h3><b>$${p.money}</b></div><div class="st"><span class="${stClass}">${st}</span><span class="pk-meta">${v.rounds > 1 ? `${p.pts} pts · ` : ''}${p.slots.length}/${maxSlots} picks</span></div><div class="pk-list">${rows}</div></section>`;
}

function auction(v: View) {
  const l = v.lot!;
  const w = v.sold ? v.sold.w : -1;
  const P = v.players;
  const h = v.you === v.host;
  const { order, labels } = auctionOrderAndLabels(v);
  if (`${l.n}:${v.bid}` !== key) {
    key = `${l.n}:${v.bid}`;
    amt = v.bid + 1;
  }
  amt = Math.max(v.bid + 1, Math.min(amt, Math.max(v.cap, v.bid + 1)));
  preloadImages([l.name, ...P.flatMap(p => p.slots.map(s => s.t))], v.theme);

  const kick = v.sold
    ? w >= 0
      ? 'Sold'
      : 'No bids · Back to pile'
    : v.lead >= 0
      ? 'Bidding open'
      : 'Opening bid $1';

  const priceText = v.sold && w < 0 ? '$0' : `$${v.sold ? v.sold.price : v.bid || 1}`;
  const bidLabel = v.sold ? (w >= 0 ? 'Winning bid' : 'Unsold') : v.lead >= 0 ? 'Current bid' : 'Opening bid';
  const leaderText = v.sold
    ? w >= 0
      ? esc(labels[w])
      : 'Goes to leftover pile'
    : v.lead >= 0
      ? esc(labels[v.lead])
      : 'No bids yet';

  const line = v.sold
    ? w >= 0
      ? `<div class="kick ok">${w === v.you ? 'You win' : `${esc(labels[w])} wins`} for $${v.sold.price}</div>`
      : ''
    : v.turn >= 0 && v.turn !== v.you
      ? `<div class="mute">Waiting for ${esc(labels[v.turn])}${P[v.turn].reconnecting ? ' (reconnecting…)' : ''}.</div>`
      : '';

  const advancing = pendingBtn === 'next-btn';
  const skipping = pendingBtn === 'skip-btn';
  const soldControls = v.sold
    ? `<div class="timer-track" aria-hidden="true"><div class="timer-fill"></div></div>${
        h
          ? `<div><button class="btn${advancing ? ' busy' : ''}" id="next-btn" data-a="next" ${advancing ? 'disabled' : ''}>${advancing ? 'Advancing…' : 'Next lot'}</button></div>`
          : '<span class="mute">Next lot starting…</span>'
      }`
    : '';

  return `<div class="wrap">${bar(
    `<span class="round-pill">Round ${v.round}/${v.rounds} · Lot ${String(l.n).padStart(2, '0')}/${l.of}</span>${
      h && !v.sold
        ? `<button class="btn ghost sm${skipping ? ' busy' : ''}" id="skip-btn" data-a="skip" ${skipping ? 'disabled' : ''}>${skipping ? 'Skipping…' : 'Skip turn'}</button>`
        : ''
    }<button class="btn ghost sm" id="help-btn" data-a="help">Rules</button><button class="btn ghost sm" id="leave-btn" data-a="ask-leave">Leave</button>`,
  )}
<div class="hero">${art(l.name, v.theme)}<div class="info"><div class="info-meta"><span class="tag">${esc(v.theme)} · Round ${v.round}</span><span class="kick-pill${w >= 0 ? ' ok' : ''}">${kick}</span></div><h2>${esc(l.name)}</h2>${itemDescription(l.name, v.theme) ? `<p class="lot-desc">${esc(itemDescription(l.name, v.theme))}</p>` : ''}
<div class="holder"><div class="price" id="pr">${priceText}</div><div><small>${bidLabel}</small><b>${leaderText}</b></div></div>${line}${soldControls}</div></div>
${buildBidConsole(v, labels)}
<div class="pg">${order.map(i => panel(v, P[i], i, labels[i])).join('')}</div></div>`;
}

function seededOrder(seedStr: string, items: number[]): number[] {
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    const j = (h >>> 0) % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function vote(v: View) {
  const waiting = v.players.filter(p => (p.on || p.reconnecting) && !p.voted);
  const done = v.players.filter(p => (p.on || p.reconnecting) && p.voted).length;
  const tot = done + waiting.length;
  const waitText = waiting.length
    ? `Waiting on ${joinNames(waiting.map(p => esc(p.name) + (p.reconnecting ? ' (reconnecting)' : '')))}`
    : 'Tallying votes…';
  preloadImages(v.players.flatMap(p => p.slots.map(s => s.t)), v.theme);

  const others = seededOrder(
    `${v.code}:${v.round}:${v.you}`,
    v.players.map((_, i) => i).filter(i => i !== v.you),
  );

  const voteCards = others
    .map((i, idx) => {
      const p = v.players[i];
      const mosaic = `<div class="vote-mosaic">${p.slots.map(s => art(s.t, v.theme)).join('')}</div>`;
      const items = p.slots.map(s => `<div class="it"><span>${esc(s.t)}</span></div>`).join('');
      const chosen = pick === i;
      return `<button class="lc" id="vote-${i}" aria-pressed="${chosen}" data-a="vote" data-v="${i}"><div class="lc-head"><h3>Lineup ${idx + 1}</h3>${chosen ? '<span class="st-pill turn">Selected</span>' : ''}</div>${mosaic}${items}</button>`;
    })
    .join('');

  const me = v.players[v.you];
  const myCard = me
    ? `<article class="lc yours"><div class="lc-head"><h3>Your lineup</h3><span class="badge-you">$${me.money} left</span></div><div class="vote-mosaic">${me.slots.map(s => art(s.t, v.theme)).join('')}</div>${me.slots
        .map(s => `<div class="it"><span>${esc(s.t)}</span><small class="mute">${s.p ? '$' + s.p : 'Free'}</small></div>`)
        .join('')}</article>`
    : '';

  return `<div class="wrap">${bar(
    `<span class="round-pill">Round ${v.round}/${v.rounds} · ${done} of ${tot} voted</span><button class="btn ghost sm" id="help-btn" data-a="help">Rules</button><button class="btn ghost sm" id="leave-btn" data-a="ask-leave">Leave</button>`,
  )}<h2>Vote for the best lineup</h2><p class="mute" style="margin-top:8px">Player names are hidden so voting stays unbiased. You can change your vote until everyone has voted · ${waitText}</p>
<div class="cards">${voteCards}${myCard}</div></div>`;
}

function results(v: View) {
  const o = v.players.map((_, i) => i).sort((a, b) => v.votes![b] - v.votes![a]);
  const top = v.votes![o[0]];
  const ws_ = top > 0 ? o.filter(i => v.votes![i] === top) : [];
  const h = v.you === v.host;
  const advancing = pendingBtn === 'next-btn';
  const headline = ws_.length
    ? `${joinNames(ws_.map(i => esc(v.players[i].name)))} take${ws_.length > 1 ? '' : 's'} the round`
    : 'No votes cast this round';
  const revealedCards = o
    .map(i => {
      const p = v.players[i];
      const votes = v.votes![i];
      const isWin = v.gain![i] === 3 && top > 0;
      return `<article class="lc${isWin ? ' win-card' : ''}"><div class="lc-head"><h3>${esc(p.name)}${i === v.you ? ' <span class="badge-you">You</span>' : ''}</h3><span class="st-pill${isWin ? ' turn' : ''}">${votes} vote${votes === 1 ? '' : 's'}</span></div><div class="vote-mosaic">${p.slots.map(s => art(s.t, v.theme)).join('')}</div>${p.slots
        .map(s => `<div class="it"><span>${esc(s.t)}</span><small class="mute">${s.p ? '$' + s.p : 'Free'}</small></div>`)
        .join('')}</article>`;
    })
    .join('');

  return `<div class="wrap">${bar(
    `<span>Round ${v.round} of ${v.rounds}</span><button class="btn ghost sm" id="help-btn" data-a="help">Rules</button><button class="btn ghost sm" id="leave-btn" data-a="ask-leave">Leave</button>`,
  )}<h2>${headline}</h2>
${
  ws_.length
    ? `<div class="winner-picks">${ws_
        .map(
          i =>
            `<div class="winner-block">${ws_.length > 1 ? `<div class="winner-name">${esc(v.players[i].name)}</div>` : ''}<div class="winner-lineup" aria-label="${esc(v.players[i].name)}">${v.players[i].slots
              .map(s => `<figure>${art(s.t, v.theme)}<figcaption>${esc(s.t)}</figcaption></figure>`)
              .join('')}</div></div>`,
        )
        .join('')}</div>`
    : ''
}
<div style="margin:26px 0">${o
    .map(
      i =>
        `<div class="res"><span>${esc(v.players[i].name)}</span><i style="width:${top ? (v.votes![i] / top) * 100 : 0}%"></i><span class="${v.gain![i] === 3 ? 'win' : 'mute'}">${v.votes![i]} vote${v.votes![i] === 1 ? '' : 's'}, +${v.gain![i]}${v.rounds > 1 ? ` · ${v.players[i].pts} pts` : ''}</span></div>`,
    )
    .join('')}</div>
<p class="mute">3 points for most votes, 1 for second.</p><div class="cta">${
    h
      ? `<button class="btn big${advancing ? ' busy' : ''}" id="next-btn" data-a="next" ${advancing ? 'disabled' : ''}>${
          advancing ? 'Loading…' : v.round < v.rounds ? 'Start round ' + (v.round + 1) : 'Final standings'
        }</button>`
      : '<span class="mute">Waiting for the host.</span>'
  }</div>
<h3 class="sec-h" style="margin-top:34px">All lineups revealed</h3>
<div class="cards">${revealedCards}</div></div>`;
}

function final(v: View) {
  const o = v.players.map((_, i) => i).sort((a, b) => v.players[b].pts - v.players[a].pts);
  const topPts = v.players[o[0]].pts;
  const champs = o.filter(i => v.players[i].pts === topPts);
  const restarting = pendingBtn === 'again-btn';
  const headline =
    champs.length > 1
      ? `${joinNames(champs.map(i => esc(v.players[i].name)))} tie for the win.`
      : `${esc(v.players[champs[0]].name)} wins.`;
  let rank = 1;
  return `<div class="wrap">${bar(`<span>Final standings</span><button class="btn ghost sm" id="leave-btn" data-a="leave">Leave</button>`)}<h1 style="font-size:clamp(40px,8vw,84px)">${headline}</h1>
<div style="margin:30px 0">${o
    .map((i, r) => {
      if (r > 0 && v.players[i].pts < v.players[o[r - 1]].pts) rank = r + 1;
      const win = v.players[i].pts === topPts;
      return `<div class="res" style="grid-template-columns:40px 1fr 110px"><span class="${win ? 'win' : 'mute'}">${rank}</span><span>${esc(v.players[i].name)}</span><span class="${win ? 'win' : 'mute'}">${v.players[i].pts} pts</span></div>`;
    })
    .join('')}</div>
<div class="actions">${
    v.you === v.host
      ? `<button class="btn big${restarting ? ' busy' : ''}" id="again-btn" data-a="again" ${restarting ? 'disabled' : ''}>${restarting ? 'Returning…' : 'Play again'}</button>`
      : '<span class="mute" style="align-self:center">Waiting for the host to start again.</span>'
  }<button class="btn ghost" id="leave-final" data-a="leave">Leave table</button></div></div>`;
}

function rejoiningScreen(code: string) {
  return `<div class="wrap">${bar('')}<div class="panel" style="max-width:460px;margin:48px auto"><h2>Rejoining room ${esc(code)}…</h2><p class="mute" style="margin:10px 0 22px">Restoring your seat at the table.</p><button class="btn ghost" data-a="leave">Cancel and return home</button></div></div>`;
}

function fitHeroArt() {
  const box = document.querySelector<HTMLElement>('.hero > .art');
  const img = box?.querySelector<HTMLImageElement>('img');
  if (!box || !img) return;
  const apply = () => {
    if (!img.naturalWidth || !img.naturalHeight) return;
    const imgRatio = img.naturalWidth / img.naturalHeight;
    const boxRatio = (box.clientWidth || 480) / (box.clientHeight || 320);
    // Use full uncropped framing for portraits, logos, and emblems so faces/text aren't chopped
    box.classList.toggle('fit-contain', imgRatio < 0.95 || boxRatio / imgRatio > 1.38);
  };
  if (img.complete) apply();
  else img.addEventListener('load', apply, { once: true });
}

let previousBid = '';
let previousScreen = '';
function draw(force = false) {
  const renderSig = V
    ? JSON.stringify([V, pick, copyFeedback, pendingBtn])
    : pendingRejoin
      ? 'rejoin'
      : 'home';
  if (!force && renderSig === lastRenderSig) return;
  lastRenderSig = renderSig;

  const act = document.activeElement?.id;
  const screen = V
    ? [V.phase, V.round, V.lot?.n, V.sold ? 'sold' : ''].join('/')
    : pendingRejoin
      ? 'rejoining'
      : 'home';
  const entered = previousScreen !== screen;
  previousScreen = screen;

  if (!V) {
    lastLotKey = '';
    if (pendingRejoin && initialSession) {
      $.innerHTML = rejoiningScreen(initialSession.code);
    } else {
      $.innerHTML = home();
    }
  } else {
    if (V.phase !== lastPhase) {
      lastPhase = V.phase;
      pick = typeof V.myVote === 'number' ? V.myVote : -1;
      window.scrollTo(0, 0);
    }
    const lotKey = V.phase === 'auction' && V.lot ? `${V.round}/${V.lot.n}` : '';
    const existingHeroArt =
      lotKey && lotKey === lastLotKey ? document.querySelector<HTMLElement>('.hero > .art') : null;
    lastLotKey = lotKey;

    const renderer = V.phase === 'reveal' ? vote : { lobby, auction, vote, results, final }[V.phase];
    $.innerHTML = renderer(V);

    // Keep the exact hero .art node on the same lot so bids never cause image flicker
    if (existingHeroArt) {
      const nextHeroArt = document.querySelector<HTMLElement>('.hero > .art');
      const oldSrc = existingHeroArt.querySelector('img')?.getAttribute('src');
      const nextSrc = nextHeroArt?.querySelector('img')?.getAttribute('src');
      if (nextHeroArt && oldSrc && oldSrc === nextSrc) {
        nextHeroArt.replaceWith(existingHeroArt);
      }
    }
    fitHeroArt();

    if (entered) $.firstElementChild?.classList.add('enter');
    const bidKey = screen + '/' + V.bid;
    if (V.phase === 'auction' && V.bid && previousBid !== bidKey) document.getElementById('pr')?.classList.add('pop');
    previousBid = bidKey;
  }
  if (act) document.getElementById(act)?.focus();
}

function leaveRoom() {
  send({ t: 'leave' });
  stopPolling();
  pendingRejoin = false;
  pendingBtn = '';
  sessionStorage.removeItem('ad-s');
  syncRoomUrl('');
  V = null;
  pick = -1;
  lastPhase = '';
  document.title = 'Auction Draft';
  closeDialog();
  draw(true);
}

document.addEventListener('click', e => {
  const target = e.target as HTMLElement;
  if (target.id === 'inv-url') {
    (target as HTMLInputElement).select();
    return;
  }
  const b = target.closest('[data-a]') as HTMLButtonElement | null;
  if (!b || b.disabled) return;
  const a = b.dataset.a!;
  const raw = b.dataset.v;
  const n = Number(raw);
  if (['open-create', 'open-join', 'collection', 'help'].includes(a)) {
    showDialog(a, name, n);
  } else if (a === 'dismiss') {
    clearPendingSubmit();
    closeDialog();
  } else if (a === 'ask-leave') showDialog('confirm-leave', name, 0);
  else if (a === 'leave' || a === 'confirm-leave') leaveRoom();
  else if (a === 'copy-link' && V) {
    handleCopy('link', inviteUrl(V.code), 'Invite link copied.', 'Select and copy the invite link.');
  } else if (a === 'copy-code' && V) {
    const code = V.code;
    handleCopy('code', code, `Room code ${code} copied.`, `Room code: ${code}`);
  } else if (a === 'inc') {
    amt++;
    if (!updateControlsInPlace()) draw();
  } else if (a === 'dec') {
    amt--;
    if (!updateControlsInPlace()) draw();
  } else if (a === 'q2' && V) {
    amt = Math.min(V.cap, amt + 2);
    if (!updateControlsInPlace()) draw();
  } else if (a === 'q5' && V) {
    amt = Math.min(V.cap, amt + 5);
    if (!updateControlsInPlace()) draw();
  } else if (a === 'qmax' && V) {
    amt = V.cap;
    if (!updateControlsInPlace()) draw();
  } else if (a === 'bid') {
    send({ t: 'bid', v: amt }, 'bid-go');
  } else if (a === 'pass') {
    send({ t: 'pass' }, 'bid-pass');
  } else if (a === 'skip') {
    send({ t: 'skip' }, 'skip-btn');
  } else if (a === 'next') {
    send({ t: 'next' }, 'next-btn');
  } else if (a === 'start') {
    send({ t: 'start' }, 'start-btn');
  } else if (a === 'again') {
    send({ t: 'again' }, 'again-btn');
  } else if (a === 'theme' && V && raw) {
    V = { ...V, theme: raw };
    draw();
    send({ t: 'theme', v: raw });
  } else if (a === 'rounds' && V && !isNaN(n)) {
    V = { ...V, rounds: n };
    draw();
    send({ t: 'rounds', v: n });
  } else if (a === 'slots' && V && (n === 4 || n === 7)) {
    V = { ...V, slots: n };
    draw();
    send({ t: 'slots', v: n });
  } else if (a === 'vote') {
    pick = n;
    draw();
    send({ t: 'vote', v: n });
  } else {
    send({ t: a, v: raw !== undefined && raw !== '' && !isNaN(n) ? n : raw });
  }
});

document.addEventListener('paste', e => {
  const target = e.target as HTMLInputElement;
  if (target?.id !== 'cd') return;
  const text = e.clipboardData?.getData('text');
  if (!text) return;
  const code = extractRoomCode(text);
  if (code.length === 4) {
    e.preventDefault();
    target.value = code;
  }
});

document.addEventListener('submit', e => {
  const form = e.target as HTMLFormElement;
  if (!form.dataset.room) return;
  e.preventDefault();
  const data = new FormData(form);
  const error = form.querySelector<HTMLElement>('.form-error')!;
  name = String(data.get('name') || '').trim();
  if (!name) {
    error.hidden = false;
    error.textContent = 'Please enter your name.';
    form.querySelector<HTMLInputElement>('#nm')?.focus();
    return;
  }
  localStorage.setItem('ad-name', name);
  const code = extractRoomCode(String(data.get('code') || ''));
  if (form.dataset.room === 'join' && code.length !== 4) {
    error.hidden = false;
    error.textContent = 'Enter a 4-letter room code.';
    form.querySelector<HTMLInputElement>('#cd')?.focus();
    return;
  }
  error.hidden = true;
  pendingSubmit = { t: form.dataset.room, name, code };
  const btn = form.querySelector<HTMLButtonElement>('button.primary');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Connecting…';
  }
  clearTimeout(pendingSubmitTimer);
  pendingSubmitTimer = window.setTimeout(() => {
    if (!pendingSubmit) return;
    clearPendingSubmit();
    error.hidden = false;
    error.textContent = 'Unable to connect to the server. Make sure it is running and try again.';
  }, 5000);
  void submitRoom(form.dataset.room, name, code);
});

document.getElementById('dialog')?.addEventListener('close', () => clearPendingSubmit());
window.addEventListener('focus', pollNow);
window.addEventListener('online', pollNow);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') pollNow();
});

draw(true);
if (location.protocol === 'http:' || location.protocol === 'https:') {
  fetch('./api/images', { cache: 'no-store' })
    .then(r => (r.ok ? r.json() : null))
    .then(data => {
      if (!data) return;
      mergeManifest(data);
      if (!V || V.phase === 'lobby') draw(true);
    })
    .catch(() => {});

  if (initialSession && (!initialUrlCode || initialUrlCode === initialSession.code)) {
    startPolling();
    void poll();
  } else if (initialUrlCode && !handledInitialInvite) {
    handledInitialInvite = true;
    openInvite(initialUrlCode);
  }
}
