// Engine 1: no LLM. Scores the task text at the start and the run signals afterwards.
import type { Advice, Engine, EngineInput } from "./types.ts";

export const rulesEngine: Engine = {
	name: "rules",
	async suggest({ features: f, currentTier, maxTier }: EngineInput): Promise<Advice> {
		const clamp = (t: number) => Math.max(1, Math.min(maxTier, t));
		if (f.call === 0) {
			// Start: small, single-file, no traceback -> cheap; long or many files -> strong.
			if (f.taskChars < 700 && f.taskFilesMentioned <= 1 && !f.taskHasTraceback)
				return { tier: 1, effort: "default", confidence: 0.65, reason: "short task, at most one file named", costUsd: 0 };
			if (f.taskChars > 3500 || f.taskFilesMentioned >= 4)
				return { tier: maxTier, effort: "default", confidence: 0.65, reason: "long task or many files named", costUsd: 0 };
			return { tier: 2, effort: "default", confidence: 0.5, reason: "medium-sized task", costUsd: 0 };
		}
		// During the run: a struggle score from the signals.
		const struggle =
			0.25 * f.failedCommandsInWindow +
			0.5 * f.failingTestsAfterEdit +
			(f.maxEditsSameFile >= 3 ? 0.5 : 0) +
			(f.callsSinceProgress >= 10 ? 0.5 : 0);
		if (struggle >= 1)
			return { tier: clamp(currentTier + 1), effort: "default", confidence: Math.min(0.9, 0.5 + struggle / 4), reason: `struggle score ${struggle.toFixed(2)}`, costUsd: 0 };
		if (f.lastTestPassedAfterEdit)
			return { tier: clamp(currentTier - 1), effort: "default", confidence: 0.6, reason: "tests pass after an edit", costUsd: 0 };
		return { tier: currentTier, effort: "default", confidence: 0.5, reason: "no strong signal", costUsd: 0 };
	},
};
