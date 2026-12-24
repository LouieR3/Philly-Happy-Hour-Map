// Local preview of public/app.html with accounts: node dev/app-local.js  ->  http://localhost:3000/app.html
//
// Nothing here touches your database or Firebase. Accounts live in memory and vanish on restart,
// sign-in is fake (/js/auth.js is replaced by dev/auth-stub.js), and the map feeds are read with
// plain GETs from the live API. It listens on this computer only, because anyone can be anyone.
const fs = require('fs');
const path = require('path');
const express = require('express');
const { createSocialRouter, memoryStore } = require('../lib/social');
const { createDirectory } = require('../lib/bar-directory');
const { createSubmissionsRouter, memorySubmissions } = require('../lib/submissions');
const { createNotifier } = require('../lib/notify');
const hoodOf = require('../lib/hoods');

const PORT = Number(process.env.PORT) || 3000;
const LIVE = 'https://philly-happy-hour-map-production.up.railway.app';
const FEEDS = ['happy-hours', 'quizzo', 'pool-bars', 'sports-bars', 'sports-teams', 'bars'];

const userOf = req => {
  const m = /^Bearer test:([a-z0-9-]+):(.*)$/.exec(req.headers.authorization || '');
  return m ? { uid: m[1], name: decodeURIComponent(m[2]) } : null;
};
const app = express();
app.use(express.json());
app.get('/js/auth.js', (req, res) => res.sendFile(path.join(__dirname, 'auth-stub.js')));

// The pages call http://localhost:3000. When that port is taken and this runs on another, send them here.
if (PORT !== 3000) {
  app.get(/\.(js|html)$|\/$/, (req, res, next) => {
    const file = path.join(__dirname, '..', 'public', req.path.endsWith('/') ? `${req.path}index.html` : req.path);
    if (!file.startsWith(path.join(__dirname, '..', 'public'))) return next();
    fs.readFile(file, 'utf8', (err, body) => (err ? next() : res.type(path.extname(file) || 'html').send(body.replaceAll('http://localhost:3000', `http://localhost:${PORT}`))));
  });
}

const cache = new Map();
for (const feed of FEEDS) {
  app.get(`/api/${feed}`, async (req, res) => {
    try {
      if (!cache.has(feed)) {
        const live = await fetch(`${LIVE}/api/${feed}`);
        if (!live.ok) throw new Error(`live API answered ${live.status}`);
        cache.set(feed, await live.json());
      }
      res.json(cache.get(feed));
    } catch (err) { res.status(502).json({ error: err.message }); }
  });
}

// Two made-up people so reviews, friends and the leaderboard have something in them.
const SENT = { 'demo-pat': { added: 4, edits: 6, pending: 0 }, 'demo-sam': { added: 1, edits: 2, pending: 1 } };
const pass = (req, res, next) => next();
const greeted = new Set(Object.keys(SENT));
app.use('/api/social', (req, res, next) => {                // Pat asks each new tester to be friends
  const user = userOf(req);
  if (user && req.method === 'GET' && req.path === '/me' && !greeted.has(user.uid)) {
    greeted.add(user.uid);
    res.on('finish', async () => {
      const me = await (await fetch(`http://127.0.0.1:${PORT}/api/social/me`, { headers: { authorization: req.headers.authorization } })).json();
      await as('pat', 'POST', '/friends', { to: me.profile.handle });
      console.log('[local] Pat sent a friend request to', me.profile.handle);
    });
  }
  next();
});
const requireUser = (req, res, next) => {
  const user = userOf(req);
  if (!user) return res.status(401).json({ error: 'Sign in first.' });
  req.firebaseUser = user; next();
};
const directory = createDirectory({ hoodOf, fetchFeed: async name => {
  const res = await fetch(`http://127.0.0.1:${PORT}/api/${name}`);
  if (!res.ok) throw new Error(`${name} feed answered ${res.status}`);
  return res.json();
} });
app.use('/api/social', createSocialRouter({
  store: memoryStore(), findBar: directory.find, listBars: directory.list, hoods: hoodOf.names,
  requireUser,
  optionalUser: async req => userOf(req),
  requireAdmin: (req, res) => res.status(401).json({ error: 'No admin in the local preview.' }),
  readLimit: pass, writeLimit: pass,
  contributions: async uids => new Map(uids.map(u => [u, SENT[u] || { added: 0, edits: 0, pending: 0 }])),
}));
// Submissions stay in memory, and the email that would go out is printed here.
for (const route of ['search-bars', 'geocode', 'bar-photos']) {   // read-only lookups, answered by the live API
  app.get(`/api/${route}`, async (req, res) => {
    try {
      const live = await fetch(`${LIVE}${req.originalUrl}`);
      res.status(live.status).json(await live.json());
    } catch (err) { res.status(502).json({ error: err.message }); }
  });
}
app.use(createSubmissionsRouter({
  store: memorySubmissions(), requireUser, limit: pass,
  notify: createNotifier({ to: 'owner@example.com', from: 'preview', adminUrl: `http://localhost:${PORT}/admin.html` }),
  findTarget: async (map, id) => {
    const row = (cache.get(map === 'qz' ? 'quizzo' : 'pool-bars') || []).find(r => r._id === id);
    return row && { name: row.BUSINESS || row.Name, values: row };
  },
  lookupPool: async () => null, hoodOf,
}));
app.use(express.static(path.join(__dirname, '..', 'public')));

async function as(who, method, route, body) {
  return fetch(`http://127.0.0.1:${PORT}/api/social${route}`, {
    method, body: body && JSON.stringify(body),
    headers: { authorization: `Bearer test:demo-${who}:${who[0].toUpperCase()}${who.slice(1)}`, 'content-type': 'application/json' },
  });
}

async function seed() {
  await as('pat', 'PUT', '/me', { handle: 'pat_demo', display_name: 'Pat (demo)', show_on_leaderboard: true });
  await as('sam', 'PUT', '/me', { handle: 'sam_demo', display_name: 'Sam (demo)', show_on_leaderboard: true });
  const rows = await (await fetch(`http://127.0.0.1:${PORT}/api/happy-hours`)).json();
  const lines = ['Good bartenders and the happy hour is real.', 'Gets loud after six, worth it for the drafts.', ''];
  for (const [i, bar] of rows.slice(0, 6).entries()) {
    const at = { name: bar.name, lat: bar.lat, lng: bar.lng };
    await as(i % 2 ? 'sam' : 'pat', 'PUT', '/reviews', { ...at, category: 'hh', rating: [5, 3.5, 4.5][i % 3], text: lines[i % 3] });
    if (i < 3) await as('pat', 'PUT', '/marks', { ...at, star: true });
  }
  console.log('[local] demo people and reviews added');
}

app.listen(PORT, '127.0.0.1', () => {
  console.log(`Local preview: http://localhost:${PORT}/app.html`);
  seed().catch(err => console.error('[local] could not add demo data:', err.message));
});
