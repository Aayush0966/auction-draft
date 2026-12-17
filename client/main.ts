import type { AuctionPoolItem, AuctionRound, View } from '../shared/types';
import {
  BENCH_COUNT,
  DEFAULT_FORMATION,
  FOOTBALL_BUDGET,
  FOOTBALL_SQUAD_SIZE,
  FORMATION_NAMES,
  arrangeForFormation,
  XI_COUNT,
  footballMeta,
  getFormationNodes,
  isFootballTheme,
  resolvePitch,
  shortCardName,
  slotChemistry,
} from '../shared/football';
import {
  applyTheme,
  art,
  brand,
  closeDialog,
  esc,
  getThemeItems,
  getThemeMode,
  hasPhoto,
  home,
  isRoomDialogOpen,
  itemDescription,
  lotArt,
  mergeManifest,
  photoFor,
  preloadImages,
  showDialog,
  themeToggleButton,
  toggleThemeMode,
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
let lastPollAt = -Infinity;
const ACTIVE_POLL_MS = 2000;
const QUIET_POLL_MS = 4000;
let isDisconnected = false;
let copyFeedback: 'link' | 'code' | '' = '';
let copyFeedbackTimer = 0;
let pendingSubmit: { t: string; name: string; code: string } | null = null;
let pendingSubmitTimer = 0;
let mutEpoch = 0;
let pendingBtn = '';
let lastRenderSig = '';
let lastLotKey = '';
let selectedPitchIdx = -1;
let draggingPitchIdx = -1;
let compareIdx = -1;
// Which auction round's pool is open in the pool panel (-1 follows the live round).
let poolTab = -1;
let lastAuctionRound = -1;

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

const LAST_SESSION_KEY = 'ad-last';
const ROOM_SESSIONS_KEY = 'ad-rooms';
const OPEN_PID_PREFIX = 'ad-open:';
const TAB_ALIVE_TTL_MS = 5000;

function readSavedRoomsMap(): Record<string, SavedSession> {
  try {
    const parsed = JSON.parse(localStorage.getItem(ROOM_SESSIONS_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function isPidOpenInAnotherTab(pid: string): boolean {
  try {
    const ts = Number(localStorage.getItem(OPEN_PID_PREFIX + pid) || 0);
    return ts > 0 && Date.now() - ts < TAB_ALIVE_TTL_MS;
  } catch {
    return false;
  }
}

function markTabAlive(pid: string) {
  try {
    localStorage.setItem(OPEN_PID_PREFIX + pid, String(Date.now()));
  } catch {
    // ignore storage errors
  }
}

function clearTabAlive(pid: string) {
  try {
    localStorage.removeItem(OPEN_PID_PREFIX + pid);
  } catch {
    // ignore storage errors
  }
}

function getTabSession(): SavedSession | null {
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

function getSavedSession(urlCode = ''): SavedSession | null {
  const tab = getTabSession();
  if (tab) return tab;
  // Recover closed-tab seat from localStorage if no live tab currently owns that pid
  try {
    if (urlCode) {
      const hit = readSavedRoomsMap()[urlCode];
      if (hit && typeof hit.code === 'string' && typeof hit.pid === 'string' && !isPidOpenInAnotherTab(hit.pid)) {
        return hit;
      }
      return null;
    }
    const last = JSON.parse(localStorage.getItem(LAST_SESSION_KEY) || 'null');
    if (last && typeof last.code === 'string' && typeof last.pid === 'string' && !isPidOpenInAnotherTab(last.pid)) {
      return last;
    }
  } catch {
    // ignore corrupt storage
  }
  return null;
}

function saveSession(s: SavedSession) {
  try {
    sessionStorage.setItem('ad-s', JSON.stringify(s));
  } catch {
    // ignore storage errors
  }
  try {
    localStorage.setItem(LAST_SESSION_KEY, JSON.stringify(s));
    const map = readSavedRoomsMap();
    map[s.code] = s;
    localStorage.setItem(ROOM_SESSIONS_KEY, JSON.stringify(map));
    markTabAlive(s.pid);
  } catch {
    // ignore storage errors
  }
}

function clearSavedSession(code?: string) {
  const cur = getTabSession();
  const targetCode = code || cur?.code;
  if (cur?.pid) clearTabAlive(cur.pid);
  try {
    sessionStorage.removeItem('ad-s');
  } catch {
    // ignore
  }
  try {
    const last = JSON.parse(localStorage.getItem(LAST_SESSION_KEY) || 'null');
    if (!targetCode || last?.code === targetCode) localStorage.removeItem(LAST_SESSION_KEY);
    if (targetCode) {
      const map = readSavedRoomsMap();
      if (map[targetCode]) {
        delete map[targetCode];
        localStorage.setItem(ROOM_SESSIONS_KEY, JSON.stringify(map));
      }
    }
  } catch {
    // ignore
  }
}

const initialUrlCode = urlRoomCode();
const initialSession = getSavedSession(initialUrlCode);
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
    const failedCode = getSavedSession(urlRoomCode())?.code || urlRoomCode();
    clearSavedSession(failedCode);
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
  if (m.phase !== V?.phase || m.round !== V?.round) {
    selectedPitchIdx = -1;
    compareIdx = -1;
  }
  V = m;
  if (fromMutation || m.phase !== 'vote' || pick < 0) {
    pick = typeof m.myVote === 'number' ? m.myVote : -1;
  }
  saveSession({ code: m.code, pid: m.pid });
  syncRoomUrl(m.code);
  document.title =
    m.phase === 'auction' && !m.sold && m.turn === m.you
      ? 'Your bid! · Auction Draft'
      : `Room ${m.code} · Auction Draft`;
  draw();
  if (fromMutation) {
    lastPollAt = performance.now();
    stopPolling();
  }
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

async function rejoinSavedSession(s: SavedSession) {
  try {
    const m = await postJson({ a: 'rejoin', code: s.code, pid: s.pid });
    isDisconnected = false;
    handleResponse(m, true);
  } catch {
    notePollFailure();
    startPolling();
  }
}

async function poll() {
  if (pollInFlight || document.hidden) return;
  const s = getTabSession() || (pendingRejoin ? initialSession : null);
  if (!s) {
    stopPolling();
    return;
  }
  markTabAlive(s.pid);
  pollInFlight = true;
  lastPollAt = performance.now();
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
    startPolling();
  }
}

function pollInterval() {
  return V?.phase === 'auction' || V?.phase === 'vote' || V?.phase === 'reveal'
    ? ACTIVE_POLL_MS : QUIET_POLL_MS;
}

function startPolling(immediate = false) {
  if (pollTimer || pollInFlight || document.hidden || (!V && !pendingRejoin)) return;
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
  const timeSincePoll = performance.now() - lastPollAt;
  const delay = immediate ? ACTIVE_POLL_MS : pollInterval();
  pollTimer = window.setTimeout(() => {
    pollTimer = 0;
    void poll();
  }, Math.max(0, delay - timeSincePoll));
}

function stopPolling() {
  clearInterval(pollTimer);
  pollTimer = 0;
}

function pollNow() {
  const s = getTabSession() || (pendingRejoin ? initialSession : null);
  if (s) {
    markTabAlive(s.pid);
    stopPolling();
    startPolling(true);
  }
}

async function postAct(t: string, v: unknown, btnId = '') {
  const s = getTabSession() || initialSession;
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
  const s = getTabSession() || initialSession;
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

const AVATAR_TONES = ['#8a2a22', '#2f4b6e', '#355e4b', '#6b4e7d', '#9a7330', '#3e5a63', '#7b4a5c', '#5a5348'];
function avatarTone(name: string) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return AVATAR_TONES[h % AVATAR_TONES.length];
}
function avatar(name: string) {
  const initial = esc((name.trim()[0] || '?').toUpperCase());
  return `<span class="avatar" aria-hidden="true" style="--av:${avatarTone(name)}">${initial}</span>`;
}

/** Cover photo for a theme tile in the lobby picker. */
function themeCover(theme: string): string {
  const preview = previewItemsFor(theme).find(n => hasPhoto(n, theme));
  if (preview) return photoFor(preview, theme);
  const any = getThemeItems(theme).find(n => hasPhoto(n, theme));
  return any ? photoFor(any, theme) : '';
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
  'Animal kingdom': ['Lion', 'Elephant', 'Penguin', 'Octopus'],
  'Sports day': ['Football', 'Tennis', 'Surfing', 'Boxing'],
  'Survival kit': ['Tent', 'Campfire', 'Canoe', 'Compass'],
  'Party planner': ['Disco ball', 'Fireworks', 'Birthday cake', 'Piñata'],
};

function previewItemsFor(theme: string): string[] {
  if (curatedPreviews[theme]) return curatedPreviews[theme];
  const all = getThemeItems(theme);
  const withImg = all.filter(x => hasPhoto(x, theme));
  const withoutImg = all.filter(x => !hasPhoto(x, theme));
  return [...withImg, ...withoutImg].slice(0, 4);
}

function bar(right: string) {
  return `<div class="bar"><div class="bar-l">${brand()}${V ? `<span class="room-pill">Room ${V.code}</span>` : ''}</div><div class="r">${right}${themeToggleButton()}</div></div>`;
}

interface PitchRenderOpts {
  player: View['players'][0];
  theme: string;
  interactive?: boolean;
  compact?: boolean;
  title?: string;
  actionHtml?: string;
  canSell?: boolean;
  sellDisabled?: boolean;
}

function renderPitchCardBody(
  pickItem: View['players'][0]['slots'][0],
  theme: string,
  slotLabel: string,
  chem: 'exact' | 'line' | 'out' | 'sub',
  sellBtnHtml = '',
) {
  const meta = footballMeta(pickItem.t);
  const photo = photoFor(pickItem.t, theme);
  const initials = esc(
    pickItem.t
      .split(/\s+/)
      .map(w => w[0] || '')
      .join('')
      .slice(0, 2)
      .toUpperCase(),
  );
  const chemTitle =
    chem === 'sub' ? 'Bench substitute' : chem === 'exact' ? 'Natural position' : chem === 'line' ? 'Close role fit' : 'Out of position';
  return `<div class="fc-card-top"><span class="fc-ovr">${meta.ovr}</span><span class="fc-pos">${esc(meta.pos)}</span><i class="fc-chem ${chem}" title="${chemTitle}"></i></div>
    <div class="fc-card-face">${photo ? `<img src="./${esc(photo)}" alt="${esc(pickItem.t)}" decoding="sync" loading="eager">` : `<span class="fc-crest">${initials}</span>`}</div>
    <div class="fc-card-name">${esc(shortCardName(pickItem.t))}</div>
    <div class="fc-card-foot"><span>${esc(slotLabel)}</span><b>${pickItem.p ? '$' + pickItem.p : 'FREE'}</b></div>${sellBtnHtml}`;
}

function renderPitch(opts: PitchRenderOpts) {
  const { player, theme, interactive = false, compact = false, title, actionHtml = '', canSell = false, sellDisabled = false } = opts;
  const formation = player.formation || DEFAULT_FORMATION;
  const nodes = getFormationNodes(formation);
  const squadCap = Math.max(FOOTBALL_SQUAD_SIZE, player.slots.length);
  const assignment = resolvePitch(player.pitch, player.slots.length, squadCap);
  const drafted = player.slots.length;
  const spent = player.slots.reduce((s, x) => s + (x.p || 0), 0);
  const avgOvr = drafted
    ? Math.round(player.slots.reduce((s, x) => s + footballMeta(x.t).ovr, 0) / drafted)
    : 0;

  const cardsHtml = nodes
    .map((node, nodeIdx) => {
      const slotIdx = assignment[nodeIdx];
      const selected = interactive && selectedPitchIdx === nodeIdx;
      const pickItem = slotIdx >= 0 ? player.slots[slotIdx] : null;
      if (pickItem) {
        const meta = footballMeta(pickItem.t);
        const chem = slotChemistry(meta.pos, node);
        const refund = Math.floor((pickItem.p || 0) / 2);
        const sellBtn =
          interactive && canSell
            ? `<button type="button" class="fc-card-sell" data-a="sell" data-v="${slotIdx}" ${
                sellDisabled ? 'disabled title="Cannot sell while holding highest bid"' : `title="Sell back for +$${refund} (50% refund)"`
              }>+$${refund}</button>`
            : '';
        const cardInner = renderPitchCardBody(pickItem, theme, node.label, chem, sellBtn);
        if (interactive) {
          return `<div role="button" tabindex="0" class="fc-node filled${selected ? ' selected' : ''}" style="left:${node.x}%;top:${node.y}%" draggable="true" data-pitch-idx="${nodeIdx}" data-a="pitch-slot" data-v="${nodeIdx}" aria-label="${esc(pickItem.t)} (${meta.pos}) in ${esc(node.label)} — drag or tap to move">${cardInner}</div>`;
        }
        return `<div class="fc-node filled" style="left:${node.x}%;top:${node.y}%" title="${esc(pickItem.t)} (${meta.pos} · OVR ${meta.ovr})">${cardInner}</div>`;
      }

      const emptyInner = `<span class="fc-empty-pos">${esc(node.label)}</span><span class="fc-empty-plus">+</span>`;
      if (interactive) {
        return `<button type="button" class="fc-node empty${selected ? ' selected' : ''}" style="left:${node.x}%;top:${node.y}%" data-pitch-idx="${nodeIdx}" data-a="pitch-slot" data-v="${nodeIdx}" aria-label="Empty ${esc(node.label)} position">${emptyInner}</button>`;
      }
      return `<div class="fc-node empty" style="left:${node.x}%;top:${node.y}%"><span>${esc(node.label)}</span></div>`;
    })
    .join('');

  const benchCount = Math.max(BENCH_COUNT, squadCap - XI_COUNT);
  const benchFilled = Array.from({ length: benchCount }, (_, b) => assignment[XI_COUNT + b]).filter(idx => idx >= 0).length;
  const benchCardsHtml = Array.from({ length: benchCount }, (_, b) => {
    const pitchIdx = XI_COUNT + b;
    const slotIdx = assignment[pitchIdx];
    const selected = interactive && selectedPitchIdx === pitchIdx;
    const pickItem = slotIdx >= 0 ? player.slots[slotIdx] : null;
    const subLabel = `SUB ${b + 1}`;
    if (pickItem) {
      const meta = footballMeta(pickItem.t);
      const refund = Math.floor((pickItem.p || 0) / 2);
      const sellBtn =
        interactive && canSell
          ? `<button type="button" class="fc-card-sell" data-a="sell" data-v="${slotIdx}" ${
              sellDisabled ? 'disabled title="Cannot sell while holding highest bid"' : `title="Sell back for +$${refund} (50% refund)"`
            }>+$${refund}</button>`
          : '';
      const inner = renderPitchCardBody(pickItem, theme, subLabel, 'sub', sellBtn);
      if (interactive) {
        return `<div role="button" tabindex="0" class="fc-node filled fc-bench-node${selected ? ' selected' : ''}" draggable="true" data-pitch-idx="${pitchIdx}" data-a="pitch-slot" data-v="${pitchIdx}" aria-label="${esc(pickItem.t)} (${meta.pos}) on bench ${subLabel}">${inner}</div>`;
      }
      return `<div class="fc-node filled fc-bench-node" title="${esc(pickItem.t)} (${meta.pos} · OVR ${meta.ovr})">${inner}</div>`;
    }
    const emptyInner = `<span class="fc-empty-pos">${subLabel}</span><span class="fc-empty-plus">+</span>`;
    if (interactive) {
      return `<button type="button" class="fc-node empty fc-bench-node${selected ? ' selected' : ''}" data-pitch-idx="${pitchIdx}" data-a="pitch-slot" data-v="${pitchIdx}" aria-label="Empty bench slot ${subLabel}">${emptyInner}</button>`;
    }
    return `<div class="fc-node empty fc-bench-node"><span>${subLabel}</span></div>`;
  }).join('');

  const head = title || !compact
    ? `<div class="fc-pitch-head">
        <div>
          <h3>${title || 'Your Starting XI'}</h3>
          <div class="fc-pitch-stats"><span>${drafted}/${FOOTBALL_SQUAD_SIZE} players</span><span>Formation ${esc(formation)}</span><span>Avg OVR ${avgOvr || '—'}</span><span>$${spent} spent · $${player.money} left</span></div>
        </div>
        ${actionHtml}
      </div>`
    : '';

  const selSlotIdx = interactive && selectedPitchIdx >= 0 ? assignment[selectedPitchIdx] : -1;
  const selItem = selSlotIdx >= 0 ? player.slots[selSlotIdx] : null;
  const selRefund = selItem ? Math.floor((selItem.p || 0) / 2) : 0;
  const formationBar = interactive
    ? `<div class="fc-form-bar"><div class="fc-form-chips">${FORMATION_NAMES.map(
        f => `<button type="button" class="chip sm-chip" aria-pressed="${f === formation}" data-a="formation" data-v="${f}">${f}</button>`,
      ).join('')}</div>${
        selItem && canSell
          ? `<div class="fc-sel-bar"><span>${esc(shortCardName(selItem.t))} (${selItem.p ? '$' + selItem.p : 'Free'})</span><button type="button" class="btn ghost sm fc-sell-btn" id="sell-selected-btn" data-a="sell" data-v="${selSlotIdx}" ${
              sellDisabled ? 'disabled' : ''
            }>Sell +$${selRefund}</button></div>`
          : `<span class="fc-drag-hint">${
              selectedPitchIdx >= 0
                ? 'Tap any pitch or bench slot to swap (tap again to cancel).'
                : canSell
                  ? 'Drag cards between XI & Bench · click +$ to sell back 50%.'
                  : 'Drag or tap cards to swap them between the XI and the bench.'
            }</span>`
      }</div>`
    : '';

  return `<div class="fc-pitch-panel${compact ? ' compact' : ''}">
    ${head}
    ${formationBar}
    <div class="fc-pitch" role="region" aria-label="${esc(formation)} football formation pitch">
      <svg class="pitch-svg" viewBox="0 0 600 720" preserveAspectRatio="none" aria-hidden="true">
        <defs><pattern id="fc-turf-${compact ? 'c' : 'f'}" width="600" height="120" patternUnits="userSpaceOnUse"><rect width="600" height="60" fill="#103925"/><rect y="60" width="600" height="60" fill="#0d3120"/></pattern></defs>
        <rect width="600" height="720" fill="url(#fc-turf-${compact ? 'c' : 'f'})"/>
        <rect x="18" y="18" width="564" height="684" fill="none" stroke="rgba(255,255,255,.26)" stroke-width="2.5"/>
        <line x1="18" y1="360" x2="582" y2="360" stroke="rgba(255,255,255,.26)" stroke-width="2.5"/>
        <circle cx="300" cy="360" r="74" fill="none" stroke="rgba(255,255,255,.26)" stroke-width="2.5"/>
        <circle cx="300" cy="360" r="4" fill="rgba(255,255,255,.35)"/>
        <rect x="140" y="18" width="320" height="106" fill="none" stroke="rgba(255,255,255,.26)" stroke-width="2.5"/>
        <rect x="218" y="18" width="164" height="42" fill="none" stroke="rgba(255,255,255,.22)" stroke-width="2"/>
        <rect x="140" y="596" width="320" height="106" fill="none" stroke="rgba(255,255,255,.26)" stroke-width="2.5"/>
        <rect x="218" y="660" width="164" height="42" fill="none" stroke="rgba(255,255,255,.22)" stroke-width="2"/>
      </svg>
      ${cardsHtml}
    </div>
    <div class="fc-bench" role="region" aria-label="Substitutes bench">
      <div class="fc-bench-head"><span>SUBSTITUTES BENCH</span><small>${benchFilled}/${benchCount} subs</small></div>
      <div class="fc-bench-row">${benchCardsHtml}</div>
    </div>
  </div>`;
}

function lobby(v: View) {
  const h = v.you === v.host;
  const link = inviteUrl(v.code);
  const allOnline = v.players.every(p => p.on);
  const hostName = v.players[v.host]?.name || 'the host';
  const football = isFootballTheme(v.theme);
  const slots = v.slots || (football ? FOOTBALL_SQUAD_SIZE : 4);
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
        ? `${esc(v.theme)} has ${themeCount} items (${needSlots} needed for ${v.players.length} players).`
        : h
          ? 'You are the host. Start when everyone is in.'
          : `Waiting for ${esc(hostName)} to start.`;

  const sizeSection = `<h3 class="sec-h-sm">Format</h3><div class="chips"><span class="chip fc-mode-pill" aria-pressed="true">${
    football ? `XI + 3 Bench · ${FOOTBALL_SQUAD_SIZE} players · $${FOOTBALL_BUDGET} · Drag &amp; Drop Pitch` : 'Classic · 4 picks · $20'
  }</span></div>`;

  return `<div class="wrap">${bar(
    `<button class="btn ghost sm" id="help-btn" data-a="help">How to play</button><button class="btn ghost sm" id="leave-btn" data-a="leave">Leave</button>`,
  )}<div class="two"><div class="panel lobby-settings">
<div class="invite-card">
  <div class="invite-code-col">
    <p class="eyebrow">Room code</p>
    <div class="code-row"><div class="code">${v.code}</div><button class="btn ghost sm" id="copy-code" data-a="copy-code">${copyFeedback === 'code' ? 'Copied!' : 'Copy'}</button></div>
  </div>
  <div class="invite-box"><label class="eyebrow" for="inv-url">Invite link</label><div class="invite-row"><input id="inv-url" readonly value="${esc(link)}" aria-label="Invite link"><button class="btn sm" id="copy-link" data-a="copy-link">${copyFeedback === 'link' ? 'Copied!' : 'Copy link'}</button>${
    typeof navigator.share === 'function' ? '<button class="btn ghost sm" id="share-btn" data-a="share">Share</button>' : ''
  }</div></div>
</div>
<div class="sec-row"><h2 class="sec-h">Category</h2><span class="mute">${h ? 'Pick what the table bids on' : `${esc(hostName)} picks the category`}</span></div><div class="theme-picker" role="group" aria-label="Category">${v.themes
    .map((t, k) => {
      const cover = themeCover(t);
      return `<button class="theme-tile" id="theme-${k}" aria-pressed="${t === v.theme}" ${h ? `data-a="theme" data-v="${esc(t)}"` : 'disabled'}>${
        cover ? `<img src="./${esc(cover)}" alt="" loading="lazy" decoding="async">` : `<span class="theme-tile-mono">${esc(t.slice(0, 2))}</span>`
      }<span class="theme-tile-name">${esc(t)}</span><small>${getThemeItems(t).length}</small></button>`;
    })
    .join('')}</div>
<p class="eyebrow preview-label">A few lots in ${esc(v.theme)}</p>
<div class="theme-preview">${previewList.map(n => `<figure>${lotArt(n, v.theme)}<figcaption>${esc(n)}</figcaption></figure>`).join('')}</div>
${sizeSection}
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
      const badgeClass = i === v.host ? 'st-pill host' : p.reconnecting ? 'st-pill warn' : !p.on ? 'st-pill off' : 'st-pill';
      const badgeText = i === v.host ? 'Host' : p.reconnecting ? 'Reconnecting…' : !p.on ? 'Offline' : 'Ready';
      return `<li class="${!p.on ? 'dim' : ''}"><span class="p-id">${avatar(p.name)}<span>${esc(p.name)}${i === v.you ? ' <span class="badge-you">You</span>' : ''}</span></span><span class="p-meta"><span class="${badgeClass}">${badgeText}</span>${h && i !== v.you ? `<button class="link-btn" id="kick-${i}" data-a="kick" data-v="${i}">Remove</button>` : ''}</span></li>`;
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
  const maxSlots = v.slots || (isFootballTheme(v.theme) ? FOOTBALL_SQUAD_SIZE : 4);
  if (!me || me.slots.length >= maxSlots || v.sold) return '';
  const turn = v.turn === v.you;
  const leading = v.lead === v.you;
  const canPrePass = !leading && !me.passed;
  const passing = pendingBtn === 'bid-pass';
  const bidding = pendingBtn === 'bid-go';

  if (me.passed) {
    return `<section class="bid-console passed"><div class="ctl-status"><span class="st-pill">Passed</span><span class="mute">You passed on this lot — watching the table finish.</span></div></section>`;
  }

  const turnHeader = turn
    ? `<div class="turn-banner">Your turn to bid or pass</div>`
    : leading
      ? `<div class="ctl-status"><span class="st-pill lead">Leading</span><span class="mute">You hold the highest bid — waiting for ${v.turn >= 0 ? esc(labels[v.turn]) : 'others'}.</span></div>`
      : v.turn >= 0
        ? `<div class="ctl-status"><span class="st-pill">On deck</span><span class="mute">Waiting for ${esc(labels[v.turn])}${v.players[v.turn].reconnecting ? ' (reconnecting…)' : ''}.</span></div>`
        : '';

  const passLabel = passing ? 'Passing…' : turn ? 'Pass' : leading ? 'Leading' : 'Pass early';

  if (v.cap <= v.bid) {
    return `<section class="bid-console${turn ? ' active' : ''}"><div class="bid-console-top">${turnHeader}<span class="mute">Max bid <b>$${v.cap}</b> ($1 kept per empty slot)</span></div><div class="ctl"><div class="btns single"><button class="btn ghost${passing ? ' busy' : ''}" id="bid-pass" data-a="pass" ${canPrePass && !passing ? '' : 'disabled'}>${passLabel}</button></div></div></section>`;
  }

  const minBid = v.bid + 1;
  const highBudget = (v.budget || 20) >= 80;
  const quick =
    v.cap > minBid
      ? `<div class="qstep"><button class="qbtn" id="bid-q2" data-a="q2" ${amt >= v.cap ? 'disabled' : ''}>+$2</button><button class="qbtn" id="bid-q5" data-a="q5" ${amt >= v.cap ? 'disabled' : ''}>+$5</button>${
          highBudget ? `<button class="qbtn" id="bid-q10" data-a="q10" ${amt >= v.cap ? 'disabled' : ''}>+$10</button>` : ''
        }<button class="qbtn" id="bid-max" data-a="qmax" ${amt >= v.cap ? 'disabled' : ''}>Max $${v.cap}</button></div>`
      : '';

  return `<section class="bid-console${turn ? ' active' : ''}">
    <div class="bid-console-top">${turnHeader}<span class="ctl-cap">Budget <b>$${me.money}</b> · Max bid <b>$${v.cap}</b></span></div>
    <div class="ctl ctl-bar">
      <div class="ctl-adjust">
        <div class="step"><button id="bid-dec" data-a="dec" aria-label="Lower bid" ${amt <= minBid ? 'disabled' : ''}>-</button><output id="bid-amt">$${amt}</output><button id="bid-inc" data-a="inc" aria-label="Raise bid" ${amt >= v.cap ? 'disabled' : ''}>+</button></div>
        ${quick}
      </div>
      <div class="btns"><button class="btn${bidding ? ' busy' : ''}" id="bid-go" data-a="bid" ${turn && !bidding && !passing ? '' : 'disabled'}>${bidding ? 'Bidding…' : `Bid $${amt}`}</button><button class="btn ghost${passing ? ' busy' : ''}" id="bid-pass" data-a="pass" title="${turn ? 'Pass on this lot' : leading ? 'You hold the highest bid' : 'Pass before your turn so others do not wait on you'}" ${canPrePass && !bidding && !passing ? '' : 'disabled'}>${passLabel}</button></div>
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
  for (const id of ['bid-inc', 'bid-q2', 'bid-q5', 'bid-q10', 'bid-max']) {
    const el = document.getElementById(id) as HTMLButtonElement | null;
    if (el) el.disabled = amt >= V.cap;
  }
  return true;
}

function panel(v: View, p: View['players'][0], i: number, label: string) {
  const maxSlots = v.slots || (isFootballTheme(v.theme) ? FOOTBALL_SQUAD_SIZE : 4);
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

  const canSellRow = mine && v.phase === 'auction';
  const sellDisabled = !v.sold && v.lead === v.you;
  const rows = Array.from({ length: maxSlots }, (_, k) => {
    const s = p.slots[k];
    if (s) {
      const refund = Math.floor((s.p || 0) / 2);
      const sellHtml = canSellRow
        ? `<button type="button" class="pk-sell" data-a="sell" data-v="${k}" title="${
            sellDisabled ? 'Cannot sell while holding highest bid' : `Sell back for +$${refund} (50% refund)`
          }" ${sellDisabled ? 'disabled' : ''}>Sell +$${refund}</button>`
        : '';
      return `<div class="pk">${lotArt(s.t, v.theme)}<span class="pk-name">${esc(s.t)}</span><b>${s.p ? '$' + s.p : 'Free'}</b>${sellHtml}</div>`;
    }
    if (leading && !previewShown) {
      previewShown = true;
      const lotName = v.lot!.name;
      return `<div class="pk pending" role="note" aria-label="Currently leading ${esc(lotName)} at $${v.bid} — not won yet" title="Pending: ${esc(label)} holds the highest bid so far"><div class="pk-top"><span class="pending-tag">Leading</span><span class="pending-hint">if ends</span><b>$${v.bid}</b></div><div class="pk-main">${lotArt(lotName, v.theme)}<span class="pending-name">${esc(lotName)}</span></div></div>`;
    }
    return `<div class="pk e"><span class="pk-num">${String(k + 1).padStart(2, '0')}</span><span>Empty pick</span></div>`;
  }).join('');

  return `<section class="pc${turn ? ' turn' : ''}${mine ? ' mine' : ''}${leading ? ' leading' : ''}${!p.on ? ' dim' : ''}"><div class="hd"><h3>${esc(label)}</h3><b>$${p.money}</b></div><div class="st"><span class="${stClass}">${st}</span><span class="pk-meta">${v.rounds > 1 ? `${p.pts} pts · ` : ''}${p.slots.length}/${maxSlots} picks</span></div><div class="pk-list">${rows}</div></section>`;
}

function footballBidderStrip(v: View, order: number[], labels: string[]) {
  const maxSlots = v.slots || FOOTBALL_SQUAD_SIZE;
  return `<div class="fc-bidders-wrap"><div class="fc-bidders-head"><span>Table Bidders</span><small>${order.length} managers</small></div><div class="fc-bidders" aria-label="Bidders at the table">${order
    .map(i => {
      const p = v.players[i];
      const mine = i === v.you;
      const turn = v.turn === i && !v.sold;
      const lead = !v.sold && v.lead === i;
      const status = !p.on
        ? p.reconnecting
          ? 'Reconnecting'
          : 'Offline'
        : p.slots.length >= maxSlots
          ? 'Full Squad'
          : turn
            ? mine
              ? 'Your turn'
              : 'On deck'
            : lead
              ? 'Holding bid'
              : p.passed
                ? 'Passed'
                : 'Ready';
      return `<div class="fc-bidder${mine ? ' mine' : ''}${turn ? ' turn' : ''}${lead ? ' lead' : ''}${!p.on ? ' dim' : ''}">
        <div class="fc-bidder-top"><b>${esc(labels[i])}</b><span>$${p.money}</span></div>
        <div class="fc-bidder-bot"><span class="st-pill${turn ? ' turn' : lead ? ' lead' : ''}">${status}</span><small>${p.slots.length}/${maxSlots}</small></div>
      </div>`;
    })
    .join('')}</div></div>`;
}

const POOL_STATUS: Record<string, string> = { sold: 'Sold', unsold: 'Unsold', live: 'On the block', upcoming: 'Up next' };

function poolCard(item: AuctionPoolItem, theme: string, next: boolean, lotNo: number) {
  const meta = footballMeta(item.name);
  const photo = photoFor(item.name, theme);
  const label =
    item.status === 'sold'
      ? item.mine ? `Yours · $${item.price}` : `Sold · $${item.price}`
      : next ? 'Next' : item.status === 'upcoming' ? `Lot ${lotNo}` : POOL_STATUS[item.status];
  return `<li class="pool-card ${item.status}${item.mine ? ' mine' : ''}${next ? ' next' : ''}">
    <span class="pool-face">${photo ? `<img src="./${esc(photo)}" alt="" loading="lazy" decoding="async">` : `<b>${esc(shortCardName(item.name).slice(0, 2).toUpperCase())}</b>`}</span>
    <span class="pool-info"><b>${esc(item.name)}</b><small>${esc(meta.pos)} · OVR ${meta.ovr}</small></span>
    <span class="pool-st">${label}</span>
  </li>`;
}

function poolList(round: AuctionRound, theme: string) {
  const liveNow = round.pool.some(y => y.status === 'live');
  const nextIdx = round.pool.findIndex(x => x.status === 'upcoming');
  return `<ul class="pool-grid">${round.pool.map((x, k) => poolCard(x, theme, k === nextIdx && !liveNow, k + 1)).join('')}</ul>`;
}

/** The football auction's round-by-round pool, with a tab per round. */
function poolPanel(v: View) {
  const rounds = v.auctionRounds || [];
  if (!rounds.length) return '';
  const live = v.auctionRound ?? -1;
  const k = poolTab >= 0 && poolTab < rounds.length ? poolTab : Math.max(0, live);
  const round = rounds[k];
  const sold = round.pool.filter(x => x.status === 'sold').length;
  const left = round.pool.filter(x => x.status === 'upcoming' || x.status === 'live').length;
  const tabs = rounds
    .map((r, i) => `<button type="button" class="chip sm-chip" data-a="pool-tab" data-v="${i}" aria-pressed="${i === k}">${i + 1}. ${esc(r.name)}${i === live ? ' · now' : ''}</button>`)
    .join('');
  return `<section class="pool-panel" aria-label="Auction round pools">
    <div class="pool-head"><h3>Round pool</h3><div class="pool-tabs">${tabs}</div></div>
    <p class="mute pool-sum">${esc(round.blurb)} · ${round.pool.length} players · ${left} still to go · ${sold} sold</p>
    ${poolList(round, v.theme)}
  </section>`;
}

/** Shown when a new auction round starts: its whole pool, before bidding opens. */
function roundIntro(v: View) {
  const rounds = v.auctionRounds || [];
  const info = v.roundIntro!;
  const round = rounds[info.round];
  if (!round) return '';
  const secs = Math.max(0, Math.ceil(info.remainingMs / 1000));
  const pct = Math.max(0, Math.min(100, (info.remainingMs / info.durationMs) * 100));
  const h = v.you === v.host;
  const starting = pendingBtn === 'next-btn';
  const startBtn = h
    ? `<button class="btn${starting ? ' busy' : ''}" id="next-btn" data-a="next" ${starting ? 'disabled' : ''}>${starting ? 'Starting…' : 'Start bidding now'}</button>`
    : '';
  return `<section class="round-intro" aria-live="polite">
    <p class="ri-kicker">Round ${info.round + 1} of ${rounds.length}</p>
    <h2>${esc(round.name)}</h2>
    <p class="mute">${esc(round.blurb)} · ${round.pool.length} players up for auction</p>
    <div class="ri-bar" aria-hidden="true"><i style="width:${pct}%"></i></div>
    <div class="ri-go"><span>Bidding opens in ${secs}s</span>${startBtn}</div>
    ${poolList(round, v.theme)}
  </section>`;
}

function auction(v: View) {
  const l = v.lot!;
  const w = v.sold ? v.sold.w : -1;
  const P = v.players;
  const h = v.you === v.host;
  const football = isFootballTheme(v.theme);
  const { order, labels } = auctionOrderAndLabels(v);
  if (`${l.n}:${v.bid}` !== key) {
    key = `${l.n}:${v.bid}`;
    amt = v.bid + 1;
  }
  amt = Math.max(v.bid + 1, Math.min(amt, Math.max(v.cap, v.bid + 1)));
  preloadImages([l.name, ...P.flatMap(p => p.slots.filter(s => s.t).map(s => s.t))], v.theme);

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

  const fMeta = football ? footballMeta(l.name) : null;
  const lotPhotoHtml = art(l.name, v.theme);
  const heroArt =
    lotPhotoHtml ||
    (football && fMeta
      ? `<div class="art fc-crest-hero"><div class="fc-hero-shield"><span class="fc-hero-ovr">${fMeta.ovr}</span><span class="fc-hero-pos">${esc(fMeta.pos)}</span><b>${esc(
          l.name
            .split(/\s+/)
            .map(s => s[0] || '')
            .join('')
            .slice(0, 2)
            .toUpperCase(),
        )}</b><small>${fMeta.tier === 1 ? 'ICON / SUPERSTAR' : fMeta.tier === 2 ? 'STAR' : 'FIRST XI'}</small></div></div>`
      : lotArt(l.name, v.theme));
  const metaBadge =
    football && fMeta
      ? `<span class="tag">${esc(v.theme)} · ${fMeta.pos} · OVR ${fMeta.ovr}${fMeta.tier === 1 ? ' · Top Star' : ''}</span>`
      : `<span class="tag">${esc(v.theme)} · Round ${v.round}</span>`;

  const rounds = football ? v.auctionRounds || [] : [];
  const liveRound = v.auctionRound ?? -1;
  if (liveRound !== lastAuctionRound) {
    lastAuctionRound = liveRound;
    poolTab = -1;
  }
  const curRound = liveRound >= 0 ? rounds[liveRound] : null;
  const lotInRound = curRound ? curRound.pool.findIndex(x => x.name === l.name) + 1 : 0;
  const gamePill = v.rounds > 1 ? `<span class="round-pill">Game ${v.round}/${v.rounds}</span>` : '';
  const lotPill = curRound
    ? `<span class="round-pill">Round ${liveRound + 1}/${rounds.length} · ${esc(curRound.name)} · Lot ${lotInRound}/${curRound.pool.length}</span>${gamePill}`
    : `<span class="round-pill">Round ${v.round}/${v.rounds} · Lot ${String(l.n).padStart(2, '0')}/${l.of}</span>`;
  const topControls = `${lotPill}${
    h && !v.sold && !v.roundIntro
      ? `<button class="btn ghost sm${skipping ? ' busy' : ''}" id="skip-btn" data-a="skip" ${skipping ? 'disabled' : ''}>${skipping ? 'Skipping…' : 'Skip turn'}</button>`
      : ''
  }<button class="btn ghost sm" id="help-btn" data-a="help">Rules</button><button class="btn ghost sm" id="leave-btn" data-a="ask-leave">Leave</button>`;

  const heroBox = `<div class="hero${football ? ' fc-spotlight' : ''}">${heroArt}<div class="info"><div class="info-meta">${metaBadge}<span class="kick-pill${w >= 0 ? ' ok' : ''}${v.sold ? ' sold' : ''}">${kick}</span></div><p class="lot-no">Lot ${String(l.n).padStart(2, '0')} <span>of ${l.of}</span></p><h2>${esc(l.name)}</h2>${itemDescription(l.name, v.theme) ? `<p class="lot-desc">${esc(itemDescription(l.name, v.theme))}</p>` : ''}
<div class="holder"><div class="price" id="pr">${priceText}</div><div><small>${bidLabel}</small><b>${leaderText}</b></div></div>${line}${soldControls}</div></div>`;

  if (football) {
    const me = P[v.you];
    const sellBlocked = !v.sold && v.lead === v.you;
    const bidArea = v.roundIntro
      ? roundIntro(v)
      : `${heroBox}
        ${buildBidConsole(v, labels)}
        ${footballBidderStrip(v, order, labels)}
        ${poolPanel(v)}`;
    return `<div class="wrap fc-wrap">${bar(topControls)}
    <div class="fc-stage">
      <div class="fc-bid-col">
        ${bidArea}
      </div>
      <div class="fc-pitch-col">
        ${
          me
            ? renderPitch({
                player: me,
                theme: v.theme,
                interactive: true,
                title: 'Your Starting XI + Bench',
                canSell: true,
                sellDisabled: sellBlocked,
              })
            : ''
        }
      </div>
    </div>
    </div>`;
  }

  return `<div class="wrap auction-wrap">${bar(topControls)}
${heroBox}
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
  const football = isFootballTheme(v.theme);
  const waitText = waiting.length
    ? `Waiting on ${joinNames(waiting.map(p => esc(p.name) + (p.reconnecting ? ' (reconnecting)' : '')))}`
    : 'Tallying votes…';
  preloadImages(v.players.flatMap(p => p.slots.filter(s => s.t).map(s => s.t)), v.theme);

  const others = seededOrder(
    `${v.code}:${v.round}:${v.you}`,
    v.players.map((_, i) => i).filter(i => i !== v.you),
  );

  if (football) {
    if (compareIdx < 0 || !others.includes(compareIdx)) {
      compareIdx = pick >= 0 && others.includes(pick) ? pick : others[0] ?? -1;
    }
    const labelMap = new Map<number, string>();
    others.forEach((pi, idx) => labelMap.set(pi, `Lineup ${idx + 1}`));
    const voteCards = others
      .map((i, idx) => {
        const p = v.players[i];
        const avgOvr = p.slots.length
          ? Math.round(p.slots.reduce((s, x) => s + footballMeta(x.t).ovr, 0) / p.slots.length)
          : 0;
        const chosen = pick === i;
        const comparing = compareIdx === i;
        const topStars = p.slots.slice(0, 4).map(s => art(s.t, v.theme)).join('');
        return `<article class="lc${chosen ? ' win-card' : ''}${comparing ? ' comparing' : ''}" id="vote-${i}" aria-pressed="${chosen}">
          <div class="lc-head"><h3>Lineup ${idx + 1}</h3><span class="st-pill${chosen ? ' turn' : ''}">${p.formation || '4-3-3'} · OVR ${avgOvr}</span></div>
          ${topStars ? `<div class="vote-mosaic">${topStars}</div>` : ''}
          <div class="fc-vote-actions">
            <button type="button" class="btn ghost sm" data-a="compare" data-v="${i}">${comparing ? 'Comparing' : 'Compare XI'}</button>
            <button type="button" class="btn sm" data-a="vote" data-v="${i}">${chosen ? 'Voted' : 'Vote'}</button>
          </div>
          ${p.slots.slice(0, FOOTBALL_SQUAD_SIZE).map(s => `<div class="it"><span>${esc(s.t)}</span><small class="mute">${footballMeta(s.t).pos} · ${footballMeta(s.t).ovr}</small></div>`).join('')}
        </article>`;
      })
      .join('');

    const me = v.players[v.you];
    const comparePlayer = compareIdx >= 0 ? v.players[compareIdx] : null;
    const compareLabel = compareIdx >= 0 ? labelMap.get(compareIdx) || 'Opponent' : '';
    const comparePanel =
      comparePlayer && me
        ? `<section class="fc-compare-deck">
            <div class="fc-compare-col">
              ${renderPitch({
                player: comparePlayer,
                theme: v.theme,
                title: `${compareLabel} (${comparePlayer.formation || '4-3-3'})`,
                actionHtml: `<button type="button" class="btn sm" data-a="vote" data-v="${compareIdx}">${pick === compareIdx ? 'Voted for XI' : `Vote for ${compareLabel}`}</button>`,
              })}
            </div>
            <div class="fc-compare-col">
              ${renderPitch({
                player: me,
                theme: v.theme,
                interactive: true,
                title: `Your Starting XI ($${me.money} left)`,
              })}
            </div>
          </section>`
        : '';

    return `<div class="wrap fc-wrap">${bar(
      `<span class="round-pill">Round ${v.round}/${v.rounds} · ${done} of ${tot} voted</span><button class="btn ghost sm" id="help-btn" data-a="help">Rules</button><button class="btn ghost sm" id="leave-btn" data-a="ask-leave">Leave</button>`,
    )}<h2>Compare XIs &amp; vote blind</h2><p class="mute" style="margin-top:8px">Player names stay hidden during voting. Select any opponent squad to compare head-to-head with your pitch · ${waitText}</p>
    ${comparePanel}
    <h3 class="sec-h">All Anonymous Squads</h3>
    <div class="cards">${voteCards}</div></div>`;
  }

  const voteCards = others
    .map((i, idx) => {
      const p = v.players[i];
      const mosaic = `<div class="vote-mosaic">${p.slots.map(s => lotArt(s.t, v.theme)).join('')}</div>`;
      const items = p.slots.map(s => `<div class="it"><span>${esc(s.t)}</span></div>`).join('');
      const chosen = pick === i;
      return `<button class="lc" id="vote-${i}" aria-pressed="${chosen}" data-a="vote" data-v="${i}"><div class="lc-head"><h3>Lineup ${idx + 1}</h3>${chosen ? '<span class="st-pill turn">Selected</span>' : ''}</div>${mosaic}${items}</button>`;
    })
    .join('');

  const me = v.players[v.you];
  const myCard = me
    ? `<article class="lc yours"><div class="lc-head"><h3>Your lineup</h3><span class="badge-you">$${me.money} left</span></div><div class="vote-mosaic">${me.slots.map(s => lotArt(s.t, v.theme)).join('')}</div>${me.slots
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
  const football = isFootballTheme(v.theme);
  const advancing = pendingBtn === 'next-btn';
  const headline = ws_.length
    ? `${joinNames(ws_.map(i => esc(v.players[i].name)))} take${ws_.length > 1 ? '' : 's'} the round`
    : 'No votes cast this round';
  const revealedCards = o
    .map(i => {
      const p = v.players[i];
      const votes = v.votes![i];
      const isWin = v.gain![i] === 3 && top > 0;
      const isAiPick = v.aiVote === i;
      return `<article class="lc${isWin ? ' win-card' : ''}${isAiPick ? ' ai-card' : ''}"><div class="lc-head"><h3>${esc(p.name)}${i === v.you ? ' <span class="badge-you">You</span>' : ''}</h3><div class="lc-badges">${isAiPick ? '<span class="ai-vote-pill">AI Pick +1</span>' : ''}<span class="st-pill${isWin ? ' turn' : ''}">${votes} vote${votes === 1 ? '' : 's'}</span></div></div><div class="vote-mosaic">${p.slots.map(s => lotArt(s.t, v.theme)).join('')}</div>${p.slots
        .map(s => `<div class="it"><span>${esc(s.t)}</span><small class="mute">${s.p ? '$' + s.p : 'Free'}</small></div>`)
        .join('')}</article>`;
    })
    .join('');

  const aiBanner =
    typeof v.aiVote === 'number' && v.aiVote >= 0 && v.players[v.aiVote]
      ? `<aside class="ai-verdict" aria-label="AI judge verdict">
          <div class="ai-verdict-top"><span class="ai-badge">AI JUDGE · +1 EXTRA VOTE</span>${v.aiModel ? `<span class="ai-model">${esc(v.aiModel)}</span>` : ''}</div>
          <h3>AI chooses <b>${esc(v.players[v.aiVote].name)}</b>'s lineup as the best${v.aiVote === v.you ? ' <span class="badge-you">You</span>' : ''}</h3>
          ${v.aiReason ? `<p class="ai-reason">${esc(v.aiReason)}</p>` : ''}
        </aside>`
      : '';

  const winnerDisplay = ws_.length
    ? football
      ? `<div class="fc-winner-pitches">${ws_
          .map(i =>
            renderPitch({
              player: v.players[i],
              theme: v.theme,
              title: `${esc(v.players[i].name)}'s Winning XI`,
            }),
          )
          .join('')}</div>`
      : `<div class="winner-picks">${ws_
          .map(
            i =>
              `<div class="winner-block">${ws_.length > 1 ? `<div class="winner-name">${esc(v.players[i].name)}</div>` : ''}<div class="winner-lineup" aria-label="${esc(v.players[i].name)}">${v.players[i].slots
                .map(s => `<figure>${lotArt(s.t, v.theme)}<figcaption>${esc(s.t)}</figcaption></figure>`)
                .join('')}</div></div>`,
          )
          .join('')}</div>`
    : '';

  return `<div class="wrap${football ? ' fc-wrap' : ''}">${bar(
    `<span>Round ${v.round} of ${v.rounds}</span><button class="btn ghost sm" id="help-btn" data-a="help">Rules</button><button class="btn ghost sm" id="leave-btn" data-a="ask-leave">Leave</button>`,
  )}<h2>${headline}</h2>
${aiBanner}
${winnerDisplay}
<div style="margin:26px 0">${o
    .map(
      i =>
        `<div class="res"><span>${esc(v.players[i].name)}${v.aiVote === i ? ' <span class="ai-vote-pill">AI +1</span>' : ''}</span><i style="width:${top ? (v.votes![i] / top) * 100 : 0}%"></i><span class="${v.gain![i] === 3 ? 'win' : 'mute'}">${v.votes![i]} vote${v.votes![i] === 1 ? '' : 's'}, +${v.gain![i]}${v.rounds > 1 ? ` · ${v.players[i].pts} pts` : ''}</span></div>`,
    )
    .join('')}</div>
<p class="mute">3 points for most votes (including +1 AI vote), 1 for second.</p><div class="cta">${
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
  const ranks: number[] = [];
  o.forEach((i, r) => {
    ranks.push(r > 0 && v.players[i].pts === v.players[o[r - 1]].pts ? ranks[r - 1] : r + 1);
  });
  const medal = ['1st', '2nd', '3rd'];
  // Podium shows the top three in classic 2-1-3 order.
  const podiumOrder = [1, 0, 2].filter(k => k < o.length);
  const podium = `<ol class="podium" aria-label="Top three">${podiumOrder
    .map(k => {
      const i = o[k];
      const p = v.players[i];
      return `<li class="podium-step p${ranks[k]}"><div class="podium-who">${avatar(p.name)}<b>${esc(p.name)}${i === v.you ? ' <span class="badge-you">You</span>' : ''}</b><span class="pts">${p.pts} pt${p.pts === 1 ? '' : 's'}</span></div><div class="podium-block"><span>${medal[ranks[k] - 1] || ranks[k] + 'th'}</span></div></li>`;
    })
    .join('')}</ol>`;
  const rest = o.slice(3);
  return `<div class="wrap final-wrap">${bar(`<span>Final standings</span><button class="btn ghost sm" id="leave-btn" data-a="leave">Leave</button>`)}<p class="eyebrow">Final standings</p><h1 class="final-title">${headline}</h1>
${podium}
${
  rest.length
    ? `<div class="standings">${rest
        .map((i, r) => {
          const k = r + 3;
          return `<div class="res standing-row"><span class="mute">${ranks[k]}</span><span class="p-id">${avatar(v.players[i].name)}${esc(v.players[i].name)}${i === v.you ? ' <span class="badge-you">You</span>' : ''}</span><span class="mute">${v.players[i].pts} pt${v.players[i].pts === 1 ? '' : 's'}</span></div>`;
        })
        .join('')}</div>`
    : ''
}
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

function performPitchSwap(a: number, b: number) {
  if (
    !V ||
    V.phase !== 'auction' ||
    !isFootballTheme(V.theme) ||
    a === b ||
    a < 0 ||
    b < 0 ||
    a >= FOOTBALL_SQUAD_SIZE ||
    b >= FOOTBALL_SQUAD_SIZE
  ) {
    return;
  }
  const me = V.players[V.you];
  if (!me) return;
  const nextPitch = resolvePitch(me.pitch, me.slots.length, FOOTBALL_SQUAD_SIZE);
  if (nextPitch[a] < 0 && nextPitch[b] < 0) return;
  [nextPitch[a], nextPitch[b]] = [nextPitch[b], nextPitch[a]];
  me.pitch = nextPitch;
  selectedPitchIdx = -1;
  mutEpoch++;
  draw(true);
  void postAct('swap', { a, b });
}

let previousBid = '';
let previousScreen = '';
function draw(force = false) {
  applyTheme();
  if (!force && draggingPitchIdx >= 0) return;
  const renderSig = V
    ? JSON.stringify([V, pick, compareIdx, selectedPitchIdx, getThemeMode(), copyFeedback, pendingBtn])
    : pendingRejoin
      ? `rejoin/${getThemeMode()}`
      : `home/${getThemeMode()}`;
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
  clearSavedSession(V?.code || initialSession?.code);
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
  } else if (a === 'share' && V) {
    navigator
      .share({ title: 'Auction Draft', text: `Join my auction. Room ${V.code}`, url: inviteUrl(V.code) })
      .catch(() => undefined);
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
  } else if (a === 'q10' && V) {
    amt = Math.min(V.cap, amt + 10);
    if (!updateControlsInPlace()) draw();
  } else if (a === 'qmax' && V) {
    amt = V.cap;
    if (!updateControlsInPlace()) draw();
  } else if (a === 'formation' && V && raw) {
    const me = V.players[V.you];
    if (me) {
      me.formation = raw;
      if (me.slots.length) me.pitch = arrangeForFormation(me.pitch, me.slots, raw, FOOTBALL_SQUAD_SIZE);
    }
    selectedPitchIdx = -1;
    mutEpoch++;
    draw(true);
    send({ t: 'formation', v: raw });
  } else if (a === 'sell' && V && !isNaN(n)) {
    selectedPitchIdx = -1;
    mutEpoch++;
    send({ t: 'sell', v: n });
  } else if (a === 'pitch-slot' && V && !isNaN(n)) {
    const me = V.players[V.you];
    if (!me) return;
    const resolved = resolvePitch(me.pitch, me.slots.length, FOOTBALL_SQUAD_SIZE);
    if (selectedPitchIdx < 0) {
      if (resolved[n] >= 0) {
        selectedPitchIdx = n;
        draw(true);
      }
    } else if (selectedPitchIdx === n) {
      selectedPitchIdx = -1;
      draw(true);
    } else {
      performPitchSwap(selectedPitchIdx, n);
    }
  } else if (a === 'pool-tab' && !isNaN(n)) {
    poolTab = n;
    draw(true);
  } else if (a === 'compare' && !isNaN(n)) {
    compareIdx = n;
    draw(true);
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
  } else if (a === 'toggle-theme') {
    toggleThemeMode();
    draw(true);
  } else if (a === 'theme' && V && raw) {
    const slots = isFootballTheme(raw) ? FOOTBALL_SQUAD_SIZE : 4;
    V = { ...V, theme: raw, slots, budget: slots === FOOTBALL_SQUAD_SIZE ? FOOTBALL_BUDGET : 20 };
    draw();
    send({ t: 'theme', v: raw });
  } else if (a === 'rounds' && V && !isNaN(n)) {
    V = { ...V, rounds: n };
    draw();
    send({ t: 'rounds', v: n });
  } else if (a === 'vote') {
    pick = n;
    compareIdx = n;
    draw();
    send({ t: 'vote', v: n });
  } else {
    send({ t: a, v: raw !== undefined && raw !== '' && !isNaN(n) ? n : raw });
  }
});

// B bids and P passes during the auction (ignored while typing or with a dialog open).
document.addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
  const t = e.target as HTMLElement | null;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  const key = e.key.toLowerCase();
  const btn = key === 'b' ? document.getElementById('bid-go') : key === 'p' ? document.getElementById('bid-pass') : null;
  if (btn instanceof HTMLButtonElement && !btn.disabled) {
    e.preventDefault();
    btn.click();
  }
});

document.addEventListener('keydown', e => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const target = e.target as HTMLElement | null;
  if (!target || target.tagName === 'BUTTON' || target.closest('button')) return;
  const slot = target.closest<HTMLElement>('[role="button"][data-a="pitch-slot"]');
  if (!slot) return;
  e.preventDefault();
  slot.click();
});

document.addEventListener('dragstart', e => {
  const node = (e.target as HTMLElement)?.closest<HTMLElement>('[data-pitch-idx]');
  if (!node || !node.getAttribute('draggable')) return;
  draggingPitchIdx = Number(node.dataset.pitchIdx);
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(draggingPitchIdx));
  }
  node.classList.add('is-dragging');
});

document.addEventListener('dragover', e => {
  if (draggingPitchIdx < 0) return;
  const node = (e.target as HTMLElement)?.closest<HTMLElement>('[data-pitch-idx]');
  if (!node) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
  document.querySelectorAll('.fc-node.drop-over').forEach(el => {
    if (el !== node) el.classList.remove('drop-over');
  });
  node.classList.add('drop-over');
});

document.addEventListener('dragleave', e => {
  const node = (e.target as HTMLElement)?.closest<HTMLElement>('[data-pitch-idx]');
  if (node && !node.contains(e.relatedTarget as Node | null)) {
    node.classList.remove('drop-over');
  }
});

document.addEventListener('drop', e => {
  if (draggingPitchIdx < 0) return;
  const node = (e.target as HTMLElement)?.closest<HTMLElement>('[data-pitch-idx]');
  const from = draggingPitchIdx;
  draggingPitchIdx = -1;
  document.querySelectorAll('.fc-node.drop-over, .fc-node.is-dragging').forEach(el => {
    el.classList.remove('drop-over', 'is-dragging');
  });
  if (!node) return;
  e.preventDefault();
  const to = Number(node.dataset.pitchIdx);
  performPitchSwap(from, to);
});

document.addEventListener('dragend', () => {
  draggingPitchIdx = -1;
  document.querySelectorAll('.fc-node.drop-over, .fc-node.is-dragging').forEach(el => {
    el.classList.remove('drop-over', 'is-dragging');
  });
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
const releaseAliveLock = () => {
  const s = getTabSession();
  if (s?.pid) clearTabAlive(s.pid);
};
window.addEventListener('pagehide', releaseAliveLock);
window.addEventListener('beforeunload', releaseAliveLock);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') pollNow();
  else stopPolling();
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
    void rejoinSavedSession(initialSession);
  } else if (initialUrlCode && !handledInitialInvite) {
    handledInitialInvite = true;
    openInvite(initialUrlCode);
  }
}
