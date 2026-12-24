const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../public/js/collection.js');

const needs = n => C.levelsFor(n).map(l => l.need);
const names = n => C.levelsFor(n).map(l => l.label);

test('levels scale with the size of the neighborhood', () => {
  assert.deepEqual(needs(21), [1, 5, 11, 17]);
  assert.deepEqual(needs(52), [1, 5, 15, 30]);
  assert.deepEqual(names(21), ['Novice', 'Local', 'Classic', 'Expert']);
});

test('small neighborhoods get fewer levels, tiny ones none', () => {
  assert.deepEqual(names(3), ['Novice', 'Local', 'Expert']);
  assert.deepEqual(needs(3), [1, 2, 3]);
  for (const n of [0, 1, 2]) assert.deepEqual(C.levelsFor(n), []);
});

test('every size gives rising levels that can all be reached', () => {
  for (let n = 3; n <= 300; n++) {
    const need = needs(n);
    assert.ok(need.every((x, i) => Number.isInteger(x) && x <= n && (i === 0 || x > need[i - 1])), `n=${n}: ${need}`);
    assert.equal(names(n).at(-1), 'Expert');
  }
});

test('level, next step and completion', () => {
  assert.deepEqual(C.levelOf(0, 21), { level: null, next: { key: 'novice', label: 'Novice', need: 1 }, complete: false });
  assert.equal(C.levelOf(5, 21).level.label, 'Local');
  assert.equal(C.levelOf(5, 21).next.need, 11);
  const done = C.levelOf(21, 21);
  assert.equal(done.level.label, 'Expert'); assert.equal(done.next, null); assert.equal(done.complete, true);
  assert.deepEqual(C.levelOf(2, 2), { level: null, next: null, complete: true });
  assert.equal(C.levelOf(0, 0).complete, false);
});

const bars = [
  { slug: 'a', lat: 39.95, lng: -75.16, hood: 'Fishtown' }, { slug: 'b', lat: 39.95, lng: -75.16, hood: 'Fishtown' },
  { slug: 'c', lat: 39.95, lng: -75.16, hood: 'Fishtown' }, { slug: 'd', lat: 39.95, lng: -75.16, hood: 'Old City' },
  { slug: 'e', lat: 40.3, lng: -75.9, hood: '' },
];
test('a bar counts once for any star, save, wishlist or review', () => {
  const marks = [{ slug: 'a', lat: 39.95, lng: -75.16, star: true, save: true }, { slug: 'b', lat: 39.95, lng: -75.16, wishlist: true }, { slug: 'c', lat: 39.95, lng: -75.16, star: false, save: false, wishlist: false }];
  const reviews = [{ slug: 'a', lat: 39.95, lng: -75.16 }, { slug: 'e', lat: 40.3, lng: -75.9 }];
  const got = C.collected(marks, reviews);
  const p = C.progress(bars, got);
  assert.equal(p.have, 3); assert.equal(p.total, 5);
  const fish = p.hoods.find(h => h.name === 'Fishtown');
  assert.equal(fish.have, 2); assert.equal(fish.n, 3); assert.equal(fish.level.label, 'Local');
  const out = p.hoods.find(h => h.name === C.OUTSIDE);
  assert.equal(out.have, 1); assert.equal(out.level, null);
});

test('a namesake across town does not count', () => {
  const p = C.progress(bars, C.collected([{ slug: 'a', lat: 40.05, lng: -75.0, star: true }], []));
  assert.equal(p.have, 0);
});

test('home comes first, then where you are furthest in', () => {
  const p = C.progress(bars, C.collected([{ slug: 'a', lat: 39.95, lng: -75.16, star: true }], []));
  assert.deepEqual(C.order(p.hoods, 'Old City').map(h => h.name), ['Old City', 'Fishtown', C.OUTSIDE]);
  assert.equal(C.order(p.hoods, null)[0].name, 'Fishtown');
});

test('what changed: a new level or a finished neighborhood', () => {
  const at = (...slugs) => C.progress(bars, C.collected(slugs.map(slug => ({ slug, lat: 39.95, lng: -75.16, save: true })), []));
  assert.deepEqual(C.gained(at(), at('a')), { type: 'level', hood: 'Fishtown', label: 'Novice', have: 1, n: 3 });
  assert.deepEqual(C.gained(at('a', 'b'), at('a', 'b', 'c')), { type: 'complete', hood: 'Fishtown', label: 'Expert', have: 3, n: 3 });
  assert.equal(C.gained(at('a', 'b'), at('a')), null);
  assert.equal(C.gained(at('a'), at('a')), null);
});
