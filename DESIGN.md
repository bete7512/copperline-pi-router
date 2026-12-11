# Design

The plugin registers one virtual model, `copperline/router`. Pi 1.8.0 calls its `route()` before
**every** LLM request (`plugin/index.ts`). Each call goes through the same steps:

1. **Signals** (`src/signals.ts`): failed commands, test runs (with failed/passed counts), edits per
   file, calls without progress and call latency, read from Pi's tool events. Only events after the
   last switch count, so one piece of evidence cannot fire twice.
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

A sub-task's answer comes back as one tool result (ST1) or one message before the first call (ST0).
That is the only text the plugin adds to the conversation, and it is appended, never put in front, so
the cached prefix stays valid.

## The switch-cost model (`src/estimator.ts`)

The model's inputs are the prompt size `P`, the expected output `O` and, for each model, the time of
its last call and the tokens it cached. A model's cache is **warm** when its last call was less than
`cache_ttl_s` ago (300 s for Claude, `prices.yaml`) and no compaction has happened since.

- **stay** = `cached x cache_read + (P - cached) x cache_write + O x output`, at the current model's prices.
- **switch** = the same formula at the target model's prices. The target is usually cold, so `cached = 0` and the whole prefix is written at `cache_write`.
- `extra = switch - stay`. One later warm call on each model costs `P x cache_read + growth x cache_write + O x output`, and `saving` is the difference between them.
- **payback** = `ceil(extra / saving)` later calls, or never.

Example from the brief: a 60k prefix, staying warm vs switching to a model at 1/5 of the price:
stay = 60k x 0.05 = 3,000 units, switch = 60k x 0.25 = 15,000 units (test 1 in `plugin/test/`).
A step **down** on a warm cache is blocked unless it pays back within 5 calls (N1). The same step
down is allowed once the cache has gone cold anyway (T1). A step **up** is never blocked for cost
reasons below the task ceiling (C1). Haiku's prices go up 5x above 100k prompt tokens, and the
estimator uses the right tier.

`P` is estimated before the call: for the first call, the characters of the request JSON divided by
2.5; after that, the last reported prompt plus the new characters divided by 3.0, plus 50. Both ratios
were measured on our first runs. `O` and `growth` are running averages, updated after every call.
Each record stores the estimate next to the reported usage, as `estimate_error_usd` and
`estimate_error_prompt_tokens`.

## What a switch loses

- **Per-call switch (same provider):** the new model's prompt cache. The whole prefix is billed at
  `cache_write` once. The old model's cache stays warm for 300 s, so switching back soon is cheap.
  This is measured in `runs/probe/route.session.jsonl`: Haiku went from 2,333 tokens written to 2,333
  read when the router returned to it. Nothing in the conversation is dropped.
- **Sub-task (another provider):** everything except the spec. The helper never sees the history,
  tool outputs or the parent's reasoning. That is why sub-tasks get a written spec and why the parent
  gets only short findings back.

## Compaction

Pi compacts when the context reaches the window minus 16,384 tokens. All pool models have a 1M-token
window, so this is rare on SWE-rebench tasks. On `session_compact` the plugin treats compaction as a
**cache reset**: every model is marked cold (`resetAll`) and a `compaction` record is written. The
next stay and switch estimates therefore both pay a full cache write, and the cost of a switch drops
to the price difference alone. Router state (switch count, last switch, floor) is kept on the session
branch by Pi, so it survives compaction.

## Does a model change take effect at the next LLM call?

Yes, in both ways a model can change. `scripts/next_call_probe.sh` runs a probe extension
(`plugin/test/next-call-probe.ts`) on a 4-call task and reads the model that answered each call from
the session log (`runs/probe/`):

| Probe | Calls 1-4 answered by |
|---|---|
| `route()` alternates every request, including continuations within one turn | Haiku, Sonnet, Haiku, Sonnet |
| `pi.setModel(Sonnet)` after the first tool call | Haiku, Sonnet, Sonnet, Sonnet |

The `setmodel` probe's first Sonnet call **read** 2,220 cached tokens. That cache was written by the
`route` probe, which ran as a separate process minutes earlier. The provider's cache is shared by
every session that sends the same prefix, while the plugin's tracker sees only its own session, so
it can overestimate the cost of a switch. This is listed in `KNOWN_GAPS.md`.
