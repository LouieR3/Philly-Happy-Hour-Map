"""
p2_student.py - the Ollama "student" pass over the shared swarm inputs. NO database at all.
Runs the live pass-2 path (hh_section -> llm_extract -> validate -> canonicalize -> refine) per bar and keeps BOTH the
raw model answer and what survived, so the comparison can tell model mistakes from validator/refine effects.
Raw answers are cached (scratchpad/p2cache), so it resumes after a stop and a rule-only change re-scores instantly.

  python p2_student.py <HappyHourDir> <scratchpad> [--tag NAME] [--limit N] [--hood SUBSTR]
Writes <scratchpad>/swarm/student_<tag>.json
"""
import hashlib
import json
import os
import re
import sys
import time

sys.stdout.reconfigure(encoding="utf-8")
HH, SP = sys.argv[1], sys.argv[2]
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
sys.path.insert(0, HH)

import llm_client                      # noqa: E402
import llm_extract                     # noqa: E402
import pass2_extract as P2             # noqa: E402
from drink_normalizer import DrinkNormalizer   # noqa: E402

TAG = arg("--tag") or f"p{llm_extract.PROMPT_VERSION}"
LIMIT = int(arg("--limit", "0"))
HOOD = (arg("--hood") or "").lower()
MODEL = llm_client.model_name()
SW = os.path.join(SP, "swarm")
CACHE = os.path.join(SP, "p2cache")
os.makedirs(CACHE, exist_ok=True)


def cached_extract(text, bar, sched):
    key = hashlib.sha1(f"{llm_extract.PROMPT_VERSION}|{MODEL}|{text}".encode("utf-8")).hexdigest()[:14]
    f = os.path.join(CACHE, f"pack-{re.sub(r'[^a-z0-9]+', '-', bar.lower())[:24]}-{key}.json")
    if os.path.exists(f):
        return json.load(open(f, encoding="utf-8"))
    raw = llm_extract.extract_deals(text, bar, sched)
    json.dump(raw, open(f, "w", encoding="utf-8"))
    return raw


def main():
    rows = [json.loads(l) for l in open(os.path.join(SW, "inputs.jsonl"), encoding="utf-8")]
    rows = [r for r in rows if r["scope"] != "none" and HOOD in r["neighborhood"].lower()]
    if LIMIT:
        rows = rows[:LIMIT]
    out_path = os.path.join(SW, f"student_{TAG}.json")
    out = json.load(open(out_path, encoding="utf-8")) if os.path.exists(out_path) else {}
    norm = DrinkNormalizer()
    print(f"{len(rows)} bars with a section; prompt {llm_extract.PROMPT_VERSION}; model {MODEL}; tag {TAG}", flush=True)
    t_all = time.time()
    for k, r in enumerate(rows, 1):
        if r["id"] in out and out[r["id"]].get("status") in ("ok", "empty", "held"):
            continue
        hh = {"bar_name": r["bar_name"], "source_url": r["source_url"], "source_type": r["source_type"],
              "hh_times_raw": r["hh_times_raw"], "hh_windows": r["hh_windows"]}
        raw_box = {}

        def fx(text, bar, sched, _b=raw_box):
            _b["raw"] = cached_extract(text, bar, sched)
            return _b["raw"]

        t0 = time.time()
        res = P2.process_hh_doc(hh, r["text"], mode="llm", extract_fn=fx, norm=norm, batch="swarm",
                                now_iso="2026-12-23T00:00:00Z", extracted_by=f"llm:{MODEL}")
        hold = P2.guard_replace(res, r["existing_items"], 0)
        deals = [{"name": x["raw_item"], "deal_type": x["deal_type"], "price": x["hh_price"], "amount": x["amount"],
                  "category": x["category"], "normalized_item": x["normalized_item"],
                  "needs_review": x["needs_review"], "review_reason": x["review_reason"] or ""} for x in res["rows"]]
        out[r["id"]] = {"bar_name": r["bar_name"], "neighborhood": r["neighborhood"], "status": res["status"],
                        "hold": hold or "", "error": res.get("error") or "", "scope": res["scope"],
                        "deals": deals, "dropped": [list(d) for d in res["dropped"]],
                        "raw": (raw_box.get("raw") or []), "secs": round(time.time() - t0)}
        json.dump(out, open(out_path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
        print(f"[{k}/{len(rows)}] {r['bar_name'][:34]:<34} {res['status']:<8} {len(deals):>3} deals "
              f"{len(res['dropped']):>2} dropped  ({round(time.time() - t0)}s)", flush=True)
    print(f"done in {round((time.time() - t_all) / 60, 1)} min -> {out_path}")


main()
