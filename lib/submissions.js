// Everything a visitor can send for approval: new bars, edits and suggestions (2026-12-24).
// Moved out of server.js so the preview and the tests can run it without a database.
//
// Rules that must hold: nothing here touches a live bar, only a signed-in person can send, only the
// form's own fields are kept, and the email goes out after the save without holding up the answer.
const express = require('express');
const { OBJECT_ID_RE, asString, clip, pickFields, cleanCoord, clockTime } = require('./fields');
const { metres } = require('../public/js/collection.js');

const PER_PERSON = 20, HOUR_MS = 3600_000;
const WEEKDAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];

// The only quizzo fields an edit or an approval may write, with their longest length.
const QUIZZO_EDITABLE_FIELDS = {
  BUSINESS: 120, Full_Address: 200,
  ADDRESS_STREET: 200, ADDRESS_UNIT: 40, ADDRESS_CITY: 80, ADDRESS_STATE: 20, ADDRESS_ZIP: 12,
  WEEKDAY: 12, TIME: 12, EVENT_TYPE: 80,
  PRIZE_1_TYPE: 80, PRIZE_1_AMOUNT: 20, PRIZE_2_TYPE: 80, PRIZE_2_AMOUNT: 20,
  HOST: 80,
};
const POOL_SUBMIT_TEXT_FIELDS = { yelpAlias: 120, streetAddress: 200, city: 80, state: 20, zip: 12, neighborhood: 80, paymentModel: 60, notes: 1000 };
const POOL_EDITABLE_TEXT = { Name: 120, Address: 200, Payment_Model: 60 };
const POOL_EDITABLE_NUMBERS = { Number_of_Tables: [200, 'the number of tables'], Cost_Per_Game: [1000, 'the cost per game'], Cost_Per_Hour: [1000, 'the cost per hour'] };
const POOL_NUMBERS = { numTables: POOL_EDITABLE_NUMBERS.Number_of_Tables, costPerGame: POOL_EDITABLE_NUMBERS.Cost_Per_Game, costPerHour: POOL_EDITABLE_NUMBERS.Cost_Per_Hour };
// Happy hour and sports have no automatic path: the pipeline and the admin own those lists.
const SUGGESTION_FIELDS = { name: 120, address: 200, neighborhood: 80, hours: 500, deals: 500, teams: 300, website: 200, phone: 40 };

const fail = (status, message) => Object.assign(new Error(message), { status });
const upper = v => asString(v).toUpperCase();
// Blank stays blank; anything that cannot be read is refused by name, never dropped quietly.
function weekday(v) {
  const day = upper(v);
  const hit = day && WEEKDAYS.find(d => d === day || (day.length >= 3 && d.startsWith(day.replace(/S?\.?$/, ''))));
  if (day && !hit) throw fail(400, `"${clip(v, 20)}" is not a day of the week.`);
  return hit || '';
}
function time(v) {
  const t = clockTime(v);
  if (asString(v) && !t) throw fail(400, `"${clip(v, 20)}" is not a time we can read. Try 7:00 PM.`);
  return t;
}
function amount(v) {
  const n = asString(v).replace(/[$,\s]/g, '');
  if (n && !Number.isFinite(Number(n))) throw fail(400, 'A prize amount should be a number, like 50.');
  return n;
}
function number(v, max, label) {
  const n = cleanCoord(asString(v).replace(/[$,\s]/g, ''), 0, max);
  if (n === undefined && asString(v)) throw fail(400, `"${clip(v, 20)}" does not work for ${label}. Use a number from 0 to ${max}.`);
  return n;
}
const payment = v => (/^hourly$/i.test(asString(v)) ? 'Per Hour' : asString(v));   // the maps filter on "Per Hour"
const present = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''));

// "5 Main St, Media, PA 19063" -> the separate fields the maps draw, or {} when it does not read cleanly.
function splitAddress(full) {
  const line = asString(full).replace(/,\s*(USA|United States)\.?$/i, '');
  if (/^\d[^,]*$/.test(line)) return { ADDRESS_STREET: line };
  const m = /^(\d[^,]*),\s*([^,\d]+),\s*([a-z]{2})\.?(?:\s+(\d{5}(?:-\d{4})?))?$/i.exec(line);
  return m ? present({ ADDRESS_STREET: m[1].trim(), ADDRESS_CITY: m[2].trim(), ADDRESS_STATE: m[3].toUpperCase(), ADDRESS_ZIP: m[4] }) : {};
}

// Used when an edit is sent and again when it is approved, so edits already waiting get the same care.
function cleanQuizzoChanges(changes) {
  const c = pickFields(changes, QUIZZO_EDITABLE_FIELDS);
  c.TIME = time(c.TIME); c.WEEKDAY = weekday(c.WEEKDAY);
  for (const k of ['PRIZE_1_AMOUNT', 'PRIZE_2_AMOUNT']) c[k] = amount(c[k]);
  // The maps draw ADDRESS_STREET. The old form sends only Full_Address, which nobody ever saw.
  return present(c.Full_Address && !c.ADDRESS_STREET ? { ...splitAddress(c.Full_Address), ...present(c) } : c);
}

function cleanPoolChanges(changes) {
  const c = pickFields(changes, POOL_EDITABLE_TEXT);
  if (c.Payment_Model) c.Payment_Model = payment(c.Payment_Model);
  for (const [key, [max, label]] of Object.entries(POOL_EDITABLE_NUMBERS)) {
    const n = number(changes?.[key], max, label);
    if (n !== undefined) c[key] = n;
  }
  return c;
}

// ── approval: what the admin's card adds up to ──
// A field that is on the card wins even when it was cleared. It used to fall back to what the visitor
// wrote, so text the admin deleted still went live.
const chosen = (body, key, max, sent) => (body && Object.hasOwn(body, key) ? clip(body[key], max) : asString(sent));

function quizzoForApproval(sent, body) {
  const doc = {};
  for (const [key, max] of Object.entries({ ...QUIZZO_EDITABLE_FIELDS, NEIGHBORHOOD: 80 })) doc[key] = chosen(body, key, max, key === 'Full_Address' ? sent.ADDRESS : sent[key]);
  doc.TIME = time(doc.TIME); doc.WEEKDAY = weekday(doc.WEEKDAY);
  if (!doc.BUSINESS) throw fail(400, 'This submission has no business name.');
  // The maps cannot show a quizzo without a day and a time, and a missing day used to go live as Monday.
  if (!doc.WEEKDAY || !doc.TIME) throw fail(400, 'Pick a day and a time first. The map cannot show a quizzo without them.');
  for (const k of ['PRIZE_1_AMOUNT', 'PRIZE_2_AMOUNT']) doc[k] = amount(doc[k]);
  // Written from the approved parts, so a corrected street does not leave the visitor's text in the public CSV.
  if (doc.ADDRESS_STREET) doc.Full_Address = [[doc.ADDRESS_STREET, doc.ADDRESS_UNIT].filter(Boolean).join(' '), doc.ADDRESS_CITY, [doc.ADDRESS_STATE, doc.ADDRESS_ZIP].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return present(doc);
}

function poolForApproval(sent, body) {
  const text = { name: 120, streetAddress: 200, city: 80, state: 20, zip: 12, neighborhood: 80, paymentModel: 60 };
  const out = Object.fromEntries(Object.entries(text).map(([key, max]) => [key, chosen(body, key, max, sent[key])]));
  if (!out.name) throw fail(400, 'This submission has no bar name.');
  out.paymentModel = payment(out.paymentModel);
  for (const [key, [max, label]] of Object.entries(POOL_NUMBERS)) out[key] = number(chosen(body, key, 20, sent[key]), max, label) ?? null;
  return out;
}

// Fields somebody else changed since this edit was sent: [{ field, was, now }]. Old edits carry no `was`.
const changedSince = (live, was, changes) => Object.keys(changes).filter(k => was && Object.hasOwn(was, k) && asString(was[k]) !== asString(live[k]))
  .map(field => ({ field, was: asString(was[field]), now: asString(live[field]) }));

// Throws 409 rather than undo somebody else's newer change. A field already holding the new value is
// fine: that is this same edit, approved again after a crash.
function refuseIfStale(live, was, changes, next = 'Make the change by hand if it is still right, then reject this edit.') {
  const stale = changedSince(live, was, changes).filter(c => c.now !== asString(changes[c.field]));
  if (stale.length) throw fail(409, `This bar has changed (${stale.map(c => `${c.field} is now "${c.now || 'blank'}"`).join(', ')}). ${next}`);
}
// An edit is approved for the bar named on its card and no other. Its own rename having gone through is fine.
function refuseIfOtherBar(liveName, original, renamed) {
  if (upper(liveName) !== upper(original) && !(renamed && upper(liveName) === upper(renamed))) {
    throw fail(409, `This edit says "${original}", but the bar it points to is now "${liveName}". Make the change by hand if it is still right, then reject this edit.`);
  }
}
// True when the bar already holds everything the edit asks for.
const alreadyLive = (live, changes) => !!live && Object.keys(changes).length > 0 && Object.keys(changes).every(k => asString(live[k]) === asString(changes[k]));

// ── the admin's lists: each card gets what the live map says, so nothing is approved blind ──
const LIVE = {
  qz: { name: 'BUSINESS', original: 'originalBusiness', clean: cleanQuizzoChanges, line: b => [[b.WEEKDAY, b.TIME].filter(Boolean).join(' '), b.ADDRESS_STREET || b.ADDRESS] },
  pl: { name: 'Name', original: 'originalName', clean: cleanPoolChanges, line: b => [b.Address || [b.streetAddress, b.city].filter(Boolean).join(', ')] },
};
const plain = name => asString(name).toLowerCase().replace(/^the\s+/, '').replace(/[^a-z0-9]/g, '');
const spot = b => ({ lat: b.Latitude, lng: b.Longitude });
const pinned = b => Number.isFinite(b.Latitude) && Number.isFinite(b.Longitude);
function forReview(map, { submissions, edits }, bars) {
  const m = LIVE[map], line = b => m.line(b).filter(Boolean).join(', ');
  const nameOf = b => b[m.name] || b.name;
  const alias = b => asString(b.yelpAlias || b['Yelp Alias']);   // the same Yelp page is the same bar, whatever it is called
  const same = (a, b) => (alias(a) && alias(a) === alias(b)) || (plain(nameOf(a)) === plain(nameOf(b)) && (!pinned(a) || !pinned(b) || metres(spot(a), spot(b)) < 500));
  return {
    submissions: submissions.map(s => ({ ...s, twins: [
      ...bars.filter(b => same(s, b)).map(b => ({ where: 'live', name: nameOf(b), line: line(b) })),
      ...submissions.filter(o => o !== s && same(s, o)).map(o => ({ where: 'waiting', name: nameOf(o), line: line(o) })),
    ] })),
    edits: edits.map(e => {
      let changes = e.changes || {};
      try { changes = m.clean(e.changes); } catch { /* shown as sent; approving it answers with the reason */ }
      const named = bars.filter(b => upper(b[m.name]) === upper(e[m.original]));
      const bar = e.originalId ? bars.find(b => String(b._id) === String(e.originalId)) : named.length === 1 ? named[0] : null;
      const live = bar && { name: bar[m.name], line: line(bar), values: Object.fromEntries(Object.keys(changes).map(k => [k, bar[k] ?? ''])),
        others: bars.filter(b => b !== bar && same(b, bar)).length };
      return { ...e, changes, live: live || null, sameName: named.length };
    }),
  };
}

// The live bar takes the submission's own id, so approving the same submission twice cannot add it twice.
// `already` says it was there before, so what the admin changed on the card since was not used.
async function insertOnce(Model, id, doc) {
  try { return { bar: await new Model({ ...doc, _id: id }).save(), already: false }; } catch (err) {
    const live = err.code === 11000 && await Model.findById(id);
    if (live) return { bar: live, already: true };
    if (err.code === 11000 && /Yelp Alias/.test(err.message)) {
      throw fail(409, doc['Yelp Alias'] ? `A pool bar with the Yelp page "${doc['Yelp Alias']}" is already on the map. Edit that one instead.`
        : 'The database allows only one pool bar without a Yelp page, and there already is one. Its Yelp Alias index has to be changed first.');
    }
    throw err;
  }
}

// ── stores: insert(kind, doc) -> { ...doc, id }, mine(uid) -> [{ kind, doc }] ──
const KINDS = ['new-bar', 'edit', 'new-pool-bar', 'pool-edit', 'suggestion'];
function memorySubmissions() {
  const rows = [];
  return {
    insert: async (kind, doc) => { const d = { status: 'pending', submittedAt: new Date(), ...doc, id: String(rows.length + 1).padStart(24, '0') }; rows.push({ kind, doc: d }); return d; },
    mine: async uid => rows.filter(r => r.doc.submittedBy.uid === uid),
    all: kind => rows.filter(r => r.kind === kind).map(r => r.doc),
  };
}
function mongoSubmissions(models) {                         // { 'new-bar': Pending, edit: PendingEdit, ... }
  return {
    insert: async (kind, doc) => { const saved = await models[kind].create(doc); return { ...doc, id: String(saved._id) }; },
    mine: async uid => (await Promise.all(KINDS.map(async kind =>
      (await models[kind].find({ 'submittedBy.uid': uid }).sort({ submittedAt: -1 }).limit(200).lean()).map(doc => ({ kind, doc }))))).flat(),
  };
}

function personLimiter(max, windowMs) {
  const hits = new Map();
  return (req, res, next) => {
    const uid = req.firebaseUser.uid, now = Date.now();
    let e = hits.get(uid);
    if (!e || now - e.start > windowMs) hits.set(uid, e = { count: 0, start: now });
    if (hits.size > 5000) for (const [k, v] of hits) if (now - v.start > windowMs) hits.delete(k);
    if (++e.count > max) return res.status(429).json({ error: 'That is a lot of changes at once. Try again in an hour.' });
    next();
  };
}

// findTarget(map, id) -> { name, values } of the live bar, or null.
// lookupPool({ name, location, lat, lng }) -> { alias, data } from Yelp, or null.
// hoodOf([lat, lng]) -> neighborhood name, or ''.
function createSubmissionsRouter({ store, requireUser, limit, notify, findTarget, lookupPool, hoodOf = () => '', lookupMs = 5000 }) {
  const router = express.Router();
  const gate = [limit, requireUser, personLimiter(PER_PERSON, HOUR_MS)];
  const by = req => ({ uid: req.firebaseUser.uid, email: req.firebaseUser.email });

  const route = handler => async (req, res) => {
    try { res.json(await handler(req.body || {}, req)); } catch (err) {
      if (!err.status) console.error('[submissions]', err);
      res.status(err.status || 500).json({ error: err.status ? err.message : 'Something went wrong on our side. Try again.' });
    }
  };
  // The submission is safe by now, so nothing the email does may reach the visitor.
  const announce = (req, event) => { try { Promise.resolve(notify({ ...event, by: req.firebaseUser.uid })).catch(() => {}); } catch (err) { console.error('[submissions] notify', err.message); } };

  // The live bar an edit is about. Refuses an id that belongs to a differently named bar, so an edit
  // cannot be shown to the admin as one bar and applied to another.
  async function target(map, rawId, name) {
    const id = asString(rawId);
    if (!OBJECT_ID_RE.test(id)) return {};                   // older pages send no id: matched by name on approval
    const found = await findTarget(map, id);
    if (!found) throw fail(404, 'That bar is no longer on the map. Refresh and try again.');
    if (upper(found.name) !== upper(name)) throw fail(409, 'That bar has changed since you opened it. Refresh and try again.');
    return { id, values: found.values };
  }
  // The current site leaves a bar without a neighborhood out of its list, so fill it from the pin.
  const hood = (sent, lat, lng, city) => clip(sent, 80) || (lat !== undefined && lng !== undefined && hoodOf([lat, lng])) || (/^phil(a|ly|adelphia)?\.?$/i.test(city) ? '' : city);
  const before = (changes, values) => (values ? Object.fromEntries(Object.keys(changes).map(k => [k, values[k] ?? ''])) : undefined);

  router.post('/submit-bar', ...gate, route(async (b, req) => {
    const name = clip(b.businessName, 120);
    if (!name) throw fail(400, 'Business name is required');
    const lat = cleanCoord(b.lat, -90, 90), lng = cleanCoord(b.lng, -180, 180), city = clip(b.city, 80) || 'Philadelphia';
    const doc = {
      BUSINESS: name,
      ADDRESS: clip(b.fullAddress, 200) || clip(b.streetAddress, 200),
      ADDRESS_STREET: clip(b.streetAddress, 200),
      ADDRESS_CITY: city,
      ADDRESS_STATE: clip(b.state, 20) || 'PA',
      ADDRESS_ZIP: clip(b.zip, 12),
      NEIGHBORHOOD: hood(b.neighborhood, lat, lng, city),  // as typed: capitals never matched the map's filter
      Latitude: lat, Longitude: lng,
      WEEKDAY: weekday(b.weekday),
      TIME: time(b.time),
      PRIZE_1_TYPE: clip(b.firstPrize, 80), PRIZE_1_AMOUNT: amount(b.firstPrizeAmount),
      PRIZE_2_TYPE: clip(b.secondPrize, 80), PRIZE_2_AMOUNT: amount(b.secondPrizeAmount),
      HOST: clip(b.host, 80),
      NOTES: clip(b.notes, 1000),
      submittedBy: by(req),
    };
    const saved = await store.insert('new-bar', doc);
    const { submittedBy, NOTES, BUSINESS, ADDRESS, ...fields } = doc;
    announce(req, { id: saved.id, kind: 'new', map: 'qz', name: BUSINESS, fields, notes: NOTES });
    return { success: true, message: 'Submission received. Thanks!' };
  }));

  router.post('/submit-edit', ...gate, route(async (b, req) => {
    const name = clip(b.originalBusiness, 120), notes = clip(b.notes, 1000);
    if (!name) throw fail(400, 'originalBusiness is required');
    const changes = cleanQuizzoChanges(b.changes);
    if (!Object.keys(changes).length && !notes) throw fail(400, 'Nothing to change. Fill in at least one field.');
    const bar = await target('qz', b.originalId, name), was = before(changes, bar.values);
    const saved = await store.insert('edit', { originalBusiness: name, originalId: bar.id, changes, was, notes, submittedBy: by(req) });
    announce(req, { id: saved.id, kind: 'edit', map: 'qz', name, fields: changes, was, notes });
    return { success: true, message: 'Edit submitted for review. Thanks!' };
  }));

  router.post('/submit-pool-bar', ...gate, route(async (b, req) => {
    const name = clip(b.name, 120);
    if (!name) throw fail(400, 'Bar name is required');
    const text = pickFields(b, POOL_SUBMIT_TEXT_FIELDS);
    if (text.paymentModel) text.paymentModel = payment(text.paymentModel);
    const lat = cleanCoord(b.Latitude, -90, 90), lng = cleanCoord(b.Longitude, -180, 180);
    const doc = {
      ...text, name, neighborhood: hood(text.neighborhood, lat, lng, text.city || 'Philadelphia'),
      Latitude: lat, Longitude: lng,
      ...Object.fromEntries(Object.entries(POOL_NUMBERS).map(([key, [max, label]]) => [key, number(b[key], max, label)])),
      submittedBy: by(req),
    };
    if (!text.yelpAlias) {
      let timer;
      const location = `${text.city || 'Philadelphia'}, ${text.state || 'PA'}`;
      const found = await Promise.race([
        Promise.resolve().then(() => lookupPool({ name, location, lat, lng })).catch(err => { console.warn('[submissions] Yelp lookup failed:', err.message); return null; }),
        new Promise(ok => { timer = setTimeout(() => ok(null), lookupMs); }),
      ]);
      clearTimeout(timer);
      if (found) Object.assign(doc, { yelpAlias: found.alias, yelpData: found.data });
    }
    const saved = await store.insert('new-pool-bar', doc);
    const { submittedBy, yelpData, notes, name: _, ...fields } = doc;
    announce(req, { id: saved.id, kind: 'new', map: 'pl', name, fields, notes });
    return { success: true, message: 'Pool bar submission received. Thanks!' };
  }));

  router.post('/submit-pool-bar-edit', ...gate, route(async (b, req) => {
    const name = clip(b.originalName, 120), notes = clip(b.notes, 1000);
    if (!name) throw fail(400, 'originalName is required');
    const changes = cleanPoolChanges(b.changes);
    if (!Object.keys(changes).length && !notes) throw fail(400, 'Nothing to change. Fill in at least one field.');
    const bar = await target('pl', b.originalId, name), was = before(changes, bar.values);
    const saved = await store.insert('pool-edit', { originalName: name, originalId: bar.id, changes, was, notes, submittedBy: by(req) });
    announce(req, { id: saved.id, kind: 'edit', map: 'pl', name, fields: changes, was, notes });
    return { success: true, message: 'Pool bar edit submitted for review. Thanks!' };
  }));

  router.post('/submit-suggestion', ...gate, route(async (b, req) => {
    const name = clip(b.name, 120), notes = clip(b.notes, 1000);
    if (!['hh', 'sp'].includes(b.map) || !['new', 'edit'].includes(b.kind)) throw fail(400, 'Pick which map this is for.');
    if (!name) throw fail(400, 'Bar name is required');
    const changes = pickFields(b.changes, SUGGESTION_FIELDS);
    if (!Object.keys(changes).length && !notes) throw fail(400, b.kind === 'new' ? 'Add an address or a note so we can find it.' : 'Nothing to change. Fill in at least one field.');
    const was = b.kind === 'edit' ? pickFields(b.was, SUGGESTION_FIELDS) : undefined;
    const saved = await store.insert('suggestion', {
      map: b.map, kind: b.kind, name, changes, was, notes,
      lat: cleanCoord(b.lat, -90, 90), lng: cleanCoord(b.lng, -180, 180), submittedBy: by(req),
    });
    announce(req, { id: saved.id, kind: b.kind, map: b.map, name, fields: changes, was, notes });
    return { success: true, message: 'Sent for review. Thanks!' };
  }));

  // The caller's own history, for the profile page and the app. Never anyone else's.
  router.get('/api/my-submissions', limit, requireUser, route(async (b, req) => ({
    submissions: (await store.mine(req.firebaseUser.uid)).map(({ kind, doc: d }) => ({
      kind: kind !== 'suggestion' ? kind : d.kind === 'new' ? 'suggested-bar' : 'suggested-edit',
      name: d.BUSINESS || d.name || d.originalBusiness || d.originalName || '',
      status: d.status || 'pending',
      submittedAt: d.submittedAt,
    })).sort((x, y) => new Date(y.submittedAt) - new Date(x.submittedAt)),
  })));

  return router;
}

module.exports = {
  createSubmissionsRouter, memorySubmissions, mongoSubmissions,
  cleanQuizzoChanges, cleanPoolChanges, quizzoForApproval, poolForApproval, changedSince, refuseIfStale, refuseIfOtherBar, alreadyLive, forReview, insertOnce, splitAddress,
};
