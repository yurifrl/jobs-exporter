import { describe, expect, it } from "vitest";
import { type PipelineRow, summarise } from "./pipeline.ts";
import type { Stage } from "./tables.ts";

const NOW = new Date("2026-11-22T12:00:00Z");
const day = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);

/** A submission whose stage rows entered `daysAgo` days before NOW. */
function row(
	id: number,
	stages: [Stage, number][],
	cvRevisionId: number | null = null,
): PipelineRow {
	return {
		id,
		title: `Role ${id}`,
		companyName: `Company ${id}`,
		cvRevisionId,
		stages: stages.map(([stage, daysAgo]) => ({
			stage,
			enteredAt: day(daysAgo),
		})),
	};
}

const versions = new Map([
	[10, { id: 1, name: "Platform" }],
	[11, { id: 1, name: "Platform" }],
	[20, { id: 2, name: "Backend" }],
]);

describe("summarise", () => {
	it("gives all seven stages with zeros and no median for an empty list", () => {
		const result = summarise([], versions, NOW);
		expect(result.stages.map((s) => s.stage)).toEqual([
			"saved",
			"applied",
			"screening",
			"interviewing",
			"offer",
			"rejected",
			"withdrawn",
		]);
		expect(result.stages.every((s) => s.current === 0 && s.reached === 0)).toBe(
			true,
		);
		expect(result.stages.every((s) => s.medianDays === null)).toBe(true);
		expect(result.conversion).toEqual({
			applied: 0,
			replied: 0,
			interviewed: 0,
			offers: 0,
			rejected: 0,
			withdrawn: 0,
		});
		expect(result.byCv).toEqual([]);
		expect(result.stale).toEqual([]);
	});

	it("counts the current stage and every stage ever entered", () => {
		const result = summarise(
			[
				row(1, [["saved", 20]]),
				row(2, [
					["saved", 20],
					["applied", 10],
				]),
				row(3, [
					["saved", 20],
					["applied", 10],
					["screening", 5],
					["rejected", 1],
				]),
			],
			versions,
			NOW,
		);
		const by = Object.fromEntries(result.stages.map((s) => [s.stage, s]));
		expect(by.saved).toMatchObject({ current: 1, reached: 3 });
		expect(by.applied).toMatchObject({ current: 1, reached: 2 });
		expect(by.screening).toMatchObject({ current: 0, reached: 1 });
		expect(by.rejected).toMatchObject({ current: 1, reached: 1 });
		expect(by.offer).toMatchObject({ current: 0, reached: 0 });
	});

	it("takes the median days in a stage over the submissions that left it", () => {
		const result = summarise(
			[
				// applied for 4 days
				row(1, [
					["applied", 10],
					["screening", 6],
				]),
				// applied for 10 days
				row(2, [
					["applied", 12],
					["screening", 2],
				]),
				// applied for 7 days
				row(3, [
					["applied", 9],
					["rejected", 2],
				]),
				// still in applied: not counted
				row(4, [["applied", 30]]),
			],
			versions,
			NOW,
		);
		const applied = result.stages.find((s) => s.stage === "applied");
		expect(applied?.medianDays).toBe(7);
		// An even number of stays: the mean of the middle two, one decimal.
		const even = summarise(
			[
				row(1, [
					["applied", 10],
					["screening", 7],
				]),
				row(2, [
					["applied", 10],
					["screening", 4],
				]),
			],
			versions,
			NOW,
		);
		expect(even.stages.find((s) => s.stage === "applied")?.medianDays).toBe(
			4.5,
		);
		expect(
			even.stages.find((s) => s.stage === "screening")?.medianDays,
		).toBeNull();
	});

	it("sums the stays of a submission that entered a stage twice", () => {
		const result = summarise(
			[
				row(1, [
					["applied", 20],
					["screening", 16],
					["applied", 10],
					["interviewing", 8],
				]),
			],
			versions,
			NOW,
		);
		const applied = result.stages.find((s) => s.stage === "applied");
		expect(applied).toMatchObject({ current: 0, reached: 1, medianDays: 6 });
	});

	it("counts conversion over the submissions that ever applied", () => {
		const result = summarise(
			[
				row(1, [["saved", 20]]), // never applied: not counted
				row(2, [
					["applied", 20],
					["rejected", 15],
				]),
				row(3, [
					["applied", 20],
					["screening", 15],
					["withdrawn", 10],
				]),
				row(4, [
					["applied", 20],
					["screening", 15],
					["interviewing", 10],
					["rejected", 5],
				]),
				row(5, [
					["applied", 20],
					["screening", 15],
					["interviewing", 10],
					["offer", 5],
				]),
				// went straight to an interview
				row(6, [
					["applied", 20],
					["interviewing", 10],
				]),
				// a rejection with no applied row is not counted
				row(7, [
					["saved", 20],
					["rejected", 10],
				]),
			],
			versions,
			NOW,
		);
		expect(result.conversion).toEqual({
			applied: 5,
			replied: 4,
			interviewed: 3,
			offers: 1,
			rejected: 2,
			withdrawn: 1,
		});
	});

	it("groups by CV version, then the submissions with none", () => {
		const result = summarise(
			[
				row(1, [["saved", 5]], 10),
				row(
					2,
					[
						["applied", 20],
						["screening", 10],
					],
					11,
				), // another revision of the same version
				row(
					3,
					[
						["applied", 20],
						["offer", 3],
					],
					20,
				),
				row(4, [["applied", 20]]),
				row(5, [["saved", 2]]),
			],
			versions,
			NOW,
		);
		expect(result.byCv).toEqual([
			{
				versionId: 1,
				versionName: "Platform",
				submissions: 2,
				applied: 1,
				replied: 1,
				interviewed: 0,
				offers: 0,
			},
			{
				versionId: 2,
				versionName: "Backend",
				submissions: 1,
				applied: 1,
				replied: 1,
				interviewed: 1,
				offers: 1,
			},
			{
				versionId: null,
				versionName: null,
				submissions: 2,
				applied: 1,
				replied: 0,
				interviewed: 0,
				offers: 0,
			},
		]);
	});

	it("lists applied and screening submissions older than 14 days, oldest first", () => {
		const result = summarise(
			[
				row(1, [["applied", 14]]), // exactly 14 days: not older
				row(2, [["applied", 15]]),
				row(3, [
					["applied", 40],
					["screening", 30],
				]),
				row(4, [["interviewing", 60]]), // not a waiting stage
				row(5, [["applied", 100]]),
				row(6, [["saved", 100]]),
			],
			versions,
			NOW,
		);
		expect(result.stale).toEqual([
			{
				id: 5,
				title: "Role 5",
				company: "Company 5",
				stage: "applied",
				days: 100,
			},
			{
				id: 3,
				title: "Role 3",
				company: "Company 3",
				stage: "screening",
				days: 30,
			},
			{
				id: 2,
				title: "Role 2",
				company: "Company 2",
				stage: "applied",
				days: 15,
			},
		]);
	});

	it("lists at most 50 stale submissions", () => {
		const rows = Array.from({ length: 60 }, (_, i) =>
			row(i + 1, [["applied", 20 + i]]),
		);
		const result = summarise(rows, versions, NOW);
		expect(result.stale).toHaveLength(50);
		expect(result.stale[0]?.id).toBe(60);
	});
});
