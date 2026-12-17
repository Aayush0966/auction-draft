import catalog from '../shared/catalog.json';
import initialManifest from '../lib/image-manifest.json';
import { footballMeta, getFormationNodes, shortCardName } from '../shared/football';

export interface LotEntry {
  name: string;
  url: string;
  description?: string;
}

/**
 * Small, clear one-line description for an item: the theme's own entry first,
 * then any other category's entry for the same item, then a collection lot's
 * own description. Returns '' when the item has no description.
 */
export function itemDescription(name: string, theme?: string): string {
  const byTheme = (catalog as { itemDescriptions?: Record<string, Record<string, string>> }).itemDescriptions || {};
  if (theme && byTheme[theme]?.[name]) return byTheme[theme][name];
  const alias = ALIASES[String(name || '').trim().toLowerCase()];
  for (const byItem of Object.values(byTheme)) {
    if (byItem[name]) return byItem[name];
    if (alias && byItem[alias]) return byItem[alias];
  }
  for (const col of catalog.collections) {
    const lot = col.lots.find(l => l.name === name || (alias && l.name.toLowerCase() === alias));
    if (lot && 'description' in lot && lot.description) return String(lot.description);
  }
  return '';
}

const ALIASES: Record<string, string> = {
  'cinema room': 'home cinema',
  pool: 'swimming pool',
  'bowling lane': 'bowling alley',
  chinese: 'chinese takeaway',
  'rooftop garden': 'rooftop terrace',
  'take copter': 'bamboo copter',
  'bamboo copter take copter': 'bamboo copter',
  'duplication clone yourself': 'duplication',
  'your name anime movie': 'your name',
  'scar lion king': 'scar',
  'team rocket pokemon': 'team rocket',
  'deku my hero academia': 'deku',
  'tom and jerry one image together': 'tom and jerry',
  'krishna little krishna': 'krishna',
};

const paths: Record<string, string> = {
  gavel: '<path d="m12.5 3 7 7-3 3-7-7zM5 21l-2-2 9-9 2 2zM13 21h8M15 18h4"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  trophy: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6M18 9h1.5a2.5 2.5 0 0 0 0-5H18M4 22h16M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
  arrow: '<path d="M5 12h14M12 5l7 7-7 7"/>',
};

export function icon(type: string) {
  return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths[type]}</svg>`;
}

export const esc = (s: unknown) =>
  String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

function slugify(s: string) {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/^\d+[-_\s]+/, '')
    .replace(/['\u2018\u2019]/g, '')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .toLowerCase();
}

const photos = new Map<string, string>();
const byFolder = new Map<string, LotEntry[]>();
const themeItems = new Map<string, string[]>();
const preloaded = new Set<string>();

export function mergeManifest(data: {
  byName?: Record<string, string>;
  byFolder?: Record<string, LotEntry[]>;
  themes?: Record<string, string[]>;
}) {
  if (data.byName) {
    for (const [k, v] of Object.entries(data.byName)) {
      if (v) photos.set(k.toLowerCase(), v);
    }
  }
  if (data.byFolder) {
    for (const [folder, list] of Object.entries(data.byFolder)) {
      byFolder.set(folder, list);
    }
  }
  if (data.themes) {
    for (const [t, items] of Object.entries(data.themes)) {
      themeItems.set(t, items);
    }
  }
}

mergeManifest(initialManifest as { byName: Record<string, string>; byFolder: Record<string, LotEntry[]> });
for (const [t, items] of Object.entries(catalog.themes)) {
  themeItems.set(t, items);
}

export function getThemeItems(theme: string): string[] {
  return themeItems.get(theme) || [];
}

export function photoFor(name: string, theme?: string): string {
  const rawLower = String(name || '').trim().toLowerCase();
  const slug = slugify(rawLower);
  const alias = ALIASES[rawLower] || ALIASES[slug] || rawLower;
  const aliasSlug = slugify(alias);

  const folder = theme ? (catalog.themeFolders as Record<string, string> | undefined)?.[theme] : '';
  if (folder) {
    const list = byFolder.get(folder);
    if (list) {
      const hit = list.find(x => {
        const xs = slugify(x.name);
        return x.name.toLowerCase() === alias || xs === aliasSlug || xs === slug;
      });
      if (hit) return hit.url;
    }
  }

  return photos.get(alias) || photos.get(aliasSlug) || photos.get(slug) || '';
}

export function hasPhoto(name: string, theme?: string): boolean {
  return Boolean(photoFor(name, theme));
}

export function preloadImages(names: string[], theme?: string) {
  for (const name of names) {
    const photo = photoFor(name, theme);
    if (!photo || preloaded.has(photo)) continue;
    preloaded.add(photo);
    const img = new Image();
    img.src = `./${photo}`;
    img.decode?.().catch(() => {});
  }
}

export function art(name: string, theme?: string) {
  const photo = photoFor(name, theme);
  return photo
    ? `<div class="art"><img src="./${esc(photo)}" alt="${esc(name)}" decoding="sync" loading="eager"></div>`
    : '';
}

/**
 * Curated tones for lots without a photo. Each lot always gets the same tone,
 * so a name reads the same everywhere it appears.
 */
const FALLBACK_TONES = ['#7a2f2a', '#2f4b6e', '#355e4b', '#6b4e7d', '#8a6a2b', '#3e5a63', '#7b4a5c', '#4d4a42'];

function hashOf(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function monogram(name: string) {
  const words = String(name || '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .split(/[\s-]+/)
    .filter(Boolean);
  if (!words.length) return '?';
  return (words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0]).toUpperCase();
}

/**
 * The lot's photo, or a designed monogram card when there is no photo, so a
 * lineup never shows blank boxes.
 */
export function lotArt(name: string, theme?: string) {
  const photo = art(name, theme);
  if (photo) return photo;
  const tone = FALLBACK_TONES[hashOf(String(name).toLowerCase()) % FALLBACK_TONES.length];
  return `<div class="art art-fallback" style="--tone:${tone}" role="img" aria-label="${esc(name)}"><span class="af-mono">${esc(monogram(name))}</span><span class="af-name">${esc(name)}</span></div>`;
}

export function brand() {
  return `<span class="brand"><span class="brand-mark">${icon('gavel')}</span>Auction Draft</span>`;
}

export type ThemeMode = 'light' | 'dark';

let themeMode: ThemeMode = (() => {
  try {
    const saved = localStorage.getItem('ad-theme');
    if (saved === 'dark' || saved === 'light') return saved;
    if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark';
  } catch {
    // ignore storage errors
  }
  return 'light';
})();

export function getThemeMode(): ThemeMode {
  return themeMode;
}

export function applyTheme() {
  document.body.classList.toggle('dark', themeMode === 'dark');
  document.documentElement.style.colorScheme = themeMode;
}

export function toggleThemeMode(): ThemeMode {
  themeMode = themeMode === 'dark' ? 'light' : 'dark';
  try {
    localStorage.setItem('ad-theme', themeMode);
  } catch {
    // ignore storage errors
  }
  applyTheme();
  return themeMode;
}

export function themeToggleButton(btnClass = 'btn ghost sm') {
  const dark = themeMode === 'dark';
  const sun =
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>';
  const moon = '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
  return `<button type="button" class="${btnClass} theme-btn" id="theme-toggle-btn" data-a="toggle-theme" aria-pressed="${dark}" aria-label="${
    dark ? 'Switch to light mode' : 'Switch to dark mode'
  }"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${
    dark ? sun : moon
  }</svg><span>${dark ? 'Light' : 'Dark'}</span></button>`;
}

applyTheme();

interface DisplayCollection {
  folder: string;
  title: string;
  coverUrl: string;
  lots: LotEntry[];
}

/** Collections added in the latest catalogue update (marked "New" on the home page). */
const NEW_FOLDERS = new Set(['animal-kingdom', 'sports-day', 'survival-kit', 'party-planner']);

function getDisplayCollections(): DisplayCollection[] {
  const out: DisplayCollection[] = [];
  const seenFolders = new Set<string>();

  for (const col of catalog.collections) {
    seenFolders.add(col.folder);
    const diskLots = byFolder.get(col.folder);
    const lots: LotEntry[] =
      diskLots && diskLots.length
        ? diskLots.map(l => ({ ...l, description: l.description || itemDescription(l.name, col.title) || undefined }))
        : col.lots.map(l => ({
            name: l.name,
            url: `images/${col.folder}/${l.file}.webp`,
            description: 'description' in l ? String(l.description || '') || undefined : undefined,
          }));
    if (!lots.length) continue;
    const coverHit = lots.find(l => l.url.includes(col.cover)) || lots[0];
    out.push({ folder: col.folder, title: col.title, coverUrl: coverHit.url, lots });
  }

  // Also include any newly populated theme folders (Pokemon, Powers, Heroes, etc.) once images are added
  for (const [title, folder] of Object.entries(catalog.themeFolders || {})) {
    if (seenFolders.has(folder)) continue;
    seenFolders.add(folder);
    const rawLots = byFolder.get(folder) || [];
    if (!rawLots.length) continue;
    const lots = rawLots.map(l => ({ ...l, description: l.description || itemDescription(l.name, title) || undefined }));
    out.push({ folder, title, coverUrl: lots[0].url, lots });
  }

  return out;
}

const HOME_SHOWCASE_XI = [
  'Vinicius Junior',
  'Pelé',
  'Lionel Messi',
  'Jude Bellingham',
  'Rodri',
  'Kevin De Bruyne',
  'Diego Maradona',
  'Virgil van Dijk',
  'Cristiano Ronaldo',
  'Trent Alexander-Arnold',
  'Mohamed Salah',
];

function homeShowcaseCard() {
  const nodes = getFormationNodes('4-3-3');
  const pitchCards = nodes
    .map((node, idx) => {
      const player = HOME_SHOWCASE_XI[idx];
      const url = photoFor(player, 'Football players');
      const meta = footballMeta(player);
      const surname = shortCardName(player);
      return `<div class="hero-fc-node" style="left:${node.x}%;top:${node.y}%">
        <div class="hero-fc-chip">
          <span class="hero-fc-ovr">${meta.ovr}</span>
          ${url ? `<img src="./${esc(url)}" alt="${esc(player)}" width="44" height="44" decoding="async">` : ''}
          <span class="hero-fc-name">${esc(surname)}</span>
        </div>
      </div>`;
    })
    .join('');

  return `<aside class="feature fc-showcase-card" aria-label="Football XI + Bench 4-3-3 pitch preview">
    <div class="fc-showcase-head">
      <span class="fc-showcase-pill">FC SQUAD EDITION · 4-3-3</span>
      <span class="fc-showcase-budget">$120 Budget · 11 XI + 3 Bench</span>
    </div>
    <div class="fc-mini-pitch">
      <svg class="pitch-svg" viewBox="0 0 360 440" preserveAspectRatio="none" aria-hidden="true">
        <defs><pattern id="home-turf" width="360" height="80" patternUnits="userSpaceOnUse"><rect width="360" height="40" fill="#123d28"/><rect y="40" width="360" height="40" fill="#0f3523"/></pattern></defs>
        <rect width="360" height="440" fill="url(#home-turf)"/>
        <rect x="14" y="14" width="332" height="412" fill="none" stroke="rgba(255,255,255,.28)" stroke-width="2"/>
        <line x1="14" y1="220" x2="346" y2="220" stroke="rgba(255,255,255,.28)" stroke-width="2"/>
        <circle cx="180" cy="220" r="44" fill="none" stroke="rgba(255,255,255,.28)" stroke-width="2"/>
        <rect x="86" y="14" width="188" height="68" fill="none" stroke="rgba(255,255,255,.26)" stroke-width="2"/>
        <rect x="86" y="358" width="188" height="68" fill="none" stroke="rgba(255,255,255,.26)" stroke-width="2"/>
      </svg>
      ${pitchCards}
    </div>
    <figcaption><strong>Drag-and-drop Starting XI</strong><span>Blind comparison vote</span></figcaption>
  </aside>`;
}

export function home() {
  const cols = getDisplayCollections();
  const totalLots = cols.reduce((sum, c) => sum + c.lots.length, 0);
  const stageLots = cols.flatMap(c => c.lots.slice(0, 2)).slice(0, 6);
  const ticker = cols.map(c => `<span>${esc(c.title)} <b>${c.lots.length} lots</b></span>`).join('<i>◆</i>');
  return `<div class="home-page home2">
  <div class="ticker" aria-hidden="true"><div class="ticker-track">${ticker}<i>◆</i>${ticker}<i>◆</i></div></div>
  <header class="top"><div class="nav2">${brand()}<nav><a href="#modes">Modes</a><a href="#catalogue">Catalogue</a><button class="help-link" data-a="help">How to play</button>${themeToggleButton('help-link nav-theme-btn')}</nav></div></header>
  <main>
    <section class="stage">
      <div class="stage-copy">
        <p class="live-line"><span class="live-dot"></span> LIVE AUCTION · 3–8 PLAYERS · ONE ROOM CODE</p>
        <h1><span>AUCTION</span><span class="outline">DRAFT</span></h1>
        <p class="stage-lead">Every lot goes under the hammer. Outbid your friends, build the lineup nobody else saw coming, then win the blind vote.</p>
        <div class="actions"><button class="btn primary big" data-a="open-create">Open the bidding ${icon('arrow')}</button><button class="btn secondary big" data-a="open-join">${icon('users')} Join with code</button></div>
        <div class="stage-stats"><span><b>${cols.length}</b> categories</span><span><b>${totalLots}</b> lots</span><span><b>½</b> sell-back price</span></div>
      </div>
      <div class="lot-stage" aria-label="Live lot preview">
        <div class="lot-head"><span>LOT 07 / ${totalLots}</span><span class="lot-live">BIDDING OPEN</span></div>
        <div class="lot-images">${stageLots.slice(0,3).map((l,i)=>`<figure class="lot-img li${i}"><img src="./${esc(l.url)}" alt="${esc(l.name)}"><figcaption>${esc(l.name)}</figcaption></figure>`).join('')}</div>
        <div class="bid-ladder">
          <div><span>Opening</span><b>$1</b></div><div><span>Current bid</span><b class="bid-now">$14</b></div><div><span>Your budget</span><b>$20</b></div>
        </div>
        <div class="bid-bar"><span></span></div>
        <div class="bid-feed"><span>Bid $12</span><span>Bid $13</span><strong>Bid $14 — going once…</strong></div>
        <div class="sold-stamp">SOLD</div>
      </div>
    </section>

    <section class="modes" id="modes">
      <div class="modes-head"><p>01 — CHOOSE YOUR TABLE</p><h2>Two ways<br>to spend it all.</h2></div>
      <div class="mode-split">
        <article class="mode-panel mode-xi">
          <div class="mode-top"><span>FOOTBALL XI + BENCH</span><b>$120</b></div>
          <h3>Draft a<br>starting XI.</h3>
          <p>14 players. Drag them across a 4-3-3 pitch, keep 3 on the bench, survive the blind vote.</p>
          <ul><li>11 starters + 3 subs</li><li>Formation board</li><li>Up to 6 managers</li></ul>
          <button class="btn primary big" data-a="open-create">Create XI room ${icon('arrow')}</button>
        </article>
        <article class="mode-panel mode-party">
          <div class="mode-top"><span>PARTY DRAFT</span><b>$20</b></div>
          <h3>Four picks.<br>No mercy.</h3>
          <p>Any category, four lots, twenty dollars. Sell a mistake back at half price and bid again.</p>
          <ul><li>${cols.length} categories</li><li>Sell-back at ½ price</li><li>AI judge +1 vote</li></ul>
          <button class="btn secondary big" data-a="open-create">Create party room ${icon('arrow')}</button>
        </article>
      </div>
    </section>

    <section class="round">
      <p class="round-kicker">02 — ONE ROUND</p>
      <ol class="round-steps">
        <li><span>01</span><h3>Bid</h3><p>Lots appear one by one. Raise, pass early, or let a rival overpay.</p></li>
        <li><span>02</span><h3>Build</h3><p>Fill your four slots or your XI. Sell back at half price when plans change.</p></li>
        <li><span>03</span><h3>Vote blind</h3><p>Lineups face off anonymously. Most votes takes 3 points, second takes 1.</p></li>
      </ol>
    </section>

    <section class="catalog2" id="catalogue">
      <div class="catalog2-head"><div><p>03 — THE CATALOGUE</p><h2>${totalLots} lots.<br>Pick your poison.</h2></div><span>Tap a category to inspect every lot</span></div>
      <div class="index-list">${cols.map((c,i)=>`<button class="index-row" data-a="collection" data-v="${i}">
        <span class="index-no">${String(i+1).padStart(2,'0')}</span>
        <span class="index-thumb"><img src="./${esc(c.coverUrl)}" alt="" loading="lazy" decoding="async"></span>
        <span class="index-title">${esc(c.title)}${NEW_FOLDERS.has(c.folder)?'<em>New</em>':''}</span>
        <span class="index-count">${c.lots.length} lots</span>
        <span class="index-arrow">${icon('arrow')}</span></button>`).join('')}</div>
    </section>

    <section class="final-cta">
      <p>THE HAMMER IS WAITING</p><h2>Your table.<br>Your prices.</h2>
      <div class="actions"><button class="btn primary big" data-a="open-create">Create room ${icon('arrow')}</button><button class="btn secondary big" data-a="open-join">Join room</button></div>
    </section>
    <footer class="site-foot"><span>${brand()}</span><span class="mute">Bid · Build · Vote blind</span></footer>
  </main></div>`;
}

export interface DialogExtras {
  code?: string;
  subtitle?: string;
}

const dialog = document.getElementById('dialog') as HTMLDialogElement;
export function isRoomDialogOpen() {
  return dialog.open && Boolean(dialog.querySelector('form[data-room]'));
}
export function closeDialog() {
  if (dialog.open) dialog.close();
}

export function showDialog(action: string, name: string, index: number, extras: DialogExtras = {}) {
  let content: string;
  if (action === 'collection') {
    const cols = getDisplayCollections();
    const c = cols[index] || cols[0];
    content = `<h2 id="dialog-title">${esc(c.title)}</h2><p class="mute">${c.lots.length} lots in this category</p><div class="gallery">${c.lots
      .map(
        l =>
          `<figure><img loading="lazy" decoding="async" src="./${esc(l.url)}" alt=""><figcaption>${esc(l.name)}${l.description ? `<small>${esc(l.description)}</small>` : ''}</figcaption></figure>`,
      )
      .join('')}</div>`;
  } else if (action === 'help') {
    content = `<h2 id="dialog-title">How to play</h2><ol class="rules"><li><b>Gather your table.</b> Create a room and share the invite link or code with 2–7 friends (up to 6 managers in Football XI + Bench).</li><li><b>Bid, pass early, or sell back.</b> Football drafts 14 players (11 starters + 3 bench) with <b>$120</b>; other categories draft 4 picks with <b>$20</b>. Pass anytime before your turn, or sell won picks back for half price to free budget and slots.</li><li><b>Manage your XI &amp; Bench.</b> Drag and drop drafted footballers across <b>4-3-3</b> and your 3-slot <b>Bench</b> (or switch formations) while the room bids. Leftovers fill empty spots for free.</li><li><b>Compare &amp; vote blind.</b> Choose another lineup without knowing who drafted it, plus an impartial <b>AI Judge (+1 extra vote)</b>. Most votes earns 3 points, second earns 1.</li></ol>`;
  } else if (action === 'confirm-leave') {
    content = `<h2 id="dialog-title">Leave this table?</h2><p class="mute">The round is still underway. Your seat will be marked offline unless you rejoin with the link.</p><div class="actions" style="margin-top:22px"><button class="btn primary" data-a="confirm-leave">Leave table</button><button class="btn secondary" data-a="dismiss">Stay</button></div>`;
  } else {
    const join = action === 'open-join';
    const prefill = esc(extras.code || '');
    const label = join ? (prefill ? `Join room ${prefill}` : 'Join room') : 'Create room';
    const sub = extras.subtitle
      ? esc(extras.subtitle)
      : join
        ? 'Enter the code or paste an invite link from your host.'
        : 'Start a table and invite your friends.';
    content = `<h2 id="dialog-title">${label}</h2><p class="mute">${sub}</p>
    <form data-room="${join ? 'join' : 'create'}"><label for="nm">Your name</label><input name="name" id="nm" autocomplete="nickname" maxlength="14" required value="${esc(name)}" placeholder="Your name" autofocus>
    ${join ? `<label for="cd">Room code</label><input id="cd" name="code" maxlength="4" minlength="4" required value="${prefill}" placeholder="ABCD" autocapitalize="characters" autocomplete="off">` : ''}
    <p class="form-error" role="alert" hidden></p><button class="btn primary">${join ? 'Join room' : 'Create room'}</button></form>`;
  }
  dialog.classList.toggle('wide', action === 'collection');
  dialog.innerHTML = `<button class="close-dialog" aria-label="Close" data-a="dismiss">${icon('close')}</button>${content}`;
  dialog.showModal();
  dialog.scrollTop = 0;
  const focusEl = dialog.querySelector<HTMLElement>('[autofocus]');
  focusEl?.focus();
}

dialog.addEventListener('click', e => {
  if (e.target === dialog) {
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeDialog();
  }
});

// Cleanly remove broken images instead of showing a broken image icon
document.addEventListener(
  'error',
  e => {
    const img = e.target as HTMLImageElement | null;
    if (!img || img.tagName !== 'IMG') return;
    const artBox = img.closest('.art');
    if (artBox) artBox.remove();
    else img.remove();
  },
  true,
);
