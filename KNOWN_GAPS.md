# Known gaps

Every limit we know of, with the evidence for it. Gaps that apply to the held-out results are in the
"Evidence and results" section.

## Evidence and results

- **Small sample.** There are 5 held-out tasks and 1 trial per task per configuration. A difference of
  one task is 20 points of pass rate, and there is no estimate of run-to-run variance. Best could fail
  where A passes on up to 45% of tasks and these runs could still miss it (`RESULTS.md`).
- **Best gets more than routing.** Best also runs the start-of-task scout (ST0), and its agent has the
  `subtask` tool. A and B have neither, so a difference between Best and A is not caused by model
  choice alone. Best made 41 main-agent calls and A made 78, and we never ran the router without the
  helper on the held-out tasks, so we cannot say how much each part saved.
- **Best lost to B on cost.** B passed the same tasks for $0.0601 against $0.2657. These runs do not show
  that the router is worth using over Haiku alone.
- **Wall-clock times are rough.** B ran the night before A and Best, while other work was running on the same
  computer. B's copier run hit the 3,000 s agent limit and still passed.
- **A was started twice.** The first attempt was stopped during its first task when the computer ran low on
  memory. It is not in `runs/`. A was rerun from the start on all five tasks.
- **Sub-task cost: list price vs what was paid.** Gemini runs on Google's free tier, so it cost $0. RESULTS.md
  shows both. Receipts and the cost ceiling (C1) use list prices, so a receipt reads higher than the bill.
- **Gemini is cheaper only while it is free.** At list price it costs more per token than Haiku, and the five
  helpers' Gemini calls come to $0.0752. On a paid key, Haiku would be the cheaper helper.
- **The free tier is unreliable.** Gemini failed on 3 of 5 held-out tasks (one 429, two 503) and Haiku took over.
  In tuning it hit a limit of 20 requests a day (3.8 Flash) and 250,000 input tokens a minute (3.5 Flash-Lite).
- **Free-tier data use.** Google may use free-tier prompts to improve its models. That is acceptable
  for public SWE-rebench code but not for Copperline's private code: production would need a paid
  key or Haiku as the sub-task model.
- **The "pinned" cost on the receipt is an estimate.** `estimated_cost_if_pinned_usd` replays the
  same calls on the pinned model with our price model. It is not a real run and leaves out
  sub-tasks. RESULTS.md compares against real A runs instead.
- **Outcomes are added afterwards.** A decision record's `outcome` (the task's reward) is filled in by
  `scripts/collect.py` after the run, because the plugin cannot know the test result.

## Switch economics

- **The cache tracker sees only its own session.** Anthropic's prompt cache is shared by every
  session that sends the same prefix. In `runs/probe/setmodel.session.jsonl` the first Sonnet call
  read 2,220 cached tokens that a separate process had written. In `runs/probe/route-command.txt`,
  call #0 was estimated at $0.000534 but actually cost $0.000114. The plugin therefore overestimates
  the cost of the first call and of switches whenever another session has just warmed the same
  prefix, for example in parallel runs on one repository.
- **A switch drops the old model's thinking, and the estimator ignores it.** At the one held-out switch it
  expected 31,157 prompt tokens and the provider reported 27,681.
- **Later calls are under-estimated by 18%** ($0.1257 against $0.1541 over 35 held-out calls). `estimatePrompt()`
  leaves out the model's own last reply. Adding it would cut the median prompt error from 345 tokens to 51.
- **One held-out switch is the whole sample** for switch economics. N1, T1, N2, N3, C1 and D1 did not act in
  the held-out runs. N2 and D1 acted in tuning. N1, T1, N3 and C1 are shown only by unit tests.
- **`min_cacheable_tokens: 1024` is assumed, not measured.** Our smallest measured cached prompt was
  2,304 tokens.
- **The prompt-size estimate uses fixed ratios** (2.5 characters per token on the first call, 3.0
  afterwards), measured on a few tuning runs. Per-call errors are in `estimate_error_prompt_tokens`.
- **Gemini's cache is not modelled.** Its `cache_ttl_s` is 0, so it is treated as always cold, yet the helpers
  did read from cache (154,617 tokens on hermes-webui). Costs are right because they use reported usage.
  Only estimates would be affected, and sub-tasks are not estimated in advance.

## Policy and engines

- **Floors have two holes.** Compaction summaries go to the cheapest model even when a floor applies: in
  `decide()`, X1 returns before F1. Helpers ignore the main session's floor: `runSubtask()` checks only the
  helper's own spec. So a helper can read files in `payments/` on Gemini or Haiku. Neither happened in our
  runs. Both must be fixed before use on sensitive code.
- **Effort is not routed.** The brief asks the plugin to choose a model and a reasoning effort. Ours leaves
  Pi's thinking level alone (E1), and the engines always answer `effort: "default"`.
- **Limits are per session, not per job.** Signals, the cost ceiling and the switch count do not restart when an
  engineer starts a second job in the same Pi session, and the helper runs only for the first one.
- **The helper's limits are only requests.** It is asked to use at most 6 tool calls, but one made 17 LLM calls
  (hermes-webui). The `subtask` tool's description also says it can run tests, which it cannot: it is read-only.
- **S1 mistakes harmless commands for failures.** It counts every non-zero exit code, including a `grep` with
  no match. This caused the only held-out switch (`FAILURES.md`, failure 1). The fix would be to ignore
  search commands that find nothing. We did not change the policy after seeing held-out results.
- **A task that starts on Sonnet tends to stay there.** The rules engine asks for a cheaper model only after
  tests pass, so four tasks stayed on Sonnet although moving to Haiku would have paid back at once.
- **The LLM engine has not run on held-out tasks.** All held-out and tuning runs use the `rules`
  engine. The `llm` engine has run live only once: a swap check with one policy line changed
  (`runs/probe/engine-llm.txt`).
- **The LLM engine replaces Jev.** Pi's `jev-router` example needs TypeSafe credentials, which we do
  not have. Our `llm` engine asks Haiku 5.5 instead.
- **Floors have not fired in a real run.** No Best run touched a `payments/`, `auth/`, `billing/` or `security/`
  folder (`floor_tier` is 0 in every record), so F1 is shown only by unit tests (`plugin/test/`). Floors match
  paths named in the task text, tool arguments or a sub-task spec. Work on a sensitive file that
  never appears in those is not floored.
- **Test detection reads pytest- and unittest-style summaries** (`N failed`, `N passed`, `OK`,
  `FAILED`). Other test runners may not trigger S2 or D1.
- **The policy changed after tuning.** Version 1.0.0 became 1.1.0 after the tuning runs. The reasons
  are in POLICY.md under "Changes", and the evidence for each version is kept in
  `runs/tuning/policy-*`. Every held-out run used 1.1.0, committed before the first held-out run.
- **Some rules have only unit tests behind them.** S3, S4, E_DOWN, L1, R1 and X1 never decided a call in any run.
  The agent never used the `subtask` tool, so ST1 has neither a run nor a test. The tests for S1, S3, E_UP,
  E_DOWN, L1 and N3 were added after the held-out runs, without changing the plugin.
- **Version numbers.** `PLUGIN_VERSION` in `plugin/index.ts` (the code) is 1.0.0, while the policy
  is 1.1.0. They are versioned separately.
- **Compaction has not happened in a real run.** The cache reset is shown only by a unit test.

## Explanation

- **The on-screen receipt leaves out the model mix.** It shows calls, cost, cache hit rate, switches and the
  labelled estimate. The mix is in the saved file (`receipt-*.json`, `model_mix`).
- **`/route` remembers only the current process.** It lists decisions kept in memory. After
  `pi --continue` in a new process it says "No routing decisions yet", even though the decision
  records are on disk (seen while testing, 2026-12-11).
- **The receipt and `/route` were tried live only in RPC mode** (`runs/probe/route-command.txt`), not
  in Pi's full terminal interface.

## Setup

- **PREDICTIONS.md was written before it was committed here.** Its text gives the interim deadline (9 December).
  This repository's commit is from 11 December, 21:09 UTC, still before the first held-out run (21:31 UTC).
- **Gemini 3.8 Flash was dropped** after it ran out of quota (20 requests a day). The sub-task model is
  now Gemini 3.5 Flash-Lite, a weaker model.
- **OpenAI models are not in the pool** (no credits on the OpenRouter key). The pool has two
  providers, Anthropic and Google, with Google used only for sub-tasks.
