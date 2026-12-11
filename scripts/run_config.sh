#!/usr/bin/env bash
# Run one configuration through Harbor on a list of SWE-rebench task ids.
#   scripts/run_config.sh A|B|Best <ids-file> [job-name]
# A    = Pi 1.8.0 pinned to the strongest model (claude-opus-5-5), no plugin
# B    = Pi 1.8.0 pinned to the cheapest model (claude-haiku-5-5), no plugin
# Best = Pi 1.8.0 + Copperline router plugin (policy/policy.yaml)
# <ids-file>: one task id per line (e.g. fabfuel__circuitbreaker-67); '#' lines ignored.
#   HELDOUT.md works as is: on a line like "id: https://...", only the id is used.
# Env: N (concurrent trials, default 2), HARBOR (default .venv/bin/harbor).
set -euo pipefail
cd "$(dirname "$0")/.."
CONFIG=${1:?config A, B or Best}
IDS=${2:?file with task ids}
JOB=${3:-$CONFIG-$(date -u +%Y%m%dT%H%M%SZ)}
HARBOR=${HARBOR:-.venv/bin/harbor}
DATASET=swe-rebench/swe-rebench-leaderboard
PI_VERSION=1.8.0

case "$CONFIG" in
	A)    AGENT=(-a pi -m anthropic/claude-opus-5-5) ;;
	B)    AGENT=(-a pi -m anthropic/claude-haiku-5-5) ;;
	Best) AGENT=(--agent harbor_ext.copperline_pi:CopperlinePi -m anthropic/claude-opus-5-5) ;;
	*)    echo "config must be A, B or Best" >&2; exit 2 ;;
esac

INCLUDE=()
while read -r id; do
	id=${id%%#*}; id=$(echo "$id" | xargs); id=${id%%[: ]*}
	[ -n "$id" ] && { [[ "$id" == */* ]] || id="swe-rebench/$id"; INCLUDE+=(-i "$id"); }
done < "$IDS"
[ ${#INCLUDE[@]} -gt 0 ] || { echo "no task ids in $IDS" >&2; exit 2; }

echo "config=$CONFIG job=$JOB tasks=$(( ${#INCLUDE[@]} / 2 )) concurrency=${N:-2}"
PYTHONPATH="$PWD${PYTHONPATH:+:$PYTHONPATH}" "$HARBOR" run \
	-d "$DATASET" "${INCLUDE[@]}" \
	"${AGENT[@]}" --ak version=$PI_VERSION \
	--env-file .env -o jobs --job-name "$JOB" -n "${N:-2}" -y
