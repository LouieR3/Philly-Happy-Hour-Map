// Account state shared by the app and the current site (2026-12-24): who is signed in, their marks and
// reviews, and their collection. No page code here; pages listen with on() and draw it their way.
//
// A bar is passed in as { n: name, p: [lat, lng] }. Needs collection.js loaded first.
(function () {
  const C = window.MappyCollection;
  const slugify = name => String(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const metres = (lat1, lng1, lat2, lng2) => C.metres({ lat: lat1, lng: lng1 }, { lat: lat2, lng: lng2 });
  function index(rows) {
    const map = new Map();
    for (const r of rows) (map.get(r.slug) || map.set(r.slug, []).get(r.slug)).push(r);
    return map;
  }

  const A = { available: false, user: null, me: null, activity: { marks: [], reviews: [] }, summary: index([]), slugify, index };
  let api = '', mine = index([]), bars = null, loadingBars = null, turn = 0;
  const listeners = {};
  // change: redraw. mark: { item, kind, on }. gain: a new level or a finished neighborhood. fail: message.
  A.on = (type, fn) => { (listeners[type] ||= []).push(fn); };
  const emit = (type, detail) => (listeners[type] || []).forEach(fn => fn(detail));

  A.near = (v, item) => (item.slug ||= slugify(item.n)) === v.slug && metres(v.lat, v.lng, item.p[0], item.p[1]) <= 200;
  A.matchAll = (idx, item) => (idx.get(item.slug ||= slugify(item.n)) || []).filter(v => A.near(v, item));
  A.markOf = item => A.matchAll(mine, item)[0];
  A.reviewOf = (item, category) => (A.me?.reviews || []).find(r => r.category === category && A.near(r, item));
  A.reviewsOf = item => (A.me?.reviews || []).filter(r => A.near(r, item));
  A.isCollected = item => { const m = A.markOf(item); return !!(m && (m.star || m.save || m.wishlist)) || (A.me?.reviews || []).some(r => A.near(r, item)); };
  const bar = item => ({ name: item.n, lat: item.p[0], lng: item.p[1] });

  A.call = async (method, path, body) => {
    const send = window.authedFetch || fetch;
    const res = await send(`${api}/api/social${path}`, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'That did not work. Try again.');
    return data;
  };

  A.refreshSummary = async () => { A.summary = index((await A.call('GET', '/summary')).venues); };

  // Everything about the signed-in person. A slow answer must not undo a later sign-out.
  A.refresh = async () => {
    if (!A.available) return;
    const mineNow = ++turn;
    const [me, activity] = A.user ? await Promise.all([A.call('GET', '/me'), A.call('GET', '/friends/activity')]) : [null, { marks: [], reviews: [] }];
    if (mineNow !== turn) return;
    if (waiting.size && me && A.me) me.marks = A.me.marks;    // a press is still on its way: what is on screen is newer
    A.me = me; A.activity = activity;
    mine = index(me?.marks || []);
    if (me) A.loadBars().catch(() => {});
    emit('change');
  };

  // ── collection ──
  A.loadBars = () => {
    if (bars) return Promise.resolve(bars);
    return loadingBars ||= A.call('GET', '/bars').then(d => { bars = d.bars; emit('change'); return bars; }).finally(() => { loadingBars = null; });
  };
  A.progress = () => (bars ? C.progress(bars, C.collected(A.me?.marks, A.me?.reviews)) : null);
  const hoodName = b => b.hood || C.OUTSIDE;
  A.hoodOf = item => {                                       // the progress row for the neighborhood this bar is in
    const b = (bars || []).find(x => A.near(x, item));
    return b && A.progress().hoods.find(h => h.name === hoodName(b));
  };
  A.barsIn = name => {                                       // still to get first, then the ones you have
    const got = C.collected(A.me?.marks, A.me?.reviews);
    return (bars || []).filter(b => hoodName(b) === name).map(b => ({ ...b, got: got(b) })).sort((x, y) => x.got - y.got || x.name.localeCompare(y.name));
  };
  // Taken before a change, compared after it. Works on somebody's very first bar too, when the bar list
  // is still on its way at the moment they press.
  const snapshot = () => ({ uid: A.user?.uid, marks: (A.me?.marks || []).map(m => ({ ...m })), reviews: [...(A.me?.reviews || [])] });
  async function celebrate(was) {
    const list = await A.loadBars().catch(() => null);
    if (!list || !A.me || A.user?.uid !== was.uid) return;
    const gain = C.gained(C.progress(list, C.collected(was.marks, was.reviews)), A.progress());
    if (gain) emit('gain', gain);
  }

  // ── marks: the screen changes first, then the server is told ──
  const waiting = new Map();                                 // "bar|kind" -> number of the latest press
  const queue = new Map();                                   // bar -> its last request, so presses arrive in order
  const confirmed = new Map();                               // "bar|kind" -> what the server last agreed to
  let press = 0;
  function setLocal(item, kind, on) {
    let m = A.markOf(item);
    if (!m) A.me.marks.push(m = { ...bar(item), slug: item.slug, star: false, save: false, wishlist: false });
    m[kind] = on;
    mine = index(A.me.marks);
  }

  // `want` says on or off; without it the mark flips.
  A.toggle = async (item, kind, want) => {
    if (!A.me) await A.refresh();
    if (!A.me) return;
    item.slug ||= slugify(item.n);
    const who = A.user?.uid, place = `${item.slug}|${item.p}`, key = `${place}|${kind}`, now = !!A.markOf(item)?.[kind];
    const on = want ?? !now;
    if (on === now && !waiting.has(key)) return emit('mark', { item, kind, on, same: true });
    if (!waiting.has(key)) confirmed.set(key, now);
    const mineNow = ++press, before = snapshot();
    waiting.set(key, mineNow);
    setLocal(item, kind, on);
    emit('mark', { item, kind, on });
    const sent = (queue.get(place) || Promise.resolve()).then(() => A.call('PUT', '/marks', { ...bar(item), [kind]: on }));
    queue.set(place, sent.catch(() => {}));
    try {
      await sent;
      confirmed.set(key, on);
      if (on && waiting.get(key) === mineNow && A.user?.uid === who) celebrate(before);
    } catch (err) {
      if (waiting.get(key) === mineNow && A.user?.uid === who && A.me) {
        setLocal(item, kind, confirmed.get(key));
        emit('mark', { item, kind, on: confirmed.get(key), undone: true });
      }
      emit('fail', err.message);
    } finally {
      if (waiting.get(key) === mineNow) { waiting.delete(key); confirmed.delete(key); }
    }
  };

  // ── reviews ──
  A.saveReview = async (item, { category, rating, text }) => {
    const before = snapshot();
    const { review } = await A.call('PUT', '/reviews', { ...bar(item), category, rating, text });
    if (A.me) A.me.reviews = [...A.me.reviews.filter(r => r.id !== review.id), review];
    celebrate(before);
    await Promise.all([A.refreshSummary(), A.refresh()]).catch(() => {});   // saved already; the next load catches up
    return review;
  };
  A.deleteReview = async id => {
    await A.call('DELETE', `/reviews/${encodeURIComponent(id)}`);
    if (A.me) A.me.reviews = A.me.reviews.filter(r => r.id !== id);
    await Promise.all([A.refreshSummary(), A.refresh()]).catch(() => {});
  };
  A.setHome = async name => { await A.call('PUT', '/me', { home_hood: name }); if (A.me) A.me.profile.home_hood = name; emit('change'); };

  // Pages call this once. Sign-in itself is auth.js, which fires "auth-changed".
  A.start = async options => {
    api = options.api;
    document.addEventListener('auth-changed', async e => {
      const user = e.detail.user || null, changed = (user?.uid || null) !== (A.user?.uid || null);
      if (changed) { A.me = null; mine = index([]); waiting.clear(); confirmed.clear(); queue.clear(); }
      A.user = user;
      emit('user', { user, changed });
      try { await A.refresh(); emit('ready', user); } catch (err) { emit('fail', err.message); }
    });
    try { await A.refreshSummary(); A.available = true; } catch { A.available = false; }
    if (A.available && A.user) await A.refresh().then(() => emit('ready', A.user)).catch(err => emit('fail', err.message));
    emit('change');
  };

  window.MappyAccount = A;
})();
