# Claims

Confidence is the probability that the claim is true as worded. Claims about results cover only the five
held-out tasks, run once each.

| # | Claim | Confidence | Evidence |
|---|---|---|---|
| 1 | On the held-out tasks, A, B and Best each passed 2 of 5, and they were the same 2. | 0.99 | `RESULTS.md`, `runs/*/*/result.json` |
| 2 | Best cost 81% less than A on these tasks at prices paid, and 76% less at list price. | 0.97 | `RESULTS.md`; `scripts/results.py` |
| 3 | B cost 77% less than Best on these tasks, with the same passes. | 0.97 | `RESULTS.md` |
| 4 | A model change takes effect at the next LLM call in Pi 1.8.0. | 0.97 | `runs/probe/*.session.jsonl`; hermes-webui trace, calls 18 and 19 |
| 5 | An engine's answer cannot take a main-agent call below a floor. Compaction summaries and helpers are exceptions (`KNOWN_GAPS.md`). | 0.95 | `plugin/src/decide.ts`; unit tests. Not seen in a real run. |
| 6 | The policy loader refuses to start if a floor is missing or renamed. | 0.97 | `plugin/src/load.ts`; three unit tests |
| 7 | The two engines swap by changing one policy line. | 0.95 | `runs/probe/engine-llm.txt` and its decision records |
| 8 | The one held-out switch was priced within 10%: estimated $0.0838, reported $0.0769. | 0.97 | `RESULTS.md`; hermes-webui trace, call 19 |
| 9 | That switch was a false alarm. | 0.90 | Session log of the same run: the three failed commands |
| 10 | In our runs, separate Pi sessions on the same key read each other's Anthropic prompt cache. | 0.95 | `runs/probe/setmodel.session.jsonl`; call 0 of the fusesoc, pyinfra and ytmusicapi traces each read 2,537 cached tokens |
| 11 | Pi drops the old model's thinking from the prompt when the model changes. | 0.95 | Pi 1.8.0 `transform-messages.js`; hermes-webui trace: the prompt came in 4,639 tokens short at the switch, and Haiku had produced 4,589 thinking tokens |
| 12 | Cheaper models, and not only shorter sessions, account for part of Best's saving over A. | 0.85 | Receipts: Best's own calls priced on Opus come to $0.8044, against $0.2657 paid. This is an estimate, not a run. |

**Weakest claim: 12.** It assumes Opus would have made the same calls with the same token counts, and no
run tested that.

## What we do not claim

- That any configuration is as accurate as another, or more so. Best could fail where A passes on up to
  45% of tasks and still show no loss in five (95% limit, `RESULTS.md`).
- That these savings would hold on Copperline's code.
- That the start-of-task helper helped. We never ran the router without it on the held-out tasks.
