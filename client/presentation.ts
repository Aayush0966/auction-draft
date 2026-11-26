import { collections, photoUrl, type Collection } from '../shared/collections';

const paths: Record<string, string> = {
  gavel: '<path d="m12.5 3 7 7-3 3-7-7zM5 21l-2-2 9-9 2 2zM13 21h8M15 18h4"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
};

export function icon(type: string) {
  return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths[type]}</svg>`;
}

export const esc = (s: unknown) =>
  String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

const photos = new Map<string, string>();
for (const collection of collections) {
  for (const lot of collection.lots) {
    photos.set(lot.name.toLowerCase(), photoUrl(collection, lot));
  }
}

const aliases: Record<string, string> = {
  'Cinema room': 'home cinema',
  'Pool': 'swimming pool',
  'Bowling lane': 'bowling alley',
  'Chinese': 'chinese takeaway',
  'Rooftop garden': 'rooftop terrace',
};

export function art(name: string) {
  const photo = photos.get(aliases[name] || name.toLowerCase());
  return photo ? `<div class="art"><img src="${photo}" alt="${esc(name)}"></div>` : '';
}

export function brand() {
  return `<span class="brand">${icon('gavel')}Auction Draft</span>`;
}

function cover(c: Collection) {
  return c.lots.find(l => l.file.slice(3) === c.cover)!;
}

export function home() {
  const garage = collections[3];
  const featured = garage.lots.find(lot => lot.file === '02-classic-vintage-car')!;
  return `<div class="home-page"><header class="top"><div class="container nav">${brand()}
    <button class="help-link" data-a="help">How to play</button></div></header>
    <main class="container"><section class="landing">
      <div class="intro">
        <h1>Four slots.<br>Twenty dollars.</h1>
        <p class="lead">Bid against your friends for four picks. When the auction closes, everyone votes for the best lineup.</p>
        <div class="actions"><button class="btn primary" data-a="open-create">Create room</button><button class="btn secondary" data-a="open-join">Join room</button></div>
        <p class="game-facts">3–8 players · One device per player</p>
      </div>
      <figure class="feature">
        <img src="${photoUrl(garage, featured)}" alt="A vintage sedan parked in the late afternoon sun" width="960" height="600" fetchpriority="high">
        <figcaption><strong>${featured.name}</strong><span>${garage.title}</span></figcaption>
      </figure>
    </section>
    <section class="catalog"><div class="section-title"><h2>The lot catalogue</h2><span>${collections.reduce((sum, c) => sum + c.lots.length, 0)} lots</span></div>
      <div class="collection-grid">${collections
        .map(
          (c, i) => `<button class="collection" data-a="collection" data-v="${i}">
        <div class="cover"><img src="${photoUrl(c, cover(c))}" alt=""></div>
        <div class="collection-label"><strong>${c.title}</strong><small>${c.lots.length} lots</small></div></button>`,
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
    const c = collections[index];
    content = `<h2 id="dialog-title">${c.title}</h2><p class="mute">20 lots in the mixed collection</p><div class="gallery">${c.lots
      .map(l => `<figure><img loading="lazy" src="${photoUrl(c, l)}" alt=""><figcaption>${esc(l.name)}</figcaption></figure>`)
      .join('')}</div>`;
  } else if (action === 'help') {
    content = `<h2 id="dialog-title">How to play</h2><ol class="rules"><li><b>Gather your table.</b> Create a room and share the invite link or four-letter code with 2–7 friends.</li><li><b>Bid or pass.</b> Start each round with $20. Keep at least $1 for each other empty slot.</li><li><b>Build your lineup.</b> Collect four picks. Leftover lots fill any empty slots for free.</li><li><b>Vote for a favorite.</b> Choose another player’s lineup. Most votes earns 3 points, second earns 1.</li></ol>`;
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
