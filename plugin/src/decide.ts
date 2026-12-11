// The policy. Pure function: engine advice + run signals + cache estimates -> one decision.
// Order: special cases (X1, R1) -> start (START) or triggers (S*, D1, L1, E_UP, E_DOWN)
// -> guards (C1, N3, N2, N1/T1) -> floor (F1) last, so nothing can end below a floor.
import type { Policy, Prices } from "./load.ts";
import type { Features } from "./signals.ts";
import type { Advice } from "./engines/types.ts";
import { estimateCall, isWarm, stayVsSwitch, type CacheTracker, type CallEstimate, type StaySwitch } from "./estimator.ts";

export type Reason = "user" | "continuation" | "retry" | "direct";

export interface RouteState {
	switches: number;
	lastSwitchCall: number;   // -1 = never
	floorTier: number;        // 0 = no floor seen yet; never goes down within a task
}

export interface DecideInput {
	policy: Policy;
	prices: Prices;
	tracker: CacheTracker;
	now: number;
	reason: Reason;
	current: string | null;   // physical model of the previous response (null on the first call)
	failedModel?: string;     // for retries
	features: Features;
	advice: Advice | null;
	state: RouteState;
	spentUsd: number;
	promptTokens: number;
	outputTokens: number;
	newTokensPerCall: number;
}

export interface Decision {
	model: string;
	tier: number;
	rule: string;               // the rule that decided
	fired: string[];            // every trigger that fired before guards
	blockedBy: string | null;   // guard that kept the current model, if any
	estimate: { stay: CallEstimate; switch?: CallEstimate; extraUsd?: number; paybackCalls?: number | null } | null;
	state: RouteState;
}

export function tierOf(policy: Policy, model: string): number {
	return policy.allowed_models.find((m) => m.model === model)?.tier ?? 0;
}
export function modelOf(policy: Policy, tier: number): string {
	const m = policy.allowed_models.find((a) => a.tier === tier);
	if (!m) throw new Error(`copperline: no allowed model at tier ${tier}`);
	return m.model;
}
export function maxTier(policy: Policy): number {
	return Math.max(...policy.allowed_models.map((m) => m.tier));
}

/** Highest floor matched by any path seen so far (task text or tool arguments). */
export function floorFor(policy: Policy, paths: string[]): number {
	let tier = 0;
	for (const f of policy.floors) {
		const needle = f.path.replace(/^\/+/, "");
		if (paths.some((p) => (`/${p}/`).includes(`/${needle.replace(/\/+$/, "")}/`))) tier = Math.max(tier, f.min_tier);
	}
	return tier;
}

export function decide(i: DecideInput): Decision {
	const { policy: P, prices, tracker, now, features: f, state } = i;
	const top = maxTier(P);
	const est = (m: string) => estimateCall(prices, tracker, m, i.promptTokens, i.outputTokens, now);
	const done = (model: string, rule: string, fired: string[], blockedBy: string | null, estimate: Decision["estimate"], st: RouteState): Decision =>
		({ model, tier: tierOf(P, model), rule, fired, blockedBy, estimate, state: st });

	// X1: requests outside the agent loop (compaction summaries) go to the cheapest model.
	if (i.reason === "direct") {
		const m = modelOf(P, 1);
		return done(m, "X1_direct_to_cheapest", [], null, { stay: est(m) }, state);
	}
	// R1: a retry stays on the model that failed (keeps its cache and thinking signatures).
	if (i.reason === "retry" && i.failedModel && tierOf(P, i.failedModel) > 0) {
		return done(i.failedModel, "R1_retry_same_model", [], null, { stay: est(i.failedModel) }, state);
	}

	const minConf = P.engine_min_confidence;
	const confident = i.advice !== null && i.advice.confidence >= minConf;

	// START: first call of the task. Engine advice if confident, else start_tier. Floor after.
	if (!i.current || tierOf(P, i.current) === 0) {
		let tier = confident ? i.advice!.tier : P.start_tier;
		let rule = confident ? "START_engine" : "START_default";
		if (state.floorTier > tier) { tier = state.floorTier; rule = "F1_floor"; }
		const m = modelOf(P, tier);
		return done(m, rule, confident ? ["E_START"] : [], null, { stay: est(m) }, state);
	}

	const cur = tierOf(P, i.current);
	const up: string[] = [];
	const down: string[] = [];
	const su = P.step_up;
	if (f.failedCommandsInWindow >= su.S1_failed_commands.count) up.push("S1_failed_commands");
	if (f.failingTestsAfterEdit >= su.S2_failing_tests.count) up.push("S2_failing_tests");
	if (f.maxEditsSameFile >= su.S3_repeated_edits.same_file) up.push("S3_repeated_edits");
	if (f.callsSinceProgress >= su.S4_no_progress.calls) up.push("S4_no_progress");
	if (confident && i.advice!.tier > cur) up.push("E_UP_engine");
	if (P.step_down.D1_tests_pass && f.lastTestPassedAfterEdit) down.push("D1_tests_pass");
	if (f.latencySamples >= P.step_down.L1_slow_calls.window_calls && f.medianLatencyS > P.latency_target_s) down.push("L1_slow_calls");
	if (confident && i.advice!.tier < cur) down.push("E_DOWN_engine");

	let target = cur;
	let rule = "STAY_no_signal";
	if (up.length && cur < top) { target = cur + 1; rule = up[0]; }
	else if (down.length && cur > 1) { target = cur - 1; rule = down[0]; }
	const fired = [...up, ...down];

	// Guards: they can only keep the current model.
	let blockedBy: string | null = null;
	let ss: StaySwitch | null = target !== cur ? stayVsSwitch(prices, tracker, i.current, modelOf(P, target), i.promptTokens, i.outputTokens, i.newTokensPerCall, now) : null;
	if (target !== cur) {
		const coldNow = P.no_switch.T1_cold_cache_is_free && !isWarm(prices, tracker, i.current, now);
		if (target > cur && i.spentUsd >= P.cost_ceiling_per_task_usd) blockedBy = "C1_cost_ceiling";
		else if (state.switches >= P.no_switch.N3_max_switches) blockedBy = "N3_max_switches";
		else if (state.lastSwitchCall >= 0 && f.call - state.lastSwitchCall < P.no_switch.N2_cooldown_calls) blockedBy = "N2_cooldown";
		else if (target < cur && !coldNow && ss && ss.extraUsd > 0 &&
			(ss.paybackCalls === null || ss.paybackCalls > P.no_switch.N1_must_pay_back.payback_calls)) blockedBy = "N1_must_pay_back";
		else if (target < cur && coldNow) rule = `${rule}+T1_cold_cache`;
		if (blockedBy) { target = cur; rule = blockedBy; }
	}

	// F1: the floor is applied last and overrides every guard.
	if (state.floorTier > target) {
		target = state.floorTier;
		rule = "F1_floor";
		blockedBy = null;
		ss = stayVsSwitch(prices, tracker, i.current, modelOf(P, target), i.promptTokens, i.outputTokens, i.newTokensPerCall, now);
	}

	const model = modelOf(P, target);
	const switched = target !== cur;
	const newState: RouteState = switched ? { ...state, switches: state.switches + 1, lastSwitchCall: f.call } : state;
	const estimate: Decision["estimate"] = ss
		? { stay: ss.stay, switch: ss.switch, extraUsd: ss.extraUsd, paybackCalls: ss.paybackCalls }
		: { stay: est(i.current) };
	return done(model, rule, fired, blockedBy, estimate, newState);
}
