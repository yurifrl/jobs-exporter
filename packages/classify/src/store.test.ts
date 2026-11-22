// Store tests against a real Postgres. They read TEST_DATABASE_URL and skip,
// with a message, when it is not set; each run builds the table in its own
// schema and drops it at the end. Use a throwaway database.

import { randomBytes } from "node:crypto";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CLASSIFIER_VERSION, type ClassifyInput } from "./attributes.ts";
import type { Jev } from "./jev.ts";
import { classifyAndSave, needsClassifying } from "./store.ts";
import { postingClassifications } from "./tables.ts";

const URL_VARIABLE = "TEST_DATABASE_URL";
const databaseUrl = process.env[URL_VARIABLE] ?? "";

if (!databaseUrl) {
	process.stderr.write(
		`store.test.ts: skipping the Postgres tests because ${URL_VARIABLE} is not set.\n`,
	);
}

const input: ClassifyInput = {
	title: "Senior Site Reliability Engineer",
	company: "Example",
	locationText: "Remote",
	workplace: "remote",
	remoteScope: "unknown",
	description: "Run Kubernetes. Bachelor's degree required.",
};

/** A Jev that answers every question with its first label, or fails. */
function stubJev(behaviour: "answer" | "fail"): Jev & { calls: number } {
	const stub = {
		calls: 0,
		async systemOne(request: Parameters<Jev["systemOne"]>[0]) {
			stub.calls += 1;
			if (behaviour === "fail") throw new Error("Jev is down");
			const answers: Record<string, unknown> = {};
			for (const [name, question] of Object.entries(request.questions)) {
				const criteria = (question as { criteria: Record<string, unknown> })
					.criteria;
				const first = Object.keys(criteria)[0] ?? "not_stated";
				answers[name] = { choice: first, confidence: 0.99 };
			}
			return { model: "jev-test", answers, usage: { input_tokens: 10 } };
		},
	};
	return stub;
}

describe.skipIf(!databaseUrl)(
	`classifyAndSave against Postgres (${URL_VARIABLE})`,
	() => {
		const schema = `classify_test_${randomBytes(4).toString("hex")}`;
		let client: postgres.Sql;
		let db: PostgresJsDatabase;

		beforeAll(async () => {
			const admin = postgres(databaseUrl, { max: 1, onnotice: () => {} });
			await admin.unsafe(`create schema ${schema}`);
			await admin.end();
			client = postgres(databaseUrl, {
				max: 2,
				onnotice: () => {},
				connection: { search_path: schema },
			});
			db = drizzle(client);
			const statements = await generateMigration(
				generateDrizzleJson({}),
				generateDrizzleJson({ postingClassifications }),
			);
			for (const statement of statements) {
				await client.unsafe(statement.replaceAll('"public".', ""));
			}
			// A stand-in for the postings table, to test `needsClassifying`.
			await client.unsafe("create table postings (id integer primary key)");
		});

		afterAll(async () => {
			if (!client) return;
			await client.unsafe(`drop schema ${schema} cascade`);
			await client.end({ timeout: 5 });
		});

		beforeEach(async () => {
			await client.unsafe("truncate posting_classifications, postings");
		});

		async function row(postingId: number) {
			const [found] = await db
				.select()
				.from(postingClassifications)
				.where(eq(postingClassifications.postingId, postingId));
			return found;
		}

		it("saves the rules' answer and marks it for Jev when there is no client", async () => {
			const counts = await classifyAndSave(db, [{ postingId: 1, input }], {
				now: () => new Date("2026-11-22T00:00:00Z"),
			});
			expect(counts).toMatchObject({ classified: 1, jevAsked: 0 });
			const saved = await row(1);
			expect(saved).toMatchObject({
				version: CLASSIFIER_VERSION,
				seniority: "senior",
				roleFamily: "sre",
				degree: "strict",
				brazil: "unverified",
				needsJev: true,
				jevModel: null,
				skills: ["kubernetes", "sre"],
			});
			expect(saved?.evidence.degree).toBe("Bachelor's degree required.");
			expect(saved?.classifiedAt.toISOString()).toBe(
				"2026-11-22T00:00:00.000Z",
			);
		});

		it("replaces an earlier answer and uses Jev when given", async () => {
			await classifyAndSave(db, [{ postingId: 1, input }]);
			const jev = stubJev("answer");
			const counts = await classifyAndSave(db, [{ postingId: 1, input }], {
				jev,
			});
			expect(counts.jevAsked).toBe(1);
			expect(counts.inputTokens).toBe(10);
			const saved = await row(1);
			expect(saved?.needsJev).toBe(false);
			expect(saved?.jevModel).toBe("jev-test");
			// The first label of the region question is "worldwide".
			expect(saved?.remoteScope).toBe("worldwide");
			expect(saved?.brazil).toBe("yes");
			expect(saved?.classifiedBy.remoteScope).toBe("jev");
			const [{ n }] = (await client.unsafe(
				"select count(*)::int as n from posting_classifications",
			)) as unknown as [{ n: number }];
			expect(n).toBe(1);
		});

		it("keeps the rules' answer when Jev fails, and stops asking after three failures", async () => {
			const jev = stubJev("fail");
			const items = [1, 2, 3, 4, 5].map((postingId) => ({ postingId, input }));
			const counts = await classifyAndSave(db, items, {
				jev,
				concurrency: 1,
			});
			expect(counts).toMatchObject({
				classified: 5,
				jevAsked: 3,
				jevFailed: 3,
				jevError: "Jev is down",
			});
			expect(jev.calls).toBe(3);
			expect((await row(5))?.needsJev).toBe(true);
		});

		it("finds postings never classified, from an old version, or left for Jev", async () => {
			await client.unsafe("insert into postings values (1), (2), (3), (4)");
			await classifyAndSave(db, [
				{ postingId: 2, input },
				{
					postingId: 3,
					input: {
						...input,
						remoteScope: "worldwide",
						description:
							"Contractor role. Bachelor's degree or equivalent experience. UTC-3 hours.",
					},
				},
				{ postingId: 4, input },
			]);
			await client.unsafe(
				"update posting_classifications set version = 0 where posting_id = 4",
			);
			const pending = async (jev: boolean) =>
				(
					await db.execute<{ id: number }>(
						sql`select postings.id from postings left join ${postingClassifications} on ${postingClassifications.postingId} = postings.id where ${needsClassifying(jev)} order by postings.id`,
					)
				).map((r) => r.id);
			expect(await pending(false)).toEqual([1, 4]);
			expect(await pending(true)).toEqual([1, 2, 4]);
		});
	},
);
