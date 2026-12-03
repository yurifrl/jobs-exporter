/**
 * An incident drill's pure functions (ST4, L11): the runs it allows, the
 * grade of one run against its rubric, its best run, and the structure rules
 * the page check runs. The page grades a run with `gradeDrill` for instant
 * feedback, and the API records the verdict of the same function.
 *
 * A run starts at `steps[0]`; on each step one option is picked, and its
 * `next` names the following step (left out, the drill ends). The run's hits
 * are the union of its options' `hits`; a rubric rule is met when every tag
 * it `needs` is hit, and the score is the number of rules met.
 */
import {
	type DrillProps,
	type DrillStep,
	type PageProblem,
	problem,
} from "./page.ts";
import type { RefusalCode } from "./rules.ts";

/** The most runs a drill has: the gate walks every one. */
export const DRILL_PATHS_MAX = 256;
/** The most decisions on any run. */
export const DRILL_DECISIONS_MAX = 6;

export type DrillGrade = "good" | "meh" | "bad";
export type DrillAnswer = { kind: "drill"; choices: number[] };
export type DrillVerdict = {
	kind: "drill";
	/** `score === max`. */
	correct: boolean;
	score: number;
	max: number;
	/** The step keys visited, in order. */
	path: string[];
	/** The grade of each option picked. */
	grades: DrillGrade[];
	rubric: { key: string; met: boolean }[];
};
export type DrillInvalid = {
	invalid: "bad_choice" | "drill_unfinished" | "drill_past_end" | "wrong_kind";
};

type Run = { choices: number[]; path: string[]; grades: DrillGrade[] };

function stepMap(props: DrillProps): Map<string, DrillStep> {
	const steps = new Map<string, DrillStep>();
	for (const step of props.steps)
		if (!steps.has(step.key)) steps.set(step.key, step);
	return steps;
}

/** The rubric verdict of a set of hits. */
function scoreHits(props: DrillProps, hits: Set<string>) {
	const rubric = props.rubric.map((rule) => ({
		key: rule.key,
		met: rule.needs.every((tag) => hits.has(tag)),
	}));
	return { rubric, score: rubric.filter((r) => r.met).length };
}

function hitsOf(props: DrillProps, run: Run): Set<string> {
	const steps = stepMap(props);
	const hits = new Set<string>();
	run.path.forEach((key, i) => {
		const option = steps.get(key)?.options[run.choices[i] as number];
		for (const tag of option?.hits ?? []) hits.add(tag);
	});
	return hits;
}

/**
 * Every run from steps[0], depth first, options in order; at most
 * `limit + 1` runs. An option whose `next` names no step, or a step already
 * on the run (a cycle), ends the run there: the rules refuse both, and this
 * stays finite on any input.
 */
function walkRuns(props: DrillProps, limit: number): Run[] {
	const steps = stepMap(props);
	const runs: Run[] = [];
	const first = props.steps[0];
	if (!first) return runs;
	const visit = (step: DrillStep, run: Run) => {
		for (const [i, option] of step.options.entries()) {
			if (runs.length > limit) return;
			const next =
				option.next === undefined ? undefined : steps.get(option.next);
			const here: Run = {
				choices: [...run.choices, i],
				path: [...run.path, step.key],
				grades: [...run.grades, option.grade],
			};
			if (next && !here.path.includes(next.key)) visit(next, here);
			else runs.push(here);
		}
	};
	visit(first, { choices: [], path: [], grades: [] });
	return runs;
}

/** Every run from steps[0] to the end, depth first, options in order; stops after limit + 1 runs. */
export function drillPaths(
	props: DrillProps,
	limit = DRILL_PATHS_MAX,
): { choices: number[]; score: number }[] {
	return walkRuns(props, limit).map((run) => ({
		choices: run.choices,
		score: scoreHits(props, hitsOf(props, run)).score,
	}));
}

/** The first full-marks run in drillPaths order (the skill's self-test and "show me the best run"); empty when none. */
export function bestPath(props: DrillProps): number[] {
	const max = props.rubric.length;
	return drillPaths(props).find((run) => run.score === max)?.choices ?? [];
}

/** The most decisions on any run. */
export function longestRun(props: DrillProps): number {
	return Math.max(
		0,
		...walkRuns(props, DRILL_PATHS_MAX).map((r) => r.choices.length),
	);
}

/**
 * The steps a run visits from steps[0]: one per choice, then the step the
 * last choice leads to (not answered yet). `ended` once a choice names no
 * next step, or one already on the run (as walkRuns reads it). A choice that
 * is not an option of its step, or one past the end, stops the walk there
 * and is named in `invalid`. `gradeDrill` and the web's drill screen both
 * read a run through it, so they cannot drift apart.
 */
export function walkDrill(
	props: DrillProps,
	choices: readonly number[],
): {
	steps: DrillStep[];
	ended: boolean;
	invalid?: "bad_choice" | "drill_past_end";
} {
	const byKey = stepMap(props);
	const steps: DrillStep[] = [];
	let step: DrillStep | undefined = props.steps[0];
	for (const choice of choices) {
		if (!step) return { steps, ended: true, invalid: "drill_past_end" };
		const option = Number.isInteger(choice) ? step.options[choice] : undefined;
		if (!option)
			return { steps: [...steps, step], ended: true, invalid: "bad_choice" };
		steps.push(step);
		const next = option.next === undefined ? undefined : byKey.get(option.next);
		step = next && !steps.some((s) => s.key === next.key) ? next : undefined;
	}
	if (step) steps.push(step);
	return { steps, ended: step === undefined };
}

/** Grades one run: its choices, one option index per step visited. */
export function gradeDrill(
	props: DrillProps,
	answer: DrillAnswer,
): DrillVerdict | DrillInvalid {
	if (answer.kind !== "drill") return { invalid: "wrong_kind" };
	const walk = walkDrill(props, answer.choices);
	if (walk.invalid) return { invalid: walk.invalid };
	if (!walk.ended) return { invalid: "drill_unfinished" };
	const run: Run = {
		choices: [...answer.choices],
		path: walk.steps.map((s) => s.key),
		grades: walk.steps.map(
			(s, i) =>
				(s.options[answer.choices[i] as number] as DrillStep["options"][number])
					.grade,
		),
	};
	const { rubric, score } = scoreHits(props, hitsOf(props, run));
	const max = props.rubric.length;
	return {
		kind: "drill",
		correct: score === max,
		score,
		max,
		path: run.path,
		grades: run.grades,
		rubric,
	};
}

/** The index of the first repeated value, or -1. */
function firstRepeat<T>(values: readonly T[]): number {
	const seen = new Set<T>();
	for (const [i, value] of values.entries()) {
		if (seen.has(value)) return i;
		seen.add(value);
	}
	return -1;
}

/** The structure problems of one Drill block; `at` is its props pointer. */
export function drillRules(at: string, props: DrillProps): PageProblem[] {
	const problems: PageProblem[] = [];
	const add = (code: RefusalCode, path: string, message: string) =>
		problems.push(problem(code, path, message));

	const stepKeys = props.steps.map((s) => s.key);
	const repeatStep = firstRepeat(stepKeys);
	if (repeatStep >= 0)
		add(
			"duplicate_key",
			`${at}/steps/${repeatStep}/key`,
			`two steps have the key "${stepKeys[repeatStep]}"`,
		);
	const ruleKeys = props.rubric.map((r) => r.key);
	const repeatRule = firstRepeat(ruleKeys);
	if (repeatRule >= 0)
		add(
			"duplicate_key",
			`${at}/rubric/${repeatRule}/key`,
			`two rubric rules have the key "${ruleKeys[repeatRule]}"`,
		);
	const repeatCard = firstRepeat(props.cards ?? []);
	if (repeatCard >= 0)
		add(
			"duplicate_item",
			`${at}/cards/${repeatCard}`,
			`card ${props.cards?.[repeatCard]} is listed twice`,
		);

	const steps = stepMap(props);
	let unknownNext = false;
	props.steps.forEach((step, s) => {
		step.options.forEach((option, o) => {
			if (option.next !== undefined && !steps.has(option.next)) {
				unknownNext = true;
				add(
					"drill_next_unknown",
					`${at}/steps/${s}/options/${o}/next`,
					`"${option.next}" is not a step of this drill`,
				);
			}
		});
		const good = step.options.filter((o) => o.grade === "good").length;
		if (good === 0 || good === step.options.length)
			add(
				"drill_step_trivial",
				`${at}/steps/${s}/options`,
				`step "${step.key}" has ${good === 0 ? "no good option" : "only good options"}; it needs at least one good move and one that is not`,
			);
	});

	// A cycle: a step reachable again from itself, over every step.
	const state = new Map<string, "open" | "done">();
	const cycle: string[] = [];
	const visit = (key: string): boolean => {
		state.set(key, "open");
		for (const option of steps.get(key)?.options ?? []) {
			const next = option.next;
			if (next === undefined || !steps.has(next)) continue;
			if (state.get(next) === "open") {
				cycle.push(next, key);
				return true;
			}
			if (!state.has(next) && visit(next)) return true;
		}
		state.set(key, "done");
		return false;
	};
	for (const key of steps.keys()) if (!state.has(key) && visit(key)) break;
	if (cycle.length > 0)
		add(
			"drill_cycle",
			`${at}/steps`,
			`step "${cycle[0]}" can be reached again from itself (through "${cycle[1]}")`,
		);

	const reached = new Set<string>();
	const reach = (key: string) => {
		if (reached.has(key)) return;
		reached.add(key);
		for (const option of steps.get(key)?.options ?? [])
			if (option.next !== undefined && steps.has(option.next))
				reach(option.next);
	};
	if (props.steps[0]) reach(props.steps[0].key);
	props.steps.forEach((step, s) => {
		if (!reached.has(step.key))
			add(
				"drill_unreachable",
				`${at}/steps/${s}`,
				`no run from "${props.steps[0]?.key}" reaches step "${step.key}"`,
			);
	});

	const hit = new Set(
		props.steps.flatMap((s) => s.options.flatMap((o) => o.hits ?? [])),
	);
	const needed = new Set(props.rubric.flatMap((r) => r.needs));
	props.steps.forEach((step, s) => {
		step.options.forEach((option, o) => {
			for (const tag of option.hits ?? [])
				if (!needed.has(tag))
					add(
						"drill_hit_unknown",
						`${at}/steps/${s}/options/${o}/hits`,
						`"${tag}" is needed by no rubric rule`,
					);
		});
	});
	props.rubric.forEach((rule, r) => {
		for (const tag of rule.needs)
			if (!hit.has(tag))
				add(
					"drill_rubric_unused",
					`${at}/rubric/${r}/needs`,
					`rule "${rule.key}" needs "${tag}", which no option hits`,
				);
	});

	const first = props.steps[0];
	if (first && props.alert.firedAt > first.at)
		add(
			"drill_time_order",
			`${at}/alert/firedAt`,
			`the alert fires at ${props.alert.firedAt}, after the first step at ${first.at}`,
		);

	// The rules over runs need a sound graph: every next known, no cycle.
	if (unknownNext || cycle.length > 0) return problems;
	const runs = walkRuns(props, DRILL_PATHS_MAX);
	if (runs.length > DRILL_PATHS_MAX) {
		add(
			"drill_too_many_paths",
			`${at}/steps`,
			`the drill has more than ${DRILL_PATHS_MAX} runs; cut options or steps (fix this first; the other drill rules over runs were not checked: run length, score and time)`,
		);
		return problems;
	}
	const long = runs.find((run) => run.choices.length > DRILL_DECISIONS_MAX);
	if (long)
		add(
			"drill_path_too_long",
			`${at}/steps`,
			`the run through ${long.path.join(" → ")} takes ${long.choices.length} decisions; at most ${DRILL_DECISIONS_MAX}`,
		);
	const late = new Set<string>();
	for (const run of runs) {
		for (let i = 1; i < run.path.length; i++) {
			const before = steps.get(run.path[i - 1] as string) as DrillStep;
			const after = steps.get(run.path[i] as string) as DrillStep;
			if (after.at < before.at && !late.has(after.key)) {
				late.add(after.key);
				add(
					"drill_time_order",
					`${at}/steps/${props.steps.indexOf(after)}/at`,
					`step "${after.key}" at ${after.at} comes after "${before.key}" at ${before.at}`,
				);
			}
		}
	}
	const max = props.rubric.length;
	const scored = runs.map((run) => ({
		run,
		...scoreHits(props, hitsOf(props, run)),
	}));
	if (!scored.some((s) => s.score === max))
		add(
			"drill_best_not_full",
			`${at}/rubric`,
			`no run meets every rubric rule; the best scores ${Math.max(0, ...scored.map((s) => s.score))} of ${max}`,
		);
	else if (scored.every((s) => s.score === max))
		add(
			"drill_no_worse_path",
			`${at}/rubric`,
			"every run meets every rubric rule; at least one run must score less",
		);
	const allGood = scored.find(
		(s) => s.run.grades.every((g) => g === "good") && s.score < max,
	);
	if (allGood) {
		const missed = allGood.rubric.filter((r) => !r.met).map((r) => r.key);
		add(
			"drill_grade_mismatch",
			`${at}/rubric`,
			`the run of good moves through ${allGood.run.path.join(" → ")} misses ${missed.map((k) => `"${k}"`).join(", ")}; good moves must earn every rule`,
		);
	}
	const freeBad = scored.find(
		(s) => s.run.grades.includes("bad") && s.score === max,
	);
	if (freeBad) {
		const i = freeBad.run.grades.indexOf("bad");
		add(
			"drill_grade_mismatch",
			`${at}/steps/${props.steps.findIndex((s) => s.key === freeBad.run.path[i])}/options/${freeBad.run.choices[i]}`,
			`the run through ${freeBad.run.path.join(" → ")} has a bad move and still scores full; a bad move must cost a rubric rule`,
		);
	}
	return problems;
}
