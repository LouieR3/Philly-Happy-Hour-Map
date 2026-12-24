# Accounts, lists, reviews, friends (2026-12-24)

Sign-in stays Firebase (`js/auth.js`). The server gets one router, `lib/social.js`, mounted at `/api/social`.

## Choices made (change any of them)
| Question | Choice | Why |
|---|---|---|
| Lists | Star, Save, Wishlist, separate toggles per bar | As asked |
| Bar identity | Name plus location (within 200 m), shared by all four maps | A star in Sports shows in Quizzo |
| Which bars count | Only bars the maps show, under the map's name (`lib/bar-directory.js`) | No invented bars or edited names |
| Reviews | Half a star to 5 stars, in half steps, plus optional text, one per person per bar per category (overall, happy hour, quizzo, pool, sports) | Rate the pool apart from the happy hour |
| Who sees reviews | Everyone | A review site |
| Who sees lists | Accepted friends only, can be turned off | Private by default |
| Adding friends | By handle or friend code, the other person accepts | No searching by email |
| What others see | Handle and display name. Never email or account id | Privacy |
| Default public name | First name and last initial | A review should not publish a full name unasked |
| Leaderboard | Off until the person turns it on | No names published without consent |
| Points | Approved new bar 10, approved edit 4, reviewed bar 2 (one per bar, up to 40) | Reviews need no approval, so they are capped |
| Friend requests | 50 unanswered ones per person at most; they do not fill your friend list | Strangers cannot lock you out |

## Stored (database `mappy_hour`, new collections)
`social_profiles`, `social_venues`, `social_marks`, `social_reviews`, `social_friendships`.
Contribution counts are read from the existing pending-submission collections; nothing is duplicated.
A person can delete all their social data from the account panel.

## The page
`public/app.html` with `css/app.css` and `js/app/` (`app.js` maps and list, `data.js` feeds,
`social.js` accounts). On phones the bare home address opens it; on desktop the App button in the navbar
does, and the last choice is remembered (`mh-view` in the browser). Section links like `/#quizzo` and
`index.html` always open the current site.

## Collecting (both pages)
Any star, save, wishlist or review collects a bar. Each neighborhood has levels: Novice at 1 bar, Local at
a quarter of its bars (2 to 5), Classic at half (up to 15), Expert at 80% (up to 30), then Complete. Areas
with fewer than 3 bars, and bars outside the city, only show counts. The home neighborhood is asked once
after sign-in. Levels and home are private. The rules are in `public/js/collection.js`.

Shared by both pages: `mappy-account.js` (who is signed in, saving, undo), `cheer.js` (animations),
`hoods.js` (neighborhood list, home question, outlines), `bar-form.js` (add and fix), `css/kit.css`.
`site-kit.js` puts them into the current site's popups. The old add and edit dialogs in `index.html` are
only the fallback for when `site-kit.js` does not load.

## Adding and fixing bars
Everything waits for approval on the admin page (`lib/submissions.js`). Quizzo and pool approvals write to
the live collections. Happy hour and sports suggestions are only a list on the admin page: apply those by
hand, because the Python pipeline owns the happy hour data.

Each submission sends an email (`lib/notify.js`) through Resend. Set `RESEND_API_KEY` in Railway; without
it the email is only written to the log. `NOTIFY_EMAIL` and `NOTIFY_FROM` are optional. The default sender
can only email the address the Resend account was opened with. A daily summary would replace the `send`
step in that file.

## Try it on your computer
`node dev/app-local.js`, then http://localhost:3000/app.html. Accounts are held in memory, sign-in
is fake (any name, no password), the maps read the live feeds. Two demo people, Pat and Sam, have
reviews, and Pat sends each new tester a friend request.

## Tests
`node --test lib/*.test.js`

## Before it goes live
A push to `main` publishes the page (Firebase) and the API (Railway) together. The Mongo store has
never run against a real database, so the first live sign-in is its first real test.

Open: email and password accounts are not verified, so one person can make several and tilt a rating.

## Not built yet
Photos on reviews, user reporting of reviews (an admin delete route exists), a daily summary email,
blocking a user.

**Cached scripts.** Hosting lets browsers keep pages and scripts for an hour. The newer scripts and styles load as `file.js?v=20261224` in `app.html`, `index.html`, `admin.html` and `profile.html`. When you change one, change that date everywhere it appears, or people can run old and new files together.

**Colors, light and dark.** See [STYLE.md](STYLE.md).
