// Accounts, lists, reviews, friends and contribution counts (2026-12-24). See design/SOCIAL.md.
//
// One router, two stores: mongoStore() in production, memoryStore() for tests and local preview.
// Rules that must hold: an account id (uid) or email never leaves the server, lists are visible
// only to accepted friends, and nobody appears on the leaderboard without turning it on.
const express = require('express');
const crypto = require('crypto');
const { slugify, metres } = require('./bar-directory');

const CATEGORIES = ['overall', 'hh', 'qz', 'pl', 'sp'];
const MAX_TEXT = 500, MAX_MARKS = 1000, MAX_REVIEWS = 1000, SAME_PLACE_M = 200;
const LIMITS = { friends: 500, pendingIn: 50 };          // pendingIn: unanswered requests one person can hold
const PAID_REVIEWS = 40;                                   // reviews earn points once per bar, up to this many bars
const CACHE_MS = 60_000;
const POINTS = { added: 10, edits: 4, reviews: 2 };
const BADGES = [
  { id: 'first', label: 'First round', hint: 'Add, fix or review one bar', need: 1, have: c => c.added + c.edits + c.reviews },
  { id: 'regular', label: 'Regular', hint: 'Write 5 reviews', need: 5, have: c => c.reviews },
  { id: 'scout', label: 'Scout', hint: 'Add 3 bars', need: 3, have: c => c.added },
  { id: 'fixer', label: 'Fixer', hint: 'Have 5 fixes approved', need: 5, have: c => c.edits },
  { id: 'legend', label: 'Local legend', hint: 'Reach 100 points', need: 100, have: c => c.points },
];

const fail = (status, message) => Object.assign(new Error(message), { status });
const cleanText = v => String(v).replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, '').trim();
const code = () => Array.from(crypto.randomBytes(8), b => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[b % 31]).join('');
const publicPerson = p => ({ handle: p.handle, display_name: p.display_name });
// A new profile's public name: first name and last initial, never an email address.
const publicName = full => {
  const [first, ...rest] = cleanText(full || '').split(/\s+/);
  if (!first || String(full).includes('@')) return 'New regular';
  return (rest.length ? `${first} ${rest.at(-1)[0]}.` : first).slice(0, 40);
};
// Keeps an expensive public answer for a minute; clear() after a change that should show at once.
const cached = make => {
  let value = null, at = 0;
  const get = () => {
    if (!value || Date.now() - at > CACHE_MS) { at = Date.now(); value = make().catch(err => { value = null; throw err; }); }
    return value;
  };
  get.clear = () => { value = null; };
  return get;
};

// ── stores ───────────────────────────────────────────────────────────────────
// Queries are plain equality; an array value means "any of these".
// Both stores refuse a second document with the same key (error code 11000).
const UNIQUE = { profiles: [['uid'], ['handle'], ['friend_code']], venues: [['slug', 'lat', 'lng']], marks: [['uid', 'venue_id']],
  reviews: [['uid', 'venue_id', 'category']], friendships: [['pair']] };
function memoryStore() {
  const tables = {};
  let seq = 0;
  const table = c => (tables[c] ||= []);
  const hit = (doc, q) => Object.entries(q).every(([k, v]) => (Array.isArray(v) ? v.includes(doc[k]) : doc[k] === v));
  return {
    find: async (c, q = {}) => table(c).filter(d => hit(d, q)).map(d => ({ ...d })),
    findOne: async (c, q) => { const d = table(c).find(x => hit(x, q)); return d ? { ...d } : null; },
    insert: async (c, doc) => {
      if (UNIQUE[c]?.some(keys => table(c).some(d => keys.every(k => d[k] === doc[k])))) throw Object.assign(new Error('duplicate'), { code: 11000 });
      const d = { ...doc, id: `m${++seq}` }; table(c).push(d); return { ...d };
    },
    update: async (c, q, set) => { const rows = table(c).filter(d => hit(d, q)); rows.forEach(d => Object.assign(d, set)); return rows.length; },
    remove: async (c, q) => { const rows = table(c); const keep = rows.filter(d => !hit(d, q)); tables[c] = keep; return rows.length - keep.length; },
  };
}

function mongoStore(connection, mongoose) {
  const S = (fields, name) => new mongoose.Schema(fields, { collection: name, versionKey: false });
  const profiles = S({ uid: String, handle: String, display_name: String, photo_url: String, friend_code: String,
    show_on_leaderboard: Boolean, share_with_friends: Boolean, home_hood: String, created_at: Date }, 'social_profiles');
  profiles.index({ uid: 1 }, { unique: true }); profiles.index({ handle: 1 }, { unique: true }); profiles.index({ friend_code: 1 }, { unique: true });
  const venues = S({ slug: String, name: String, lat: Number, lng: Number }, 'social_venues');
  venues.index({ slug: 1, lat: 1, lng: 1 }, { unique: true });
  const marks = S({ uid: String, venue_id: String, star: Boolean, save: Boolean, wishlist: Boolean, updated_at: Date }, 'social_marks');
  marks.index({ uid: 1, venue_id: 1 }, { unique: true });
  const reviews = S({ uid: String, venue_id: String, category: String, rating: Number, text: String, updated_at: Date }, 'social_reviews');
  reviews.index({ uid: 1, venue_id: 1, category: 1 }, { unique: true }); reviews.index({ venue_id: 1 });
  const friendships = S({ pair: String, from: String, to: String, status: String, created_at: Date }, 'social_friendships');
  friendships.index({ pair: 1 }, { unique: true }); friendships.index({ from: 1 }); friendships.index({ to: 1 });
  const models = {
    profiles: connection.model('SocialProfile', profiles), venues: connection.model('SocialVenue', venues),
    marks: connection.model('SocialMark', marks), reviews: connection.model('SocialReview', reviews),
    friendships: connection.model('SocialFriendship', friendships),
  };
  const query = q => {
    const out = {};
    for (const [k, v] of Object.entries(q)) {
      if (k === 'id') {
        const ids = [].concat(v).filter(x => mongoose.isValidObjectId(x));
        out._id = { $in: ids };
      } else out[k] = Array.isArray(v) ? { $in: v } : v;
    }
    return out;
  };
  const plain = d => { if (!d) return null; const { _id, ...rest } = d; return { ...rest, id: String(_id) }; };
  return {
    find: async (c, q = {}) => (await models[c].find(query(q)).lean()).map(plain),
    findOne: async (c, q) => plain(await models[c].findOne(query(q)).lean()),
    insert: async (c, doc) => plain((await models[c].create(doc)).toObject()),
    update: async (c, q, set) => (await models[c].updateMany(query(q), { $set: set })).matchedCount,
    remove: async (c, q) => (await models[c].deleteMany(query(q))).deletedCount,
  };
}

// Approved and pending submissions per person, read from the existing review queues.
// `suggestions` is the happy hour and sports list, where one collection holds both kinds.
function mongoContributions({ added, edits, suggestions }) {
  return async uids => {
    const out = new Map(uids.map(u => [u, { added: 0, edits: 0, pending: 0 }]));
    const tally = async (models, key, only = {}) => {
      for (const Model of models) {
        const rows = await Model.aggregate([
          { $match: { 'submittedBy.uid': { $in: uids }, ...only } },
          { $group: { _id: { uid: '$submittedBy.uid', status: '$status' }, n: { $sum: 1 } } },
        ]);
        for (const r of rows) {
          const c = out.get(r._id.uid); if (!c) continue;
          if (r._id.status === 'approved') c[key] += r.n;
          else if (r._id.status !== 'rejected') c.pending += r.n;
        }
      }
    };
    await tally(added, 'added'); await tally(edits, 'edits');
    if (suggestions) { await tally([suggestions], 'added', { kind: 'new' }); await tally([suggestions], 'edits', { kind: 'edit' }); }
    return out;
  };
}

// ── router ───────────────────────────────────────────────────────────────────
// findBar(name, lat, lng) resolves to the bar as the map has it, or null. See bar-directory.js.
// listBars() is every bar once with its neighborhood; hoods is every neighborhood name.
function createSocialRouter({ store, findBar, listBars, hoods = [], requireUser, optionalUser, requireAdmin, readLimit, writeLimit, contributions, limits }) {
  const max = { ...LIMITS, ...limits };
  const router = express.Router();
  const route = handler => async (req, res) => {
    try { res.json(await handler(req, res)); } catch (err) {
      const status = err.status || (err.code === 11000 ? 409 : 500);
      if (status === 500) console.error('[social]', err);
      res.status(status).json({ error: status === 500 ? 'Something went wrong on our side.' : err.code === 11000 ? 'That was just changed. Try again.' : err.message });
    }
  };
  const read = [readLimit, requireUser], write = [writeLimit, requireUser];

  async function profileFor(user, retried) {
    const found = await store.findOne('profiles', { uid: user.uid });
    if (found) return found;
    let handle, friend_code;
    do handle = `regular_${code().slice(0, 6).toLowerCase()}`; while (await store.findOne('profiles', { handle }));
    do friend_code = code(); while (await store.findOne('profiles', { friend_code }));
    return store.insert('profiles', {
      uid: user.uid, handle, friend_code, display_name: publicName(user.name),
      photo_url: /^https:\/\//.test(user.picture || '') ? user.picture : '',
      show_on_leaderboard: false, share_with_friends: true, created_at: new Date(),
    }).catch(err => {                                        // two tabs signing in at once
      if (err.code !== 11000 || retried) throw err;
      return profileFor(user, true);
    });
  }
  const me = req => profileFor(req.firebaseUser);

  async function venueFor(body) {
    const { name, lat, lng } = body || {};
    if (typeof name !== 'string' || typeof lat !== 'number' || typeof lng !== 'number') throw fail(400, 'A bar name and location are needed.');
    const bar = await findBar(cleanText(name).slice(0, 120), lat, lng);
    if (!bar) throw fail(400, 'That bar is not on the map.');
    const slug = slugify(bar.name);
    const near = (await store.find('venues', { slug })).map(v => ({ v, d: metres(v, bar) }))
      .filter(x => x.d <= SAME_PLACE_M).sort((a, b) => a.d - b.d)[0];
    if (near) return near.v;
    const doc = { slug, name: bar.name, lat: bar.lat, lng: bar.lng };
    return store.insert('venues', doc).catch(async err => {
      if (err.code !== 11000) throw err;
      return store.findOne('venues', { slug, lat: bar.lat, lng: bar.lng });
    });
  }
  // Insert, or change the existing row if another request got there first.
  const put = (c, key, fields, full = fields) => store.insert(c, { ...key, ...full }).catch(async err => {
    if (err.code !== 11000) throw err;
    await store.update(c, key, fields);
    return store.findOne(c, key);
  });
  const venueMap = async ids => new Map((await store.find('venues', { id: [...new Set(ids)] })).map(v => [v.id, v]));
  const peopleMap = async uids => new Map((await store.find('profiles', { uid: [...new Set(uids)] })).map(p => [p.uid, p]));
  const where = v => ({ venue_id: v.id, name: v.name, slug: v.slug, lat: v.lat, lng: v.lng });
  const markOut = (m, v) => ({ ...where(v), star: !!m.star, save: !!m.save, wishlist: !!m.wishlist, updated_at: m.updated_at });
  const reviewOut = (r, v) => ({ id: r.id, ...(v ? where(v) : {}), category: r.category, rating: r.rating, text: r.text, updated_at: r.updated_at });

  async function links(uid) {
    const rows = [...await store.find('friendships', { from: uid }), ...await store.find('friendships', { to: uid })];
    return rows.map(r => ({ ...r, other: r.from === uid ? r.to : r.from, outgoing: r.from === uid }));
  }
  const friendUids = async uid => (await links(uid)).filter(l => l.status === 'accepted').map(l => l.other);

  async function totals(uids) {
    const sent = await contributions(uids);
    const reviews = await store.find('reviews', { uid: uids });
    const mine = new Map(uids.map(u => [u, { n: 0, bars: new Set() }]));
    for (const r of reviews) { const m = mine.get(r.uid); if (m) { m.n += 1; m.bars.add(r.venue_id); } }
    return new Map(uids.map(uid => {
      const c = { added: 0, edits: 0, pending: 0, ...sent.get(uid) };
      c.reviews = mine.get(uid).n;
      c.points = c.added * POINTS.added + c.edits * POINTS.edits + Math.min(mine.get(uid).bars.size, PAID_REVIEWS) * POINTS.reviews;
      return [uid, c];
    }));
  }

  const summary = cached(async () => {
    const reviews = await store.find('reviews');
    const venues = await venueMap(reviews.map(r => r.venue_id));
    const out = new Map();
    for (const r of reviews) {
      const v = venues.get(r.venue_id); if (!v) continue;
      if (!out.has(v.id)) out.set(v.id, { ...where(v), ratings: {} });
      const cell = (out.get(v.id).ratings[r.category] ||= { sum: 0, n: 0 });
      cell.sum += r.rating; cell.n += 1;
    }
    for (const v of out.values()) for (const [k, c] of Object.entries(v.ratings)) v.ratings[k] = { avg: Math.round(c.sum / c.n * 10) / 10, n: c.n };
    return { venues: [...out.values()] };
  });
  const leaderboard = cached(async () => {
    const people = await store.find('profiles', { show_on_leaderboard: true });
    const sums = await totals(people.map(p => p.uid));
    return {
      people: people.map(p => { const c = sums.get(p.uid); return { ...publicPerson(p), added: c.added, edits: c.edits, reviews: c.reviews, points: c.points }; })
        .filter(x => x.points > 0).sort((a, b) => b.points - a.points).slice(0, 25),
    };
  });
  const reviewsChanged = () => { summary.clear(); leaderboard.clear(); };

  // ── my account ──
  router.get('/me', ...read, route(async req => {
    const p = await me(req);
    const [marks, reviews, rows] = await Promise.all([store.find('marks', { uid: p.uid }), store.find('reviews', { uid: p.uid }), links(p.uid)]);
    const [venues, people, sums] = await Promise.all([venueMap([...marks, ...reviews].map(x => x.venue_id)), peopleMap(rows.map(r => r.other)), totals([p.uid])]);
    const c = sums.get(p.uid);
    const person = r => ({ id: r.id, ...publicPerson(people.get(r.other) || { handle: 'gone', display_name: 'Former user' }) });
    return {
      profile: { handle: p.handle, display_name: p.display_name, photo_url: p.photo_url, friend_code: p.friend_code,
        show_on_leaderboard: p.show_on_leaderboard, share_with_friends: p.share_with_friends,
        home_hood: p.home_hood ?? null },                      // null: never asked. '': asked and skipped. Only ever sent to its owner.
      contributions: c,
      badges: BADGES.map(b => ({ id: b.id, label: b.label, hint: b.hint, need: b.need, have: Math.min(b.have(c), b.need), earned: b.have(c) >= b.need })),
      marks: marks.filter(m => venues.has(m.venue_id)).map(m => markOut(m, venues.get(m.venue_id))),
      reviews: reviews.filter(r => venues.has(r.venue_id)).map(r => reviewOut(r, venues.get(r.venue_id))),
      friends: rows.filter(r => r.status === 'accepted').map(person),
      requests: { incoming: rows.filter(r => r.status === 'pending' && !r.outgoing).map(person),
        outgoing: rows.filter(r => r.status === 'pending' && r.outgoing).map(person) },
    };
  }));

  router.put('/me', ...write, route(async req => {
    const p = await me(req), body = req.body || {}, set = {};
    if (body.display_name !== undefined) {
      const name = typeof body.display_name === 'string' ? cleanText(body.display_name).replace(/\s+/g, ' ') : '';
      if (!name || name.length > 40 || name.includes('@')) throw fail(400, 'Use a name of 1 to 40 characters, not an email address.');
      set.display_name = name;
    }
    if (body.handle !== undefined) {
      if (typeof body.handle !== 'string' || !/^[a-z0-9_]{3,20}$/.test(body.handle)) throw fail(400, 'Handles are 3 to 20 lower case letters, numbers or underscores.');
      const taken = await store.findOne('profiles', { handle: body.handle });
      if (taken && taken.uid !== p.uid) throw fail(409, 'That handle is taken.');
      set.handle = body.handle;
    }
    if (body.home_hood !== undefined) {
      if (body.home_hood !== '' && !hoods.includes(body.home_hood)) throw fail(400, 'Pick a neighborhood from the list.');
      set.home_hood = body.home_hood;
    }
    for (const k of ['show_on_leaderboard', 'share_with_friends']) if (typeof body[k] === 'boolean') set[k] = body[k];
    if (Object.keys(set).length) await store.update('profiles', { uid: p.uid }, set);
    leaderboard.clear();
    return { ok: true };
  }));

  router.delete('/me', ...write, route(async req => {
    const uid = req.firebaseUser.uid;
    for (const [c, q] of [['marks', { uid }], ['reviews', { uid }], ['friendships', { from: uid }], ['friendships', { to: uid }], ['profiles', { uid }]]) {
      await store.remove(c, q);
    }
    reviewsChanged();
    return { ok: true };
  }));

  // ── lists ──
  router.put('/marks', ...write, route(async req => {
    const p = await me(req), venue = await venueFor(req.body), key = { uid: p.uid, venue_id: venue.id };
    // Write only the flags that were sent, so two quick presses cannot undo each other.
    const sent = { updated_at: new Date() }, off = { star: false, save: false, wishlist: false };
    for (const k of Object.keys(off)) if (typeof req.body[k] === 'boolean') sent[k] = req.body[k];
    if (await store.findOne('marks', key)) await store.update('marks', key, sent);
    else if (sent.star || sent.save || sent.wishlist) {
      if ((await store.find('marks', { uid: p.uid })).length >= MAX_MARKS) throw fail(400, 'Your lists are full.');
      await put('marks', key, sent, { ...off, ...sent });
    }
    const row = await store.findOne('marks', key);
    await store.remove('marks', { ...key, ...off });          // matches only a row with nothing left on it
    return { mark: markOut(row || sent, venue) };
  }));

  // ── reviews ──
  router.put('/reviews', ...write, route(async req => {
    const { category, rating, text = '' } = req.body || {};
    if (!CATEGORIES.includes(category)) throw fail(400, 'Pick what you are reviewing.');
    if (typeof rating !== 'number' || !Number.isInteger(rating * 2) || rating < 0.5 || rating > 5) throw fail(400, 'Ratings are half a star to 5 stars.');
    if (typeof text !== 'string' || text.length > MAX_TEXT) throw fail(400, `Keep the review under ${MAX_TEXT} characters.`);
    const p = await me(req), venue = await venueFor(req.body), key = { uid: p.uid, venue_id: venue.id, category };
    const doc = { rating, text: cleanText(text), updated_at: new Date() };
    const old = await store.findOne('reviews', key);
    if (old) await store.update('reviews', key, doc);
    else if ((await store.find('reviews', { uid: p.uid })).length >= MAX_REVIEWS) throw fail(400, 'That is a lot of reviews. Delete one first.');
    const saved = old ? { ...old, ...doc } : await put('reviews', key, doc);
    reviewsChanged();
    return { review: reviewOut(saved, venue) };
  }));

  router.delete('/reviews/:id', ...write, route(async req => {
    if (!await store.remove('reviews', { id: req.params.id, uid: req.firebaseUser.uid })) throw fail(404, 'Review not found.');
    reviewsChanged();
    return { ok: true };
  }));
  router.delete('/admin/reviews/:id', writeLimit, requireAdmin, route(async req => {
    if (!await store.remove('reviews', { id: req.params.id })) throw fail(404, 'Review not found.');
    reviewsChanged();
    return { ok: true };
  }));

  // ── public reading ──
  router.get('/summary', readLimit, route(() => summary()));
  router.get('/bars', readLimit, route(async () => ({ bars: await listBars() })));

  router.get('/venues/:id/reviews', readLimit, route(async req => {
    const user = await optionalUser(req);
    const reviews = await store.find('reviews', { venue_id: req.params.id });
    const friends = user ? await friendUids(user.uid) : [];
    const marks = friends.length ? await store.find('marks', { venue_id: req.params.id, uid: friends }) : [];
    const people = await peopleMap([...reviews.map(r => r.uid), ...marks.map(m => m.uid)]);
    const list = reviews.filter(r => people.has(r.uid)).map(r => ({
      ...reviewOut(r), author: publicPerson(people.get(r.uid)), mine: user?.uid === r.uid, friend: friends.includes(r.uid),
    })).sort((a, b) => b.mine - a.mine || b.friend - a.friend || new Date(b.updated_at) - new Date(a.updated_at)).slice(0, 100);
    return {
      reviews: list,
      friend_marks: marks.filter(m => people.get(m.uid)?.share_with_friends)
        .map(m => ({ ...publicPerson(people.get(m.uid)), star: !!m.star, save: !!m.save, wishlist: !!m.wishlist })),
    };
  }));

  router.get('/leaderboard', readLimit, route(() => leaderboard()));

  // ── friends ──
  router.post('/friends', ...write, route(async req => {
    const p = await me(req);
    const to = typeof req.body?.to === 'string' ? req.body.to.trim().replace(/^@/, '') : '';
    if (!to) throw fail(400, 'Enter a handle or friend code.');
    const other = await store.findOne('profiles', { friend_code: to.toUpperCase() }) || await store.findOne('profiles', { handle: to.toLowerCase() });
    if (!other) throw fail(404, 'Nobody has that handle or code.');
    if (other.uid === p.uid) throw fail(400, 'That is you.');
    const pair = [p.uid, other.uid].sort().join('|');
    const old = await store.findOne('friendships', { pair });
    if (old) {
      if (old.status === 'pending' && old.from === other.uid) { await store.update('friendships', { pair }, { status: 'accepted' }); return { status: 'accepted' }; }
      throw fail(409, old.status === 'accepted' ? 'You are already friends.' : 'You already asked them.');
    }
    if ((await links(p.uid)).filter(l => l.status === 'accepted' || l.outgoing).length >= max.friends) throw fail(400, 'Your friend list is full.');
    if ((await store.find('friendships', { to: other.uid, status: 'pending' })).length >= max.pendingIn) {
      throw fail(400, 'They have too many requests waiting. Ask them to add you instead.');
    }
    await store.insert('friendships', { pair, from: p.uid, to: other.uid, status: 'pending', created_at: new Date() });
    return { status: 'pending' };
  }));

  router.post('/friends/:id/accept', ...write, route(async req => {
    const n = await store.update('friendships', { id: req.params.id, to: req.firebaseUser.uid, status: 'pending' }, { status: 'accepted' });
    if (!n) throw fail(404, 'Request not found.');
    return { ok: true };
  }));

  router.delete('/friends/:id', ...write, route(async req => {
    const row = await store.findOne('friendships', { id: req.params.id });
    if (!row || (row.from !== req.firebaseUser.uid && row.to !== req.firebaseUser.uid)) throw fail(404, 'Not found.');
    await store.remove('friendships', { id: row.id });
    return { ok: true };
  }));

  router.get('/friends/activity', ...read, route(async req => {
    const people = await peopleMap(await friendUids(req.firebaseUser.uid));
    const sharing = [...people.values()].filter(p => p.share_with_friends).map(p => p.uid);
    const [marks, reviews] = sharing.length
      ? await Promise.all([store.find('marks', { uid: sharing }), store.find('reviews', { uid: sharing })]) : [[], []];
    const venues = await venueMap([...marks, ...reviews].map(x => x.venue_id));
    const newest = (rows, shape) => rows.filter(x => venues.has(x.venue_id)).sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at))
      .slice(0, 100).map(x => ({ ...shape(x, venues.get(x.venue_id)), friend: publicPerson(people.get(x.uid)) }));
    return { marks: newest(marks, markOut), reviews: newest(reviews, reviewOut) };
  }));

  return router;
}

module.exports = { createSocialRouter, memoryStore, mongoStore, mongoContributions, slugify, CATEGORIES };
