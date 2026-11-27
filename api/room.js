const { handle } = require('../lib/handler');

// Room-info lookup used by the invite screen: GET /api/room?code=XXXX ->
// { ok: true, code, phase, players, max: 8, host, theme } or
// { ok: false, reason: 'not-found' }. (A GET with no pid is the info mode
// of the shared handler.)
module.exports = async (req, res) => {
  const [status, json] = await handle(req.method, req.query || {}, req.body);
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).json(json);
};
