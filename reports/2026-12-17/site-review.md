# Philly Mappy Hour: full site review (2026-12-17)

Four independent reviews, merged and de-duplicated:

| Review | Method | Could not test |
|---|---|---|
| Backend (`server.js`, ~60 routes) | Read every write/admin route; ran the server locally on a dummy DB and hit it with curl | Anything needing real Mongo or Firebase |
| Front end (client JS, forms, admin screens) | Read code, cross-checked against server routes | Nothing was run in a browser |
| UX / accessibility / mobile | Read HTML and CSS, computed contrast ratios | Rendering (a few items marked "needs visual check") |
| Live QA | Real pages in the browser against a mock API with forced 400/401/429/500/slow/non-JSON responses | Real Firebase sign-in, real Mongo, real admin cookie, touch drawing, geolocation |

No repo file was edited and no write request reached production.

**Evidence tags:** OBS = seen live in the browser. RUN = reproduced by running code. READ = confirmed by reading code. The "Agree" column counts how many of the four reviews found the same thing independently. Items marked VERIFIED were re-checked by me in the code before this report was written.

---

## Fix first (Critical)

| # | Problem | Evidence | Agree | Where |
|---|---|---|---|---|
| 1 | **All four submit forms (add bar, edit bar, add pool bar, edit pool bar) show "sent for review!" on any server reply**, including 400, 401, 429 and 500, then clear the form and close the modal. The user's entry is lost. The throttle wrapper also doesn't await the request, so the button re-enables at once and a slow API gets duplicate submits. | OBS, VERIFIED | 4 of 4 | `new-quizzo-map.js:902-916, 1080-1095`; `pool-bars-map.js:805-818, 900-912` |
| 2 | **Stored XSS in the admin tables.** A user submits a bar named `<img src=x onerror=...>`. The pending card escapes it, the admin approves, and the next time the Quizzo or Pool tab loads the script runs with the admin cookie, so it can approve, delete or import anything. Names are also put into inline `onclick` strings, which a `'` or `"` in the name breaks (Delete silently does nothing). | OBS (payload executed), READ | 3 of 4 | `admin.js:618-635, 953-965, 1123-1131, 1202, 1527-1529, 1612-1621, 1316` |
| 3 | **Same unescaped data on the public maps**, so an approved submission runs script for every visitor (Quizzo popups, cards and drawer, pool cards, Bar Map popup, sports popups). `javascript:` URLs also pass into `href` from Website fields. | READ, partly OBS | 3 of 4 | `new-quizzo-map.js:459-483, 704, 941, 1154`; `pool-bars-map.js:471-489, 550, 852`; `index.html:1497-1502`; `sports-bars-map.js:223-247` |
| 4 | **Approve and reject are not atomic or idempotent.** Double-click, two admins, or approve-then-reject creates duplicate live bars or marks a live bar "rejected" (users then see their live bar as rejected). If a later step fails (CSV write), the admin gets a 500 while the bar is already live, and retrying duplicates it. | OBS (2 POSTs, duplicate inserted in mirror), READ | 3 of 4 | `server.js:541-619, 900-971`; `admin.js:366-404, 468-487` |
| 5 | **Approving a new bar throws away what the user submitted.** Street, ZIP, neighborhood and lat/lng come only from the admin's override boxes, which start blank. Click Approve and the bar is created with no coordinates, so it never appears on the map or in the neighborhood list. City and State are pre-filled `PHILADELPHIA`/`PA` for every approval, so a Camden bar becomes a Philadelphia bar. | READ | 3 of 4 | `server.js:549-565`; `admin.js:200-212` |
| 6 | **Edit-a-bar approvals hit the wrong bar or fail.** The public APIs hide `_id`, so the edit has only the name. Renaming a bar gives "Original bar not found". Two bars with the same name (one Quizzo row per weekday) updates an arbitrary one. Address edits and notes are silently dropped (`Full_Address` is not in the schema, `notes` vs `NOTES`). A blank pool address would wipe the stored one. | OBS (payloads), READ | 3 of 4 | `server.js:208-231, 424-432, 594-619, 951-971`; `new-quizzo-map.js:1059-1083`; `pool-bars-map.js:888-903` |
| 7 | **Admin password can be brute-forced after one captcha solve.** The captcha token lives 30 minutes and is deleted only on a correct password, and `/admin/login` has no rate limit. Five wrong guesses then a correct one all succeeded with the same token. The captcha answer is one fixed value in an env var. | RUN | 2 of 4 | `server.js:315-343, 1745-1773` |
| 8 | **The Mongo connection string is printed to the log at every boot** (`console.log("Mappy Hour URI:", ...)`), so the Atlas credentials sit in Railway logs. Both connections also set `tlsAllowInvalidCertificates: true`, commented "temporary". If `MONGODB_URI` is ever unset the boot crashes on `.replace`. | RUN, VERIFIED | 1 of 4 | `server.js:143, 152` |

## High

| # | Problem | Evidence | Agree | Where |
|---|---|---|---|---|
| 9 | **The Happy Hour map shows nothing until you click a neighborhood**, so the day, time and drink filters look broken. On mobile the only instruction is hidden. Polygon counts ignore the filters. On mobile, applying the filter sheet clears neighborhoods you picked on the map. *This may be deliberate; if so, it still needs an on-screen cue.* | OBS, VERIFIED | 3 of 4 | `happy-hour-map.js:133-139, 211-218, 357-371`; `index.html:1100-1161` |
| 10 | **Search escaping is broken.** `/[.*+?^${}()|[\\]\\]/g` closes the character class early and escapes nothing. `((`, `c++` and `[x` produce an invalid regex and a 500 (with the Mongo error text). `.*` returns every bar. `(a+)+$` is a ReDoS pattern. `q[]=a&q[]=b` also 500s. On the client, a 500 or 429 then crashes with `bars.forEach is not a function` and the user sees nothing. | RUN (regex run on the inputs), OBS | 3 of 4 | `server.js:1337`; `new-quizzo-map.js:694-718`; `pool-bars-map.js:533-576` |
| 11 | **Legacy `login.html` leaks passwords into the URL.** Its forms have no `action` or `method`, so submit does a GET with `?email=...&pswd=...`, which lands in history and Google Analytics. It is deployed but unlinked from the site. `forgot-password.html` (linked from it) calls a route that does not exist and throws on a missing element. | OBS, VERIFIED | 3 of 4 | `login.html:61-78`; `forgot-password.html:83-122` |
| 12 | **No password reset in the live sign-in modal.** Anyone who signs up with email and forgets the password is locked out. Google popup failures (blocked, closed) only `console.error`, so the button appears to do nothing, which is common on iOS Safari. No confirm-password field, no verification email, and the server never checks `email_verified` on submissions. | OBS, READ | 3 of 4 | `auth.js:36-43, 100-152`; `index.html:1399-1423` |
| 13 | **Edit form can't be submitted without retyping the time.** Existing times are `"7:00 PM"`, but `<input type=time>` clears that string, and the field is required. New or edited times go out as `20:00`, which `getTimeBucket` can't parse, so edited bars drop out of the Start Time filter. | OBS, READ | 2 of 4 | `index.html:475, 554`; `new-quizzo-map.js:72-85, 802, 869, 1075` |
| 14 | **Submit routes trust the request body.** `{...req.body}` goes into the pool model: a user can set `status`, `_id`, `submittedAt` and an arbitrary `yelpData` object, which approval copies into the public collection. Edit `changes` is `$set` as-is (e.g. `Verified:true`, `Latitude`). No field whitelist, no URL scheme check. | READ | 1 of 4 | `server.js:823, 859, 907-929, 960` |
| 15 | **Any Firebase account can burn Yelp quota** by looping `/submit-pool-bar` without an alias (two Yelp calls each, no per-user limit). Yelp and Nominatim calls have no timeout. The first search hit is stored with no name check, and `Website` becomes the Yelp page URL. | READ | 1 of 4 | `server.js:827-857, 1428-1443, 440-452` |
| 16 | **Admin has no handling for an expired session or a server error.** A 401 shows "Unauthorized" or "Cannot read properties of undefined (reading 'length')" with "0 pending", and never redirects to login. A Railway 502 shows "Unexpected token <". `refreshBadge` has no catch. | OBS | 2 of 4 | `admin.js:79-89, 144, 431-442, 928-1106` |
| 17 | **Validation is thin everywhere data comes in.** Blank lat becomes 0,0. `lat:"abc"` and PRIZE `"$100"` give a Mongoose 500 (a stuck submission that can't be approved). Invalid ObjectIds give a 500 that leaks the model name. Sports/pool/quizzo admin writes pass `req.body` into `$set`. No duplicate detection on submissions, no per-user quota, `/admin/pending` unbounded. | RUN, READ | 3 of 4 | `server.js:462-521, 732, 745, 1661, 1675, 1893` |
| 18 | **Rate limiting probably counts all visitors as one.** `rateLimit` keys on `req.ip` with no `trust proxy`, so behind Railway `/api/search-bars` allows 20 requests a minute in total. One scripted client or one fast typist can 429 everyone. Search also has no debounce or request cancellation. *Already noted in CLAUDE.md.* | READ (not proven live) | 3 of 4 | `server.js:392-419, 1331` |
| 19 | **No loading or error state on any map.** If Railway is cold or down, every map is blank with no spinner and no message, which looks like "no bars". Errors are swallowed into `[]`. | OBS, READ | 3 of 4 | `happy-hour-map.js:261-279`; `new-quizzo-map.js:562`; `pool-bars-map.js:445`; `sports-bars-map.js:799`; `index.html:1486-1506` |
| 20 | **Quizzo approval can't create duplicates safely and `quizzo-to-bars` dupes bars.** Name match is case-sensitive, Quizzo names are uppercase, so a bar already in `bars` is added again. | READ | 1 of 4 | `server.js:1601-1649` |

## Medium

**Admin tools**
- Approve and Save buttons have no disabled state. Double-clicking Save creates duplicate pool or quizzo bars, and double-clicking "Add" gives a generic "HTTP 500" (`admin.js:794-875, 1019-1068, 1861`).
- Saving can't clear a field (empty inputs are dropped). `parseFloat`/`isNaN` coercion turns ZIP `08002` into `8002`, a bar named `1984` into a number, and a cost of `0` into `null`. Latitude 999 and rating 9 are accepted (`admin.js:807-824, 1024-1033`).
- A 300-character unbroken name pushes Approve and Reject off-screen (page width 4184px). No `maxlength` anywhere (OBS).
- Pool "Cost" column checks `"per_hour"` but data holds `"Per Hour"`, so hourly bars show "—" (`admin.js:610`).
- Photo delete selection goes out of sync with the checkboxes after filtering; `Promise.all` can half-apply (`admin.js:1367-1435`).
- Sports bar modal can wipe a bar's teams if the teams list fails to load. Two teams in one league lose one (`admin.js:1583-1777`, `server.js:1891`).
- Yelp search fires twice on Enter (handler bound twice, `admin.js:120, 890`). Yelp toast text is doubled.
- Admin login can loop in browsers that block third-party cookies (login succeeds, cookie not stored, redirect bounces). Softball shows the edit form because `res.ok`, then Save says "Not authorized".
- Admin modals close on a drag release outside the card and lose edits.
- CSV export: formula injection (`=HYPERLINK(...)` is written as-is), and the file is written to Railway's temporary disk and never reaches the Firebase-hosted site, so "CSV exported" has no real effect. It is also written inline after every Quizzo write; a failure turns a successful write into a 500.
- Yelp import dedupes on `Yelp Alias`, which may be undefined. No unique index, so a double-click can insert two bars. Photo fetch overwrites curated photo removals.

**Softball**
- Editor accepts negative scores, `H > AB`, blank scores saved as 0-0, a result that doesn't match the score, and NaN. PUT with no `players` wipes the box score. POST defaults `result` to `W`. `game_number` collides after a delete. The seed re-creates deleted scheduled games on every boot. `g.result in record` is true for `constructor`. Names are put into `innerHTML` unescaped (`softball.js:343-504, 727-773`; `server.js:2112-2219`).

**Public site**
- Mobile pool filters (neighborhood, price) do nothing; the Region filter on pool and Quizzo does not filter markers (`mobile-filters.js:230-239`; `pool-bars-map.js:129-137`).
- Mobile filter sets differ from desktop (Quizzo is missing First Prize and Region, Sports is missing Team and World Cup).
- Auth modal opens on top of the half-filled add form (stacked modals) and the user is not told to press Submit again. Sign-in should be required before the form opens.
- Add form: "not in Philadelphia" leaves city/state optional but the server fills `Philadelphia`/`PA`. Prize type is sent differently by add and edit, which doubles the filter entries. Neighborhood is uppercased by the server but filters use Title Case.
- Pool add form's Mon-Sun hours inputs are never sent.
- `/api/bar-photos` returns 500 on any `%` in a name (double decode).
- Draw Philly: a script can fill the newest-600 window per area; an expired token is silently treated as anonymous.
- Session secret falls back to `mappy:<ADMIN_PASSWORD>`; sessions cannot be revoked; CORS allows `localhost:3000` and `127.0.0.1:5500` in production.

## Accessibility and mobile (UX review)

- **Keyboard:** the Quizzo/Pool/Sports filter dropdowns, bar cards, edit-search results and softball tabs are click-only `<li>`/`<div>` elements. Mobile filter sheets and drawers have no `role="dialog"`, no focus handling, no Escape, and unlabeled close buttons.
- **Contrast failures (computed):** button hover/focus white on emerald 2.5:1 (this is also the focus state); muted text `#64748b` on dark panels 2.8 to 3.7:1; drawer search placeholder (the only label) 2.8:1.
- **Labels:** the Happy Hour day/drink/neighborhood selects and most search boxes have no accessible name. Radios have no fieldset. Required fields are unmarked. ZIP lacks `inputmode`.
- **Hour slider:** screen readers hear "660" (no `aria-valuetext`), 16px thumbs, track click does nothing, range ends at midnight, no "Now" or "After work" presets.
- **Touch targets** under 44px: icon-only Add/Edit buttons, drawer and sheet close buttons, slider thumbs, footer links. Softball stat help appears on hover only, so never on touch.
- **Navigation:** every page has a different header. Draw and Softball have only a back arrow; Sips and Restaurant Week are unreachable; Happy Hour is the 4th tab and the mobile hub opens on Quizzo. Home nav wraps to two lines at 1280px. Draw has no email sign-in option and keeps the user's name visible after sign out.
- **Weight and fragility:** jQuery is loaded twice, Mapbox GL, DataTables and Papa Parse are loaded and unused, Bootstrap CSS is unpinned while the JS is pinned, five maps start on load, no image `width`/`height`/`lazy`.
- **Copy:** em dashes in about 15 user-facing strings, "Menu items not parsed yet" shown to users, unfinished "coming soon" section, "Vetruvian" typo, a tagline that doesn't say what the site does, empty meta description, no Open Graph tags.

## Stale or orphan pages (public, unlinked, or broken)

`login.html` and `forgot-password.html` (broken, see #11); `indexTest.html`, `indexTest2.html`, `holding.html` (overflows on mobile, broken images), `eye-of-eden.html` (six autoplay embeds), `birthday.html`; Folium exports `quizzo_map.html`, `rw_map.html`, `sips_map.html`, `sips_map_2024.html` (hardcoded CARTO tiles, which breaks the basemap rule, zoom disabled via `user-scalable=no`, empty titles, no home link); `404.html` is the Firebase default with no link home; `public/js/migrate.js`; `quizzo-map.js` is loaded by no page.

## Data observed in production

3 of 152 happy-hour rows list the same window twice; 3 Quizzo bars have no latitude; Quizzo `TIME` mixes `07:00` and `7:00 PM`; `bar-photos` is called with about 100 names in one query string.

## What is solid

- **Gating:** every `/admin/*` route and the softball PUT/POST/DELETE use `adminAuth`; no ungated write route was found. Admin cookie is signed, HttpOnly, timing-safe, with an Origin check. A cross-origin POST to `/admin/export-csv` got 403. Firebase admin login requires a verified email in `ADMIN_EMAILS`.
- **Operator injection:** the sanitizer covers body, query and params recursively; `submittedBy` always comes from the verified token.
- **Draw Philly** is the strongest feature: strict server validation, shared client/server validator, correct per-IP limiter, clear error messages for every failure mode tested (400, 429, 500, non-JSON, 502, hang), 44px targets, reduced-motion support.
- Pending-submission cards, profile page, the pool popup and Happy Hour popups escape output correctly. Softball handles 401/403 and empty/error states. Happy Hour desktop filters, Reset and hostile search strings behaved.
- Signed-out submit prompts sign-in; the sign-in modal maps most Firebase errors to plain messages.

## Suggested order of work

1. **One shared escape helper** applied to admin.js and every map script, `href` limited to `http(s)`. Closes #2 and #3 in one pass.
2. **Check `response.ok` in the four submit handlers** and return the fetch promise to the throttle. Closes #1.
3. **Server: claim submissions atomically** (`status:'pending'` to `processing`), copy every submitted field on approve, copy lat/lng and neighborhood, and send a stable id for edits. Closes #4, #5, #6.
4. **Secrets and login hardening:** delete the URI log line, remove `tlsAllowInvalidCertificates`, consume the captcha token per attempt and rate-limit `/admin/login`. Closes #7, #8.
5. **Search escape fix, ObjectId validation, a JSON error handler, a field whitelist on submit routes.** Closes #10, #14, #17.
6. **Delete `login.html` and `forgot-password.html`**, add password reset to the modal, surface Google sign-in errors. Closes #11, #12.
7. **Happy Hour default view, load/error states, mobile filter parity.** Closes #9, #19 and the mobile filter bugs.
8. **Accessibility pass** (dialogs, labels, contrast tokens, slider) and cleanup of orphan pages.
