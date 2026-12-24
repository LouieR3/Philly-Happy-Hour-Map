# Accounts, lists, reviews, friends (2026-12-24)

Sign-in stays Firebase (`js/auth.js`). The server gets one router, `lib/social.js`, mounted at `/api/social`.

## Choices made (change any of them)
| Question | Choice | Why |
|---|---|---|
| Lists | Star, Save, Wishlist, separate toggles per bar | As asked |
| Bar identity | Name plus location (within 200 m), shared by all four maps | A star in Sports shows in Quizzo |
| Which bars count | Only bars the maps show, under the map's name (`lib/bar-directory.js`) | No invented bars or edited names |
| Reviews | 1 to 5 stars plus optional text, one per person per bar per category (overall, happy hour, quizzo, pool, sports) | Rate the pool apart from the happy hour |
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
`social.js` accounts). Nothing on the current site links to it.

## Try it on your computer
`node dev/app-local.js`, then http://localhost:3000/app.html. Accounts are held in memory, sign-in
is fake (any name, no password), the maps read the live feeds. Two demo people, Pat and Sam, have
reviews, and Pat sends each new tester a friend request.

## Tests
`node --test lib/social.test.js lib/bar-directory.test.js lib/app-data.test.js`

## Before it goes live
A push to `main` publishes the page (Firebase) and the API (Railway) together. The Mongo store has
never run against a real database, so the first live sign-in is its first real test.

Open: email and password accounts are not verified, so one person can make several and tilt a rating.

## Not built yet
Add and edit bar forms inside the new page, photos on reviews, user reporting of reviews
(an admin delete route exists), notifications, blocking a user.
