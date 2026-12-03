import { describe, expect, test } from "vitest";
import {
	bestPath,
	DRILL_PATHS_MAX,
	drillPaths,
	drillRules,
	gradeDrill,
	longestRun,
	walkDrill,
} from "./drill.ts";
import type { DrillProps } from "./page.ts";
import { exampleDrill } from "./rules.ts";

// biome-ignore lint/suspicious/noExplicitAny: tests edit arbitrary JSON
type Json = any;

const drill = (): Json => structuredClone(exampleDrill);
const AT = "/elements/checkout/props";

function codes(props: DrillProps): string[] {
	return drillRules(AT, props).map((p) => p.code);
}

/** A plain option for hand-built drills. */
const opt = (
	grade: "good" | "meh" | "bad",
	next?: string,
	hits?: string[],
): Json => ({
	text: `${grade} move`,
	short: grade,
	grade,
	consequence: "Something happens.",
	...(hits ? { hits } : {}),
	...(next ? { next } : {}),
});

describe("the three-decision drill", () => {
	test("its rules find nothing", () => {
		expect(drillRules(AT, drill())).toEqual([]);
	});

	test("drillPaths lists every run with its score, depth first", () => {
		const runs = drillPaths(drill());
		// triage: 2 options lead to mitigate (3) × close (3) = 18; the restart
		// leads to db-down (2) × mitigate (3) × close (3) = 18.
		expect(runs).toHaveLength(36);
		expect(runs[0]).toEqual({ choices: [0, 0, 0], score: 4 });
		expect(runs[1]).toEqual({ choices: [0, 0, 1], score: 2 });
		expect(runs.find((r) => r.choices.join() === "1,0,0")?.score).toBe(3);
		expect(runs.filter((r) => r.score === 4)).toHaveLength(1);
		expect(longestRun(drill())).toBe(4);
	});

	test("bestPath gives full marks", () => {
		const best = bestPath(drill());
		expect(best).toEqual([0, 0, 0]);
		const verdict = gradeDrill(drill(), { kind: "drill", choices: best });
		expect("score" in verdict && verdict.score).toBe(4);
	});

	test("gradeDrill on the best run: 4 of 4, every rule met, the path of the three steps", () => {
		expect(gradeDrill(drill(), { kind: "drill", choices: [0, 0, 0] })).toEqual({
			kind: "drill",
			correct: true,
			score: 4,
			max: 4,
			path: ["triage", "mitigate", "close"],
			grades: ["good", "good", "good"],
			rubric: [
				{ key: "changes", met: true },
				{ key: "mitigate", met: true },
				{ key: "communicate", met: true },
				{ key: "verify", met: true },
			],
		});
	});

	test("a meh first move: 3 of 4, Check recent changes not met", () => {
		const verdict = gradeDrill(drill(), {
			kind: "drill",
			choices: [1, 0, 0],
		}) as Json;
		expect(verdict.correct).toBe(false);
		expect(verdict.score).toBe(3);
		expect(verdict.grades).toEqual(["meh", "good", "good"]);
		const missed = verdict.rubric.filter((r: Json) => !r.met);
		expect(missed).toEqual([{ key: "changes", met: false }]);
		const rule = exampleDrill.rubric.find((r) => r.key === missed[0].key);
		expect(rule?.label).toBe("Check recent changes");
	});

	test("the bad restart branches to an extra step", () => {
		const verdict = gradeDrill(drill(), {
			kind: "drill",
			choices: [2, 0, 0, 0],
		}) as Json;
		expect(verdict.path).toEqual(["triage", "db-down", "mitigate", "close"]);
		expect(verdict.score).toBe(3);
		expect(verdict.grades[0]).toBe("bad");
	});

	test("bad_choice, drill_unfinished, drill_past_end, wrong_kind", () => {
		const grade = (choices: number[]) =>
			gradeDrill(drill(), { kind: "drill", choices });
		expect(grade([3, 0, 0])).toEqual({ invalid: "bad_choice" });
		expect(grade([0, -1, 0])).toEqual({ invalid: "bad_choice" });
		expect(grade([0, 0.5, 0])).toEqual({ invalid: "bad_choice" });
		expect(grade([0, 0])).toEqual({ invalid: "drill_unfinished" });
		expect(grade([])).toEqual({ invalid: "drill_unfinished" });
		expect(grade([0, 0, 0, 0])).toEqual({ invalid: "drill_past_end" });
		expect(gradeDrill(drill(), { kind: "choice", choice: 0 } as Json)).toEqual({
			invalid: "wrong_kind",
		});
	});
});

describe("drill rules", () => {
	test("duplicate_key: two steps or two rubric rules with one key", () => {
		const steps = drill();
		steps.steps[1].key = "triage";
		expect(codes(steps)).toContain("duplicate_key");
		const rubric = drill();
		rubric.rubric[1].key = "changes";
		expect(codes(rubric)).toContain("duplicate_key");
	});

	test("duplicate_item: a card listed twice", () => {
		const d = drill();
		d.cards = [21, 21];
		expect(codes(d)).toEqual(["duplicate_item"]);
	});

	test("drill_next_unknown", () => {
		const d = drill();
		d.steps[0].options[0].next = "nowhere";
		expect(codes(d)).toContain("drill_next_unknown");
	});

	test("drill_cycle: a step reachable again from itself", () => {
		const d = drill();
		d.steps[2].options[2].next = "triage";
		expect(codes(d)).toContain("drill_cycle");
		// The run rules are skipped, and nothing loops.
		expect(codes(d)).not.toContain("drill_too_many_paths");
	});

	test("drill_unreachable", () => {
		const d = drill();
		d.steps[0].options[2].next = "mitigate";
		expect(codes(d)).toEqual(["drill_unreachable"]);
	});

	test("drill_path_too_long: 7 decisions refused, 6 accepted", () => {
		// Each step's good move earns its own tag, so every bad move costs a rule.
		const chain = (n: number): Json => {
			const d = drill();
			d.steps = Array.from({ length: n }, (_, i) => ({
				key: `s${i}`,
				at: `14:${String(10 + i).padStart(2, "0")}`,
				prompt: "?",
				options: [
					opt("good", i < n - 1 ? `s${i + 1}` : undefined, [`t${i}`]),
					opt("bad", i < n - 1 ? `s${i + 1}` : undefined),
				],
			}));
			d.rubric = Array.from({ length: 6 }, (_, r) => ({
				key: `r${r}`,
				label: `Rule ${r}`,
				needs:
					r < 5
						? [`t${r}`]
						: Array.from({ length: n - 5 }, (_, j) => `t${5 + j}`),
				yes: "Yes.",
				no: "No.",
			}));
			return d;
		};
		expect(codes(chain(6))).toEqual([]);
		expect(codes(chain(7))).toEqual(["drill_path_too_long"]);
	});

	test("drill_too_many_paths: more than 256 runs", () => {
		const d = drill();
		// 4^5 runs through five steps of four options.
		d.steps = Array.from({ length: 5 }, (_, i) => ({
			key: `s${i}`,
			at: "14:10",
			prompt: "?",
			options: [
				opt(
					"good",
					i < 4 ? `s${i + 1}` : undefined,
					i === 0
						? ["changes", "rollback"]
						: i === 1
							? ["declare", "update", "verify"]
							: undefined,
				),
				opt("bad", i < 4 ? `s${i + 1}` : undefined),
				opt("meh", i < 4 ? `s${i + 1}` : undefined),
				opt("meh", i < 4 ? `s${i + 1}` : undefined),
			],
		}));
		expect(drillPaths(d)).toHaveLength(DRILL_PATHS_MAX + 1);
		expect(codes(d)).toEqual(["drill_too_many_paths"]);
		// The rules over runs stop here; the message says so.
		expect(drillRules(AT, d)[0]?.message).toContain(
			"fix this first; the other drill rules over runs were not checked",
		);
	});

	test("drill_step_trivial: no good option, or only good ones", () => {
		const none = drill();
		none.steps[0].options[0].grade = "meh";
		expect(codes(none)).toContain("drill_step_trivial");
		const all = drill();
		for (const o of all.steps[1].options) o.grade = "good";
		expect(codes(all)).toContain("drill_step_trivial");
	});

	test("drill_hit_unknown and drill_rubric_unused", () => {
		const unknown = drill();
		unknown.steps[0].options[0].hits = ["changes", "luck"];
		expect(codes(unknown)).toEqual(["drill_hit_unknown"]);
		const unused = drill();
		unused.rubric[3].needs = ["verify", "postmortem"];
		expect(codes(unused)).toContain("drill_rubric_unused");
	});

	test("drill_best_not_full: no run meets every rule", () => {
		const d = drill();
		// Declaring and verifying are now on two options of one step.
		d.steps[3].options[0].hits = ["declare", "update"];
		d.steps[3].options[1].hits = ["update", "verify"];
		expect(codes(d)).toContain("drill_best_not_full");
	});

	test("drill_no_worse_path: every run scores full", () => {
		const d = drill();
		for (const step of d.steps)
			for (const option of step.options)
				option.hits = ["changes", "rollback", "declare"];
		d.rubric = [
			{ ...d.rubric[0], needs: ["changes"] },
			{ ...d.rubric[1], needs: ["rollback", "declare"] },
		];
		expect(codes(d)).toContain("drill_no_worse_path");
	});

	test("drill_grade_mismatch: an all-good run short of full, or a bad run at full", () => {
		const short = drill();
		// Only the meh close earns every rule; the good one misses verify.
		short.steps[3].options[0].hits = ["declare", "update"];
		short.steps[3].options[1].hits = ["declare", "update", "verify"];
		expect(codes(short)).toEqual(["drill_grade_mismatch"]);
		const free = drill();
		free.steps[2].options[1].hits = ["rollback"];
		const problems = drillRules(AT, free);
		expect(problems.map((p) => p.code)).toEqual(["drill_grade_mismatch"]);
		expect(problems[0]?.path).toBe(`${AT}/steps/2/options/1`);
	});

	test("drill_time_order: a later step earlier on a run, or the alert after the first step", () => {
		const step = drill();
		step.steps[2].at = "14:06";
		// db-down (14:08) → mitigate (14:06) goes back in time.
		expect(codes(step)).toEqual(["drill_time_order"]);
		const alert = drill();
		alert.alert.firedAt = "14:06";
		expect(codes(alert)).toEqual(["drill_time_order"]);
	});

	test("every message starts with its code and never throws on odd input", () => {
		const d = drill();
		d.steps[0].options[0].next = "nowhere";
		d.steps[1].key = "triage";
		for (const p of drillRules(AT, d))
			expect(p.message.startsWith(`${p.code}: `)).toBe(true);
	});
});

describe("walkDrill", () => {
	const keys = (choices: number[]) => {
		const walk = walkDrill(exampleDrill, choices);
		return { steps: walk.steps.map((s) => s.key), ended: walk.ended };
	};

	test("no choice yet: the first step, not ended", () => {
		expect(keys([])).toEqual({
			steps: [exampleDrill.steps[0]?.key],
			ended: false,
		});
	});

	test("a whole run: the steps gradeDrill's path names, ended", () => {
		const best = bestPath(exampleDrill);
		const verdict = gradeDrill(exampleDrill, { kind: "drill", choices: best });
		if ("invalid" in verdict) throw new Error("the best run grades");
		expect(keys(best)).toEqual({ steps: verdict.path, ended: true });
	});

	test("a run partway: the steps answered and the one it leads to", () => {
		const best = bestPath(exampleDrill);
		const walk = keys(best.slice(0, 1));
		expect(walk.ended).toBe(false);
		expect(walk.steps).toHaveLength(2);
	});

	test("a choice that is no option ends the walk where it is", () => {
		expect(keys([99])).toEqual({
			steps: [exampleDrill.steps[0]?.key],
			ended: true,
		});
	});
});
