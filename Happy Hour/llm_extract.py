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
    "anything: every name and every number you output must appear in the text."
)

PROMPT = """{bar}{schedule}
List every happy-hour deal in the text below.

Deal types:
- fixed_price: an item or group sells at one price. "$7 Well Drinks" -> price 7. "Select Beer 6" -> price 6.
  "Margarita 10/40" (glass/bottle) -> price 10, note "glass 10 / bottle 40".
- dollars_off: a discount in dollars. "$1 off all drafts" -> amount 1, price 0, applies_to category.
- percent_off: a percentage. "half-price wings" -> amount 50. "25% off bottles" -> amount 25.
- bogo: "2 for 1 drafts" or "buy one get one" -> price 0, amount 0.

Rules:
- Split bullets and "and": "$7 Merlot and Chardonnay" is TWO fixed_price deals (Merlot, Chardonnay).
- applies_to is "item" for a named item and "category" for a group ("all draft beer", "well drinks", "all taco plates").
- A price can be a heading that covers the lines under it, can sit on the line after the name, or end the line. Handle all three.
- A name can wrap over several lines ("KENWOOD LIGHT" then "LAGER" is one item).
- If a limit applies to one deal only ("Tuesday only", "late night"), put it in note. Do not output times otherwise.
- Skip: ingredients and descriptions, ABV, addresses, store hours, section headings, and anything without a happy-hour price or discount.
- Skip regular-menu items that slipped in (entrees, items priced as a normal menu, anything under a non-happy-hour heading).

Example text:
  $1 off all draft and bottled beer • $7 Merlot and Chardonnay
  Wings - served with celery $8.00
Example deals:
  All draft and bottled beer | dollars_off | amount 1 | category | beer | Beer
  Merlot | fixed_price | price 7 | item | wine | Merlot
  Chardonnay | fixed_price | price 7 | item | wine | Chardonnay
  Wings | fixed_price | price 8 | item | food | Wings

TEXT:
"""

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
        data = complete_json(SYSTEM, PROMPT.format(bar=bar, schedule=sched) + chunk, SCHEMA, max_tokens=4096)
        out.extend(data.get("deals") or [])
    return out
