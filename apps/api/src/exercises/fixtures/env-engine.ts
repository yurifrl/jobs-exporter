// A stand-in for sql-worker.ts in the engine's tests: it answers every job
// with what it sees of its environment, so a test can tell what the engine
// starts its process with (the real worker never reads the environment).
process.on("disconnect", () => process.exit(0));
process.on("message", (job: { id: number }) => {
	const keys = Object.keys(process.env).filter(
		// macOS adds this one to every process Node starts.
		(key) => key !== "__CF_USER_TEXT_ENCODING",
	);
	process.send?.({ id: job.id, type: "started", index: 0 });
	process.send?.({
		id: job.id,
		type: "outcome",
		index: 0,
		outcome: { ok: false, code: "query_failed", message: JSON.stringify(keys) },
	});
	process.send?.({ id: job.id, type: "done", heapBytes: 0, rssBytes: 0 });
});
process.send?.({ type: "ready" });
