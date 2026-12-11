// Probe: does a model change during an agent run take effect at the next LLM call?
// Run by scripts/next_call_probe.sh. Two mechanisms:
//   PROBE=route   : virtual model probe/alternate returns Haiku, Sonnet, Haiku, ... per request.
//   PROBE=setmodel: start on Haiku; after the first tool call finishes, pi.setModel(Sonnet).
// The session log records which physical model answered each call.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const HAIKU = "claude-haiku-5-5", SONNET = "claude-sonnet-5-5";

export default function (pi: ExtensionAPI) {
	let n = 0;
	pi.registerVirtualModel({
		provider: "probe",
		id: "alternate",
		name: "Probe alternate",
		route(request, ctx) {
			const id = n++ % 2 === 0 ? HAIKU : SONNET;
			console.error(`PROBE route call=${n - 1} reason=${request.reason} -> ${id}`);
			return { model: ctx.modelRegistry.find("anthropic", id)!, thinkingLevel: request.thinkingLevel };
		},
	});
	let switched = false;
	pi.on("tool_execution_end", async (_e, ctx) => {
		if (process.env.PROBE !== "setmodel" || switched) return;
		switched = true;
		const ok = await pi.setModel(ctx.modelRegistry.find("anthropic", SONNET)!);
		console.error(`PROBE setModel(${SONNET}) after first tool -> ${ok}`);
	});
}
