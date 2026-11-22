// The classifier sweep end to end: Temporal's local test server, a real
// Postgres (TEST_DATABASE_URL, a throwaway one), and a stub Jev that sends
// nothing anywhere.

import { fileURLToPath } from "node:url";
import {
	CLASSIFIER_VERSION,
	type Jev,
	postingClassifications,
} from "@exporter/classify";
import {
	type ClassifyWorkflowArgs,
	type ClassifyWorkflowResult,
	TASK_QUEUE,
	WORKFLOWS,
} from "@exporter/contract/workflows";
import { filterPostings, filters } from "@exporter/filters";
import { jobs, postingOrigins, rawPostings } from "@exporter/postings";
import { POSTINGS_VIEWS_SQL } from "@exporter/store";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { bundleWorkflowCode, Worker } from "@temporalio/worker";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { asc, sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	CLASSIFY_BATCH,
	createClassifyActivities,
} from "../activities/classify.ts";

const DB_URL = process.env.TEST_DATABASE_URL;
if (!DB_URL) {
	process.stderr.write(
		"classify.test.ts: database tests skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const DATABASE = `worker_classify_test_${process.pid}`;

/** Answers every question with its first label, very sure. */
function stubJev(): Jev & { calls: number } {
	const stub = {
		calls: 0,
		async systemOne(request: Parameters<Jev["systemOne"]>[0]) {
			stub.calls += 1;
			const answers: Record<string, unknown> = {};
			for (const [name, question] of Object.entries(request.questions)) {
				const labels = Object.keys(
					(question as { criteria: Record<string, unknown> }).criteria,
				);
				answers[name] = { choice: labels[0], confidence: 0.99 };
			}
			return { model: "jev-test", answers, usage: { input_tokens: 5 } };
		},
	};
	return stub;
}

describe.skipIf(!DB_URL)("classifyWorkflow (Postgres)", () => {
	let client: postgres.Sql;
	let db: PostgresJsDatabase;
	let env: TestWorkflowEnvironment;
	let workflowBundle: Awaited<ReturnType<typeof bundleWorkflowCode>>;
	const admin = () =>
		postgres(DB_URL as string, { max: 1, onnotice: () => {} });

	beforeAll(async () => {
		const a = admin();
		await a.unsafe(`drop database if exists ${DATABASE}`);
		await a.unsafe(`create database ${DATABASE}`);
		await a.end();
		const url = new URL(DB_URL as string);
		url.pathname = `/${DATABASE}`;
		client = postgres(url.href, { max: 4, onnotice: () => {} });
		db = drizzle(client);
		const statements = await generateMigration(
			generateDrizzleJson({}),
			generateDrizzleJson({
				jobs,
				rawPostings,
				postingOrigins,
				postingClassifications,
				filters,
				filterPostings,
			}),
		);
		for (const statement of statements) await db.execute(sql.raw(statement));
		for (const statement of POSTINGS_VIEWS_SQL) {
			await db.execute(sql.raw(statement));
		}
		const quiet = () => {};
		workflowBundle = await bundleWorkflowCode({
			workflowsPath: fileURLToPath(new URL("./index.ts", import.meta.url)),
			logger: {
				log: quiet,
				trace: quiet,
				debug: quiet,
				info: quiet,
				warn: quiet,
				error: quiet,
			},
		});
		env = await TestWorkflowEnvironment.createLocal();
	});

	afterAll(async () => {
		await env?.teardown();
		await client?.end({ timeout: 5 });
		const a = admin();
		await a.unsafe(`drop database if exists ${DATABASE} with (force)`);
		await a.end();
	});

	beforeEach(async () => {
		await db.execute(
			sql`truncate jobs, raw_postings, posting_origins, posting_classifications, filters, filter_postings restart identity cascade`,
		);
	});

	/** A filter; only postings it is linked to are classified (D70). */
	async function addFilter(enabled = true): Promise<number> {
		const [row] = await db
			.insert(filters)
			.values({
				title: "engineer",
				workplace: "any",
				enabled,
				maxAgeDays: 30,
				cap: 10,
			})
			.returning({ id: filters.id });
		return row?.id as number;
	}

	/** Links postings to a filter; `firstRunId` has no foreign key in this schema. */
	async function link(filterId: number, postingIds: number[]) {
		await db
			.insert(filterPostings)
			.values(
				postingIds.map((postingId) => ({ filterId, postingId, firstRunId: 1 })),
			);
	}

	/** Postings 1..count, all linked to one enabled filter unless `linked` is false. */
	async function addPostings(count: number, linked = true) {
		const [job] = await db.insert(jobs).values({}).returning({ id: jobs.id });
		const now = new Date("2026-11-22T00:00:00Z");
		await db.insert(rawPostings).values(
			Array.from({ length: count }, (_, i) => ({
				source: "board",
				sourcePostingId: String(i + 1),
				jobId: job?.id as number,
				url: `https://board.example/${i + 1}`,
				title: i % 2 === 0 ? "Senior SRE" : "Staff Platform Engineer",
				company: "Acme",
				workplace: "remote" as const,
				description: "Run Kubernetes with Terraform.",
				firstSeenAt: now,
				lastSeenAt: now,
			})),
		);
		if (linked) {
			await link(
				await addFilter(),
				Array.from({ length: count }, (_, i) => i + 1),
			);
		}
	}

	async function sweep(
		args: ClassifyWorkflowArgs,
		jev: Jev | null,
	): Promise<ClassifyWorkflowResult> {
		const worker = await Worker.create({
			connection: env.nativeConnection,
			taskQueue: TASK_QUEUE,
			workflowBundle,
			activities: createClassifyActivities({ db, jev }),
		});
		return worker.runUntil(
			env.client.workflow.execute<
				(args: ClassifyWorkflowArgs) => Promise<ClassifyWorkflowResult>
			>(WORKFLOWS.classify, {
				args: [args],
				taskQueue: TASK_QUEUE,
				workflowId: `classify-test-${Date.now()}-${Math.random()}`,
			}),
		);
	}

	async function saved() {
		return db
			.select()
			.from(postingClassifications)
			.orderBy(asc(postingClassifications.postingId));
	}

	it("classifies every posting over several batches, then nothing the second time", async () => {
		await addPostings(CLASSIFY_BATCH + 5);
		const first = await sweep({ all: false }, null);
		expect(first).toMatchObject({
			classified: CLASSIFY_BATCH + 5,
			jevAsked: 0,
		});
		const rows = await saved();
		expect(rows).toHaveLength(CLASSIFY_BATCH + 5);
		expect(rows[0]).toMatchObject({
			version: CLASSIFIER_VERSION,
			seniority: "senior",
			roleFamily: "sre",
			skills: ["kubernetes", "sre", "terraform"],
			needsJev: true,
		});
		expect(rows[1]).toMatchObject({
			seniority: "staff",
			roleFamily: "platform",
		});

		const again = await sweep({ all: false }, null);
		expect(again.classified).toBe(0);
	});

	it("after a run, classifies only the postings that need it or whose payload that run changed", async () => {
		await addPostings(4);
		const at = (n: number) => () => new Date(`2026-11-2${n}T00:00:00Z`);
		const before = createClassifyActivities({ db, jev: null, now: at(1) });
		const after = createClassifyActivities({ db, jev: null, now: at(2) });

		// A first pass classifies 1 to 3; 4 is left for the run below.
		await before.classifyPostings({ postingIds: [1, 2, 3] });
		const classifiedAt = async () =>
			(await saved()).map((row) => [
				row.postingId,
				row.classifiedAt.getUTCDate(),
			]);
		expect(await classifiedAt()).toEqual([
			[1, 21],
			[2, 21],
			[3, 21],
		]);

		// Run 5 saw all four again; it changed the payload of 2 only (it added
		// an origin row for it). 1 and 3 are unchanged, 4 was never classified.
		await db.insert(postingOrigins).values([
			{
				plugin: "board.api",
				sourcePostingId: "2",
				contentHash: "a",
				postingId: 2,
				runId: 5,
				payload: {},
				fetchedAt: new Date(),
			},
			{
				plugin: "board.api",
				sourcePostingId: "3",
				contentHash: "b",
				postingId: 3,
				runId: 4,
				payload: {},
				fetchedAt: new Date(),
			},
		]);
		const counts = await after.classifyPostings({
			postingIds: [1, 2, 3, 4],
			runId: 5,
		});
		expect(counts.classified).toBe(2);
		expect(await classifiedAt()).toEqual([
			[1, 21],
			[2, 22],
			[3, 21],
			[4, 22],
		]);

		// Without a run ID, every one given is classified again.
		expect(
			(await after.classifyPostings({ postingIds: [1, 2, 3, 4] })).classified,
		).toBe(4);
	});

	it("classifies only postings an enabled filter matched (D70)", async () => {
		await addPostings(4, false);
		await link(await addFilter(), [1]);
		await link(await addFilter(false), [2]);
		const result = await sweep({ all: true }, null);
		expect(result.classified).toBe(1);
		expect((await saved()).map((r) => r.postingId)).toEqual([1]);
	});

	it("skips a posting only a source's accept-everything filter matched", async () => {
		await addPostings(3, false);
		const [everything] = await db
			.insert(filters)
			.values({
				title: "",
				source: "board",
				workplace: "any",
				maxAgeDays: 30,
				cap: 10,
			})
			.returning({ id: filters.id });
		await link(everything?.id as number, [1, 2, 3]);
		// Posting 2 is also matched by a filter with a title.
		await link(await addFilter(), [2]);
		for (const all of [false, true]) {
			const result = await sweep({ all }, null);
			expect(result.classified).toBe(1);
		}
		expect((await saved()).map((r) => r.postingId)).toEqual([2]);
	});

	it("asks Jev about the postings left for it once a key is set, and `all` redoes everything", async () => {
		await addPostings(3);
		await sweep({ all: false }, null);
		const jev = stubJev();
		const withJev = await sweep({ all: false }, jev);
		expect(withJev).toMatchObject({
			classified: 3,
			jevAsked: 3,
			inputTokens: 15,
		});
		expect(jev.calls).toBe(3);
		const rows = await saved();
		expect(rows.every((r) => !r.needsJev && r.jevModel === "jev-test")).toBe(
			true,
		);
		// The region question's first label is "worldwide".
		expect(rows[0]?.remoteScope).toBe("worldwide");
		expect(rows[0]?.brazil).toBe("yes");

		expect((await sweep({ all: false }, jev)).classified).toBe(0);
		expect((await sweep({ all: true }, null)).classified).toBe(3);
	});
});
