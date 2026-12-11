// Cost of one call from the usage the provider reported, at the prices in prices.yaml.
import type { ModelPrice, PriceSet, Prices } from "./load.ts";

export interface Usage { input: number; output: number; cacheRead: number; cacheWrite: number }

/** Price set that applies to a request of this many prompt tokens (Haiku is 5x above 100k). */
export function priceFor(p: ModelPrice, promptTokens: number): PriceSet {
	if (p.tier && p.tier_above_tokens !== undefined && promptTokens > p.tier_above_tokens) return p.tier;
	return p;
}

export function promptTokens(u: Usage): number {
	return u.input + u.cacheRead + u.cacheWrite;
}

/** USD for one call. */
export function costOf(prices: Prices, model: string, u: Usage): number {
	const p = prices.models[model];
	if (!p) return 0;
	const s = priceFor(p, promptTokens(u));
	return (u.input * s.input + u.output * s.output + u.cacheRead * s.cache_read + u.cacheWrite * s.cache_write) / 1e6;
}

/** USD split into the three parts RESULTS.md reports. */
export function costParts(prices: Prices, model: string, u: Usage): { cached: number; uncached: number; output: number } {
	const p = prices.models[model];
	if (!p) return { cached: 0, uncached: 0, output: 0 };
	const s = priceFor(p, promptTokens(u));
	return {
		cached: (u.cacheRead * s.cache_read) / 1e6,
		uncached: (u.input * s.input + u.cacheWrite * s.cache_write) / 1e6,
		output: (u.output * s.output) / 1e6,
	};
}
