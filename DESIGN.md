# Design

The plugin registers one virtual model, `copperline/router`. Pi 1.8.0 calls its `route()` before
**every** LLM request (`plugin/index.ts`). Each call goes through the same steps:

1. **Signals** (`src/signals.ts`): failed commands, test runs (with failed/passed counts), edits per
   file, calls without progress and latency, from Pi's tool events since the last switch.
2. **Engine advice** (`src/engines/`): a tier, a confidence and a reason.
3. **Policy** (`src/decide.ts`, rules in `POLICY.md`): triggers, then guards, then the floor **last**.
4. **Record**: one JSONL line with the engine's input and output, the rule, the estimates and, once the
   call returns, the reported usage.

## Engines and their shared interface

`src/engines/types.ts`: `suggest({features, currentTier, maxTier, taskExcerpt}) -> {tier, effort,
confidence, reason, costUsd}`. Two engines implement it:

- `rules` (no LLM): sizes the task at call 0 (length, files named, traceback), then scores struggle.
- `llm`: asks Haiku 5.5 for `{tier, confidence, reason}` at call 0 and every 6 calls, and logs the cost.

`policy.yaml: engine` picks one, and no other line of the policy changes. An engine only **advises**.
Advice below `engine_min_confidence` (0.6) is ignored. Any other answer still passes through the guards
and then the floor (F1), so an engine cannot pick a model outside `allowed_models` or go below a floor.

## Levels of routing and the context each one receives

| Level | Where | Context the model gets |
|---|---|---|
| Per call | `route()` picks Haiku, Sonnet or Opus | The whole conversation. `route()` returns a model and never edits messages. |
| Sub-task | The start-of-task helper (ST0) and the `subtask` tool (ST1): `runSubtask()` in `index.ts`, `src/subtask.ts` | A new `pi --print` process with **only a written spec**. Read-only tools. Gemini 3.5 Flash-Lite, then Haiku. |

Effort is not routed: Pi's thinking level passes through (E1).

**The spec** has four fields, because the helper cannot see the conversation: `goal` (what to find out),
`known` (the issue text, so it is not rediscovered), `files` (where to start) and `done_when` (when to
stop).

**What the plugin adds to Pi's context:** the `subtask` tool in the tool list, fixed for the whole session
so the cached prefix does not change, and the helper's answer, as one message before the first call
(ST0) or one tool result (ST1). It never edits or removes messages, and never touches the system prompt.

## The switch-cost model (`src/estimator.ts`)

Inputs: the prompt size `P`, the expected output `O` and, for each model, the time of its last call and
the tokens it cached. `route()` prices both sides before it returns a different model. A model's cache is
**warm** when its last call was less than `cache_ttl_s` ago (300 s for Claude, `prices.yaml`) and no
compaction has happened since.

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

A cold call on Haiku costs less than one more warm call on Sonnet or Opus, so N1 matters only for Opus to
Sonnet: it blocks the step unless it pays back within 5 calls. **When the cache is already cold**, after
an idle gap or a compaction, `decide()` skips N1 and lets the step down through (T1). Sub-tasks always
start cold, so `runSubtask()` uses the cheap sub-task model at once. A step up never saves money.

`P` is the last reported prompt plus the new characters / 3.0 + 50 (first call: request characters / 2.5).
`O` and `growth` are running averages. **Estimates against reported usage, held-out runs** (details in
`RESULTS.md`): the one switch $0.0838 against $0.0769; later calls $0.1257 against $0.1541, because `P`
leaves out the model's own last reply; first calls $0.0571 against $0.0280, because another session had
already cached the prefix.

## What a switch loses

- **Per-call switch:**
  - *The cache.* The new model writes the whole prefix once. The old model's cache stays warm for 300 s
    (`runs/probe/route.session.jsonl`: Haiku read its 2,333 tokens again on return).
  - *The old model's thinking.* Pi's `transform-messages.js` removes it. At the held-out switch
    (hermes-webui, call 19) the prompt came in 4,639 tokens short, and Haiku had produced 4,589.
  - *Provider-specific formatting.* Pi also strips thought signatures from tool calls and rewrites tool-call
    ids where the new provider needs it. Text, tool calls and tool results are kept.
- **Sub-task:** everything except the spec. The parent gets only short findings back.

## Compaction

Pi compacts when the context reaches the window minus 16,384 tokens. All pool models have a 1M-token
window and no run reached it, so this path is shown only by a unit test. The plugin treats compaction
as a **cache reset**: on `session_compact` every model is marked cold (`resetAll`) and a `compaction`
record is written. The next stay and switch estimates then both pay a full cache write, so N1 no longer
blocks a step down (T1). Pi keeps the router state (switch count, last switch, floor) on the session
branch, so it survives compaction.

## Does a model change take effect at the next LLM call?

Yes. `scripts/next_call_probe.sh` runs a probe extension (`plugin/test/next-call-probe.ts`) on a 4-call
task and reads which model answered each call from the session log (`runs/probe/`):

| Probe | Calls 1-4 answered by |
|---|---|
| `route()` alternates every request, including continuations within one turn | Haiku, Sonnet, Haiku, Sonnet |
| `pi.setModel(Sonnet)` after the first tool call | Haiku, Sonnet, Sonnet, Sonnet |

