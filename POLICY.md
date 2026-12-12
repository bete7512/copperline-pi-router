# Routing policy (version 1.1.0)

This is the plain-words version of [`policy/policy.yaml`](policy/policy.yaml). The router follows that file. Each rule has a short id (for example `S2`), and the same id appears in the code ([`plugin/src/decide.ts`](plugin/src/decide.ts)) and in every decision record (`rule` field in `traces/`). Prices are in [`policy/prices.yaml`](policy/prices.yaml).

## Who decides

- An **engine** gives advice: "use tier 2, confidence 0.7". The default engine (`rules`) uses no AI. A second engine (`llm`) asks a cheap model. The engine is chosen by one line (`engine:`) and changing it does not change any rule below.
- The **policy** decides, using the rules on this page. Engine advice is used only when its confidence is at least **0.6**.
- **Floors are applied last.** Nothing an engine says, and nothing written in a task, can put the main agent's work below its floor. Two kinds of side work are not covered yet: see "Minimum tiers" below.

## Models we may use

| Tier | Model | Price per 1M tokens (input / output) | Used for |
|---|---|---|---|
| 1 | Claude Haiku 5.5 | $0.10 / $0.50 | cheapest: routine steps |
| 2 | Claude Sonnet 5.5 | $2 / $10 | default start |
| 3 | Claude Opus 5.5 | $4 / $20 | hardest steps; also the "routing off" model |
| sub-tasks | Gemini 3.5 Flash-Lite (Google, free tier) | list $0.30 / $2.50, paid $0 | helper jobs in a fresh context |

If Gemini fails, is rate-limited or takes longer than 2 minutes, sub-tasks use Haiku instead. A helper is asked to use at most 6 tool calls. Helpers can only read and search files (`read`, `grep`, `find`, `ls`): they cannot run commands or change anything.

## Limits

A "task" here means one Pi session: limits and counts do not restart if an engineer begins a second job in the same session.

- **Cost ceiling: $3.00 per task.** Once a task has spent this much (at list prices), the router never moves it to a stronger model (rule **C1**).
- **Latency target: 40 seconds per call** (median of the last 5 calls). Slower than that counts as a reason to step down (rule **L1**).

## Minimum tiers for sensitive work (floors, rule F1)

A floor applies as soon as the task text or any file the agent reads, edits or runs a command on is under one of these folders. It stays for the rest of the task.

| Folder | Minimum tier |
|---|---|
| `payments/` | 3 (Opus) |
| `auth/` | 3 (Opus) |
| `billing/` | 3 (Opus) |
| `security/` | 2 (Sonnet) |

**Not covered yet:** compaction summaries go to the cheapest model even when a floor applies (X1), and a helper follows a floor only if its own spec names a protected folder. A helper can therefore read protected files on a cheap model. Both must be fixed before this is used on payments code.

If the policy file is missing a floor value, or a field was renamed, **the router refuses to start**. It never guesses a default.

## The first call

- **START_engine**: if the engine is confident, start on the tier it suggests.
- **START_default**: otherwise start on **tier 2**.
- The floor still applies.

## When to step up one tier

| Rule | Plain words |
|---|---|
| **S1** | 3 shell commands ended with an error code within the last 6 calls. This includes harmless ones, such as a search that finds nothing |
| **S2** | after an edit, two test runs failed **without progress**: more failures than the lowest number seen so far, and no improvement on the run before. Failures that were in the repository from the start never count |
| **S3** | the same file was edited 4 times |
| **S4** | 15 calls in a row without a successful edit or a passing test run |
| **E_UP** | the engine confidently asks for a stronger model |

Signals count only what happened **since the last switch**, so old failures do not cause a second step-up.

## When to step down one tier

| Rule | Plain words |
|---|---|
| **D1** | tests pass after an edit: the remaining work is usually cheap |
| **L1** | calls are slower than the latency target |
| **E_DOWN** | the engine confidently asks for a cheaper model |

## When not to switch

| Rule | Plain words |
|---|---|
| **N1** | **A cheaper model must pay for itself.** While the current model's cache is warm, staying is cheap: a switch makes the next call rebuild the whole conversation in the new model's cache. Before stepping down, the router prices the next call both ways. If the saving on later calls would not earn back that extra cost within **5 calls**, it stays. |
| **T1** | If the cache is already cold (more than 5 minutes since the last call, or right after a compaction), switching costs nothing extra, so N1 does not apply. |
| **N2** | Wait at least **4 calls** after a switch before switching again. |
| **N3** | At most **4 switches** per task. |
| **C1** | No step-up once the cost ceiling is reached. |

A floor (F1) overrides N2, N3 and C1: sensitive work always moves up to its floor.

## Fixed rules

| Rule | Plain words |
|---|---|
| **R1** | A retry after an error stays on the same model. That model's cache is still warm. |
| **X1** | Summary requests outside the agent's normal work (Pi's compaction summaries) go to the cheapest model. |
| **E1** | The router never changes reasoning effort. Some providers drop the cache when effort changes. |
| **ST0** | At the start of each task, a helper searches the repository before the main agent's first call. The router writes the helper a short spec from the task text: find the files and functions involved, and how the tests are run. The helper's notes are handed to the main agent as one message. |
| **ST1** | When the agent asks for a sub-task, the helper gets a written spec and no conversation history. It runs on the sub-task model, because there is no cache to lose. |
| **ST2** | If the sub-task model fails, the sub-task is retried once on the fallback model. |
| **STAY** | Nothing fired: keep the current model. |

## Seeing and stopping it

- Every decision is written as one line in the trace, with the rule id and the cost of staying vs switching.
- `/route` explains the last five decisions in plain words.
- At the end of each task a receipt shows the cost, the cache hit rate and an **estimate** of what the same calls would have cost on Opus alone. The saved receipt file also lists the model mix.
- `/route off` (or `COPPERLINE_ROUTING=off`) turns routing off: Pi is pinned to Opus 5.5. `/route on` turns it back on.

## Changing this policy

Edit `policy/policy.yaml`, raise `version`, run `make test`, and check the change against past traces before using it.

## Changes

| Version | Change | Evidence |
|---|---|---|
| 1.1.0 | S2 counts only failing test runs above the lowest failure count seen, with no progress. Sub-task model Gemini 3.8 Flash replaced by 3.5 Flash-Lite (free tier: 20 requests a day for 3.8 Flash, used up by one tuning scout, `traces/tuning/policy-1.1.0-draft/`; 429 after 8.5 minutes of retries); 2-minute limit before the fallback. Added ST0 (the start-of-task helper). Helpers are read-only. | Tuning run `traces/tuning/policy-1.0.0/macbre__sql-metadata-553.jsonl`: two failures that were already in the repository triggered S2 on the last call. That call cost $0.040 of the task's $0.045. In tuning the agent never asked for a sub-task, so level-2 routing had no evidence. |
| 1.0.0 | First version. | — |

After the held-out runs, the wording of this page was corrected to state the two floor exceptions, what S1 counts, where the model mix appears and what "task" means. No rule, value or code changed, so the version is still 1.1.0.
