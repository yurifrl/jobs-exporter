import { describe, expect, test } from "vitest";
import { parseRef } from "./refs.ts";

describe("parseRef", () => {
	test("parses each kind", () => {
		expect(parseRef("topic:k8s-networking/demand")).toEqual({
			kind: "demand",
			topic: "k8s-networking",
		});
		expect(parseRef("source:12")).toEqual({ kind: "source", source: 12 });
		expect(parseRef("topic:sql/mastery")).toEqual({
			kind: "weakness",
			topic: "sql",
		});
		expect(parseRef("submission:4/stage:9")).toEqual({
			kind: "interview",
			submission: 4,
			stage: 9,
		});
		expect(parseRef("debrief:7/topic:k8s-networking")).toEqual({
			kind: "debrief",
			debrief: 7,
			topic: "k8s-networking",
		});
	});

	test("malformed refs give null", () => {
		for (const ref of [
			"",
			"page",
			"source:0",
			"source:01",
			"source:12345678901",
			"topic:K8s/demand",
			"topic:a--b/demand",
			"topic:sql/other",
			"submission:4",
			"submission:4/stage:",
			" source:1",
			"debrief:0/topic:sql",
			"debrief:7",
			"debrief:7/topic:SQL",
			"debrief:7/topic:sql/x",
		]) {
			expect(parseRef(ref), ref).toBeNull();
		}
	});
});
