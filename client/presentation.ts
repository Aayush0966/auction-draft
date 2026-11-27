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

export function brand() {
  return `<span class="brand">${icon('gavel')}Auction Draft</span>`;
}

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

export function home() {
  const cols = getDisplayCollections();
  const totalLots = cols.reduce((sum, c) => sum + c.lots.length, 0);
  return `<div class="home-page"><header class="top"><div class="container nav">${brand()}
    <button class="help-link" data-a="help">How to play</button></div></header>
    <main class="container"><section class="landing">
      <div class="intro">
        <h1>Seven picks.<br>Forty dollars.</h1>
        <p class="lead">Bid anonymously against your friends for seven picks, or switch to four picks in the lobby. When the auction closes, everyone votes blind for the best lineup.</p>
        <div class="actions"><button class="btn primary" data-a="open-create">Create room</button><button class="btn secondary" data-a="open-join">Join room</button></div>
        <p class="game-facts">3–8 players · One device per player</p>
      </div>
      <figure class="feature">
        <img src="./images/dream-garage/02-classic-vintage-car.webp" alt="A vintage sedan parked in the late afternoon sun" width="960" height="600" fetchpriority="high" decoding="async">
        <figcaption><strong>Classic vintage car</strong><span>Dream garage</span></figcaption>
      </figure>
    </section>
    <section class="catalog"><div class="section-title"><h2>The lot catalogue</h2><span>${totalLots} lots</span></div>
      <div class="collection-grid">${cols
        .map(
          (c, i) => `<button class="collection" data-a="collection" data-v="${i}">
        <div class="cover"><img src="./${esc(c.coverUrl)}" alt="" loading="lazy" decoding="async"></div>
        <div class="collection-label"><strong>${esc(c.title)}</strong><small>${c.lots.length} lots</small></div></button>`,
        )
        .join('')}</div>
    </section></main></div>`;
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
    content = `<h2 id="dialog-title">${esc(c.title)}</h2><p class="mute">${c.lots.length} lots in the mixed collection</p><div class="gallery">${c.lots
      .map(
        l =>
          `<figure><img loading="lazy" decoding="async" src="./${esc(l.url)}" alt=""><figcaption>${esc(l.name)}${l.description ? `<small>${esc(l.description)}</small>` : ''}</figcaption></figure>`,
      )
      .join('')}</div>`;
  } else if (action === 'help') {
    content = `<h2 id="dialog-title">How to play</h2><ol class="rules"><li><b>Gather your table.</b> Create a room and share the invite link or four-letter code with 2–7 friends.</li><li><b>Bid or pass.</b> Start each round with $40 for 7-a-side (or $20 for 4 picks). Keep at least $1 for each other empty slot — player names stay hidden while bidding.</li><li><b>Build your lineup.</b> Collect seven picks (or four). Leftover lots fill any empty slots for free.</li><li><b>Vote blind for a favorite.</b> Choose another lineup without knowing who drafted it. Most votes earns 3 points, second earns 1.</li></ol>`;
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
