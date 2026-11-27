'use strict';

const { writeManifest } = require('../lib/images');

const manifest = writeManifest();
const folderCount = Object.values(manifest.byFolder).filter(list => list.length > 0).length;
const imageCount = Object.values(manifest.byFolder).reduce((sum, list) => sum + list.length, 0);
console.log(`Synced ${imageCount} images across ${folderCount} folders -> lib/image-manifest.json`);
