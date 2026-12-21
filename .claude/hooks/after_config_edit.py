"""PostToolUse hook: after Claude edits a script or a JSON config, check it still parses and
hand any failure back (exit 2) so Claude fixes it at once.

This repo has no build step and no tests, so a syntax error otherwise only shows up as a blank
map or a crashed Railway deploy after a push. The checks, all cheap:
  * public/**.js, server.js, lib/**.js, migrate scripts: `node --check`. Files that use
    import/export (auth.js and similar ES modules) are checked as modules via stdin.
  * Happy Hour/**.py: compile() in-process (no __pycache__ side effects).
  * **.json (not .geojson): must parse. Covers draw-config.json and package.json.

Fails open: if node is missing or anything unexpected happens, exit 0 quietly.
"""
import json
import os
import re
import shutil
import subprocess
import sys

SKIP_PARTS = ("/node_modules/", "/__pycache__/")
SKIP_NAMES = ("jquery-3.0.0.min.js", "jquery.sticky.js")
ESM = re.compile(r"(?m)^\s*(import\s.+\sfrom\s|import\s*['\"]|export\s)")


def fail(msg):
    print(msg, file=sys.stderr)
    sys.exit(2)


try:
    data = json.load(sys.stdin)
    path = str((data.get("tool_input") or {}).get("file_path", ""))
    norm = path.replace("\\", "/")
    name = norm.rsplit("/", 1)[-1]
    low = name.lower()

    if not os.path.isfile(path):
        sys.exit(0)
    if any(p in norm for p in SKIP_PARTS) or name in SKIP_NAMES or low.endswith(".min.js"):
        sys.exit(0)

    if low.endswith(".js"):
        node = shutil.which("node")
        if not node:
            sys.exit(0)
        with open(path, encoding="utf-8", errors="replace") as fh:
            src = fh.read()
        if ESM.search(src):
            r = subprocess.run([node, "--input-type=module", "--check"], input=src,
                               capture_output=True, text=True, timeout=30)
        else:
            r = subprocess.run([node, "--check", path], capture_output=True, text=True, timeout=30)
        if r.returncode != 0:
            fail(f"node --check failed for {name}:\n{(r.stderr or r.stdout).strip()[:1500]}")

    elif low.endswith(".py") and "/Happy Hour/" in norm:
        with open(path, encoding="utf-8", errors="replace") as fh:
            src = fh.read()
        try:
            compile(src, path, "exec")
        except SyntaxError as e:
            fail(f"Python syntax error in {name}, line {e.lineno}: {e.msg}")

    elif low.endswith(".json"):
        with open(path, encoding="utf-8") as fh:
            try:
                json.load(fh)
            except ValueError as e:
                fail(f"{name} is no longer valid JSON: {e}")
except SystemExit:
    raise
except Exception:
    sys.exit(0)
