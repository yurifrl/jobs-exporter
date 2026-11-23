import { describe, expect, test } from "bun:test";
import { STARTED_BY_HEADER } from "@exporter/contract";
import { startedByFromHeaders } from "./startedBy.ts";

function read(value?: string) {
	return startedByFromHeaders(
		new Headers(value === undefined ? {} : { [STARTED_BY_HEADER]: value }),
	);
}

describe("reading who started an HTTP request", () => {
	test("takes page and cli from the header", () => {
		expect(read("page")).toBe("page");
		expect(read(" Page ")).toBe("page");
		expect(read("cli")).toBe("cli");
	});

	test("takes schedule, which only narrows what may run", () => {
		expect(read("schedule")).toBe("schedule");
	});

	test("takes agent, an AI caller held to every protection (the worker's agent runs)", () => {
		expect(read("agent")).toBe("agent");
		expect(read(" Agent ")).toBe("agent");
	});

	test("does not take a value only the app's own code may set", () => {
		for (const value of ["chat", "mcp", "admin", ""]) {
			expect(read(value)).toBe("cli");
		}
	});

	test("records cli when there is no header, even with an Origin", () => {
		expect(read()).toBe("cli");
		expect(
			startedByFromHeaders(new Headers({ origin: "http://localhost:4400" })),
		).toBe("cli");
	});
});
