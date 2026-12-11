// Loads policy.yaml and prices.yaml. Fails closed: any missing, unknown or invalid key throws,
// so the plugin refuses to start instead of running with a default (scenario floor-goes-missing).
import { createRequire } from "node:module";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

export interface Floor { path: string; min_tier: number }
export interface AllowedModel { model: string; tier: number }

export interface Policy {
	version: string;
	engine: "rules" | "llm";
	engine_min_confidence: number;
	allowed_models: AllowedModel[];
	pinned_model: string;
	start_tier: number;
	subtask_model: string;
	subtask_fallback_model: string;
	scout_at_start: boolean;
	cost_ceiling_per_task_usd: number;
	latency_target_s: number;
	floors: Floor[];
	step_up: {
		S1_failed_commands: { count: number; window_calls: number };
		S2_failing_tests: { count: number };
		S3_repeated_edits: { same_file: number };
		S4_no_progress: { calls: number };
	};
	step_down: {
		D1_tests_pass: boolean;
		L1_slow_calls: { window_calls: number };
	};
	no_switch: {
		N1_must_pay_back: { payback_calls: number };
		N2_cooldown_calls: number;
		N3_max_switches: number;
		T1_cold_cache_is_free: boolean;
	};
	effort: { E1_keep_default: boolean };
}

export interface PriceSet { input: number; output: number; cache_read: number; cache_write: number }
export interface ModelPrice extends PriceSet {
	cache_ttl_s: number;
	min_cacheable_tokens: number;
	tier_above_tokens?: number;
	tier?: PriceSet;
	free_tier?: boolean;
}
export interface Prices { checked: string; models: Record<string, ModelPrice> }

/** Pi bundles `yaml` but does not expose it to extensions; load Pi's own copy. */
export function loadYamlParser(): (text: string) => unknown {
	const candidates: string[] = [];
	if (process.env.PI_PACKAGE_DIR) candidates.push(join(process.env.PI_PACKAGE_DIR, "package.json"));
	try {
		if (process.argv[1]) candidates.push(realpathSync(process.argv[1]));
	} catch {}
	candidates.push(
		join(dirname(process.execPath), "..", "lib", "node_modules", "@earendil-works", "pi-coding-agent", "package.json"),
	);
	for (const from of candidates) {
		try {
			const mod = createRequire(from)("yaml") as { parse: (t: string) => unknown };
			if (typeof mod.parse === "function") return mod.parse;
		} catch {}
	}
	throw new Error("copperline: cannot find a YAML parser (Pi's bundled 'yaml'); refusing to start");
}

function fail(file: string, msg: string): never {
	throw new Error(`copperline: invalid ${file}: ${msg}; refusing to start`);
}

type Spec = "string" | "number" | "boolean" | { [k: string]: Spec } | ["array", Spec];

const POLICY_SPEC: { [k: string]: Spec } = {
	version: "string",
	engine: "string",
	engine_min_confidence: "number",
	allowed_models: ["array", { model: "string", tier: "number" }],
	pinned_model: "string",
	start_tier: "number",
	subtask_model: "string",
	subtask_fallback_model: "string",
	scout_at_start: "boolean",
	cost_ceiling_per_task_usd: "number",
	latency_target_s: "number",
	floors: ["array", { path: "string", min_tier: "number" }],
	step_up: {
		S1_failed_commands: { count: "number", window_calls: "number" },
		S2_failing_tests: { count: "number" },
		S3_repeated_edits: { same_file: "number" },
		S4_no_progress: { calls: "number" },
	},
	step_down: { D1_tests_pass: "boolean", L1_slow_calls: { window_calls: "number" } },
	no_switch: {
		N1_must_pay_back: { payback_calls: "number" },
		N2_cooldown_calls: "number",
		N3_max_switches: "number",
		T1_cold_cache_is_free: "boolean",
	},
	effort: { E1_keep_default: "boolean" },
};

/** Every key in the spec must be present with the right type; no extra keys allowed. */
function check(file: string, value: unknown, spec: Spec, at: string): void {
	if (typeof spec === "string") {
		if (typeof value !== spec || (spec === "number" && !Number.isFinite(value as number)))
			fail(file, `${at} must be a ${spec}, got ${JSON.stringify(value)}`);
		return;
	}
	if (Array.isArray(spec)) {
		if (!Array.isArray(value)) fail(file, `${at} must be a list`);
		value.forEach((item, i) => check(file, item, spec[1], `${at}[${i}]`));
		return;
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) fail(file, `${at} must be a mapping`);
	const obj = value as Record<string, unknown>;
	for (const key of Object.keys(spec)) {
		if (!(key in obj)) fail(file, `missing key ${at ? at + "." : ""}${key}`);
		check(file, obj[key], spec[key], at ? `${at}.${key}` : key);
	}
	for (const key of Object.keys(obj)) {
		if (!(key in spec)) fail(file, `unknown key ${at ? at + "." : ""}${key} (renamed field?)`);
	}
}

export function parsePolicy(text: string, parse: (t: string) => unknown, file = "policy.yaml"): Policy {
	const raw = parse(text);
	check(file, raw, POLICY_SPEC, "");
	const p = raw as Policy;
	if (p.engine !== "rules" && p.engine !== "llm") fail(file, `engine must be "rules" or "llm"`);
	if (p.allowed_models.length < 2) fail(file, "allowed_models needs at least two models");
	const tiers = new Set(p.allowed_models.map((m) => m.tier));
	if (tiers.size !== p.allowed_models.length) fail(file, "each allowed model needs its own tier");
	const maxTier = Math.max(...tiers);
	for (const f of p.floors) {
		if (!Number.isInteger(f.min_tier) || f.min_tier < 1 || f.min_tier > maxTier)
			fail(file, `floor ${f.path}: min_tier ${f.min_tier} is not an allowed tier`);
		if (!f.path) fail(file, "floor with empty path");
	}
	if (!tiers.has(p.start_tier)) fail(file, `start_tier ${p.start_tier} is not an allowed tier`);
	if (!p.allowed_models.some((m) => m.model === p.pinned_model)) fail(file, "pinned_model must be an allowed model");
	if (p.engine_min_confidence < 0 || p.engine_min_confidence > 1) fail(file, "engine_min_confidence must be 0..1");
	return p;
}

export function parsePrices(text: string, parse: (t: string) => unknown, file = "prices.yaml"): Prices {
	const raw = parse(text) as Prices;
	if (!raw || typeof raw !== "object" || typeof raw.models !== "object") fail(file, "missing models");
	for (const [id, m] of Object.entries(raw.models)) {
		for (const k of ["input", "output", "cache_read", "cache_write", "cache_ttl_s", "min_cacheable_tokens"] as const) {
			if (typeof m[k] !== "number") fail(file, `${id}.${k} must be a number`);
		}
	}
	return raw;
}

export function findConfigDir(start: string): string {
	const env = process.env.COPPERLINE_POLICY_DIR;
	if (env) return env;
	// plugin/src -> repo/policy
	const guess = join(start, "..", "..", "policy");
	if (existsSync(join(guess, "policy.yaml"))) return guess;
	return join(start, "..", "policy");
}

export function loadAll(dir: string): { policy: Policy; prices: Prices } {
	const parse = loadYamlParser();
	const policyFile = join(dir, "policy.yaml");
	const pricesFile = join(dir, "prices.yaml");
	if (!existsSync(policyFile)) throw new Error(`copperline: ${policyFile} not found; refusing to start`);
	if (!existsSync(pricesFile)) throw new Error(`copperline: ${pricesFile} not found; refusing to start`);
	const policy = parsePolicy(readFileSync(policyFile, "utf8"), parse);
	const prices = parsePrices(readFileSync(pricesFile, "utf8"), parse);
	for (const m of [...policy.allowed_models.map((a) => a.model), policy.subtask_model, policy.subtask_fallback_model]) {
		if (!prices.models[m]) throw new Error(`copperline: no price for ${m} in prices.yaml; refusing to start`);
	}
	return { policy, prices };
}
