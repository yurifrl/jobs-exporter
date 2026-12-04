// A stand-in for sql-worker.ts in the engine's tests: it never says it is
// ready, and holds its process busy so only a kill stops it.
const until = Date.now() + 60_000;
while (Date.now() < until) {}
