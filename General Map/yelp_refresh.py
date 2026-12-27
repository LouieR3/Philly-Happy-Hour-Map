"""
yelp_refresh.py: find bars Yelp has and we do not, and bring ratings, prices and hours up to date.

Two steps, so nothing reaches the database that has not been read first:

    python yelp_refresh.py --dry-run          asks Yelp, compares with the live site, saves a plan. Cannot write to Mongo.
    python yelp_refresh.py --apply <plan>     writes exactly what is in that plan, after you type yes.
    python yelp_refresh.py --self-test        offline check of the rules below.

The plan lands in  General Map/reports/<date>/  as plan.json (what --apply reads) and plan.txt (what you read).

Yelp allows a few hundred calls a day, so one run cannot check every bar. Each run looks for new bars first, then
spends what is left on bars it has not checked lately (reports/checked.json remembers which). Run it again another day
to get through the rest. A bar with changes counts as checked only once its plan has been applied.

Never deletes anything. Bars Yelp says have closed are listed in the plan for you to decide on.

Yelp keys: YELP_API_KEYS in the shell (comma separated), otherwise the list update_bars_mongo.py already uses.
Mongo:     MONGODB_URI, needed only for --apply.
"""

import argparse
import json
import math
import os
import re
import sys
import time
import unicodedata
from datetime import date, datetime, timedelta

# ── Config ────────────────────────────────────────────────────────────────────
HERE = os.path.dirname(os.path.abspath(__file__))
REPORTS = os.path.join(HERE, "reports")
GEOJSON = os.path.join(HERE, "..", "public", "assets", "philadelphia-neighborhoods.geojson")
LIVE_API = "https://philly-happy-hour-map-production.up.railway.app/api"
YELP = "https://api.yelp.com/v3/businesses"
DB_NAME = "mappy_hour"

MAX_CALLS = 280                 # Yelp calls per run. Trial plans stop at about 300 a day
PAUSE = 0.25                    # seconds between calls
RECHECK_DAYS = 60               # leave a bar alone this long after checking it
PLAN_HOURS = 48                 # --apply refuses an older plan
GIVE_UP = 5                     # failed calls in a row before deciding Yelp is down
SAME_PLACE_M = 150              # same name this close is the same bar under another Yelp name
BBOX = (39.86, 40.14, -75.29, -74.94)   # same box as PHILLY_BBOX in server.js

# Bars somebody asked for by name. pool: also add it to the pool map.
# Taken only when the whole name matches, or the first word and the street address both do.
WANTED = [
    {"name": "Pip's Cider Bar", "street": "1321 N Lee St", "pool": True},   # 2026-12-26, missing from bars and pool_bars
]
# Yelp aliases to add although another of our bars has the same name (a second location). The plan lists the candidates.
SECOND_LOCATIONS = set()
AREAS = [
    "Rittenhouse Square", "Graduate Hospital", "Italian Market", "East Passyunk", "Queen Village", "Point Breeze", "Center City",
    "Old City", "Northern Liberties", "Fishtown", "South Philadelphia", "Fairmount", "Chinatown", "University City",
    "Temple University", "Port Richmond", "Kensington", "Manayunk", "Germantown", "West Philadelphia", "Brewerytown",
    "Roxborough", "Chestnut Hill", "Mayfair", "Fox Chase",
]
DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
BAR_FIELDS = {"Yelp_Rating", "Review_Count", "Yelp Rating", "Review Count", "Price", "Phone", *DAYS}     # all --apply may change on a bar we already have
POOL_FIELDS = {"Yelp Rating", "Review Count"}    # pool hours and prices are edited by hand, so they are left alone
POOL_BLANKS = ["Number_of_Tables", "Table_Brand", "Table_Size", "Table_Type", "Cost_Per_Game", "Cost_Per_Hour", "Payment_Model",
               "Min_Spend", "Reservations", "Notes", "Last_Verified"]


# ── Small rules ───────────────────────────────────────────────────────────────
def fold(name):
    s = unicodedata.normalize("NFD", str(name or "")).encode("ascii", "ignore").decode().lower().replace("&", " and ")
    s = re.sub(r"['`]", "", s.replace("\u2019", ""))
    return re.sub(r"^the ", "", re.sub(r"[^a-z0-9]+", " ", s).strip())


def number(v):
    try:
        n = float(v)
        return n if math.isfinite(n) else None
    except (TypeError, ValueError):
        return None


def metres(a, b):
    k = math.pi / 180
    x = (b[1] - a[1]) * k * math.cos(a[0] * k)
    return math.hypot(x, (b[0] - a[0]) * k) * 6371000


def clock(t):
    h, m = int(t[:2]), int(t[2:])
    return f"{h % 12 or 12}:{m:02d} {'AM' if h < 12 else 'PM'}"


def hours_of(detail):
    """{'Monday': '4:00 PM - 12:00 AM', ...} with 'Closed' for days off, or {} when Yelp has no hours at all."""
    blocks = detail.get("hours") or []
    regular = next((b for b in blocks if b.get("hours_type") == "REGULAR"), blocks[0] if blocks else None)
    if not regular or not regular.get("open"):
        return {}
    week = {d: [] for d in DAYS}
    for slot in regular["open"]:
        week[DAYS[slot["day"]]].append(f"{clock(slot['start'])} - {clock(slot['end'])}")
    return {d: " / ".join(v) or "Closed" for d, v in week.items()}


def in_philly(biz):
    c = biz.get("coordinates") or {}
    lat, lng = number(c.get("latitude")), number(c.get("longitude"))
    state = (biz.get("location") or {}).get("state")
    return lat is not None and lng is not None and BBOX[0] <= lat <= BBOX[1] and BBOX[2] <= lng <= BBOX[3] and state in (None, "PA")


def hood_finder(path=GEOJSON):
    """Same names populate_bars_neighborhoods.py writes, without needing shapely."""
    with open(path, encoding="utf-8") as f:
        shapes = json.load(f)["features"]
    rings = []
    for s in shapes:
        g, name = s["geometry"], s["properties"].get("NAME", "").replace("_", " ").title()
        rings += [(name, poly[0]) for poly in (g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]])]

    def find(lat, lng):
        for name, ring in rings:
            inside, j = False, len(ring) - 1
            for i in range(len(ring)):
                (xi, yi), (xj, yj) = ring[i][:2], ring[j][:2]
                if (yi > lat) != (yj > lat) and lng < (xj - xi) * (lat - yi) / (yj - yi) + xi:
                    inside = not inside
                j = i
            if inside:
                return name
        return None
    return find


def new_bar(biz, hood):
    """A Yelp business in the shape the bars collection already uses."""
    lat, lng = biz["coordinates"]["latitude"], biz["coordinates"]["longitude"]
    doc = {
        "Name": biz["name"], "Yelp Alias": biz["alias"], "Address": ", ".join(biz["location"].get("display_address") or []),
        "Latitude": lat, "Longitude": lng, "Neighborhood": hood(lat, lng), "Phone": biz.get("display_phone") or biz.get("phone"),
        "Yelp Rating": number(biz.get("rating")) or None, "Review Count": biz.get("review_count") or None,
        "Price": biz.get("price"), "Categories": [x["title"] for x in biz.get("categories") or []],
        "SIPS_PARTICIPANT": "N", "RW_PARTICIPANT": "N", **hours_of(biz),
    }
    return {k: v for k, v in doc.items() if v not in (None, "")}


def new_pool_bar(bar):
    doc = {k: v for k, v in bar.items() if k not in ("SIPS_PARTICIPANT", "RW_PARTICIPANT")}
    return {**doc, **{k: None for k in POOL_BLANKS}, "Verified": False}


def is_pool_hall(biz):
    return any(c.get("alias") == "poolhalls" for c in biz.get("categories") or [])


def changes(old, biz, pool=False):
    """{field: [old, new]} for what Yelp now says differently. A value Yelp leaves out never clears ours."""
    if pool:
        now = {"Yelp Rating": biz.get("rating"), "Review Count": biz.get("review_count")}
    else:
        now = {"Price": biz.get("price"), "Phone": biz.get("display_phone") or biz.get("phone"), **hours_of(biz)}
        # bars spells these two ways (883 and 235 records on 2026-12-26). The site reads the one with a space, so that one
        # is always set; the underscore one is kept in step where a record has it.
        for ours, theirs in (("Yelp_Rating", "rating"), ("Review_Count", "review_count")):
            now[ours.replace("_", " ")] = biz.get(theirs)
            if old.get(ours) is not None:
                now[ours] = biz.get(theirs)
    out = {}
    for k, v in now.items():
        if v in (None, "", 0):
            continue
        was = old.get(k)
        if k in ("Yelp_Rating", "Review_Count", "Yelp Rating", "Review Count"):
            if number(was) == number(v):
                continue
            v = str(v) if "_" in k else v          # the underscore spelling holds text, the other numbers
        elif k == "Phone":
            if re.sub(r"\D", "", str(was or ""))[-10:] == re.sub(r"\D", "", v)[-10:]:
                continue
        elif str(was or "").strip() == v:
            continue
        out[k] = [was, v]
    return out


# ── Yelp ──────────────────────────────────────────────────────────────────────
class OutOfCalls(Exception):
    pass


class YelpError(Exception):
    """One call failed. The run carries on without it."""


HIDDEN = {"hidden": True}       # Yelp has the page but will not show it to an API key


class Yelp:
    def __init__(self, keys, max_calls=MAX_CALLS, http=None, pause=PAUSE):
        if http is None:
            import requests as http
        if not keys:
            sys.exit("No Yelp keys. Set YELP_API_KEYS first.")
        self.http, self.keys, self.left, self.used, self.pause = http, list(keys), max_calls, 0, pause

    def get(self, url, **params):
        """The reply, None for a page that no longer exists, or HIDDEN. Anything else that goes wrong is a YelpError."""
        tries = 0
        while True:
            if self.left <= 0 or not self.keys:
                raise OutOfCalls()
            self.left -= 1
            self.used += 1
            time.sleep(self.pause)
            code, problem = "", ""
            try:
                r = self.http.get(url, params=params, headers={"Authorization": f"Bearer {self.keys[0]}"}, timeout=20)
                if r.status_code == 200:
                    return r.json()
                problem = f"answered {r.status_code}"
                try:
                    code = (r.json().get("error") or {}).get("code", "")
                except (ValueError, AttributeError):
                    pass
                if r.status_code == 404:
                    return None
                if code == "BUSINESS_UNAVAILABLE":
                    return HIDDEN
                if r.status_code in (401, 403) or (r.status_code == 429 and code != "TOO_MANY_REQUESTS_PER_SECOND"):
                    print(f"  A Yelp key stopped working ({r.status_code}). {len(self.keys) - 1} left.")
                    self.keys.pop(0)
                    continue
                if r.status_code < 500 and r.status_code != 429:
                    raise YelpError(problem)          # asking again would get the same answer
            except (OSError, ValueError) as e:        # requests' own errors are OSErrors
                problem = type(e).__name__
            tries += 1
            if tries == 3:
                raise YelpError(problem)
            time.sleep(self.pause * 8 * tries)

    def search(self, **params):
        return (self.get(f"{YELP}/search", limit=50, **params) or {}).get("businesses") or []

    def detail(self, alias):
        from urllib.parse import quote
        return self.get(f"{YELP}/{quote(alias, safe='')}")


# ── Step 1: the plan ──────────────────────────────────────────────────────────
def spot(row):
    lat, lng = number(row.get("Latitude")), number(row.get("Longitude"))
    return None if lat is None or lng is None else (lat, lng)


def digits(phone):
    d = re.sub(r"\D", "", str(phone or ""))[-10:]
    return d if len(d) == 10 else ""


def twin_of(biz, rows):
    """(our record, 'same place' or 'same name') when this looks like a bar we already have, else None."""
    phone = digits(biz.get("display_phone") or biz.get("phone"))
    name, at = fold(biz["name"]), (biz["coordinates"]["latitude"], biz["coordinates"]["longitude"])
    same = None
    for row in rows:
        ours, where = fold(row.get("Name")), spot(row)
        alike = ours == name or (min(len(ours), len(name)) > 4 and (ours.startswith(name) or name.startswith(ours)))
        if (alike and where and metres(where, at) < SAME_PLACE_M) or (phone and phone == digits(row.get("Phone"))):
            return row, "same place"
        if ours == name:
            same = row, "same name"
    return same


def is_wanted(want, biz):
    ours, theirs = fold(want["name"]), fold(biz["name"])
    street = fold((biz.get("location") or {}).get("address1"))
    return ours == theirs or (ours.split()[0] == theirs.split(" ")[0] and bool(street) and street == fold(want.get("street")))


def make_plan(yelp, bars, pool_bars, hood, memory, today, wanted=None, areas=None):
    """memory is {'checked': {alias: date}, 'closed': {alias: {...}}, 'renamed': {new alias: old}}, brought up to date in place."""
    wanted, areas = WANTED if wanted is None else wanted, AREAS if areas is None else areas
    checked, closed = memory.setdefault("checked", {}), memory.setdefault("closed", {})
    renamed = memory.setdefault("renamed", {})
    plan = {"new_bars": [], "new_pool_bars": [], "bar_changes": [], "pool_changes": [], "closed": [], "same_place": [], "same_name": [],
            "maybe_pool": [], "shared_aliases": [], "wanted_not_added": [], "next_time": [], "no_hours": [], "notes": []}
    ours, pool_ours = {}, {}
    for rows, by in ((bars, ours), (pool_bars, pool_ours)):
        for row in rows:
            if row.get("Yelp Alias"):
                by.setdefault(row["Yelp Alias"], []).append(row)
    for by in (ours, pool_ours):
        plan["shared_aliases"] += [{"alias": a, "names": [b.get("Name") for b in v]} for a, v in by.items() if len(v) > 1]

    found, pool_new, asked, stopped, failed, streak = {}, set(), {}, False, [], 0

    def trouble(e):
        nonlocal stopped, streak
        failed.append(str(e))
        streak += 1
        if streak == GIVE_UP and not stopped:
            stopped = True
            plan["notes"].append("Yelp stopped answering, so this run ended early. Try again later.")

    def search(**params):
        nonlocal stopped, streak
        if stopped:
            return None
        try:
            hits = [b for b in yelp.search(**params) if b.get("alias") and b.get("name")]
            streak = 0
            return hits
        except OutOfCalls:
            stopped = True
            plan["notes"].append("Yelp calls ran out while looking for new bars, so some areas were not searched.")
        except YelpError as e:
            trouble(e)
        return None                                   # not the same as finding nothing

    for w in wanted:                                  # asked for by name, so these go first
        hits = search(term=w["name"], location=f"{w.get('street', '')}, Philadelphia, PA".lstrip(", "))
        offered = [b for b in hits or [] if in_philly(b)]
        hit = next((b for b in offered if is_wanted(w, b)), None)
        asked[w["name"]] = (w, hit, None if hits is None else [b["name"] for b in offered[:5]])
        if hit:
            found[hit["alias"]] = hit
            if w.get("pool"):
                pool_new.add(hit["alias"])
    for biz in search(categories="poolhalls", location="Philadelphia, PA") or []:
        found.setdefault(biz["alias"], biz)
        if is_pool_hall(biz):
            pool_new.add(biz["alias"])
    tables = search(term="pool table", categories="bars", location="Philadelphia, PA") or []
    for biz in tables:
        found.setdefault(biz["alias"], biz)
    for area in areas:
        for more in ({"offset": 0}, {"offset": 50}, {"attributes": "hot_and_new"}):
            for biz in search(categories="bars", location=f"{area}, Philadelphia, PA", **more) or []:
                found.setdefault(biz["alias"], biz)

    fresh = {}
    for alias, biz in found.items():
        if alias in ours or not in_philly(biz) or biz.get("is_closed"):
            continue
        if renamed.get(alias) in ours or renamed.get(alias) in pool_ours:
            plan["same_place"].append({"yelp": biz["name"], "ours": (ours.get(renamed[alias]) or pool_ours[renamed[alias]])[0].get("Name"), "alias": alias, "address": "renamed on Yelp"})
            continue
        twin = twin_of(biz, bars)
        if twin and not (twin[1] == "same name" and alias in SECOND_LOCATIONS):
            plan[twin[1].replace(" ", "_")].append({"yelp": biz["name"], "ours": twin[0].get("Name"), "alias": alias, "address": ", ".join((biz.get("location") or {}).get("display_address") or [])})
        else:
            fresh[alias] = biz

    details = {}

    def lookup(alias):
        """False once the calls have run out."""
        nonlocal stopped, streak
        if stopped:
            return False
        if alias in details:
            return True
        try:
            details[alias] = yelp.detail(alias)
            streak = 0
        except OutOfCalls:
            stopped = True
            plan["notes"].append("Yelp calls ran out while checking bars one by one. Run it again tomorrow for the rest.")
            return False
        except YelpError as e:
            trouble(e)
        return True

    # Hours only come one bar at a time: new pool bars, then new bars, then ours that no search turned up.
    # Nothing is added on a search result alone, because hours missed now would never be filled in on the pool map.
    from_bars = [a for a in pool_new if a in ours and a not in pool_ours]
    for alias in [*sorted(fresh, key=lambda a: a not in pool_new), *sorted(from_bars)]:
        if not lookup(alias):
            break
    for alias in [*fresh, *from_bars]:
        got, name = details.get(alias), found[alias]["name"]
        if got and got is not HIDDEN and in_philly(got):
            if alias in fresh:
                fresh[alias] = got
            if not hours_of(got) and not got.get("is_closed"):
                plan["no_hours"].append(got["name"])
            continue
        fresh.pop(alias, None)
        pool_new.discard(alias)
        plan["next_time"].append(name if alias not in details else f"{name} (Yelp would not show its page)")
    cutoff = (date.fromisoformat(today) - timedelta(days=RECHECK_DAYS)).isoformat()
    single = [a for a in {**ours, **pool_ours} if len(ours.get(a, [])) < 2 and len(pool_ours.get(a, [])) < 2]
    due = [a for a in single if checked.get(a, "") < cutoff]
    for alias in sorted(due, key=lambda a: (a in found, checked.get(a, ""), a)):
        if not lookup(alias):
            break

    # A bar that changed its Yelp name answers to the old alias too. That makes the "new" one a bar we already have.
    for alias in single:
        now = (details.get(alias) or {}).get("alias")
        if now and now != alias:
            renamed[now] = alias
        if now and now != alias and now in fresh:
            plan["same_place"].append({"yelp": fresh.pop(now)["name"], "ours": (ours.get(alias) or pool_ours[alias])[0].get("Name"), "alias": now, "address": "renamed on Yelp"})

    for alias, biz in fresh.items():
        if not biz.get("is_closed"):
            plan["new_bars"].append(new_bar(biz, hood))
    held = {x["alias"] for x in plan["same_place"] + plan["same_name"]}
    for alias in sorted(pool_new):
        biz = details.get(alias)
        if not biz or alias in pool_ours or alias in held or biz.get("is_closed") or not in_philly(biz):
            continue
        twin = twin_of(biz, pool_bars)
        if twin and not (twin[1] == "same name" and alias in SECOND_LOCATIONS):
            plan[twin[1].replace(" ", "_")].append({"yelp": biz["name"], "ours": f"{twin[0].get('Name')} (pool map)", "alias": alias, "address": ", ".join((biz.get("location") or {}).get("display_address") or [])})
            continue
        plan["new_pool_bars"].append(new_pool_bar(new_bar(biz, hood)))
    adding, pool_adding = {b["Yelp Alias"] for b in plan["new_bars"]}, {b["Yelp Alias"] for b in plan["new_pool_bars"]}
    plan["maybe_pool"] = sorted({b["name"] for b in tables if in_philly(b) and b["alias"] not in pool_ours and b["alias"] not in pool_adding})
    for w, hit, offered in asked.values():
        if offered is None:
            why = "Yelp could not be searched for it this time"
        elif hit and any(n.startswith(hit["name"]) for n in plan["next_time"]):
            why = "found, but its page could not be read this time. The next run will pick it up"
        elif not hit:
            why = f"not found on Yelp. It offered: {', '.join(offered) or 'nothing'}"
        elif (w.get("pool") and hit["alias"] in pool_adding | set(pool_ours)) or (not w.get("pool") and hit["alias"] in adding | set(ours)):
            continue
        else:
            why = "Yelp says it is closed" if hit.get("is_closed") else "it looks like a bar we already have, see below"
        plan["wanted_not_added"].append({"name": w["name"], "why": why})

    waiting = set()                                   # looked up, but not settled until the plan is applied
    for alias in single:
        biz = details[alias] if alias in details else found.get(alias)
        name = (ours.get(alias) or pool_ours[alias])[0].get("Name")
        if biz is None and alias not in details:
            continue
        why = "Yelp no longer has this page" if biz is None else "Yelp will not show this page" if biz is HIDDEN else "Yelp says it closed for good" if biz.get("is_closed") else ""
        if why:
            closed[alias] = {"name": name, "why": why}
            continue
        closed.pop(alias, None)
        for by, kind, pool in ((ours, "bar_changes", False), (pool_ours, "pool_changes", True)):
            diff = changes(by[alias][0], biz, pool) if alias in by else {}
            if diff:
                waiting.add(alias)
                plan[kind].append({"name": name, "alias": alias, "set": diff})
    for alias in details:
        if alias in single and alias not in waiting:
            checked[alias] = today
    plan["checked_once_applied"] = {a: today for a in waiting if a in details}
    plan["closed"] = [{"alias": a, **c} for a, c in closed.items() if a in ours or a in pool_ours]
    if failed:
        plan["notes"].append(f"{len(failed)} Yelp calls failed and were left out ({', '.join(sorted(set(failed)))}).")
    plan["still_to_check"] = sum(1 for a in single if checked.get(a, "") < cutoff)
    return plan


def describe(plan):
    def line(b):
        return f"  {b['Name']}  |  {b.get('Address', '')}  |  {b.get('Neighborhood') or 'no neighborhood'}  |  {', '.join(b.get('Categories') or [])}{'  |  no hours' if b['Name'] in plan['no_hours'] else ''}"

    def section(title, rows):
        return [f"{title} ({len(rows)})", *rows, ""]
    twin = lambda s: f"  Yelp: {s['yelp']}, {s['address']}  |  ours: {s['ours']}  |  {s['alias']}"
    out = [f"Yelp refresh plan, {plan.get('made', '')}", f"{plan.get('calls', 0)} Yelp calls used. Nothing has been written.", *plan["notes"], ""]
    if plan["wanted_not_added"]:
        out += section("ASKED FOR BUT NOT ADDED", [f"  {w['name']}: {w['why']}" for w in plan["wanted_not_added"]])
    out += section("NEW BARS", sorted(map(line, plan["new_bars"])))
    out += section("NEW ON THE POOL MAP, table details left blank", sorted(map(line, plan["new_pool_bars"])))
    out += section("UPDATES TO BARS AND POOL BARS WE HAVE", [f"  {c['name']}: " + "; ".join(f"{k} {'blank' if a in (None, '') else a} -> {b}" for k, (a, b) in c["set"].items()) for c in plan["bar_changes"] + plan["pool_changes"]])
    if plan["next_time"]:
        out += section("FOUND BUT NOT READ YET. The next run will look at these first", [f"  {n}" for n in sorted(plan["next_time"])])
    out += ["FOR YOU TO CHECK. --apply does nothing about anything below this line.", ""]
    out += section("Closed or gone from Yelp", [f"  {c['name']}: {c['why']}" for c in plan["closed"]])
    out += section("Probably a bar we already have", [twin(s) for s in plan["same_place"]])
    out += section("Same name as one of ours, somewhere else. To add it, put its alias in SECOND_LOCATIONS", [twin(s) for s in plan["same_name"]])
    out += section("May have a pool table", [f"  {n}" for n in plan["maybe_pool"]])
    out += section("Several of our records share one Yelp page, skipped", [f"  {' / '.join(map(str, s['names']))}" for s in plan["shared_aliases"]])
    return "\n".join([*out, f"Bars not checked one by one yet: {plan.get('still_to_check', 0)}"])


MEMORY = os.path.join(REPORTS, "checked.json")


def recall():
    if not os.path.exists(MEMORY):
        return {}
    with open(MEMORY, encoding="utf-8") as f:
        return json.load(f)


def save(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def dry_run(max_calls):
    import requests
    keys = [k.strip() for k in os.getenv("YELP_API_KEYS", "").split(",") if k.strip()]
    if not keys:
        from update_bars_mongo import _load_yelp_keys
        keys = _load_yelp_keys()
    bars, pool = (requests.get(f"{LIVE_API}/{p}", timeout=60) for p in ("bars", "pool-bars"))
    bars.raise_for_status(), pool.raise_for_status()
    bars, pool = bars.json(), pool.json()
    if len(bars) < 500 or len(pool) < 20:
        sys.exit(f"The live site returned only {len(bars)} bars and {len(pool)} pool bars. Stopping, or everything would look new.")
    memory = recall()
    print(f"{len(bars)} bars and {len(pool)} pool bars on the live site. Asking Yelp, up to {max_calls} calls, a few minutes.")
    yelp, now = Yelp(keys, max_calls), datetime.now()
    plan = make_plan(yelp, bars, pool, hood_finder(), memory, now.date().isoformat())
    plan.update(made=now.isoformat(timespec="minutes"), calls=yelp.used)
    stem = os.path.join(REPORTS, now.date().isoformat(), f"plan-{now:%H%M}")
    save(f"{stem}.json", json.dumps(plan, indent=1, ensure_ascii=False))      # the plan first: it is what the calls paid for
    save(f"{stem}.txt", describe(plan))
    save(MEMORY, json.dumps(memory, indent=1))
    print(f"\nDry run finished. {len(plan['new_bars'])} new bars, {len(plan['new_pool_bars'])} new pool bars, "
          f"{len(plan['bar_changes'])} bars to update, {len(plan['closed'])} closed or gone.\nNothing was written to the database.\n\n"
          f"Read:      {stem}.txt\nThen, to write it:\n  python yelp_refresh.py --apply \"{stem}.json\"")


# ── Step 2: write the plan ────────────────────────────────────────────────────
def writes(plan, bars, pool_bars):
    """What to write, checked against the database as it is now.

    bars and pool_bars are every record's _id, Name, Yelp Alias, Latitude, Longitude and Phone. The dry run saw them through the
    site, which leaves out bars without coordinates, so this is the first look at those.
    Returns ([(collection, filter, update, upsert)], [lines about what is left out]).
    """
    out, left_out = [], []
    for coll, rows, live in (("bars", plan["new_bars"], bars), ("pool_bars", plan["new_pool_bars"], pool_bars)):
        have = {b.get("Yelp Alias") for b in live}
        for doc in rows:
            if not doc.get("Yelp Alias") or not doc.get("Name"):
                raise ValueError(f"A new {coll} record has no name or Yelp alias")
            if doc["Yelp Alias"] in have:
                left_out.append(f"{doc['Name']}: already in {coll}")
                continue
            twin = twin_of({"name": doc["Name"], "phone": doc.get("Phone"), "coordinates": {"latitude": doc["Latitude"], "longitude": doc["Longitude"]}}, live)
            if twin and not (twin[1] == "same name" and doc["Yelp Alias"] in SECOND_LOCATIONS):
                left_out.append(f"{doc['Name']}: looks like {twin[0].get('Name')}, already in {coll}")
            else:
                out.append((coll, {"Yelp Alias": doc["Yelp Alias"]}, {"$setOnInsert": doc}, True))      # never overwrites
    for coll, rows, allowed, live in (("bars", plan["bar_changes"], BAR_FIELDS, bars), ("pool_bars", plan["pool_changes"], POOL_FIELDS, pool_bars)):
        for c in rows:
            if not c.get("alias") or not c["set"] or set(c["set"]) - allowed:
                raise ValueError(f"{c.get('name')} would change a field this script may not touch")
            hits = [b for b in live if b.get("Yelp Alias") == c["alias"]]
            if len(hits) != 1:
                left_out.append(f"{c['name']}: {len(hits)} records in {coll} have its Yelp alias")
                continue
            # Only while the record still says what the dry run saw, so a hand edit made since then wins.
            seen = {k: was for k, (was, _) in c["set"].items()}
            out.append((coll, {"_id": hits[0]["_id"], **seen}, {"$set": {k: v for k, (_, v) in c["set"].items()}}, False))
    return out, left_out


def write(db, todo, plan, keep):
    """Write todo, read it back, and report. keep(record) is called after each collection, so a dropped connection cannot
    lose the list of what was added. Returns {alias: date} for bars that now hold everything the plan wanted."""
    from pymongo import UpdateOne
    from pymongo.errors import BulkWriteError, PyMongoError
    record, alias_of, unsettled = {"added": {}, "errors": {}}, {}, set()
    for coll in ("bars", "pool_bars"):
        mine = [t for t in todo if t[0] == coll]
        if not mine:
            continue
        errors = []
        try:
            result = db[coll].bulk_write([UpdateOne(where, change, upsert=upsert) for _, where, change, upsert in mine], ordered=False).bulk_api_result
        except BulkWriteError as e:                   # the others still went in; say which did not
            result = e.details
            errors = [x.get("errmsg", "")[:300] for x in result["writeErrors"]]
        except PyMongoError as e:
            record["errors"][coll] = [f"Lost the database part way, so some of this may be written: {type(e).__name__}"]
            keep(record)
            print(f"{coll}: {record['errors'][coll][0]}\nStopped. Applying the same plan again is safe.")
            return {}
        record["added"][coll] = [str(x["_id"]) for x in result["upserted"]]
        if errors:
            record["errors"][coll] = errors
        keep(record)
        updates = {where["_id"]: change["$set"] for _, where, change, upsert in mine if not upsert}
        now = {d["_id"]: d for d in db[coll].find({"_id": {"$in": list(updates)}})} if updates else {}
        wrong = [i for i, want in updates.items() if any(now.get(i, {}).get(k) != v for k, v in want.items())]
        unsettled |= {now[i].get("Yelp Alias") for i in wrong if i in now}
        same = len(updates) - len(wrong) - result["nModified"]
        print(f"{coll}: {len(record['added'][coll])} added, {result['nModified']} updated, {max(0, same)} already up to date, "
              f"{len(wrong)} left alone because the record changed since the dry run")
        for error in errors:
            print(f"  Not written: {error}")
    written = {c["alias"] for c in plan["bar_changes"] + plan["pool_changes"]}
    done = {a: d for a, d in plan.get("checked_once_applied", {}).items() if a in written and a not in unsettled}
    return done


def apply(path):
    with open(path, encoding="utf-8") as f:
        plan = json.load(f)
    age = datetime.now() - datetime.fromisoformat(plan["made"])
    if age > timedelta(hours=PLAN_HOURS):
        sys.exit(f"That plan is {age.days} days old. Run --dry-run again.")
    uri = os.getenv("MONGODB_URI")
    if not uri:
        sys.exit("MONGODB_URI is not set.")
    from pymongo import MongoClient
    db = MongoClient(uri, serverSelectionTimeoutMS=15000)[DB_NAME]
    few = {"Name": 1, "Yelp Alias": 1, "Latitude": 1, "Longitude": 1, "Phone": 1}
    bars, pool_bars = list(db.bars.find({}, few)), list(db.pool_bars.find({}, few))
    print(f"Connected. {DB_NAME} has {len(bars)} bars and {len(pool_bars)} pool bars.")
    if len(bars) < 500:
        sys.exit("That is far fewer bars than the live site has, so this is probably the wrong database. Nothing written.")
    todo, left_out = writes(plan, bars, pool_bars)
    for line in left_out:
        print(f"  Leaving out {line}")
    count = lambda coll, new: sum(1 for c, _, _, upsert in todo if c == coll and upsert == new)
    print(f"This adds {count('bars', True)} bars and {count('pool_bars', True)} pool bars, and updates "
          f"{count('bars', False)} bars and {count('pool_bars', False)} pool bars. It deletes nothing.")
    if not todo or input("Type yes to write it: ").strip().lower() != "yes":
        sys.exit("Nothing written.")
    done = os.path.abspath(path).rsplit(".", 1)[0] + f"-applied-{datetime.now():%H%M}.json"
    settled = write(db, todo, plan, lambda record: save(done, json.dumps({"plan": path, **record}, indent=1)))
    memory = recall()
    held_back = {line.split(":")[0] for line in left_out}
    names = {c["alias"]: c["name"] for c in plan["bar_changes"] + plan["pool_changes"]}
    memory.setdefault("checked", {}).update({a: d for a, d in settled.items() if names[a] not in held_back})
    save(MEMORY, json.dumps(memory, indent=1))
    print(f"Old values are in {path}. The ids of everything added are in {done}.")


# ── Offline check ─────────────────────────────────────────────────────────────
def self_test():
    def biz(alias, name, lat=39.97, lng=-75.13, state="PA", cats=("bars",), street="1 A St", **more):
        return {"alias": alias, "name": name, "coordinates": {"latitude": lat, "longitude": lng}, "rating": 4.5, "review_count": 10,
                "location": {"address1": street, "display_address": [street, "Philadelphia, PA 19125"], "state": state},
                "categories": [{"alias": c, "title": c.title()} for c in cats], **more}
    week = [{"hours_type": "REGULAR", "open": [{"day": 0, "start": "1600", "end": "0000"}, {"day": 4, "start": "1200", "end": "0200"}]}]
    pip = biz("pips", "Pip\u2019s Cider Bar", street="1321 N Lee St")
    world = {
        "pips": {**pip, "hours": week}, "old": biz("old", "Old Bar", price="$$", rating=4.0, hours=week), "gone": None, "hidden": HIDDEN,
        "shut": biz("shut", "Shut Bar", is_closed=True), "hall": biz("hall", "Rack Hall", lat=39.95, cats=("poolhalls",)),
        "fresh": biz("fresh", "Fresh Bar", lat=39.96), "was": biz("now", "Brand New Name", lat=39.99), "now": biz("now", "Brand New Name", lat=39.99), "nullhall": biz("nullhall", "Null Hall", lat=39.92, cats=("poolhalls",)),
        "barhall": biz("barhall", "Bar Hall", lat=39.90, cats=("poolhalls",), hours=week),
        "shuthall": biz("shuthall", "Shut Hall", lat=39.91, cats=("poolhalls",), is_closed=True), "poolonly": biz("poolonly", "Pool Only", rating=3.0),
    }

    class Fake:
        def __init__(self, calls=999, broken=()):
            self.left, self.broken = calls, broken

        def spend(self, what):
            if self.left <= 0:
                raise OutOfCalls()
            self.left -= 1
            if what in self.broken:
                raise YelpError("answered 500")

        def search(self, **p):
            self.spend(p.get("term") or p.get("categories"))
            if p.get("term") == "Pip's Cider Bar":
                return [biz("other", "Pip's Pizza"), pip]
            if p.get("categories") == "poolhalls":
                return [world["hall"], world["shuthall"], world["nullhall"], {**world["barhall"], "hours": None}]
            if p.get("term") == "pool table":
                return [world["old"], world["fresh"]]
            return [world["fresh"], world["now"], biz("nj", "Camden Bar", state="NJ"), biz("twin", "Twin Tavern Philly", lat=39.9401, lng=-75.15),
                    biz("second", "Chain Bar", lat=39.93), biz("phone", "Newly Named", lat=39.94, display_phone="(215) 500-7056")]

        def detail(self, alias):
            self.spend(alias)
            return world.get(alias)

    bars = [
        {"Name": "Old Bar", "Yelp Alias": "old", "Yelp_Rating": "4.0", "Review_Count": "10.0", "Price": "$", "Monday": "Closed", "Latitude": "39.9", "Longitude": "-75.1"},
        {"Name": "Gone Bar", "Yelp Alias": "gone"}, {"Name": "Shut Bar", "Yelp Alias": "shut"}, {"Name": "Hidden Bar", "Yelp Alias": "hidden"},
        {"Name": "Shut Hall", "Yelp Alias": "shuthall"}, {"Name": "Bar Hall", "Yelp Alias": "barhall", "Yelp Rating": 4.5, "Review Count": 10, "Phone": "+12155007056", **hours_of({"hours": week})}, {"Name": "Before", "Yelp Alias": "was", "Yelp Rating": 4.5, "Review Count": 10},
        {"Name": "Twin Tavern", "Latitude": "39.94", "Longitude": "-75.15"}, {"Name": "Chain Bar", "Latitude": 39.99, "Longitude": -75.2},
        {"Name": "Raw", "Yelp Alias": "dup"}, {"Name": "Mike was here", "Yelp Alias": "dup"},
    ]
    pool = [{"Name": "Old Bar", "Yelp Alias": "old", "Yelp Rating": 3.9, "Review Count": 10, "Monday": "5:00 PM - 9:00 PM"},
            {"Name": "Null Hall", "Yelp Alias": None, "Latitude": 39.92, "Longitude": -75.13}, {"Name": "Pool Only", "Yelp Alias": "poolonly", "Yelp Rating": 3.5, "Review Count": 10}]
    pips = [{"name": "Pip's Cider Bar", "street": "1321 N Lee St", "pool": True}]

    def run(calls=999, memory=None, broken=(), wanted=pips):
        return make_plan(Fake(calls, broken), bars, pool, lambda a, b: "Fishtown", {} if memory is None else memory, "2026-12-26", wanted=wanted, areas=["Fishtown"])
    memory = {}
    p = run(memory=memory)
    names = lambda rows, k="Name": sorted(x[k] for x in rows)
    assert names(p["new_bars"], "Yelp Alias") == ["fresh", "hall", "nullhall", "pips"], names(p["new_bars"], "Yelp Alias")
    got = next(b for b in p["new_bars"] if b["Yelp Alias"] == "pips")
    assert got["Monday"] == "4:00 PM - 12:00 AM" and got["Tuesday"] == "Closed" and got["Yelp Rating"] == 4.5 and got["Neighborhood"] == "Fishtown"
    assert "Fresh Bar" in p["no_hours"] and pip["name"] not in p["no_hours"]
    # The pool map: no guesses, nothing closed, and nothing it already has under another alias.
    assert names(p["new_pool_bars"], "Yelp Alias") == ["barhall", "hall", "pips"] and p["new_pool_bars"][0]["Number_of_Tables"] is None
    assert next(b for b in p["new_pool_bars"] if b["Yelp Alias"] == "barhall")["Monday"] == "4:00 PM - 12:00 AM"      # a pool hall we had as a bar keeps its hours
    assert p["maybe_pool"] == ["Fresh Bar"] and p["wanted_not_added"] == []
    assert names(p["same_place"], "ours") == ["Bar Hall", "Before", "Null Hall (pool map)", "Twin Tavern"]    # Bar Hall by its phone number
    assert names(p["same_name"], "ours") == ["Chain Bar"]
    assert {c["name"]: c["why"] for c in p["closed"]} == {"Gone Bar": "Yelp no longer has this page", "Shut Bar": "Yelp says it closed for good",
                                                           "Shut Hall": "Yelp says it closed for good", "Hidden Bar": "Yelp will not show this page"}
    assert [x["alias"] for x in p["shared_aliases"]] == ["dup"]
    diff = {c["alias"]: c["set"] for c in p["bar_changes"]}
    assert set(diff) == {"old"} and diff["old"]["Price"] == ["$", "$$"] and "Yelp_Rating" not in diff["old"] and diff["old"]["Yelp Rating"] == [None, 4.0]
    assert {c["alias"]: c["set"] for c in p["pool_changes"]} == {"old": {"Yelp Rating": [3.9, 4.0]}, "poolonly": {"Yelp Rating": [3.5, 3.0]}}   # hand-kept pool hours stay
    assert changes({"Price": "$$", "Phone": "+12155007056"}, {"price": None, "display_phone": "(215) 500-7056"}) == {}
    assert changes({"Yelp_Rating": "4.0", "Yelp Rating": 4.0}, {"rating": 4.5}) == {"Yelp_Rating": ["4.0", "4.5"], "Yelp Rating": [4.0, 4.5]}
    describe(p)

    # A plan nobody applied must come back in full; closed bars stay listed without being asked about again.
    assert "old" not in memory["checked"] and memory["checked"]["gone"] and p["checked_once_applied"].keys() == {"old", "poolonly"}
    again = run(memory=memory, broken=("gone", "shut"))
    assert again["new_bars"] == p["new_bars"] and memory["renamed"] == {"now": "was"}, "a renamed bar came back as a new one"
    assert again["bar_changes"] == p["bar_changes"] and again["closed"] == p["closed"] and not again["notes"]

    # Trouble at Yelp is noted and never read as closed, and the rest of the plan survives.
    p2 = run(broken=("gone", "pips", "poolhalls"))
    assert "3 Yelp calls failed" in p2["notes"][0] and "Gone Bar" not in names(p2["closed"], "name") and p2["next_time"] == [pip["name"]]
    assert "pips" not in names(p2["new_bars"], "Yelp Alias") and "next run" in p2["wanted_not_added"][0]["why"]      # never added without its page
    down = run(broken=("Pip's Cider Bar", "poolhalls", "pool table", "bars", *world))
    assert any("stopped answering" in n for n in down["notes"]) and not down["closed"] and "could not be searched" in down["wanted_not_added"][0]["why"]
    short = run(calls=3)
    assert short["notes"] and not short["new_bars"] and names(short["closed"], "name") == ["Shut Hall"]      # a search said so; bars not reached are not called closed
    lost = run(wanted=[{"name": "Pip's Cider Bar", "street": "9 Other St", "pool": True}, {"name": "Old Bar", "pool": False}, {"name": "Shut Bar"}])
    assert [w["name"] for w in lost["wanted_not_added"]] == ["Old Bar", "Shut Bar"], lost["wanted_not_added"]      # these searches do not offer them
    assert not is_wanted(pips[0], biz("x", "Pip's Pizza")) and is_wanted(pips[0], biz("x", "Pip's", street="1321 N. Lee St"))

    # Writing: judged against the database, which has records the site does not show.
    live = [{"_id": i, **b} for i, b in enumerate(bars)]
    live_pool = [{"_id": i, **b} for i, b in enumerate(pool)]
    ops, left = writes(p, live, live_pool)
    assert not left and all("$setOnInsert" in u if up else set(u) == {"$set"} for _, _, u, up in ops)
    where = next(w for c, w, u, up in ops if c == "bars" and not up)
    assert where["_id"] == 0 and where["Price"] == "$" and where["Yelp Rating"] is None        # a record edited since no longer matches
    extra = [{"_id": 90, "Name": "Hidden twin", "Yelp Alias": "old"}, {"_id": 91, "Name": "Rack Hall", "Latitude": ""}, {"_id": 92, "Name": "F", "Yelp Alias": "fresh"}]
    ops, left = writes(p, live + extra, live_pool)
    assert len(left) == 3 and not any(c == "bars" and not up for c, _, _, up in ops), left
    try:
        writes({**p, "bar_changes": [{"name": "x", "alias": "old", "set": {"Name": ["a", "b"]}}]}, live, live_pool)
        raise SystemExit("a renamed bar got through")
    except ValueError:
        pass

    # The write step, on a stand-in for the two collections.
    from pymongo.errors import BulkWriteError, AutoReconnect

    class Shelf:
        def __init__(self, rows, fail=None):
            self.rows, self.fail = {x["_id"]: dict(x) for x in rows}, fail

        def find(self, where):
            return [dict(self.rows[i]) for i in where["_id"]["$in"] if i in self.rows]

        def bulk_write(self, ops, ordered):
            if self.fail == "lost":
                raise AutoReconnect("gone")
            res = {"upserted": [], "nModified": 0, "nMatched": 0, "nUpserted": 0, "writeErrors": []}
            for n, op in enumerate(ops):
                hit = next((x for x in self.rows.values() if all(x.get(k) == v for k, v in op._filter.items())), None)
                if hit:
                    res["nMatched"] += 1
                    if "$set" in op._doc:
                        hit.update(op._doc["$set"])
                        res["nModified"] += 1
                elif op._upsert and self.fail == "dup" and not res["writeErrors"]:
                    res["writeErrors"].append({"index": n, "errmsg": "duplicate key"})
                elif op._upsert:
                    self.rows[f"new{n}"] = {"_id": f"new{n}", **op._doc["$setOnInsert"]}
                    res["upserted"].append({"index": n, "_id": f"new{n}"})
                    res["nUpserted"] += 1
            if res["writeErrors"]:
                raise BulkWriteError(res)
            return type("R", (), {"bulk_api_result": res})

    def put(fail=None, edit=None):
        db, kept = {"bars": Shelf(live, None), "pool_bars": Shelf(live_pool, fail)}, []
        if edit:
            db["bars"].rows[0].update(edit)
        done = write(db, writes(p, live, live_pool)[0], p, lambda r: kept.append(json.loads(json.dumps(r))))
        return db, kept, done
    db, kept, done = put()
    assert db["bars"].rows[0]["Price"] == "$$" and len(kept[-1]["added"]["bars"]) == len(p["new_bars"]) and set(done) == {"old", "poolonly"}
    assert db["pool_bars"].rows[0]["Monday"] == "5:00 PM - 9:00 PM"
    count_before = len(db["bars"].rows)
    write(db, writes(p, live, live_pool)[0], p, lambda r: None)
    assert len(db["bars"].rows) == count_before                               # the same plan twice adds nothing twice
    db, kept, done = put(edit={"Price": "$$$"})
    assert db["bars"].rows[0]["Price"] == "$$$" and set(done) == {"poolonly"}   # a hand edit wins, and the bar is looked at again next run
    db, kept, done = put(fail="dup")
    assert kept[-1]["errors"]["pool_bars"] == ["duplicate key"] and len(kept[-1]["added"]["pool_bars"]) == len(p["new_pool_bars"]) - 1
    db, kept, done = put(fail="lost")
    assert kept[-1]["added"]["bars"] and "Lost the database" in kept[-1]["errors"]["pool_bars"][0] and done == {}

    # The Yelp client itself, with made-up replies.
    class Reply:
        def __init__(self, status, body=None):
            self.status_code, self.body = status, body

        def json(self):
            if self.body is None:
                raise ValueError("not json")
            return self.body

    class Web:
        def __init__(self, *replies):
            self.replies, self.keys = list(replies), []

        def get(self, url, headers=None, **_):
            self.keys.append(headers["Authorization"][-1])
            r = self.replies.pop(0)
            if isinstance(r, Exception):
                raise r
            return r

    def ask(*replies, keys=("a", "b")):
        web = Web(*replies)
        return Yelp(keys, 10, web, 0).get("x"), "".join(web.keys)
    error = lambda code: {"error": {"code": code}}
    ok = Reply(200, {"a": 1})
    assert ask(ok) == ({"a": 1}, "a") and ask(Reply(404, error("NOT_FOUND"))) == (None, "a") and ask(Reply(403, error("BUSINESS_UNAVAILABLE"))) == (HIDDEN, "a")
    assert ask(Reply(401, error("TOKEN")), ok) == ({"a": 1}, "ab") and ask(Reply(429, error("ACCESS_LIMIT_REACHED")), ok) == ({"a": 1}, "ab")
    assert ask(Reply(429, error("TOO_MANY_REQUESTS_PER_SECOND")), ok) == ({"a": 1}, "aa") and ask(Reply(502), TimeoutError(), ok) == ({"a": 1}, "aaa")
    for replies, expect in (((Reply(500), Reply(500), Reply(500)), YelpError), ((Reply(400, error("BAD")),), YelpError), ((Reply(401), Reply(401)), OutOfCalls)):
        try:
            ask(*replies)
            raise SystemExit(f"{expect.__name__} was not raised")
        except expect:
            pass
    assert hood_finder()(39.9712, -75.1287)
    print("self-test passed")


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description="Refresh bars from Yelp. Start with --dry-run.")
    what = ap.add_mutually_exclusive_group(required=True)
    what.add_argument("--dry-run", action="store_true", help="ask Yelp and save a plan; writes nothing to the database")
    what.add_argument("--apply", metavar="PLAN", help="write a plan made by --dry-run")
    what.add_argument("--self-test", action="store_true", help="offline check")
    ap.add_argument("--max-calls", type=int, default=MAX_CALLS, help=f"Yelp calls to use at most (default {MAX_CALLS})")
    a = ap.parse_args()
    self_test() if a.self_test else apply(a.apply) if a.apply else dry_run(a.max_calls)
