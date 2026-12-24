// What counts as collected, and how far into each neighborhood somebody is (2026-12-24).
// Pure sums, no page and no network. Used by the app, the current site and lib/collection.test.js.
(function (root) {
  const OUTSIDE = 'Outside Philly', SAME_PLACE_M = 200;

  const metres = (a, b) => {
    const k = Math.PI / 180;
    return Math.hypot((b.lng - a.lng) * k * Math.cos(a.lat * k), (b.lat - a.lat) * k) * 6371000;
  };

  // THE rule: any star, save, wishlist or review collects a bar, once.
  // To leave wishlists out, or add another kind of mark, change this line only.
  const counts = mark => !!(mark.star || mark.save || mark.wishlist);

  // Marks and reviews in, a test out: is this bar one of them?
  function collected(marks, reviews) {
    const bySlug = new Map();
    for (const v of [...(marks || []).filter(counts), ...(reviews || [])]) (bySlug.get(v.slug) || bySlug.set(v.slug, []).get(v.slug)).push(v);
    return bar => (bySlug.get(bar.slug) || []).some(v => metres(v, bar) <= SAME_PLACE_M);
  }

  // Bars needed for each level in a neighborhood of n bars. Under 3 bars there are no levels.
  // Capped so a 52-bar neighborhood is still a realistic goal.
  function levelsFor(n) {
    if (n < 3) return [];
    const local = Math.max(2, Math.min(5, Math.ceil(n * .25)));
    const classic = Math.max(local + 1, Math.min(15, Math.ceil(n * .5)));
    const expert = Math.min(n, Math.max(classic + 1, Math.min(30, Math.ceil(n * .8))));
    const all = [['novice', 'Novice', 1], ['local', 'Local', local], ['classic', 'Classic', classic], ['expert', 'Expert', expert]];
    return all.filter(([key, , need]) => key !== 'classic' || need < expert).map(([key, label, need]) => ({ key, label, need }));
  }

  function levelOf(have, n) {
    const levels = levelsFor(n);
    return { level: levels.filter(l => have >= l.need).at(-1) || null, next: levels.find(l => have < l.need) || null, complete: n > 0 && have >= n };
  }

  // bars: [{ slug, lat, lng, hood }], each bar once. isCollected: from collected().
  function progress(bars, isCollected) {
    const hoods = new Map();
    let have = 0;
    for (const bar of bars) {
      const name = bar.hood || OUTSIDE, got = isCollected(bar);
      const h = hoods.get(name) || hoods.set(name, { name, n: 0, have: 0 }).get(name);
      h.n += 1;
      if (got) { h.have += 1; have += 1; }
    }
    return {
      have, total: bars.length,
      hoods: [...hoods.values()].map(h => ({ ...h, ...(h.name === OUTSIDE ? { level: null, next: null, complete: h.have >= h.n } : levelOf(h.have, h.n)) })),
    };
  }

  // Home first, then most collected, then biggest. "Outside Philly" is always last.
  const order = (hoods, home) => [...hoods].sort((a, b) => (b.name === home) - (a.name === home)
    || (a.name === OUTSIDE) - (b.name === OUTSIDE) || b.have - a.have || b.n - a.n || a.name.localeCompare(b.name));

  // The one thing worth celebrating between two progress() results, or null.
  function gained(before, after) {
    const old = new Map(before.hoods.map(h => [h.name, h]));
    for (const h of after.hoods) {
      const was = old.get(h.name);
      if (!was || h.have <= was.have) continue;
      const out = { hood: h.name, label: h.level?.label || '', have: h.have, n: h.n };
      if (h.complete && !was.complete && h.name !== OUTSIDE) return { type: 'complete', ...out };
      if (h.level && h.level.key !== was.level?.key) return { type: 'level', ...out };
    }
    return null;
  }

  const api = { OUTSIDE, collected, levelsFor, levelOf, progress, order, gained, metres };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.MappyCollection = api;
})(this);
