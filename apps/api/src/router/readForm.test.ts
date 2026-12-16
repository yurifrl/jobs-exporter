// `submissions.readForm` (SM4) against a real Postgres named by
// TEST_DATABASE_URL (see test-db.ts), with a fake `http`: nothing here
// connects to Firecrawl, Greenhouse or any site. Invented companies and
// questions. Without the variable these tests are skipped.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import type { StartedBy } from "@exporter/contract";
import type { Http } from "@exporter/forms";
import { createSubmission, getSubmission } from "@exporter/submissions";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { call, ORPCError } from "@orpc/server";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createApp } from "../app.ts";
import type { FormSettings } from "../config.ts";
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
		"readForm.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const BASE = "http://localhost:4400";
const pong = async () => ({ reply: "pong" as const, worker: "test" });
const as = (startedBy: StartedBy) => ({ context: { startedBy } });

async function failure(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	return error as ORPCError<string, unknown>;
}

const FIRECRAWL: FormSettings = {
	firecrawlUrl: "http://127.0.0.1:3002",
	firecrawlToken: "secret",
};
const NO_FIRECRAWL: FormSettings = { firecrawlUrl: null, firecrawlToken: null };

const APPLY_PAGE = `<html><body><form>
	<label for="n">Full name *</label><input id="n" name="name">
	<label for="e">Email</label><input id="e" type="email" name="email">
	<label for="w">Why Acme?</label><textarea id="w" name="why"></textarea>
</form></body></html>`;

const GREENHOUSE_JOB = {
	id: 77,
	questions: [
		{
			required: true,
			label: "First Name",
			fields: [{ name: "first_name", type: "input_text", values: [] }],
		},
	],
};

describe.skipIf(!TEST_DATABASE_URL)("submissions.readForm (Postgres)", () => {
	let test_db: TestDatabase;
	let db: PostgresJsDatabase;
	const clock = new Date("2026-11-22T12:00:00Z");
	/** Every request the fake `http` saw. */
	let requests: { url: string; init: RequestInit | undefined }[];
	let answer: () => Response;

	const http: Http = async (input, init) => {
		requests.push({ url: String(input), init });
		return answer();
	};

	beforeAll(async () => {
		test_db = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_readform_test_${process.pid}`,
		);
		db = test_db.db;
	});

	afterAll(async () => {
		await test_db?.drop();
	});

	beforeEach(async () => {
		await test_db.reset();
		requests = [];
		answer = () =>
			Response.json({ success: true, data: { rawHtml: APPLY_PAGE } });
	});

	function deps(
		settings: FormSettings = FIRECRAWL,
		over: Partial<RouterDeps> = {},
	): RouterDeps {
		return testDeps(pong, {
			db,
			now: () => clock,
			forms: { settings, http },
			...over,
		});
	}
	const router = (settings?: FormSettings) => createRouter(deps(settings));

	async function submission(formUrl?: string) {
		return createSubmission(
			db,
			{
				title: "Platform engineer",
				companyName: "Acme",
				formUrl,
				setBy: "user",
			},
			clock,
		);
	}

	test("reads the submission's form link by default, through Firecrawl", async () => {
		const id = await submission("https://careers.acme.test/apply/1");
		const result = await call(
			router().submissions.readForm,
			{ id },
			as("page"),
		);
		expect(result).toEqual({
			url: "https://careers.acme.test/apply/1",
			reader: "html",
			mode: "browser",
			fields: [
				{
					label: "Full name",
					type: "text",
					required: true,
					hint: null,
					options: [],
					exists: false,
				},
				{
					label: "Email",
					type: "text",
					required: false,
					hint: null,
					options: [],
					exists: false,
				},
				{
					label: "Why Acme?",
					type: "long_text",
					required: false,
					hint: null,
					options: [],
					exists: false,
				},
			],
			note: null,
		});
		expect(requests).toHaveLength(1);
		expect(requests[0]?.url).toBe("http://127.0.0.1:3002/v2/scrape");
		expect(JSON.parse(String(requests[0]?.init?.body))).toMatchObject({
			url: "https://careers.acme.test/apply/1",
			formats: ["rawHtml"],
		});
		expect(new Headers(requests[0]?.init?.headers).get("authorization")).toBe(
			"Bearer secret",
		);
	});

	test("a given url wins over the form link", async () => {
		const id = await submission("https://careers.acme.test/apply/1");
		await call(
			router().submissions.readForm,
			{ id, url: "https://jobs.acme.test/other" },
			as("cli"),
		);
		expect(JSON.parse(String(requests[0]?.init?.body)).url).toBe(
			"https://jobs.acme.test/other",
		);
	});

	test("without a form link and a url it is BAD_REQUEST, and without a submission NOT_FOUND", async () => {
		const id = await submission();
		const r = router();
		const none = await failure(
			call(r.submissions.readForm, { id }, as("page")),
		);
		expect(none.code).toBe("BAD_REQUEST");
		expect(none.message).toContain("no form link");
		const missing = await failure(
			call(r.submissions.readForm, { id: id + 1000 }, as("page")),
		);
		expect(missing.code).toBe("NOT_FOUND");
		expect(requests).toEqual([]);
	});

	test("marks the fields the submission already has, by trimmed lower-case label", async () => {
		const id = await submission("https://careers.acme.test/apply/1");
		const r = router();
		await call(
			r.submissions.setFields,
			{
				id,
				fields: [
					{ label: "  FULL NAME ", type: "text" },
					{ label: "Something else", type: "text" },
				],
			},
			as("page"),
		);
		const { fields } = await call(r.submissions.readForm, { id }, as("page"));
		expect(fields.map((f) => [f.label, f.exists])).toEqual([
			["Full name", true],
			["Email", false],
			["Why Acme?", false],
		]);
	});

	test("saves nothing", async () => {
		const id = await submission("https://careers.acme.test/apply/1");
		await call(router().submissions.readForm, { id }, as("mcp"));
		expect((await getSubmission(db, id))?.fields).toEqual([]);
	});

	test("a LinkedIn link answers link only and never calls http", async () => {
		const id = await submission("https://www.linkedin.com/jobs/view/1");
		const result = await call(
			router().submissions.readForm,
			{ id },
			as("agent"),
		);
		expect(result).toMatchObject({
			reader: "linkedin",
			mode: "link_only",
			fields: [],
		});
		expect(result.note).toContain("Open the page yourself");
		// A url given by the caller is checked the same way.
		await call(
			router().submissions.readForm,
			{ id, url: "https://lnkd.in/abc" },
			as("cli"),
		);
		expect(requests).toEqual([]);
	});

	test("a Greenhouse link is read through its API, with no Firecrawl", async () => {
		const id = await submission(
			"https://boards.greenhouse.io/acmewidgets/jobs/77",
		);
		answer = () => Response.json(GREENHOUSE_JOB);
		const result = await call(
			router(NO_FIRECRAWL).submissions.readForm,
			{ id },
			as("chat"),
		);
		expect(result).toMatchObject({ reader: "greenhouse", mode: "api" });
		expect(result.fields.map((f) => f.label)).toEqual(["First Name"]);
		expect(requests.map((r) => r.url)).toEqual([
			"https://boards-api.greenhouse.io/v1/boards/acmewidgets/jobs/77?questions=true",
		]);
	});

	test("without Firecrawl another page is PRECONDITION_FAILED", async () => {
		const id = await submission("https://careers.acme.test/apply/1");
		const error = await failure(
			call(router(NO_FIRECRAWL).submissions.readForm, { id }, as("page")),
		);
		expect(error.code).toBe("PRECONDITION_FAILED");
		expect(error.message).toContain("Firecrawl is not configured");
		expect(requests).toEqual([]);
	});

	test("without any forms dependency Firecrawl is not configured", async () => {
		const id = await submission("https://careers.acme.test/apply/1");
		const r = createRouter(testDeps(pong, { db, now: () => clock }));
		const error = await failure(
			call(r.submissions.readForm, { id }, as("page")),
		);
		expect(error.code).toBe("PRECONDITION_FAILED");
	});

	test("a service that fails is BAD_GATEWAY", async () => {
		const id = await submission("https://careers.acme.test/apply/1");
		answer = () => new Response("", { status: 502 });
		const error = await failure(
			call(router().submissions.readForm, { id }, as("page")),
		);
		expect(error.code).toBe("BAD_GATEWAY");
		expect(error.message).toContain("Reading the form failed");
	});

	test("a page with no controls answers no fields and a note", async () => {
		const id = await submission("https://careers.acme.test/apply/1");
		answer = () =>
			Response.json({
				success: true,
				data: { rawHtml: "<body><p>Email us.</p></body>" },
			});
		const result = await call(
			router().submissions.readForm,
			{ id },
			as("page"),
		);
		expect(result.fields).toEqual([]);
		expect(result.note).toContain("No form controls");
	});

	test("is open to the page, the CLI, MCP, chat and agents, over HTTP and as an MCP tool", async () => {
		const id = await submission("https://careers.acme.test/apply/1");
		for (const startedBy of ["page", "cli", "mcp", "chat", "agent"] as const) {
			const result = await call(
				router().submissions.readForm,
				{ id },
				as(startedBy),
			);
			expect(result.fields).toHaveLength(3);
		}
		const app = createApp({ ...deps(), allowedHosts: allowedHosts(4400) });
		const response = await app.fetch(
			new Request(`${BASE}/api/submissions/${id}/form/read`, {
				method: "POST",
				headers: {
					host: "localhost:4400",
					"content-type": "application/json",
					"x-exporter-started-by": "agent",
				},
				body: "{}",
			}),
		);
		expect(response.status).toBe(200);
		expect(((await response.json()) as { reader: string }).reader).toBe("html");

		const client = new Client({ name: "readform-test", version: "0.0.0" });
		await client.connect(
			new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
				fetch: (input, init) => {
					const request = new Request(String(input), init);
					request.headers.set("host", "localhost:4400");
					return app.fetch(request);
				},
			}),
		);
		try {
			const { tools } = await client.listTools();
			const tool = tools.find((t) => t.name === "submissions_readForm");
			expect(tool).toBeDefined();
			expect(tool?.annotations?.readOnlyHint).toBe(true);
			const result = await client.callTool({
				name: "submissions_readForm",
				arguments: { id },
			});
			expect(result.isError).toBeFalsy();
		} finally {
			await client.close();
		}
	});
});
