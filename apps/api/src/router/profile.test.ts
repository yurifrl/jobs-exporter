// The profile operations against a real Postgres named by TEST_DATABASE_URL
// (see test-db.ts). Without the variable, these tests are skipped.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import type {
	ProfileEntry,
	ProfileEntryInput,
	StartedBy,
} from "@exporter/contract";
import { createSubmission } from "@exporter/submissions";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { call, ORPCError } from "@orpc/server";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createApp } from "../app.ts";
import { allowedHosts } from "../origin.ts";
import {
	createTestDatabase,
	TEST_DATABASE_URL,
	type TestDatabase,
} from "../test-db.ts";
import { testDeps } from "../test-deps.ts";
import { createRouter, type RouterDeps } from "./index.ts";

if (!TEST_DATABASE_URL) {
	process.stderr.write(
		"profile.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const BASE = "http://localhost:4400";
const HOST = { host: "localhost:4400" };
const pong = async () => ({ reply: "pong" as const, worker: "test" });

const as = (startedBy: StartedBy) => ({ context: { startedBy } });
const cli = as("cli");
const page = as("page");
const mcp = as("mcp");
const chat = as("chat");
const agent = as("agent");

/** What a call failed with. */
async function failure(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	return error as ORPCError<string, unknown>;
}

const text = (
	key: string,
	label: string,
	value?: string | null,
	more: Partial<ProfileEntryInput> = {},
): ProfileEntryInput => ({
	key,
	label,
	type: "text",
	...(value === undefined
		? {}
		: { value: value === null ? null : { text: value } }),
	...more,
});

/** What an entry must read back as, without IDs and dates. */
const essence = (e: ProfileEntry) => ({
	key: e.key,
	section: e.section,
	label: e.label,
	type: e.type,
	position: e.position,
	value: e.value,
	originNote: e.originNote,
});

describe.skipIf(!TEST_DATABASE_URL)("profile operations (Postgres)", () => {
	let test_db: TestDatabase;
	let db: PostgresJsDatabase;
	let clock = new Date("2026-11-22T12:00:00Z");

	beforeAll(async () => {
		test_db = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_profile_test_${process.pid}`,
		);
		db = test_db.db;
	});

	afterAll(async () => {
		await test_db?.drop();
	});

	beforeEach(async () => {
		await test_db.reset();
		clock = new Date("2026-11-22T12:00:00Z");
	});

	function deps(over: Partial<RouterDeps> = {}): RouterDeps {
		return testDeps(pong, { db, now: () => clock, ...over });
	}

	function router() {
		return createRouter(deps());
	}

	async function set(
		entries: ProfileEntryInput[],
		who: ReturnType<typeof as> = cli,
	) {
		return call(router().profile.set, { entries }, who);
	}

	describe("set", () => {
		test("from the page or the CLI creates reviewed entries with origin user", async () => {
			for (const who of [cli, page]) {
				await test_db.reset();
				const { entries, skipped } = await set(
					[text("identity.full_name", "Full name", "Alex Example")],
					who,
				);
				expect(skipped).toEqual([]);
				expect(entries[0]).toMatchObject({
					key: "identity.full_name",
					section: "identity",
					value: { text: "Alex Example" },
					valueText: "Alex Example",
					origin: "user",
					reviewed: true,
					reviewedAt: clock.toISOString(),
				});
			}
		});

		test("from MCP, the chat or an agent creates entries that are not reviewed, origin ai", async () => {
			for (const who of [mcp, chat, agent]) {
				await test_db.reset();
				const { entries } = await set([text("a.x", "X", "v")], who);
				expect(entries[0]).toMatchObject({
					origin: "ai",
					reviewed: false,
					reviewedAt: null,
				});
			}
		});

		test("an agent cannot overwrite a reviewed entry without overwrite either", async () => {
			await set([text("a.x", "X", "Alex's answer")]);
			const refused = await set([text("a.x", "X", "Agent's answer")], agent);
			expect(refused.entries).toEqual([]);
			expect(refused.skipped).toEqual([
				{
					key: "a.x",
					reason: "reviewed by the user; pass overwrite to replace",
				},
			]);
		});

		test("an MCP caller cannot overwrite a reviewed entry without overwrite", async () => {
			await set([text("a.x", "X", "Alex's answer")]);
			const refused = await set([text("a.x", "X", "AI's answer")], mcp);
			expect(refused.entries).toEqual([]);
			expect(refused.skipped).toEqual([
				{
					key: "a.x",
					reason: "reviewed by the user; pass overwrite to replace",
				},
			]);
			const stored = await call(router().profile.list, {}, cli);
			expect(stored.entries[0]).toMatchObject({
				value: { text: "Alex's answer" },
				reviewed: true,
				origin: "user",
			});

			const replaced = await set(
				[text("a.x", "X", "AI's answer", { overwrite: true })],
				mcp,
			);
			expect(replaced.skipped).toEqual([]);
			expect(replaced.entries[0]).toMatchObject({
				value: { text: "AI's answer" },
				origin: "ai",
				reviewed: false,
			});
		});

		test("the page replaces a reviewed entry without overwrite", async () => {
			await set([text("a.x", "X", "one")], mcp);
			await call(router().profile.review, { ids: [1] }, cli);
			const { entries, skipped } = await set([text("a.x", "X", "two")], page);
			expect(skipped).toEqual([]);
			expect(entries[0]).toMatchObject({
				value: { text: "two" },
				reviewed: true,
			});
		});

		test("a value that does not fit refuses the whole call", async () => {
			const error = await failure(
				set([
					text("a.good", "Good", "v"),
					{
						key: "a.bad",
						label: "Bad",
						type: "yes_no",
						value: { text: "yes" },
					},
				]),
			);
			expect(error.code).toBe("BAD_REQUEST");
			expect(error.message).toContain('Entry "a.bad"');
			expect((await call(router().profile.list, {}, cli)).entries).toEqual([]);
		});

		test("a key that sits inside another is refused", async () => {
			await set([text("a.b", "B")]);
			expect((await failure(set([text("a.b.c", "C")]))).code).toBe(
				"BAD_REQUEST",
			);
		});

		test("skips a new entry without label or type, and a change of type", async () => {
			await set([text("a.x", "X", "v")]);
			const { skipped } = await set([
				{ key: "a.new", label: "New" },
				{ key: "a.x", type: "long_text" },
			]);
			expect(skipped).toEqual([
				{ key: "a.new", reason: "missing label or type" },
				{ key: "a.x", reason: "type cannot change" },
			]);
		});

		test("records the submission an entry was saved from, and refuses one that does not exist", async () => {
			const id = await createSubmission(
				db,
				{ title: "SRE", companyName: "Acme", setBy: "user" },
				clock,
			);
			const { entries } = await set([
				text("answers.why", "Why?", "Because", {
					sourceSubmissionId: id,
					originNote: "typed on the Acme form",
				}),
			]);
			expect(entries[0]).toMatchObject({
				sourceSubmissionId: id,
				originNote: "typed on the Acme form",
			});
			const error = await failure(
				set([text("answers.other", "Other", "v", { sourceSubmissionId: 999 })]),
			);
			expect(error.code).toBe("NOT_FOUND");
		});
	});

	describe("review", () => {
		test("is refused from MCP, the chat and an agent, and marks entries reviewed for the page", async () => {
			await set([text("a.x", "X", "v")], mcp);
			for (const who of [mcp, chat, agent]) {
				const error = await failure(
					call(router().profile.review, { ids: [1] }, who),
				);
				expect(error.code).toBe("FORBIDDEN");
				expect(error.data).toMatchObject({ reason: "attended_only" });
			}
			clock = new Date("2026-11-22T13:00:00Z");
			const { entries } = await call(
				router().profile.review,
				{ ids: [1] },
				page,
			);
			expect(entries[0]).toMatchObject({
				reviewed: true,
				reviewedAt: clock.toISOString(),
				origin: "ai",
			});
		});

		test("a missing ID is not found and nothing is reviewed", async () => {
			await set([text("a.x", "X", "v")], mcp);
			const error = await failure(
				call(router().profile.review, { ids: [1, 99] }, cli),
			);
			expect(error.code).toBe("NOT_FOUND");
			const { entries } = await call(
				router().profile.list,
				{ reviewed: "no" },
				cli,
			);
			expect(entries).toHaveLength(1);
		});
	});

	describe("list and get", () => {
		beforeEach(async () => {
			await set([
				text("pay.b", "B", "1", { position: 1 }),
				text("pay.a", "A", "1", { position: 0 }),
				text("identity.name", "Name", "n"),
			]);
			await set([text("identity.draft", "Draft", "d")], mcp);
		});

		test("by section, then position; filtered by section and review", async () => {
			const r = router();
			const keys = async (input: {
				section?: string;
				reviewed?: "yes" | "no";
			}) => (await call(r.profile.list, input, cli)).entries.map((e) => e.key);
			expect(await keys({})).toEqual([
				"identity.name",
				"identity.draft",
				"pay.a",
				"pay.b",
			]);
			expect(await keys({ section: "pay" })).toEqual(["pay.a", "pay.b"]);
			expect(await keys({ reviewed: "no" })).toEqual(["identity.draft"]);
			expect(await keys({ reviewed: "yes", section: "identity" })).toEqual([
				"identity.name",
			]);
		});

		test("get returns one entry, and a missing one is not found", async () => {
			const r = router();
			expect((await call(r.profile.get, { id: 1 }, cli)).key).toBe("pay.b");
			expect((await failure(call(r.profile.get, { id: 99 }, cli))).code).toBe(
				"NOT_FOUND",
			);
		});
	});

	describe("delete", () => {
		test("removes an entry from any caller, and a missing one is not found", async () => {
			await set([text("a.x", "X", "v"), text("a.y", "Y", "v")]);
			const r = router();
			expect(await call(r.profile.delete, { id: 1 }, mcp)).toEqual({});
			expect(await call(r.profile.delete, { id: 2 }, chat)).toEqual({});
			expect((await call(r.profile.list, {}, cli)).entries).toEqual([]);
			expect((await failure(call(r.profile.delete, { id: 1 }, cli))).code).toBe(
				"NOT_FOUND",
			);
		});
	});

	describe("YAML", () => {
		const everyType = (): ProfileEntryInput[] => [
			text("identity.full_name", "Full name", "Alex Example"),
			text("identity.phone", "Phone"),
			{
				key: "pay.expected_eur_b2b",
				label: "Expected pay, EUR, B2B",
				type: "money",
				value: { amount: 7000, currency: "eur", period: "month" },
			},
			{
				key: "answers.why_sre",
				label: "Why do you want to work in SRE?",
				type: "long_text",
				value: { text: "Line one\n\nLine two: with a colon" },
				originNote: "typed on the Acme form",
			},
			{
				key: "languages.spoken",
				label: "Languages",
				type: "multi_choice",
				value: { choices: ["English", "Portuguese"] },
			},
			{
				key: "location.country",
				label: "Country",
				type: "choice",
				value: { text: "Brazil" },
			},
			{
				key: "compliance.consent",
				label: "Consent",
				type: "yes_no",
				value: { yesNo: true },
			},
			{
				key: "availability.start",
				label: "Start date",
				type: "date",
				value: { date: "2026-12-14" },
			},
			{
				key: "links.github",
				label: "GitHub",
				type: "link",
				value: { text: "https://github.com/example" },
			},
			{
				key: "documents.resume",
				label: "Resume",
				type: "file",
				value: { fileName: "cv.pdf", fileLocation: "/Users/alex/cv.pdf" },
			},
			{
				key: "documents.cover.letter",
				label: "Cover letter",
				type: "file",
			},
		];

		test("export then import gives the same entries", async () => {
			await set(everyType());
			const r = router();
			const before = (await call(r.profile.list, {}, cli)).entries;
			const { text: yaml } = await call(r.profile.exportYaml, {}, cli);
			expect(yaml).not.toContain("reviewed");

			await test_db.reset();
			const imported = await call(r.profile.importYaml, { text: yaml }, cli);
			expect(imported.skipped).toEqual([]);
			expect(imported.entries).toHaveLength(before.length);

			const after = (await call(r.profile.list, {}, cli)).entries;
			expect(after.map(essence)).toEqual(before.map(essence));
			// A second export is the same text.
			expect((await call(r.profile.exportYaml, {}, cli)).text).toBe(yaml);
		});

		test("exports unreviewed entries too, and an import never deletes", async () => {
			await set([text("a.kept", "Kept", "v")]);
			await set([text("a.draft", "Draft", "d")], mcp);
			const r = router();
			const { text: yaml } = await call(r.profile.exportYaml, {}, cli);
			expect(yaml).toContain("draft:");
			await call(
				r.profile.importYaml,
				{ text: "profile:\n  b:\n    new: { label: New, type: text }\n" },
				cli,
			);
			expect(
				(await call(r.profile.list, {}, cli)).entries.map((e) => e.key).sort(),
			).toEqual(["a.draft", "a.kept", "b.new"]);
		});

		test("an import by an AI is unreviewed and leaves a reviewed entry alone", async () => {
			await set([text("a.x", "X", "Alex's")]);
			const { entries, skipped } = await call(
				router().profile.importYaml,
				{
					text: "profile:\n  a:\n    x: { label: X, type: text, value: AI's }\n    y: { label: Y, type: text, value: new }\n",
				},
				mcp,
			);
			expect(skipped).toEqual([
				{
					key: "a.x",
					reason: "reviewed by the user; pass overwrite to replace",
				},
			]);
			expect(entries.map((e) => [e.key, e.reviewed, e.origin])).toEqual([
				["a.y", false, "ai"],
			]);
		});

		test("a file that does not parse, or has an unknown type, refuses the whole import", async () => {
			const r = router();
			const bad = async (yaml: string) => {
				const error = await failure(
					call(r.profile.importYaml, { text: yaml }, cli),
				);
				expect(error.code).toBe("BAD_REQUEST");
				return error.message;
			};
			expect(await bad("profile:\n  a:\n    b: [unclosed\n")).toMatch(
				/^Line \d+: /,
			);
			expect(
				await bad(
					"profile:\n  a:\n    good: { label: G, type: text }\n    bad: { label: B, type: number }\n",
				),
			).toContain('"a.bad"');
			expect(await bad("not: profile\n")).toContain("profile");
			expect(
				await bad(
					"profile:\n  a:\n    x: { label: X, type: yes_no, value: maybe }\n",
				),
			).toContain('"a.x"');
			expect((await call(r.profile.list, {}, cli)).entries).toEqual([]);
		});

		test("a value that does not fit, found when it is stored, refuses the whole import", async () => {
			const error = await failure(
				call(
					router().profile.importYaml,
					{
						text: "profile:\n  a:\n    good: { label: G, type: text, value: v }\n    bad: { label: B, type: date, value: 31 December }\n",
					},
					cli,
				),
			);
			expect(error.code).toBe("BAD_REQUEST");
			expect(error.message).toContain('Entry "a.bad"');
			expect((await call(router().profile.list, {}, cli)).entries).toEqual([]);
		});
	});

	describe("through MCP", () => {
		test("set leaves entries unreviewed, review is not a tool, delete is destructive", async () => {
			const app = createApp({ ...deps(), allowedHosts: allowedHosts(4400) });
			const client = new Client({ name: "profile-test", version: "0.0.0" });
			await client.connect(
				new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
					fetch: (input, init) => {
						const request = new Request(String(input), init);
						request.headers.set("host", HOST.host);
						return app.fetch(request);
					},
				}),
			);
			try {
				const set = await client.callTool({
					name: "profile_set",
					arguments: {
						entries: [
							{
								key: "answers.why",
								label: "Why?",
								type: "long_text",
								value: { text: "Because" },
							},
						],
					},
				});
				expect(set.isError).toBeUndefined();
				expect(set.structuredContent).toMatchObject({
					entries: [{ key: "answers.why", reviewed: false, origin: "ai" }],
					skipped: [],
				});

				const listed = await client.callTool({
					name: "profile_list",
					arguments: { reviewed: "no" },
				});
				expect(
					(listed.structuredContent as { entries: unknown[] }).entries,
				).toHaveLength(1);

				const { tools } = await client.listTools();
				const names = tools.map((t) => t.name);
				expect(names).not.toContain("profile_review");
				for (const name of [
					"profile_list",
					"profile_get",
					"profile_set",
					"profile_delete",
					"profile_exportYaml",
					"profile_importYaml",
					"submissions_suggestions",
				]) {
					expect(names, name).toContain(name);
				}
				const hint = (name: string) =>
					tools.find((t) => t.name === name)?.annotations;
				expect(hint("profile_delete")?.destructiveHint).toBe(true);
				expect(hint("profile_set")).not.toHaveProperty("destructiveHint");
				expect(hint("profile_list")?.readOnlyHint).toBe(true);
			} finally {
				await client.close();
			}
		});
	});
});
