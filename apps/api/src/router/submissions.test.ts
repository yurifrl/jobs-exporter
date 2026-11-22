// The submissions operations against a real Postgres named by
// TEST_DATABASE_URL (see test-db.ts). Without the variable, these tests are
// skipped. Companies and people are made with the `@exporter/companies` store
// functions, because the `companies` operations are not part of this file.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { addPerson, createCompany } from "@exporter/companies";
import type { FieldInput, FieldValue, StartedBy } from "@exporter/contract";
import { filterPostings, filters } from "@exporter/filters";
import { jobs, rawPostings } from "@exporter/postings";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { call, ORPCError } from "@orpc/server";
import { MockLanguageModelV4 } from "ai/test";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createApp } from "../app.ts";
import { MAX_CHAT_STEPS } from "../chat.ts";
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
		"submissions.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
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

/** What a call failed with. */
async function failure(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	return error as ORPCError<string, unknown>;
}

/** The nine fields of the design's example, one of each type. */
function nineFields(): FieldInput[] {
	return [
		{
			label: "Full name",
			type: "text",
			required: true,
			value: { text: "Alex Example" },
		},
		{
			label: "Why do you want this role?",
			type: "long_text",
			required: true,
			value: { text: "Line one\nLine two" },
		},
		{
			label: "Where do you live?",
			type: "choice",
			options: ["Brazil", "Chile"],
			value: { text: "Brazil" },
		},
		{
			label: "Which clouds have you used?",
			type: "multi_choice",
			options: ["AWS", "GCP", "Azure"],
			value: { choices: ["AWS", "GCP"] },
		},
		{
			label: "Do you need visa sponsorship?",
			type: "yes_no",
			required: true,
			value: { yesNo: false },
		},
		{
			label: "Earliest start date",
			type: "date",
			value: { date: "2026-12-14" },
		},
		{
			label: "Portfolio or GitHub link",
			type: "link",
			value: { text: "https://github.com/example" },
		},
		{
			label: "Resume",
			type: "file",
			value: {
				fileName: "resume.pdf",
				fileLocation: "/Users/alex/Documents/resume.pdf",
			},
		},
		{
			label: "Expected salary",
			type: "money",
			required: true,
			value: { amount: 150000, currency: "usd", period: "year" },
		},
	];
}

/** What `nineFields` must read back as. */
const NINE_VALUES: FieldValue[] = [
	{ text: "Alex Example" },
	{ text: "Line one\nLine two" },
	{ text: "Brazil" },
	{ choices: ["AWS", "GCP"] },
	{ yesNo: false },
	{ date: "2026-12-14" },
	{ text: "https://github.com/example" },
	{
		fileName: "resume.pdf",
		fileLocation: "/Users/alex/Documents/resume.pdf",
	},
	{ amount: 150000, currency: "USD", period: "year" },
];

describe.skipIf(!TEST_DATABASE_URL)("submissions operations (Postgres)", () => {
	let test_db: TestDatabase;
	let db: PostgresJsDatabase;

	beforeAll(async () => {
		test_db = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_submissions_test_${process.pid}`,
		);
		db = test_db.db;
	});

	afterAll(async () => {
		await test_db?.drop();
	});

	beforeEach(async () => {
		await test_db.reset();
	});

	function deps(over: Partial<RouterDeps> = {}): RouterDeps {
		return testDeps(pong, { db, ...over });
	}

	function router(over: Partial<RouterDeps> = {}) {
		return createRouter(deps(over));
	}

	/**
	 * A raw row, linked to an enabled filter unless `visible` is false, so the
	 * `postings` view shows it (a submission starts only from a posting).
	 */
	async function addPosting(
		seed: {
			title?: string;
			company?: string;
			applyUrl?: string | null;
			visible?: boolean;
		} = {},
	): Promise<number> {
		const [job] = await db.insert(jobs).values({}).returning();
		const [row] = await db
			.insert(rawPostings)
			.values({
				source: "greenhouse",
				sourcePostingId: `p-${Math.random()}`,
				jobId: job?.id as number,
				url: "https://jobs.test/1",
				applyUrl: seed.applyUrl ?? null,
				title: seed.title ?? "SRE",
				company: seed.company ?? "Acme, Inc.",
				workplace: "remote",
				description: "A job.",
				firstSeenAt: new Date(),
				lastSeenAt: new Date(),
			})
			.returning({ id: rawPostings.id });
		const id = row?.id as number;
		if (seed.visible !== false) {
			const [filter] = await db
				.insert(filters)
				.values({ title: "sre", workplace: "any", maxAgeDays: 5, cap: 10 })
				.returning({ id: filters.id });
			await db.insert(filterPostings).values({
				filterId: filter?.id as number,
				postingId: id,
				firstRunId: 1,
			});
		}
		return id;
	}

	async function addSubmission(
		input: { title?: string; companyName?: string } = {},
	) {
		return call(
			router().submissions.create,
			{ title: "SRE", companyName: "Acme", ...input },
			cli,
		);
	}

	describe("create", () => {
		test("from a posting copies its title, company and link, and links the company", async () => {
			const postingId = await addPosting();
			const made = await createCompany(db, { name: "ACME" }, new Date());
			const companyId = "company" in made ? made.company.id : -1;

			const created = await call(
				router().submissions.create,
				{ postingId },
				cli,
			);
			expect(created).toMatchObject({
				postingId,
				title: "SRE",
				companyName: "Acme, Inc.",
				formUrl: "https://jobs.test/1",
				companyId,
				company: { id: companyId, name: "ACME" },
				currentStage: "saved",
				applyAction: "not_started",
				fields: [],
			});
			expect(created.stages).toHaveLength(1);
			expect(created.stages[0]).toMatchObject({
				stage: "saved",
				setBy: "yuri",
			});
		});

		test("uses the apply link when the posting has one, and a given value wins", async () => {
			const postingId = await addPosting({
				applyUrl: "https://jobs.test/apply",
			});
			const r = router();
			expect(
				(await call(r.submissions.create, { postingId }, cli)).formUrl,
			).toBe("https://jobs.test/apply");

			const own = await call(
				r.submissions.create,
				{ postingId, title: "Mine", formUrl: "https://x.test/f" },
				cli,
			);
			expect(own).toMatchObject({
				title: "Mine",
				formUrl: "https://x.test/f",
				companyName: "Acme, Inc.",
			});
		});

		test("starts only from a posting an enabled filter lets through", async () => {
			const hidden = await addPosting({ visible: false });
			const refused = await failure(
				call(router().submissions.create, { postingId: hidden }, cli),
			);
			expect(refused.code).toBe("NOT_FOUND");
		});

		test("the posting stays readable by its ID after its filter is switched off, while a submission points at it", async () => {
			const postingId = await addPosting();
			const r = router();
			expect(
				(await call(r.postings.get, { id: postingId }, cli)).posting,
			).toMatchObject({ id: postingId, description: "A job." });
			await call(r.submissions.create, { postingId }, cli);
			await db.update(filters).set({ enabled: false });
			// Out of the view, so out of the list, but its submission still shows it.
			expect(
				(await call(r.postings.list, { page: 1, limit: 50 }, cli)).total,
			).toBe(0);
			expect(
				(await call(r.postings.get, { id: postingId }, cli)).posting,
			).toMatchObject({ id: postingId, title: "SRE", description: "A job." });
			// A posting with no submission is gone with its filter.
			const other = await addPosting();
			await db.update(filters).set({ enabled: false });
			expect(
				(await failure(call(r.postings.get, { id: other }, cli))).code,
			).toBe("NOT_FOUND");
		});

		test("without a posting needs a title and a company name", async () => {
			const r = router();
			expect((await failure(call(r.submissions.create, {}, cli))).code).toBe(
				"BAD_REQUEST",
			);
			expect(
				(await failure(call(r.submissions.create, { title: "T" }, cli))).code,
			).toBe("BAD_REQUEST");

			const referral = await call(
				r.submissions.create,
				{ title: "T", companyName: "Referral Co" },
				cli,
			);
			expect(referral).toMatchObject({ postingId: null, companyId: null });
		});

		test("a company name with no key creates no link and is not an error", async () => {
			const created = await call(
				router().submissions.create,
				{ title: "T", companyName: "..." },
				cli,
			);
			expect(created).toMatchObject({ companyName: "...", companyId: null });
		});

		test("a missing posting is NOT_FOUND", async () => {
			expect(
				(
					await failure(
						call(router().submissions.create, { postingId: 9999 }, cli),
					)
				).code,
			).toBe("NOT_FOUND");
		});

		test("the caller decides who set the first stage", async () => {
			const created = await call(
				router().submissions.create,
				{ title: "T", companyName: "C" },
				chat,
			);
			expect(created.stages[0]?.setBy).toBe("ai");
		});
	});

	test("get of a missing ID is NOT_FOUND", async () => {
		expect(
			(await failure(call(router().submissions.get, { id: 99 }, cli))).code,
		).toBe("NOT_FOUND");
	});

	describe("setFields", () => {
		test("the caller decides each value's origin", async () => {
			const { id } = await addSubmission();
			const r = router();
			const item = (label: string) => ({
				label,
				type: "text" as const,
				value: { text: "x" },
			});
			const viaMcp = await call(
				r.submissions.setFields,
				{ id, fields: [item("A")] },
				mcp,
			);
			expect(viaMcp.fields[0]?.valueOrigin).toBe("ai");
			const viaPage = await call(
				r.submissions.setFields,
				{ id, fields: [item("B")] },
				page,
			);
			expect(viaPage.fields.find((f) => f.label === "B")?.valueOrigin).toBe(
				"yuri",
			);
			const viaSchedule = await call(
				r.submissions.setFields,
				{ id, fields: [item("C")] },
				as("schedule"),
			);
			expect(viaSchedule.fields.find((f) => f.label === "C")?.valueOrigin).toBe(
				"ai",
			);
		});

		test("a value Yuri typed is skipped for mcp and chat, replaced for page, cli and overwrite", async () => {
			const { id } = await addSubmission();
			const r = router();
			const typed = await call(
				r.submissions.setFields,
				{
					id,
					fields: [
						{ label: "Full name", type: "text", value: { text: "Yuri" } },
					],
				},
				page,
			);
			const fieldId = typed.fields[0]?.id as number;
			const again = (overwrite?: boolean) => ({
				id,
				fields: [
					{
						id: fieldId,
						label: "Renamed",
						value: { text: "new" },
						...(overwrite === undefined ? {} : { overwrite }),
					},
				],
			});

			const skipped = await call(r.submissions.setFields, again(), mcp);
			expect(skipped.skipped).toEqual([
				{ id: fieldId, label: "Renamed", reason: expect.any(String) },
			]);
			expect(skipped.fields[0]).toMatchObject({
				label: "Renamed",
				value: { text: "Yuri" },
				valueOrigin: "yuri",
			});

			const viaChat = await call(r.submissions.setFields, again(), chat);
			expect(viaChat.skipped).toHaveLength(1);

			const replaced = await call(r.submissions.setFields, again(true), mcp);
			expect(replaced.skipped).toEqual([]);
			expect(replaced.fields[0]).toMatchObject({
				value: { text: "new" },
				valueOrigin: "ai",
			});

			// Back to Yuri's value, then the callers that are not held to the rule.
			await call(
				r.submissions.setFields,
				{ id, fields: [{ id: fieldId, value: { text: "Yuri" } }] },
				page,
			);
			const viaCli = await call(r.submissions.setFields, again(), cli);
			expect(viaCli.skipped).toEqual([]);
			expect(viaCli.fields[0]?.value).toEqual({ text: "new" });
			await call(
				r.submissions.setFields,
				{ id, fields: [{ id: fieldId, value: { text: "Yuri" } }] },
				page,
			);
			const viaPage = await call(r.submissions.setFields, again(), page);
			expect(viaPage.fields[0]?.value).toEqual({ text: "new" });
		});

		test("refuses no items and more than 100", async () => {
			const { id } = await addSubmission();
			const r = router();
			expect(
				(await failure(call(r.submissions.setFields, { id, fields: [] }, mcp)))
					.code,
			).toBe("BAD_REQUEST");
			const many = Array.from({ length: 101 }, (_, i) => ({
				label: `Q${i}`,
				type: "text" as const,
			}));
			expect(
				(
					await failure(
						call(r.submissions.setFields, { id, fields: many }, mcp),
					)
				).code,
			).toBe("BAD_REQUEST");
		});

		test("sending the same call twice does not duplicate fields", async () => {
			const { id } = await addSubmission();
			const r = router();
			const fields: FieldInput[] = [
				{ label: "A", type: "text" },
				{ label: "B", type: "text" },
			];
			const first = await call(r.submissions.setFields, { id, fields }, mcp);
			const second = await call(r.submissions.setFields, { id, fields }, mcp);
			expect(second.fields.map((f) => f.id)).toEqual(
				first.fields.map((f) => f.id),
			);
			expect((await call(r.submissions.get, { id }, cli)).fields).toHaveLength(
				2,
			);
		});

		test("a bad item rolls back the call and names the item's label", async () => {
			const { id } = await addSubmission();
			const r = router();
			const error = await failure(
				call(
					r.submissions.setFields,
					{
						id,
						fields: [
							{ label: "Good", type: "text" },
							{ label: "Bad", type: "text", value: { yesNo: true } },
						],
					},
					mcp,
				),
			);
			expect(error.code).toBe("BAD_REQUEST");
			expect(error.message).toContain("Bad");
			expect((await call(r.submissions.get, { id }, cli)).fields).toEqual([]);
		});

		test("a choice value outside the options names the field", async () => {
			const { id } = await addSubmission();
			const error = await failure(
				call(
					router().submissions.setFields,
					{
						id,
						fields: [
							{
								label: "Where do you live?",
								type: "choice",
								options: ["Brazil", "Chile"],
								value: { text: "Peru" },
							},
						],
					},
					mcp,
				),
			);
			expect(error.code).toBe("BAD_REQUEST");
			expect(error.message).toContain("Where do you live?");
		});

		test("a missing submission is NOT_FOUND", async () => {
			expect(
				(
					await failure(
						call(
							router().submissions.setFields,
							{ id: 99, fields: [{ label: "A", type: "text" }] },
							mcp,
						),
					)
				).code,
			).toBe("NOT_FOUND");
		});

		test("sets a field of every type in one call", async () => {
			const { id } = await addSubmission();
			const r = router();
			const set = await call(
				r.submissions.setFields,
				{ id, fields: nineFields() },
				mcp,
			);
			for (const fields of [
				set.fields,
				(await call(r.submissions.get, { id }, cli)).fields,
			]) {
				expect(fields).toHaveLength(9);
				expect(fields.map((f) => f.position)).toEqual([
					0, 1, 2, 3, 4, 5, 6, 7, 8,
				]);
				expect(fields.map((f) => f.value)).toEqual(NINE_VALUES);
				expect(fields.every((f) => f.valueOrigin === "ai")).toBe(true);
			}
			expect(set.skipped).toEqual([]);
		});

		test("through the MCP tool, every type of field", async () => {
			const { id } = await addSubmission();
			const app = createApp({ ...deps(), allowedHosts: allowedHosts(4400) });
			const client = new Client({ name: "submissions-test", version: "0.0.0" });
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
				const result = await client.callTool({
					name: "submissions_setFields",
					arguments: { id, fields: nineFields() },
				});
				expect(result.isError).toBeUndefined();
				const { fields } = result.structuredContent as {
					fields: { value: unknown; valueOrigin: string }[];
				};
				expect(fields).toHaveLength(9);
				expect(fields.map((f) => f.value)).toEqual(NINE_VALUES);
				expect(fields.every((f) => f.valueOrigin === "ai")).toBe(true);

				// A delete cannot be undone: MCP clients are told so.
				const { tools } = await client.listTools();
				const hint = (name: string) =>
					tools.find((t) => t.name === name)?.annotations;
				for (const name of [
					"submissions_delete",
					"submissions_deleteField",
					"submissions_deleteStage",
				]) {
					expect(hint(name)?.destructiveHint, name).toBe(true);
				}
				for (const name of ["submissions_create", "submissions_get"]) {
					expect(hint(name), name).not.toHaveProperty("destructiveHint");
				}
				expect(hint("submissions_get")?.readOnlyHint).toBe(true);
				expect(hint("submissions_create")?.readOnlyHint).toBe(false);
			} finally {
				await client.close();
			}
		});

		test("through the web chat, every type of field, in one tool call", async () => {
			const { id } = await addSubmission();
			let turn = 0;
			const model = new MockLanguageModelV4({
				doStream: async () =>
					turn++ === 0
						? toolCallTurn("submissions_setFields", "call-1", {
								id,
								fields: nineFields(),
							})
						: textTurn("done"),
			});
			const app = createApp({
				...deps(),
				allowedHosts: allowedHosts(4400),
				chatModel: () => model,
				chatLog: () => undefined,
			});
			const response = await app.fetch(chatRequest("fill it"));
			expect(await response.text()).toContain("done");
			expect(model.doStreamCalls).toHaveLength(2);

			const stored = await call(router().submissions.get, { id }, cli);
			expect(stored.fields.map((f) => f.value)).toEqual(NINE_VALUES);
			expect(stored.fields.every((f) => f.valueOrigin === "ai")).toBe(true);
		});

		test("the chat creates and fills a submission in two tool calls", async () => {
			let turn = 0;
			const model = new MockLanguageModelV4({
				doStream: async () => {
					turn++;
					if (turn === 1) {
						return toolCallTurn("submissions_create", "call-1", {
							title: "SRE",
							companyName: "Acme",
						});
					}
					if (turn === 2) {
						return toolCallTurn("submissions_setFields", "call-2", {
							id: 1,
							fields: nineFields(),
						});
					}
					return textTurn("filled");
				},
			});
			const logged: string[] = [];
			const app = createApp({
				...deps(),
				allowedHosts: allowedHosts(4400),
				chatModel: () => model,
				chatLog: (entry) => logged.push(`${entry.tool}:${entry.ok}`),
			});
			expect(await (await app.fetch(chatRequest("go"))).text()).toContain(
				"filled",
			);
			expect(model.doStreamCalls).toHaveLength(3);
			expect(logged).toEqual([
				"submissions_create:true",
				"submissions_setFields:true",
			]);
			expect(logged.length).toBeLessThan(MAX_CHAT_STEPS);
			const stored = await call(router().submissions.get, { id: 1 }, cli);
			expect(stored.fields).toHaveLength(9);
		});
	});

	describe("stages", () => {
		test("addStage moves the submission and records who did it", async () => {
			const { id } = await addSubmission();
			const r = router();
			const moved = await call(
				r.submissions.addStage,
				{ id, stage: "applied" },
				chat,
			);
			expect(moved.currentStage).toBe("applied");
			expect(moved.stages.map((s) => s.stage)).toEqual(["saved", "applied"]);
			expect(moved.stages[1]?.setBy).toBe("ai");
		});

		test("a date after today is BAD_REQUEST and a missing person is NOT_FOUND", async () => {
			const { id } = await addSubmission();
			const r = router();
			expect(
				(
					await failure(
						call(
							r.submissions.addStage,
							{ id, stage: "applied", date: "2999-01-01" },
							cli,
						),
					)
				).code,
			).toBe("BAD_REQUEST");
			expect(
				(
					await failure(
						call(
							r.submissions.addStage,
							{ id, stage: "screening", personId: 9999 },
							cli,
						),
					)
				).code,
			).toBe("NOT_FOUND");
			expect(
				(
					await failure(
						call(r.submissions.addStage, { id: 99, stage: "applied" }, cli),
					)
				).code,
			).toBe("NOT_FOUND");
		});

		test("addStage stores the outcome, the note and the person", async () => {
			const { id } = await addSubmission();
			const made = await createCompany(db, { name: "Acme" }, new Date());
			const companyId = "company" in made ? made.company.id : -1;
			const person = await addPerson(
				db,
				companyId,
				{ name: "Sam Recruiter" },
				new Date(),
			);
			const moved = await call(
				router().submissions.addStage,
				{
					id,
					stage: "screening",
					outcome: "passed",
					note: "30 minutes, video",
					personId: person.id,
				},
				cli,
			);
			expect(moved.stages.at(-1)).toMatchObject({
				stage: "screening",
				outcome: "passed",
				note: "30 minutes, video",
				personId: person.id,
			});
		});

		test("deleteStage keeps the last row", async () => {
			const { id, stages } = await addSubmission();
			const r = router();
			const only = stages[0]?.id as number;
			expect(
				(
					await failure(
						call(r.submissions.deleteStage, { id, stageId: only }, cli),
					)
				).code,
			).toBe("CONFLICT");

			const moved = await call(
				r.submissions.addStage,
				{ id, stage: "applied" },
				cli,
			);
			const other = await addSubmission();
			expect(
				(
					await failure(
						call(
							r.submissions.deleteStage,
							{ id, stageId: other.stages[0]?.id as number },
							cli,
						),
					)
				).code,
			).toBe("NOT_FOUND");

			expect(
				await call(
					r.submissions.deleteStage,
					{ id, stageId: moved.stages[1]?.id as number },
					cli,
				),
			).toEqual({});
			expect((await call(r.submissions.get, { id }, cli)).stages).toHaveLength(
				1,
			);
		});
	});

	test("deleteField removes a field and leaves the others where they are", async () => {
		const { id } = await addSubmission();
		const r = router();
		const set = await call(
			r.submissions.setFields,
			{
				id,
				fields: [
					{ label: "A", type: "text" },
					{ label: "B", type: "text" },
					{ label: "C", type: "text" },
				],
			},
			mcp,
		);
		const [a, b, c] = set.fields;
		expect(
			await call(
				r.submissions.deleteField,
				{ id, fieldId: b?.id as number },
				cli,
			),
		).toEqual({});
		const left = (await call(r.submissions.get, { id }, cli)).fields;
		expect(left.map((f) => [f.id, f.position])).toEqual([
			[a?.id as number, 0],
			[c?.id as number, 2],
		]);

		const again = await failure(
			call(r.submissions.deleteField, { id, fieldId: b?.id as number }, cli),
		);
		expect(again.code).toBe("NOT_FOUND");
		const other = await addSubmission();
		expect(
			(
				await failure(
					call(
						r.submissions.deleteField,
						{ id: other.id, fieldId: a?.id as number },
						cli,
					),
				)
			).code,
		).toBe("NOT_FOUND");
	});

	describe("update", () => {
		test("links and unlinks a company, and refuses one that does not exist", async () => {
			const { id } = await addSubmission();
			const r = router();
			const made = await createCompany(db, { name: "Other Co" }, new Date());
			const companyId = "company" in made ? made.company.id : -1;

			expect(
				(await call(r.submissions.update, { id, companyId }, cli)).company,
			).toEqual({ id: companyId, name: "Other Co" });
			expect(
				(
					await failure(
						call(r.submissions.update, { id, companyId: 9999 }, cli),
					)
				).code,
			).toBe("NOT_FOUND");
			expect(
				(await call(r.submissions.update, { id, companyId: null }, cli))
					.company,
			).toBeNull();
		});

		test("refuses a blank title and a link that is not http or https", async () => {
			const { id } = await addSubmission();
			const r = router();
			expect(
				(await failure(call(r.submissions.update, { id, title: "  " }, cli)))
					.code,
			).toBe("BAD_REQUEST");
			expect(
				(
					await failure(
						call(
							r.submissions.update,
							{ id, formUrl: "javascript:alert(1)" },
							cli,
						),
					)
				).code,
			).toBe("BAD_REQUEST");
		});

		test("changes the CV text and the note, and with only an ID changes nothing", async () => {
			const { id, updatedAt } = await addSubmission();
			const r = router();
			expect(await call(r.submissions.update, { id }, cli)).toMatchObject({
				updatedAt,
			});
			const changed = await call(
				r.submissions.update,
				{ id, cvText: "My CV", note: "n" },
				cli,
			);
			expect(changed).toMatchObject({ cvText: "My CV", note: "n" });
			const cleared = await call(r.submissions.update, { id, note: null }, cli);
			expect(cleared.note).toBeNull();
		});

		test("a missing submission is NOT_FOUND", async () => {
			expect(
				(
					await failure(
						call(router().submissions.update, { id: 99, note: "x" }, cli),
					)
				).code,
			).toBe("NOT_FOUND");
		});
	});

	test("list filters by stage, company and posting, newest stage first, and pages", async () => {
		const postingId = await addPosting();
		const made = await createCompany(db, { name: "Linked Co" }, new Date());
		const companyId = "company" in made ? made.company.id : -1;
		const r = router();
		const first = await call(
			r.submissions.create,
			{ postingId, title: "One", companyName: "Acme" },
			cli,
		);
		const second = await addSubmission({ title: "Two" });
		const third = await addSubmission({ title: "Three" });
		await call(r.submissions.update, { id: second.id, companyId }, cli);
		for (const { id } of [second, third]) {
			await call(r.submissions.addStage, { id, stage: "applied" }, cli);
		}

		const all = await call(r.submissions.list, { page: 1, limit: 100 }, cli);
		expect(all.total).toBe(3);
		expect(all.submissions.map((s) => s.id)).toEqual([
			third.id,
			second.id,
			first.id,
		]);
		expect(all.submissions[0]).toMatchObject({
			currentStage: "applied",
			title: "Three",
		});
		expect(all.submissions[0]?.stageEnteredAt).toBeDefined();

		const applied = await call(
			r.submissions.list,
			{ stage: "applied", page: 1, limit: 100 },
			cli,
		);
		expect(applied.submissions.map((s) => s.id)).toEqual([third.id, second.id]);
		expect(applied.total).toBe(2);

		expect(
			(
				await call(r.submissions.list, { companyId, page: 1, limit: 100 }, cli)
			).submissions.map((s) => s.id),
		).toEqual([second.id]);
		expect(
			(
				await call(r.submissions.list, { postingId, page: 1, limit: 100 }, cli)
			).submissions.map((s) => s.id),
		).toEqual([first.id]);

		const paged = await call(r.submissions.list, { page: 2, limit: 2 }, cli);
		expect(paged.submissions.map((s) => s.id)).toEqual([first.id]);
		expect(paged).toMatchObject({ page: 2, limit: 2, total: 3 });
	});

	test("text prints the design's example exactly", async () => {
		const r = router();
		const { id } = await call(
			r.submissions.create,
			{
				title: "Staff Site Reliability Engineer",
				companyName: "Acme Inc.",
				formUrl: "https://boards.example.com/acme/jobs/4821/apply",
				cvText: "Alex Example\nStaff SRE, 15 years",
			},
			cli,
		);
		const fields = nineFields();
		const why = fields[1] as FieldInput;
		why.value = {
			text: "I run Kubernetes platforms for a living.\nI want to work on reliability at your scale.",
		};
		const link = fields[6] as FieldInput;
		link.value = null;
		await call(r.submissions.setFields, { id, fields }, mcp);

		expect(await call(r.submissions.text, { id }, cli)).toEqual({
			text: `Staff Site Reliability Engineer at Acme Inc.
Form: https://boards.example.com/acme/jobs/4821/apply

Full name (required)
Alex Example

Why do you want this role? (required)
I run Kubernetes platforms for a living.
I want to work on reliability at your scale.

Where do you live?
Brazil

Which clouds have you used?
AWS
GCP

Do you need visa sponsorship? (required)
No

Earliest start date
2026-12-14

Portfolio or GitHub link
(empty)

Resume
resume.pdf (/Users/alex/Documents/resume.pdf)

Expected salary (required)
150000 USD per year

CV
Alex Example
Staff SRE, 15 years`,
		});
		expect(
			(await failure(call(r.submissions.text, { id: 99 }, cli))).code,
		).toBe("NOT_FOUND");
	});

	test("delete works for an MCP caller, and the submission is gone", async () => {
		const { id } = await addSubmission();
		const r = router();
		expect(await call(r.submissions.delete, { id }, mcp)).toEqual({});
		expect((await failure(call(r.submissions.get, { id }, cli))).code).toBe(
			"NOT_FOUND",
		);
		expect((await failure(call(r.submissions.delete, { id }, cli))).code).toBe(
			"NOT_FOUND",
		);
	});
});

// A scripted model for the chat tests: turns that call a tool, and a turn
// that answers. Copied from router.test.ts, with an `input` for the tool call.

type MockOptions = NonNullable<
	ConstructorParameters<typeof MockLanguageModelV4>[0]
>;
type StreamResult = Awaited<
	ReturnType<Extract<MockOptions["doStream"], (...args: never[]) => unknown>>
>;
type StreamPart =
	StreamResult["stream"] extends ReadableStream<infer P> ? P : never;

const usage = {
	inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 1, text: 1, reasoning: 0 },
};

function streamOf(parts: StreamPart[]): StreamResult {
	return {
		stream: new ReadableStream<StreamPart>({
			start(controller) {
				for (const part of parts) {
					controller.enqueue(part);
				}
				controller.close();
			},
		}),
	};
}

function toolCallTurn(
	toolName: string,
	id: string,
	input: unknown,
): StreamResult {
	return streamOf([
		{ type: "stream-start", warnings: [] },
		{
			type: "tool-call",
			toolCallId: id,
			toolName,
			input: JSON.stringify(input),
		},
		{
			type: "finish",
			finishReason: { unified: "tool-calls", raw: undefined },
			usage,
		},
	]);
}

function textTurn(text: string): StreamResult {
	return streamOf([
		{ type: "stream-start", warnings: [] },
		{ type: "text-start", id: "t" },
		{ type: "text-delta", id: "t", delta: text },
		{ type: "text-end", id: "t" },
		{
			type: "finish",
			finishReason: { unified: "stop", raw: undefined },
			usage,
		},
	]);
}

function chatRequest(text: string): Request {
	return new Request(`${BASE}/chat`, {
		method: "POST",
		headers: { ...HOST, "content-type": "application/json" },
		body: JSON.stringify({
			messages: [{ id: "m1", role: "user", parts: [{ type: "text", text }] }],
		}),
	});
}
