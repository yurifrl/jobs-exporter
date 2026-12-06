// The study package repeats the contract's callers and the tracker's stages,
// because packages never import each other. The API imports all three, so it
// checks they agree.

import { expect, test } from "bun:test";
import * as blocks from "@exporter/blocks";
import * as contract from "@exporter/contract";
import * as runs from "@exporter/runs";
import * as study from "@exporter/study";
import * as submissions from "@exporter/submissions";

test("the study package's callers, stages and tiers are the contract's and the tracker's", () => {
	expect([...study.STARTED_BY]).toEqual([...contract.STARTED_BY]);
	expect([...study.AI_CALLERS]).toEqual([...contract.AI_CALLERS]);
	expect([...study.ATTENDED]).toEqual([...runs.ATTENDED]);
	expect([...study.STAGES]).toEqual([...submissions.STAGES]);
	expect([...study.STAGES]).toEqual([...contract.STAGES]);
	expect([...study.SOURCE_TIERS]).toEqual([...contract.STUDY_SOURCE_TIERS]);
	expect([...study.FLAG_RESOLUTIONS]).toEqual([...contract.FLAG_RESOLUTIONS]);
	expect([...study.RATINGS]).toEqual([...contract.STUDY_RATINGS]);
	expect([...study.DATASET_KINDS]).toEqual([...contract.STUDY_DATASET_KINDS]);
	expect([...study.DATASET_KINDS]).toEqual([...blocks.DATASET_KINDS]);
	// ST6: round kinds and outcomes.
	expect([...study.ROUND_KINDS]).toEqual([...contract.ROUND_KINDS]);
	expect([...study.OUTCOMES]).toEqual([...contract.OUTCOMES]);
	expect(
		[...study.PROBE_KINDS].every((k) => contract.CV_KINDS.includes(k)),
	).toBe(true);
});

test("the study package's entry groups and home components are the contract's", () => {
	expect([...study.ENTRY_GROUPS]).toEqual([...contract.ENTRY_GROUPS]);
	expect([...study.HOME_COMPONENTS]).toEqual([...contract.HOME_COMPONENTS]);
});

test("the contract's dataset cap is the blocks package's", () => {
	expect(contract.STUDY_PATCH_VALUE_MAX).toBe(blocks.DATASET_CHARS_MAX);
});

test("the contract's page element cap is the blocks package's", () => {
	expect(contract.STUDY_PAGE_ELEMENTS_MAX).toBe(blocks.limits.elements);
	const op = { op: "test", path: "/elements/page", value: 1 };
	const ops = (n: number) => ({
		topic: "k8s-networking",
		ops: Array.from({ length: n }, () => op),
	});
	const parse = (n: number) =>
		contract.StudyPatchPageInput.safeParse(ops(n)).success;
	expect(parse(blocks.PATCH_OPS_MAX)).toBe(true);
	expect(parse(blocks.PATCH_OPS_MAX + 1)).toBe(false);
});
