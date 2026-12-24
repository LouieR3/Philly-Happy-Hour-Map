# Fetcher design: get the happy hour text to the reader

At its core: **most bars with "no deals" were never read. The deals are on another page, in a PDF, or behind a
click.** The fetcher's job is to find that text and prove it is a happy hour before any model sees it.

Status: design only. Nothing here is built. Evidence gathered 2026-12-23 with read-only web requests.

## 1. Evidence

40 bars had no deals because they showed times only (25) or a menu behind a click or image (15). One plain
request to each, then up to 8 links followed one step (happy hour, menu, PDF, iframe links and a few usual paths):

| Result | Bars | Examples |
|---|---|---|
| Real happy hour deals one link away, no browser needed | 8 | BAR1010, Cedar Point, Malbec, Southgate, Vintage, Bar Bombon (PDF), Panorama (PDF), Ripplewood (PDF) |
| Happy hour page found, items one more link away | 1 | Village Whiskey |
| False match (not a happy hour) | 7 | Bolo, Sally, Marathon and Dandelion menu PDFs; Chris' Jazz event list; Renata's brunch copy; Prunella full menu |
| Nothing found by plain requests | 24 | needs a browser, or the items are not online |

Read by hand from the first 300 to 500 characters of each section. Not checked against the bars themselves.

**Two lessons**
1. The pipeline was stopping one link short. Bar Bombon, Panorama and Ripplewood each link to a PDF with
   "happy hour" in its file name.
2. A crawler cannot trust a page just because it is a PDF or a menu. `hh_section` returns `dedicated_whole` for
   any PDF, which was safe when a person or pass 1 had already chosen that PDF as the source. It is not safe for
   links a crawler found on its own.

## 2. The tiers (stop at the first one that passes the gate)

| Tier | Does | Cost | Covers |
|---|---|---|---|
| 0 | Fetch the stored source URL with `requests` | under 1 s | what works today |
| 1 | Follow scored links one or two steps, including PDFs with a text layer | a few seconds | the 8 to 9 above |
| 2 | Render in a headless browser: open tabs and buttons that say happy hour, open popups, read iframes (Canva) | 5 to 20 s | El Rey style buttons, Renata's Canva menu, Marathon popups, Dizengoff tabs |
| 3 | Image menus: save the image and have it read by a vision model | teacher pass in session | image-only menus |

How many of the 24 bars tier 2 recovers is **not known yet**. It needs a browser run to measure.

## 3. Link scoring (tier 1)

Score each candidate from its link text, URL and file name. Follow the best first, at most 8 per bar, same
site only (PDFs and iframes may be elsewhere).

- "happy hour" in text or URL: +10. "hh" or "happy" in a file name: +8. "special": +4. "drink", "bar menu": +3.
  "menu": +2.
- "catering", "private", "kids", "dessert", "brunch", "lunch", "dinner", "gift", "event": minus 6.
- Newer upload date in the path (`/2026/08/`) beats older for the same name.

## 4. The gate: is this really a happy hour?

Text is accepted only if **all** of these hold.

1. **A happy hour claim:** "happy hour" appears in the text near priced lines, or the link text or file name that
   led there says happy hour. A PDF or menu with neither is rejected, however many prices it has.
2. **Prices:** at least 2 priced or discounted lines in the section.
3. **Not other content:** reject event listings (dates on most lines), and lunch buffet or brunch copy with no
   item prices next to the happy hour words.
4. **Location:** on multi-location sites the block must match this bar.

A rejected page is recorded with its reason, so "we looked and it is not there" is different from "we never looked".

## 5. Shape of the code

- `hh_discover.py` (new): `score_links()`, `passes_gate()`, `discover(bar) -> {url, kind, text, tier, reason,
  tried[]}`. Pure functions with `--self-test` that runs offline on saved pages.
- `fetcher.py` (extend): keep `browser_session` and `render`; add `render_interactive()` that clicks elements
  whose text says happy hour, waits, and collects the new text and every frame's text.
- `pass1_llm.py`: call `discover()` before the model, and store `tier` and `tried[]`.
- No database writes until a `--dry-run` report has been reviewed and Louie says yes.

## 6. Test set (known answers, so changes can be scored)

- **Must find:** Bar Bombon, Panorama, Ripplewood, BAR1010, Cedar Point, Malbec, Southgate, Vintage (tier 1);
  El Rey, Renata's, Veda happy hour tab, Dizengoff, Marathon, Harper's (tier 2).
- **Must reject:** Bolo and Sally drink PDFs, Marathon lunch PDF, Dandelion beer PDF, Chris' Jazz event page,
  Renata's brunch page, Veda lunch buffet, Santucci's other location.

## 7. Build order

1. `hh_discover.py` with link scoring and the gate, tested on saved copies of the test set. No new installs.
2. Dry run over the 64 no-section bars; report found, rejected and why.
3. Set up the browser (needs your yes, see below), then tier 2 on the 24 and the 6 tier 2 test bars.
4. Images last.

## 8. Needed from Louie before tier 2

Playwright is not installed here, and `python` is ArcGIS Pro's environment, which should not be changed. The
clean way is a separate virtual environment outside OneDrive, then `pip install playwright` and
`python -m playwright install chromium`, which downloads a browser of a few hundred MB. Your main computer is
also a good place to do it.

Be a polite visitor: one request at a time per site, a named user agent, and no retries on a refusal.
