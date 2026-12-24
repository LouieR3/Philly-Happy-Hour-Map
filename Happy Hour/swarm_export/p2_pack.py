"""
p2_pack.py - run pass 2 over one neighborhood WITHOUT writing to Mongo, and package the result as a review pack
the dashboard can open:   python review.py --data-dir bakeoff_<name> --port 8771

Read-only on Mongo (find / count_documents only). Writes only under  Happy Hour/bakeoff_<name>/.
Raw model answers are cached in the scratchpad, so re-running after a validate/refine change is instant.

  python p2_pack.py <HappyHourDir> <scratchpad> <Neighborhood> [--limit N]
"""
import collections
import csv
import datetime
import hashlib
import json
import os
import re
import sys
import time

sys.stdout.reconfigure(encoding="utf-8")
HH, SP, HOOD = sys.argv[1], sys.argv[2], sys.argv[3]
LIMIT = int(sys.argv[sys.argv.index("--limit") + 1]) if "--limit" in sys.argv else 0
sys.path.insert(0, HH)

import bakeoff as B                      # noqa: E402
import llm_client                        # noqa: E402
import llm_extract                       # noqa: E402
import pass1_llm                         # noqa: E402
import pass2_extract as P2               # noqa: E402
from db import get_db                    # noqa: E402
from drink_normalizer import DrinkNormalizer  # noqa: E402

PROMPT = llm_extract.PROMPT_VERSION
MODEL = llm_client.model_name()
OUT = os.path.join(HH, "bakeoff_" + re.sub(r"[^a-z0-9]+", "_", HOOD.lower()).strip("_"))
CACHE = os.path.join(SP, "p2cache")
os.makedirs(CACHE, exist_ok=True)
os.makedirs(os.path.join(OUT, "runs"), exist_ok=True)
RUN_NAME = f"pass2-p{PROMPT}"


def cached_extract(text, bar, sched):
    key = hashlib.sha1(f"{PROMPT}|{MODEL}|{text}".encode("utf-8")).hexdigest()[:14]
    f = os.path.join(CACHE, f"pack-{re.sub(r'[^a-z0-9]+', '-', bar.lower())[:24]}-{key}.json")
    if os.path.exists(f):
        return json.load(open(f, encoding="utf-8"))
    raw = llm_extract.extract_deals(text, bar, sched)          # raises on timeout: the caller records it
    json.dump(raw, open(f, "w", encoding="utf-8"))
    return raw


def main():
    db = get_db()
    docs = list(db.happy_hours.find({"status": "found"}))
    geoms = pass1_llm.load_neighborhood(HOOD)
    inside = {str(b.get("Name") or "").lower() for b in db.bars.find(
        {"Latitude": {"$exists": True, "$ne": None}}, {"Name": 1, "Latitude": 1, "Longitude": 1})
        if pass1_llm.bar_in_geoms(b, geoms)}
    docs = [d for d in docs if str(d.get("bar_name") or "").lower() in inside and d.get("bar_name")]
    if LIMIT:
        docs = docs[:LIMIT]
    print(f"{len(docs)} found happy hour(s) in {HOOD!r}; prompt {PROMPT}; model {MODEL}")
    norm = DrinkNormalizer()
    now_iso = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    sample, runs, summary, csv_rows = [], {}, [], []
    t_all = time.time()
    for k, hh in enumerate(docs, 1):
        name = hh["bar_name"]
        text, text_source = P2.get_source_text(hh, True, None)
        t0 = time.time()
        res = P2.process_hh_doc(hh, text, mode="llm", extract_fn=cached_extract, norm=norm, batch="pack",
                                now_iso=now_iso, extracted_by=f"llm:{MODEL}")
        existing = db.happy_hour_items.count_documents({"bar_name": name})
        fresh = db.happy_hour_items.count_documents({"bar_name": name, "batch": {"$exists": True}}) if existing else 0
        hold = P2.guard_replace(res, existing, fresh)
        status = "held" if hold else res["status"]
        old_items = [{"name": it.get("raw_item"), "deal_type": it.get("deal_type") or "fixed_price",
                      "price": it.get("hh_price"), "amount": it.get("amount"),
                      "category": it.get("category") or "other", "normalized_item": it.get("normalized_item") or ""}
                     for it in db.happy_hour_items.find({"bar_name": name})]
        bid = B.slug_id(name)
        sample.append({"id": bid, "bar_name": name, "website": hh.get("website") or "",
                       "source_url": hh.get("source_url") or "", "source_type": hh.get("source_type") or "",
                       "stratum": "found", "text": (text or "")[:B.PAGE_TEXT_CAP], "text_source": text_source,
                       "hh_hint": hh.get("hh_times_raw") or "", "db_windows": hh.get("hh_windows") or [],
                       "db_items": old_items, "home_text": "", "home_links": []})
        deals = [{"name": r["raw_item"], "deal_type": r["deal_type"], "price": r["hh_price"], "amount": r["amount"],
                  "category": r["category"], "normalized_item": r["normalized_item"]} for r in res["rows"]]
        dl = {"deals": deals}
        if res["status"] == "no_section":
            dl = {"skipped": f"no happy-hour section found ({res['reason']}); pass 2 would leave the old items alone"}
        elif res["status"] == "error":
            dl = {"error": res["error"]}
        elif hold:
            dl["error"] = (f"HELD by the replace guard ({hold}): a real run would keep the {existing} stored item(s) and "
                           f"write none of these {len(deals)}")
        runs[bid] = {"source": {"has_hh": True, "source_url": hh.get("source_url") or ""},
                     "windows": {"skipped": "pass 1 owns days and times"}, "deals": dl}
        dropped_why = collections.Counter(w for _, w in res["dropped"])
        echoes = sum(1 for n, w in res["dropped"] if w == "name_not_in_text" and llm_extract.is_example_echo(n))
        summary.append({"bar": name, "scope": res["scope"], "status": status, "hold": hold or "", "deals": len(deals),
                        "review": sum(1 for r in res["rows"] if r["needs_review"]), "dropped": len(res["dropped"]),
                        "dropped_why": dict(dropped_why), "echoes": echoes, "existing": existing, "fresh": fresh,
                        "error": res.get("error") or "", "secs": round(time.time() - t0)})
        for r in res["rows"]:
            csv_rows.append([name, status, r["deal_type"], r["hh_price"] if r["hh_price"] is not None else r["amount"],
                             r["raw_item"], r["category"], r["normalized_item"], r["needs_review"], r["review_reason"] or "", r["note"] or ""])
        print(f"[{k}/{len(docs)}] {name[:34]:<34} {status:<10} {len(deals):>3} deals  ({round(time.time() - t0)}s)", flush=True)

    B.write_jsonl(os.path.join(OUT, "sample.jsonl"), sample)
    json.dump({"population": {"found": len(sample)}, "seed": 0, "quotas": {}, "drawn": datetime.date.today().isoformat(),
               "note": f"{HOOD}: every found happy hour, pass 2 dry run, prompt {PROMPT}"},
              open(os.path.join(OUT, "sample_meta.json"), "w", encoding="utf-8"), indent=2)
    json.dump(runs, open(os.path.join(OUT, "runs", RUN_NAME + ".json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    json.dump(summary, open(os.path.join(OUT, "pass2_summary.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    with open(os.path.join(OUT, "proposed_deals.csv"), "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["bar", "bar_status", "deal_type", "price_or_amount", "item", "category", "normalized_item",
                    "needs_review", "review_reason", "note"])
        w.writerows(csv_rows)
    c = collections.Counter(s["status"] for s in summary)
    print(f"\nbars {len(summary)}  deals {sum(s['deals'] for s in summary if s['status'] != 'held')}  "
          f"statuses {dict(c)}  echoes {sum(s['echoes'] for s in summary)}  "
          f"total {round((time.time() - t_all) / 60, 1)} min")
    print("wrote", OUT)


main()
