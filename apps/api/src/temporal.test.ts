import { afterAll, expect, test } from "bun:test";
import { createTemporal } from "./temporal.ts";

// A local server that accepts connections and never answers, like a
// Temporal server that hangs. No real Temporal is involved.
const silent = Bun.listen({
	hostname: "127.0.0.1",
	port: 0,
	socket: { data() {} },
});
afterAll(() => silent.stop(true));

test("a ping fails at its deadline when Temporal does not answer", async () => {
	const temporal = createTemporal(`127.0.0.1:${silent.port}`, 300);
	const started = performance.now();
	const failure = await temporal.runPing().then(
		() => undefined,
		(error: unknown) => error,
	);
	expect((failure as Error).message).toContain("did not answer in time");
	// Well before the 5 s connect timeout.
	expect(performance.now() - started).toBeLessThan(2_000);
});
