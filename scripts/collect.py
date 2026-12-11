#!/usr/bin/env python3
"""Copy the parts of a Harbor job that count into runs/ and traces/.

  python3 scripts/collect.py <jobs/JOB> <A|B|Best> [--tuning TAG]

runs/<CONFIG>/<task>/       result.json, verifier/{reward.txt,report.json}, agent/pi/sessions/*.jsonl,
                            and for Best agent/copperline/{decisions-*.jsonl,receipt-*.json}
traces/<task>.jsonl         Best only: the decision records with `outcome` filled from the reward
--tuning TAG                write under runs/tuning/TAG/ and traces/tuning/TAG/ instead (kept out of
                            RESULTS.md); TAG = the policy version the run used, so later runs never
                            overwrite the evidence for an earlier policy change

Aborts if any copied file looks like it contains an API key.
"""
import json
import re
import shutil
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SECRET = re.compile(r"sk-ant-[A-Za-z0-9_-]{10,}|sk-or-[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,}")


def task_of(trial: Path) -> str:
    # Harbor shortens trial folder names (nesquena__hermes-webui-330_inter__4dr3oeQ), so take the
    # full task name from result.json and fall back to the folder name only if it is missing.
    tid = json.loads((trial / "result.json").read_text()).get("task_id") or {}
    return tid.get("name") or trial.name.rsplit("__", 1)[0]


def scrub(text: str) -> str:
    text = text.replace(str(REPO), ".")
    return re.sub(r"/tmp/claude-[^\"'\s]*?/(ds/)?", "<local>/", text)


def copy(src: Path, dst: Path) -> None:
    text = src.read_text(errors="replace")
    if SECRET.search(text):
        sys.exit(f"ABORT: {src} looks like it contains an API key; nothing more copied")
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_text(scrub(text))


def main() -> None:
    job, config = Path(sys.argv[1]), sys.argv[2]
    tag = sys.argv[sys.argv.index("--tuning") + 1] if "--tuning" in sys.argv else None
    runs = REPO / "runs" / ("tuning/" + tag if tag else "") / config
    traces = REPO / "traces" / ("tuning/" + tag if tag else "")
    for trial in sorted(p for p in job.iterdir() if p.is_dir() and (p / "result.json").exists()):
        task = task_of(trial)
        out = runs / task
        if out.exists():
            shutil.rmtree(out)
        result = json.loads((trial / "result.json").read_text())
        copy(trial / "result.json", out / "result.json")
        for rel in ("verifier/reward.txt", "verifier/report.json", "exception.txt"):
            if (trial / rel).exists():
                copy(trial / rel, out / rel)
        for f in sorted((trial / "agent").glob("pi/sessions/**/*.jsonl")):
            copy(f, out / "agent" / "pi" / "sessions" / f.name)
        reward = ((result.get("verifier_result") or {}).get("rewards") or {}).get("reward")
        cdir = trial / "agent" / "copperline"
        if cdir.exists():
            for f in sorted(cdir.iterdir()):
                copy(f, out / "agent" / "copperline" / f.name)
            lines = []
            for f in sorted(cdir.glob("decisions-*.jsonl")):
                for line in f.read_text().splitlines():
                    rec = json.loads(line)
                    if rec.get("type") == "decision":
                        rec["outcome"] = {"reward": reward, "trial": trial.name}
                    rec["task"] = task
                    lines.append(json.dumps(rec))
            traces.mkdir(parents=True, exist_ok=True)
            (traces / f"{task}.jsonl").write_text(scrub("\n".join(lines) + "\n"))
        print(f"{config} {task}: reward={reward} -> {out.relative_to(REPO)}")


if __name__ == "__main__":
    main()
