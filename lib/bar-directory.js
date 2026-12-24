// The bars the maps actually show. Accounts accept only these, under the map's own name, so nobody
// can invent a bar to farm points or attach their own text to a real one.
const data = require('../public/js/app/data.js');

const noArea = () => '';
const FEEDS = {
  'happy-hours': data.happyHours,
  quizzo: rows => data.quizzo(rows, noArea),
  'pool-bars': rows => data.pool(rows, noArea),
  'sports-bars': rows => data.sports(rows, [], noArea).items,
};
const SAME_PLACE_M = 200;
const slugify = name => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/&/g, ' and ').replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const metres = (a, b) => {
  const k = Math.PI / 180, x = (b.lng - a.lng) * k * Math.cos(a.lat * k), y = (b.lat - a.lat) * k;
  return Math.hypot(x, y) * 6371000;
};

// fetchFeed(name) resolves to the rows of GET /api/<name>. hoodOf([lat, lng]) names the neighborhood.
function createDirectory({ fetchFeed, hoodOf = noArea, ttlMs = 10 * 60_000 }) {
  let cache = null, expires = 0;

  async function load() {
    const names = Object.keys(FEEDS);
    const got = await Promise.allSettled(names.map(async n => FEEDS[n](await fetchFeed(n))));
    const failed = got.filter(g => g.status === 'rejected').length;
    if (failed === names.length) throw Object.assign(new Error('Could not check that bar just now. Try again.'), { status: 503 });
    if (failed) expires = Date.now() + 30_000;               // a feed is down: look again soon
    const bySlug = new Map();
    for (const item of got.flatMap(g => g.value || [])) {
      const slug = slugify(item.n);
      if (slug) (bySlug.get(slug) || bySlug.set(slug, []).get(slug)).push({ name: item.n, lat: item.p[0], lng: item.p[1] });
    }
    bySlug.partial = failed > 0;
    return bySlug;
  }
  const current = () => {
    if (!cache || Date.now() > expires) {
      expires = Date.now() + ttlMs;
      cache = load().catch(err => { cache = null; throw err; });
    }
    return cache;
  };

  // The nearest bar on any map with this name within 200 m, or null.
  async function find(name, lat, lng) {
    const at = { lat, lng };
    const near = ((await current()).get(slugify(name)) || []).map(bar => ({ bar, d: metres(bar, at) }))
      .filter(x => x.d <= SAME_PLACE_M).sort((a, b) => a.d - b.d)[0];
    return near ? near.bar : null;
  }

  // Every bar once, however many maps it is on, for collection totals. Refuses while a feed is down:
  // a short list would make somebody's half-finished neighborhood look complete.
  async function list() {
    const bySlug = await current();
    if (bySlug.partial) throw Object.assign(new Error('Could not load the full bar list just now. Try again in a minute.'), { status: 503 });
    return bySlug.once ||= [...bySlug].flatMap(([slug, bars]) => {
      const kept = [];
      for (const b of bars) if (!kept.some(k => metres(k, b) <= SAME_PLACE_M)) kept.push(b);
      return kept.map(b => ({ slug, name: b.name, lat: b.lat, lng: b.lng, hood: hoodOf([b.lat, b.lng]) }));
    });
  }

  return { find, list };
}

module.exports = { createDirectory, slugify, metres };
