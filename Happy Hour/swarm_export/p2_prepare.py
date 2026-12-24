"""
p2_prepare.py - NO model, read-only on Mongo. For every bar with a found happy hour: assign a neighborhood
(point in polygon, same as the map), get the text pass 2 would read (stored menu_text; PDFs re-read as layout rows,
cached), isolate the happy-hour section, and write one shared input file that both the teacher agents and the
Ollama student pass read.

  python p2_prepare.py <HappyHourDir> <scratchpad>

Writes  <scratchpad>/swarm/inputs.jsonl  (one row per bar)  and  <scratchpad>/swarm/inputs_summary.json
"""
import collections
import json
import os
import re
import sys

sys.stdout.reconfigure(encoding="utf-8")
HH, SP = sys.argv[1], sys.argv[2]
sys.path.insert(0, HH)

import bakeoff as B                 # noqa: E402
import hh_section                   # noqa: E402
import pass1_llm                    # noqa: E402
import pass2_extract as P2          # noqa: E402
from db import get_db               # noqa: E402

OUT = os.path.join(SP, "swarm")
os.makedirs(OUT, exist_ok=True)
PDF_CACHE = os.path.join(OUT, "pdfcache")
os.makedirs(PDF_CACHE, exist_ok=True)


def neighborhoods():
    gj = json.load(open(pass1_llm.NEIGHBORHOODS_GEOJSON, encoding="utf-8"))
    return [(ft["properties"].get("LISTNAME") or "", ft["geometry"]) for ft in gj["features"]]


def hood_of(bar, feats):
    for name, g in feats:
        if pass1_llm.bar_in_geoms(bar, [g]):
            return name
    return "(outside neighborhoods)"


def cached_pdf_fetch(url):
    import hashlib
    f = os.path.join(PDF_CACHE, hashlib.sha1(url.encode()).hexdigest()[:16] + ".txt")
    if os.path.exists(f):
        return open(f, encoding="utf-8").read()
    import pdf_text
    t = pdf_text.fetch_layout_text(url)
    open(f, "w", encoding="utf-8").write(t or "")
    return t


def main():
    db = get_db()
    feats = neighborhoods()
    bars = {}
    for b in db.bars.find({}, {"Name": 1, "Latitude": 1, "Longitude": 1}):
        n = str(b.get("Name") or "").lower()
        if n and n not in bars:
            bars[n] = b
    docs = list(db.happy_hours.find({"status": "found"}))
    print(f"{len(docs)} found happy hours; {len(bars)} bars")
    rows, seen = [], set()
    by_scope = collections.Counter()
    for k, hh in enumerate(docs, 1):
        name = hh.get("bar_name")
        if not name or name.lower() in seen:
            continue
        seen.add(name.lower())
        bar = bars.get(name.lower())
        hood = hood_of(bar, feats) if bar else "(no coordinates)"
        text, text_source = P2.get_source_text(hh, True, cached_pdf_fetch)
        sec = hh_section.isolate(text or "", source_url=hh.get("source_url") or "",
                                 source_type=hh.get("source_type") or "",
                                 hh_times_raw=hh.get("hh_times_raw") or "")
        by_scope[sec["scope"]] += 1
        rows.append({
            "id": B.slug_id(name), "bar_name": name, "neighborhood": hood,
            "website": hh.get("website") or "", "source_url": hh.get("source_url") or "",
            "source_type": hh.get("source_type") or "", "hh_times_raw": hh.get("hh_times_raw") or "",
            "hh_windows": hh.get("hh_windows") or [], "text_source": text_source,
            "text": text or "", "scope": sec["scope"], "scope_reason": sec["reason"],
            "scope_text": sec["text"], "chars_in": sec["chars_in"],
            "existing_items": db.happy_hour_items.count_documents({"bar_name": name}),
        })
        if k % 25 == 0:
            print(f"  {k}/{len(docs)}", flush=True)
    with open(os.path.join(OUT, "inputs.jsonl"), "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    hoods = collections.Counter(r["neighborhood"] for r in rows)
    withtext = [r for r in rows if r["scope"] != "none"]
    summary = {"bars": len(rows), "with_section": len(withtext), "scope": dict(by_scope),
               "neighborhoods": hoods.most_common(),
               "with_section_by_hood": collections.Counter(r["neighborhood"] for r in withtext).most_common(),
               "scope_chars": {"total": sum(len(r["scope_text"]) for r in withtext),
                               "max": max((len(r["scope_text"]) for r in withtext), default=0)}}
    json.dump(summary, open(os.path.join(OUT, "inputs_summary.json"), "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    print(json.dumps(summary, indent=1, ensure_ascii=False))


main()
