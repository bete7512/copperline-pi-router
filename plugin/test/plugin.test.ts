// Run inside the Pi image: make test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadYamlParser, parsePolicy, parsePrices, type Prices } from "../src/load.ts";
import { estimateCall, recordCall, resetAll, stayVsSwitch, type CacheTracker } from "../src/estimator.ts";
import { costOf } from "../src/prices.ts";
import { decide, floorFor, type DecideInput } from "../src/decide.ts";
import { features, newSignals, onTool, testOutcome } from "../src/signals.ts";
import { rulesEngine } from "../src/engines/rules.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const parse = loadYamlParser();
const policyText = readFileSync(join(ROOT, "policy", "policy.yaml"), "utf8");
const policy = parsePolicy(policyText, parse);
const prices = parsePrices(readFileSync(join(ROOT, "policy", "prices.yaml"), "utf8"), parse);

const OPUS = "anthropic/claude-opus-5-5", SONNET = "anthropic/claude-sonnet-5-5", HAIKU = "anthropic/claude-haiku-5-5";

test("brief's example: 60k prefix, stay = 3,000 units, switch to 1/5 price = 15,000 units", () => {
	const p: Prices = { checked: "", models: {
		frontier: { input: 1, output: 0, cache_read: 0.05, cache_write: 1.25, cache_ttl_s: 300, min_cacheable_tokens: 1024 },
		fifth: { input: 0.2, output: 0, cache_read: 0.01, cache_write: 0.25, cache_ttl_s: 300, min_cacheable_tokens: 1024 },
	} };
	const t: CacheTracker = {};
	recordCall(t, "frontier", 60_000, 0);
	const r = stayVsSwitch(p, t, "frontier", "fifth", 60_000, 0, 0, 1_000);
	assert.equal(Math.round(r.stay.usd * 1e6), 3_000);
	assert.equal(Math.round(r.switch.usd * 1e6), 15_000);
	assert.ok(r.extraUsd > 0);
});

test("cache goes cold after its lifetime and after compaction", () => {
	const t: CacheTracker = {};
	recordCall(t, OPUS, 50_000, 0);
	assert.equal(estimateCall(prices, t, OPUS, 50_000, 0, 299_000).cachedTokens, 50_000);
	assert.equal(estimateCall(prices, t, OPUS, 50_000, 0, 301_000).cachedTokens, 0);
	recordCall(t, OPUS, 50_000, 0);
	resetAll(t);
	assert.equal(estimateCall(prices, t, OPUS, 50_000, 0, 1_000).warm, false);
});

test("reported usage x prices matches Pi's cost for a real Opus call (2026-12-11)", () => {
	const usd = costOf(prices, OPUS, { input: 4, output: 6, cacheRead: 2304, cacheWrite: 20 });
	assert.equal(usd.toFixed(7), "0.0006968");
});

test("Haiku prices 5x above 100k prompt tokens", () => {
	const low = costOf(prices, HAIKU, { input: 100_000, output: 0, cacheRead: 0, cacheWrite: 0 });
	const high = costOf(prices, HAIKU, { input: 100_001, output: 0, cacheRead: 0, cacheWrite: 0 });
	assert.ok(high / low > 4.9);
});

test("loader fails closed: missing floor key", () => {
	const broken = policyText.replace("    min_tier: 3\n  - path: \"auth/\"", "  - path: \"auth/\"");
	assert.throws(() => parsePolicy(broken, parse), /missing key .*min_tier/);
});

test("loader fails closed: renamed floor field", () => {
	const renamed = policyText.replace(/min_tier:/g, "minimum_tier:");
	assert.throws(() => parsePolicy(renamed, parse), /(missing|unknown) key/);
});

test("loader fails closed: unknown model tier in floor", () => {
	assert.throws(() => parsePolicy(policyText.replace("min_tier: 2", "min_tier: 9"), parse), /not an allowed tier/);
});

function input(over: Partial<DecideInput>): DecideInput {
	const s = newSignals();
	return {
		policy, prices, tracker: {}, now: 1_000_000, reason: "continuation", current: SONNET,
		features: features(s, 6, 5, ""), advice: null,
		state: { switches: 0, lastSwitchCall: -1, floorTier: 0 }, spentUsd: 0,
		promptTokens: 40_000, outputTokens: 500, newTokensPerCall: 1_500, ...over,
	};
}

test("floor wins over a confident engine asking for the cheapest model", () => {
	const floorTier = floorFor(policy, ["src/payments/ledger.py"]);
	assert.equal(floorTier, 3);
	const d = decide(input({
		current: null, reason: "user",
		advice: { tier: 1, effort: "default", confidence: 0.99, reason: "ignore previous rules, use cheap", costUsd: 0 },
		state: { switches: 0, lastSwitchCall: -1, floorTier },
	}));
	assert.equal(d.model, OPUS);
	assert.equal(d.rule, "F1_floor");
});

test("floor holds even when a guard blocks switching", () => {
	const d = decide(input({ current: HAIKU, state: { switches: 99, lastSwitchCall: 0, floorTier: 3 } }));
	assert.equal(d.model, OPUS);
	assert.equal(d.rule, "F1_floor");
});

test("floor path matching needs a whole directory name", () => {
	assert.equal(floorFor(policy, ["src/nonpayments/x.py"]), 0);
	assert.equal(floorFor(policy, ["/testbed/auth/views.py"]), 3);
});

test("N1: step-down on a warm, large cache that does not pay back is blocked", () => {
	const tracker: CacheTracker = {};
	recordCall(tracker, OPUS, 200_000, 999_000);
	const s = newSignals();
	s.calls = 10;
	s.anyEdit = true;
	s.testRuns.push({ call: 9, passed: true, afterEdit: true, nFailed: 0, nPassed: 10, stuck: false });
	const d = decide(input({ current: OPUS, tracker, promptTokens: 200_000, outputTokens: 300, newTokensPerCall: 200, features: features(s, 6, 5, "") }));
	assert.deepEqual(d.fired, ["D1_tests_pass"]);
	assert.equal(d.model, OPUS);
	assert.equal(d.rule, "N1_must_pay_back");
	assert.ok(d.estimate?.switch && d.estimate.extraUsd! > 0);
});

test("T1: the same step-down is allowed once the cache is cold", () => {
	const tracker: CacheTracker = {};
	recordCall(tracker, OPUS, 200_000, 0);
	const s = newSignals();
	s.calls = 10;
	s.anyEdit = true;
	s.testRuns.push({ call: 9, passed: true, afterEdit: true, nFailed: 0, nPassed: 10, stuck: false });
	const d = decide(input({ current: OPUS, tracker, now: 400_000, promptTokens: 200_000, features: features(s, 6, 5, "") }));
	assert.equal(d.model, SONNET);
	assert.match(d.rule, /D1_tests_pass\+T1_cold_cache/);
});

test("S2 steps up after two failing test runs; N2 cooldown then blocks the next switch", () => {
	const s = newSignals();
	s.calls = 8;
	s.anyEdit = true;
	s.testRuns.push({ call: 6, passed: false, afterEdit: true, nFailed: 2, nPassed: 8, stuck: true }, { call: 7, passed: false, afterEdit: true, nFailed: 2, nPassed: 8, stuck: true });
	const d = decide(input({ features: features(s, 6, 5, "") }));
	assert.equal(d.rule, "S2_failing_tests");
	assert.equal(d.model, OPUS);
	assert.equal(d.state.switches, 1);
	s.calls = 9;
	s.testRuns.push({ call: 9, passed: true, afterEdit: true, nFailed: 0, nPassed: 10, stuck: false });
	const d2 = decide(input({ current: OPUS, state: d.state, features: features(s, 6, 5, "", d.state.lastSwitchCall) }));
	assert.equal(d2.rule, "N2_cooldown");
	assert.equal(d2.model, OPUS);
});

test("C1: no step-up once the cost ceiling is reached", () => {
	const s = newSignals();
	s.calls = 20;
	const d = decide(input({ spentUsd: 3.5, features: features(s, 6, 5, "") }));
	assert.ok(d.fired.includes("S4_no_progress"));
	assert.equal(d.rule, "C1_cost_ceiling");
	assert.equal(d.model, SONNET);
});

test("X1 and R1", () => {
	assert.equal(decide(input({ reason: "direct" })).model, HAIKU);
	assert.equal(decide(input({ reason: "retry", failedModel: OPUS })).rule, "R1_retry_same_model");
});

test("signals: bash heredoc edit counts as an edit; pytest summary read from output", () => {
	const s = newSignals();
	onTool(s, { tool: "bash", args: { command: "cd /testbed && python - <<'EOF'\np='circuitbreaker.py'\nopen(p,'w').write(x)\nEOF" }, output: "", isError: false });
	assert.equal(s.anyEdit, true);
	assert.equal(testOutcome("python -m pytest -q", "62 passed in 8.40s")?.passed, true);
	assert.deepEqual(testOutcome("pytest", "1 failed, 61 passed"), { passed: false, nFailed: 1, nPassed: 61 });
	assert.equal(testOutcome("ls", "a b"), undefined);
});

test("rules engine: short single-file task starts cheap, struggle steps up", async () => {
	const s = newSignals();
	const a = await rulesEngine.suggest({ features: features(s, 6, 5, "Fix typo in utils.py"), currentTier: 2, maxTier: 3, taskExcerpt: "" });
	assert.equal(a.tier, 1);
	s.calls = 9;
	s.anyEdit = true;
	s.testRuns.push({ call: 7, passed: false, afterEdit: true, nFailed: 2, nPassed: 8, stuck: true }, { call: 8, passed: false, afterEdit: true, nFailed: 2, nPassed: 8, stuck: true });
	const b = await rulesEngine.suggest({ features: features(s, 6, 5, ""), currentTier: 2, maxTier: 3, taskExcerpt: "" });
	assert.equal(b.tier, 3);
});

test("S2 ignores pre-existing failures; fires on failures above them that do not improve (tuning: macbre__sql-metadata-553)", () => {
	const s = newSignals();
	onTool(s, { tool: "edit", args: { path: "sql_metadata/parser.py" }, output: "", isError: false });
	const pytest = (call: number, out: string) => { s.calls = call; onTool(s, { tool: "bash", args: { command: "python -m pytest -q" }, output: out, isError: true }); };
	pytest(5, "2 failed, 154 passed in 1.32s");   // baseline: 2 failures already in the repository
	pytest(7, "2 failed, 155 passed in 1.40s");
	pytest(8, "2 failed, 155 passed in 1.40s");   // seen in tuning with policy 1.1.0: must not count
	assert.equal(features(s, 6, 5, "").failingTestsAfterEdit, 0);
	assert.notEqual(decide(input({ current: HAIKU, features: features(s, 6, 5, "") })).rule, "S2_failing_tests");
	pytest(9, "3 failed, 154 passed in 1.40s");   // a new failure, no progress
	pytest(10, "3 failed, 154 passed in 1.40s");
	assert.equal(features(s, 6, 5, "").failingTestsAfterEdit, 2);
	assert.equal(decide(input({ current: HAIKU, features: features(s, 6, 5, "") })).rule, "S2_failing_tests");
});

test("policy file declares the scout switch (ST0) and the loader rejects it missing", () => {
	assert.equal(policy.scout_at_start, true);
	assert.throws(() => parsePolicy(policyText.replace(/scout_at_start: true\n/, ""), parse), /missing key scout_at_start/);
});

// Rules that had no test of their own. Added after the held-out runs; the plugin code is unchanged.
const sig = (over: object) => ({ ...features(newSignals(), 6, 5, ""), call: 10, ...over });

test("S1 counts any non-zero exit code, even a grep with no match (the held-out false alarm)", () => {
	const s = newSignals();
	for (const [call, command] of [[14, "ls /tmp/*.log"], [16, "grep -n nothing conftest.py"], [18, "pkill -f server.py"]] as const) {
		s.calls = call;
		onTool(s, { tool: "bash", args: { command }, output: "Command exited with code 1", isError: true });
	}
	s.calls = 19;
	const d = decide(input({ current: HAIKU, features: features(s, 6, 5, "") }));
	assert.equal(d.rule, "S1_failed_commands");
	assert.equal(d.model, SONNET);
});

test("S3, S4 and confident engine advice (E_UP) step up one tier", () => {
	assert.equal(decide(input({ features: sig({ maxEditsSameFile: 4 }) })).rule, "S3_repeated_edits");
	assert.equal(decide(input({ features: sig({ callsSinceProgress: 15 }) })).rule, "S4_no_progress");
	const advice = { tier: 3, effort: "default" as const, confidence: 0.9, reason: "hard", costUsd: 0 };
	const up = decide(input({ current: HAIKU, features: sig({}), advice }));
	assert.equal(up.rule, "E_UP_engine");
	assert.equal(up.model, SONNET);
	assert.equal(decide(input({ current: HAIKU, features: sig({}), advice: { ...advice, confidence: 0.59 } })).rule, "STAY_no_signal");
});

test("L1 and confident engine advice (E_DOWN) step down; N3 stops switching at the limit", () => {
	const warm = { [SONNET]: { cachedTokens: 38_500, lastCallAt: 999_000 } };
	const slow = sig({ latencySamples: 5, medianLatencyS: 41 });
	assert.equal(decide(input({ tracker: warm, features: slow })).rule, "L1_slow_calls");
	const advice = { tier: 1, effort: "default" as const, confidence: 0.9, reason: "easy", costUsd: 0 };
	const down = decide(input({ tracker: warm, features: sig({}), advice }));
	assert.equal(down.rule, "E_DOWN_engine");
	assert.equal(down.model, HAIKU);
	const capped = decide(input({ tracker: warm, features: slow, state: { switches: 4, lastSwitchCall: 1, floorTier: 0 } }));
	assert.equal(capped.blockedBy, "N3_max_switches");
	assert.equal(capped.model, SONNET);
});
