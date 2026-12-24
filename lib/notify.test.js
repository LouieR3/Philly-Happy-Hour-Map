const test = require('node:test');
const assert = require('node:assert/strict');
const { createNotifier, buildEmail } = require('./notify');

const event = (over = {}) => ({ id: 'abc123', kind: 'new', map: 'qz', name: 'Test Tavern', fields: { WEEKDAY: 'TUESDAY', TIME: '7:00 PM' }, notes: '', ...over });
const setup = (over = {}) => {
  const calls = [], lines = [];
  const notify = createNotifier({
    apiKey: 'k', to: 'owner@example.com', from: 'Mappy <x@example.com>', adminUrl: 'https://example.com/admin.html',
    fetch: async (url, opts) => { calls.push({ url, ...opts, body: JSON.parse(opts.body) }); return { ok: true, status: 200, text: async () => '' }; },
    log: line => lines.push(line), ...over,
  });
  return { notify, calls, lines };
};

test('the email says what was sent and links to the admin page', () => {
  const mail = buildEmail(event({ notes: 'Moved from Monday' }), 'https://example.com/admin.html');
  assert.equal(mail.subject, 'New quizzo bar: Test Tavern');
  for (const part of [mail.text, mail.html]) for (const want of ['Test Tavern', 'TUESDAY', '7:00 PM', 'Moved from Monday', 'https://example.com/admin.html']) assert.ok(part.includes(want), want);
});

test('an edit shows the old value next to the new one', () => {
  const mail = buildEmail(event({ kind: 'edit', map: 'pl', fields: { Cost_Per_Game: 2 }, was: { Cost_Per_Game: 1.5 } }), 'https://example.com');
  assert.equal(mail.subject, 'Edit to a pool bar: Test Tavern');
  assert.match(mail.text, /Cost Per Game: 1\.5 -> 2/);
});

test('user text cannot inject HTML or extra header lines', () => {
  const mail = buildEmail(event({ name: 'Bad\r\nBcc: x@example.com <img src=x onerror=1>', notes: '<script>1</script>' }), 'https://example.com');
  assert.ok(!/[\r\n]/.test(mail.subject));
  assert.ok(!mail.html.includes('<img') && !mail.html.includes('<script'));
});

test("the submitter's email address is never included", () => {
  const mail = buildEmail(event({ submittedBy: { uid: 'u1', email: 'person@example.com' } }), 'https://example.com');
  assert.ok(!JSON.stringify(mail).includes('person@example.com') && !JSON.stringify(mail).includes('u1'));
});

test('sends once through the HTTPS API with a repeat-safe key', async () => {
  const { notify, calls } = setup();
  assert.deepEqual(await notify(event()), { sent: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  assert.equal(calls[0].headers.Authorization, 'Bearer k');
  assert.equal(calls[0].headers['Idempotency-Key'], 'submission-abc123');
  assert.deepEqual(calls[0].body.to, ['owner@example.com']);
});

test('with no key it logs the email and sends nothing', async () => {
  const { notify, calls, lines } = setup({ apiKey: '' });
  assert.deepEqual(await notify(event()), { sent: false, reason: 'dry run' });
  assert.equal(calls.length, 0);
  assert.match(lines.join('\n'), /New quizzo bar: Test Tavern/);
});

test('a refused, broken or hanging email service never throws', async () => {
  const refused = setup({ fetch: async () => ({ ok: false, status: 403, text: async () => 'no' }) });
  assert.equal((await refused.notify(event())).sent, false);
  const broken = setup({ fetch: async () => { throw new Error('network'); } });
  assert.equal((await broken.notify(event())).sent, false);
  const hanging = setup({ timeoutMs: 30, fetch: (u, { signal }) => new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('aborted')))) });
  assert.equal((await hanging.notify(event())).sent, false);
  assert.equal((await setup().notify(null)).sent, false);
});

test('stops at the daily cap and starts again the next day', async () => {
  let now = Date.parse('2026-12-24T12:00:00Z');
  const { notify, calls, lines } = setup({ maxPerDay: 2, now: () => now });
  for (const id of ['a', 'b', 'c', 'd']) await notify(event({ id }));
  assert.equal(calls.length, 2);
  assert.equal(lines.filter(l => /daily limit/.test(l)).length, 2);
  now += 24 * 3600_000;
  assert.equal((await notify(event({ id: 'e' }))).sent, true);
});

test('one person cannot use up everybody\'s emails, and is not named in them', async () => {
  const { notify, calls } = setup({ maxPerPerson: 2 });
  for (const id of ['a', 'b', 'c']) await notify(event({ id, by: 'uid-ann' }));
  await notify(event({ id: 'd', by: 'uid-bob' }));
  assert.equal(calls.length, 3);
  assert.ok(!JSON.stringify(calls).includes('uid-'));
});
