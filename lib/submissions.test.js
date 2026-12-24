const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createSubmissionsRouter, memorySubmissions, quizzoForApproval, poolForApproval, changedSince, refuseIfStale, refuseIfOtherBar, alreadyLive, forReview, insertOnce, splitAddress, cleanQuizzoChanges } = require('./submissions');
const { clockTime } = require('./fields');

const ID = 'a'.repeat(24), GONE = 'b'.repeat(24);
const BARS = {
  qz: { [ID]: { name: 'TEST TAVERN', values: { BUSINESS: 'TEST TAVERN', TIME: '7:00 PM', HOST: 'SAM', ADDRESS_STREET: '1 Main St' } } },
  pl: { [ID]: { name: 'Pool Place', values: { Name: 'Pool Place', Number_of_Tables: 2, Payment_Model: 'Per Game' } } },
};

async function withServer(options, run) {
  const store = memorySubmissions(), events = [];
  const app = express();
  app.use(express.json());
  app.use(createSubmissionsRouter({
    store,
    requireUser: (req, res, next) => {
      const uid = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
      if (!uid) return res.status(401).json({ error: 'No token provided' });
      req.firebaseUser = { uid, email: `${uid}@example.com` }; next();
    },
    limit: (req, res, next) => next(),
    notify: async e => { events.push(e); return { sent: true }; },
    findTarget: async (map, id) => BARS[map]?.[id] || null,
    lookupPool: async () => null,
    ...options,
  }));
  const server = await new Promise(ok => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  const call = async (path, body, who = 'ann') => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who}` } : {}) }, body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  try { await run({ call, store, events }); } finally { server.closeAllConnections?.(); server.close(); }
}

test('times are stored the way the maps read them', () => {
  for (const [given, want] of [['19:00', '7:00 PM'], ['00:30', '12:30 AM'], ['12:15', '12:15 PM'], ['7:00 PM', '7:00 PM'], ['8pm', '8:00 PM'], ['', ''], ['late', ''], ['25:00', ''], ['7:00', ''], ['07:00', '7:00 AM']]) assert.equal(clockTime(given), want, given);
});

test('a new quizzo bar is stored as pending and announced once', () => withServer({}, async ({ call, store, events }) => {
  const res = await call('/submit-bar', { businessName: 'New Spot', streetAddress: '2 Oak St', city: 'Media', state: 'PA', weekday: 'tuesday', time: '19:30', lat: 39.9, lng: 999, status: 'approved', host: 'jo' });
  assert.equal(res.status, 200); assert.equal(res.body.success, true);
  const [doc] = store.all('new-bar');
  assert.equal(doc.BUSINESS, 'New Spot'); assert.equal(doc.ADDRESS_CITY, 'Media'); assert.equal(doc.WEEKDAY, 'TUESDAY'); assert.equal(doc.TIME, '7:30 PM');
  assert.equal(doc.Longitude, undefined); assert.equal(doc.status, 'pending'); assert.deepEqual(doc.submittedBy, { uid: 'ann', email: 'ann@example.com' });
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'new'); assert.equal(events[0].map, 'qz'); assert.equal(events[0].id, doc.id);
  assert.ok(!JSON.stringify(events[0]).includes('ann@example.com'));
}));

test('everything needs a signed-in person', () => withServer({}, async ({ call, events }) => {
  for (const path of ['/submit-bar', '/submit-edit', '/submit-pool-bar', '/submit-pool-bar-edit', '/submit-suggestion']) assert.equal((await call(path, { name: 'x' }, null)).status, 401, path);
  assert.equal((await call('/api/my-submissions', null, null)).status, 401);
  assert.equal(events.length, 0);
}));

test('an edit keeps only real changes and remembers the old values', () => withServer({}, async ({ call, store, events }) => {
  const res = await call('/submit-edit', { originalBusiness: 'Test Tavern', originalId: ID, changes: { TIME: '20:00', HOST: 'lee', Latitude: 1, status: 'x' } });
  assert.equal(res.status, 200);
  const [doc] = store.all('edit');
  assert.deepEqual(doc.changes, { TIME: '8:00 PM', HOST: 'lee' });
  assert.deepEqual(doc.was, { TIME: '7:00 PM', HOST: 'SAM' });
  assert.deepEqual(events[0].was, doc.was);
}));

test('an address from an older copy of the page still reaches the map', () => withServer({}, async ({ call, store }) => {
  await call('/submit-edit', { originalBusiness: 'Test Tavern', originalId: ID, changes: { Full_Address: '9 Elm St, Philadelphia, PA 19125' } });
  assert.equal(store.all('edit')[0].changes.ADDRESS_STREET, '9 Elm St');
  await call('/submit-edit', { originalBusiness: 'Test Tavern', originalId: ID, changes: { Full_Address: '9 Elm St, Philadelphia', ADDRESS_STREET: '10 Elm St' } });
  assert.equal(store.all('edit')[1].changes.ADDRESS_STREET, '10 Elm St');
}));

test('an edit cannot be labelled as one bar and aimed at another', () => withServer({}, async ({ call, store }) => {
  assert.equal((await call('/submit-edit', { originalBusiness: 'Other Bar', originalId: ID, changes: { HOST: 'x' } })).status, 409);
  assert.equal((await call('/submit-pool-bar-edit', { originalName: 'Other Bar', originalId: ID, changes: { Number_of_Tables: 3 } })).status, 409);
  assert.equal((await call('/submit-edit', { originalBusiness: 'Test Tavern', originalId: GONE, changes: { HOST: 'x' } })).status, 404);
  assert.equal(store.all('edit').length + store.all('pool-edit').length, 0);
}));

test('an edit with nothing in it is refused, a note alone is fine', () => withServer({}, async ({ call }) => {
  assert.equal((await call('/submit-edit', { originalBusiness: 'Test Tavern', changes: { status: 'x' } })).status, 400);
  assert.equal((await call('/submit-edit', { originalBusiness: 'Test Tavern', notes: 'closed for good' })).status, 200);
}));

test('pool bars: numbers are range-checked and hourly means Per Hour', () => withServer({ lookupPool: async () => ({ alias: 'corner-philly', data: { Phone: '1' } }) }, async ({ call, store }) => {
  assert.equal((await call('/submit-pool-bar', { name: 'Corner', numTables: 3, costPerHour: '', paymentModel: 'Hourly', yelpData: { Phone: 'evil' } })).status, 200);
  const [doc] = store.all('new-pool-bar');
  assert.equal(doc.numTables, 3); assert.equal(doc.costPerHour, undefined); assert.equal(doc.paymentModel, 'Per Hour');
  assert.equal(doc.yelpAlias, 'corner-philly'); assert.deepEqual(doc.yelpData, { Phone: '1' });
  assert.equal((await call('/submit-pool-bar-edit', { originalName: 'Pool Place', originalId: ID, changes: { Number_of_Tables: 0, Payment_Model: 'Hourly', Verified: true } })).status, 200);
  assert.deepEqual(store.all('pool-edit')[0].changes, { Payment_Model: 'Per Hour', Number_of_Tables: 0 });
}));

test('a slow or broken Yelp lookup does not lose the pool bar', () => withServer({ lookupPool: () => new Promise(() => {}), lookupMs: 30 }, async ({ call, store }) => {
  assert.equal((await call('/submit-pool-bar', { name: 'Slow' })).status, 200);
  assert.equal(store.all('new-pool-bar').length, 1);
}));

test('happy hour and sports go to the suggestions list', () => withServer({}, async ({ call, store, events }) => {
  assert.equal((await call('/submit-suggestion', { map: 'hh', kind: 'new', name: 'Fresh Bar', changes: { address: '3 Pine St', deals: '$4 drafts', admin: 'x' } })).status, 200);
  assert.equal((await call('/submit-suggestion', { map: 'sp', kind: 'edit', name: 'Game Bar', lat: 39.95, lng: -75.1, notes: 'New owner' })).status, 200);
  assert.deepEqual(store.all('suggestion')[0].changes, { address: '3 Pine St', deals: '$4 drafts' });
  assert.deepEqual(events.map(e => [e.map, e.kind]), [['hh', 'new'], ['sp', 'edit']]);
  assert.equal((await call('/submit-suggestion', { map: 'qz', kind: 'new', name: 'X', notes: 'y' })).status, 400);
  assert.equal((await call('/submit-suggestion', { map: 'hh', kind: 'new', name: '', notes: 'y' })).status, 400);
  assert.equal((await call('/submit-suggestion', { map: 'hh', kind: 'edit', name: 'X' })).status, 400);
}));

test('the answer does not wait for the email, and a failed email changes nothing', () => withServer({ notify: () => new Promise(() => {}) }, async ({ call }) => {
  const t = Date.now();
  assert.equal((await call('/submit-bar', { businessName: 'Quick' })).status, 200);
  assert.ok(Date.now() - t < 1000);
}));
test('a notifier that throws is contained', () => withServer({ notify: () => { throw new Error('boom'); } }, async ({ call, store }) => {
  assert.equal((await call('/submit-bar', { businessName: 'Still saved' })).status, 200);
  assert.equal(store.all('new-bar').length, 1);
}));

test('one person can send 20 an hour, and others are not affected', () => withServer({}, async ({ call }) => {
  for (let i = 0; i < 20; i++) assert.equal((await call('/submit-bar', { businessName: `Bar ${i}` })).status, 200);
  assert.equal((await call('/submit-bar', { businessName: 'One more' })).status, 429);
  assert.equal((await call('/submit-bar', { businessName: 'Mine' }, 'bob')).status, 200);
}));

test('people see only their own submissions, newest first', () => withServer({}, async ({ call }) => {
  await call('/submit-bar', { businessName: 'First' });
  await new Promise(r => setTimeout(r, 5));
  await call('/submit-suggestion', { map: 'hh', kind: 'edit', name: 'Second', notes: 'n' });
  await call('/submit-bar', { businessName: 'Hers' }, 'bob');
  const { submissions } = (await call('/api/my-submissions')).body;
  assert.deepEqual(submissions.map(s => [s.kind, s.name, s.status]), [['suggested-edit', 'Second', 'pending'], ['new-bar', 'First', 'pending']]);
  assert.ok(!JSON.stringify(submissions).includes('@'));
}));

test('an unreadable day, time or amount is refused by name, not dropped', () => withServer({}, async ({ call, store }) => {
  for (const changes of [{ TIME: '7-9 PM', HOST: 'x' }, { WEEKDAY: 'someday' }, { PRIZE_1_AMOUNT: '50 each' }]) {
    const res = await call('/submit-edit', { originalBusiness: 'Test Tavern', originalId: ID, changes });
    assert.equal(res.status, 400); assert.ok(res.body.error.length > 10);
  }
  assert.equal(store.all('edit').length, 0);
  assert.deepEqual(cleanQuizzoChanges({ WEEKDAY: 'Tues', PRIZE_1_AMOUNT: '$1,000' }), { WEEKDAY: 'TUESDAY', PRIZE_1_AMOUNT: '1000' });
}));

test('a written-out address is split only when it reads cleanly', () => {
  assert.deepEqual(splitAddress('5 Main St, Media, PA 19063'), { ADDRESS_STREET: '5 Main St', ADDRESS_CITY: 'Media', ADDRESS_STATE: 'PA', ADDRESS_ZIP: '19063' });
  assert.deepEqual(splitAddress('5 Main St, Media, PA, USA'), { ADDRESS_STREET: '5 Main St', ADDRESS_CITY: 'Media', ADDRESS_STATE: 'PA' });
  assert.deepEqual(splitAddress('5 Main St'), { ADDRESS_STREET: '5 Main St' });
  for (const odd of ['Philadelphia, PA 19125', '5 Main St, Media', '5 Main St, Unit 2, Media, PA', '']) assert.deepEqual(splitAddress(odd), {}, odd);
});

test('approval: a field cleared on the card stays cleared', () => {
  const sent = { BUSINESS: 'Spot', HOST: 'rude words', TIME: '19:00', WEEKDAY: 'TUESDAY', ADDRESS: '1 A St', ADDRESS_CITY: 'Media' };
  const doc = quizzoForApproval(sent, { HOST: '', TIME: '8pm' });
  assert.equal(doc.HOST, undefined); assert.equal(doc.TIME, '8:00 PM'); assert.equal(doc.ADDRESS_CITY, 'Media'); assert.equal(doc.Full_Address, '1 A St');
  assert.equal(quizzoForApproval(sent, {}).TIME, '7:00 PM');
  for (const body of [{ WEEKDAY: '' }, { TIME: '' }, { TIME: 'late' }, { BUSINESS: '' }]) assert.throws(() => quizzoForApproval(sent, body), e => e.status === 400);
  const pool = poolForApproval({ name: 'P', numTables: 3, costPerHour: 15, paymentModel: 'Hourly' }, { numTables: '', costPerGame: '1.5' });
  assert.equal(pool.numTables, null); assert.equal(pool.costPerGame, 1.5); assert.equal(pool.costPerHour, 15); assert.equal(pool.paymentModel, 'Per Hour');
  assert.throws(() => poolForApproval({ name: 'P' }, { numTables: 'lots' }), e => e.status === 400);
});

test('approval: notices when the bar changed after the edit was sent', () => {
  assert.deepEqual(changedSince({ TIME: '8:00 PM', HOST: 'Sam' }, { TIME: '7:00 PM', HOST: 'Sam' }, { TIME: '9:00 PM', HOST: 'Lee' }), [{ field: 'TIME', was: '7:00 PM', now: '8:00 PM' }]);
  assert.deepEqual(changedSince({ Number_of_Tables: 2 }, { Number_of_Tables: 2 }, { Number_of_Tables: 3 }), []);
  assert.deepEqual(changedSince({ TIME: '8:00 PM' }, undefined, { TIME: '9:00 PM' }), []);
  assert.deepEqual(changedSince({}, { HOST: '' }, { HOST: 'x' }), []);
});

test('approval: a newer change is not undone, but the same edit can be finished', () => {
  const was = { TIME: '7:00 PM' }, changes = { TIME: '9:00 PM' };
  assert.throws(() => refuseIfStale({ TIME: '8:00 PM' }, was, changes), e => e.status === 409 && /8:00 PM/.test(e.message));
  refuseIfStale({ TIME: '7:00 PM' }, was, changes);
  refuseIfStale({ TIME: '9:00 PM' }, was, changes);
});

test('approval: the same submission never becomes two bars', async () => {
  const live = new Map();
  class Model {
    constructor(doc) { this.doc = doc; }
    async save() { if (live.has(this.doc._id)) throw Object.assign(new Error('dup'), { code: 11000 }); live.set(this.doc._id, this.doc); return this.doc; }
    static async findById(id) { return live.get(id) || null; }
  }
  await insertOnce(Model, 'a', { BUSINESS: 'Spot' });
  const again = await insertOnce(Model, 'a', { BUSINESS: 'Spot 2' });
  assert.equal(again.bar.BUSINESS, 'Spot'); assert.equal(again.already, true);
  assert.equal(live.size, 1);
  class Alias extends Model { async save() { throw Object.assign(new Error('E11000 dup key: { Yelp Alias: null }'), { code: 11000 }); } static async findById() { return null; } }
  await assert.rejects(insertOnce(Alias, 'c', { 'Yelp Alias': null }), e => e.status === 409 && /only one/.test(e.message));
  await assert.rejects(insertOnce(Alias, 'c', { 'Yelp Alias': 'spot' }), e => e.status === 409 && /already on the map/.test(e.message));
  class Broken extends Model { async save() { throw Object.assign(new Error('other index'), { code: 11000 }); } static async findById() { return null; } }
  await assert.rejects(insertOnce(Broken, 'b', {}), /other index/);
});

test('approval: prize amounts are refused, not dropped, and the full address follows the corrections', () => {
  const sent = { BUSINESS: 'Spot', TIME: '19:00', WEEKDAY: 'TUESDAY', ADDRESS: 'rude words', ADDRESS_STREET: '1 A St', ADDRESS_CITY: 'Media', ADDRESS_STATE: 'PA' };
  assert.throws(() => quizzoForApproval(sent, { PRIZE_1_AMOUNT: '50 each' }), e => e.status === 400);
  assert.equal(quizzoForApproval(sent, { ADDRESS_STREET: '2 B St', ADDRESS_ZIP: '19063' }).Full_Address, '2 B St, Media, PA 19063');
});

test('a pool number out of range is refused by name', () => withServer({}, async ({ call, store }) => {
  const res = await call('/submit-pool-bar-edit', { originalName: 'Pool Place', originalId: ID, changes: { Number_of_Tables: 500, Cost_Per_Game: 2 } });
  assert.equal(res.status, 400); assert.match(res.body.error, /tables/);
  assert.equal(store.all('pool-edit').length, 0);
}));

test('a blank neighborhood is filled from the pin, then from the town', () => withServer({ hoodOf: ([lat]) => (lat > 39.9 ? 'Fishtown' : '') }, async ({ call, store }) => {
  await call('/submit-bar', { businessName: 'A', lat: 39.97, lng: -75.1 });
  await call('/submit-bar', { businessName: 'B', lat: 39.97, lng: -75.1, neighborhood: 'Typed' });
  await call('/submit-bar', { businessName: 'C', lat: 39.8, lng: -75.1, city: 'Media' });
  await call('/submit-bar', { businessName: 'D' });
  assert.deepEqual(store.all('new-bar').map(d => d.NEIGHBORHOOD), ['Fishtown', 'Typed', 'Media', '']);
  await call('/submit-pool-bar', { name: 'P', Latitude: 39.97, Longitude: -75.1 });
  assert.equal(store.all('new-pool-bar')[0].neighborhood, 'Fishtown');
}));

test('admin cards: an edit shows the live bar, its night and its current values', () => {
  const bars = [
    { _id: '1', BUSINESS: 'Spot', WEEKDAY: 'TUESDAY', TIME: '8:00 PM', ADDRESS_STREET: '1 A St', Latitude: 40, Longitude: -75 },
    { _id: '2', BUSINESS: 'Spot', WEEKDAY: 'THURSDAY', TIME: '7:00 PM', ADDRESS_STREET: '1 A St', Latitude: 40, Longitude: -75 },
    { _id: '3', BUSINESS: 'Other', WEEKDAY: 'MONDAY', TIME: '7:00 PM' },
  ];
  const old = { originalBusiness: 'Spot', originalId: '1', changes: { TIME: '19:00', HOST: 'Sam' } };          // stored without `was`
  const { edits, submissions } = forReview('qz', {
    edits: [old, { originalBusiness: 'Spot', changes: { HOST: 'x' } }, { originalBusiness: 'Other', changes: { HOST: 'x' } }, { originalBusiness: 'Spot', originalId: '9', changes: { TIME: 'late' } }],
    submissions: [{ BUSINESS: 'The Spot', WEEKDAY: 'FRIDAY', Latitude: 40.001, Longitude: -75 }, { BUSINESS: 'spot', Latitude: 41, Longitude: -75 }, { BUSINESS: 'Fresh' }],
  }, bars);
  assert.deepEqual(edits[0].live, { name: 'Spot', line: 'TUESDAY 8:00 PM, 1 A St', values: { TIME: '8:00 PM', HOST: '' }, others: 1 });
  assert.equal(edits[0].changes.TIME, '7:00 PM');
  assert.equal(edits[1].sameName, 2);
  assert.equal(edits[1].live, null);                         // two nights share the name and it does not say which
  assert.equal(edits[2].live.name, 'Other');
  assert.equal(edits[3].live, null); assert.equal(edits[3].changes.TIME, 'late');
  assert.deepEqual(submissions.map(s => s.twins.map(t => t.where)), [['live', 'live'], [], []]);
});

test('approval: only the bar on the card, and finishing an edit that is already live', () => {
  refuseIfOtherBar('SPOT', 'Spot'); refuseIfOtherBar('New Spot', 'Spot', 'New Spot');
  assert.throws(() => refuseIfOtherBar('Bar B', 'Bar A'), e => e.status === 409 && /Bar B/.test(e.message));
  assert.equal(alreadyLive({ TIME: '8:00 PM', PRIZE_1_AMOUNT: 50 }, { TIME: '8:00 PM', PRIZE_1_AMOUNT: '50' }), true);
  assert.equal(alreadyLive({ TIME: '7:00 PM' }, { TIME: '8:00 PM' }), false);
  assert.equal(alreadyLive({}, {}), false); assert.equal(alreadyLive(null, { TIME: 'x' }), false);
});
