"""Claude Code PreToolUse guard for Philly Mappy Hour.

Reads the hook JSON on stdin and:
  * Edit/Write: denies content that hardcodes a Mongo connection string with a password,
    a private key, an admin/session secret, a Yelp or other API key, or a password/token.
    This repo's real secrets are the Atlas URI, ADMIN_PASSWORD, SESSION_SECRET, the Yelp
    keys and the Firebase service account; they live in a git-ignored .env or in Railway.
    A Firebase *web* apiKey ("AIza...") in client code is public by design and is allowed.
  * Bash/PowerShell: denies staging secret files and a few generically destructive
    git/shell commands. Asks before anything that writes to the live Mongo database
    (pipeline scripts without --dry-run, migrate.js which wipes a collection), anything
    that costs Anthropic tokens, anything that deploys, a push to main (which deploys
    both Firebase and Railway), and anything that would print a secret into the transcript.

Fails open: any error in this script lets the tool call proceed (exit 0, no output).
"""
import json
import re
import sys

SECRET_PATTERNS = [
    # name = "literal" for password / secret / token / api key. Deliberately NOT a bare
    # "key": localStorage keys such as PID_KEY = 'mh_draw_pid' are not secrets.
    re.compile(r"""(?i)(?<![a-z])([a-z0-9_]*(pass(word)?|pwd|secret|api[_-]?key|token))(?![a-z0-9_])\s*[:=]\s*["'](?!\s*["'])(?!<)(?!\$\{)[^"'\n]{8,}["']"""),
    # mongodb://user:password@host  (a URI with no embedded credentials is fine)
    re.compile(r"""(?i)mongodb(\+srv)?://[^/\s:@"']+:[^@\s"']+@"""),
    # PEM private key / service-account JSON
    re.compile(r"-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----"),
    re.compile(r"""(?i)["']private_key["']\s*:"""),
]
ALLOW_HINTS = ("process.env", "os.environ", "os.getenv", "getpass", "dotenv", "load_dotenv",
               "PLACEHOLDER", "<password>", "<user>", "<key>", "your-", "example",
               "type=\"password\"", "type='password'")
# Firebase web config: apiKey: "AIza..." is public by design.
FIREBASE_WEB_KEY = re.compile(r"""(?i)api[_-]?key\s*[:=]\s*["']AIza[0-9A-Za-z_-]{20,}["']""")

# ".env" as a FILE name (not the "env" in process.env or process\.env in a grep pattern).
# A backslash before it is allowed (Windows path ..\.env) except right after "process".
ENV_FILE = r"(?<!process)(?<!process\\)(?<![\w.])\.env(?:\.\w+)?(?![\w.])"

DENY_CMDS = [
    (re.compile(r"\bgit\s+push\s+(-f|--force)\b"), "Force push is blocked."),
    (re.compile(r"\bgit\s+reset\s+--hard\b"), "git reset --hard is blocked; stash or branch instead."),
    (re.compile(r"\brm\s+-rf?\s+(/|~|\*|\.\s*$)"), "Recursive delete of a broad path is blocked."),
    (re.compile(r"(?i)Remove-Item\b.*-Recurse"), "Recursive Remove-Item is blocked."),
    (re.compile(r"(?i)\bgit\s+add\b[^\n;|&]*(\s-f\b|--force\b)"),
     "git add -f would stage git-ignored files (this repo ignores .env and serviceAccountKey.json)."),
    (re.compile(r"(?i)\bgit\s+add\b[^\n;|&]*(" + ENV_FILE + r"|serviceAccountKey|firebase-debug)"),
     "Never stage .env, serviceAccountKey.json or firebase-debug.log: they hold credentials."),
]

PIPELINE = r"(?:pass1_llm|pass2_extract|normalize_times|pass1_discover)\.py"
SAFE_FLAGS = r"--(?:dry-run|self-test|stats|check-llm)\b"

ASK_CMDS = [
    (re.compile(r"(?i)(?:^|[\s/\\])migrate\.js\b"),
     "migrate.js runs deleteMany({}) on the Quizzo collection and re-seeds it, against whatever "
     "MONGODB_URI points at. Confirm the target database and that this is meant."),
    (re.compile(r"(?i)worldcup-migration\.js(?!.*--dry-run)"),
     "worldcup-migration.js writes to the live sports collection unless --dry-run is passed. "
     "Preview with --dry-run first and get Louie's yes."),
    (re.compile(r"(?i)LLM_PROVIDER\s*=\s*[\"']?anthropic|ANTHROPIC_API_KEY"),
     "This routes the pipeline through the Anthropic API, which costs tokens. Louie wants the "
     "local Ollama default unless he explicitly opts in."),
    (re.compile(r"(?i)(firebase(-tools)?(@\S+)?\s+deploy|npx(\.cmd)?\s+firebase-tools(@\S+)?\s+deploy"
                r"|\brailway\s+(up|deploy|redeploy))"),
     "This deploys to the live site. Run mappy-deploy-reviewer, show what changes, and get "
     "Louie's yes first."),
    (re.compile(r"\bgit\s+push\b[^\n;|&]*\b(main|master)\b"),
     "A push to main deploys Firebase Hosting and Railway. Confirm this is meant to go live."),
    (re.compile(r"(?i)\b(cat|type|more|gc|Get-Content|head|tail|Select-String|findstr|grep|rg)\b[^\n;|&]*("
                + ENV_FILE + r"|serviceAccountKey)"),
     "This would print a credential file into the transcript. Check variable names only, "
     "never values, and never read these files back."),
    (re.compile(r"(?i)\b(deleteMany|dropDatabase|dropCollection|\.drop\(\))"),
     "Destructive Mongo operation. Show the exact collection and filter, preview the count "
     "first, and get Louie's yes."),
]


def pipeline_write_without_safe_flag(cmd):
    """Pipeline scripts write to live Mongo unless a read-only/preview flag is present."""
    if not re.search(PIPELINE, cmd, re.I):
        return False
    return not re.search(SAFE_FLAGS, cmd, re.I)


def emit(decision, reason):
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": decision,
        "permissionDecisionReason": reason,
    }}))
    sys.exit(0)


def main():
    data = json.load(sys.stdin)
    tool = data.get("tool_name", "")
    ti = data.get("tool_input", {}) or {}

    if tool in ("Edit", "Write", "MultiEdit"):
        path = str(ti.get("file_path", ""))
        if path.lower().endswith((".md", ".txt")):
            return
        chunks = [ti.get("content", ""), ti.get("new_string", "")]
        chunks += [e.get("new_string", "") for e in ti.get("edits", []) or []]
        for text in chunks:
            for line in str(text).splitlines():
                if FIREBASE_WEB_KEY.search(line):
                    continue
                if any(h in line for h in ALLOW_HINTS):
                    continue
                if any(p.search(line) for p in SECRET_PATTERNS):
                    emit("deny", f"Looks like a hardcoded credential in {path}. Secrets go in a "
                                 "git-ignored .env (or Railway variables) and are read from "
                                 "process.env / os.environ, never written into code.")
        return

    if tool in ("Bash", "PowerShell"):
        cmd = str(ti.get("command", ""))
        for pat, why in DENY_CMDS:
            if pat.search(cmd):
                emit("deny", why)
        if pipeline_write_without_safe_flag(cmd):
            emit("ask", "This pipeline script writes to the live mappy_hour database the map reads. "
                        "Run it with --dry-run first (or --self-test / --stats) and get Louie's yes "
                        "before a real write.")
        for pat, why in ASK_CMDS:
            if pat.search(cmd):
                emit("ask", why)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit(0)
