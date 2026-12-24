// Cleaning request values. Moved out of server.js on 2026-12-24 so lib/submissions.js can share them.
const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;

function asString(v) {
  if (v === undefined || v === null) return '';
  return String(Array.isArray(v) ? v.join(' ') : v).trim();
}

// Trim a request value to a string of at most `max` characters.
function clip(v, max = 200) {
  return asString(v).slice(0, max);
}

// Pick only the allowed keys from an object, as clipped strings, dropping blanks.
// `allowed` maps field name -> max length. Anything not listed is discarded, so a
// submitter can never set `status`, `Verified`, `Notes`, or any other field we did
// not put on the form.
function pickFields(source, allowed) {
  const out = {};
  if (!source || typeof source !== 'object' || Array.isArray(source)) return out;
  for (const [key, max] of Object.entries(allowed)) {
    if (source[key] === undefined || source[key] === null) continue;
    const val = clip(source[key], max);
    if (val) out[key] = val;
  }
  return out;
}

// A number in range (latitude, tables, cost), or undefined when missing or out of range.
function cleanCoord(v, min, max) {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : undefined;
}

// "19:00" (a time box) or "7pm" -> "7:00 PM", the form the quizzo data and map filters use.
// 2026-12-24: submitted times were stored as "19:00", which the map's time filter cannot read.
// A bare "7:00" is refused, not guessed: a time box always sends two digits ("07:00").
function clockTime(v) {
  const m = /^(\d{1,2})(?::(\d\d))?\s*([ap])?\.?m?\.?$/i.exec(asString(v));
  if (!m) return '';
  let h = +m[1]; const min = +(m[2] || 0), half = (m[3] || '').toLowerCase();
  if (min > 59 || h > 23 || (half && (h < 1 || h > 12)) || (!half && (m[2] === undefined || m[1].length < 2))) return '';
  if (half) h = h % 12 + (half === 'p' ? 12 : 0);
  return `${h % 12 || 12}:${String(min).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

module.exports = { OBJECT_ID_RE, asString, clip, pickFields, cleanCoord, clockTime };
