# Results

Five held-out SWE-rebench tasks (`HELDOUT.md`), one run per task and configuration, through Harbor
0.28.0 with Pi 1.8.0. Best is policy 1.1.0 with the `rules` engine. The tables are the output of
`python3 scripts/results.py`, which reads only `runs/` and `policy/prices.yaml`.

- **A**: Claude Opus 5.5 only. **B**: Claude Haiku 5.5 only. **Best**: Pi with the Copperline router.

| Config | Passed | Cost paid $ | Cost per pass $ | = cached in | + uncached in | + output | Total at list price $ | Cache hit | Median s per call | Median wall s per task | LLM calls | Switches |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A | 2/5 | 1.4100 | 0.7050 | 0.1263 | 0.2659 | 0.3128 | 1.4100 | 0.922 | 3.2 | 98 | 78 | 0 |
| B | 2/5 | 0.0601 | 0.0301 | 0.0069 | 0.0112 | 0.0121 | 0.0601 | 0.885 | 2.9 | 147 | 80 | 0 |
| Best | 2/5 | 0.2657 | 0.1328 | 0.0103 | 0.0756 | 0.0469 | 0.3409 | 0.860 | 3.4 | 57 | 41 | 1 |

Per task: result, cost paid, wall-clock seconds, LLM calls of the main agent.

| Task | A | B | Best |
|---|---|---|---|
| nesquena__hermes-webui-330_interface | fail, $0.3302, 63 s, 15 calls | fail, $0.0210, 147 s, 22 calls | fail, $0.1191, 165 s, 22 calls |
| pyinfra-dev__pyinfra-1679_interface | fail, $0.1874, 98 s, 8 calls | fail, $0.0085, 55 s, 10 calls | fail, $0.0247, 52 s, 4 calls |
| copier-org__copier-2646 | pass, $0.4879, 2065 s, 31 calls | pass, $0.0134, 3000 s, 18 calls (AgentTimeoutError) | pass, $0.0361, 52 s, 5 calls |
| olofk__fusesoc-776_interface | pass, $0.1644, 144 s, 14 calls | pass, $0.0079, 133 s, 17 calls | pass, $0.0274, 57 s, 4 calls |
| sigma67__ytmusicapi-909_interface | fail, $0.2402, 93 s, 10 calls | fail, $0.0093, 496 s, 13 calls | fail, $0.0583, 59 s, 6 calls |

"Cost paid" counts Gemini calls as $0 because they ran on the free tier. "At list price" charges them
at Google's list price. Best's cost includes its start-of-task helper. Cache hit, seconds per call,
LLM calls and switches are for the main agent only; with the helpers included, Best's cache hit rate is
0.756. Split columns may differ from the cost per pass by $0.0001 because of rounding.

## What the numbers say

- **No configuration passed more tasks than another.** All three passed the same two tasks and failed
  the same three.
- **Best cost 81% less than A** ($0.2657 against $1.4100), or 76% less with Gemini at list price.
- **B cost 77% less than Best** ($0.0601 against $0.2657) and passed the same tasks. On these five
  tasks, the cheapest model alone was the best value.

## Where Best did worse than A

- **It broke a test that A and B kept passing.** On `nesquena__hermes-webui-330_interface`, Best fixed 3 of
  the 4 target tests (A fixed 1, B fixed 0) but broke `test_skip_env_unset_leaves_default_false`. All three
  configurations failed the task.
- **Lower cache hit rate**: 0.860 against 0.922 (0.756 with the helpers).
- **Slightly slower calls**: a median of 3.4 s against 3.2 s.
- **Slower on one task**: 165 s against 63 s on `nesquena__hermes-webui-330_interface`.

## How large a drop could we have missed?

A large one. On none of the five tasks did A pass and Best fail. With only five tasks, that could still
happen if Best failed where A passes on as many as **45%** of tasks (one-sided 95% upper limit,
1 - 0.05^(1/5)). These runs cannot show that routing keeps quality.

## Estimates against reported usage

Every Best call was priced before it was sent. These are the 41 main-agent calls in `traces/*.jsonl`
(`estimate` against `usage.usd`).

| Calls | Estimated $ | Reported $ | Why they differ |
|---|---|---|---|
| First call of each task (5) | 0.0571 | 0.0280 | Three tasks read 2,537 tokens that an earlier session had cached. The plugin sees only its own session, so it expected none. |
| The switch (1) | 0.0838 | 0.0769 | Pi dropped Haiku's thinking, so the prompt was smaller than expected (27,681 tokens against 31,157). |
| Later calls (35) | 0.1257 | 0.1541 | The prompt estimate leaves out the model's own last reply. Adding it cuts the median prompt error from 345 tokens to 51. Replies were also longer than the running average. |
| **All (41)** | **0.2666** | **0.2590** | |

The total is within 3%, but only because the errors cancel out. **When a switch pays:** stepping down to Haiku
pays at once; Opus to Sonnet takes 6 calls to pay back at a 30,000-token prompt (`DESIGN.md`); stepping
up never pays in money. The one held-out switch cost $0.0769, against an estimated $0.0006 to stay.

## How to read the saving

Best made 41 main-agent calls and A made 78. Pricing Best's own calls on Opus gives an estimated
$0.8044 (the sum of `estimated_cost_if_pinned_usd` in the five receipts). So a little over half of the
gap to A comes from shorter sessions, and the rest from cheaper models. We cannot say what made the
sessions shorter. The start-of-task helper, the model and chance are all possible, and this
experiment does not separate them.

## Notes on the runs

- B's `copier-org__copier-2646` run hit Harbor's 3,000 s agent limit. Its fix was already in place, so the
  tests passed and it counts as a pass.
- A's first attempt was stopped during its first task when the computer ran low on memory. A was then
  run again from the start on all five tasks, and only that complete run is reported.
- B ran the night before A and Best, while other work was running on the same computer. Compare
  wall-clock times with care: on `copier-org__copier-2646` they mostly measure how often the agent ran a
  very slow test suite.
