# Mega swarm export: run order for the main computer

Updated 2026-12-24. Steps 1 to 5 write nothing to Mongo and call no hosted model.

At its core: **Ollama does not learn between runs. What moves is the files around it** (prompt, rules,
cached answers, your corrections). A bigger model simply re-reads the same bars and is scored the same way.

All commands are PowerShell, run from the repo's `Happy Hour` folder.

## 1. One-time setup

Pull the repo. Copy these two files over by hand from the laptop's `Happy Hour/bakeoff/` (git ignores them,
and re-drawing the sample would break the link to your labels):

- `sample.jsonl`
- `sample_meta.json`

Install Ollama from https://ollama.com, then:

```powershell
python -m pip install -r requirements.txt
```

```powershell
ollama pull llama3.1:8b
```

See what the graphics card can hold, then pull one bigger model. Rough guide by card memory:
8 GB stays at 7B or 8B, 12 to 16 GB fits 14B, 24 GB fits about 32B.

```powershell
nvidia-smi
```

```powershell
ollama pull qwen2.5:14b
```

## 2. Check the setup (every new PowerShell window)

```powershell
$env:PYTHONIOENCODING='utf-8'; $env:OLLAMA_TIMEOUT='1500'; $hh=(Get-Location).Path
```

```powershell
python pass2_extract.py --self-test
```

```powershell
python pass1_llm.py --check-llm
```

## 3. Choose the model on your corrected deals

This is the quickest real comparison: 9 corrected bars, 88 deals. Run the current model first to get the
number to beat on this machine.

```powershell
$env:OLLAMA_MODEL='llama3.1:8b'; python swarm_export\p2_eval2.py $hh "$hh\swarm_export" live
```

```powershell
$env:OLLAMA_MODEL='qwen2.5:14b'; python swarm_export\p2_eval2.py $hh "$hh\swarm_export" live
```

Read the `live+refine` row. Precision is how much of what it listed is right, recall is how much of the
menu it found.

## 4. Bake-off (also scores finding the link and reading days and hours)

`bakeoff.py score` counts only bars saved with "I checked this against the real site". That is 3 today,
too few to decide anything. Grade more first, aiming for 15 to 20 across several kinds of page:

```powershell
python review.py
```

Then add the bigger model to `bakeoff_models.json`:

```json
{ "name": "local-big", "provider": "ollama", "model": "qwen2.5:14b", "price_in": 0, "price_out": 0 }
```

```powershell
python bakeoff.py run --models "local-8b,local-big" --dry-run
```

```powershell
python bakeoff.py run --models "local-8b,local-big"
```

```powershell
python bakeoff.py score
```

The report is `reports/<date>/bakeoff/summary.md`.

## 5. Run the winner over all 90 swarm bars

The `llama3.1:8b` pass is already done (87 of 90), so there is nothing to resume for it. Use a new tag per
model so nothing is overwritten.

```powershell
$env:OLLAMA_MODEL='qwen2.5:14b'; python swarm_export\p2_student.py $hh "$hh\swarm_export" --tag p3.0-big
```

```powershell
python swarm_export\p2_compare.py $hh "$hh\swarm_export" p3.0-big
```

```powershell
python swarm_export\p2_packs.py $hh "$hh\swarm_export" --student p3.0-big
```

```powershell
python review.py --data-dir bakeoff_swarm_rittenhouse --port 8771
```

## 6. Production (writes to the live database)

Only after a model has won. Needs the current `MONGODB_URI` from Railway (the one in `.env` is stale).
Type it at the prompt so it stays out of files and command history:

```powershell
$env:MONGODB_URI = Read-Host 'Mongo URI'
```

Pass 1 finds the link and times and needs the browser once: `python -m playwright install chromium`.
Do one neighborhood, dry run first, read the output, and only then run the same command without
`--dry-run`. Pass 1 goes before pass 2.

```powershell
python pass1_llm.py --neighborhood Rittenhouse --dry-run
```

```powershell
python pass2_extract.py --neighborhood Rittenhouse --dry-run
```

Keep `OLLAMA_MODEL` set to the winner in that window, or change `DEFAULT_OLLAMA_MODEL` in `llm_client.py`.

## Rules that still apply

- Never run `pass1_llm.py` or `pass2_extract.py` without `--dry-run` until you have read a dry run.
- No `LLM_PROVIDER=anthropic`. Local Ollama only.
- A different machine can give slightly different wording from the same model. Compare numbers, not exact text.
- When you finish grading, commit `bakeoff/review.jsonl`, `gold.jsonl` and `lessons.md`.
- Don't run `review.py` and `bakeoff.py label` at the same time: both write `gold.jsonl`.

## What is in this folder

| Path                                                 | What                                                                                                                                                                                                            |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `swarm/`                                           | `inputs.jsonl` (one row per bar: stored page text, section, existing items), `teacher_merged.json` (Claude drafts A, B and the 64 audited bars), `student_p3.0.json` (llama3.1:8b results), `compare_*` |
| `p2cache/`                                         | Raw model answers, one file per bar, so identical runs are instant                                                                                                                                              |
| `p2_student.py`                                    | The Ollama pass. Resumes: finished bars are skipped                                                                                                                                                             |
| `p2_compare.py`                                    | Teacher vs Ollama, grouped into failure patterns                                                                                                                                                                |
| `p2_packs.py`, `p2_pack.py`                      | Build the review packs that open in `review.py`                                                                                                                                                               |
| `p2_eval2.py`                                      | Scores a prompt and model on your corrected bars (`p2_eval.py` is the older version)                                                                                                                          |
| `p2_prepare.py`, `p2_chunks.py`, `p2_merge.py` | Rebuild inputs and teacher answers. Only needed to start over (`p2_prepare.py` reads Mongo once)                                                                                                              |
| `llm_extract_v1..v5.py`                            | Scored prompt versions (`v2_live_backup` is 2.0, `v5` became the live 3.0)                                                                                                                                  |

The live prompt is `../llm_extract.py` (PROMPT_VERSION 3.0).

## Known gaps (none block the runs above)

- 3 bars fail on `llama3.1:8b` (White Dog Cafe twice, MilkBoy): the answer is cut off at the output limit.
- Most bars with no deals were never fetched (menu behind a click or image). `../FETCHER_DESIGN.md`
  is designed, not built. This is the biggest gain left, more than a bigger model.
- Open decisions for you: `../hh_knowledge.md` sections 6 and 8.5.
- The two Urban Village bars are not in the swarm run.
