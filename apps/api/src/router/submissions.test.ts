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
import type {
	Field,
	FieldInput,
	FieldValue,
	ProfileEntryInput,
	Skipped,
	StartedBy,
} from "@exporter/contract";
import { filterPostings, filters } from "@exporter/filters";
import { jobs, rawPostings } from "@exporter/postings";
import { requestApproval } from "@exporter/submissions";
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
const agent = as("agent");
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
				setBy: "user",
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

		describe("links the stored posting its form link names", () => {
			/** A raw ATS row; `expired` marks it past its time to live. */
			async function addAts(
				id: string,
				seed: { source?: string; expired?: boolean } = {},
			): Promise<number> {
				const [job] = await db.insert(jobs).values({}).returning();
				const [row] = await db
					.insert(rawPostings)
					.values({
						source: seed.source ?? "greenhouse",
						sourcePostingId: `acme:${id}`,
						jobId: job?.id as number,
						url: `https://boards.greenhouse.io/acme/jobs/${id}`,
						title: "SRE",
						company: "Acme",
						workplace: "remote",
						description: "A job.",
						firstSeenAt: new Date(),
						lastSeenAt: new Date(),
						expiredAt: seed.expired ? new Date() : null,
					})
					.returning({ id: rawPostings.id });
				return row?.id as number;
			}

			test("on create, when exactly one stored job has that ATS id", async () => {
				const stored = await addAts("4001");
				const created = await call(
					router().submissions.create,
					{
						title: "SRE",
						companyName: "Acme",
						formUrl: "https://boards.greenhouse.io/acme/jobs/4001#app",
					},
					cli,
				);
				expect(created).toMatchObject({
					postingId: stored,
					postingLinked: true,
				});
			});

			test("not when nothing, an expired row, or only a page-address match is found", async () => {
				const r = router();
				const create = (formUrl: string) =>
					call(
						r.submissions.create,
						{ title: "T", companyName: "A", formUrl },
						cli,
					);
				expect(
					await create("https://boards.greenhouse.io/acme/jobs/9"),
				).toMatchObject({ postingId: null, postingLinked: false });
				await addAts("4002", { expired: true });
				expect(
					await create("https://boards.greenhouse.io/acme/jobs/4002"),
				).toMatchObject({ postingId: null, postingLinked: false });
				// A row with the same page address but another source and id.
				const [job] = await db.insert(jobs).values({}).returning();
				await db.insert(rawPostings).values({
					source: "remotive",
					sourcePostingId: "r-1",
					jobId: job?.id as number,
					url: "https://careers.test/job/55",
					title: "SRE",
					company: "Acme",
					workplace: "remote",
					description: "A job.",
					firstSeenAt: new Date(),
					lastSeenAt: new Date(),
				});
				expect(await create("https://careers.test/job/55")).toMatchObject({
					postingId: null,
					postingLinked: false,
				});
			});

			test("not when two stored rows have that ATS id", async () => {
				await addAts("4003");
				const [job] = await db.insert(jobs).values({}).returning();
				await db.insert(rawPostings).values({
					source: "greenhouse",
					sourcePostingId: "other:4003",
					jobId: job?.id as number,
					url: "https://boards.greenhouse.io/other/jobs/4003",
					title: "SRE",
					company: "Other",
					workplace: "remote",
					description: "A job.",
					firstSeenAt: new Date(),
					lastSeenAt: new Date(),
				});
				const created = await call(
					router().submissions.create,
					{
						title: "T",
						companyName: "A",
						formUrl: "https://boards.greenhouse.io/acme/jobs/4003",
					},
					cli,
				);
				expect(created).toMatchObject({
					postingId: null,
					postingLinked: false,
				});
			});

			test("never for a LinkedIn address", async () => {
				await addAts("4004");
				const created = await call(
					router().submissions.create,
					{
						title: "T",
						companyName: "A",
						formUrl:
							"https://www.linkedin.com/jobs/view/1?url=https://boards.greenhouse.io/acme/jobs/4004",
					},
					cli,
				);
				expect(created).toMatchObject({
					postingId: null,
					postingLinked: false,
				});
			});

			test("an explicit postingId is left as it is", async () => {
				await addAts("4005");
				const own = await addPosting();
				const created = await call(
					router().submissions.create,
					{
						postingId: own,
						formUrl: "https://boards.greenhouse.io/acme/jobs/4005",
					},
					cli,
				);
				expect(created).toMatchObject({
					postingId: own,
					postingLinked: false,
				});
			});

			test("on update, when the form link changes on a submission with no posting", async () => {
				const stored = await addAts("4006");
				const r = router();
				const created = await call(
					r.submissions.create,
					{ title: "T", companyName: "A" },
					cli,
				);
				expect(created).toMatchObject({ postingLinked: false });
				const updated = await call(
					r.submissions.update,
					{
						id: created.id,
						formUrl: "https://boards.greenhouse.io/acme/jobs/4006",
					},
					cli,
				);
				expect(updated).toMatchObject({
					postingId: stored,
					postingLinked: true,
				});
				// A later change does not move a posting that is set.
				await addAts("4007");
				const again = await call(
					r.submissions.update,
					{
						id: created.id,
						formUrl: "https://boards.greenhouse.io/acme/jobs/4007",
					},
					cli,
				);
				expect(again).toMatchObject({
					postingId: stored,
					postingLinked: false,
				});
			});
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
				"user",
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

		test("a value the user typed is skipped for mcp, chat and agent, replaced for page, cli and overwrite", async () => {
			const { id } = await addSubmission();
			const r = router();
			const typed = await call(
				r.submissions.setFields,
				{
					id,
					fields: [
						{ label: "Full name", type: "text", value: { text: "Alex" } },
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
				value: { text: "Alex" },
				valueOrigin: "user",
			});

			const viaChat = await call(r.submissions.setFields, again(), chat);
			expect(viaChat.skipped).toHaveLength(1);
			const viaAgent = await call(r.submissions.setFields, again(), agent);
			expect(viaAgent.skipped).toHaveLength(1);
			expect(viaAgent.fields[0]).toMatchObject({
				value: { text: "Alex" },
				valueOrigin: "user",
			});

			const replaced = await call(r.submissions.setFields, again(true), mcp);
			expect(replaced.skipped).toEqual([]);
			expect(replaced.fields[0]).toMatchObject({
				value: { text: "new" },
				valueOrigin: "ai",
			});

			// Back to the user's value, then the callers that are not held to the rule.
			await call(
				r.submissions.setFields,
				{ id, fields: [{ id: fieldId, value: { text: "Alex" } }] },
				page,
			);
			const viaCli = await call(r.submissions.setFields, again(), cli);
			expect(viaCli.skipped).toEqual([]);
			expect(viaCli.fields[0]?.value).toEqual({ text: "new" });
			await call(
				r.submissions.setFields,
				{ id, fields: [{ id: fieldId, value: { text: "Alex" } }] },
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

	describe("from the profile", () => {
		/** Reviewed entries, written by the page. */
		async function entries(items: ProfileEntryInput[], who = cli) {
			return call(router().profile.set, { entries: items }, who);
		}

		const textEntry = (
			key: string,
			label: string,
			value?: string,
		): ProfileEntryInput => ({
			key,
			label,
			type: "text",
			...(value === undefined ? {} : { value: { text: value } }),
		});

		async function fill(
			id: number,
			fields: FieldInput[],
			who = cli,
		): Promise<{ fields: Field[]; skipped: Skipped[] }> {
			return call(router().submissions.setFields, { id, fields }, who);
		}

		test("copies a value of the same type, with the key, the note and the caller as origin", async () => {
			const { id } = await addSubmission();
			await entries([
				textEntry("identity.full_name", "Full name", "Alex Example"),
				{
					key: "pay.eur",
					label: "Pay, EUR",
					type: "money",
					value: { amount: 7000, currency: "EUR", period: "month" },
				},
			]);
			const { fields, skipped } = await fill(id, [
				{
					label: "Your name",
					type: "text",
					fromProfile: "identity.full_name",
				},
				{ label: "Expected pay", type: "money", fromProfile: "pay.eur" },
			]);
			expect(skipped).toEqual([]);
			expect(fields[0]).toMatchObject({
				value: { text: "Alex Example" },
				valueOrigin: "user",
				profileKey: "identity.full_name",
				originNote: "profile: identity.full_name",
			});
			expect(fields[1]).toMatchObject({
				value: { amount: 7000, currency: "EUR", period: "month" },
				profileKey: "pay.eur",
			});

			// The same copy by an AI is written by an AI.
			const second = await addSubmission();
			const byAi = await fill(
				second.id,
				[{ label: "Name", type: "text", fromProfile: "identity.full_name" }],
				mcp,
			);
			expect(byAi.fields[0]).toMatchObject({
				valueOrigin: "ai",
				profileKey: "identity.full_name",
			});
		});

		test("the item's own note wins over the default one", async () => {
			const { id } = await addSubmission();
			await entries([textEntry("identity.full_name", "Full name", "Alex")]);
			const { fields } = await fill(id, [
				{
					label: "Name",
					type: "text",
					fromProfile: "identity.full_name",
					originNote: "from the CV header",
				},
			]);
			expect(fields[0]).toMatchObject({
				originNote: "from the CV header",
				profileKey: "identity.full_name",
			});
		});

		test("fills an existing field found by label or by id", async () => {
			const { id } = await addSubmission();
			await entries([textEntry("identity.full_name", "Full name", "Alex")]);
			const created = await fill(id, [{ label: "Name", type: "text" }]);
			const fieldId = created.fields[0]?.id as number;
			const byLabel = await fill(id, [
				{ label: "name", fromProfile: "identity.full_name" },
			]);
			expect(byLabel.fields[0]?.value).toEqual({ text: "Alex" });
			await fill(id, [{ id: fieldId, value: null }]);
			const byId = await fill(id, [
				{ id: fieldId, fromProfile: "identity.full_name" },
			]);
			expect(byId.fields[0]).toMatchObject({
				id: fieldId,
				value: { text: "Alex" },
			});
		});

		test("matches a choice and a multiple choice to the field's options ignoring case, in their spelling", async () => {
			const { id } = await addSubmission();
			await entries([
				{
					key: "location.country",
					label: "Country",
					type: "choice",
					value: { text: "brazil" },
				},
				{
					key: "tools.clouds",
					label: "Clouds",
					type: "multi_choice",
					value: { choices: ["aws", "GCP"] },
				},
				{
					key: "location.other",
					label: "Other country",
					type: "choice",
					value: { text: "Peru" },
				},
				{
					key: "tools.more",
					label: "More clouds",
					type: "multi_choice",
					value: { choices: ["AWS", "Azure"] },
				},
			]);
			const { fields, skipped } = await fill(id, [
				{
					label: "Where do you live?",
					type: "choice",
					options: ["Brazil", "Chile"],
					fromProfile: "location.country",
				},
				{
					label: "Clouds used",
					type: "multi_choice",
					options: ["AWS", "GCP"],
					fromProfile: "tools.clouds",
				},
				{
					label: "Other country?",
					type: "choice",
					options: ["Brazil", "Chile"],
					fromProfile: "location.other",
				},
				{
					label: "More clouds used",
					type: "multi_choice",
					options: ["AWS", "GCP"],
					fromProfile: "tools.more",
				},
			]);
			expect(fields.map((f) => f.value)).toEqual([
				{ text: "Brazil" },
				{ choices: ["AWS", "GCP"] },
				null,
				null,
			]);
			expect(skipped).toEqual([
				{
					id: fields[2]?.id as number,
					label: "Other country?",
					reason: "no matching option",
				},
				{
					id: fields[3]?.id as number,
					label: "More clouds used",
					reason: "no matching option",
				},
			]);
			// The fields exist, empty, and name no entry.
			expect(fields[2]).toMatchObject({ profileKey: null, valueOrigin: null });
		});

		test("gives a text or long text field the text form of an entry of another type", async () => {
			const { id } = await addSubmission();
			await entries([
				{
					key: "pay.eur",
					label: "Pay, EUR",
					type: "money",
					value: { amount: 7000, currency: "eur", period: "month" },
				},
				{
					key: "tools.clouds",
					label: "Clouds",
					type: "multi_choice",
					value: { choices: ["AWS", "GCP"] },
				},
				{
					key: "compliance.consent",
					label: "Consent",
					type: "yes_no",
					value: { yesNo: true },
				},
				{
					key: "answers.why",
					label: "Why?",
					type: "long_text",
					value: { text: "Line one\nLine two" },
				},
			]);
			const { fields, skipped } = await fill(id, [
				{ label: "Pay as text", type: "text", fromProfile: "pay.eur" },
				{
					label: "Clouds as text",
					type: "long_text",
					fromProfile: "tools.clouds",
				},
				{
					label: "Consent as text",
					type: "text",
					fromProfile: "compliance.consent",
				},
				{ label: "Why, short", type: "text", fromProfile: "answers.why" },
			]);
			expect(skipped).toEqual([]);
			expect(fields.map((f) => f.value)).toEqual([
				{ text: "7000 EUR per month" },
				{ text: "AWS, GCP" },
				{ text: "Yes" },
				{ text: "Line one\nLine two" },
			]);
		});

		test("any other pair of types is skipped as a type mismatch", async () => {
			const { id } = await addSubmission();
			await entries([
				textEntry("identity.full_name", "Full name", "Alex"),
				{
					key: "availability.start",
					label: "Start",
					type: "date",
					value: { date: "2026-12-14" },
				},
			]);
			const { fields, skipped } = await fill(id, [
				{
					label: "Start date",
					type: "date",
					fromProfile: "identity.full_name",
				},
				{ label: "Amount", type: "money", fromProfile: "availability.start" },
				{ label: "Home page", type: "link", fromProfile: "identity.full_name" },
			]);
			expect(skipped.map((s) => s.reason)).toEqual([
				"type mismatch",
				"type mismatch",
				"type mismatch",
			]);
			expect(skipped.map((s) => s.label)).toEqual([
				"Start date",
				"Amount",
				"Home page",
			]);
			expect(fields.every((f) => f.value === null)).toBe(true);
		});

		test("an entry that is missing, not reviewed or without a value is skipped, with the reason", async () => {
			const { id } = await addSubmission();
			await entries([textEntry("identity.draft", "Draft", "unreviewed")], mcp);
			await entries([textEntry("identity.empty", "Empty")]);
			const { fields, skipped } = await fill(id, [
				{ label: "A", type: "text", fromProfile: "identity.nobody" },
				{ label: "B", type: "text", fromProfile: "identity.draft" },
				{ label: "C", type: "text", fromProfile: "identity.empty" },
			]);
			expect(skipped.map((s) => s.reason)).toEqual([
				"no profile entry with key identity.nobody",
				"profile entry identity.draft is not reviewed",
				"entry has no value",
			]);
			expect(fields.every((f) => f.value === null)).toBe(true);
		});

		test("both a value and fromProfile, or a profileKey and fromProfile, is refused", async () => {
			const { id } = await addSubmission();
			await entries([textEntry("identity.full_name", "Full name", "Alex")]);
			const both = await failure(
				fill(id, [
					{
						label: "A",
						type: "text",
						value: { text: "x" },
						fromProfile: "identity.full_name",
					},
				]),
			);
			expect(both.code).toBe("BAD_REQUEST");
			expect(both.message).toContain("value or fromProfile");
			const keyed = await failure(
				fill(id, [
					{
						label: "A",
						type: "text",
						profileKey: "identity.full_name",
						fromProfile: "identity.full_name",
					},
				]),
			);
			expect(keyed.code).toBe("BAD_REQUEST");
			const untyped = await failure(
				fill(id, [{ label: "New", fromProfile: "identity.full_name" }]),
			);
			expect(untyped.code).toBe("BAD_REQUEST");
			expect(untyped.message).toContain("a type is required");
			expect(
				(await call(router().submissions.get, { id }, cli)).fields,
			).toEqual([]);
		});

		test("a missing submission is not found, with or without fromProfile", async () => {
			expect(
				(
					await failure(
						fill(99, [{ label: "A", type: "text", fromProfile: "a.b" }]),
					)
				).code,
			).toBe("NOT_FOUND");
		});

		test("an MCP copy onto a value the user typed is skipped; with overwrite it replaces and links", async () => {
			const { id } = await addSubmission();
			await entries([
				textEntry("identity.full_name", "Full name", "From profile"),
			]);
			await fill(id, [
				{ label: "Name", type: "text", value: { text: "Typed by Alex" } },
			]);
			const skippedCopy = await fill(
				id,
				[{ label: "Name", fromProfile: "identity.full_name" }],
				mcp,
			);
			expect(skippedCopy.skipped).toHaveLength(1);
			expect(skippedCopy.fields[0]).toMatchObject({
				value: { text: "Typed by Alex" },
				profileKey: null,
			});

			const replaced = await fill(
				id,
				[
					{
						label: "Name",
						fromProfile: "identity.full_name",
						overwrite: true,
					},
				],
				mcp,
			);
			expect(replaced.skipped).toEqual([]);
			expect(replaced.fields[0]).toMatchObject({
				value: { text: "From profile" },
				valueOrigin: "ai",
				profileKey: "identity.full_name",
			});
		});

		test("profileKey alone records or clears the link without copying", async () => {
			const { id } = await addSubmission();
			await fill(id, [
				{ label: "Name", type: "text", value: { text: "Typed" } },
			]);
			const linked = await fill(id, [
				{ label: "Name", profileKey: "identity.full_name" },
			]);
			expect(linked.fields[0]).toMatchObject({
				value: { text: "Typed" },
				profileKey: "identity.full_name",
			});
			const cleared = await fill(id, [{ label: "Name", profileKey: null }]);
			expect(cleared.fields[0]).toMatchObject({
				value: { text: "Typed" },
				profileKey: null,
			});
		});

		test("a later value from the user unlinks the field; deleting the entry leaves the field alone", async () => {
			const { id } = await addSubmission();
			const { entries: made } = await entries([
				textEntry("identity.full_name", "Full name", "Alex"),
				textEntry("identity.phone", "Phone", "123"),
			]);
			await fill(id, [
				{ label: "Name", type: "text", fromProfile: "identity.full_name" },
				{ label: "Phone", type: "text", fromProfile: "identity.phone" },
			]);
			const edited = await fill(id, [
				{ label: "Name", value: { text: "Alexander" } },
			]);
			expect(edited.fields[0]).toMatchObject({
				value: { text: "Alexander" },
				profileKey: null,
			});

			await call(router().profile.delete, { id: made[1]?.id as number }, cli);
			const stored = await call(router().submissions.get, { id }, cli);
			expect(stored.fields[1]).toMatchObject({
				value: { text: "123" },
				profileKey: "identity.phone",
			});
		});
	});

	describe("suggestions", () => {
		async function entries(items: ProfileEntryInput[], who = cli) {
			return call(router().profile.set, { entries: items }, who);
		}

		async function suggestions(id: number) {
			return (await call(router().submissions.suggestions, { id }, cli))
				.suggestions;
		}

		test("one reviewed entry for each field with no value, by label or by key", async () => {
			const { id } = await addSubmission();
			await entries([
				{
					key: "identity.full_name",
					label: "Full name",
					type: "text",
					value: { text: "Alex Example" },
				},
				{
					key: "identity.legal",
					label: "Legal name",
					type: "text",
					value: { text: "Alexander Example" },
				},
				{
					key: "pay.eur",
					label: "Expected pay, EUR",
					type: "money",
					value: { amount: 7000, currency: "EUR", period: "month" },
				},
			]);
			await call(
				router().submissions.setFields,
				{
					id,
					fields: [
						{ label: "Full name *", type: "text" },
						{
							label: "Official name",
							type: "text",
							profileKey: "identity.legal",
						},
						{ label: "Expected pay, EUR:", type: "money" },
						{ label: "Phone", type: "text" },
						{ label: "Full name", type: "text", value: { text: "typed" } },
					],
				},
				cli,
			);
			const found = await suggestions(id);
			expect(found).toEqual([
				{
					fieldId: expect.any(Number),
					fieldLabel: "Full name *",
					entryId: expect.any(Number),
					entryKey: "identity.full_name",
					entryLabel: "Full name",
					valueText: "Alex Example",
					matchedBy: "label",
				},
				{
					fieldId: expect.any(Number),
					fieldLabel: "Official name",
					entryId: expect.any(Number),
					entryKey: "identity.legal",
					entryLabel: "Legal name",
					valueText: "Alexander Example",
					matchedBy: "key",
				},
				{
					fieldId: expect.any(Number),
					fieldLabel: "Expected pay, EUR:",
					entryId: expect.any(Number),
					entryKey: "pay.eur",
					entryLabel: "Expected pay, EUR",
					valueText: "7000 EUR per month",
					matchedBy: "label",
				},
			]);
		});

		test("leaves out unreviewed entries, entries without a value and values that do not fit", async () => {
			const { id } = await addSubmission();
			await entries(
				[
					{
						key: "identity.draft",
						label: "Draft",
						type: "text",
						value: { text: "d" },
					},
				],
				mcp,
			);
			await entries([
				{ key: "identity.empty", label: "Empty", type: "text" },
				{
					key: "location.country",
					label: "Country",
					type: "choice",
					value: { text: "Peru" },
				},
				{
					key: "availability.start",
					label: "Start",
					type: "text",
					value: { text: "soon" },
				},
			]);
			await call(
				router().submissions.setFields,
				{
					id,
					fields: [
						{ label: "Draft", type: "text" },
						{ label: "Empty", type: "text" },
						{
							label: "Country",
							type: "choice",
							options: ["Brazil", "Chile"],
						},
						{ label: "Start", type: "date" },
					],
				},
				cli,
			);
			expect(await suggestions(id)).toEqual([]);
		});

		test("the lowest position wins among labels, and a missing submission is not found", async () => {
			const { id } = await addSubmission();
			await entries([
				{
					key: "answers.second",
					label: "Notice period",
					type: "text",
					position: 5,
					value: { text: "60 days" },
				},
				{
					key: "availability.notice",
					label: "Notice period",
					type: "text",
					position: 1,
					value: { text: "30 days" },
				},
			]);
			await call(
				router().submissions.setFields,
				{ id, fields: [{ label: "Notice period", type: "text" }] },
				cli,
			);
			const [only] = await suggestions(id);
			expect(only).toMatchObject({
				entryKey: "availability.notice",
				valueText: "30 days",
			});
			expect(
				(await failure(call(router().submissions.suggestions, { id: 99 }, cli)))
					.code,
			).toBe("NOT_FOUND");
		});

		test("using every suggestion with fromProfile fills the fields and ends the list", async () => {
			const { id } = await addSubmission();
			await entries([
				{
					key: "identity.full_name",
					label: "Full name",
					type: "text",
					value: { text: "Alex" },
				},
				{
					key: "identity.phone",
					label: "Phone",
					type: "text",
					value: { text: "123" },
				},
			]);
			await call(
				router().submissions.setFields,
				{
					id,
					fields: [
						{ label: "Full name", type: "text" },
						{ label: "Phone", type: "text" },
					],
				},
				cli,
			);
			const found = await suggestions(id);
			const { fields, skipped } = await call(
				router().submissions.setFields,
				{
					id,
					fields: found.map((s) => ({
						id: s.fieldId,
						fromProfile: s.entryKey,
					})),
				},
				cli,
			);
			expect(skipped).toEqual([]);
			expect(fields.map((f) => [f.value, f.profileKey])).toEqual([
				[{ text: "Alex" }, "identity.full_name"],
				[{ text: "123" }, "identity.phone"],
			]);
			expect(await suggestions(id)).toEqual([]);
		});

		test("is a tool for MCP and the chat", async () => {
			const { id } = await addSubmission();
			const r = router();
			expect(await call(r.submissions.suggestions, { id }, mcp)).toEqual({
				suggestions: [],
			});
			expect(await call(r.submissions.suggestions, { id }, chat)).toEqual({
				suggestions: [],
			});
		});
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
				cvText: "Alex Example\nPlatform engineer, 12 years",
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
Platform engineer, 12 years`,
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

	describe("the cover letter", () => {
		test("setCoverLetter trims, stamps the time, and the letter comes back", async () => {
			const { id } = await addSubmission();
			const r = router();
			expect((await call(r.submissions.get, { id }, cli)).coverLetter).toBe(
				null,
			);
			const saved = await call(
				r.submissions.setCoverLetter,
				{ id, text: "  Dear Acme,\n\nAlex  " },
				cli,
			);
			expect(saved.coverLetter).toBe("Dear Acme,\n\nAlex");
			expect(saved.coverLetterUpdatedAt).not.toBeNull();
			expect((await call(r.submissions.get, { id }, cli)).coverLetter).toBe(
				"Dear Acme,\n\nAlex",
			);
		});

		test("a new letter moves the fingerprint and drops the approval asked for", async () => {
			const { id } = await addSubmission();
			const r = router();
			const before = await call(r.submissions.get, { id }, cli);
			expect(await requestApproval(db, id, new Date())).toEqual({ ok: true });
			const saved = await call(
				r.submissions.setCoverLetter,
				{ id, text: "Dear Acme," },
				agent,
			);
			expect(saved.fingerprint).not.toBe(before.fingerprint);
			expect(saved.applyAction).toBe("not_started");
		});

		test("deleteCoverLetter clears both, and no letter is a no-op", async () => {
			const { id } = await addSubmission();
			const r = router();
			const none = await call(r.submissions.deleteCoverLetter, { id }, cli);
			expect(none.coverLetter).toBeNull();
			expect(none.coverLetterUpdatedAt).toBeNull();
			await call(r.submissions.setCoverLetter, { id, text: "Dear Acme," }, cli);
			const cleared = await call(r.submissions.deleteCoverLetter, { id }, cli);
			expect(cleared.coverLetter).toBeNull();
			expect(cleared.coverLetterUpdatedAt).toBeNull();
			expect(
				(await failure(call(r.submissions.deleteCoverLetter, { id: 99 }, cli)))
					.code,
			).toBe("NOT_FOUND");
		});

		test("coverLetterHtml prints the draft it is given, empty included", async () => {
			const { id } = await addSubmission();
			const r = router();
			const empty = await call(
				r.submissions.coverLetterHtml,
				{ id, text: "" },
				cli,
			);
			expect(empty.html).toContain("@page { size: A4");
			const draft = await call(
				r.submissions.coverLetterHtml,
				{ id, text: "Dear Acme,\n\nI fix things." },
				cli,
			);
			expect(draft.html).toContain("<p>Dear Acme,</p>");
			expect(draft.html).toContain("<p>I fix things.</p>");
			expect(
				(
					await failure(
						call(r.submissions.coverLetterHtml, { id: 99, text: "x" }, cli),
					)
				).code,
			).toBe("NOT_FOUND");
		});

		test("text points at the letter from a cover-letter field and prints it below", async () => {
			const { id } = await addSubmission();
			const r = router();
			await call(
				r.submissions.setFields,
				{ id, fields: [{ label: "Cover letter", type: "long_text" }] },
				cli,
			);
			await call(r.submissions.setCoverLetter, { id, text: "Dear Acme," }, cli);
			const text = (await call(r.submissions.text, { id }, cli)).text;
			expect(text).toContain("Cover letter\n(the cover letter, below)");
			expect(text).toContain("COVER LETTER\nDear Acme,");
		});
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
