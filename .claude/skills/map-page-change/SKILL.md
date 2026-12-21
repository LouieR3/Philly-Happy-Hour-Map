---
name: map-page-change
description: Change an existing page in public/ (map filters, drawer, popups, nav, styles, softball, Draw Philly) or add a new page, without breaking the other maps or the live site. Use for any HTML, CSS or client JS change.
when_to_use: public/index.html, happy-hour-map.js, quizzo, pool bars, sports bars, softball, draw page, nav link, basemap, filter, slider, popup, drawer, mobile layout
---
# Change a page in public/

At its core: **the maps share code, so a change to one can reach all of them.** The basemap, the
auth module and the nav are shared; the filters and popups are per map. Find out which kind of
thing you are changing before you edit.

## Where to edit
- Per-map logic: `public/js/<map>-map.js` (`happy-hour-map.js`, `new-quizzo-map.js`,
  `pool-bars-map.js`, `sports-bars-map.js`). `quizzo-map.js` is dead code; don't edit it.
- Shared: `basemap-tiles.js` (tiles for **every** map), `auth.js` (ES module, Firebase sign-in),
  `location-services.js` (Near Me), `map-hub.js` and `mobile-filters.js` (mobile layout).
- The nav lives in `public/index.html` and is copied by hand into other pages. Adding a nav link
  means checking it still fits at about 1000 px (the "Draw" link once overflowed the navbar).
- Server data a page needs is in `server.js`. A page change that needs a new field is a
  two-target change; see Deploy.

## Rules while editing
- Tiles: use `MappyBasemap.create(map, 'dark' or 'light')`. Never write a tile URL in a page.
- API base: copy the existing `API_BASE = location.hostname === 'localhost' ? ... : Railway URL`
  pattern. Don't hardcode the Railway URL alone, and don't hardcode localhost alone.
- Credentials: a Firebase web `apiKey` in client code is fine; anything else secret is not.
- New write endpoint? Gate it (`adminAuth` or `verifyFirebaseToken`) and give it its own rate limiter.
- Mobile first: check 375 px wide and about 1000 px (the navbar breakpoint), not just desktop.
- Scripts are plain browser scripts except `auth.js` and inline `type="module"` blocks. Don't add
  `import` to a classic script.

## Verify before you say it works
1. `node --check <file>` (the hook runs it after each edit; `--input-type=module` via stdin for ES modules).
2. `preview_start` with `static-public`, then load the page. API calls fail on localhost unless a
   mock API is running; "Failed to fetch" alone is expected there, but any other console error is not.
3. `read_console_messages` for errors, `read_page` for structure, then click what you changed and read
   the state back. Don't assume.
4. `resize_window` to mobile (375 wide) and back to `desktop` when you are done.
5. Hard-reload after each script edit: the static host sets no cache headers and the preview caches
   `js/*.js` aggressively, so you can be testing a stale copy.
6. Open at least one other map that shares the file you touched (for example `index.html` after a
   `basemap-tiles.js` change), not only the one you were working on.

## Deploy
Nothing goes live until Louie pushes or merges to `main`; that deploys the static site to
Firebase Hosting and the API to Railway. Run `mappy-deploy-reviewer` first. If `public/` now
depends on a changed route in `server.js`, say which target lands first and what visitors see in
the gap. Commit or push only when asked; there is no `gh`, so give Louie the compare URL and PR text.
