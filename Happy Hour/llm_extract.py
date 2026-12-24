"""
llm_extract.py - model-based happy-hour deal extraction (pass 2).

The model is handed ONE thing: the happy-hour section that hh_section.py cut out of the
page (not the whole page). It returns deals, each with a type, because "$7 Well Drinks",
"$1 off all drafts" and "half-price wings" are different things and only the first is a
price you can sort by. Whatever it returns is then checked against the section text in
hh_deals.validate(), so a made-up item or number never reaches the database.

The model call goes through llm_client.py, which defaults to a LOCAL Ollama model: free,
private, no Anthropic tokens. Switch with LLM_PROVIDER (ollama | openai | anthropic).

Schedules are NOT extracted here. Pass 1 owns days and times (hh_windows); this pass only
reads them as context so it can attach "Tuesday only" style limits to a single deal.
"""

import re

# JSON schema for structured output. No nullable fields (some backends reject them):
# 0 means "not applicable" for the numbers, "" for the strings; hh_deals.coerce() maps those to None.
SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "deals": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "name": {"type": "string",
                             "description": "The item or group as printed, e.g. 'Margarita' or 'All draft beer'."},
                    "deal_type": {"type": "string",
                                  "enum": ["fixed_price", "dollars_off", "percent_off", "bogo"]},
                    "price": {"type": "number",
                              "description": "Dollars, for fixed_price only. 0 for every other type."},
                    "amount": {"type": "number",
                               "description": "dollars_off: dollars off. percent_off: the percent (half price = 50). 0 otherwise."},
                    "applies_to": {"type": "string", "enum": ["item", "category"],
                                   "description": "'category' when the deal covers a whole group (all drafts, well drinks)."},
                    "category": {"type": "string",
                                 "enum": ["beer", "wine", "cocktail", "seltzer", "cider", "spirit", "food", "other"]},
                    "normalized_item": {"type": "string",
                                        "description": "The drink TYPE, not the brand: 'Sam Adams Lager' -> 'Lager', "
                                                       "'Lime Margarita' -> 'Margarita', 'House Cabernet' -> 'Cabernet Sauvignon'. "
                                                       "For a whole group use its plain name: 'Beer', 'Wine', 'Well Drink'. Food: a short dish type."},
                    "note": {"type": "string",
                             "description": "Short limit or detail from the text: 'Tuesday only', 'late night', 'glass 10 / bottle 40'. Else empty."},
                },
                "required": ["name", "deal_type", "price", "amount", "applies_to", "category", "normalized_item", "note"],
            },
        },
    },
    "required": ["deals"],
}

SYSTEM = (
    "You turn the text of ONE bar's happy-hour section into structured deals. The text was already "
    "cut down to the happy-hour part of the page, but a few stray lines (store hours, an address, a "
    "regular-menu item) can remain. Report only deals that belong to the happy hour. Never invent "
    "anything: every name and every number you output must be printed in the text. If the text has "
    "no happy-hour price or discount, return an empty list."
)

# Bump when the wording changes, so a dry-run report says which prompt produced it.
# 2.0 (2026-12-23): the 1.x worked examples used REAL items ("Select Beer 6", "$7 Merlot and Chardonnay").
#      llama3.1:8b copied them into bars that had no such items (7 of 25 Rittenhouse bars). Examples are
#      now invented ones, there is an explicit "no deals" example, and three failure rules were added.
# 3.0 (2026-12-23): 2.0 stopped copying examples but recalled only 36% of Louie's corrected deals (52% for 1.x); it
#      skipped "regular menu" items and gave up on long lists. 3.0 has NO worked examples (nothing to copy; 3.0
#      candidates that kept examples copied them or returned unpriced items), says "list every item, do not stop
#      early", lets an item inherit the price printed in its title or heading, and says flavors, sauces and
#      "Choice of" lines are options of one item. On the 6 bars whose text holds the deals: recall 82%, 0 echoes,
#      price and category 100% right; precision is lower (69%) so pass2_extract flags heading-priced deals for review.
PROMPT_VERSION = "3.0"

PROMPT = """{bar}{schedule}
The TEXT at the end is the happy-hour part of this bar's page. List EVERY deal in it, one deal per item,
in the order printed. A long list is normal: do not stop early and do not summarize.

Deal types:
- fixed_price: an item or group sells at one price. "$6 House Red" -> price 6. "Pilsner 5" -> price 5.
  "Spritz 9/32" (glass/bottle) -> price 9, note "glass 9 / bottle 32".
- dollars_off: a discount in dollars. "$2 off all taps" -> amount 2, price 0, applies_to category.
- percent_off: a percentage. "half-price pizza" -> amount 50. "25% off bottles" -> amount 25.
- bogo: "2 for 1 drafts" or "buy one get one" -> price 0, amount 0.

Rules:
- Only output names and numbers that are printed in the TEXT. If the TEXT has no price or discount anywhere,
  return an empty list.
- Every deal needs a price or a discount. Use the item's own price. If the item has none, use the price on the
  heading above it or in the title (a title like "HAPPY HOUR $5 MENU" makes every item under it $5). If there
  is no such price, leave the item out.
- Treat every priced item as a happy-hour deal. Skip an item only when the text itself labels it as something
  else (dinner, brunch, lunch, entree, a different time of day).
- Split bullets and "and": "$6 House Red and White" is two deals, House Red and House White.
- A group name followed by named items ("Local Drafts $5: Alpha IPA, Beta Lager") is one deal per named item,
  not one for the group name.
- A price can sit on the line after the name, before the name ("$5 Pilsner"), or at the end of the line.
  A heading with a price ("SMALL PLATES $9") is not a deal itself: output each item under it at that price.
- A name can wrap over several lines ("KENWOOD LIGHT" then "LAGER" is one item).
- applies_to is "item" for a named item and "category" for a group ("all draft beer", "well drinks").
- category is what the item IS: margaritas, martinis, spritzes, G&Ts and named cocktails are cocktail. House
  vodka, gin, rum, tequila, whiskey and well drinks are spirit. Beer is beer, lager, ale, IPA and draft. Hard
  seltzer is seltzer. Sangria and any glass of wine are wine. Food is food.
- If a limit applies to one deal only ("Tuesday only", "late night"), put it in note.
- Options of ONE item are not separate deals: flavors, sauces, toppings, sides and "Choice of: ..." lists
  ("wings: Buffalo, Honey BBQ, Old Bay" is one deal, Wings). Lines that describe how a dish is made
  (ingredients, "with ...", "served with ...") are not items, even when they sit under a price.
- Never output: ingredients and descriptions, ABV, addresses, store hours, or section headings.

TEXT:
<<<
"""

END_MARK = "\n>>>\n"

# Items that appear only in the worked examples above, plus the 1.x ones that were copied into real
# bars. A model answer containing one of these that is not in the page text is an echo, not a guess:
# pass2_extract uses it to hold a bar's old items instead of replacing them with an echo.
EXAMPLE_NAMES = frozenset({
    "all taps", "house red", "house white", "dockside spritz", "harbor wings", "fried pickles", "kettle corn",
    "copper kettle ipa", "blue heron lager", "small plates",
    # 1.x prompt
    "all draft and bottled beer", "merlot", "chardonnay", "wings", "select beer 6", "select beer",
    "margarita 10 40", "7 well drinks", "1 off all drafts", "well drinks",
})


def example_key(name):
    """Lower-case letters and digits only, single spaces: the form EXAMPLE_NAMES is compared in."""
    return " ".join(re.findall(r"[a-z0-9]+", (name or "").lower()))


def is_example_echo(name):
    return example_key(name) in EXAMPLE_NAMES


CHUNK_CHARS = 6500


def available():
    """True if the configured backend (default: local Ollama) is reachable."""
    try:
        import llm_client
        llm_client.preflight()
        return True
    except Exception:
        return False


def _chunks(text, size=CHUNK_CHARS):
    """Split on blank lines so a deal is never cut in half; most sections are one chunk."""
    text = (text or "").strip()
    if len(text) <= size:
        return [text] if text else []
    out, cur = [], ""
    for para in re.split(r"\n\s*\n", text):
        while len(para) > size:                       # a single huge paragraph: split on lines
            cut = para.rfind("\n", 0, size)
            cut = cut if cut > 0 else size
            para, tail = para[:cut], para[cut:].lstrip("\n")
            if cur:
                out.append(cur)
                cur = ""
            out.append(para)
            para = tail
        if cur and len(cur) + len(para) + 2 > size:
            out.append(cur)
            cur = ""
        cur = (cur + "\n\n" + para).strip() if cur else para
    if cur:
        out.append(cur)
    return out


def extract_deals(section_text, bar_name="", schedule_hint="", complete=None):
    """Raw model deals for one section: [{name, deal_type, price, amount, ...}].
    Raises on a hard backend/parse failure so the caller can record the error and move on.

    `complete` swaps the model call (signature of llm_client.complete_json). Production passes
    nothing; bakeoff.py passes one per candidate model so every model gets these exact prompts."""
    if complete is None:
        from llm_client import complete_json as complete
    complete_json = complete
    bar = f"Bar: {bar_name}\n" if bar_name else ""
    sched = (f"Known schedule (captured separately, do not extract times): {schedule_hint}\n"
             if schedule_hint else "")
    out = []
    for chunk in _chunks(section_text):
        data = complete_json(SYSTEM, PROMPT.format(bar=bar, schedule=sched) + chunk + END_MARK, SCHEMA, max_tokens=4096)
        out.extend(data.get("deals") or [])
    return out
