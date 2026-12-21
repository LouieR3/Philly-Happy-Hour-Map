"""
pdf_text.py - read a menu PDF as ROWS, the way a person reads it.

PyMuPDF's plain get_text() returns text in the order the PDF was drawn, which for a
designed menu is NOT reading order: names, prices and descriptions come out in separate
runs, so "LOADED NACHOS" and its "14" end up pages apart. This module rebuilds rows
from each text line's position: lines whose vertical centres match are one row, joined
left to right with " | ", so a menu row reads "LOADED NACHOS | 14".

It also skips rotated margin text ("TACO TUESDAY" printed down the side), which
otherwise injects single letters into every row it crosses.

Used by pass 2 for PDF sources (it re-reads the PDF rather than trusting the stored
text, which pass 1 saved in drawing order).

Needs PyMuPDF (`import fitz`, already in requirements.txt).
CLI:  python pdf_text.py --self-test     |     python pdf_text.py <file.pdf | url>
"""

import re
import sys

UA = "Mozilla/5.0 (compatible; MappyHourBot/1.0; +happy-hour discovery)"
MAX_PAGES = 6
MAX_BYTES = 25_000_000


def _page_rows(page):
    d = page.get_text("dict")
    items = []
    for b in d.get("blocks", []):
        if b.get("type") != 0:
            continue
        for ln in b.get("lines", []):
            dx, dy = ln.get("dir", (1, 0))
            if abs(dy) > 0.1:                       # rotated text (margin banners)
                continue
            txt = "".join(s.get("text", "") for s in ln.get("spans", []))
            txt = re.sub(r"[\ue000-\uf8ff]", "", txt).strip()   # unmapped ligature glyphs
            if not txt:
                continue
            x0, y0, x1, y1 = ln["bbox"]
            items.append({"y": (y0 + y1) / 2.0, "h": max(y1 - y0, 1.0), "x": x0, "t": txt})
    if not items:
        return []
    items.sort(key=lambda z: (z["y"], z["x"]))
    hs = sorted(z["h"] for z in items)
    tol = max(3.0, 0.55 * hs[len(hs) // 2])         # same row if centres are within ~half a line
    rows, cur = [], []
    for it in items:
        if cur and abs(it["y"] - sum(c["y"] for c in cur) / len(cur)) > tol:
            rows.append(cur)
            cur = []
        cur.append(it)
    if cur:
        rows.append(cur)
    return [" | ".join(c["t"] for c in sorted(r, key=lambda z: z["x"])) for r in rows]


def layout_text(data):
    """PDF bytes -> text with one menu row per line. Pages separated by a blank line."""
    import fitz  # PyMuPDF
    doc = fitz.open(stream=data, filetype="pdf")
    pages = []
    for i, page in enumerate(doc):
        if i >= MAX_PAGES:
            break
        rows = _page_rows(page)
        if rows:
            pages.append("\n".join(rows))
    return "\n\n".join(pages)


def fetch_layout_text(url, timeout=25):
    """Download a PDF (read-only GET) and return layout_text(). Raises on a non-PDF."""
    import requests
    r = requests.get(url, timeout=timeout, headers={"User-Agent": UA}, stream=True)
    r.raise_for_status()
    data = b""
    for chunk in r.iter_content(65536):
        data += chunk
        if len(data) > MAX_BYTES:
            raise ValueError("PDF larger than %d bytes" % MAX_BYTES)
    if not data.startswith(b"%PDF"):
        raise ValueError("not a PDF: %s" % url)
    return layout_text(data)


def _self_test():
    try:
        import fitz
    except ImportError:
        print("SKIP pdf_text self-test: PyMuPDF (fitz) not installed")
        return
    doc = fitz.open()
    page = doc.new_page(width=400, height=600)
    page.insert_text((40, 100), "LOADED NACHOS", fontsize=11)
    page.insert_text((300, 100), "14", fontsize=11)
    page.insert_text((40, 118), "Cheese, pico de gallo, crema", fontsize=8)
    page.insert_text((40, 150), "SELECT BEER", fontsize=11)
    page.insert_text((300, 150), "6", fontsize=11)
    page.insert_text((40, 190), "DAILY WINE", fontsize=11)
    page.insert_text((300, 190), "10/38", fontsize=11)
    page.insert_text((12, 450), "TACO TUESDAY", fontsize=14, rotate=90)    # rotated margin banner
    data = doc.tobytes()

    text = layout_text(data)
    rows = text.splitlines()
    assert "LOADED NACHOS | 14" in rows, rows
    assert "SELECT BEER | 6" in rows, rows
    assert "DAILY WINE | 10/38" in rows, rows
    assert "Cheese, pico de gallo, crema" in rows, rows
    assert not any(ch in text for ch in ("TACO", "TUESDAY")), ("rotated text leaked", rows)
    print("PASS name and price on the same line become one row; descriptions stay separate")
    print("PASS rotated margin text ('TACO TUESDAY') is skipped")

    try:
        fetch_layout_text("http://127.0.0.1:1/none.pdf", timeout=2)
        raise AssertionError("expected a network error")
    except AssertionError:
        raise
    except Exception:
        pass
    print("PASS an unreachable URL raises (the caller falls back to stored text)")
    print("\nOK (pdf_text self-test: offline).")


if __name__ == "__main__":
    if "--self-test" in sys.argv:
        _self_test()
    elif len(sys.argv) > 1:
        src = sys.argv[1]
        out = fetch_layout_text(src) if src.startswith("http") else layout_text(open(src, "rb").read())
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        print(out)
    else:
        print("Use --self-test, or: python pdf_text.py <file.pdf | url>")
