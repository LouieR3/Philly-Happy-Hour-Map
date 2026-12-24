# Mega swarm export (2026-12-23)

Everything needed to continue the Ollama part of the swarm on another computer.
Nothing here writes to Mongo or calls a hosted model. The model is local Ollama.

At its core: **Ollama does not learn between runs. What moves is the files around it** (prompt, rules,
cached answers, drafts, scripts). The other machine reads the same bars with the same prompt, so the cache
carries over, and a different or bigger model simply re-reads them and gets scored the same way.

## What is in this folder

| Path | What |
|---|---|
| `swarm/` | `inputs.jsonl` (one row per bar: stored page text, section, existing items), `teacher_merged.json` (Claude drafts A, B and the 64 audited bars), `student_p3.0.json` (Ollama results so far), `compare_*` files if the compare was run |
| `p2cache/` | Raw Ollama answers, one file per bar. Key = prompt version + model + text, so identical runs are instant |
| `p2_student.py` | The Ollama pass. Resumes: finished bars are skipped |
| `p2_compare.py` | Teacher vs Ollama, groups the differences into failure patterns |
| `p2_packs.py`, `p2_pack.py` | Build the review packs that open in `review.py` |
| `p2_eval.py`, `p2_eval2.py` | Score a prompt on your corrected bars (`bakeoff/review.jsonl`). Look for `llm_extract_v*.py` here |
| `p2_prepare.py`, `p2_chunks.py`, `p2_merge.py` | Rebuild inputs, split work for the teacher agents, merge their answers. Only needed to start over |
| `llm_extract_v1..v5.py` | The prompt versions that were scored (`v2_live_backup` is the 2.0 prompt, `v5` became the live 3.0) |

The live prompt is `llm_extract.py` in `Happy Hour/` (PROMPT_VERSION 3.0). It is a normal repo file.

**State at export:** the student pass finished: 87 of 90 bars answered and 3 failed (White Dog Cafe twice and
MilkBoy: the answer was cut off at the output limit, so re-running without a fix will fail again). The two Urban
Village bars are not in the run (the section finder was fixed after it started). `fetch_probe/` holds the
evidence behind `../FETCHER_DESIGN.md`.

## What else the other machine needs

These are in the repo folder but **not committed**, so get them there with a commit and pull, or OneDrive sync:
the edited `hh_deals.py`, `hh_section.py`, `llm_client.py`, `llm_extract.py`, `pass2_extract.py`, `bakeoff.py`,
plus `hh_knowledge.md`, `review.py`, `examples_pass*.jsonl`, and the `bakeoff/` folder (your corrected bars).
Check with `git status` on the other machine: if `hh_deals.py` is not shown as up to date with this one,
the results will not match.

## On the other machine: where to run what

Open a PowerShell terminal (VS Code's terminal is fine). **`ollama pull` works from any folder.** Every
`python` command below runs from the `Happy Hour` folder of the repo, so `cd` there first.

1. Install Ollama from https://ollama.com and make sure it is running (the tray icon, or `ollama serve`).
2. Pull the model, from any folder:

   ```powershell
   ollama pull llama3.1:8b
   ```

3. Install the Python packages once, from `Happy Hour`:

   ```powershell
   python -m pip install requests beautifulsoup4 PyMuPDF pymongo
   ```

4. Check the model answers (from `Happy Hour`):

   ```powershell
   $env:PYTHONIOENCODING='utf-8'
   python pass1_llm.py --check-llm
   ```

5. Continue the student pass. It skips the bars already done and re-uses the cache:

   ```powershell
   $hh = (Get-Location).Path
   $env:OLLAMA_TIMEOUT = '1500'
   python "$hh\swarm_export\p2_student.py" $hh "$hh\swarm_export" --tag p3.0
   ```

6. When it finishes, compare and rebuild the review packs:

   ```powershell
   python "$hh\swarm_export\p2_compare.py" $hh "$hh\swarm_export" p3.0
   python "$hh\swarm_export\p2_packs.py" $hh "$hh\swarm_export" --student p3.0
   ```

7. To try a stronger model on the same bars, set the model and use a NEW tag so nothing is overwritten.
   The cache key includes the model name, so every bar is read again by the new model:

   ```powershell
   $env:OLLAMA_MODEL = 'the-model-name-you-pulled'
   python "$hh\swarm_export\p2_student.py" $hh "$hh\swarm_export" --tag p3.0-bigger
   python "$hh\swarm_export\p2_compare.py" $hh "$hh\swarm_export" p3.0-bigger
   ```

   Then run `p2_eval2.py` against your corrected bars to see whether it beats `llama3.1:8b`
   (precision 69, recall 82 on the six bars that hold their deals).

## Rules that still apply

- Read-only on Mongo. `p2_prepare.py` reads it once to build `inputs.jsonl`; you do not need it to continue.
  The `.env` `MONGODB_URI` is stale, so the real value comes from Railway if you ever do re-run it.
- Never run `pass2_extract.py` without `--dry-run`, and not without Louie's yes.
- No `LLM_PROVIDER=anthropic`. Local Ollama only.
- A different machine can give slightly different wording from the same model. Compare numbers, not exact text.
