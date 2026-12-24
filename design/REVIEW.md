# Site redesign: review and options (2026-12-23)

Demos are in this folder. Nothing in `public/` or `server.js` changed, and `design/` is not served by
Firebase or Railway. To run them: preview config `design-demo` (port 8081).

| File | What it shows |
|---|---|
| `logos.html` | Five logo concepts, light, dark and icon sizes |
| `app.html` | Map-first app for desktop and phone: time bar, bottom sheet, three looks |
| `tonight.html` | Scroll story: the clock moves and happy hours light up |
| `data.js` | Read-only snapshot of the public happy hour feed, 150 bars |
| `data-lines.js` | Snapshot of the Quizzo, pool and sports feeds |

`app.html` builds all four maps on one engine (`app.js`, one definition per map). `data-lines.js` is a
read-only snapshot of the Quizzo, pool and sports feeds. Venues with no neighborhood are labelled from the
city polygons or their town. World Cup filtering is left out because the tournament is over.
Not in the demo: add and edit forms, sign-in and admin.

## Broken on the live site now
Checked in a browser:
1. Sports, phone: the filter button does nothing. The script adds `.open`, the CSS shows `.active`
   (`sports-bars-map.js:934`, `dark-theme.css:572`).
2. Sports opens locked to World Cup (18 of 102 bars). The tournament ended in July 2026.
3. Desktop: a full-screen splash sits above every map, the nav wraps at 1280 px, and the happy hour map
   is empty until a neighborhood is clicked.

Found by reading code, not yet reproduced:
- Phone: add/edit modals and filter sheets sit under the nav or the backdrop (`map-hub.css:85`).
- Pool, phone: only the table filter works (`mobile-filters.js:233` vs `pool-bars-map.js:141`).
- Quizzo and Pool: filters change the pins but not the list.
- Quizzo: 23 of 44 neighborhood options match no bar. Desktop list drops bars with no neighborhood.
- Region filters on three maps zoom but do not filter.
- Happy hour, phone: Apply clears neighborhoods picked on the map.
- Sports admin save keeps one team per league and drops the rest (`admin.js:1705`). Data loss.

## Cleanup and speed
- Stale and unlinked: `quizzo_map.html`, `sips_map.html`, `sips_map_2024.html`, `rw_map.html`,
  `eye-of-eden.html`, `indexTest*.html`, `js/migrate.js`. Removing them changes the live site.
- Home page loads Mapbox GL (1.5 MB), jQuery twice, Papa Parse and DataTables, none of them used.
- 2 MB headshot image. Five maps start and fetch at once.
- No cache headers in `firebase.json`, so returning visitors can run old scripts.
- `CLAUDE.md` says zoom 17 to 19 uses OpenStreetMap tiles. `basemap-tiles.js` does not do that,
  so deep zoom is still blurry.

## Data the new design will expose
- The feed repeats time windows for some bars ("Mon-Fri 5-7; Mon-Fri 5-7").
- Old extraction output still shows as deals ("T H I B I T E S", "Quizzo Night At 7Pm $3.5").
- Some windows look like opening hours.
A real pass 2 run fixes the deals. The windows need pass 1.

## What the API already supports
On now, starting soon, search, drink and price filters, near me, favorites (on the device), share links
and one search across all four maps need no server change. There is no shared bar ID across the maps,
so combined results have to match on name.

## Options
A. **One new app page, built beside the old one.** Four maps as tabs on one map, one set of filters,
   list and phone sheet. Switch the home page over when you are happy. Most work; removes the causes of
   most bugs above. Recommended.
B. **Re-skin the current page.** New colors, header and effects over the existing scripts. Faster, but
   keeps four copies of the filter logic and the five-maps-at-once load.
C. **Fix, then replace one map at a time** inside the current page. Always shippable, but the look is
   mixed for a while.

With A: first ship the two Sports fixes, then the shell and happy hour, then Quizzo, Pool, Sports, then
the other pages (Draw, softball, profile) get the shared header. Admin stays as is apart from the
team-saving bug.
