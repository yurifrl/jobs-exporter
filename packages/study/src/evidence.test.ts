import { describe, expect, test } from "vitest";
import { chipFor, type Evidence } from "./evidence.ts";
import { NOW, PRIMARY, submission, TZ, topicOf } from "./testsnapshot.ts";

const T = "k8s-networking";

function evidence(over: Partial<Evidence> = {}): Evidence {
	return {
		topic: topicOf(T, { demand: [1, 2] }).row,
		cited: new Set([PRIMARY.id]),
		sources: new Map([[PRIMARY.id, PRIMARY]]),
		mastery: 0.5,
		tracked: new Map([
			[1, submission(1, "interviewing", "Acme Bank")],
			[2, submission(2, "saved")],
		]),
		interviews: new Map(),
		debriefs: new Map(),
		activeCount: 11,
		now: NOW,
		timeZone: TZ,
		...over,
	};
}

const weakness = { kind: "weakness" as const, ref: `topic:${T}/mastery` };
const demand = { kind: "demand" as const, ref: `topic:${T}/demand` };

describe("chipFor: a chip only when its ref still resolves", () => {
	test("weakness: 0.69 is a weakness, 0.70 is not, and no evidence is no chip", () => {
		expect(chipFor(weakness, evidence({ mastery: 0.69 }))).toEqual({
			kind: "weakness",
			text: "your mastery 69%",
		});
		expect(chipFor(weakness, evidence({ mastery: 0.7 }))).toBeNull();
		expect(chipFor(weakness, evidence({ mastery: null }))).toBeNull();
	});

	test("demand: never in 0 of M", () => {
		expect(chipFor(demand, evidence())).toEqual({
			kind: "demand",
			text: "in 2 of 11 of your postings",
		});
		const closed = new Map([
			[1, submission(1, "rejected")],
			[2, submission(2, "withdrawn")],
		]);
		expect(chipFor(demand, evidence({ tracked: closed }))).toBeNull();
	});

	test("source: a source that is gone or not cited is no chip", () => {
		const why = { kind: "source" as const, ref: `source:${PRIMARY.id}` };
		expect(chipFor(why, evidence())).toEqual({
			kind: "source",
			text: "source: Docs",
		});
		expect(chipFor(why, evidence({ sources: new Map() }))).toBeNull();
		expect(chipFor(why, evidence({ cited: new Set() }))).toBeNull();
	});

	test("interview: a stage that is not the submission's, or a deleted submission, is no chip", () => {
		const why = { kind: "interview" as const, ref: "submission:1/stage:10" };
		expect(chipFor(why, evidence())?.text).toBe("Acme Bank · interviewing");
		expect(
			chipFor({ kind: "interview", ref: "submission:1/stage:99" }, evidence()),
		).toBeNull();
		expect(chipFor(why, evidence({ tracked: new Map() }))).toBeNull();
	});
});
