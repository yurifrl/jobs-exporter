import { describe, expect, test } from "vitest";
import {
	type Answer,
	gradeCheck,
	gradeLightCheck,
	parseNumber,
	referenceAnswer,
	shuffledOrder,
} from "./answers.ts";
import type { CheckProps } from "./page.ts";
import {
	exampleManifestCheck,
	exampleShellCheck,
	exampleSqlCheck,
} from "./rules.ts";

const base = {
	topic: "k8s-networking",
	why: { kind: "demand" as const, ref: "topic:k8s-networking/demand" },
	prompt: "?",
	source: 1,
	explain: "because",
};
const choice: CheckProps = {
	...base,
	kind: "choice",
	options: ["a", "b", "c"],
	correct: 1,
};
const numeric: CheckProps = {
	...base,
	kind: "numeric",
	answer: { value: 14.4, tolerance: 0.1, unit: "min" },
};
const order: CheckProps = {
	...base,
	kind: "order",
	items: ["one", "two", "three", "four"],
};

describe("gradeCheck: choice", () => {
	test("right and wrong", () => {
		expect(gradeCheck(choice, { kind: "choice", choice: 1 })).toEqual({
			kind: "choice",
			correct: true,
			chosen: 1,
			right: 1,
		});
		expect(gradeCheck(choice, { kind: "choice", choice: 2 })).toMatchObject({
			correct: false,
			chosen: 2,
		});
	});
	test("bad_choice outside the options", () => {
		expect(gradeCheck(choice, { kind: "choice", choice: 3 })).toEqual({
			invalid: "bad_choice",
		});
		expect(gradeCheck(choice, { kind: "choice", choice: -1 })).toEqual({
			invalid: "bad_choice",
		});
	});
	test("wrong_kind", () => {
		expect(gradeCheck(choice, { kind: "numeric", text: "1" })).toEqual({
			invalid: "wrong_kind",
		});
	});
});

describe("gradeCheck: numeric", () => {
	const grade = (text: string) =>
		gradeCheck(numeric, { kind: "numeric", text });
	test("exactly at the tolerance edge is right, just outside is wrong", () => {
		expect(grade("14.5")).toMatchObject({ correct: true, value: 14.5 });
		expect(grade("14.3")).toMatchObject({ correct: true });
		expect(grade("14.51")).toMatchObject({ correct: false });
	});
	test('"14,4" reads the comma as the decimal point', () => {
		expect(grade("14,4")).toMatchObject({ correct: true, value: 14.4 });
	});
	test('"14.4 min" with unit min', () => {
		expect(grade("14.4 min")).toMatchObject({ correct: true, value: 14.4 });
		expect(grade("14.4 MIN")).toMatchObject({ correct: true });
	});
	test('"1,000.5" is not_a_number', () => {
		expect(grade("1,000.5")).toEqual({ invalid: "not_a_number" });
		expect(grade("abc")).toEqual({ invalid: "not_a_number" });
	});
	test('"1e3" is a number', () => {
		expect(parseNumber("1e3")).toBe(1000);
		expect(parseNumber("1 000")).toBe(1000);
		expect(parseNumber("12%", "%")).toBe(12);
		expect(parseNumber("")).toBeNull();
	});
});

describe("gradeCheck: order", () => {
	const grade = (o: number[]) => gradeCheck(order, { kind: "order", order: o });
	test("all in place", () => {
		expect(grade([0, 1, 2, 3])).toEqual({
			kind: "order",
			correct: true,
			inPlace: 4,
			misplaced: [],
		});
	});
	test("two swapped: misplaced positions and belongsAt", () => {
		expect(grade([0, 2, 1, 3])).toEqual({
			kind: "order",
			correct: false,
			inPlace: 2,
			misplaced: [
				{ position: 1, belongsAt: 2 },
				{ position: 2, belongsAt: 1 },
			],
		});
	});
	test("not_a_permutation", () => {
		expect(grade([0, 1, 2])).toEqual({ invalid: "not_a_permutation" });
		expect(grade([0, 1, 1, 3])).toEqual({ invalid: "not_a_permutation" });
		expect(grade([0, 1, 2, 4])).toEqual({ invalid: "not_a_permutation" });
	});
});

describe("referenceAnswer", () => {
	test("is graded correct for each kind", () => {
		for (const props of [choice, numeric, order]) {
			expect(gradeCheck(props, referenceAnswer(props))).toMatchObject({
				correct: true,
			});
		}
	});
});

describe("shuffledOrder", () => {
	test("is deterministic and never the identity", () => {
		for (let n = 2; n <= 8; n++) {
			for (const key of ["a", "packet-path", "x-1", "steps", "order-3"]) {
				const first = shuffledOrder(key, n);
				expect(shuffledOrder(key, n)).toEqual(first);
				expect([...first].sort((a, b) => a - b)).toEqual(
					Array.from({ length: n }, (_, i) => i),
				);
				expect(first.every((v, i) => v === i)).toBe(false);
			}
		}
		expect(shuffledOrder("a", 1)).toEqual([0]);
	});
});

describe("the hands-on kinds in gradeCheck", () => {
	const pairs = [
		[exampleSqlCheck, { kind: "sql", query: "select 1" }],
		[exampleManifestCheck, { kind: "manifest", yaml: "a: 1" }],
		[exampleShellCheck, { kind: "shell", text: "x" }],
	] as const;

	test("another kind of answer is wrong_kind, in both directions", () => {
		for (const [props, answer] of pairs) {
			expect(gradeCheck(props, { kind: "choice", choice: 0 })).toEqual({
				invalid: "wrong_kind",
			});
			expect(gradeCheck(choice, answer)).toEqual({ invalid: "wrong_kind" });
		}
		expect(gradeCheck(exampleShellCheck, pairs[0][1])).toEqual({
			invalid: "wrong_kind",
		});
	});

	test("sql needs the server; yaml that does not parse is yaml_invalid with a line", () => {
		expect(gradeCheck(exampleSqlCheck, pairs[0][1])).toEqual({
			invalid: "needs_server",
		});
		expect(
			gradeCheck(exampleManifestCheck, {
				kind: "manifest",
				yaml: "a: 1\na: 2",
			}),
		).toMatchObject({ invalid: "yaml_invalid", line: 2 });
	});

	test("every reference answer of the examples is graded correct (sql aside)", () => {
		for (const props of [exampleManifestCheck, exampleShellCheck]) {
			expect(gradeCheck(props, referenceAnswer(props))).toMatchObject({
				correct: true,
			});
		}
	});
});

describe("gradeLightCheck", () => {
	test("grades choice, numeric and order as gradeCheck does", () => {
		const cases: [CheckProps, Answer][] = [
			[choice, { kind: "choice", choice: 1 }],
			[choice, { kind: "choice", choice: 7 }],
			[numeric, { kind: "numeric", text: "14,4" }],
			[numeric, { kind: "numeric", text: "x" }],
			[order, { kind: "order", order: [1, 0, 2, 3] }],
			[order, { kind: "sql", query: "select 1" }],
		];
		for (const [props, answer] of cases) {
			if (
				props.kind !== "choice" &&
				props.kind !== "numeric" &&
				props.kind !== "order"
			)
				throw new Error("a light check");
			const { topic: _t, why: _w, source: _s, ...content } = props;
			expect(gradeLightCheck(content, answer)).toEqual(
				gradeCheck(props, answer),
			);
		}
	});
});
