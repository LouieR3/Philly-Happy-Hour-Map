# Rewarding logging Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make saving, reviewing, adding and fixing bars quick and rewarding in the app and on the current site, and email Louie on every submission.

**Architecture:** Submission routes move out of `server.js` into a router with a swappable store, like `lib/social.js`. The browser gets one shared core (account state, collection maths, celebrations, bar form) used by both `app.html` and `index.html`. Neighborhood totals come from one server endpoint; levels are worked out by one pure module.

**Tech Stack:** Express, Mongoose, plain browser scripts, Leaflet, `node --test`. No new packages.

**Spec:** `docs/superpowers/specs/2026-12-24-rewarding-logging-design.md`

## Global Constraints
- No commit, no push. No live Mongo writes. Never read `.env*` or `serviceAccountKey.json`.
- Keys only in env vars: `RESEND_API_KEY`, `NOTIFY_EMAIL` (default: first `ADMIN_EMAILS` entry), `NOTIFY_FROM` (default `Mappy Hour <onboarding@resend.dev>`).
- Keep the uncommitted half-star and gold-star work.
- Always "quizzo", never "quiz". No em dashes in text people see.
- No bundler: browser files are plain scripts. Shared pure logic uses the UMD tail in `data.js`.
- Motion: toggles 200 to 300 ms, bars 300 to 400 ms, big moments about 1 s. Reduced motion gets color and text.
- User text is escaped everywhere, email included. New write routes get their own limiter.

## Review Focus
1. Pressing Save twice fast: ends in the state of the last press.
2. Email service down or slow: the submission still succeeds, at once.
3. An edit whose id and name disagree: refused, not applied to the wrong bar.
4. An old cached page posting `Full_Address` and `19:00`: stored so the map can show it.
5. Neighborhoods with 1 to 5 bars: levels never repeat, skip past n, or divide by zero.

## Files
| File | Responsibility |
|---|---|
| `lib/notify.js` | Build and send one email per event, or log it |
| `lib/submissions.js` | Every "send for approval" route, plus my-submissions |
| `lib/bar-directory.js` | Add `list()`: each bar once, with its neighborhood |
| `public/js/collection.js` | Pure: collected rule, levels, progress (Node and browser) |
| `public/js/mappy-account.js` | Account state, marks and reviews, instant update with undo |
| `public/js/cheer.js`, `public/css/kit.css` | Pop, count, toast, big moments, above dialogs |
| `public/js/bar-form.js` | Add and edit dialog for all four maps |
| `public/js/app/hoods.js` | Collection tab, home prompt, map polygons |
| `public/js/site-kit.js` | Hooks the shared core into the current site |

### Task 1: Email
**Files:** Create `lib/notify.js`, `lib/notify.test.js`
**Produces:** `createNotifier({ apiKey, to, from, adminUrl, fetch, log, maxPerDay = 90, timeoutMs = 8000 }) -> notify(event): Promise<{ sent: boolean, reason?: string }>` that never rejects; `buildEmail(event, adminUrl) -> { subject, text, html }`. Event: `{ id, kind: 'new'|'edit', map: 'hh'|'qz'|'pl'|'sp', name, fields, was, notes }`.
- [ ] Tests: escapes `<img onerror>` in html; newline in name cannot split the subject; no key logs and sends nothing; a rejecting or hanging `fetch` resolves `{ sent: false }`; sends `Idempotency-Key` = event id; stops at `maxPerDay`; submitter email never appears.
- [ ] Run, see them fail. Implement. Run, see them pass.

### Task 2: Submissions router
**Files:** Create `lib/submissions.js`, `lib/submissions.test.js`; modify `server.js` (remove the four routes and my-submissions, mount the router, add suggestion schema and admin routes, extend contributions), `lib/social.js` (`mongoContributions({ added, edits, suggestions })`).
**Produces:** `createSubmissionsRouter({ store, requireUser, limit, notify, findTarget, lookupPool })`; `memorySubmissions()`; `mongoSubmissions(models)`. Paths unchanged, plus `POST /submit-suggestion` `{ map: 'hh'|'sp', kind, name, lat, lng, changes, notes }`. `findTarget(map, id) -> { name, values } | null`. Edits store `was` (old values).
**Rules:** 20 submissions per person per hour. `clockTime('19:00') === '7:00 PM'`. `Full_Address` without `ADDRESS_STREET` also sets `ADDRESS_STREET` to the part before the first comma. Id and name that disagree: 409.
- [ ] Tests for each rule, each route's happy path, signed out 401, unknown fields dropped, notify called once after the save and not awaited, my-submissions only shows the caller's.
- [ ] Implement, pass, then `node --check server.js`.

### Task 3: Admin page
**Files:** Modify `public/js/admin.js`, `public/admin.html`, `server.js`.
- [ ] Quizzo card starts from what was submitted (street, city, state, zip, neighborhood) and has a "Pick a day" option.
- [ ] Approving a quizzo bar with no day or time: 400 with a plain message.
- [ ] Edit card shows old value, then new.
- [ ] Suggestions list for happy hour and sports with "Mark done" and "Reject".

### Task 4: Safety review
- [ ] `gis:etl-safety-reviewer` on Tasks 1 to 3. Fix what it confirms.

### Task 5: Collection maths and bar list
**Files:** Create `public/js/collection.js`, `lib/collection.test.js`; modify `lib/bar-directory.js`, `lib/social.js`, their tests.
**Produces:** `levelsFor(n) -> [{ key, label, need }]`; `levelOf(have, n) -> { level, next, complete }`; `progress(bars, isCollected) -> { have, total, hoods: [{ name, n, have, level, next, complete }] }`. `directory.list() -> [{ slug, name, lat, lng, hood }]`. `GET /api/social/bars`. `PUT /me { home_hood }`: a polygon name, or `''` for skipped; `GET /me` returns `null` until asked.
- [ ] Tests: n=21 gives 1, 5, 11, 17; n=52 gives 1, 5, 15, 30; n=3 gives Novice, Local, Expert at 1, 2, 3; n=1 and 2 give none; needs always rise and never exceed n (check n = 3 to 60); unknown home refused; home absent from every public response.

### Task 6: Shared account core and celebrations
**Files:** Create `public/js/mappy-account.js`, `public/js/cheer.js`, `public/css/kit.css`; modify `public/js/app/social.js`, `app.js`, `app.html`, `app.css`.
- [ ] Marks change on screen first, then save; failure restores and says so; presses for one bar go in order. A press before sign-in turns the mark on, never off.
- [ ] Toasts and celebrations show above dialogs and survive a list rebuild.
- [ ] Changing the review category loads that category's own review.

### Task 7: Neighborhoods in the app
**Files:** Create `public/js/app/hoods.js`; modify `app.html`, `app.css`, `app/social.js`.
- [ ] Collection tab (total, home first, level and bar per neighborhood, tap to go there), home prompt once after sign-in, polygons on the map with an on and off button.

### Task 8: Add and edit
**Files:** Create `public/js/bar-form.js`; modify `data.js` (keep `_id`, per night for quizzo), `app.js`, `dev/app-local.js`.
- [ ] Add: pick a map, type a name, choose a match to fill the address. Edit: opens filled in, sends only changes. Typing survives a failed send. Ends on a "Sent" screen.
- [ ] Preview server runs the submissions router in memory and logs the email.

### Task 9: Current site
**Files:** Create `public/js/site-kit.js`; modify `public/index.html`, the four map scripts, `public/profile.html`.
- [ ] Marks, review, edit in each bar popup; add buttons open the shared form; collection button; saved bars on the profile page.
- [ ] Phone home address and desktop toggle, by the rules in the spec. Analytics tag in `app.html`.

### Task 10: Verify
- [ ] All `lib/*.test.js` through `gis:test-runner`. Browser check of every "Done when" item, phone and desktop, reduced motion on.
- [ ] `mappy-deploy-reviewer`. Update `design/SOCIAL.md`.
