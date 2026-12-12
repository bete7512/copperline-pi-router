# Design

The plugin registers one virtual model, `copperline/router`. Pi 1.8.0 calls its `route()` before
**every** LLM request (`plugin/index.ts`). Each call goes through the same steps:

1. **Signals** (`src/signals.ts`): failed commands, test runs (with failed/passed counts), edits per
   file, calls without progress and latency, from Pi's tool events since the last switch.
2. **Engine advice** (`src/engines/`): a tier, a confidence and a reason.
3. **Policy** (`src/decide.ts`, rules in `POLICY.md`): triggers, then guards, then the floor **last**.
4. **Record**: one JSONL decision record with the engine's input and output, the rule, the stay and
   switch estimates and, once the call returns, the usage the provider reported.

## Engines and their shared interface

`src/engines/types.ts`: `suggest({features, currentTier, maxTier, taskExcerpt}) -> {tier, effort,
confidence, reason, costUsd}`. Two engines implement it:

- `rules` (no LLM): sizes the task at call 0 (length, files named, traceback), then scores struggle.
- `llm`: asks Haiku 5.5 for `{tier, confidence, reason}` at call 0 and every 6 calls, and logs the cost.

`policy.yaml: engine` picks one, and no other line of the policy changes. An engine only **advises**.
Advice below `engine_min_confidence` (0.6) is ignored, and any answer passes through the guards and
the floor (F1) after it. An engine cannot pick a model outside `allowed_models`, cannot go below a
floor, and cannot bypass the cost ceiling or the no-switch rules.

## Levels of routing and the context each one receives

| Level | Where | Context the model gets |
|---|---|---|
| Per call | `route()` picks Haiku, Sonnet or Opus | The whole conversation, **unchanged**. The plugin never rewrites a request: it only chooses the model. |
| Sub-task | `subtask` tool (ST1) and the start-of-task scout (ST0), `src/subtask.ts` | A new `pi --print` process with **only a written spec** (goal, what is known, files, when it is done). No history. Tools `read, grep, find, ls` only. Gemini 3.5 Flash-Lite, falling back to Haiku. |
| Effort | E1 | Pi's thinking level passes through unchanged. Switching model is the only lever, so each switch is priced. |

A sub-task's answer comes back as one tool result (ST1) or one message before the first call (ST0). The
plugin adds nothing else to the conversation, and never in front of it, so the cached prefix stays valid.

## The switch-cost model (`src/estimator.ts`)

The model's inputs are the prompt size `P`, the expected output `O` and, for each model, the time of
its last call and the tokens it cached. A model's cache is **warm** when its last call was less than
`cache_ttl_s` ago (300 s for Claude, `prices.yaml`) and no compaction has happened since.

- **stay** = `cached x cache_read + (P - cached) x cache_write + O x output`, at the current model's prices.
- **switch** = the same formula at the target model's prices. The target is usually cold, so `cached = 0` and the whole prefix is written at `cache_write`.
- `extra = switch - stay`. One later warm call on each model costs `P x cache_read + growth x cache_write + O x output`, and `saving` is the difference between them.
- **payback** = `ceil(extra / saving)` later calls, or never.

**When a switch pays**, from this code with a warm cache, 400 output and 1,500 new tokens per call:

| Switch | 5k prompt | 15k | 30k | 60k |
|---|---|---|---|---|
| Opus to Sonnet: calls to pay back | 1 | 3 | 6 | 10 |
| Sonnet or Opus to Haiku | at once | at once | at once | at once |
| Haiku to Sonnet: extra cost, never earned back | $0.016 | $0.041 | $0.078 | $0.153 |

Haiku is so cheap that a cold call on it costs less than one more warm call on Sonnet or Opus. (The
router itself moves one tier at a time.) N1 therefore matters only for Opus to Sonnet, where it blocks the step unless it pays
back within 5 calls. T1 allows it once the cache is cold. A step up never saves money: it buys a
stronger model, limited by the task ceiling (C1). Haiku costs 5x more above 100k prompt tokens, and
the estimator uses the right price.

`P` is estimated before the call: for the first call, the characters of the request JSON divided by
2.5; after that, the last reported prompt plus the new characters divided by 3.0, plus 50. Both ratios
were measured on our first runs. `O` and `growth` are running averages. In the held-out runs the one switch was
estimated at $0.0838 and cost $0.0769. Later calls were under-estimated by 18%, and first calls were
over-estimated, mainly because other sessions had already cached the same prefix (`FAILURES.md`).

## What a switch loses

- **Per-call switch:** two things.
  - *The cache.* The new model starts cold and the whole prefix is written once. The old model's cache
    stays warm for 300 s (`runs/probe/route.session.jsonl`: Haiku read its 2,333 tokens again on return).
  - *The old model's thinking.* Pi removes thinking blocks written by another model
    (`transform-messages.js` in Pi 1.8.0). Messages, tool calls and tool results stay. At the held-out
    switch (hermes-webui, call 19) the prompt fell from 31,084 to 27,681 tokens. The estimator does
    not model this, so it over-estimated that prompt by 3,476 tokens.
- **Sub-task (another provider):** everything except the spec. The helper never sees the history,
  tool outputs or the parent's reasoning. The parent gets only short findings back.

## Compaction

Pi compacts when the context reaches the window minus 16,384 tokens. All pool models have a 1M-token
window and no run reached it, so this path is shown only by a unit test. The plugin treats compaction
as a **cache reset**: on `session_compact` every model is marked cold (`resetAll`) and a `compaction`
record is written. The next stay and switch estimates then both pay a full cache write, so N1 no longer
blocks a step down (T1). Pi keeps the router state (switch count, last switch, floor) on the session
branch, so it survives compaction.

## Does a model change take effect at the next LLM call?

Yes, in both ways a model can change. `scripts/next_call_probe.sh` runs a probe extension
(`plugin/test/next-call-probe.ts`) on a 4-call task and reads the model that answered each call from
the session log (`runs/probe/`):

| Probe | Calls 1-4 answered by |
|---|---|
| `route()` alternates every request, including continuations within one turn | Haiku, Sonnet, Haiku, Sonnet |
| `pi.setModel(Sonnet)` after the first tool call | Haiku, Sonnet, Sonnet, Sonnet |

The first Sonnet call in the `setmodel` probe read 2,220 tokens that the `route` probe, a separate
process, had cached. The plugin tracks only its own session, so it can over-estimate a switch.
