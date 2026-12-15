import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		environment: "node",
		include: ["src/**/*.test.ts", "test/**/*.test.ts"],
		// Temporal's worker loads a native module that cannot be shared between
		// worker threads, so each test file runs in its own child process.
		pool: "forks",
		// Test files share one machine and each may start a Temporal test
		// server; run them one after another.
		fileParallelism: false,
		testTimeout: 60_000,
		hookTimeout: 120_000,
	},
});
