// Offline tests for the social API: node --test lib/social.test.js
// Real Express router, in-memory store, fake sign-in ("Bearer test:<uid>:<name>").
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createSocialRouter, memoryStore } = require('./social');
const { createDirectory } = require('./bar-directory');

// The bars "on the map" for these tests, in the shape the happy hour feed returns.
const open = [{ days: ['mon'], start_min: 960, end_min: 1080 }];
const ON_MAP = [['The Black Sheep', 39.9496, -75.1718], ['The Black Sheep', 40.05, -75.1718],
  ...Array.from({ length: 60 }, (_, i) => [`Bar ${i}`, 39.9 + i * 0.003, -75.2])]
  .map(([name, lat, lng]) => ({ name, lat, lng, windows: open }));
const directory = () => createDirectory({ fetchFeed: async feed => (feed === 'happy-hours' ? ON_MAP : []) });

const userOf = req => {
  const m = /^Bearer test:([^:]+):(.*)$/.exec(req.headers.authorization || '');
  return m ? { uid: m[1], name: m[2], email: `${m[1]}@example.com` } : null;
};

const slow = (store, ms) => Object.fromEntries(Object.entries(store).map(([k, fn]) =>
  [k, async (...a) => { await new Promise(r => setTimeout(r, ms)); return fn(...a); }]));

async function start({ contributions = {}, limits, latency } = {}) {
  const app = express();
  app.use(express.json());
  const pass = (req, res, next) => next();
  app.use('/api/social', createSocialRouter({
    store: latency ? slow(memoryStore(), latency) : memoryStore(), findBar: directory().find, listBars: directory().list, hoods: ['Fishtown', 'Old City'], limits,
    requireUser: (req, res, next) => {
      const u = userOf(req);
      if (!u) return res.status(401).json({ error: 'No token provided' });
      req.firebaseUser = u; next();
    },
    optionalUser: async req => userOf(req),
    requireAdmin: (req, res, next) => (req.headers['x-admin'] === 'yes' ? next() : res.status(401).json({ error: 'no' })),
    readLimit: pass, writeLimit: pass,
    contributions: async uids => new Map(uids.map(u => [u, contributions[u] || { added: 0, edits: 0, pending: 0 }])),
  }));
  const server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/api/social`;
  const call = async (who, method, path, body, headers = {}) => {
    const res = await fetch(base + path, {
      method, body: body && JSON.stringify(body),
      headers: { ...(who ? { authorization: `Bearer test:${who}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { call, close: () => server.close() };
}

const BAR = { name: 'The Black Sheep', lat: 39.9496, lng: -75.1718 };
const ANN = 'u1:Ann', BOB = 'u2:Bob', CAT = 'u3:Cat';

test('signing in creates a private profile with no email or uid in it', async t => {
  const s = await start(); t.after(s.close);
  assert.equal((await s.call(null, 'GET', '/me')).status, 401);
  const { body } = await s.call(ANN, 'GET', '/me');
  assert.equal(body.profile.display_name, 'Ann');
  assert.match(body.profile.handle, /^[a-z0-9_]{3,20}$/);
  assert.match(body.profile.friend_code, /^[A-Z2-9]{8}$/);
  assert.equal(body.profile.show_on_leaderboard, false);
  assert.ok(!JSON.stringify(body).includes('example.com'));
  assert.ok(!JSON.stringify(body).includes('u1'));
  const again = await s.call(ANN, 'GET', '/me');
  assert.equal(again.body.profile.handle, body.profile.handle);
});

test('profile edits are validated and handles are unique', async t => {
  const s = await start(); t.after(s.close);
  await s.call(ANN, 'GET', '/me'); await s.call(BOB, 'GET', '/me');
  assert.equal((await s.call(ANN, 'PUT', '/me', { handle: 'ann_b', display_name: 'Ann B', show_on_leaderboard: true })).status, 200);
  assert.equal((await s.call(BOB, 'PUT', '/me', { handle: 'ann_b' })).status, 409);
  assert.equal((await s.call(BOB, 'PUT', '/me', { handle: 'Bad Handle!' })).status, 400);
  assert.equal((await s.call(BOB, 'PUT', '/me', { display_name: '   ' })).status, 400);
});

test('star, save and wishlist merge, and clearing all removes the mark', async t => {
  const s = await start(); t.after(s.close);
  await s.call(ANN, 'PUT', '/marks', { ...BAR, star: true });
  await s.call(ANN, 'PUT', '/marks', { ...BAR, wishlist: true });
  let me = (await s.call(ANN, 'GET', '/me')).body;
  assert.equal(me.marks.length, 1);
  assert.deepEqual([me.marks[0].star, me.marks[0].save, me.marks[0].wishlist], [true, false, true]);
  await s.call(ANN, 'PUT', '/marks', { ...BAR, star: false, wishlist: false });
  me = (await s.call(ANN, 'GET', '/me')).body;
  assert.equal(me.marks.length, 0);
});

test('the same bar from two maps is one venue, a far namesake is another', async t => {
  const s = await start(); t.after(s.close);
  const a = await s.call(ANN, 'PUT', '/marks', { ...BAR, star: true });
  const b = await s.call(BOB, 'PUT', '/marks', { name: 'Black Sheep', lat: 39.9497, lng: -75.1719, star: true });
  const c = await s.call(BOB, 'PUT', '/marks', { ...BAR, lat: 40.05, star: true });
  assert.equal(a.body.mark.venue_id, b.body.mark.venue_id);
  assert.notEqual(a.body.mark.venue_id, c.body.mark.venue_id);
});

test('bad bars and bad reviews are rejected', async t => {
  const s = await start(); t.after(s.close);
  assert.equal((await s.call(ANN, 'PUT', '/marks', { name: '', lat: 39.9, lng: -75.1, star: true })).status, 400);
  assert.equal((await s.call(ANN, 'PUT', '/marks', { name: 'X', lat: 51.5, lng: 0, star: true })).status, 400);
  assert.equal((await s.call(ANN, 'PUT', '/marks', { name: ['X'], lat: 39.9, lng: -75.1, star: true })).status, 400);
  const review = { ...BAR, category: 'pl', rating: 4, text: 'good tables' };
  for (const bad of [{ rating: 0 }, { rating: 5.5 }, { rating: 3.25 }, { rating: '3.5' }, { category: 'nope' }, { text: 'x'.repeat(501) }])
    assert.equal((await s.call(ANN, 'PUT', '/reviews', { ...review, ...bad })).status, 400, JSON.stringify(bad));
  assert.equal((await s.call(null, 'PUT', '/reviews', review)).status, 401);
});

test('ratings go in half stars', async t => {
  const s = await start(); t.after(s.close);
  for (const [who, rating] of [[ANN, 0.5], [BOB, 4.5]]) {
    const r = await s.call(who, 'PUT', '/reviews', { ...BAR, category: 'hh', rating });
    assert.equal(r.status, 200, `${rating} stars`);
    assert.equal(r.body.review.rating, rating);
  }
  assert.deepEqual((await s.call(null, 'GET', '/summary')).body.venues[0].ratings.hh, { avg: 2.5, n: 2 });
});

test('one review per person per category, public summary, only the author deletes', async t => {
  const s = await start(); t.after(s.close);
  await s.call(ANN, 'PUT', '/reviews', { ...BAR, category: 'pl', rating: 2, text: 'ok' });
  const r = await s.call(ANN, 'PUT', '/reviews', { ...BAR, category: 'pl', rating: 4, text: 'better' });
  await s.call(BOB, 'PUT', '/reviews', { ...BAR, category: 'pl', rating: 5, text: '' });
  await s.call(ANN, 'PUT', '/reviews', { ...BAR, category: 'hh', rating: 3, text: '' });
  const sum = (await s.call(null, 'GET', '/summary')).body;
  assert.equal(sum.venues.length, 1);
  assert.deepEqual(sum.venues[0].ratings.pl, { avg: 4.5, n: 2 });
  assert.deepEqual(sum.venues[0].ratings.hh, { avg: 3, n: 1 });
  const list = (await s.call(null, 'GET', `/venues/${sum.venues[0].venue_id}/reviews`)).body;
  assert.equal(list.reviews.length, 3);
  assert.ok(!JSON.stringify(list).includes('u1'));
  assert.equal((await s.call(BOB, 'DELETE', `/reviews/${r.body.review.id}`)).status, 404);
  assert.equal((await s.call(ANN, 'DELETE', `/reviews/${r.body.review.id}`)).status, 200);
});

test('friends must accept before lists are visible, and sharing can be turned off', async t => {
  const s = await start(); t.after(s.close);
  const ann = (await s.call(ANN, 'GET', '/me')).body.profile;
  const bob = (await s.call(BOB, 'GET', '/me')).body.profile;
  await s.call(ANN, 'PUT', '/marks', { ...BAR, star: true });
  assert.equal((await s.call(ANN, 'POST', '/friends', { to: ann.handle })).status, 400);
  assert.equal((await s.call(BOB, 'POST', '/friends', { to: 'nobody_here' })).status, 404);
  assert.equal((await s.call(BOB, 'POST', '/friends', { to: ann.friend_code })).status, 200);
  assert.equal((await s.call(BOB, 'POST', '/friends', { to: ann.handle })).status, 409);
  assert.equal((await s.call(BOB, 'GET', '/friends/activity')).body.marks.length, 0);
  const req = (await s.call(ANN, 'GET', '/me')).body.requests.incoming[0];
  assert.equal(req.handle, bob.handle);
  assert.equal((await s.call(BOB, 'POST', `/friends/${req.id}/accept`)).status, 404);   // only the person asked
  assert.equal((await s.call(ANN, 'POST', `/friends/${req.id}/accept`)).status, 200);
  const seen = (await s.call(BOB, 'GET', '/friends/activity')).body;
  assert.equal(seen.marks[0].name, 'The Black Sheep');
  assert.equal(seen.marks[0].friend.handle, ann.handle);
  const venue = seen.marks[0].venue_id;
  assert.equal((await s.call(BOB, 'GET', `/venues/${venue}/reviews`)).body.friend_marks.length, 1);
  assert.equal((await s.call(CAT, 'GET', `/venues/${venue}/reviews`)).body.friend_marks.length, 0);
  await s.call(ANN, 'PUT', '/me', { share_with_friends: false });
  assert.equal((await s.call(BOB, 'GET', '/friends/activity')).body.marks.length, 0);
  assert.equal((await s.call(CAT, 'DELETE', `/friends/${req.id}`)).status, 404);
  assert.equal((await s.call(BOB, 'DELETE', `/friends/${req.id}`)).status, 200);
});

test('asking someone who already asked you accepts it', async t => {
  const s = await start(); t.after(s.close);
  const ann = (await s.call(ANN, 'GET', '/me')).body.profile;
  const bob = (await s.call(BOB, 'GET', '/me')).body.profile;
  await s.call(ANN, 'POST', '/friends', { to: bob.handle });
  await s.call(BOB, 'POST', '/friends', { to: ann.handle });
  assert.equal((await s.call(ANN, 'GET', '/me')).body.friends.length, 1);
});

test('contributions give points and badges; the leaderboard is opt-in', async t => {
  const s = await start({ contributions: { u1: { added: 3, edits: 1, pending: 2 }, u2: { added: 9, edits: 0, pending: 0 } } }); t.after(s.close);
  await s.call(ANN, 'PUT', '/reviews', { ...BAR, category: 'overall', rating: 5, text: '' });
  const me = (await s.call(ANN, 'GET', '/me')).body;
  assert.deepEqual(me.contributions, { added: 3, edits: 1, pending: 2, reviews: 1, points: 36 });
  assert.equal(me.badges.find(b => b.id === 'scout').earned, true);
  assert.equal(me.badges.find(b => b.id === 'legend').earned, false);
  await s.call(BOB, 'GET', '/me');
  assert.equal((await s.call(null, 'GET', '/leaderboard')).body.people.length, 0);
  await s.call(ANN, 'PUT', '/me', { show_on_leaderboard: true });
  const board = (await s.call(null, 'GET', '/leaderboard')).body.people;
  assert.equal(board.length, 1);
  assert.equal(board[0].points, 36);
});

test('the Mongo store builds its models and translates queries', async () => {
  const mongoose = require('mongoose');
  const { mongoStore } = require('./social');
  const conn = mongoose.createConnection();                 // never connects
  const store = mongoStore(conn, mongoose);
  const seen = [];
  const id = new mongoose.Types.ObjectId();
  conn.models.SocialReview.find = q => { seen.push(q); return { lean: async () => [{ _id: id, uid: 'u1' }] }; };
  conn.models.SocialReview.deleteMany = async q => { seen.push(q); return { deletedCount: 0 }; };
  const rows = await store.find('reviews', { uid: ['u1', 'u2'] });
  await store.remove('reviews', { id: 'not-an-id', uid: 'u1' });
  assert.deepEqual(rows, [{ uid: 'u1', id: String(id) }]);
  assert.deepEqual(seen[0], { uid: { $in: ['u1', 'u2'] } });
  assert.deepEqual(seen[1], { _id: { $in: [] }, uid: 'u1' });   // a bad id matches nothing, never everything
  assert.equal(conn.models.SocialProfile.collection.collectionName, 'social_profiles');
});

test('deleting an account removes its data; an admin can remove a review', async t => {
  const s = await start(); t.after(s.close);
  await s.call(ANN, 'PUT', '/reviews', { ...BAR, category: 'overall', rating: 1, text: 'rude' });
  const b = await s.call(BOB, 'PUT', '/reviews', { ...BAR, category: 'overall', rating: 5, text: 'fine' });
  assert.equal((await s.call(null, 'DELETE', `/admin/reviews/${b.body.review.id}`)).status, 401);
  assert.equal((await s.call(null, 'DELETE', `/admin/reviews/${b.body.review.id}`, null, { 'x-admin': 'yes' })).status, 200);
  await s.call(ANN, 'PUT', '/marks', { ...BAR, save: true });
  assert.equal((await s.call(ANN, 'DELETE', '/me')).status, 200);
  assert.equal((await s.call(null, 'GET', '/summary')).body.venues.length, 0);
  assert.equal((await s.call(ANN, 'GET', '/me')).body.marks.length, 0);
});

// ── from the 2026-12-24 security review ──
const signUp = async (s, who) => (await s.call(who, 'GET', '/me')).body.profile;

test('a handle that copies a friend code cannot intercept requests meant for its owner', async t => {
  const s = await start(); t.after(s.close);
  const ann = await signUp(s, ANN);
  await signUp(s, CAT);
  await s.call(CAT, 'PUT', '/me', { handle: ann.friend_code.toLowerCase() });
  await s.call(BOB, 'POST', '/friends', { to: ann.friend_code });
  assert.equal((await s.call(ANN, 'GET', '/me')).body.requests.incoming.length, 1);
  assert.equal((await s.call(CAT, 'GET', '/me')).body.requests.incoming.length, 0);
});

test('only bars on the map are accepted, under the name the map uses', async t => {
  const s = await start(); t.after(s.close);
  assert.equal((await s.call(ANN, 'PUT', '/marks', { name: 'Invented Bar', lat: 39.95, lng: -75.17, star: true })).status, 400);
  assert.equal((await s.call(ANN, 'PUT', '/reviews', { name: 'Invented Bar', lat: 39.95, lng: -75.17, category: 'hh', rating: 5 })).status, 400);
  const odd = await s.call(ANN, 'PUT', '/marks', { name: 'BLACK SHEEP \u043f\u043b\u043e\u0445\u043e', lat: 39.9496, lng: -75.1718, star: true });
  assert.equal(odd.body.mark.name, 'The Black Sheep');
});

test('reviews earn points once per bar, up to 40 bars', async t => {
  const s = await start(); t.after(s.close);
  for (const category of ['overall', 'hh', 'pl']) await s.call(ANN, 'PUT', '/reviews', { ...BAR, category, rating: 5 });
  assert.equal((await s.call(ANN, 'GET', '/me')).body.contributions.points, 2);
  for (const bar of ON_MAP.slice(2)) await s.call(ANN, 'PUT', '/reviews', { name: bar.name, lat: bar.lat, lng: bar.lng, category: 'overall', rating: 4 });
  const c = (await s.call(ANN, 'GET', '/me')).body.contributions;
  assert.equal(c.reviews, 63);
  assert.equal(c.points, 80);
});

test('strangers cannot fill your friend list by asking', async t => {
  const s = await start({ limits: { friends: 2, pendingIn: 3 } }); t.after(s.close);
  const ann = await signUp(s, ANN), bob = await signUp(s, BOB);
  const asks = [];
  for (let i = 0; i < 5; i++) asks.push((await s.call(`x${i}:X`, 'POST', '/friends', { to: ann.handle })).status);
  assert.deepEqual(asks, [200, 200, 200, 400, 400]);
  assert.equal((await s.call(ANN, 'POST', '/friends', { to: bob.handle })).status, 200);
});

test('two requests at once do not duplicate or lose anything', async t => {
  const s = await start({ latency: 15 }); t.after(s.close);
  const review = { ...BAR, category: 'pl', rating: 4 };
  const all = await Promise.all(Array.from({ length: 5 }, () => s.call(ANN, 'PUT', '/reviews', review)));
  assert.deepEqual(all.map(r => r.status), [200, 200, 200, 200, 200]);
  await Promise.all([s.call(ANN, 'PUT', '/marks', { ...BAR, star: true }), s.call(ANN, 'PUT', '/marks', { ...BAR, save: true })]);
  const me = (await s.call(ANN, 'GET', '/me')).body;
  assert.equal(me.reviews.length, 1);
  assert.equal(me.marks.length, 1);
  assert.deepEqual([me.marks[0].star, me.marks[0].save], [true, true]);
  assert.equal((await s.call(null, 'GET', '/summary')).body.venues.length, 1);
});

test('a public name is a first name and initial, shown with the handle', async t => {
  const s = await start(); t.after(s.close);
  const who = 'u9:Ann Marie Smith';
  assert.equal((await signUp(s, who)).display_name, 'Ann S.');
  assert.equal((await signUp(s, 'u8:someone@example.com')).display_name, 'New regular');
});

test('public reads are cached, and a new review shows straight away', async t => {
  let loads = 0;
  const app = express(); app.use(express.json());
  const inner = memoryStore();
  const store = { ...inner, find: (c, q) => { if (c === 'reviews' && !q) loads++; return inner.find(c, q); } };
  const pass = (req, res, next) => next();
  app.use(createSocialRouter({ store, findBar: directory().find, readLimit: pass, writeLimit: pass, optionalUser: async () => null,
    requireUser: (req, res, next) => { req.firebaseUser = { uid: 'u1', name: 'Ann' }; next(); }, requireAdmin: pass,
    contributions: async () => new Map() }));
  const server = app.listen(0); t.after(() => server.close());
  await new Promise(r => server.once('listening', r));
  const get = async () => (await fetch(`http://127.0.0.1:${server.address().port}/summary`)).json();
  await get(); await get(); await get();
  assert.equal(loads, 1);
  await fetch(`http://127.0.0.1:${server.address().port}/reviews`, { method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...BAR, category: 'hh', rating: 5 }) });
  assert.equal((await get()).venues.length, 1);
});

test('home neighborhood is private, optional and checked', async t => {
  const s = await start(); t.after(s.close);
  assert.equal((await s.call(ANN, 'GET', '/me')).body.profile.home_hood, null);
  assert.equal((await s.call(ANN, 'PUT', '/me', { home_hood: 'Atlantis' })).status, 400);
  assert.equal((await s.call(ANN, 'PUT', '/me', { home_hood: { $ne: 1 } })).status, 400);
  assert.equal((await s.call(ANN, 'PUT', '/me', { home_hood: 'Fishtown', show_on_leaderboard: true })).status, 200);
  assert.equal((await s.call(ANN, 'GET', '/me')).body.profile.home_hood, 'Fishtown');
  await s.call(ANN, 'PUT', '/marks', { ...BAR, star: true });
  await s.call(ANN, 'PUT', '/reviews', { ...BAR, category: 'hh', rating: 4 });
  const { profile } = (await s.call(ANN, 'GET', '/me')).body;
  await s.call(BOB, 'POST', '/friends', { to: profile.handle });
  await s.call(ANN, 'POST', `/friends/${(await s.call(ANN, 'GET', '/me')).body.requests.incoming[0].id}/accept`);
  const venue = (await s.call(null, 'GET', '/summary')).body.venues[0].venue_id;
  for (const path of ['/me', '/friends/activity', '/leaderboard', '/summary', `/venues/${venue}/reviews`]) {
    assert.ok(!JSON.stringify((await s.call(BOB, 'GET', path)).body).includes('Fishtown'), path);
  }
  await s.call(ANN, 'PUT', '/me', { home_hood: '' });
  assert.equal((await s.call(ANN, 'GET', '/me')).body.profile.home_hood, '');
});

test('the bar list is public and holds each bar once', async t => {
  const s = await start(); t.after(s.close);
  const { status, body } = await s.call(null, 'GET', '/bars');
  assert.equal(status, 200);
  assert.equal(body.bars.length, ON_MAP.length);
  assert.deepEqual(Object.keys(body.bars[0]).sort(), ['hood', 'lat', 'lng', 'name', 'slug']);
});
