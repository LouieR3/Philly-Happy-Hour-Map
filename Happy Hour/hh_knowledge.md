# Happy hour reading notes

At its core: **a happy hour is a price that applies inside a time window, and almost every
reading mistake comes from losing track of where the price or the window was printed.**
These notes record the patterns seen so far, so a person, Claude, or a prompt for a local
model can apply the same rules. They are a living file: add a pattern when a bar breaks a rule.

Evidence labels used below:
- **[drafts]** seen in the 12 real bars first-drafted by Claude (`bakeoff/teacher_draft.jsonl`). Drafts are
  guesses until Louie verifies them in `bakeoff.py label`.
- **[db]** visible in what the database holds now (made by an earlier run of the local pipeline).
- **[smoke]** local `llama3.1:8b` on 5 made-up test pages. It has NOT been run on the 12 real bars yet.
- **[reviewed]** corrected by Louie against the live site in the review dashboard (`bakeoff/review.jsonl`:
  17 reviews, 3 verified as gold, as of 2026-12-23). Best evidence in this file.

## What the reviews show (read this first)

Counts come from `bakeoff/lessons.md` on 2026-12-23. The sample is small (17 reviews), so read them as a
direction, not as rates.

| Answer | Reviews | Verdict right | Windows right | Deals right | Deals missed | Link right |
|---|---|---|---|---|---|---|
| db (what the pipeline stored) | 8 | 8/8 | 2/9 | 0/12 | 20 | 6/8 |
| draft (Claude's first guess) | 9 | 8/9 | 8/8 | 61/61 | 40 | 6/9 |

- **The yes/no verdict is rarely the problem. Finding the right page is.** 5 of 17 reviews had the wrong link.
  Every one was a home page where a deeper link was right.
- **The draft read everything it was shown correctly (61/61 deals) and still missed 40.** The text it was given
  did not hold them: they sat behind a click, in a PDF, or in an embed (Cuba Libre, Veda, Harper's, Renata's,
  El Rey). So missing deals are mostly a fetching failure. A better model alone will not fix them.
- **The stored database answers are the weak part:** 2 of 9 windows and 0 of 12 deals right. Causes seen: opening
  hours read as happy hours, "Tues - Sat" read as two days, a year or event price read as a deal price, and
  fragments like "1/" kept as items.

What this points to (none of it built yet):
1. **Fetching:** follow Home to Menu to Happy Hour, render embeds and iframes, open buttons and tabs, and read PDFs.
2. **Windows:** expand day ranges, and reject a window that is just the restaurant's opening hours.
3. **Deals:** reject years, dates, headings and fragments as items. Require a real food or drink name.
   DONE 2026-12-23 in both places: the rule-based fallback parser (`hh_deals._line_price`) and the validator that
   checks model output (`hh_deals._num_in_text`). Years, dates, ranges, fractions and clock times are no longer
   prices, and a number that appears only inside one of them ("26" in "3/15/26", "6" in "3PM-6PM") no longer
   counts as grounded. A dollar range ("$7-$8") and a glass/bottle pair ("10/40") still do. Dot leaders
   ("OLD FASHIONED ...8") now ground too; before, the validator dropped them.
4. **Normalizer:** settle Sangria and Citywide (policy calls below), then add them.

## 1. Where the happy hour hides (source types)

| Pattern | Example | What to do |
|---|---|---|
| Plain page about happy hour | El Rey, Bud & Marilyn's | Read the whole section. Easy case. |
| Tab or anchor on a menu page | Veda (`/menu-new/#happyhour`), El Rey | The URL is the menu page; the tab label is the only clue. The captured text may hold only the FIRST tab. |
| Time on the homepage, deals elsewhere | Harper's Garden | Take the window from the homepage. Do not invent deals. Follow the Menus link for items. |
| PDF named for happy hour | Rosy's, Charlie Was a Sinner | Treat the file as the source. Layout text interleaves two columns; read down each column. |
| PDF that is the regular bar menu | ArtBar (Sonesta) | If "happy" appears nowhere in the file, it is NOT a happy hour, however many prices it has. |
| One page, several locations | Santucci's | Use only the block for THIS bar's location (the website slug names it). Skip the other location. |
| Page blocked or empty | Cuba Libre (403) | Say "can't tell", never "no happy hour". Needs a real browser fetch or a manual look. |
| Image-only menu | none seen yet in the sample | Text is thin or empty. Plan OCR (see the plan), do not guess. |
| Menu embedded from another site (Canva iframe) | Renata's `/happy-hour` [reviewed] | The page HTML holds only a caption ("happy hour menu 2026"); every price is missing. The text lives in the iframe's own page and appears only when a browser runs it. Follow the iframe `src`, render it, read the text. A plain fetch sees no deals. |
| A button on the menu page swaps the content, URL unchanged | El Rey (`#menu-section`, then the Happy Hour button) [reviewed] | The link stays the same, so record the anchor URL. Needs a browser click to see the deals. |
| Menu page with a Happy Hour button that opens a PDF | Harper's Garden [reviewed] | The home page has only the time. Path: Home, Menu, Happy Hour, PDF. The source is the PDF. |
| Happy-hour menu reached by a query string | Hi-Lo Taco Co. (`/menu?location=...&menu=happy-hour`) [reviewed] | Path: Home, Menu, Happy Hour. Keep the whole URL; the bare `/menu` page is the regular menu. |
| Chain with a location picker | Cuba Libre (Philadelphia, then Menu, then Happy Hour) [reviewed] | Pick the Philadelphia location first. A blocked or empty first page is "can't tell", never "no". Louie: keep this in mind for chains. |
| PDF linked from the home page | Bud & Marilyn's (`/Menus/bar_happyhour22425.pdf`) [reviewed] | The PDF is the source. Record its URL, not the home page. |

**The two-step link rule (Louie).** On the home page, look for a link whose text or address says "happy hour" or
"menu". If it says happy hour, that page is the source (Renata's has it as a big link). If it says menu, open
it and look again for a Happy Hour link, button, tab or PDF. Store the final URL, not the home page.

## 2. Schedule rules

- Expand ranges: "Mon-Fri" is mon,tue,wed,thu,fri. "Sun - Thur" is sun,mon,tue,wed,thu.
- **A dash between two days is a range, never a pair.** [reviewed] "Tues - Sat 4-6:30 pm" is
  tue,wed,thu,fri,sat. The database stored tue,sat for Renata's. Louie's rule.
- **Read the day words next to the time. Do not default to all seven days.** [reviewed] Hi-Lo was stored mon-sun
  4-6pm (truth: tue-sat), and its fri,sat 9-10pm was missing sunday (truth: fri,sat,sun).
- **A banner can disagree with the info block.** [reviewed] Hi-Lo's home page says "HAPPY HOUR EVERY DAY 4-6PM" in
  a banner and, further down, "HAPPY HOUR Tuesday-Saturday 4pm-6pm". The database stored mon-sun; Louie's corrected
  window is tue-sat. Trust the block that lists days and times together, not a slogan.
- **A later window is its own window.** [reviewed] Renata's "LATE NIGHT, Tues - Sat 8:30 - 10:30 pm" sits next to
  4-6:30 pm. Cuba Libre has two: Mon-Fri 4-7:30pm and Sun 12-4pm.
- **Opening hours keep turning into windows.** [reviewed] Renata's "Tues - Saturday 10 am - 11 pm" was stored as a
  happy hour (tue,sat 5-11pm). Hi-Lo held three windows starting at 11am that look like opening hours. Treat a
  window that starts when the restaurant opens as suspect.
- Several windows are normal: Santucci's North Broad runs Mon-Fri 4-7pm AND Sat-Sun 11am-2pm.
- A repeated window is one window. [db] Bud & Marilyn's holds the same window twice.
- "Close" is not a time. Keep the window, mark the end as unknown, flag it. [drafts] Grandma's: "9PM - CLOSE".
- Restaurant hours are not happy hours. [drafts] El Rey lists dinner hours below the happy hour.
- The word "daily" or "Mon - Sun" means all seven days. [db] Veda was stored as Mon-Fri; its own page says Mon-Sun.
- Weekday specials that are never called "happy hour" (wing night, Quizzo drink prices) are a policy call
  for Louie, not a reading rule. [drafts] Ryan's Pub, West Chester, drafted as yes and flagged.

## 3. Deal rules

- **The price may not be on the item line.** Three places seen [drafts]:
  1. In the title: "HAPPY HOUR $5 MENU" means every listed item is $5 (Rosy's). A "+$3" is an upcharge, not a deal.
  2. On a group heading: "Thai Bites 8", "Cocktails 9", "Beer 6" (Grandma's).
  3. At the end of the line or on the next line (El Rey, Bud & Marilyn's).
  4. After a list of ingredients: "OLD FASHIONED GABBAR / Bourbon | Bauchant Orange Liqueur | Aromatic Bitters / $10"
     (Veda's happy hour tab, text supplied by Louie). The pipe-separated line is the recipe, not a deal; the
     price is on the line after it and belongs to the cocktail name above.
- **A slash or "&" between names at one price is two deals.** "Stateside/Surfside 7" and "White Wine & Red Wine $7".
- **A line with no price is not a deal.** [drafts] Veda: "DRAFT BEER, House and Seasonal Options" had no price in
  the pasted text, so it is skipped until a price is seen. "Rotating happy hour food specials" has no number either.
- **A year, a date or an event price is not a deal price.** [reviewed] Renata's caption "happy hour menu 2026"
  was stored as an item at $26. Santucci's stored 10 items that were all promo text: "Game Night Feast" $49, the
  March Madness rounds ("First Four: March 17", "Sweet 16: March 26"), "COMING SOON", a wings add-on. Louie:
  "just general text and not items of any kind".
- **An item needs a real food or drink name.** [reviewed] Hi-Lo kept the fragment "1/" at $2 as an item, and lost
  the real "House Marg" at $6 next to it. Headings, fragments and captions are not items.
- **A heading with a price range ($7-$8, $6.5-$8) does not give each item its own price.** [reviewed] Cuba Libre's
  gold uses the low end as a stand-in. See the policy calls.
- **One name, two items means two deals.** "house red or white $7" is Red and White. [smoke] local 8B kept only "White".
  "Margaritas, strawberry or lime" can stay one deal because the price and type are identical.
- **Wording to type:**
  - "$2 off draft" is `dollars_off`, amount 2, price 0. It is not a $2 beer.
  - "half price wings" is `percent_off`, amount 50.
  - "2 for 1" or "buy one get one" is `bogo`.
  - "$6 City Wide: Yuengling bottle and well shot" is ONE `fixed_price` combo. Category beer, normalized "Beer & Shot".
    [reviewed] El Rey: "Oaxaca Citywide" $12 (Tecate plus a mezcal shot) and "Jalisco Citywide" $10 (Tecate plus a
    tequila shot) are saved as `beer | Beer & Shot`. Renata's "City Wide" $5 was saved as `Citywide Special`:
    use one value so the filter has one entry. Louie wants citywides to get their own category (policy calls).
- **Skip what is not the happy hour:** a lunch special, a Wednesday pizza discount, an app-only bundle, an
  entree on a regular menu, an address, store hours. [drafts] Santucci's page holds six of these.
- **Group deals** ("all draft beer", "well drinks") use `applies_to: category`. Named items use `item`.

## 4. Category and normalized_item rules

`category` is one of: beer, wine, cocktail, seltzer, cider, spirit, food, other.
`normalized_item` is the drink TYPE, not the brand. These are the rules the drafts used:

| Menu says | category | normalized_item |
|---|---|---|
| Modelo Especial, Pacifico, Tecate, Heineken, Singha, Yuengling, Bud Lite, PBR, Poolside Lager, Mainstay Helles Lager | beer | Lager |
| Negra Modelo, Von Trap Dunkel Lager | beer | Dark Lager |
| Bitburger Pilsner, Poplar Pils, Sunshine Pilsner | beer | Pilsner |
| Bowline IPA, any "IPA" | beer | IPA |
| "Rotating local craft ale" | beer | Ale |
| "Craft drafts", "draft beer" (a group) | beer | Beer |
| Well drinks, well shot | spirit | Well Drink |
| House red / house white | wine | Red / White |
| Sangria (red, white, seasonal, "ask your server") | wine | Sangria. Decided by Louie 2026-12-23: always wine, never cocktail. Matches `drink_normalizer.py` (its wine check runs first) and the dashboard's wine suggestions. |
| Mojito (classic or flavored), Caipirinha, Cuba Libre | cocktail | Mojito, Caipirinha, Cuba Libre (each its own type) |
| Cucumber Spritz, Sparkling Marg | cocktail | Spritz, Margarita |
| "Single liquor cocktail" (choice of liquor with soda or juice) | cocktail | Highball |
| "Mixed drinks or martinis" (Hidden Still Vodka) | cocktail | Martini |
| Blood Orange Margarita Pouch, Frozen Seasonal Slushie | cocktail | Signature Cocktail |
| A named grape (Sauvignon Blanc, Cabernet Sauvignon) | wine | the grape |
| A branded shot ("Casco Viejo Shot") | spirit | Shot |
| Beer plus a shot (Oaxaca Citywide, City Wide) | beer | Beer & Shot |
| Margarita (any flavor) | cocktail | Margarita |
| Old Fashion, Old Fashioned | cocktail | Old Fashioned |
| Spring Mule, Moscow Mule | cocktail | Mule |
| Invented cocktail names ("Purple Rupee", "Broad Street Tea") | cocktail | Signature Cocktail |
| Stateside, Surfside, White Claw, High Noon (canned) | seltzer | Hard Seltzer |
| "House Vodka / House Gin, choice of soda or juice" | spirit | Vodka / Gin |
| Gin and tonic style drinks ("Maharaja Tonic") | cocktail | Gin & Tonic |
| Mocktail | other | Mocktail |
| Any dish | food | a short dish type: Tacos, Wings, Pizza, Empanada |

Hard cases that broke the local model:
- **Well drinks filed as wine or beer.** [smoke] Well drinks are liquor: category spirit.
- **A food item filed as a drink because of a word in it.** [db] "Perogies, sour cream" became beer/Sour in the
  database. Look at the whole item, not one word.
- **A brand cut from its type.** "House Red or White" shortened to "White". Keep both.

## 5. Failures already visible in the database [db]

These bars show what the current local pipeline gets wrong on real pages:
- **ArtBar (Sonesta):** stored Mon-Fri 4-6pm and 11 items from a regular bar menu with no happy hour in it.
- **Veda:** stored 135 items, almost certainly the whole menu. Its happy hour tab was not captured at all.
- **El Rey:** stored 0 items though the page lists 16 priced deals.
- **Bud & Marilyn's:** the same window twice.
- **Santucci's:** items and windows can mix two locations and the non-happy-hour specials. [reviewed] All 10
  stored items were removed as not deals.
- **Hi-Lo Taco Co.** [reviewed]: link pointed at the home page, not the happy-hour menu. Days wrong twice. Three
  windows that look like opening hours kept. A junk "1/" item at $2 kept, 5 real deals missed (Sparkling Marg 6,
  Cucumber Spritz 6, Poolside Lager 5, Tecate 5, Casco Viejo Shot 7), and House Marg 6 lost.
- **Renata's Kitchen** [reviewed]: the window came from opening hours (tue,sat 5-11pm; truth is Tue-Sat 4-6:30pm
  plus a late-night 8:30-10:30pm window). One junk item ("happy hour menu 2" at $26, from the year). All 15 real
  deals missed because the menu is a Canva embed.

## 6. Open policy calls for Louie

1. Do timed weekday specials that are not called "happy hour" appear on the map? (Ryan's Pub.)
2. ~~Sangria~~ DECIDED 2026-12-23: wine. Harper's saved line fixed to match Grandma's and Cuba Libre.
3. Out-of-Philadelphia bars in the database (West Chester): keep or drop?
4. Citywide (a beer plus a shot): Louie wants it to be its own category or type, not just a beer. Today it is
   `beer | Beer & Shot` at El Rey and `beer | Citywide Special` at Renata's. A new category means changing the
   allowed list in the normalizer, the review dashboard and the map filter.
5. Price ranges on a heading ($7-$8, $6.5-$8): Cuba Libre's gold uses the low end, which is a guess. Options:
   store a low and a high price, or leave those deals out of price filters.
6. A deal has no time of its own. Renata's late-night deals ($2 off house wine, $1 off draft) repeat the names
   of the early ones, so a drink-by-time filter would show them at the wrong hours. Option: link each deal to one
   of the bar's windows.

## 7. How to use this file

- **Pass 1 prompt:** `examples_pass1.jsonl` is loaded automatically (last 8 lines) by `pass1_llm.py`.
- **Pass 2 prompt:** `examples_pass2.jsonl` is NOT wired into prompt 3.0, on purpose (decision D3 in section 8:
  worked examples were copied back as if they were deals). Rules reach the model through the prompt wording and
  through `hh_deals.refine()`, not through examples. Revisit only if a rule cannot be written as a sentence or code.
- **Scoring honestly:** the teaching set is the 12 drafted bars plus Renata's Kitchen and Hi-Lo Taco Co. (their
  text is in `examples_pass2.jsonl`). When measuring a model that is given these examples, score only the other
  36 bars, or the result is inflated.
- **Add to it:** when Louie corrects a draft in the labeler, the difference between the draft and the saved
  gold line is a new rule. Write the rule here, tagged with the bar.

## 8. Mega swarm findings (2026-12-23, dry run, nothing written to Mongo)

New evidence label: **[swarm]**. Claude drafted every bar that has stored page text: 90 bars with a happy-hour
section (read twice, independently, as reads A and B) and 64 bars where the section finder found none. All
drafts are unverified until Louie grades them in `review.py`. The local model (`llama3.1:8b`, prompt 3.0) was run
over the same 90 bars as a dry run. Part 8.4 stays empty until that comparison is run.

### 8.1 What the teacher reads show

- **Claude reads the stored text consistently.** The two reads matched 598 deals; price agreed on 595 and
  category on 597. Only The Sidecar Bar & Grille and Blue Monkey Tavern disagree on whether there are any deals
  at all. This is consistency, not proof of correctness, so Louie's grading is still the test.
- **616 deals in read A.** By category: food 260, cocktail 115, beer 108, wine 101, spirit 15, other 7, seltzer 6,
  cider 4. By type: fixed price 581, dollars off 25, percent off 10. Almost everything is a plain fixed price,
  so price filters will work for most bars, and the off and percent deals need their own handling in the filter.
- **41 of the 90 bars have a section that is mixed with non-happy-hour text** (either read said so). That is a large
  share of the bars, so section scope matters as much as the model.
- **What the teachers tagged most** (counted over both reads): thin_text 64, non_hh_menu_items 56,
  category_ambiguous 48, ocr_or_layout_noise 41, scope_wrong 41, per_deal_window 32, size_variants 23,
  discount_no_price 23, well_or_house_pour 21, second_window 20.

### 8.2 Why bars with no section have no deals (64 bars audited)

| Reason | Bars |
|---|---|
| Times only, no items on the page | 25 |
| Menu is behind a click or in an image | 15 |
| No deals in the stored text | 13 |
| Deals present, section finder missed them | 6 |
| Discount with no price printed | 3 |
| Other (404 page, wrong city) | 2 |

**Decision D0: most "no deals" is a fetching problem, not a reading problem.** 40 of 64 are times-only pages or
menus behind a click or image, and no model can read what was never fetched. Only 6 of 64 were the section finder's
fault, and 2 of those are fixed (D6). Spending effort on a better reader before a better fetcher would mostly
re-read the same empty text.

### 8.3 Decisions made in code or prompt (each re-scored on Louie's corrected bars)

Score set: the 6 corrected bars whose stored text actually holds the deals (66 deals). Harper's and Renata's are
left out because their deals sit behind a click, so no prompt can reach them.

| Prompt | Precision | Recall | Note |
|---|---|---|---|
| 1.0 original | 96 | 70 | few inventions, misses deals |
| 2.0 | 94 | 48 | lost most deals |
| 3.0 with worked examples | 84 | 47 | copied its own examples back as deals |
| 4, no examples | 63 | 83 | most recall, more noise |
| **3.0 live, no examples** | **69** | **82** | price 100%, category 100%, 0 echoes |

- **D1. A description line is not a deal.** "Choice of: ...", "with Carrots, Celery", "and Blue Cheese Dressing",
  "served ...", "topped ...", "includes ..." are dropped in `hh_deals.refine()` (reason `description_fragment`).
  Names that only start with those letters ("Orange Wine", "Andouille Sausage") stay.
- **D2. A price that is not on or beside the item's own line is flagged, never trusted.** Rule: if the price comes
  from a heading ("HAPPY HOUR $5 MENU"), the deal gets `price_from_heading` and goes to review. It is not dropped,
  because heading prices are often right (Rosy's) and sometimes wrong (Rosy's ingredient lines).
- **D3. The pass 2 prompt carries no worked examples.** With examples the model copied them on thin pages
  (Harper's: 7 invented items, 4 echoes in total). Rules are written as sentences instead.
- **D4. Lean toward recall for the local model.** Prompt 3.0 finds more and invents more than 1.0. The flag in D2 and
  the review step catch the extras, while a deal the model never finds cannot be reviewed at all.
  **Louie has not yet confirmed this.**
- **D5. Replace guard.** A real run holds the old items (status `held`) when the new answer is empty, repeats the
  prompt's own examples, or keeps under 50% of the earlier items. `--force-replace` overrides it.
- **D6. Dot-leader prices count as prices when finding a section** ("BEERS ...5"). Urban Village was invisible
  before; 152 of 154 bars are unchanged by the fix.
- **D7. Do not relax the section finder for tabbed menus.** Continental Midtown has 13 deals under a "HAPPY HOUR"
  tab with no schedule next to the heading, but loosening the rule would read The Dandelion's regular menu as a
  happy hour. Those bars wait for a browser click (D0).
- **D8. A per-person prix fixe is not a map deal.** La Viola's $25 per person set menu is category other and stays
  out of price filters.
- **D9. The model timeout is a setting** (`OLLAMA_TIMEOUT`, default 600 seconds). Two bars needed longer.

### 8.4 Failure patterns, Ollama against teacher (87 bars compared)

The reference here is Claude's unverified draft (read A), not Louie's corrected answers, so read these as
"where the two disagree". Teacher 550 deals, model 688, matched 506: **precision 74%, recall 92%.** Matched
deals with a wrong price: 22, wrong category: 19, wrong deal type: 2.

| Pattern | Count | Example bars | Proposed rule (none applied yet) |
|---|---|---|---|
| Drink type not normalized (model repeats the menu name) | 315 of the matched | most bars | P1 APPLIED 2026-12-23: `drink_type()` in `drink_normalizer.py` |
| Extra deal priced only from a heading | 74 | Bru Craft & Wurst, Charlie Was a Sinner, Devon Seafood | P2: hold `price_from_heading` deals out of the map until reviewed |
| Extra deal from a section mixed with non-happy-hour text | 69 | Bar Bombon, El Camino Real, Harp & Crown | P3: tighten where a section ends |
| Missed deal | 42 | Bar Bombon, Barbuzzo, Bru Craft & Wurst | read the misses first, no rule yet |
| Other extra deal | 27 | Con Murphy's, Darling Jack's, Giuseppe and Sons | read first |
| Wrong price | 22 | Bru Craft & Wurst, Devon Seafood, La Llorona | read first |
| Wrong category | 19 | Booker's, City Winery, Harp & Crown | P1 can carry the category too |
| Deals where the teacher says there are none | 12 | Barra Rossa, Cafe Ynez, Positano Coast | covered by P3 |
| Answer cut off mid-JSON, so the whole bar fails | 3 | White Dog Cafe (both), MilkBoy | P4: split long menus, or raise the output limit |
| Nothing returned | 2 | Fogo de Chao, Nemi | read first |

The first four extra-deal rows (74, 69, 27, 12) are all 182 extra deals.

**P1 is the one to do first.** The map's drink filter needs "Lager", and the model writes "Heineken", "Miller
Lite", "Coors Light" or "Yuengling". "Draft", "Drafts" and "Select Beer" should be "Beer". "Margaritas" is
"Margarita", "Moscow Mule" is "Mule", "Aperol Spritz" is "Spritz", "Rosé" is "Rose", "House Red" is "Red". This is
a lookup, so it belongs in `drink_normalizer.py`, not in the prompt, and it costs no model time to apply to the
cached answers. Food names differ too (156 of them), which matters much less for filtering.

**P1 result (2026-12-23).** `drink_type()` reads the drink type from the menu name and runs at the end of
`hh_deals.refine()`. Re-applied to the saved prompt 3.0 answers, no model run:

| Drink type agrees | Before | After |
|---|---|---|
| Louie's corrected bars (the rules were written from these, so expect a high number) | 10 of 27 (37%) | 26 of 27 (96%) |
| The other bars, against Claude's unverified drafts | 101 of 237 (43%) | 209 of 237 (88%) |

Only the type changed: precision, recall, price and category are identical. The one miss on the corrected bars
is a line the model returned as "WINE" with no color. Food types are not touched.

### 8.5 Policy calls the teachers made, still open for Louie

- Weekday and event specials that are not called "happy hour": kept at Moonshine, Top Tomato, Ryan's Pub, Juno, Las
  Bugambilias and Lucky 13; left out at Blue Monkey, Rex and The Sidecar. This needs one rule, not 9 separate calls.
- Citywide "Center City Sips" group prices (Sampan, Harp & Crown): drafted with `scope_wrong`.
- Santucci's: only the North Broad block is this bar's.
- Price-range headings, size variants (glass, carafe, pitcher) and a per-deal time window each need a storage
  decision. See section 6, items 5 and 6.
- Bars outside Philadelphia in the database (Ocean Prime's URL names Indianapolis, Fado names Atlanta, Bloomsday
  returns 404): keep or drop. See section 6, item 3.

### 8.6 How the teacher's work reaches the local model

Claude cannot change the local model's weights by reading bars. What it can change is what the model is given and
what happens to its answer: the prompt wording, the code in `refine()` and the validator, the section finder, and
the corrected set that every change is scored on. Each decision above is one of those four. Training the model
itself (fine-tuning on the graded drafts) is a later option and needs a stronger GPU than the 4 GB one here.
