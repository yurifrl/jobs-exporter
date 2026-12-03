import { describe, expect, it } from "bun:test";
import { parseArgs, seed } from "./study-seed.ts";

describe("parseArgs", () => {
	it("refuses to run without --api", () => {
		expect(parseArgs([])).toEqual({
			error: expect.stringContaining("--api <url> is required"),
		});
	});

	it("refuses the real app's port 4400 unless --i-know", () => {
		expect(parseArgs(["--api", "http://127.0.0.1:4400"])).toEqual({
			error: expect.stringContaining("refused: port 4400"),
		});
		expect(parseArgs(["--api", "http://127.0.0.1:4400", "--i-know"])).toEqual({
			api: "http://127.0.0.1:4400",
			interview: false,
		});
	});

	it("takes a throwaway API and --interview", () => {
		expect(parseArgs(["--api=http://127.0.0.1:4411/", "--interview"])).toEqual({
			api: "http://127.0.0.1:4411",
			interview: true,
		});
		expect(parseArgs(["--api", "ftp://x"])).toEqual({
			error: expect.stringContaining("http or https"),
		});
		expect(parseArgs(["--api", "http://x:1", "--what"])).toEqual({
			error: "unknown argument: --what",
		});
	});
});

describe("seed", () => {
	it("calls the API in the order of the writing rules", async () => {
		const calls: string[] = [];
		let nextId = 1;
		const call = async (
			command: [string, string],
			flags: Record<string, unknown>,
		) => {
			calls.push(command.join(" "));
			const list = (key: string) =>
				(flags[key] ?? []) as { title?: string; topic?: string }[];
			if (command[1] === "putSources")
				return {
					sources: list("sources").map((s) => ({
						id: nextId++,
						title: s.title,
					})),
				};
			if (command[1] === "addCards")
				return {
					cards: list("cards").map((c) => ({ id: nextId++, topic: c.topic })),
				};
			if (command[1] === "create") return { id: 42 };
			if (command[1] === "putPage") return { version: 1 };
			return {};
		};
		const done = await seed({ api: "http://x", interview: true }, call);
		expect(calls).toEqual([
			"study putSources",
			"submissions create",
			"submissions addStage",
			"study setDemand",
			"study setInterview",
			"study addCards",
			"study putPage",
		]);
		expect(done).toEqual({
			sources: 5,
			cards: 12,
			pageVersion: 1,
			submissionId: 42,
		});
	});
});
