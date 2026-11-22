// The resolution of custom sets into fetches is pure, so these tests need no
// database.

import { describe, expect, it } from "vitest";
import { resolveFetches, type SourceSet, sinceFloor } from "./sets.ts";

const T0 = new Date("2026-11-01T00:00:00Z");
const T1 = new Date("2026-11-02T00:00:00Z");
const T2 = new Date("2026-11-03T00:00:00Z");

const filter = { id: 7, cap: 250 };

function set(over: Partial<SourceSet> & { id: number }): SourceSet {
	return { filterId: null, custom: {}, cap: null, changedAt: T0, ...over };
}

describe("resolveFetches", () => {
	it("makes one fetch with the plugin's defaults when no row exists", () => {
		expect(resolveFetches(filter, [])).toEqual([
			{ setId: null, custom: {}, cap: 250, changedAt: null },
		]);
	});

	it("ignores the rows of other filters", () => {
		const other = set({ id: 1, filterId: 99, custom: { locations: ["X"] } });
		expect(resolveFetches(filter, [other])).toEqual([
			{ setId: null, custom: {}, cap: 250, changedAt: null },
		]);
	});

	it("overlays the source-wide row on the defaults: one fetch, its cap first", () => {
		const wide = set({
			id: 1,
			custom: { locations: ["Brazil"] },
			cap: 80,
			changedAt: T1,
		});
		expect(resolveFetches(filter, [wide])).toEqual([
			{
				setId: null,
				custom: { locations: ["Brazil"] },
				cap: 80,
				changedAt: T1,
			},
		]);
		const noCap = set({ id: 1, custom: { locations: ["Brazil"] } });
		expect(resolveFetches(filter, [noCap])[0]?.cap).toBe(250);
	});

	it("makes one fetch per row of the filter, each row over the source-wide values", () => {
		const wide = set({
			id: 1,
			custom: { locations: ["Brazil"], extra: "a" },
			changedAt: T1,
		});
		const override = set({
			id: 5,
			filterId: 7,
			custom: { locations: ["Portugal"] },
			changedAt: T0,
		});
		const another = set({
			id: 3,
			filterId: 7,
			custom: { locations: ["Spain"], extra: "b" },
			changedAt: T2,
		});
		// In id order, whatever the order given.
		expect(resolveFetches(filter, [wide, override, another])).toEqual([
			{
				setId: 3,
				custom: { locations: ["Spain"], extra: "b" },
				cap: 250,
				changedAt: T2,
			},
			{
				setId: 5,
				custom: { locations: ["Portugal"], extra: "a" },
				cap: 250,
				// The source-wide values changed later than the row's own.
				changedAt: T1,
			},
		]);
	});

	it("takes the cap from the row, else the source-wide row, else the filter", () => {
		const wide = set({ id: 1, cap: 100 });
		const own = set({ id: 2, filterId: 7, cap: 40 });
		const bare = set({ id: 3, filterId: 7 });
		expect(resolveFetches(filter, [wide, own]).map((f) => f.cap)).toEqual([40]);
		expect(resolveFetches(filter, [wide, bare]).map((f) => f.cap)).toEqual([
			100,
		]);
		expect(resolveFetches(filter, [bare]).map((f) => f.cap)).toEqual([250]);
	});
});

describe("sinceFloor", () => {
	it("is the later of the title change and the fetch's change", () => {
		expect(sinceFloor(T1, null)).toEqual(T1);
		expect(sinceFloor(T1, T0)).toEqual(T1);
		expect(sinceFloor(T1, T2)).toEqual(T2);
	});
});
