// The one interface every decision engine implements. An engine only advises:
// the policy (decide.ts) makes the decision and applies floors after it.
import type { Features } from "../signals.ts";

export interface EngineInput {
	features: Features;
	currentTier: number;
	maxTier: number;
	taskExcerpt: string;     // first part of the task text (untrusted)
	signal?: AbortSignal;
}

export interface Advice {
	tier: number;            // suggested tier (1 = cheapest)
	effort: "default";       // the router never changes effort (policy rule E1)
	confidence: number;      // 0..1
	reason: string;
	costUsd: number;         // what asking the engine cost (0 for the rules engine)
}

export interface Engine {
	name: string;
	suggest(input: EngineInput): Promise<Advice>;
}
