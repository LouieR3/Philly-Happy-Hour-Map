// node --test lib/bar-directory.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDirectory } = require('./bar-directory');

const pool = [{ Name: 'Cue Club', Latitude: 39.95, Longitude: -75.17 }];
const quizzo = [{ BUSINESS: 'Night Owl', ADDRESS_STREET: '1 Main', Latitude: 39.96, Longitude: -75.16, TIME: '8:00 PM', WEEKDAY: 'Monday' }];

test('finds a bar from any map and nothing else', async () => {
  const dir = createDirectory({ fetchFeed: async f => (f === 'pool-bars' ? pool : f === 'quizzo' ? quizzo : []) });
  assert.equal((await dir.find('cue club', 39.9501, -75.1701)).name, 'Cue Club');
  assert.equal((await dir.find('Night Owl', 39.96, -75.16)).name, 'Night Owl');
  assert.equal(await dir.find('Cue Club', 40.1, -75.17), null);
  assert.equal(await dir.find('Nowhere', 39.95, -75.17), null);
});

test('loads the feeds once, and keeps working if one of them is down', async () => {
  let calls = 0;
  const dir = createDirectory({ fetchFeed: async f => { calls++; if (f === 'quizzo') throw new Error('down'); return f === 'pool-bars' ? pool : []; } });
  await Promise.all([dir.find('Cue Club', 39.95, -75.17), dir.find('Cue Club', 39.95, -75.17)]);
  assert.equal(calls, 4);
});

test('lists each bar once with its neighborhood', async () => {
  const twice = [...pool, { Name: 'Night Owl', Latitude: 39.9601, Longitude: -75.1601 }];
  const dir = createDirectory({ fetchFeed: async f => (f === 'pool-bars' ? twice : f === 'quizzo' ? quizzo : []), hoodOf: ([lat]) => (lat > 39.955 ? 'North' : 'South') });
  assert.deepEqual((await dir.list()).map(b => [b.slug, b.hood]).sort(), [['cue-club', 'South'], ['night-owl', 'North']]);
});

test('no total is given while a feed is down', async () => {
  const dir = createDirectory({ fetchFeed: async f => { if (f === 'quizzo') throw new Error('down'); return f === 'pool-bars' ? pool : []; } });
  await assert.rejects(dir.list(), e => e.status === 503);
  assert.equal((await dir.find('Cue Club', 39.95, -75.17)).name, 'Cue Club');
});

test('says to try again when no feed answers', async () => {
  let down = true;
  const dir = createDirectory({ fetchFeed: async f => { if (down) throw new Error('down'); return f === 'pool-bars' ? pool : []; } });
  await assert.rejects(dir.find('Cue Club', 39.95, -75.17), e => e.status === 503);
  down = false;
  assert.equal((await dir.find('Cue Club', 39.95, -75.17)).name, 'Cue Club');
});
