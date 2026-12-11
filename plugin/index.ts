// Copperline router: a Pi 1.8.0 extension. Registers the virtual model `copperline/router`,
// whose route() runs before every LLM call. Policy and prices: ../policy/*.yaml (POLICY.md).
// Off switch: `/route off` (or COPPERLINE_ROUTING=off) pins Pi to the policy's pinned model.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findConfigDir, loadAll } from "./src/load.ts";
import { costOf, costParts, promptTokens as promptOf, type Usage } from "./src/prices.ts";
import { estimateCall, recordCall, resetAll, type CacheTracker } from "./src/estimator.ts";
import { features, newSignals, onTool, pathsIn } from "./src/signals.ts";
import { decide, floorFor, maxTier, modelOf, tierOf, type Decision, type RouteState } from "./src/decide.ts";
import { rulesEngine } from "./src/engines/rules.ts";
import { llmEngine } from "./src/engines/llm.ts";
import type { Advice } from "./src/engines/types.ts";
import { round, TraceWriter } from "./src/trace.ts";
import { runChild, specPrompt, type Spec } from "./src/subtask.ts";

export const PLUGIN_VERSION = "1.0.0";
const VPROVIDER = "copperline", VID = "router";

/** Plain words for each rule id (used by /route and the receipt). Same ids as POLICY.md. */
export const RULE_WORDS: Record<string, string> = {
	START_engine: "first call: the engine was confident about the tier",
	START_default: "first call: engine not confident, used the start tier",
	S1_failed_commands: "several shell commands failed recently",
	S2_failing_tests: "tests kept failing after an edit",
	S3_repeated_edits: "the same file was edited again and again",
	S4_no_progress: "many calls without an edit or a passing test",
	E_UP_engine: "the engine confidently asked for a stronger model",
	D1_tests_pass: "tests pass after an edit, so the rest is cheaper work",
	L1_slow_calls: "calls are slower than the latency target",
	E_DOWN_engine: "the engine confidently asked for a cheaper model",
	C1_cost_ceiling: "the task reached its cost ceiling, so no step-up",
	N1_must_pay_back: "a cheaper model would not earn back rebuilding the warm cache soon enough",
	N2_cooldown: "too soon after the last switch",
	N3_max_switches: "this task already switched the maximum number of times",
	T1_cold_cache: "the cache was already cold, so switching cost nothing extra",
	F1_floor: "sensitive path seen: the minimum tier for it applies",
	X1_direct_to_cheapest: "a summary request outside the agent loop goes to the cheapest model",
	R1_retry_same_model: "a retry stays on the same model",
	STAY_no_signal: "nothing suggested a change",
	OFF_pinned: "routing is off: pinned model",
	ST0_scout_at_start: "task start: a read-only helper searched the repo from a written spec",
	ST1_subtask_model: "sub-task in a fresh context: cheap model, nothing cached to lose",
	ST2_subtask_fallback: "sub-task model failed or was rate-limited: fallback model",
};

export function explain(rule: string): string {
	return rule.split("+").map((r) => RULE_WORDS[r] ?? r).join("; ");
}

function piVersion(): string {
	try {
		let dir = dirname(realpathSync(process.argv[1]));
		for (let i = 0; i < 5; i++, dir = dirname(dir)) {
			const p = join(dir, "package.json");
			if (existsSync(p)) {
				const j = JSON.parse(readFileSync(p, "utf8"));
				if (j.name === "@earendil-works/pi-coding-agent") return j.version;
			}
		}
	} catch {}
	return "unknown";
}

const id = (m: { provider: string; id: string }) => `${m.provider}/${m.id}`;
const chars = (c: unknown) => (typeof c === "string" ? c.length : JSON.stringify(c ?? "").length);

export default function (pi: ExtensionAPI) {
	const here = typeof __dirname !== "undefined" ? __dirname : dirname(fileURLToPath(import.meta.url));
	// Fails closed: a bad policy throws here, the extension does not load, and
	// `--model copperline/router` then cannot start.
	const { policy, prices } = loadAll(findConfigDir(join(here, "src")));
	const engine = policy.engine === "llm" ? llmEngine() : rulesEngine;
	const top = maxTier(policy);

	let routingOn = process.env.COPPERLINE_ROUTING !== "off";
	let trace: TraceWriter | null = null;
	const signals = newSignals();
	const tracker: CacheTracker = {};
	const argsById = new Map<string, Record<string, unknown>>();
	const calls: { model: string; usage: Usage; usd: number; piUsd: number; at: number; latencyMs: number }[] = [];
	const decisions: Record<string, any>[] = [];
	let task = "";
	let spent = 0, engineUsd = 0, subtaskListUsd = 0, subtaskPaidUsd = 0;
	let lastAdvice: Advice | null = null, lastAdviceCall = -99;
	let outAvg = 400, growthAvg = 1500, lastPrompt = 0;
	let lastModel: string | null = null;
	let compactions = 0, http429 = 0, switches = 0;
	let pending: { record: Record<string, any>; routeAt: number; estUsd: number; direct: boolean } | null = null;

	const writer = (ctx: ExtensionContext) => (trace ??= new TraceWriter(ctx.sessionManager.getSessionId()));

	function flushPending(note: string) {
		if (!pending || !trace) return;
		pending.record.usage = null;
		pending.record.note = note;
		trace.write(pending.record);
		pending = null;
	}

	function estimatePrompt(messages: readonly any[]): number {
		const lastA = messages.map((m) => m.role).lastIndexOf("assistant");
		// Chars per token measured on our first runs: ~2.5 for the JSON-heavy first request (system
		// prompt + tools), ~3 for later additions (tool output). First call: count whole messages.
		if (lastA < 0 || lastPrompt === 0) return Math.round(messages.reduce((n, m) => n + JSON.stringify(m).length, 0) / 2.5);
		const added = messages.slice(lastA + 1).reduce((n, m) => n + chars(m.content), 0);
		return lastPrompt + Math.round(added / 3.0) + 50;
	}

	pi.on("session_start", async (_e, ctx) => {
		// Harbor passes a physical model (for its credential check); select the router here.
		if (process.env.COPPERLINE_SELECT_ROUTER === "1" && routingOn) {
			const router = ctx.modelRegistry.find(VPROVIDER, VID);
			if (!router || !(await pi.setModel(router))) throw new Error("copperline: could not select copperline/router");
		}
		writer(ctx).write({
			type: "plugin_loaded", plugin: "copperline-router", plugin_version: PLUGIN_VERSION, pi_version: piVersion(),
			policy_version: policy.version, engine: engine.name, routing: routingOn ? "on" : "off",
			selected_model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null,
			task_id: process.env.COPPERLINE_TASK_ID ?? null, trace_file: trace!.file,
		});
	});

	pi.on("before_agent_start", async (event, ctx) => {
		if (task || typeof (event as any).prompt !== "string") return;
		task = (event as any).prompt;
		signals.pathsSeen.push(...pathsIn(task));
		if (!policy.scout_at_start || !routingOn) return;
		// ST0: the plugin writes the spec; the scout sees only this, never the conversation.
		const r = await runSubtask({
			goal: "Find the source files and functions this issue is about, and how this repository's tests are run (test directory, config, the command). Do not try to fix anything.",
			known: `The issue text:\n${task.slice(0, 6000)}`,
			files: ["."],
			done_when: "you can name the files and functions most likely to need a change, with line numbers, and the test command.",
		}, ctx, "scout");
		if (!r.ok) return;
		return {
			message: {
				customType: "copperline-scout",
				content: `Notes from a read-only helper that searched the repository before you started (it may be incomplete or wrong; verify):\n${r.text.slice(0, 6000)}`,
				display: true,
			},
		};
	});

	pi.registerVirtualModel<RouteState>({
		provider: VPROVIDER,
		id: VID,
		name: "Copperline router",
		thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
		contextWindow: 1_000_000,
		maxTokens: 128_000,
		async route(request, ctx) {
			const now = Date.now();
			flushPending("no response recorded for this decision (error or aborted)");
			const prev: RouteState = request.state ?? { switches: 0, lastSwitchCall: -1, floorTier: 0 };
			const floorTier = Math.max(prev.floorTier, floorFor(policy, signals.pathsSeen));
			const state: RouteState = { ...prev, floorTier };
			const current = request.previous ? id(request.previous.model) : null;
			const failed = request.failed ? id(request.failed.model) : undefined;
			const prompt = estimatePrompt(request.messages);

			let d: Decision;
			let advice: Advice | null = null;
			const f = features(signals, policy.step_up.S1_failed_commands.window_calls, policy.step_down.L1_slow_calls.window_calls, task, state.lastSwitchCall);
			const curTier = current ? tierOf(policy, current) : policy.start_tier;
			if (!routingOn) {
				const m = policy.pinned_model;
				d = { model: m, tier: tierOf(policy, m), rule: "OFF_pinned", fired: [], blockedBy: null, estimate: { stay: estimateCall(prices, tracker, m, prompt, outAvg, now) }, state };
			} else {
				if (request.reason === "user" || request.reason === "continuation") {
					const fresh = engine.name === "rules" || lastAdvice === null || signals.calls - lastAdviceCall >= 6;
					if (fresh) {
						advice = await engine.suggest({ features: f, currentTier: curTier, maxTier: top, taskExcerpt: task.slice(0, 4000), signal: request.signal });
						engineUsd += advice.costUsd;
						spent += advice.costUsd;
						lastAdvice = advice;
						lastAdviceCall = signals.calls;
					} else {
						advice = { ...lastAdvice!, costUsd: 0, reason: `(reused from call ${lastAdviceCall}) ${lastAdvice!.reason}` };
					}
				}
				d = decide({
					policy, prices, tracker, now, reason: request.reason, current, failedModel: failed, features: f, advice, state,
					spentUsd: spent, promptTokens: prompt, outputTokens: Math.round(outAvg), newTokensPerCall: Math.round(growthAvg),
				});
			}

			const [prov, ...rest] = d.model.split("/");
			const model = ctx.modelRegistry.find(prov, rest.join("/"));
			if (!model) throw new Error(`copperline: model ${d.model} not in Pi's catalog or has no credentials`);
			const switched = current !== null && current !== d.model;
			if (switched && request.reason !== "direct") switches++;
			const chosen = switched && d.estimate?.switch ? d.estimate.switch : d.estimate?.stay;
			const record: Record<string, any> = {
				type: "decision", call: signals.calls, reason: request.reason, policy_version: policy.version,
				engine: engine.name, engine_input: { features: f, current_tier: curTier },
				engine_output: advice,
				rule: d.rule, rule_words: explain(d.rule), fired: d.fired, blocked_by: d.blockedBy,
				previous_model: current, model: d.model, tier: d.tier, switched, floor_tier: floorTier,
				estimate: d.estimate && {
					prompt_tokens: prompt,
					stay: d.estimate.stay && { ...d.estimate.stay, usd: round(d.estimate.stay.usd) },
					switch: d.estimate.switch && { ...d.estimate.switch, usd: round(d.estimate.switch.usd) },
					extra_usd: d.estimate.extraUsd === undefined ? null : round(d.estimate.extraUsd),
					payback_calls: d.estimate.paybackCalls ?? null,
				},
				spent_before_usd: round(spent),
				outcome: null,
			};
			pending = { record, routeAt: now, estUsd: chosen?.usd ?? 0, direct: request.reason === "direct" };
			const changed = JSON.stringify(d.state) !== JSON.stringify(request.state ?? null);
			return { model, thinkingLevel: request.thinkingLevel, state: changed && request.reason !== "direct" ? d.state : undefined };
		},
	});

	pi.on("message_end", async (event, ctx) => {
		const m = event.message as any;
		if (m?.role !== "assistant" || !pending) return;
		const now = Date.now();
		const model = `${m.provider}/${m.model}`;
		const u: Usage = { input: m.usage?.input ?? 0, output: m.usage?.output ?? 0, cacheRead: m.usage?.cacheRead ?? 0, cacheWrite: m.usage?.cacheWrite ?? 0 };
		const usd = costOf(prices, model, u);
		const p = promptOf(u);
		const latencyMs = now - pending.routeAt;
		if (p > 0) recordCall(tracker, model, p, now);
		spent += usd;
		if (!pending.direct) {
			if (lastPrompt > 0) growthAvg = 0.7 * growthAvg + 0.3 * Math.max(0, p - lastPrompt);
			if (p > 0) lastPrompt = p;
			outAvg = 0.7 * outAvg + 0.3 * u.output;
			signals.calls++;
			signals.latenciesMs.push(latencyMs);
			lastModel = model;
		}
		calls.push({ model, usage: u, usd, piUsd: m.usage?.cost?.total ?? 0, at: now, latencyMs });
		const rec = pending.record;
		rec.usage = { ...u, prompt_tokens: p, usd: round(usd), pi_usd: round(m.usage?.cost?.total ?? 0), ...Object.fromEntries(Object.entries(costParts(prices, model, u)).map(([k, v]) => [`usd_${k}`, round(v)])) };
		rec.answered_by = model;
		rec.latency_ms = latencyMs;
		rec.estimate_error_usd = round(usd - pending.estUsd);
		rec.estimate_error_prompt_tokens = rec.estimate ? p - rec.estimate.prompt_tokens : null;
		if (m.stopReason === "error") rec.error = String(m.errorMessage ?? "error").slice(0, 300);
		writer(ctx).write(rec);
		decisions.push(rec);
		pending = null;
	});

	pi.on("tool_execution_start", async (e) => { argsById.set(e.toolCallId, (e.args ?? {}) as Record<string, unknown>); });
	pi.on("tool_execution_end", async (e) => {
		const content = (e.result as any)?.content;
		const output = Array.isArray(content) ? content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("") : String(content ?? "");
		onTool(signals, { tool: e.toolName, args: argsById.get(e.toolCallId) ?? {}, output, isError: e.isError });
		argsById.delete(e.toolCallId);
	});

	pi.on("session_compact", async (e, ctx) => {
		resetAll(tracker);
		lastPrompt = 0;
		compactions++;
		writer(ctx).write({ type: "compaction", reason: e.reason, note: "compaction rewrites history: all caches treated as cold" });
	});

	pi.on("after_provider_response", async (e, ctx) => {
		if (e.status === 429) {
			http429++;
			writer(ctx).write({ type: "provider_429", retry_after: e.headers?.["retry-after"] ?? null, model: lastModel });
		} else if (e.status >= 400) {
			writer(ctx).write({ type: "provider_error", status: e.status, model: lastModel });
		}
	});

	pi.on("cache_warming_decision", async (e, ctx) => {
		if (e.action === "warm" && lastModel && tracker[lastModel]) tracker[lastModel].lastCallAt = Date.now();
		writer(ctx).write({ type: "cache_warming", action: e.action, model: lastModel, warm_cost: e.warmCost, miss_cost: e.missCost });
	});

	function receipt() {
		const mix: Record<string, { calls: number; usd: number } & Usage> = {};
		let read = 0, all = 0, piTotal = 0;
		for (const c of calls) {
			const x = (mix[c.model] ??= { calls: 0, usd: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
			x.calls++; x.usd = round(x.usd + c.usd); x.input += c.usage.input; x.output += c.usage.output;
			x.cacheRead += c.usage.cacheRead; x.cacheWrite += c.usage.cacheWrite;
			read += c.usage.cacheRead; all += promptOf(c.usage); piTotal += c.piUsd;
		}
		// Same calls, same token counts, priced as if every call went to the pinned model (config A)
		// with its own cache carried from call to call. An estimate: A would not make the same calls.
		const sim: CacheTracker = {};
		let pinnedUsd = 0;
		for (const c of calls) {
			const p = promptOf(c.usage);
			pinnedUsd += estimateCall(prices, sim, policy.pinned_model, p, c.usage.output, c.at).usd;
			recordCall(sim, policy.pinned_model, p, c.at);
		}
		return {
			type: "receipt", plugin_version: PLUGIN_VERSION, policy_version: policy.version, engine: engine.name,
			routing: routingOn ? "on" : "off", task_id: process.env.COPPERLINE_TASK_ID ?? null,
			llm_calls: calls.length, switches, compactions, provider_429s: http429,
			model_mix: mix,
			cost_usd: round(spent + subtaskListUsd), cost_main_loop_usd: round(spent - engineUsd), engine_usd: round(engineUsd),
			subtask_usd_list: round(subtaskListUsd), subtask_usd_paid: round(subtaskPaidUsd), pi_reported_usd: round(piTotal),
			cache_hit_rate: all ? round(read / all, 4) : null,
			estimated_cost_if_pinned_usd: round(pinnedUsd),
			estimated_cost_if_pinned_label: `ESTIMATE: the same calls priced on ${policy.pinned_model} with a warm cache carried over; sub-tasks not included`,
		};
	}

	pi.on("agent_settled", async (_e, ctx) => {
		const r = receipt();
		const w = writer(ctx);
		w.write(r);
		w.writeJson(`receipt-${ctx.sessionManager.getSessionId()}.json`, r);
		ctx.ui.notify(
			`Copperline receipt: ${r.llm_calls} calls, $${r.cost_usd}, cache hit ${r.cache_hit_rate === null ? "n/a" : Math.round(r.cache_hit_rate * 100) + "%"}, ` +
			`${r.switches} switches; pinned to ${policy.pinned_model} est. $${r.estimated_cost_if_pinned_usd} (estimate)`, "info");
	});

	pi.registerCommand("route", {
		description: "Explain the latest routing decisions. '/route off' pins Pi to one model; '/route on' resumes routing.",
		handler: async (args, ctx) => {
			const a = (args ?? "").trim();
			if (a === "off" || a === "on") {
				routingOn = a === "on";
				const target = routingOn ? ctx.modelRegistry.find(VPROVIDER, VID) : ctx.modelRegistry.find(...(policy.pinned_model.split("/") as [string, string]));
				if (target) await pi.setModel(target);
				writer(ctx).write({ type: "routing_toggle", routing: a, model: routingOn ? `${VPROVIDER}/${VID}` : policy.pinned_model });
				ctx.ui.notify(routingOn ? "Routing ON (copperline/router)." : `Routing OFF: Pi is pinned to ${policy.pinned_model}. '/route on' to resume.`, "info");
				return;
			}
			const last = decisions.slice(-5);
			if (!last.length) return ctx.ui.notify("No routing decisions yet.", "info");
			const lines = last.map((r) => {
				const e = r.estimate;
				const cost = e?.switch ? ` Stay: $${e.stay.usd}, switch: $${e.switch.usd}${e.payback_calls != null ? `, pays back in ${e.payback_calls} calls` : ""}.` : ` Est. $${e?.stay?.usd}.`;
				return `#${r.call} ${r.model}${r.switched ? ` (switched from ${r.previous_model})` : ""}: ${r.rule_words} [${r.rule}].${cost} Actual: $${r.usage?.usd ?? "?"}.`;
			});
			const r = receipt();
			lines.push(`So far: $${r.cost_usd}, cache hit ${r.cache_hit_rate ?? "n/a"}, ${r.switches} switches. Routing is ${routingOn ? "ON" : "OFF"}; '/route off' pins ${policy.pinned_model}.`);
			ctx.ui.notify(lines.join("\n"), "info");
		},
	});

	/** Level 2: run a written spec in a fresh, read-only Pi process (rules ST0/ST1/ST2, floor F1). */
	async function runSubtask(spec: Spec, ctx: ExtensionContext, kind: "scout" | "tool") {
		const floor = floorFor(policy, [...spec.files, ...pathsIn(`${spec.goal} ${spec.known}`)]);
		let model = floor > 0 ? modelOf(policy, floor) : policy.subtask_model;
		let rule = floor > 0 ? "F1_floor" : kind === "scout" ? "ST0_scout_at_start" : "ST1_subtask_model";
		const prompt = specPrompt(spec);
		const attempts = [];
		// The free-tier sub-task model gets 2 minutes: a quota 429 makes Pi back off and retry for minutes.
		let r = await runChild(model, prompt, ctx.cwd, model === policy.subtask_model ? 120_000 : 600_000);
		attempts.push(r);
		if (!r.ok && model === policy.subtask_model) {
			model = policy.subtask_fallback_model;
			rule = `${rule}+ST2_subtask_fallback`;
			r = await runChild(model, prompt, ctx.cwd);
			attempts.push(r);
		}
		let list = 0, paid = 0;
		for (const a of attempts) {
			const usd = costOf(prices, a.model, a.usage);
			list += usd;
			paid += prices.models[a.model]?.free_tier ? 0 : usd;
		}
		subtaskListUsd += list;
		subtaskPaidUsd += paid;
		writer(ctx).write({
			type: "subtask", kind, call: signals.calls, rule, rule_words: explain(rule), model: r.model, floor_tier: floor,
			context_given: "written spec only (no parent history); tools read, grep, find, ls", spec, spec_chars: prompt.length,
			attempts: attempts.map((a) => ({ model: a.model, ok: a.ok, calls: a.calls, usage: a.usage, usd_list: round(costOf(prices, a.model, a.usage)), pi_usd: round(a.piUsd), duration_ms: a.durationMs, error: a.error ?? null })),
			usd_list: round(list), usd_paid: round(paid), result_chars: r.text.length,
		});
		return r;
	}

	pi.registerTool({
		name: "subtask",
		label: "Sub-task",
		description:
			"Hand a self-contained investigation to a helper agent that starts with a fresh context and sees only your written spec " +
			"(not this conversation). Use it for: locating where something is defined, reading many files, running the test suite and summarising failures. " +
			"The helper cannot edit files. Put everything it needs in the spec.",
		parameters: Type.Object({
			goal: Type.String({ description: "What the helper must find out" }),
			known: Type.String({ description: "What you already know that it should not rediscover" }),
			files: Type.Array(Type.String(), { description: "Files or directories to start from" }),
			done_when: Type.String({ description: "When the helper should stop and report" }),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const r = await runSubtask(params as Spec, ctx, "tool");
			const text = r.ok ? r.text.slice(0, 8000) : `Sub-task failed (${r.error}). Continue without it.`;
			return { content: [{ type: "text", text }], details: { model: r.model } };
		},
	});
}
