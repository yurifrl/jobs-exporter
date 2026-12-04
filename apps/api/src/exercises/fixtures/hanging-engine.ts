// A stand-in for sql-worker.ts in the engine's tests: it starts, then never
// answers a job, and holds its process busy so only a kill stops it.
process.on("message", () => {
	const until = Date.now() + 60_000;
	while (Date.now() < until) {}
});
process.send?.({ type: "ready" });
