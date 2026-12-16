import { describe, expect, test } from "vitest";
import { gradeCheck, referenceAnswer } from "./answers.ts";
import { checkDataset } from "./dataset.ts";
import { checkPage } from "./page.ts";
import {
	examplePage,
	exampleShellCheck,
	exampleShellDataset,
} from "./rules.ts";
import {
	gradeShell,
	runShell,
	type ShellDataset,
	shellDatasetRules,
} from "./shell.ts";

const dataset: ShellDataset = {
	host: "bastion",
	user: "user",
	cwd: "~",
	commands: [
		{ match: "echo hi", output: "hi" },
		{
			match: "ls {-l,-a} *",
			output: "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight",
		},
		{ match: "run **", output: "ran", exit: 3 },
		{
			match: "svc status",
			output: "alpha\nbeta\nAlpha two\ngamma\ndelta\nbeta two",
		},
	],
	fallbacks: [{ program: "svc", output: "svc: bad subcommand" }],
};
const out = (line: string, history?: string[]) =>
	runShell(dataset, line, history);

describe("runShell: the table", () => {
	test("a literal match, with spaces collapsed", () => {
		expect(out("echo   hi")).toEqual({ output: "hi", exit: 0 });
	});

	test("* is any one token; {a,b} is either", () => {
		expect(out("ls -l foo").output).toContain("one");
		expect(out("ls -a foo").output).toContain("one");
		expect(out("ls -x foo").exit).toBe(1);
		expect(out("ls -l").exit).toBe(1);
		expect(out("ls -l foo bar").exit).toBe(1);
	});

	test("** matches the rest, zero or more tokens, and the exit code comes from the entry", () => {
		expect(out("run")).toEqual({ output: "ran", exit: 3 });
		expect(out("run a b c d")).toEqual({ output: "ran", exit: 3 });
	});

	test("quotes keep a token whole, and 2>&1 is dropped", () => {
		expect(out('echo "hi"')).toEqual({ output: "hi", exit: 0 });
		expect(out("echo hi 2>&1").output).toBe("hi");
		expect(out("run 'a b' c").output).toBe("ran");
	});

	test("an unknown program: command not found, exit 127", () => {
		expect(out("frobnicate now")).toEqual({
			output: "bash: frobnicate: command not found",
			exit: 127,
		});
	});

	test("a known program with other arguments: its fallback, or a generic error", () => {
		expect(out("svc restart")).toEqual({
			output: "svc: bad subcommand",
			exit: 1,
		});
		expect(out("echo nope")).toEqual({
			output: "error: unknown command or arguments",
			exit: 1,
		});
	});

	test("an empty line prints nothing", () => {
		expect(out("")).toEqual({ output: "", exit: 0 });
		expect(out("   ")).toEqual({ output: "", exit: 0 });
	});

	test("an unterminated quote and an empty pipe segment are shell errors", () => {
		expect(out('echo "hi').exit).toBe(2);
		expect(out("echo hi |").exit).toBe(2);
		expect(out("| grep a").exit).toBe(2);
	});

	test("more than 3 pipes is refused", () => {
		expect(out("svc status | head 5 | head 4 | head 3").exit).toBe(0);
		expect(
			out("svc status | head 5 | head 4 | head 3 | head 2").output,
		).toContain("at most 3 pipes");
	});
});

describe("runShell: filters", () => {
	const run = (filter: string) => out(`svc status | ${filter}`);

	test("grep prints matching lines, exit 1 when none", () => {
		expect(run("grep beta")).toEqual({ output: "beta\nbeta two", exit: 0 });
		expect(run("grep nothing")).toEqual({ output: "", exit: 1 });
		expect(run('grep "beta two"').output).toBe("beta two");
	});

	test("grep -i, -v", () => {
		expect(run("grep alpha").output).toBe("alpha");
		expect(run("grep -i alpha").output).toBe("alpha\nAlpha two");
		expect(run("grep -v beta").output).toBe("alpha\nAlpha two\ngamma\ndelta");
		expect(run("grep -iv alpha").output).toBe("beta\ngamma\ndelta\nbeta two");
	});

	test("grep -A, -B, -C, attached or apart, with -- between groups", () => {
		expect(run("grep -A1 gamma").output).toBe("gamma\ndelta");
		expect(run("grep -A 1 gamma").output).toBe("gamma\ndelta");
		expect(run("grep -B1 gamma").output).toBe("Alpha two\ngamma");
		expect(run("grep -C1 gamma").output).toBe("Alpha two\ngamma\ndelta");
		expect(run("grep -A1 alpha -A1").exit).toBe(0);
		expect(run("grep -B1 -A0 'beta'").output).toBe(
			"alpha\nbeta\n--\nalpha\nbeta two".replace(
				"alpha\nbeta two",
				"delta\nbeta two",
			),
		);
		expect(run("grep -A21 gamma").output).toBe(
			"grep: context is at most 20 lines",
		);
	});

	test("grep -E and other options: only fixed strings", () => {
		expect(run("grep -E 'a|b'").output).toBe(
			"grep: only fixed strings in this simulator",
		);
		expect(run("grep -P a").exit).toBe(2);
		expect(run("grep -n a").output).toContain("not available");
		expect(run("grep").output).toContain("usage: grep");
	});

	test("head and tail: N, -n N, -nN, -N", () => {
		expect(run("head 2").output).toBe("alpha\nbeta");
		expect(run("head -n 2").output).toBe("alpha\nbeta");
		expect(run("head -n2").output).toBe("alpha\nbeta");
		expect(run("head -2").output).toBe("alpha\nbeta");
		expect(run("tail 2").output).toBe("delta\nbeta two");
		expect(run("tail -n 1").output).toBe("beta two");
		expect(run("tail 0").output).toBe("");
		expect(run("head").output.split("\n")).toHaveLength(6);
		expect(run("head x").exit).toBe(1);
	});

	test("wc -l counts lines", () => {
		expect(run("wc -l").output).toBe("6");
		expect(run("grep beta | wc -l").output).toBe("2");
		expect(run("wc -w").output).toContain("only wc -l");
	});

	test("any other filter: not available here", () => {
		expect(run("sort")).toEqual({
			output: "sort: not available here",
			exit: 127,
		});
		expect(run("awk '{print 1}'").output).toBe("awk: not available here");
	});
});

describe("runShell: built-ins", () => {
	test("help lists the programs and no arguments", () => {
		const { output } = out("help");
		expect(output).toBe("Programs available here:\n  echo\n  ls\n  run\n  svc");
		expect(output).not.toContain("status");
	});

	test("clear prints nothing; history lists what was typed", () => {
		expect(out("clear")).toEqual({ output: "", exit: 0 });
		expect(out("history", ["echo hi", "ls -l x"]).output).toBe(
			"   1  echo hi\n   2  ls -l x",
		);
	});

	test("help takes a pipe", () => {
		expect(out("help | grep ls").output).toBe("  ls");
	});
});

describe("gradeShell", () => {
	const props = { answer: { accept: ["Pod-9TMWZ", "9tmwz"] } };
	test("trimmed, whitespace collapsed, case folded", () => {
		expect(gradeShell(props, { text: "  pod-9tmwz " })).toEqual({
			kind: "shell",
			correct: true,
			given: "pod-9tmwz",
		});
		expect(gradeShell(props, { text: "9TMWZ" }).correct).toBe(true);
		expect(gradeShell(props, { text: "pod-2xkqp" }).correct).toBe(false);
	});

	test("caseSensitive", () => {
		const strict = { answer: { accept: ["OOMKilled"], caseSensitive: true } };
		expect(gradeShell(strict, { text: "OOMKilled" }).correct).toBe(true);
		expect(gradeShell(strict, { text: "oomkilled" }).correct).toBe(false);
	});

	test("the verdict never carries the accepted answers", () => {
		const verdict = gradeCheck(exampleShellCheck, { kind: "shell", text: "x" });
		expect(JSON.stringify(verdict)).not.toContain("9tmwz");
		expect(Object.keys(verdict)).toEqual(["kind", "correct", "given"]);
	});
});

describe("the exercises mock", () => {
	test("the mock's answer is correct and another pod's name is wrong", () => {
		expect(
			gradeCheck(exampleShellCheck, referenceAnswer(exampleShellCheck)),
		).toMatchObject({
			correct: true,
		});
		expect(
			gradeCheck(exampleShellCheck, {
				kind: "shell",
				text: "checkout-7d9f8c6b5-2xkqp",
			}),
		).toMatchObject({ correct: false });
	});

	test("its solution runs against its dataset", () => {
		expect(shellDatasetRules(exampleShellCheck, exampleShellDataset)).toEqual(
			[],
		);
		const pods = runShell(
			exampleShellDataset,
			"kubectl get pods --namespace checkout",
		);
		expect(pods.output).toContain("CrashLoopBackOff");
		const grep = runShell(
			exampleShellDataset,
			'kubectl describe pod checkout-7d9f8c6b5-9tmwz -n checkout | grep -A3 "Last State"',
		);
		expect(grep.output).toContain("OOMKilled");
		expect(grep.output).toContain("Exit Code:    137");
		expect(
			runShell(exampleShellDataset, "kubectl delete pod x").output,
		).toContain("simulated cluster");
		expect(
			runShell(exampleShellDataset, "kubectl get pods -n kube-system").exit,
		).toBe(1);
	});
});

describe("shell rules", () => {
	const codes = (list: { code: string }[]) => list.map((p) => p.code);
	const props = (patch: Record<string, unknown>) => ({
		...structuredClone(exampleShellCheck),
		...patch,
	});

	test("reference_fails: a solution ending at get pods never shows OOMKilled", () => {
		const bad = props({
			solution: ["kubectl get pods -n checkout"],
			answer: { accept: ["OOMKilled"] },
		});
		const problems = shellDatasetRules(bad, exampleShellDataset);
		expect(codes(problems)).toEqual(["reference_fails"]);
		expect(problems[0]?.message).toContain("does not contain");
	});

	test("reference_fails: the accepted answer must be a whole word of the output", () => {
		const data: ShellDataset = {
			...dataset,
			commands: [{ match: "count", output: "10" }],
		};
		const bad = props({ solution: ["count"], answer: { accept: ["1"] } });
		expect(codes(shellDatasetRules(bad, data))).toEqual(["reference_fails"]);
		const good = props({ solution: ["count"], answer: { accept: ["10"] } });
		expect(shellDatasetRules(good, data)).toEqual([]);
	});

	test("reference_fails: a solution command that matches nothing, or a filter that is refused", () => {
		const nothing = shellDatasetRules(
			props({ solution: ["kubectl delete pod x"] }),
			exampleShellDataset,
		);
		expect(codes(nothing)).toEqual(["reference_fails"]);
		expect(nothing[0]?.message).toContain("matches nothing");
		const refused = shellDatasetRules(
			props({ solution: ["kubectl get pods -n checkout | sort"] }),
			exampleShellDataset,
		);
		expect(codes(refused)).toEqual(["reference_fails"]);
		expect(
			shellDatasetRules(props({ solution: ["nope"] }), exampleShellDataset)[0]
				?.path,
		).toBe("/solution/0");
	});

	test("shell_answer_given: a start command shows an accepted answer", () => {
		const given = shellDatasetRules(
			props({ start: ["kubectl get pods -n checkout"] }),
			exampleShellDataset,
		);
		expect(codes(given)).toEqual(["shell_answer_given"]);
		expect(given[0]?.path).toBe("/start/0");
	});

	test("shell_answer_given: the prompt contains the answer (check-only)", () => {
		const doc = withBlock(props({ prompt: "Is it checkout-7d9f8c6b5-9tmwz?" }));
		expect(pageCodes(doc)).toEqual(["shell_answer_given"]);
	});

	test("duplicate_items: the same accepted answer twice", () => {
		const doc = withBlock(props({ answer: { accept: ["Pod-1", "  pod-1 "] } }));
		expect(pageCodes(doc)).toContain("duplicate_items");
	});

	test("the example check passes the page check", () => {
		expect(pageCodes(withBlock(props({})))).toEqual([]);
	});

	test("shell_pattern_invalid: an empty token, ** not last, a {} with one option", () => {
		const bad = (match: string) =>
			checkDataset("shell", {
				...exampleShellDataset,
				commands: [{ match, output: "x" }],
			});
		for (const match of [
			"a ''",
			"a ** b",
			"a {x}",
			"a {x,}",
			"a {x,y",
			"a {}",
		]) {
			const result = bad(match);
			expect(result.ok, match).toBe(false);
			expect(!result.ok && codes(result.problems), match).toEqual([
				"shell_pattern_invalid",
			]);
		}
		expect(bad("a {x,y} * **").ok).toBe(true);
	});

	test("duplicate_item: two identical match lines", () => {
		const result = checkDataset("shell", {
			...exampleShellDataset,
			commands: [
				{ match: "a  b", output: "x" },
				{ match: "a b", output: "y" },
			],
		});
		expect(!result.ok && codes(result.problems)).toEqual(["duplicate_item"]);
	});

	test("caps: 61 commands, a 4,001-character output", () => {
		const many = checkDataset("shell", {
			...exampleShellDataset,
			commands: Array.from({ length: 61 }, (_, i) => ({
				match: `c${i}`,
				output: "x",
			})),
		});
		expect(!many.ok && codes(many.problems)).toEqual(["invalid_dataset"]);
		const big = checkDataset("shell", {
			...exampleShellDataset,
			commands: [{ match: "a", output: "x".repeat(4_001) }],
		});
		expect(!big.ok && codes(big.problems)).toEqual(["invalid_dataset"]);
		const total = checkDataset("shell", {
			...exampleShellDataset,
			commands: Array.from({ length: 17 }, (_, i) => ({
				match: `c${i}`,
				output: "x".repeat(4_000),
			})),
		});
		expect(!total.ok && codes(total.problems)).toContain("dataset_too_large");
	});

	test("the example dataset passes", () => {
		expect(checkDataset("shell", exampleShellDataset).ok).toBe(true);
	});
});

function withBlock(props: unknown) {
	const doc = structuredClone(examplePage) as unknown as {
		elements: Record<string, unknown>;
	};
	(doc.elements.page as { children: string[] }).children.push("term");
	doc.elements.term = {
		type: "Check",
		props: {
			...(props as object),
			topic: "k8s-networking",
			why: { kind: "weakness", ref: "topic:k8s-networking/mastery" },
		},
	};
	return doc;
}
function pageCodes(doc: unknown): string[] {
	const result = checkPage(doc);
	return result.ok ? [] : result.problems.map((p) => p.code);
}
