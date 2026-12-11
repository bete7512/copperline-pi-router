// Level 2 routing: a sub-task runs in a fresh Pi process that receives only a written spec,
// not the parent's history. A fresh context has no warm cache, so another model (even another
// provider) costs nothing extra here. Based on Pi's examples/extensions/subagent (separate `pi`
// process); the spec format, read-only tools, model choice, fallback and tracing are ours.
import { spawn } from "node:child_process";

export interface Spec { goal: string; known: string; files: string[]; done_when: string }

export interface ChildResult {
	ok: boolean;
	text: string;
	model: string;
	usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
	piUsd: number;
	calls: number;
	error?: string;
	durationMs: number;
}

export function specPrompt(spec: Spec): string {
	return [
		"You are a helper with a fresh context. You only know what this spec says.",
		"Investigate and report back. You can read and search files (read, grep, find, ls) but cannot run commands or edit anything.",
		`GOAL: ${spec.goal}`,
		`WHAT THE PARENT ALREADY KNOWS: ${spec.known || "(nothing)"}`,
		`FILES TO START FROM: ${spec.files.length ? spec.files.join(", ") : "(none given)"}`,
		`DONE WHEN: ${spec.done_when}`,
		"Use at most 6 tool calls, then answer. Answer with short findings: file paths, line numbers, exact names.",
	].join("\n");
}

/** Run one child `pi` with the given model. Never throws. */
export function runChild(model: string, prompt: string, cwd: string, timeoutMs = 600_000): Promise<ChildResult> {
	const started = Date.now();
	const args = [
		process.argv[1], "--print", "--mode", "json", "--no-session", "--no-extensions", "--no-context-files",
		"--tools", "read,grep,find,ls", "--model", model, prompt,
	];
	return new Promise((resolve) => {
		const child = spawn(process.execPath, args, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
		let out = "", err = "";
		const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
		child.stdout.on("data", (d) => (out += d));
		child.stderr.on("data", (d) => (err += d));
		child.on("close", (code) => {
			clearTimeout(timer);
			const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
			let piUsd = 0, calls = 0, text = "", lastError = "";
			for (const line of out.split("\n")) {
				if (!line.startsWith("{")) continue;
				let ev: any;
				try { ev = JSON.parse(line); } catch { continue; }
				const m = ev.message;
				if (ev.type !== "message_end" || m?.role !== "assistant") continue;
				calls++;
				const u = m.usage ?? {};
				usage.input += u.input ?? 0; usage.output += u.output ?? 0;
				usage.cacheRead += u.cacheRead ?? 0; usage.cacheWrite += u.cacheWrite ?? 0;
				piUsd += u.cost?.total ?? 0;
				if (m.errorMessage) lastError = String(m.errorMessage);
				const t = (m.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
				if (t) text = t;
			}
			const ok = code === 0 && !!text && !lastError;
			resolve({ ok, text, model, usage, piUsd, calls, error: ok ? undefined : (lastError || err.slice(-500) || `exit ${code}`), durationMs: Date.now() - started });
		});
	});
}
