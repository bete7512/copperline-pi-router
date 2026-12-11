// Prices the next call before any switch: stay on the current model vs switch to another.
// Inputs: the prompt (prefix) size, whether each model's cache is still warm (time since its
// last call against the cache lifetime, reset by compaction), and the prices in prices.yaml.
import type { Prices } from "./load.ts";
import { priceFor } from "./prices.ts";

/** What we know about one model's provider-side prompt cache. */
export interface CacheEntry { cachedTokens: number; lastCallAt: number }
export type CacheTracker = Record<string, CacheEntry>;

export interface CallEstimate {
	model: string;
	warm: boolean;
	cachedTokens: number;   // expected cache read
	writeTokens: number;    // expected cache write (the rest of the prompt)
	outputTokens: number;
	usd: number;
}

export interface StaySwitch {
	promptTokens: number;
	stay: CallEstimate;
	switch: CallEstimate;
	extraUsd: number;           // switch - stay, for this one call
	savingPerLaterCall: number; // stay-price minus switch-price for a typical later call (both warm)
	paybackCalls: number | null;// later calls needed to earn back extraUsd (null = never)
}

export function isWarm(prices: Prices, tracker: CacheTracker, model: string, now: number): boolean {
	const e = tracker[model];
	const p = prices.models[model];
	if (!e || !p || p.cache_ttl_s <= 0 || e.cachedTokens <= 0) return false;
	return now - e.lastCallAt < p.cache_ttl_s * 1000;
}

/** Expected cost of the next call on `model` with a prompt of `promptTokens`. */
export function estimateCall(prices: Prices, tracker: CacheTracker, model: string, promptTokens: number, outputTokens: number, now: number): CallEstimate {
	const p = prices.models[model];
	if (!p) throw new Error(`copperline: no price for ${model}`);
	const s = priceFor(p, promptTokens);
	const warm = isWarm(prices, tracker, model, now);
	const cached = warm ? Math.min(tracker[model].cachedTokens, promptTokens) : 0;
	let usd: number;
	let write: number;
	if (p.cache_ttl_s <= 0 || promptTokens < p.min_cacheable_tokens) {
		// No cache on this model (or prompt too short): everything is billed as plain input.
		write = 0;
		usd = (promptTokens * s.input + outputTokens * s.output) / 1e6;
	} else {
		write = promptTokens - cached;
		usd = (cached * s.cache_read + write * s.cache_write + outputTokens * s.output) / 1e6;
	}
	return { model, warm, cachedTokens: cached, writeTokens: write, outputTokens, usd };
}

/**
 * Stay vs switch for the next call, plus how many later calls a switch needs to pay back.
 * A later call is assumed to re-read the whole prompt from cache and write `newTokensPerCall`.
 */
export function stayVsSwitch(
	prices: Prices, tracker: CacheTracker, current: string, target: string,
	promptTokens: number, outputTokens: number, newTokensPerCall: number, now: number,
): StaySwitch {
	const stay = estimateCall(prices, tracker, current, promptTokens, outputTokens, now);
	const sw = estimateCall(prices, tracker, target, promptTokens, outputTokens, now);
	const later = (m: string) => {
		const p = prices.models[m];
		const s = priceFor(p, promptTokens);
		if (p.cache_ttl_s <= 0) return ((promptTokens + newTokensPerCall) * s.input + outputTokens * s.output) / 1e6;
		return (promptTokens * s.cache_read + newTokensPerCall * s.cache_write + outputTokens * s.output) / 1e6;
	};
	const saving = later(current) - later(target);
	const extra = sw.usd - stay.usd;
	const payback = extra <= 0 ? 0 : saving > 0 ? Math.ceil(extra / saving) : null;
	return { promptTokens, stay, switch: sw, extraUsd: extra, savingPerLaterCall: saving, paybackCalls: payback };
}

/** After a call: the provider now holds this prompt (cached + written) for this model. */
export function recordCall(tracker: CacheTracker, model: string, reportedPromptTokens: number, now: number): void {
	tracker[model] = { cachedTokens: reportedPromptTokens, lastCallAt: now };
}

/** Compaction rewrites history: every model's cache is lost. */
export function resetAll(tracker: CacheTracker): void {
	for (const k of Object.keys(tracker)) delete tracker[k];
}
