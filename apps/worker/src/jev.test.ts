// Jev's client on Bun, where the worker runs (D58). The TypeSafe SDK reads
// every response in a way Bun refuses ("Body already used"); `createJev`
// works around it (rereadable in @exporter/classify). These tests run on Bun
// (`bunx --bun vitest`), so they fail if the workaround goes.

import { createJev } from "@exporter/classify";
import { describe, expect, it } from "vitest";

const question = {
	q: { type: "noul" as const, instructions: "Is it remote?" },
};

function json(
	body: unknown,
	status = 200,
	headers: Record<string, string> = {},
) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json", ...headers },
	});
}

const answer = {
	model: "typesafe/jev-1.14-20261014",
	answers: { q: { type: "noul", noul: 0.9 } },
	usage: { input_tokens: 12 },
};

describe("createJev on Bun", () => {
	it("reads an answer", async () => {
		const jev = createJev({ apiKey: "k", fetch: async () => json(answer) });
		const result = await jev.systemOne({
			state: { a: "b" },
			questions: question,
		});
		expect(result.answers).toEqual(answer.answers);
	});

	it("retries a rate limit and a server error, then reads the answer", async () => {
		for (const status of [429, 500]) {
			let calls = 0;
			const jev = createJev({
				apiKey: "k",
				fetch: async () => {
					calls += 1;
					return calls === 1
						? json({ error: { message: "slow down" } }, status, {
								"retry-after": "0",
							})
						: json(answer);
				},
			});
			const result = await jev.systemOne({
				state: { a: "b" },
				questions: question,
			});
			expect([status, calls, result.usage.input_tokens]).toEqual([
				status,
				2,
				12,
			]);
		}
	});

	it("reports a refused key with the provider's message", async () => {
		const jev = createJev({
			apiKey: "bad",
			fetch: async () =>
				json({ error: { message: "No auth credentials found" } }, 401),
		});
		await expect(
			jev.systemOne({ state: { a: "b" }, questions: question }),
		).rejects.toThrow("No auth credentials found");
	});
});
