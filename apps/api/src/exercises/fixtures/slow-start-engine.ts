// A stand-in for sql-worker.ts in the engine's tests: it is busy for 1.5 s
// before it says it is ready (as a cold PGlite is on a slow machine), then
// answers every job at once: a load loads, and each query gives one row.
const until = Date.now() + 1_500;
while (Date.now() < until) {}
process.on("disconnect", () => process.exit(0));
process.on(
	"message",
	(job: { id: number; type: string; queries?: string[] }) => {
		if (job.type === "load") {
			process.send?.({
				id: job.id,
				type: "loaded",
				error: null,
				heapBytes: 0,
				rssBytes: 0,
			});
			return;
		}
		for (const [index] of (job.queries ?? []).entries()) {
			process.send?.({ id: job.id, type: "started", index });
			process.send?.({
				id: job.id,
				type: "outcome",
				index,
				outcome: {
					ok: true,
					columns: [{ name: "n", oid: 23 }],
					rows: [["1"]],
					truncated: false,
					ms: 0,
				},
			});
		}
		process.send?.({ id: job.id, type: "done", heapBytes: 0, rssBytes: 0 });
	},
);
process.send?.({ type: "ready" });
