const { loadManifest, buildThemes } = require('../lib/images');

module.exports = async (_req, res) => {
  const manifest = loadManifest();
  const themes = buildThemes(manifest);
  res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=300');
  res.status(200).json({ byName: manifest.byName, byFolder: manifest.byFolder, themes });
};
