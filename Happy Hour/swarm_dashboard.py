"""
swarm_dashboard.py - one-page progress dashboard for the mega swarm. Read-only: reads the swarm files, writes ONE html file.
No model, no database, no network.

  python swarm_dashboard.py <HappyHourDir> <work dir> [--tag p3.0] [--out PATH] [--watch SECONDS]

<work dir> is the folder that CONTAINS the swarm/ folder (inputs.jsonl, teacher_merged.json, student_<tag>.json).
For the Dec 2026 swarm that was the Claude session scratchpad, which can be cleared: copy swarm/ somewhere durable
if you want to keep the run. --out defaults to <HappyHourDir>/swarm_dashboard.html.
--watch N regenerates every N seconds (the page itself reloads every N seconds), until the process is stopped.
The scoreboard and the "changed so far" and "calls waiting" lists are static text near the top of this file and
the bottom TEMPLATE: edit them by hand after a new run.
"""
import collections
import html
import json
import os
import sys
import time

sys.stdout.reconfigure(encoding="utf-8")
HH, SP = sys.argv[1], sys.argv[2]
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
TAG = arg("--tag", "p3.0")
OUT = arg("--out") or os.path.join(HH, "swarm_dashboard.html")
WATCH = int(arg("--watch", "0"))
SW = os.path.join(SP, "swarm")
esc = html.escape

# Gold-bar scoreboard, measured earlier this session (6 bars whose stored text actually holds the deals, 66 corrected deals).
SCORES = [
    ("1.0 original", 96, 70, "less recall, few inventions"),
    ("2.0", 94, 48, "lost most deals"),
    ("3.0 with examples", 84, 47, "copied its own examples"),
    ("4 no examples", 63, 83, "most recall, more noise"),
    ("3.0 live (no examples)", 69, 82, "price 100%, category 100%, 0 echoes"),
]
LIVE_SCORE = 4


def jload(name, default=None):
    p = os.path.join(SW, name)
    try:
        return json.load(open(p, encoding="utf-8"))
    except Exception:
        return default


def load_rows():
    p = os.path.join(SW, "inputs.jsonl")
    try:
        return [json.loads(l) for l in open(p, encoding="utf-8") if l.strip()]
    except Exception:
        return []


def t_count(m):
    a = (m or {}).get("A") or {}
    return len(a.get("deals") or [])


def build():
    rows = load_rows()
    summ = jload("inputs_summary.json", {})
    teach = jload("teacher_merged.json", {"merged": {}, "audit": {}})
    merged, audit = teach.get("merged", {}), teach.get("audit", {})
    stu = jload(f"student_{TAG}.json", {})
    cmp_done = os.path.exists(os.path.join(SW, f"compare_{TAG}.json"))
    section_rows = [r for r in rows if r.get("scope") != "none"]
    total = len(section_rows) or summ.get("with_section", 90)

    done = [r for r in section_rows if stu.get(r["id"], {}).get("status") in ("ok", "empty", "held")]
    n_done = len(done)
    n_ok = sum(1 for r in done if stu[r["id"]]["status"] == "ok")
    n_empty = sum(1 for r in done if stu[r["id"]]["status"] == "empty")
    n_held = sum(1 for r in done if stu[r["id"]]["status"] == "held")
    n_err = sum(1 for r in section_rows if stu.get(r["id"], {}).get("status") == "error")
    secs = [stu[r["id"]]["secs"] for r in done]
    avg = (sum(secs) / len(secs)) if secs else 0
    remaining = max(0, total - n_done - n_err)   # an errored bar is finished, not pending
    eta_min = round(remaining * avg / 60)
    running = next((r for r in section_rows if r["id"] not in stu), None)
    st_deals = sum(len(stu[r["id"]]["deals"]) for r in done)
    te_deals_same = sum(t_count(merged.get(r["id"])) for r in done)
    te_deals_all = sum(t_count(m) for m in merged.values())

    # per-bar tiles, grouped by neighborhood in descending size
    by_hood = collections.OrderedDict()
    for r in section_rows:
        by_hood.setdefault(r["neighborhood"] or "(none)", []).append(r)
    hoods = sorted(by_hood.items(), key=lambda kv: (-len(kv[1]), kv[0]))

    def tile(r):
        s = stu.get(r["id"])
        t = t_count(merged.get(r["id"]))
        if s and s.get("status") in ("ok", "empty", "held"):
            cls = {"ok": "ok", "empty": "empty", "held": "held"}[s["status"]]
            tip = f'{r["bar_name"]}: student {len(s["deals"])} deals, teacher {t}, {s["secs"]}s'
        elif running and r["id"] == running["id"]:
            cls, tip = "run", f'{r["bar_name"]}: running now (teacher {t})'
        else:
            cls, tip = "wait", f'{r["bar_name"]}: waiting (teacher {t})'
        return f'<i class="t {cls}" title="{esc(tip)}"></i>'

    hood_html = ""
    for h, rs in hoods[:12]:
        hood_html += f'<div class="hood"><span class="hn">{esc(h)}</span><span class="tiles">{"".join(tile(r) for r in rs)}</span></div>'
    rest = [r for h, rs in hoods[12:] for r in rs]
    if rest:
        hood_html += f'<div class="hood"><span class="hn">{len(hoods) - 12} smaller neighborhoods</span><span class="tiles">{"".join(tile(r) for r in rest)}</span></div>'

    # student vs teacher counts, finished bars only (counts, not correctness)
    pairs = sorted(((r["bar_name"], len(stu[r["id"]]["deals"]), t_count(merged.get(r["id"]))) for r in done),
                   key=lambda x: -(x[2]))
    mx = max([1] + [max(a, b) for _, a, b in pairs])
    bars_html = ""
    for name, s, t in pairs[:40]:
        bars_html += (f'<div class="pr"><span class="pn" title="{esc(name)}">{esc(name)}</span>'
                      f'<span class="pb"><b class="bt" style="width:{t / mx * 100:.1f}%"></b>'
                      f'<b class="bs" style="width:{s / mx * 100:.1f}%"></b></span>'
                      f'<span class="pv">{s} / {t}</span></div>')
    if not pairs:
        bars_html = '<p class="mut">No bars finished yet.</p>'

    # teacher side
    tags = collections.Counter()
    for m in merged.values():
        for k in ("A", "B"):
            for tg in ((m.get(k) or {}).get("tags") or []):
                tags[tg] += 1
    tag_html = "".join(f'<div class="pr"><span class="pn">{esc(k)}</span><span class="pb"><b class="bt" style="width:{v / max(tags.values()) * 100:.1f}%"></b></span><span class="pv">{v}</span></div>'
                       for k, v in tags.most_common(10)) or '<p class="mut">No tags found.</p>'
    why = collections.Counter(v.get("why_missed", "?") for v in audit.values())
    why_total = sum(why.values()) or 1
    why_html = "".join(f'<div class="pr"><span class="pn">{esc(k)}</span><span class="pb"><b class="bt" style="width:{v / max(why.values()) * 100:.1f}%"></b></span><span class="pv">{v}</span></div>'
                       for k, v in why.most_common()) or '<p class="mut">No audit yet.</p>'

    # score chart
    sc_html = ""
    for i, (lab, p, r, note) in enumerate(SCORES):
        live = " live" if i == LIVE_SCORE else ""
        sc_html += (f'<div class="sc{live}"><span class="sl">{esc(lab)}</span>'
                    f'<span class="sb"><b class="sp" style="width:{p}%"><em>{p}</em></b></span>'
                    f'<span class="sb"><b class="sr" style="width:{r}%"><em>{r}</em></b></span>'
                    f'<span class="sn">{esc(note)}</span></div>')

    pct = round(n_done / total * 100) if total else 0
    status_line = (f'Now on <b>{esc(running["bar_name"])}</b>' if running else 'Student pass finished')
    eta_txt = (f'about {eta_min // 60} h {eta_min % 60} min left' if eta_min >= 60 else f'about {eta_min} min left') if remaining else 'done'

    steps = [
        ("Teacher drafts, 90 bars with a section (two independent reads)", "done", "A and B agree on 598 of 598 matched deals; price 595, category 597"),
        ("No-section audit, 64 bars", "done", "6 had deals the section finder missed; 2 fixed in code (dot-leader prices)"),
        ("Student pass: Ollama llama3.1:8b, prompt 3.0, dry run", "done" if remaining == 0 else "run", f"{n_done} of {total} bars, {n_err} errors, {eta_txt}"),
        ("Compare teacher vs Ollama, group failure patterns", "done" if cmp_done else "wait", "runs the moment the student pass ends"),
        ("Turn patterns into rules, re-score on the 9 gold bars", "wait", "keep a rule only if precision and recall hold"),
        ("Update hh_knowledge.md and examples_pass2.jsonl", "wait", "decisions with counts, no em dashes"),
        ("Add the Ollama column to the 4 review packs",
         "done" if os.path.exists(os.path.join(HH, "bakeoff_swarm_rittenhouse", "runs", f"ollama-{TAG}.json")) else "wait",
         "then you grade them in review.py on port 8771"),
    ]
    steps_html = ""
    for i, (txt, st, note) in enumerate(steps, 1):
        steps_html += f'<li class="{st}"><span class="dot">{i}</span><div><b>{esc(txt)}</b><small>{esc(note)}</small></div></li>'

    changes = [
        "Prompt 3.0: no worked examples, so nothing to echo; every item must carry a price, or take the one in its heading",
        "refine(): drops description lines like \"Choice of:\" and \"with Carrots, Celery\"",
        "New review flag price_from_heading when a price is not on or beside the item's own line",
        "Replace guard: holds old items when a run comes back empty, echoes the prompt, or keeps under 50%",
        "Section finder reads dot-leader prices (Urban Village was invisible before)",
        "OLLAMA_TIMEOUT is a setting now (two bars timed out at 600 s)",
    ]
    changes_html = "".join(f"<li>{esc(c)}</li>" for c in changes)
    decisions = [
        "Lean toward recall (prompt 3.0 finds more, invents more) or precision (1.0 finds less, invents less)?",
        "Weekday and event specials that are not called happy hour: keep or leave out?",
        "Citywide Sips group prices and price-range headings: how to store them?",
        "Out-of-Philadelphia bars in the database (Ocean Prime, Fado, Bloomsday): remove?",
    ]
    dec_html = "".join(f"<li>{esc(c)}</li>" for c in decisions)

    now = time.strftime("%b %d, %I:%M:%S %p")
    refresh = f'<meta http-equiv="refresh" content="{WATCH}">' if WATCH else ""
    page = TEMPLATE
    rep = {
        "{{REFRESH}}": refresh, "{{NOW}}": now, "{{PCT}}": str(pct), "{{DONE}}": str(n_done), "{{TOTAL}}": str(total),
        "{{STATUS}}": status_line, "{{ETA}}": esc(eta_txt), "{{AVG}}": str(round(avg)), "{{OK}}": str(n_ok),
        "{{EMPTY}}": str(n_empty), "{{HELD}}": str(n_held), "{{ERR}}": str(n_err), "{{STDEALS}}": str(st_deals),
        "{{TEDEALS_SAME}}": str(te_deals_same), "{{TEDEALS_ALL}}": str(te_deals_all), "{{HOODS}}": hood_html,
        "{{PAIRS}}": bars_html, "{{NPAIRS}}": str(len(pairs)), "{{TAGS}}": tag_html, "{{WHY}}": why_html,
        "{{WHYN}}": str(why_total), "{{SCORES}}": sc_html, "{{STEPS}}": steps_html, "{{CHANGES}}": changes_html,
        "{{DECISIONS}}": dec_html, "{{BARS_ALL}}": str(summ.get("bars", 154)),
        "{{AUDITED}}": str(len(audit)),
    }
    for k, v in rep.items():
        page = page.replace(k, v)
    tmp = OUT + ".tmp"
    open(tmp, "w", encoding="utf-8").write(page)
    os.replace(tmp, OUT)
    return n_done, total


TEMPLATE = r"""<!doctype html><html lang="en"><head><meta charset="utf-8">{{REFRESH}}
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Mega swarm progress</title>
<style>
:root{--bg:#f6f6f3;--card:#fff;--ink:#1d1d1b;--mut:#6b6b66;--line:#e4e3dd;--ok:#2f8f5b;--empty:#c9a227;--run:#2b6cd4;--wait:#d9d8d2;--held:#c0492f;--t:#8d8b84;--s:#2b6cd4;--p:#2f8f5b;--r:#2b6cd4}
@media(prefers-color-scheme:dark){:root{--bg:#161615;--card:#1f1f1d;--ink:#ecebe6;--mut:#9a998f;--line:#32312d;--wait:#3a3935;--t:#77756d}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 system-ui,Segoe UI,sans-serif}
.w{max-width:1180px;margin:0 auto;padding:20px 16px 40px}h1{font-size:20px;margin:0 0 2px}.sub{color:var(--mut);margin:0 0 16px}
.g{display:grid;gap:14px}.g2{grid-template-columns:1fr 1fr}@media(max-width:820px){.g2{grid-template-columns:1fr}}
.c{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px}.c h2{font-size:13px;margin:0 0 10px;text-transform:uppercase;letter-spacing:.05em;color:var(--mut)}
.hero{display:flex;gap:18px;align-items:center;flex-wrap:wrap}.big{font-size:44px;font-weight:700;line-height:1}.big small{font-size:16px;color:var(--mut);font-weight:500}
.bar{flex:1;min-width:240px;height:14px;background:var(--wait);border-radius:8px;overflow:hidden}.bar b{display:block;height:100%;width:{{PCT}}%;background:var(--run)}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;margin-top:12px}.k{border:1px solid var(--line);border-radius:10px;padding:8px 10px}.k b{display:block;font-size:20px}.k span{color:var(--mut);font-size:12px}
ol.st{list-style:none;margin:0;padding:0}ol.st li{display:flex;gap:10px;padding:7px 0;border-top:1px solid var(--line)}ol.st li:first-child{border:0}
.dot{flex:none;width:24px;height:24px;border-radius:50%;display:grid;place-items:center;font-size:12px;font-weight:700;background:var(--wait);color:var(--ink)}
li.done .dot{background:var(--ok);color:#fff}li.run .dot{background:var(--run);color:#fff}ol.st small{display:block;color:var(--mut)}
.hood{display:flex;gap:8px;align-items:flex-start;padding:3px 0}.hn{flex:none;width:170px;color:var(--mut);font-size:12px;padding-top:1px}.tiles{display:flex;flex-wrap:wrap;gap:3px}
.t{width:13px;height:13px;border-radius:3px;background:var(--wait);display:block}.t.ok{background:var(--ok)}.t.empty{background:var(--empty)}.t.held{background:var(--held)}.t.run{background:var(--run);outline:2px solid var(--run);outline-offset:1px}
.lg{display:flex;gap:12px;flex-wrap:wrap;font-size:12px;color:var(--mut);margin-top:8px}.lg i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:4px;vertical-align:-1px}
.pr{display:flex;align-items:center;gap:8px;padding:2px 0;font-size:12px}.pn{flex:none;width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pb{flex:1;position:relative;height:12px}.pb b{position:absolute;left:0;border-radius:3px}.bt{top:0;height:12px;background:var(--t);opacity:.45}.bs{top:3px;height:6px;background:var(--s)}.pv{flex:none;width:58px;text-align:right;color:var(--mut)}
.pairs{max-height:420px;overflow:auto}
.sc{display:grid;grid-template-columns:150px 1fr;gap:2px 8px;padding:6px 0;border-top:1px solid var(--line);align-items:center}.sc:first-child{border:0}
.sc .sl{grid-row:span 2;font-weight:600}.sc.live .sl::after{content:" (live)";color:var(--ok);font-weight:500}.sb{height:17px;background:var(--wait);border-radius:4px;overflow:hidden}
.sb b{display:block;height:100%;min-width:30px}.sp{background:var(--p)}.sr{background:var(--r)}.sb em{display:block;font-style:normal;font-size:11px;font-weight:600;line-height:17px;padding-left:6px;color:#fff}
.sn{grid-column:2;color:var(--mut);font-size:12px}
ul{margin:0;padding-left:18px}li{margin:3px 0}.mut{color:var(--mut)}
.leg2{font-size:12px;color:var(--mut);margin:6px 0 0}.leg2 i{display:inline-block;width:10px;height:10px;border-radius:2px;margin:0 4px 0 8px;vertical-align:-1px}
</style></head><body><div class="w">
<h1>Mega swarm: happy hour deal extraction</h1>
<p class="sub">Teacher (Claude) vs student (Ollama llama3.1:8b). Dry run, no database writes, nothing committed. Updated {{NOW}}.</p>

<div class="g">
<div class="c"><h2>Student pass</h2>
 <div class="hero"><div class="big">{{DONE}}<small> of {{TOTAL}} bars</small></div><div class="bar"><b></b></div><div><b>{{PCT}}%</b><br><span class="mut">{{ETA}}</span></div></div>
 <p style="margin:10px 0 0">{{STATUS}}. Average {{AVG}} s per bar so far (bars answered from cache go faster).</p>
 <div class="kpis">
  <div class="k"><b>{{OK}}</b><span>bars with deals</span></div>
  <div class="k"><b>{{EMPTY}}</b><span>came back empty</span></div>
  <div class="k"><b>{{HELD}}</b><span>held by the guard</span></div>
  <div class="k"><b>{{ERR}}</b><span>errors</span></div>
  <div class="k"><b>{{STDEALS}}</b><span>deals found so far</span></div>
  <div class="k"><b>{{TEDEALS_SAME}}</b><span>teacher deals, same bars</span></div>
  <div class="k"><b>{{TEDEALS_ALL}}</b><span>teacher deals, all 90 bars</span></div>
 </div></div>

<div class="g g2">
 <div class="c"><h2>Where we are</h2><ol class="st">{{STEPS}}</ol></div>
 <div class="c"><h2>Scoreboard on your corrected bars</h2>
  <p class="mut" style="margin:0 0 6px">Six bars whose stored text holds the deals, 66 deals you corrected. Green is precision (what it found was right), blue is recall (how many real deals it found).</p>
  {{SCORES}}</div>
</div>

<div class="c"><h2>Every bar, by neighborhood</h2>{{HOODS}}
 <div class="lg"><span><i style="background:var(--ok)"></i>finished, deals found</span><span><i style="background:var(--empty)"></i>finished, none kept</span><span><i style="background:var(--held)"></i>held by guard</span><span><i style="background:var(--run)"></i>running now</span><span><i style="background:var(--wait)"></i>waiting</span><span class="mut">hover a square for the bar name</span></div></div>

<div class="g g2">
 <div class="c"><h2>Deals per bar: Ollama vs teacher ({{NPAIRS}} finished)</h2>
  <div class="pairs">{{PAIRS}}</div>
  <p class="leg2"><i style="background:var(--t);opacity:.5"></i>teacher count<i style="background:var(--s)"></i>Ollama count. These are counts, not correctness. The compare step checks each deal.</p></div>
 <div class="g">
  <div class="c"><h2>Why the 64 no-section bars had nothing ({{WHYN}} audited)</h2>{{WHY}}</div>
  <div class="c"><h2>What the teachers tagged most (counted over both reads of the 90 bars)</h2>{{TAGS}}</div>
 </div>
</div>

<div class="g g2">
 <div class="c"><h2>Changed so far</h2><ul>{{CHANGES}}</ul></div>
 <div class="c"><h2>Calls waiting on you</h2><ul>{{DECISIONS}}</ul></div>
</div>
</div></div></body></html>"""


if __name__ == "__main__":
    while True:
        d, t = build()
        print(time.strftime("%H:%M:%S"), f"dashboard written ({d}/{t}) -> {OUT}", flush=True)
        if not WATCH:
            break
        time.sleep(WATCH)
