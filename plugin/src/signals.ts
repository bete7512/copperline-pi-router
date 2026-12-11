// Signals read from the run itself (tool calls and their results), per LLM call.
// Seen in real Pi sessions: models often edit through bash (heredocs, sed -i), and `isError`
// only reflects the exit code, so test outcomes are read from the output text.

export interface ToolEvent { tool: string; args: Record<string, unknown>; output: string; isError: boolean }

export interface Signals {
	calls: number;                    // LLM calls so far in this task
	failedCommands: number[];         // call index of each failed shell command
	testRuns: { call: number; passed: boolean; afterEdit: boolean; nFailed: number; nPassed: number; stuck: boolean }[];
	edits: { file: string; call: number }[];
	anyEdit: boolean;
	lastProgressCall: number;         // call index of the last successful edit or passing test run
	pathsSeen: string[];              // for floors (task text + tool arguments)
	latenciesMs: number[];            // per LLM call
}

export function newSignals(): Signals {
	return { calls: 0, failedCommands: [], testRuns: [], edits: [], anyEdit: false, lastProgressCall: 0, pathsSeen: [], latenciesMs: [] };
}

const TEST_CMD = /\b(pytest|py\.test|tox|nox|unittest|manage\.py test|make test|npm test|go test|cargo test)\b/;
const BASH_WRITE = /(sed\s+-i|>\s*[\w./-]+\.\w+|\btee\b|open\([^)]*['"][wa]['"]|write_text\(|\bgit apply\b|\bpatch\b\s+-)/;
const FILE_IN_BASH = /([\w./-]+\.(py|pyi|toml|cfg|ini|txt|md|json|yaml|yml|js|ts|go|rs|java))\b/g;

/** Did a test run pass or fail, and how many tests? undefined = no test summary found. */
export function testOutcome(command: string, output: string): { passed: boolean; nFailed: number; nPassed: number } | undefined {
	const looksLikeTest = TEST_CMD.test(command) || /=+ .*(passed|failed).* =+/.test(output);
	if (!looksLikeTest) return undefined;
	const num = (re: RegExp) => { const m = output.match(re); return m ? Number(m[1]) : 0; };
	const nFailed = num(/\b(\d+) failed\b/) + num(/\b(\d+) errors?\b/);
	const nPassed = num(/\b(\d+) passed\b/);
	if (nFailed > 0 || /\bFAILED\b/.test(output) || /^FAIL/m.test(output)) return { passed: false, nFailed: Math.max(nFailed, 1), nPassed };
	if (nPassed > 0 || /^OK\b/m.test(output) || /^ok\s/m.test(output)) return { passed: true, nFailed: 0, nPassed };
	return undefined;
}

function filesWritten(tool: string, args: Record<string, unknown>): string[] {
	if (tool === "edit" || tool === "write") {
		const p = (args.path ?? args.file_path ?? args.filePath) as string | undefined;
		return p ? [p] : ["(unknown)"];
	}
	if (tool === "bash") {
		const cmd = String(args.command ?? "");
		if (!BASH_WRITE.test(cmd)) return [];
		const files = [...cmd.matchAll(FILE_IN_BASH)].map((m) => m[1]).filter((f) => !/^tests?\//.test(f));
		return files.length ? [...new Set(files)] : ["(bash)"];
	}
	return [];
}

export function pathsIn(text: string): string[] {
	return [...text.matchAll(/[\w.-]+(?:\/[\w.-]+)+\/?/g)].map((m) => m[0]);
}

/** Update signals after one finished tool call. */
export function onTool(s: Signals, e: ToolEvent): void {
	const call = s.calls;
	const cmd = e.tool === "bash" ? String(e.args.command ?? "") : "";
	for (const v of Object.values(e.args)) if (typeof v === "string") s.pathsSeen.push(...pathsIn(v));

	const written = e.isError ? [] : filesWritten(e.tool, e.args);
	for (const f of written) {
		s.edits.push({ file: f, call });
		s.anyEdit = true;
		s.lastProgressCall = call;
	}
	if (e.tool === "bash") {
		const outcome = testOutcome(cmd, e.output);
		if (outcome !== undefined) {
			// A failing run is "stuck" when it has more failures than the lowest count seen so far
			// (failures already in the repository do not count) and shows no progress against the
			// previous run (failures not down, passes not up). The first run is the baseline.
			const prev = s.testRuns.at(-1);
			const minFailed = s.testRuns.length ? Math.min(...s.testRuns.map((t) => t.nFailed)) : Infinity;
			const stuck = !outcome.passed && !!prev && outcome.nFailed > minFailed &&
				outcome.nFailed >= prev.nFailed && outcome.nPassed <= prev.nPassed;
			s.testRuns.push({ call, passed: outcome.passed, afterEdit: s.anyEdit, nFailed: outcome.nFailed, nPassed: outcome.nPassed, stuck });
			if (outcome.passed || !stuck) s.lastProgressCall = call;
		} else if (e.isError) {
			s.failedCommands.push(call);
		}
	}
}

/** Numbers the engines and the policy read. Counts start after `since` (the last switch). */
export interface Features {
	call: number;
	failedCommandsInWindow: number;
	failingTestsAfterEdit: number;   // failing test runs after an edit that show no progress
	lastTestPassedAfterEdit: boolean;
	maxEditsSameFile: number;
	callsSinceProgress: number;
	medianLatencyS: number;
	latencySamples: number;
	taskChars: number;
	taskHasTraceback: boolean;
	taskFilesMentioned: number;
}

export function features(s: Signals, windowCalls: number, latencyWindow: number, task: string, since = -1): Features {
	const after = (c: number) => c > since;
	const tests = s.testRuns.filter((t) => after(t.call));
	const lastTest = tests.at(-1);
	const perFile: Record<string, number> = {};
	for (const e of s.edits) if (after(e.call)) perFile[e.file] = (perFile[e.file] ?? 0) + 1;
	const recent = s.latenciesMs.slice(-latencyWindow).sort((a, b) => a - b);
	const median = recent.length ? recent[Math.floor(recent.length / 2)] / 1000 : 0;
	return {
		call: s.calls,
		failedCommandsInWindow: s.failedCommands.filter((c) => after(c) && c > s.calls - windowCalls).length,
		failingTestsAfterEdit: tests.filter((t) => t.afterEdit && t.stuck).length,
		lastTestPassedAfterEdit: !!lastTest && lastTest.afterEdit && lastTest.passed,
		maxEditsSameFile: Math.max(0, ...Object.values(perFile)),
		callsSinceProgress: s.calls - Math.max(s.lastProgressCall, since),
		medianLatencyS: median,
		latencySamples: recent.length,
		taskChars: task.length,
		taskHasTraceback: /Traceback \(most recent call last\)|^\s+File ".*", line \d+/m.test(task),
		taskFilesMentioned: new Set(pathsIn(task).filter((p) => /\.\w+$/.test(p))).size,
	};
}
