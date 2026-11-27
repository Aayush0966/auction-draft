'use strict';

const fs = require('fs');
const path = require('path');

const IMAGE_EXTS = new Set(['.webp', '.png', '.jpg', '.jpeg', '.gif', '.avif', '.svg']);
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_IMAGES = path.join(ROOT, 'public', 'images');
const MANIFEST_PATH = path.join(ROOT, 'lib', 'image-manifest.json');
const CATALOG = require('../shared/catalog.json');

const ALIASES = {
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

function slugify(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/^\d+[-_\s]+/, '')
    .replace(/['\u2018\u2019]/g, '')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .toLowerCase();
}

function titleFromFile(file) {
  const clean = String(file || '')
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/^\d+[-_\s]+/, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  if (!clean) return 'Lot';
  return clean.replace(/\b[a-z]/g, c => c.toUpperCase());
}

function collectImages(dir, relBase = '') {
  const out = [];
  const items = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  for (const e of items) {
    const nextRel = relBase ? `${relBase}/${e.name}` : e.name;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...collectImages(full, nextRel));
    else if (e.isFile() && IMAGE_EXTS.has(path.extname(e.name).toLowerCase())) out.push(nextRel);
  }
  return out;
}

function scanImagesFromDisk() {
  const byFolder = {};
  const byName = {};

  for (const col of CATALOG.collections) {
    byFolder[col.folder] = [];
    for (const lot of col.lots) {
      const rel = `images/${col.folder}/${lot.file}.webp`;
      const key = lot.name.toLowerCase();
      if (!byName[key]) byName[key] = rel;
      byFolder[col.folder].push({ name: lot.name, url: rel });
    }
  }

  if (fs.existsSync(PUBLIC_IMAGES)) {
    const dirs = fs.readdirSync(PUBLIC_IMAGES, { withFileTypes: true });
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const folder = d.name;
      const fullDir = path.join(PUBLIC_IMAGES, folder);
      const entries = collectImages(fullDir);

      if (!entries.length) {
        if (!byFolder[folder]) byFolder[folder] = [];
        continue;
      }

      const knownSlugToName = new Map();
      const knownCol = CATALOG.collections.find(c => c.folder === folder);
      if (knownCol) {
        for (const lot of knownCol.lots) {
          knownSlugToName.set(slugify(lot.name), lot.name);
        }
      }
      for (const [themeName, themeFolder] of Object.entries(CATALOG.themeFolders || {})) {
        if (themeFolder === folder && Array.isArray(CATALOG.themes[themeName])) {
          for (const item of CATALOG.themes[themeName]) {
            knownSlugToName.set(slugify(item), item);
          }
        }
      }

      byFolder[folder] = [];
      for (const file of entries) {
        const base = path.posix.basename(file);
        const slug = slugify(base);
        const displayName = knownSlugToName.get(slug) || titleFromFile(base);
        const rel = `images/${folder}/${file}`;
        byFolder[folder].push({ name: displayName, url: rel });
        if (!byName[displayName.toLowerCase()]) byName[displayName.toLowerCase()] = rel;
        if (slug && !byName[slug]) byName[slug] = rel;
      }
    }
  }

  return { byName, byFolder };
}

function loadManifest() {
  if (fs.existsSync(PUBLIC_IMAGES)) {
    return scanImagesFromDisk();
  }
  try {
    return require('./image-manifest.json');
  } catch {
    // fall through
  }
  return scanImagesFromDisk();
}

function writeManifest() {
  const data = scanImagesFromDisk();
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(data, null, 2) + '\n');
  return data;
}

function buildThemes(manifest) {
  const m = manifest || loadManifest();
  const themes = {};

  const mixed = [];
  const mixedSeen = new Set();
  for (const list of Object.values(m.byFolder || {})) {
    for (const entry of list) {
      const k = slugify(entry.name);
      if (!mixedSeen.has(k)) {
        mixedSeen.add(k);
        mixed.push(entry.name);
      }
    }
  }
  themes['Mixed collection'] = mixed;

  for (const [themeName, baseList] of Object.entries(CATALOG.themes)) {
    const folder = CATALOG.themeFolders?.[themeName];
    const extra = folder && Array.isArray(m.byFolder?.[folder]) ? m.byFolder[folder].map(x => x.name) : [];
    const merged = [];
    const seen = new Set();
    for (const name of [...baseList, ...extra]) {
      const k = slugify(name);
      if (!seen.has(k)) {
        seen.add(k);
        merged.push(name);
      }
    }
    themes[themeName] = merged;
  }

  return themes;
}

function lookupPhoto(manifest, itemName, themeName) {
  const m = manifest || loadManifest();
  const rawLower = String(itemName || '').trim().toLowerCase();
  const slug = slugify(rawLower);
  const alias = ALIASES[rawLower] || ALIASES[slug] || rawLower;
  const aliasSlug = slugify(alias);

  const folder = themeName ? CATALOG.themeFolders?.[themeName] : '';
  if (folder && Array.isArray(m.byFolder?.[folder])) {
    const list = m.byFolder[folder];
    const hit = list.find(x => {
      const xs = slugify(x.name);
      return x.name.toLowerCase() === alias || xs === aliasSlug || xs === slug;
    });
    if (hit) return hit.url;
  }

  return m.byName[alias] || m.byName[aliasSlug] || m.byName[slug] || '';
}

module.exports = {
  IMAGE_EXTS,
  ALIASES,
  slugify,
  loadManifest,
  writeManifest,
  buildThemes,
  lookupPhoto,
};
