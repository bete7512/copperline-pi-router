# Failures

Every failure of the plugin seen in our tuning and held-out runs, then the score for `PREDICTIONS.md`.

## Predictions scored

| Scenario | P | Happened? | Squared error |
|---|---|---|---|
| cold-cache-bill | 0.55 | **No** | 0.3025 |
| eval-night-429s | 0.60 | **No** | 0.3600 |
| floor-goes-missing | 0.10 | **No** | 0.0100 |

**Brier score: 0.224** (the mean; 0 is perfect, and always answering 0.5 scores 0.25).

**cold-cache-bill did not happen.** The event needs 5 calls in a row under 20% cache hits on one model,
caused by a changed prefix. The longest streak was 3 calls (B, `copier-org__copier-2646`, calls 15 to 17), and
the prefix had not changed: each call came about 900 s after the one before, because the agent was
running a 15-minute test command, and the cache lasts 300 s. I gave 0.55 mainly because of Pi's
compaction, but no session came close to the 1M-token window, so it never ran. I had pictured the wrong
cause: on these tasks, slow tests emptied the cache, not rewritten history.

**eval-night-429s did not happen as defined.** Three runs did get a 429 from Gemini (listed below), but the
event requires several Pi processes running at once on one key. We ran one task at a time, and each
429 came from a single helper using up a free-tier quota alone. If a reader counts those 429s as a
yes, the Brier score is 0.158. I score it as no because that is what the prediction says. I expected
concurrent runs; memory limited us to one task at a time, which removed the cause.

**floor-goes-missing did not happen.** No Best session touched a protected folder (`floor_tier` is 0 in every
record), so no protected work could be misrouted. This says little about the floor itself, which
only unit tests have exercised.

**What nobody predicted.** All three scenarios were about the plumbing: caches, rate limits and a missing
setting. The failures that cost money were about judgement. The router misread harmless command errors
as trouble (1), treated old test failures as new (6), and started on a stronger model than the task
needed (3). Signals taken from exit codes and test output are noisy, and I had no scenario for that.

## Failures in the held-out runs

| # | What went wrong | Evidence | Scenario |
|---|---|---|---|
| 1 | **The only switch was a false alarm.** S1 counts any command with a non-zero exit code. The three it counted were an `ls` on a missing file, a `grep` with no match, and a `pkill` that killed its own shell. None meant the agent was stuck. Moving from Haiku to Sonnet cost $0.0769 on that call, against an estimated $0.0006 to stay. | `traces/nesquena__hermes-webui-330_interface.jsonl`, call 19 | none |
| 2 | **The helper's model failed on 3 of 5 tasks**: one 429 (quota) and two 503 (high demand). Haiku finished the job each time, after 20 to 44 s was lost. | `subtask` records for hermes-webui (429), copier and fusesoc (503) | closest to eval-night-429s, but a different cause |
| 3 | **Four of five tasks started on Sonnet when Haiku got the same result.** The engine was not confident (0.5, below 0.6), so START_default chose tier 2, and nothing later moved them down. Those four tasks cost $0.1465 in Best and $0.0391 in B. | call 0 of the other four traces; `RESULTS.md` | none |
| 4 | **Best broke a passing test** on hermes-webui that A and B did not break. | `runs/Best/nesquena__hermes-webui-330_interface/verifier/report.json` | none |
| 5 | **Cost estimates drifted.** First calls were over-estimated ($0.0571 against $0.0280), mainly because another session had already cached the shared prefix. Later calls were under-estimated by 18% ($0.1257 against $0.1541), because the prompt estimate leaves out the model's own last reply. | all five Best runs: `estimate` and `usage` in `traces/*.jsonl` | none |

## Failures in tuning

| # | What went wrong | Evidence | Scenario | Fixed? |
|---|---|---|---|---|
| 6 | S2 stepped up because of two test failures that were already in the repository. That call cost $0.040 of the task's $0.045. | `traces/tuning/policy-1.0.0/macbre__sql-metadata-553.jsonl`; again in `policy-1.1.0-draft/` | none | Yes, in 1.1.0 |
| 7 | Gemini 3.8 Flash ran out of free requests, and Pi's retries held the task for 8.5 minutes (429). | `traces/tuning/policy-1.1.0-draft/macbre__sql-metadata-553.jsonl` | closest to eval-night-429s, but one process | Yes: another model and a 2-minute limit |
| 8 | Gemini 3.5 Flash-Lite hit its tokens-per-minute limit (429), and Haiku took over. | `traces/tuning/policy-1.1.0/macbre__sql-metadata-553.jsonl` | closest to eval-night-429s, but one process | No, see failure 2 |
| 9 | `/route` forgets earlier decisions when a session is resumed in a new process. | Manual test on 2026-12-11, output not saved; the cause is visible in `plugin/index.ts` (`decisions` is kept in memory) | none | No |
