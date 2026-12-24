// Emails the site owner about a submission waiting on the admin page (2026-12-24).
//
// Rules that must hold: it never throws and never holds up the person who submitted, user text is
// escaped, and the submitter's address stays out of the message (it is on the admin page).
// Goes over HTTPS because Railway only allows SMTP on its Pro plan. With no key it logs instead.
// For a daily summary later: call notify() from a daily job over the stored submissions instead.
const ENDPOINT = 'https://api.resend.com/emails';
const DAY_MS = 24 * 3600_000;
const MAPS = { hh: 'happy hour', qz: 'quizzo bar', pl: 'pool bar', sp: 'sports bar' };

const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const oneLine = v => String(v ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();
const label = key => oneLine(key).replace(/_/g, ' ').replace(/\b([A-Z])([A-Z]+)\b/g, (m, a, b) => a + b.toLowerCase());

function buildEmail(event, adminUrl) {
  const what = MAPS[event.map] || 'bar', name = oneLine(event.name).slice(0, 120);
  const subject = event.kind === 'edit' ? `Edit to a ${what}: ${name}` : `New ${what}: ${name}`;
  const rows = Object.entries(event.fields || {})
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => {
      const before = event.kind === 'edit' ? oneLine(event.was?.[k]) || 'blank' : '';
      return { k: label(k), before, after: oneLine(v) };
    });
  const notes = String(event.notes || '').trim();
  return {
    subject,
    text: [subject, '', ...rows.map(r => `${r.k}: ${r.before ? `${r.before} -> ` : ''}${r.after}`),
      ...(notes ? ['', `Note: ${notes}`] : []), '', `Review it: ${adminUrl}`].join('\n'),
    html: `<h2 style="margin:0 0 12px">${esc(subject)}</h2><table cellpadding="4">${rows.map(r =>
      `<tr><td style="color:#666">${esc(r.k)}</td><td>${r.before ? `<s style="color:#999">${esc(r.before)}</s> ` : ''}<b>${esc(r.after)}</b></td></tr>`).join('')}</table>`
      + `${notes ? `<p>Note: ${esc(notes)}</p>` : ''}<p><a href="${esc(adminUrl)}">Review it on the admin page</a></p>`,
  };
}

// Returns notify(event), which always resolves to { sent } and never rejects.
function createNotifier({ apiKey, to, from, adminUrl, fetch = globalThis.fetch, log = console.log, maxPerDay = 90, maxPerPerson = 15, timeoutMs = 8000, now = Date.now }) {
  let day = null, count = 0, people = new Map();           // event.by is only counted here, never put in the email
  return async function notify(event) {
    try {
      const mail = buildEmail(event, adminUrl);
      if (!apiKey || !to) {
        log(`[notify] dry run, no email sent:\n${mail.text}`);
        return { sent: false, reason: 'dry run' };
      }
      const today = Math.floor(now() / DAY_MS);
      if (today !== day) { day = today; count = 0; people = new Map(); }
      const theirs = people.get(event.by) || 0;
      if (count >= maxPerDay || (event.by && theirs >= maxPerPerson)) {
        log(`[notify] daily limit reached, not emailed: ${mail.subject}`);
        return { sent: false, reason: 'daily limit' };
      }
      count += 1; people.set(event.by, theirs + 1);
      const stop = new AbortController(), timer = setTimeout(() => stop.abort(), timeoutMs);
      try {
        const res = await fetch(ENDPOINT, {
          method: 'POST', signal: stop.signal,
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `submission-${event.id}` },
          body: JSON.stringify({ from, to: [to], ...mail }),
        });
        if (!res.ok) throw new Error(`email service answered ${res.status}`);
        return { sent: true };
      } finally { clearTimeout(timer); }
    } catch (err) {
      log(`[notify] not emailed (${err.message}). The submission is still on the admin page.`);
      return { sent: false, reason: err.message };
    }
  };
}

module.exports = { createNotifier, buildEmail };
