// A stand-in for sql-worker.ts in the engine's tests: it fails every job.
process.on("disconnect", () => process.exit(0));
process.on("message", (job: { id: number }) => {
	process.send?.({ id: job.id, type: "failed", error: "broken" });
});
process.send?.({ type: "ready" });
