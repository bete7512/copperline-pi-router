// One JSONL line per routing decision, plus a few event lines (plugin loaded, compaction, 429,
// sub-task, receipt). The task outcome is not known inside Pi (the tests run after Pi exits):
// scripts/collect.py fills `outcome` from Harbor's reward when copying traces into traces/.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function traceDir(): string {
	return process.env.COPPERLINE_TRACE_DIR || join(homedir(), ".pi", "agent", "copperline");
}

export class TraceWriter {
	readonly dir: string;
	readonly file: string;
	constructor(sessionId: string) {
		this.dir = traceDir();
		mkdirSync(this.dir, { recursive: true });
		this.file = join(this.dir, `decisions-${sessionId}.jsonl`);
	}
	write(record: Record<string, unknown>): void {
		appendFileSync(this.file, JSON.stringify({ ts: new Date().toISOString(), ...record }) + "\n");
	}
	writeJson(name: string, data: unknown): void {
		writeFileSync(join(this.dir, name), JSON.stringify(data, null, 2) + "\n");
	}
}

const round = (x: number, d = 6) => Math.round(x * 10 ** d) / 10 ** d;
export { round };
