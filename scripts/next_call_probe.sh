#!/usr/bin/env bash
# Does a model change during a run take effect at the next LLM call? (Pi 1.8.0)
# Runs the probe extension twice in the Pi image and prints, per assistant message,
# the physical model that answered. Output is saved to runs/probe/.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=runs/probe
mkdir -p "$OUT"
PROMPT='Run the shell command `echo one`. Then run `echo two`. Then run `echo three`. One command per step. Then reply "done".'
for mode in route setmodel; do
	tmp=$(mktemp -d)
	model=$([ "$mode" = route ] && echo probe/alternate || echo anthropic/claude-haiku-5-5)
	docker run --rm --env-file .env -e PROBE="$mode" \
		-v "$PWD/plugin:/plugin:ro" -v "$tmp:/home/node/.pi" pi-la:1.8.0 \
		pi -p --no-context-files -e /plugin/test/next-call-probe.ts --model "$model" "$PROMPT" \
		> "$OUT/$mode.stdout.txt" 2> "$OUT/$mode.stderr.txt" || true
	cp "$(find "$tmp" -name '*.jsonl' | head -1)" "$OUT/$mode.session.jsonl"
	echo "== $mode: model that answered each call"
	python3 - "$OUT/$mode.session.jsonl" <<'EOF'
import json, sys
n = 0
for line in open(sys.argv[1]):
    d = json.loads(line)
    m = d.get("message") or {}
    if d.get("type") == "model_change":
        print(f"  model_change -> {d.get('provider')}/{d.get('modelId')}")
    if m.get("role") == "assistant":
        tools = [c.get("name") for c in m.get("content", []) if c.get("type") == "toolCall"]
        print(f"  call {n}: {m.get('model')}  tools={tools}")
        n += 1
EOF
	rm -rf "$tmp"
done
