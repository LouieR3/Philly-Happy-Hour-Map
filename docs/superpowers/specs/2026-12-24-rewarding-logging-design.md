# Rewarding logging, neighborhood levels, easy add and edit (2026-12-24)

Status: approach agreed with Louie 2026-12-24. Not committed. Nothing here is live.

## Why
People log more when one tap visibly fills in something they own. Today starring, saving and
wishlisting count toward nothing, progress is hidden in the account window, and the app cannot add
or edit a bar.

## Goals
1. A small animation on save, star, wishlist and review.
2. A visible collection: progress per neighborhood, with levels, on the map and in a list.
3. Quick "add a bar" and pre-filled "edit this bar", each ending in a clear success moment.
4. One email to the site owner per submission that reaches the admin page.
5. Phones open the app from the home address. Desktop gets a toggle between site and app.

All of it in both `public/app.html` and the current site (`public/index.html`).

## Not goals
- Streaks, drink counts, or credit for repeat visits. A bar counts once.
- A daily summary email (later; the stored submissions already carry a date and status).
- A "Been" button. Automatic changes to happy hour data (the Python pipeline owns it).

## Failure would be
- A submission lost or refused because the email failed.
- An animation that says "saved" when the save failed.
- A phone visitor who cannot get back to the current site, or a shared link that stops working.

## Approaches
| Way | Trade-off |
|---|---|
| **One shared core for app and site (picked)** | Each fix happens once. Needs small adapters on the current site. |
| Separate versions | Quicker to start, every fix done twice. |
| App only, site links to it | Cheapest, but the current site does not get the features. |

## Collected
A bar is collected when the person has starred, saved, wishlisted or reviewed it. Bars are matched the
way accounts already do it: name plus location within 200 m. The rule lives in one function.
Totals come from the four themed maps, each bar counted once (411 on 2026-12-24).

## Neighborhoods
- A bar's neighborhood for progress is the polygon it sits in (`philadelphia-neighborhoods.geojson`),
  not the free-text name in the feeds, so all maps agree. No polygon means "Outside Philly".
- "Outside Philly" and neighborhoods with fewer than 3 bars show a count and have no level.

| Level | Bars needed (n = bars in the neighborhood) | Fishtown, 21 | Rittenhouse, 52 |
|---|---|---|---|
| Novice | 1 | 1 | 1 |
| Local | min(5, 25% rounded up), at least 2 | 5 | 5 |
| Classic | min(15, 50% rounded up), above Local | 11 | 15 |
| Expert | min(30, 80% rounded up), above Classic, never more than n | 17 | 30 |

A 3-bar neighborhood has no room for four steps, so it goes Novice, Local, Expert.
Collecting every bar adds a "Complete" mark beside the level.

- Map: polygons fill darker by level. Home gets an outline. The layer can be turned off.
- List: home first, then the neighborhoods the person is furthest into.
- Levels and home are private. Friends and the leaderboard do not see them.

## Home neighborhood
Asked once after sign-in, with Skip. Changeable in the account window. Stored on the person's profile as
a neighborhood name, checked on the server against the polygon list. "Use my location" is worked out in
the browser; the location itself is never sent.

## Feedback
- The button changes at once and the count ticks up. A failed save goes back and says so.
- Toggle pop 200 to 300 ms. Review stars fill left to right. Progress bars 300 to 400 ms.
- Bigger moment (about 1 s, never blocking): new level, neighborhood complete, submission sent.
- Reduced motion: color and text only. Success is always announced in text.
- Animations must survive the list being rebuilt after each save, and must show above open dialogs.

## Add and edit
- Quizzo and pool: existing queues and approval. Edit opens from the bar, filled in, and sends its `_id`
  (one per night for quizzo) with changed fields only.
- Happy hour and sports: no path exists today. New "suggestions" queue on the admin page. Louie applies
  them by hand and marks them done.
- Everything waits for approval. The person sees pending, approved or not used.
- Per-person limit on every submission route.

Bugs fixed on the way: quizzo address edits saved to a field the map never reads; quizzo time blank in the
edit form (feed has "7:00 PM", the box needs "19:00") and submitted times stored in the wrong format;
admin card forcing Philadelphia, PA and Monday; pool "Per Hour" and "Hourly" mismatch; an edit whose name
and id point at different bars.

## Email
Sent after the submission is stored, never awaited by the person's request, with a timeout. Goes through
Resend's HTTPS API (Railway allows SMTP only on Pro). Env vars: `RESEND_API_KEY`, `NOTIFY_EMAIL`,
`NOTIFY_FROM`. With no key it logs what it would send, which is also the dry run. User text is escaped, and
the submitter's email address is left out of the message (it is on the admin page). One `notify(event)`
function, so a daily summary can replace the per-submission send later.

## Home address
On `/` only, on a phone-size screen, with no hash or bar link and no saved "site" choice, go to `app.html`.
`index.html` stays the address of the current site. The desktop toggle remembers the choice. The app gets
the Google Analytics tag the home page has, or phone visits would drop out of the stats.

## Constraints
No commit or push. No live Mongo writes. Keys only in env vars. The uncommitted half-star and gold-star work
stays. Submission routes move out of `server.js` into `lib/` with a swappable store, so the preview and tests
can run them in memory.

## Left to the builder
Exact visuals, wording and file split, within the existing app styles.
