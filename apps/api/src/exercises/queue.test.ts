// The engine queue's budgets: AI callers have their own per-minute budget
// and at most half the places, so they can never refuse the owner's calls.
import { describe, expect, it } from "bun:test";
import { EngineBusy } from "@exporter/study";
import { EngineQueue } from "./queue.ts";

/** A task that runs until `release` is called. */
function held() {
	let release = () => {};
	const done = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { task: () => done, release };
}

const outcome = (p: Promise<unknown>) =>
	p.then(
		() => "served",
		(error) => (error instanceof EngineBusy ? "busy" : String(error)),
	);

describe("the engine queue", () => {
	it("lets the owner through after an AI loop used up the AI budget", async () => {
		const queue = new EngineQueue({ aiPerMinute: 30, perMinute: 60 });
		const results: string[] = [];
		for (let i = 0; i < 40; i++)
			results.push(
				await outcome(
					queue.schedule(async () => {}, { budget: "ai", evaluations: 1 }),
				),
			);
		expect(results.filter((r) => r === "served")).toHaveLength(30);
		expect(results.slice(30).every((r) => r === "busy")).toBe(true);
		expect(
			await outcome(
				queue.schedule(async () => {}, { budget: "owner", evaluations: 1 }),
			),
		).toBe("served");
	});

	it("gives AI callers at most half the places, so 8 AI loads at once do not block a page call", async () => {
		const queue = new EngineQueue({ capacity: 8 });
		const gate = held();
		const ai = Array.from({ length: 8 }, () =>
			outcome(queue.schedule(gate.task, { budget: "ai", evaluations: 1 })),
		);
		const page = outcome(
			queue.schedule(async () => {}, { budget: "owner", evaluations: 1 }),
		);
		gate.release();
		const results = await Promise.all(ai);
		expect(results.filter((r) => r === "served")).toHaveLength(4);
		expect(results.filter((r) => r === "busy")).toHaveLength(4);
		expect(await page).toBe("served");
	});

	it("counts a call's evaluations when it starts, not when a wait ends in a refusal", async () => {
		const queue = new EngineQueue({ waitMs: 50, perMinute: 2 });
		const gate = held();
		const first = queue.schedule(gate.task, { budget: "none" });
		expect(
			await outcome(
				queue.schedule(async () => {}, { budget: "owner", evaluations: 2 }),
			),
		).toBe("busy");
		gate.release();
		await first;
		expect(
			await outcome(
				queue.schedule(async () => {}, { budget: "owner", evaluations: 2 }),
			),
		).toBe("served");
	});

	it("does not count uncounted calls (the owner's page gates)", async () => {
		const queue = new EngineQueue({ perMinute: 1 });
		for (let i = 0; i < 5; i++)
			expect(
				await outcome(
					queue.schedule(async () => {}, { budget: "none", evaluations: 3 }),
				),
			).toBe("served");
	});
});
