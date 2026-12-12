# copperline-pi-router

A model-routing plugin for the [Pi coding agent](https://www.npmjs.com/package/@earendil-works/pi-coding-agent),
built for Copperline (fictional client). Before every LLM call it picks which Claude model does the
next piece of work, prices staying against switching before any switch, and writes down why.

| | |
|---|---|
| Pi | `@earendil-works/pi-coding-agent` **1.8.0** (pinned in `Dockerfile` and in every Harbor run) |
| Harbor | **0.28.0** |
| Harbor agent adapter | A and B: Harbor's built-in `pi` adapter. Best: `harbor_ext.copperline_pi:CopperlinePi` (the built-in adapter plus the plugin) |
| Dataset | `swe-rebench/swe-rebench-leaderboard`, held-out ids in `HELDOUT.md` |
| Models | Opus 5.5, Sonnet 5.5, Haiku 5.5 (Anthropic); Gemini 3.5 Flash-Lite (Google, sub-tasks only) |
| Plugin version | 1.0.0 (the code). Policy version: 1.1.0 (`policy/policy.yaml`, written up in `POLICY.md`) |

## Install (one command)

Needs Docker. Put your keys in `.env` first (`cp .env.example .env`, then fill in `ANTHROPIC_API_KEY`
and `GEMINI_API_KEY`).

```bash
make install
```

This builds the Pi 1.8.0 image and registers the plugin with Pi (`.pi/agent/settings.json`). It ends
by printing the `copperline/router` model that Pi now lists. Then `make route` starts Pi with
routing on. In a session:

- `/route` explains the last five routing decisions in plain words.
- `/route off` pins the strongest model and stops routing; `/route on` resumes.
- `COPPERLINE_ROUTING=off` does the same for a whole run.

`make test` runs the 22 unit tests inside the same image.

## Run a configuration through Harbor (one command)

```bash
make harbor                                            # once: Harbor 0.28.0 into ./.venv
scripts/run_config.sh Best HELDOUT.md heldout-Best     # A, B or Best; any file with one task id per line
python3 scripts/collect.py jobs/heldout-Best Best      # copy run files into runs/ and traces/
python3 scripts/results.py                             # the tables in RESULTS.md, from runs/ only
```

`N=1` runs one task at a time (each SWE-rebench task container wants 8 GB of memory).

| Config | What runs |
|---|---|
| A | Pi pinned to `anthropic/claude-opus-5-5` (the strongest model), no plugin |
| B | Pi pinned to `anthropic/claude-haiku-5-5` (the cheapest model), no plugin |
| Best | Pi with this plugin, model `copperline/router` |

The results are in `RESULTS.md`, and the recommendation to Copperline is in `MEMO.md`.

## Where things are

| Path | What |
|---|---|
| `plugin/index.ts` | The Pi extension: the virtual model, hooks, decision records, receipt, `/route`, the `subtask` tool, the start-of-task scout |
| `plugin/src/` | `load.ts` (fail-closed policy loader), `prices.ts`, `estimator.ts` (stay vs switch), `signals.ts`, `decide.ts` (policy rules, floors last), `engines/` (rules and LLM engines, one interface), `subtask.ts`, `trace.ts` |
| `policy/` | `policy.yaml` (the routing policy) and `prices.yaml` (prices with sources) |
| `harbor_ext/copperline_pi.py` | Harbor agent for Best |
| `scripts/` | Run, collect, results and probe scripts |
| `runs/`, `traces/` | Held-out evidence; `runs/tuning/` and `traces/tuning/` hold tuning runs (not held-out) per policy version |
| `runs/probe/` | Evidence that a model change takes effect at the next LLM call |

## Credits: what is forked and what is mine

Everything in this repository was written for this project. Two of Pi's 1.8.0 examples
(`examples/extensions/` in the npm package) were read and their approach reused:

| Source | What was reused | What is mine |
|---|---|---|
| `jev-router.ts` | The approach: a virtual model whose `route()` picks the model per request, with router state kept on the session branch | The whole routing logic: signals, rules, guards, floors, stay/switch pricing, engines, decision records, receipt, `/route` |
| `subagent/` | The approach: a sub-task runs as a separate `pi --print --mode json` process and its `message_end` events are read back | The written-spec format, read-only tools, the start-of-task scout, model choice with fallback, and sub-task records |

No third-party packages are installed. The plugin uses only Node built-ins and the `yaml` and
`typebox` packages that Pi 1.8.0 already ships.
