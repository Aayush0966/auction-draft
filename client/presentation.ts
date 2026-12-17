import catalog from '../shared/catalog.json';
import initialManifest from '../lib/image-manifest.json';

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
  return `<span class="brand"><span class="brand-mark">${icon('gavel')}</span>Auction <em>Draft</em></span>`;
}

export type ThemeMode = 'light' | 'dark';

let themeMode: ThemeMode = (() => {
  try {
    const saved = localStorage.getItem('ad-theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // ignore storage errors
  }
  return 'dark';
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

const PLATE_FOLDERS = ['dream-house', 'movies', 'villains', 'dream-holiday', 'heroes', 'animal-kingdom'];
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI'];

export function home() {
  const cols = getDisplayCollections();
  const totalLots = cols.reduce((sum, c) => sum + c.lots.length, 0);
  const plates = PLATE_FOLDERS.map(f => cols.find(c => c.folder === f)).filter((c): c is DisplayCollection => Boolean(c));
  const steps = [
    ['i', 'Gather', 'Open a room and share the four-letter code or invite link. Friends take their seats from their own phones.'],
    ['ii', 'Bid', 'Each lot opens at $1 and passes round the table in turn. Bid higher, or pass and watch it go.'],
    ['iii', 'Draft', 'Fill your slots before the money runs out. You can sell a pick back for half price to change direction.'],
    ['iv', 'Vote', 'Lineups are revealed and the room votes in secret. The best lineup takes the night.'],
  ];
  const nav = (label: string, id: string) => `<a href="#${id}">${label}</a>`;
  return `<div class="lp">
  <section class="lp-hero" id="top">
    <img class="lp-hero-img" src="./images/dream-garage/02-classic-vintage-car.webp" alt="" width="668" height="446" fetchpriority="high">
    <div class="lp-hero-shade"></div><div class="lp-frame"></div>
    <header class="lp-nav"><a class="lp-wordmark" href="#top">Auction <em>Draft</em></a>
      <nav>${nav('House rules', 'rules')}${nav('The sales', 'sales')}${nav('Catalogue', 'catalogue')}<button class="lp-mode" data-a="toggle-theme" aria-label="Switch colour theme for the game screens">${getThemeMode() === 'dark' ? 'Light' : 'Dark'} rooms</button><button class="lp-outline" data-a="open-join">Take a paddle</button></nav></header>
    <div class="lp-hero-body">
      <p class="lp-kicker">An evening sale for three to eight friends</p>
      <h1>Going, going,<br><em>drafted.</em></h1>
      <p class="lp-lead">Twenty dollars. Four empty slots. One gavel. Outbid your friends live, then let the room vote on whose lineup deserves the night.</p>
      <div class="lp-actions"><button class="lp-btn gold" data-a="open-create">Open an auction</button><button class="lp-btn line" data-a="open-join">Enter with a code</button></div>
    </div>
    <dl class="lp-board">
      <div><dt>Players</dt><dd>3 to 8</dd></div><div><dt>Opening bid</dt><dd>$1</dd></div>
      <div><dt>Purse</dt><dd>$20 · $120 for football</dd></div><div><dt>Catalogue</dt><dd>${cols.length} categories · ${totalLots} lots</dd></div>
    </dl>
  </section>
  <section class="lp-ivory" id="rules"><div class="lp-wrap lp-rules">
    <div class="lp-side"><p class="lp-label">I. The house rules</p><i></i></div>
    <div><p class="lp-big">Every player arrives with <em>twenty dollars</em> and four empty slots. Lots come up one at a time, opening at a dollar. Bid, or pass and sit that one out. Spend carelessly and you will watch the last great lot go to someone else.</p>
    <p class="lp-small">When the gavel has fallen on every lot, lineups are revealed and the room votes in secret. Most votes takes three points, second place takes one. No accounts, no downloads: one room code, every phone.</p></div>
  </div>
  <div class="lp-wrap lp-steps">${steps
    .map(([n, t, d]) => `<div class="lp-step"><span class="n">${n}</span><h3>${t}</h3><p>${d}</p></div>`)
    .join('')}</div></section>
  <section class="lp-sales" id="sales">
    <div class="lp-sale lp-sale-a"><img src="./images/dream-house/01-mansion.webp" alt="" decoding="async"><div class="lp-shade"></div>
      <div class="lp-sale-in"><p class="lp-label gold">The party sale</p><h2>$20.<br><em>Four lots.</em></h2><p>Choose any category, from dream houses to Pokémon. Sell a pick back at half price if you change your mind, and an AI judge may add a bonus point.</p></div></div>
    <div class="lp-sale lp-sale-b">
      <svg viewBox="0 0 300 380" aria-hidden="true"><g fill="none" stroke="#d2ab5f" stroke-width="1.5" opacity=".75"><rect x="10" y="10" width="280" height="360"/><line x1="10" y1="190" x2="290" y2="190"/><circle cx="150" cy="190" r="38"/><rect x="80" y="10" width="140" height="58"/><rect x="80" y="312" width="140" height="58"/></g><g fill="#d2ab5f"><circle cx="150" cy="345" r="5"/><circle cx="45" cy="290" r="5"/><circle cx="115" cy="300" r="5"/><circle cx="185" cy="300" r="5"/><circle cx="255" cy="290" r="5"/><circle cx="80" cy="210" r="5"/><circle cx="150" cy="195" r="5"/><circle cx="220" cy="210" r="5"/><circle cx="55" cy="100" r="5"/><circle cx="150" cy="80" r="5"/><circle cx="245" cy="100" r="5"/></g></svg>
      <div class="lp-sale-in"><p class="lp-label gold">The squad sale</p><h2>$120.<br><em>Eleven and three.</em></h2><p>A full football squad in three rounds: Legends, Superstars, then Squad players. Place them on the pitch and switch between eight formations until the votes are counted.</p></div></div>
  </section>
  <section class="lp-dark" id="catalogue"><div class="lp-wrap">
    <div class="lp-cat-head"><div><p class="lp-label gold">II. The catalogue</p><h2>Plates from<br><em>the collection.</em></h2></div><p class="lp-small">${cols.length} categories, and every lot can be previewed before the bidding starts.</p></div>
    <div class="lp-plates">${plates
      .map(
        (c, i) => `<button class="lp-plate" data-a="collection" data-v="${cols.indexOf(c)}"><img src="./${esc(c.coverUrl)}" alt="" decoding="async"><span class="cap"><b>Plate ${ROMAN[i]}</b><span>${esc(c.title)}</span></span></button>`,
      )
      .join('')}</div></div></section>
  <section class="lp-ivory" id="paddle"><div class="lp-wrap lp-paddle-row">
    <div><p class="lp-label">III. Take a paddle</p><h2 class="lp-cta">Raise it<br><em>when ready.</em></h2>
      <p class="lp-small">Your host holds a four-letter code. Enter it and you are seated. Starting the sale yourself? You are the auctioneer, and the code is yours to hand out.</p>
      <div class="lp-actions"><button class="lp-btn ink" data-a="open-create">Open an auction</button><button class="lp-btn gold" data-a="open-join">Join with a code</button></div></div>
    <div class="lp-paddle" role="img" aria-label="An auction paddle showing a room code"><i class="stick"></i><div class="face"><small>Room</small><b>ABCD</b></div></div>
  </div></section>
  <footer class="lp-foot"><p class="lp-mark">Auction <em>Draft</em></p>
    <div><span>Bid. Draft. Vote.</span><span class="links">${nav('House rules', 'rules')}${nav('The sales', 'sales')}${nav('Catalogue', 'catalogue')}</span><span>One room code, every phone</span></div></footer>
</div>`;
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
