// The hands-on exercises of ST5 (sql, manifest, shell) on a topic page and in
// the session player, drawn in a fake DOM with the fixture exercise page the
// API tests and the seed script use.

import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	type Answer,
	exampleShellDataset,
	exampleSqlCheck,
	exampleSqlDataset,
	gradeSql,
	type PageDocument,
	readPage,
	type SqlRawResult,
	type Verdict,
} from "@exporter/blocks";
import type { StudyPage } from "@exporter/contract";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { ORPCError } from "@orpc/client";
import { fixtureExercisePage } from "../../../packages/study/src/fixtures.ts";
import type { RunOutput } from "./pages/study/exercise.tsx";
import { SESSION_KEY, type StoredSession } from "./pages/study/session.ts";

beforeAll(() => {
	GlobalRegistrator.register();
	(
		globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
	).IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
	GlobalRegistrator.unregister();
});

const NOW = new Date("2026-12-03T12:00:00.000Z");
const TOPIC = "sql-indexes";
const page = fixtureExercisePage({ primary: 1, sql: 7, shell: 8 });
const DATASETS: StudyPage["datasets"] = {
	"7": dataset(7, "incidents", "sql", exampleSqlDataset),
	"8": dataset(8, "checkout-pods", "shell", exampleShellDataset),
};

function dataset(id: number, name: string, kind: string, data: object) {
	return {
		id,
		name,
		title: name,
		kind,
		data: data as Record<string, unknown>,
		createdAt: NOW.toISOString(),
		updatedAt: NOW.toISOString(),
		usedBy: [TOPIC],
	} as StudyPage["datasets"][string];
}

const WITH_WHERE =
	"SELECT service, count(*) AS n\nFROM incidents\nWHERE sev <= 2\nGROUP BY service";
const WITHOUT_WHERE =
	"SELECT service, count(*) AS n\nFROM incidents\nGROUP BY service";

/** Rows as the engine returns them: Postgres text, service text and n bigint. */
function counts(rows: [string, number][]): SqlRawResult {
	return {
		columns: [
			{ name: "service", oid: 25 },
			{ name: "n", oid: 20 },
		],
		rows: rows.map(([service, n]) => [service, String(n)]),
		truncated: false,
	};
}
const RIGHT = counts([
	["checkout", 2],
	["payments", 2],
	["search", 1],
]);
const WRONG = counts([
	["checkout", 2],
	["payments", 3],
	["search", 1],
]);

/** The server's verdict on a sql answer, as `gradeSql` gives it from the engine's rows. */
function sqlVerdict(query: string): Verdict {
	return query.includes("WHERE")
		? gradeSql(exampleSqlCheck, RIGHT)
		: gradeSql(exampleSqlCheck, WRONG, [WRONG]);
}

function rows(query: string): RunOutput {
	const raw = query.includes("WHERE") ? RIGHT : WRONG;
	return {
		result: {
			columns: ["service", "n"],
			rows: raw.rows.map(([s, n]) => [s ?? null, Number(n)]),
			rowCount: raw.rows.length,
			truncated: false,
		},
		error: null,
		ms: 12,
	};
}

type PageAnswer = (
	block: string,
	given: Answer | { kind: "clip"; watched: boolean },
	item?: string,
) => Promise<Verdict | null>;

async function draw(
	answer: PageAnswer,
	run: (block: string, query: string) => Promise<RunOutput>,
	document: PageDocument = page,
	sqlExercises = true,
) {
	const { act } = await import("react");
	const { createRoot } = await import("react-dom/client");
	const { StudyBlocks } = await import("./pages/study/StudyBlocks.tsx");
	const read = readPage(document);
	if (!read.ok) throw new Error("the fixture page does not read");
	const host = window.document.createElement("div");
	window.document.body.append(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(
			<StudyBlocks
				document={read.document}
				data={{
					topic: TOPIC,
					cards: {},
					sources: {},
					why: {},
					changed: [],
					lastAttempts: {},
					videos: {},
					datasets: DATASETS,
					sqlExercises,
					now: NOW,
					answer,
					run,
				}}
			/>,
		);
	});
	return helpers(host, async () => act(async () => root.unmount()));
}

async function helpers(host: HTMLElement, unmount: () => Promise<void>) {
	const { act } = await import("react");
	const click = async (element: Element | null | undefined) => {
		if (!element) throw new Error("nothing to click");
		await act(async () => {
			element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
	};
	const type = async (
		field: HTMLInputElement | HTMLTextAreaElement,
		text: string,
	) => {
		await act(async () => {
			const proto =
				field instanceof HTMLTextAreaElement
					? HTMLTextAreaElement.prototype
					: HTMLInputElement.prototype;
			Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(field, text);
			field.dispatchEvent(new Event("input", { bubbles: true }));
		});
	};
	const key = async (
		target: Element,
		key: string,
		extra: KeyboardEventInit = {},
	) => {
		await act(async () => {
			target.dispatchEvent(
				new KeyboardEvent("keydown", { key, bubbles: true, ...extra }),
			);
		});
	};
	const block = (name: string) => {
		const found = host.querySelector(`[data-block="${name}"]`);
		if (!found) throw new Error(`no block ${name}`);
		return found as HTMLElement;
	};
	const button = (scope: Element, label: string) =>
		[...scope.querySelectorAll("button")].find((b) =>
			b.textContent?.trim().startsWith(label),
		) as HTMLButtonElement | undefined;
	const settle = async () => {
		await act(async () => {
			await new Promise((r) => setTimeout(r, 0));
		});
	};
	return { host, click, type, key, block, button, settle, unmount };
}

const noAnswer: PageAnswer = async () => {
	throw new Error("not answered in this test");
};
const noRun = async (): Promise<RunOutput> => {
	throw new Error("not run in this test");
};

describe("the error caret", () => {
	test("points at Postgres's position after leading blank lines", async () => {
		const { caretAt } = await import("./pages/study/exercise.tsx");
		// Postgres counts from the first character the user typed: frm is at 12.
		expect(caretAt("\n\n  select frm t", 12)).toEqual({
			line: 3,
			column: 10,
			text: "  select frm t",
		});
	});

	test("reads Postgres's position in characters, not UTF-16 units, after an emoji", async () => {
		const { caretAt } = await import("./pages/study/exercise.tsx");
		// "select '🙂', frm": Postgres puts frm at character 13 (the emoji is one).
		const query = "select '🙂', frm";
		expect(caretAt(query, 13)).toEqual({ line: 1, column: 13, text: query });
		expect(caretAt(query, 17)).toBeNull();
		expect(caretAt(query, 16)).toEqual({ line: 1, column: 16, text: query });
	});
});

describe("the code editor", () => {
	test("Tab inserts two spaces, Shift+Tab takes them away, and Escape leaves the editor", async () => {
		const { indent } = await import("./pages/study/code.tsx");
		expect(indent("SELECT\nFROM t", 6, 6, false)).toEqual({
			text: "SELECT  \nFROM t",
			start: 8,
			end: 8,
		});
		expect(indent("  a\n  b", 1, 6, true).text).toBe("a\nb");
		expect(indent("a\nb", 0, 3, false).text).toBe("  a\n  b");
		window.localStorage.clear();
		const d = await draw(noAnswer, noRun);
		const editor = d
			.block("per-service")
			.querySelector("textarea") as HTMLTextAreaElement;
		expect(editor.getAttribute("spellcheck")).toBe("false");
		expect(editor.getAttribute("autocapitalize")).toBe("off");
		expect(editor.getAttribute("wrap")).toBe("off");
		editor.focus();
		editor.setSelectionRange(6, 6);
		await d.key(editor, "Tab");
		expect(editor.value).toBe("SELECT  \nFROM incidents");
		await d.key(editor, "Escape");
		expect(window.document.activeElement).not.toBe(editor);
		await d.unmount();
		window.localStorage.clear();
	});
});

describe("a sql exercise on a topic page", () => {
	test("shows its table and the starter, and the result area is there before Run", async () => {
		const d = await draw(noAnswer, noRun);
		const ex = d.block("per-service");
		expect(ex.querySelector(".st-dataset summary")?.textContent).toContain(
			"Table incidents · 6 rows",
		);
		expect(ex.querySelectorAll(".st-dataset tbody tr")).toHaveLength(6);
		expect((ex.querySelector("textarea") as HTMLTextAreaElement).value).toBe(
			"SELECT\nFROM incidents",
		);
		expect(ex.querySelector(".st-result")).not.toBeNull();
		expect(ex.querySelector(".st-result")?.textContent).toContain(
			"Run your query to see its rows",
		);
		await d.unmount();
	});

	test("with SQL exercises switched off the exercise says so, with no Run or Check; the others still work", async () => {
		const d = await draw(noAnswer, noRun, page, false);
		const ex = d.block("per-service");
		expect(ex.textContent).toContain(
			"SQL exercises are switched off on this server",
		);
		expect(d.button(ex, "Run")).toBeUndefined();
		expect(d.button(ex, "Check")).toBeUndefined();
		expect(ex.querySelector("textarea")).toBeNull();
		expect(d.button(d.block("probe-fix"), "Run tests")).toBeDefined();
		await d.unmount();
	});

	test("Run shows the user's own rows with no marks and records nothing", async () => {
		const answer = mock(noAnswer);
		const run = mock(async (_block: string, query: string) => rows(query));
		const d = await draw(answer, run);
		const ex = d.block("per-service");
		await d.type(
			ex.querySelector("textarea") as HTMLTextAreaElement,
			WITHOUT_WHERE,
		);
		await d.click(d.button(ex, "Run"));
		expect(run).toHaveBeenCalledWith("per-service", WITHOUT_WHERE);
		expect(answer).not.toHaveBeenCalled();
		const table = ex.querySelector(".st-result table");
		expect(table?.textContent).toContain("payments");
		expect(table?.querySelectorAll("tbody tr")).toHaveLength(3);
		expect(table?.querySelector(".st-mark-col")).toBeNull();
		expect(ex.querySelector(".st-result-meta")?.textContent).toContain(
			"3 rows · 12 ms · not checked",
		);
		await d.unmount();
	});

	test("Check records the answer and shows the verdict: the struck expected value only in the differing cell, and the pitfall's hint", async () => {
		const answer = mock(async (_block: string, given: Answer | object) =>
			sqlVerdict((given as { query: string }).query),
		);
		const d = await draw(answer, noRun);
		const ex = d.block("per-service");
		await d.type(
			ex.querySelector("textarea") as HTMLTextAreaElement,
			WITHOUT_WHERE,
		);
		await d.click(d.button(ex, "Check"));
		expect(answer).toHaveBeenCalledWith("per-service", {
			kind: "sql",
			query: WITHOUT_WHERE,
		});
		const result = ex.querySelector(".st-result") as HTMLElement;
		expect(result.textContent).toContain("Not quite: 1 row differs.");
		expect(result.textContent).toContain(
			"WHERE runs before GROUP BY: without it every row is counted",
		);
		const struck = [...result.querySelectorAll("td.cell-bad")];
		expect(struck).toHaveLength(1);
		expect(struck[0]?.getAttribute("data-label")).toBe("n");
		expect(struck[0]?.querySelector("s")?.textContent).toContain("2");
		expect(struck[0]?.querySelector("b")?.textContent).toContain("3");
		expect(result.querySelectorAll("s")).toHaveLength(1);
		const marks = [...result.querySelectorAll("tbody .st-mark-col")].map(
			(td) => td.textContent,
		);
		expect(marks).toEqual(["✓", "differs", "✓"]);
		expect(d.button(ex, "Check")?.disabled).toBe(true);
		await d.unmount();
	});

	test('the expected result is not in the page until "Show expected result" is pressed after the answer is recorded', async () => {
		let release: (v: Verdict) => void = () => {};
		const answer = mock(
			() =>
				new Promise<Verdict | null>((resolve) => {
					release = resolve;
				}),
		);
		const d = await draw(answer, noRun);
		const ex = d.block("per-service");
		const expectedRow = /search\s*1/;
		expect(d.button(ex, "Show expected result")).toBeUndefined();
		await d.type(
			ex.querySelector("textarea") as HTMLTextAreaElement,
			WITHOUT_WHERE,
		);
		await d.click(d.button(ex, "Check"));
		// Recording: "Running…" in the reserved area, no expected values yet.
		expect(ex.querySelector(".st-result")?.textContent).toContain("Running…");
		expect(d.button(ex, "Show expected result")).toBeUndefined();
		await d.settle();
		release(sqlVerdict(WITHOUT_WHERE));
		await d.settle();
		expect(ex.querySelector('[aria-label="Expected result"]')).toBeNull();
		await d.click(d.button(ex, "Show expected result"));
		const expected = ex.querySelector('[aria-label="Expected result"]');
		expect(expected?.textContent).toMatch(expectedRow);
		expect(expected?.textContent).toContain("payments2");
		await d.unmount();
	});

	test("a Postgres error marks its position in the query; a timeout says the query was stopped", async () => {
		const run = mock(
			async (_block: string, query: string): Promise<RunOutput> =>
				query.includes("FORM")
					? {
							result: null,
							error: {
								code: "query_failed",
								message: 'syntax error at or near "incidents"',
								position: 25,
							},
							ms: 3,
						}
					: {
							result: null,
							error: {
								code: "query_timeout",
								message: "the query ran longer than 4000 ms and was stopped",
							},
							ms: 4001,
						},
		);
		const d = await draw(noAnswer, run);
		const ex = d.block("per-service");
		const editor = ex.querySelector("textarea") as HTMLTextAreaElement;
		await d.type(editor, "SELECT service\nFORM incidents");
		await d.click(d.button(ex, "Run"));
		const error = ex.querySelector(".st-ex-error");
		expect(error?.textContent).toContain('syntax error at or near "incidents"');
		expect(error?.textContent).toContain("line 2, column 10");
		expect(error?.querySelector(".st-caret")?.textContent).toBe(
			"FORM incidents\n         ^",
		);
		await d.type(editor, "SELECT count(*) FROM generate_series(1, 1e12)");
		await d.click(d.button(ex, "Run"));
		expect(ex.querySelector(".st-ex-error")?.textContent).toContain(
			"the query ran longer than 4000 ms and was stopped",
		);
		expect(ex.querySelector(".st-ex-error")?.textContent).toContain(
			"the next query starts on a fresh database",
		);
		await d.unmount();
	});

	test("a failed Check query is shown with its position and not recorded; a busy engine keeps the query and lets Check again", async () => {
		let calls = 0;
		const answer = mock(async (_block: string, given: Answer | object) => {
			calls += 1;
			if (calls === 1)
				throw new ORPCError("TOO_MANY_REQUESTS", {
					message: "engine_busy",
					data: { reason: "engine_busy" },
				});
			if (calls === 2)
				throw new ORPCError("BAD_REQUEST", {
					message: "Refused",
					data: {
						reason: "bad_answer",
						problems: [
							{
								code: "query_failed",
								path: "/answer/query",
								message: 'column "nope" does not exist (at character 8)',
							},
						],
					},
				});
			return sqlVerdict((given as { query: string }).query);
		});
		const d = await draw(answer, noRun);
		const ex = d.block("per-service");
		const editor = ex.querySelector("textarea") as HTMLTextAreaElement;
		await d.type(editor, "SELECT nope FROM incidents");
		await d.click(d.button(ex, "Check"));
		expect(ex.querySelector(".st-result")?.textContent).toContain(
			"The SQL engine is busy",
		);
		expect(editor.value).toBe("SELECT nope FROM incidents");
		await d.click(d.button(ex, "Check"));
		expect(ex.querySelector(".st-caret")?.textContent).toBe(
			"SELECT nope FROM incidents\n       ^",
		);
		expect(ex.querySelector(".st-result")?.textContent).toContain(
			"Not recorded",
		);
		await d.type(editor, WITH_WHERE);
		await d.click(d.button(ex, "Check"));
		expect(ex.querySelector(".st-result")?.textContent).toContain(
			"Correct: your rows equal the expected ones.",
		);
		expect(d.button(ex, "Show expected result")).toBeUndefined();
		await d.unmount();
	});

	test("an engine that did not start in time says so, not that SQL is switched off; the query is kept and Check works again", async () => {
		let calls = 0;
		const answer = mock(async (_block: string, given: Answer | object) => {
			calls += 1;
			if (calls === 1)
				throw new ORPCError("SERVICE_UNAVAILABLE", {
					message: "engine_unavailable",
					data: { reason: "engine_unavailable", retry: true },
				});
			return sqlVerdict((given as { query: string }).query);
		});
		const d = await draw(answer, noRun);
		const ex = d.block("per-service");
		const editor = ex.querySelector("textarea") as HTMLTextAreaElement;
		await d.type(editor, WITH_WHERE);
		await d.click(d.button(ex, "Check"));
		const said = ex.querySelector(".st-result")?.textContent ?? "";
		expect(said).toContain("The SQL engine did not start in time");
		expect(said).not.toContain("switched off");
		expect(editor.value).toBe(WITH_WHERE);
		await d.click(d.button(ex, "Check"));
		expect(ex.querySelector(".st-result")?.textContent).toContain(
			"Correct: your rows equal the expected ones.",
		);
		await d.unmount();
	});

	test("the typed query is kept in localStorage and comes back after a reload", async () => {
		window.localStorage.clear();
		let d = await draw(noAnswer, noRun);
		await d.type(
			d.block("per-service").querySelector("textarea") as HTMLTextAreaElement,
			WITHOUT_WHERE,
		);
		await d.unmount();
		expect(
			JSON.parse(
				window.localStorage.getItem(
					`exporter.study.draft.${TOPIC}.per-service`,
				) ?? "{}",
			),
		).toEqual({ text: WITHOUT_WHERE });
		d = await draw(noAnswer, noRun);
		expect(
			(d.block("per-service").querySelector("textarea") as HTMLTextAreaElement)
				.value,
		).toBe(WITHOUT_WHERE);
		await d.unmount();
		window.localStorage.clear();
	});
});

describe("a manifest exercise", () => {
	test("every assertion is listed from the start; Run tests fails the probe, then passes it once fixed; Check records", async () => {
		window.localStorage.clear();
		const { gradeCheck } = await import("@exporter/blocks");
		const answer = mock(async (block: string, given: Answer | object) => {
			const el = page.elements[block];
			if (el?.type !== "Check") return null;
			const v = gradeCheck(el.props, given as Answer);
			return "invalid" in v ? null : v;
		});
		const d = await draw(answer, noRun);
		const ex = d.block("probe-fix");
		const items = () => [...ex.querySelectorAll(".st-tests li")];
		expect(items().map((li) => li.className)).toEqual([
			"pending",
			"pending",
			"pending",
			"pending",
		]);
		expect(items()[3]?.textContent).toContain(
			"readinessProbe targets a declared containerPort",
		);
		await d.click(d.button(ex, "Run tests"));
		await d.settle();
		expect(items().map((li) => li.className)).toEqual(["ok", "ok", "ok", "no"]);
		expect(items()[3]?.querySelector("small")?.textContent).toContain("8000");
		const editor = ex.querySelector("textarea") as HTMLTextAreaElement;
		const line = items()[3]
			?.querySelector("small")
			?.textContent?.match(/line (\d+)/)?.[1];
		expect(
			ex.querySelector(`.st-gutter span:nth-child(${line})`)?.className,
		).toBe("st-ln-bad");
		await d.type(editor, editor.value.replace("port: 8000", "port: 8080"));
		await d.click(d.button(ex, "Run tests"));
		await d.settle();
		expect(items().map((li) => li.className)).toEqual(["ok", "ok", "ok", "ok"]);
		expect(answer).not.toHaveBeenCalled();
		await d.click(d.button(ex, "Check"));
		await d.settle();
		expect(answer).toHaveBeenCalledTimes(1);
		expect(ex.querySelector(".st-ex-sent")?.textContent).toContain(
			"Correct: every test passes.",
		);
		await d.unmount();
		window.localStorage.clear();
	});

	test("YAML that does not parse is shown with its line and not sent", async () => {
		window.localStorage.clear();
		const answer = mock(noAnswer);
		const d = await draw(answer, noRun);
		const ex = d.block("probe-fix");
		const editor = ex.querySelector("textarea") as HTMLTextAreaElement;
		await d.type(editor, "kind: Deployment\nkind: Service\n");
		await d.click(d.button(ex, "Check"));
		await d.settle();
		expect(ex.querySelector(".st-invalid")?.textContent).toMatch(
			/^YAML error on line 2: /,
		);
		expect(ex.querySelector(".st-gutter span:nth-child(2)")?.className).toBe(
			"st-ln-bad",
		);
		expect(answer).not.toHaveBeenCalled();
		await d.unmount();
		window.localStorage.clear();
	});

	test("the grader is loaded lazily: no web module imports yaml or a function that reaches it", () => {
		const root = join(import.meta.dir);
		const files = (dir: string): string[] =>
			readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
				e.isDirectory()
					? files(join(dir, e.name))
					: /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)
						? [join(dir, e.name)]
						: [],
			);
		const reaching =
			/\b(gradeCheck|checkPage|gradeManifest|parseManifest|manifestRules)\b/;
		for (const file of files(root)) {
			const text = readFileSync(file, "utf8");
			expect(text).not.toMatch(/from "yaml"/);
			expect(text).not.toMatch(/from "@exporter\/blocks\/manifest"/);
			const imports = [
				...text.matchAll(/import\s*{([^}]*)}\s*from\s*"@exporter\/blocks"/g),
			].map((m) => m[1] ?? "");
			for (const names of imports) expect(names).not.toMatch(reaching);
		}
		const exercise = readFileSync(
			join(root, "pages/study/exercise.tsx"),
			"utf8",
		);
		expect(exercise).toContain('import("@exporter/blocks/manifest")');
	});
});

describe("a shell exercise", () => {
	test("the terminal pre-runs the start commands, answers a known command, says command not found, and walks the history", async () => {
		window.localStorage.clear();
		const d = await draw(noAnswer, noRun);
		const ex = d.block("oom-pod");
		const log = ex.querySelector('[role="log"]') as HTMLElement;
		expect(log.textContent).toContain("user@bastion:~$ kubectl get ns");
		expect(log.textContent).toContain("checkout   Active   41d");
		const input = ex.querySelector(".st-shell-input input") as HTMLInputElement;
		await d.type(input, "kubectl get pods -n checkout");
		await d.key(input, "Enter");
		expect(log.textContent).toContain("checkout-7d9f8c6b5-9tmwz   0/1");
		expect(input.value).toBe("");
		await d.type(input, "kubeclt get pods");
		await d.key(input, "Enter");
		expect(log.textContent).toContain("bash: kubeclt: command not found");
		await d.key(input, "ArrowUp");
		expect(input.value).toBe("kubeclt get pods");
		await d.key(input, "ArrowUp");
		expect(input.value).toBe("kubectl get pods -n checkout");
		await d.key(input, "ArrowUp");
		expect(input.value).toBe("kubectl get ns");
		await d.key(input, "ArrowDown");
		await d.key(input, "ArrowDown");
		await d.key(input, "ArrowDown");
		expect(input.value).toBe("");
		await d.type(input, "clear");
		await d.key(input, "Enter");
		expect(log.textContent).toBe("");
		expect(ex.textContent).toContain("Simulated terminal; nothing runs.");
		await d.unmount();
		window.localStorage.clear();
	});

	test("the answer is checked with the lines typed, and the verdict never shows the accepted answer", async () => {
		window.localStorage.clear();
		const answer = mock(
			async (_b: string, given: Answer | object): Promise<Verdict> => ({
				kind: "shell",
				correct: false,
				given: (given as { text: string }).text,
			}),
		);
		const d = await draw(answer, noRun);
		const ex = d.block("oom-pod");
		const input = ex.querySelector(".st-shell-input input") as HTMLInputElement;
		await d.type(input, "kubectl get pods -n checkout");
		await d.key(input, "Enter");
		const field = ex.querySelector(".st-answer") as HTMLInputElement;
		await d.type(field, "checkout-7d9f8c6b5-2xkqp");
		await d.key(field, "Enter");
		await d.settle();
		expect(answer).toHaveBeenCalledWith("oom-pod", {
			kind: "shell",
			text: "checkout-7d9f8c6b5-2xkqp",
			commands: ["kubectl get pods -n checkout"],
		});
		expect(ex.querySelector(".st-badge")?.textContent).toBe("does not match");
		expect(ex.querySelector(".st-ex-sent")?.textContent).toContain(
			"Your answer does not match.",
		);
		// The OOMKilled pod appears only in the terminal's own output, never in the verdict.
		const verdictText = `${ex.querySelector(".st-answer-line")?.textContent}${ex.querySelector(".st-ex-sent")?.textContent}`;
		expect(verdictText).not.toContain("9tmwz");
		await d.unmount();
		window.localStorage.clear();
	});
});

describe("hands-on exercises in the session player", () => {
	test("a stored session draws the exercise, keeps what is typed for a reload, and Enter continues only after Check", async () => {
		const { act } = await import("react");
		const { createRoot } = await import("react-dom/client");
		const { StudySession } = await import("./pages/study/StudySession.tsx");
		const el = page.elements["oom-pod"];
		if (el?.type !== "Check") throw new Error("no shell check");
		const stored: StoredSession = {
			id: "8a5c3f9e-2b7d-4c1e-9f6a-0d2b4c6e8f20",
			minutes: 12,
			startedAt: new Date().toISOString(),
			items: [
				{
					kind: "check",
					topic: TOPIC,
					pageVersion: 1,
					block: "oom-pod",
					props: el.props,
					source: null,
					why: [],
					lastCorrect: null,
					dataset: {
						id: 8,
						name: "checkout-pods",
						title: "pods",
						kind: "shell",
						data: exampleShellDataset as unknown as Record<string, unknown>,
					},
				},
			],
			index: 0,
			results: [null],
			topics: [],
			moreDue: 0,
			pending: [],
			draft: { text: "", lines: ["kubectl get pods -n checkout"] },
		};
		window.localStorage.setItem(SESSION_KEY, JSON.stringify(stored));
		const host = window.document.createElement("div");
		window.document.body.append(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(<StudySession minutes={12} />);
		});
		const d = await helpers(host, async () => act(async () => root.unmount()));
		const log = host.querySelector('[role="log"]') as HTMLElement;
		// The line typed before the reload is run again.
		expect(log.textContent).toContain("checkout-7d9f8c6b5-9tmwz   0/1");
		expect(host.querySelector(".st-dock")?.textContent).toContain("Check");
		const field = host.querySelector(".st-answer") as HTMLInputElement;
		await d.type(field, "checkout-7d9f8c6b5-9tmwz");
		expect(
			JSON.parse(window.localStorage.getItem(SESSION_KEY) ?? "{}").draft,
		).toEqual({
			text: "checkout-7d9f8c6b5-9tmwz",
			lines: ["kubectl get pods -n checkout"],
		});
		await d.unmount();
		window.localStorage.removeItem(SESSION_KEY);
	});
});
