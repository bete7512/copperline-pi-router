#!/usr/bin/env python3
"""Build RESULTS.md's table from runs/ and traces/ only (held-out ids from HELDOUT.md).

  python3 scripts/results.py [--runs runs] [--heldout HELDOUT.md] > RESULTS-table.md

Per configuration:
  passed           tasks with reward 1 / held-out ids
  cost paid        reported usage x policy/prices.yaml for every LLM call, split into cached input
                   (cache reads), uncached input (input + cache writes) and output. Best includes its
                   sub-task calls (from traces) and engine calls; models marked free_tier cost 0
  at list price    the same, with free-tier calls at list price
  cost per pass    cost / tasks passed
  cache hit rate   main agent: cache-read tokens / all prompt tokens
  median latency   main agent, per LLM call: timestamp of the assistant message minus the entry before
  wall-clock       Harbor agent_execution finished - started, per task (Best includes the scout)
  switches         consecutive main-agent messages answered by different models
A missing run is reported as missing, never skipped.
"""
import argparse
import json
import re
import statistics
from datetime import datetime
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
CONFIGS = ["A", "B", "Best"]


def load_prices():
    import importlib.util  # noqa: F401  (stdlib only; tiny YAML subset parser below)
    prices, model = {}, None
    for raw in (REPO / "policy" / "prices.yaml").read_text().splitlines():
        line = raw.split("#", 1)[0].rstrip()
        if not line.strip():
            continue
        indent = len(line) - len(line.lstrip())
        key, _, val = line.strip().partition(":")
        if indent == 2:
            model = key
            prices[model] = {}
            section = prices[model]
        elif indent == 4 and model:
            if val.strip():
                section = prices[model]
                section[key] = float(val) if re.match(r"^-?[\d.]+$", val.strip()) else val.strip()
            else:
                prices[model][key] = {}
                section = prices[model][key]
        elif indent == 6 and model:
            section[key] = float(val)
    return prices


PRICES = load_prices()


def price_set(model, prompt):
    p = PRICES[model]
    if "tier" in p and prompt > p.get("tier_above_tokens", 1e18):
        return p["tier"]
    return p


def parts(model, u):
    p = price_set(model, u["input"] + u["cacheRead"] + u["cacheWrite"])
    return (
        u["cacheRead"] * p["cache_read"] / 1e6,
        (u["input"] * p["input"] + u["cacheWrite"] * p["cache_write"]) / 1e6,
        u["output"] * p["output"] / 1e6,
    )


def ts(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def heldout_ids(path):
    ids = []
    for line in Path(path).read_text().splitlines():
        for m in re.finditer(r"\b([A-Za-z0-9_.-]+__[A-Za-z0-9_.-]+-\d+(?:_interface)?)\b", line):
            if m.group(1) not in ids:
                ids.append(m.group(1))
    return ids


def session_calls(task_dir):
    calls = []
    for f in sorted((task_dir / "agent" / "pi" / "sessions").glob("*.jsonl")):
        prev_t = None
        for line in f.read_text().splitlines():
            d = json.loads(line)
            t = d.get("timestamp")
            m = d.get("message") or {}
            if m.get("role") == "assistant" and m.get("usage"):
                u = {k: m["usage"].get(k, 0) for k in ("input", "output", "cacheRead", "cacheWrite")}
                lat = (ts(t) - ts(prev_t)).total_seconds() if t and prev_t else None
                calls.append({"model": f"{m.get('provider')}/{m.get('model')}", "usage": u, "latency_s": lat})
            if t:
                prev_t = t
    return calls


def extra_costs(task_dir):
    """Best only: engine calls, and sub-task calls split like the main agent's, paid and at list price."""
    engine, paid, listed = 0.0, [0.0, 0.0, 0.0], 0.0
    for f in (task_dir / "agent" / "copperline").glob("decisions-*.jsonl"):
        for line in f.read_text().splitlines():
            r = json.loads(line)
            if r.get("type") == "decision" and r.get("engine_output"):
                engine += r["engine_output"].get("costUsd", 0) or 0
            for at in r.get("attempts", []) if r.get("type") == "subtask" else []:
                split = parts(at["model"], at["usage"])
                listed += sum(split)
                if PRICES[at["model"]].get("free_tier") != "true":
                    paid = [x + y for x, y in zip(paid, split)]
    return engine, paid, listed


def summarize(runs, config, ids):
    rows, missing = [], []
    for tid in ids:
        d = runs / config / tid
        if not (d / "result.json").exists():
            missing.append(tid)
            continue
        res = json.loads((d / "result.json").read_text())
        reward = ((res.get("verifier_result") or {}).get("rewards") or {}).get("reward")
        ex = res.get("agent_execution") or {}
        wall = (ts(ex["finished_at"]) - ts(ex["started_at"])).total_seconds() if ex.get("started_at") and ex.get("finished_at") else None
        calls = session_calls(d)
        cached = uncached = output = 0.0
        read = prompt = 0
        for c in calls:
            a, b, o = parts(c["model"], c["usage"])
            cached += a; uncached += b; output += o
            read += c["usage"]["cacheRead"]
            prompt += c["usage"]["input"] + c["usage"]["cacheRead"] + c["usage"]["cacheWrite"]
        main = cached + uncached + output
        engine, sub, sub_list = extra_costs(d) if config == "Best" else (0.0, [0.0, 0.0, 0.0], 0.0)
        cached, uncached, output = cached + sub[0], uncached + sub[1], output + sub[2]
        switches = sum(1 for x, y in zip(calls, calls[1:]) if x["model"] != y["model"])
        rows.append({"task": tid, "reward": reward, "wall_s": wall, "calls": calls, "cached": cached, "uncached": uncached,
                     "output": output, "paid": main + engine + sum(sub), "list": main + engine + sub_list, "read": read, "prompt": prompt, "switches": switches,
                     "error": (res.get("exception_info") or {}).get("exception_type")})
    return rows, missing


def fmt(x, d=4):
    return "n/a" if x is None else f"{x:.{d}f}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--runs", default=str(REPO / "runs"))
    ap.add_argument("--heldout", default=str(REPO / "HELDOUT.md"))
    a = ap.parse_args()
    runs, ids = Path(a.runs), heldout_ids(a.heldout)
    print(f"Held-out ids: {len(ids)} (from {Path(a.heldout).name}). Generated by scripts/results.py from runs/ and traces/.\n")
    print("| Config | Passed | Cost paid $ | Cost per pass $ | = cached in | + uncached in | + output | Total at list price $ "
          "| Cache hit | Median s per call | Median wall s per task | LLM calls | Switches |")
    print("|---" * 13 + "|")
    per_task = {}
    for cfg in CONFIGS:
        rows, missing = summarize(runs, cfg, ids)
        per_task[cfg] = {r["task"]: r for r in rows}
        passed = sum(1 for r in rows if r["reward"] == 1.0)
        total = lambda k: sum(r[k] for r in rows)
        per_pass = lambda k: fmt(total(k) / passed) if passed else "n/a"
        lat = [c["latency_s"] for r in rows for c in r["calls"] if c["latency_s"] is not None]
        walls = [r["wall_s"] for r in rows if r["wall_s"] is not None]
        print(f"| {cfg} | {passed}/{len(ids)}" + (f" ({len(missing)} missing)" if missing else "") +
              f" | {fmt(total('paid'))} | {per_pass('paid')} | {per_pass('cached')} | {per_pass('uncached')} | {per_pass('output')}"
              f" | {fmt(total('list'))} | {fmt(total('read') / total('prompt'), 3) if rows else 'n/a'}"
              f" | {fmt(statistics.median(lat), 1) if lat else 'n/a'} | {fmt(statistics.median(walls), 0) if walls else 'n/a'}"
              f" | {sum(len(r['calls']) for r in rows)} | {total('switches')} |")
    print("\nPer task: result, cost paid, wall-clock seconds, LLM calls of the main agent.\n")
    print("| Task | " + " | ".join(CONFIGS) + " |")
    print("|---|" + "---|" * len(CONFIGS))
    for tid in ids:
        cells = []
        for cfg in CONFIGS:
            r = per_task[cfg].get(tid)
            if not r:
                cells.append("missing")
                continue
            verdict = "no result" if r["reward"] is None else "pass" if r["reward"] == 1.0 else "fail"
            cells.append(f"{verdict}, ${r['paid']:.4f}, {fmt(r['wall_s'], 0)} s, {len(r['calls'])} calls" + (f" ({r['error']})" if r["error"] else ""))
        print(f"| {tid} | " + " | ".join(cells) + " |")


if __name__ == "__main__":
    main()
