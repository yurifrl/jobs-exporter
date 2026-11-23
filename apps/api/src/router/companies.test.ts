// The companies operations against a real Postgres named by TEST_DATABASE_URL
// (see test-db.ts). Without the variable, these tests are skipped.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import type { StartedBy } from "@exporter/contract";
import { createSubmission } from "@exporter/submissions";
import { call, ORPCError } from "@orpc/server";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import {
	createTestDatabase,
	TEST_DATABASE_URL,
	type TestDatabase,
} from "../test-db.ts";
import { testDeps } from "../test-deps.ts";
import { createRouter, type RouterDeps } from "./index.ts";

if (!TEST_DATABASE_URL) {
	process.stderr.write(
		"companies.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const pong = async () => ({ reply: "pong" as const, worker: "test" });

const as = (startedBy: StartedBy) => ({ context: { startedBy } });
const cli = as("cli");
const mcp = as("mcp");

/** What a call failed with. */
async function failure(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	return error as ORPCError<string, unknown>;
}

describe.skipIf(!TEST_DATABASE_URL)("companies operations (Postgres)", () => {
	let test_db: TestDatabase;
	let db: PostgresJsDatabase;
	let clock = new Date("2026-11-22T12:00:00Z");

	beforeAll(async () => {
		test_db = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_companies_test_${process.pid}`,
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

	async function addCompany(name: string) {
		return call(router().companies.create, { name }, cli);
	}

	describe("create", () => {
		test("a second spelling of a name is a conflict that names the first", async () => {
			const first = await addCompany("Acme, Inc.");
			expect(first).toMatchObject({
				name: "Acme, Inc.",
				website: null,
				linkedinUrl: null,
				description: null,
				notes: null,
			});
			const error = await failure(
				call(router().companies.create, { name: "ACME" }, cli),
			);
			expect(error.code).toBe("CONFLICT");
			expect(error.data).toEqual({ existingId: first.id });
		});

		test("a name with no letters or digits, and a link that is not http, are refused", async () => {
			const noKey = await failure(
				call(router().companies.create, { name: "..." }, cli),
			);
			expect(noKey.code).toBe("BAD_REQUEST");
			const badLink = await failure(
				call(
					router().companies.create,
					{ name: "X", website: "javascript:alert(1)" },
					cli,
				),
			);
			expect(badLink.code).toBe("BAD_REQUEST");
		});

		test("keeps what it was given", async () => {
			const created = await call(
				router().companies.create,
				{
					name: " Acme ",
					website: "https://acme.test",
					linkedinUrl: "https://www.linkedin.com/company/acme",
					description: "Makes anvils.",
					notes: "Met at a meetup.",
				},
				mcp,
			);
			expect(created).toMatchObject({
				name: "Acme",
				website: "https://acme.test",
				linkedinUrl: "https://www.linkedin.com/company/acme",
				description: "Makes anvils.",
				notes: "Met at a meetup.",
				createdAt: clock.toISOString(),
			});
		});
	});

	describe("update", () => {
		test("a rename to another company's name conflicts; a rename of the same key is fine", async () => {
			const a = await addCompany("Acme");
			const b = await addCompany("Bravo");

			const taken = await failure(
				call(router().companies.update, { id: b.id, name: "acme" }, cli),
			);
			expect(taken.code).toBe("CONFLICT");
			expect(taken.data).toEqual({ existingId: a.id });

			const renamed = await call(
				router().companies.update,
				{ id: a.id, name: "ACME Corp" },
				cli,
			);
			expect(renamed.name).toBe("ACME Corp");
		});

		test("null clears, an empty key is refused, a missing company is not found", async () => {
			const a = await call(
				router().companies.create,
				{ name: "Acme", website: "https://acme.test", notes: "n" },
				cli,
			);
			const cleared = await call(
				router().companies.update,
				{ id: a.id, website: null, notes: null },
				cli,
			);
			expect(cleared).toMatchObject({ website: null, notes: null });

			const noKey = await failure(
				call(router().companies.update, { id: a.id, name: "---" }, cli),
			);
			expect(noKey.code).toBe("BAD_REQUEST");

			const missing = await failure(
				call(router().companies.update, { id: 9999, name: "X" }, cli),
			);
			expect(missing.code).toBe("NOT_FOUND");
		});
	});

	describe("list", () => {
		test("by name key, with and without a name", async () => {
			await addCompany("Bravo");
			const acme = await addCompany("Acme, Inc.");

			const one = await call(
				router().companies.list,
				{ name: "acme ltd" },
				mcp,
			);
			expect(one.companies.map((c) => c.id)).toEqual([acme.id]);
			expect(one).toMatchObject({ total: 1, page: 1, limit: 100 });

			const none = await call(router().companies.list, { name: "nobody" }, mcp);
			expect(none).toMatchObject({ companies: [], total: 0 });

			const noKey = await failure(
				call(router().companies.list, { name: "..." }, mcp),
			);
			expect(noKey.code).toBe("BAD_REQUEST");

			const all = await call(router().companies.list, {}, mcp);
			expect(all.companies.map((c) => c.name)).toEqual(["Acme, Inc.", "Bravo"]);
			expect(all.total).toBe(2);
		});

		test("pages", async () => {
			await addCompany("Alpha");
			await addCompany("Bravo");
			await addCompany("Charlie");
			const second = await call(
				router().companies.list,
				{ page: 2, limit: 2 },
				cli,
			);
			expect(second.companies.map((c) => c.name)).toEqual(["Charlie"]);
			expect(second).toMatchObject({ page: 2, limit: 2, total: 3 });
		});
	});

	describe("get", () => {
		test("lists 50 submissions of 60, and the people", async () => {
			const company = await addCompany("Acme");
			const r = router();
			const alex = await call(
				r.companies.addPerson,
				{ id: company.id, name: "Alex" },
				cli,
			);
			for (let i = 0; i < 60; i += 1) {
				await createSubmission(
					db,
					{
						companyId: company.id,
						title: `Role ${i}`,
						companyName: "Acme",
						setBy: "yuri",
					},
					new Date(clock.getTime() + i * 1000),
				);
			}
			const detail = await call(r.companies.get, { id: company.id }, cli);
			expect(detail.submissions).toHaveLength(50);
			expect(detail.submissionsTotal).toBe(60);
			// Newest current stage first.
			expect(detail.submissions[0]?.title).toBe("Role 59");
			expect(detail.people.map((p) => p.id)).toEqual([alex.id]);
			expect(detail.name).toBe("Acme");
		});

		test("a missing company is not found", async () => {
			const error = await failure(
				call(router().companies.get, { id: 9999 }, cli),
			);
			expect(error.code).toBe("NOT_FOUND");
		});
	});

	describe("people", () => {
		test("add, then update with null and a new message", async () => {
			const company = await addCompany("Acme");
			const r = router();
			const added = await call(
				r.companies.addPerson,
				{
					id: company.id,
					name: "Sam",
					role: "Recruiter",
					linkedinUrl: "https://www.linkedin.com/in/sam",
					message: "Hello",
				},
				mcp,
			);
			expect(added).toMatchObject({
				companyId: company.id,
				name: "Sam",
				role: "Recruiter",
				message: "Hello",
				notes: null,
			});

			clock = new Date("2026-11-23T12:00:00Z");
			const updated = await call(
				r.companies.updatePerson,
				{
					id: company.id,
					personId: added.id,
					role: null,
					message: "Hi Sam",
				},
				cli,
			);
			expect(updated).toMatchObject({ role: null, message: "Hi Sam" });
			expect(new Date(updated.updatedAt).getTime()).toBeGreaterThan(
				new Date(added.updatedAt).getTime(),
			);
		});

		test("a person's email address is stored trimmed, cleared with null and refused when it is not an address", async () => {
			const company = await addCompany("Acme");
			const r = router();
			const added = await call(
				r.companies.addPerson,
				{ id: company.id, name: "Sam", email: " sam@acme.test " },
				cli,
			);
			expect(added.email).toBe("sam@acme.test");
			const none = await call(
				r.companies.addPerson,
				{ id: company.id, name: "Kim" },
				cli,
			);
			expect(none.email).toBeNull();
			const changed = await call(
				r.companies.updatePerson,
				{ id: company.id, personId: none.id, email: "kim@acme.test" },
				mcp,
			);
			expect(changed.email).toBe("kim@acme.test");
			const cleared = await call(
				r.companies.updatePerson,
				{ id: company.id, personId: none.id, email: null },
				cli,
			);
			expect(cleared.email).toBeNull();
			expect(
				(
					await failure(
						call(
							r.companies.addPerson,
							{ id: company.id, name: "Lee", email: "not an address" },
							cli,
						),
					)
				).code,
			).toBe("BAD_REQUEST");
		});

		test("a person of another company, or of none, is not found", async () => {
			const a = await addCompany("Acme");
			const b = await addCompany("Bravo");
			const r = router();
			const person = await call(
				r.companies.addPerson,
				{ id: a.id, name: "Sam" },
				cli,
			);
			const attempts = [
				() =>
					call(
						r.companies.updatePerson,
						{ id: b.id, personId: person.id, role: "x" },
						cli,
					),
				() =>
					call(
						r.companies.deletePerson,
						{ id: b.id, personId: person.id },
						cli,
					),
				() => call(r.companies.addPerson, { id: 9999, name: "Nobody" }, cli),
			];
			for (const attempt of attempts) {
				expect((await failure(attempt())).code).toBe("NOT_FOUND");
			}
			// Nothing was removed.
			const detail = await call(r.companies.get, { id: a.id }, cli);
			expect(detail.people).toHaveLength(1);
		});

		test("deleting a person clears the stage rows that named them", async () => {
			const company = await addCompany("Acme");
			const r = router();
			const person = await call(
				r.companies.addPerson,
				{ id: company.id, name: "Sam" },
				cli,
			);
			const submission = await call(
				r.submissions.create,
				{ title: "SRE", companyName: "Acme" },
				cli,
			);
			const staged = await call(
				r.submissions.addStage,
				{ id: submission.id, stage: "screening", personId: person.id },
				cli,
			);
			expect(staged.stages.at(-1)?.personId).toBe(person.id);

			const deleted = await call(
				r.companies.deletePerson,
				{ id: company.id, personId: person.id },
				mcp,
			);
			expect(deleted).toEqual({});

			const after = await call(r.submissions.get, { id: submission.id }, cli);
			expect(after.stages.at(-1)).toMatchObject({
				stage: "screening",
				personId: null,
			});
			expect(
				(await call(r.companies.get, { id: company.id }, cli)).people,
			).toEqual([]);
		});
	});

	describe("delete", () => {
		test("removes the company and its people, unlinks its submissions and stage rows", async () => {
			const company = await addCompany("Acme");
			const other = await addCompany("Bravo");
			const r = router();
			const sam = await call(
				r.companies.addPerson,
				{ id: company.id, name: "Sam" },
				cli,
			);
			await call(r.companies.addPerson, { id: company.id, name: "Kim" }, cli);
			const bravoPerson = await call(
				r.companies.addPerson,
				{ id: other.id, name: "Lee" },
				cli,
			);

			const one = await call(
				r.submissions.create,
				{ title: "SRE", companyName: "Acme" },
				cli,
			);
			const two = await call(
				r.submissions.create,
				{ title: "Dev", companyName: "Acme" },
				cli,
			);
			const elsewhere = await call(
				r.submissions.create,
				{ title: "Ops", companyName: "Bravo" },
				cli,
			);
			expect([one.companyId, two.companyId]).toEqual([company.id, company.id]);
			expect(elsewhere.companyId).toBe(other.id);
			await call(
				r.submissions.addStage,
				{ id: one.id, stage: "screening", personId: sam.id },
				cli,
			);
			await call(
				r.submissions.addStage,
				{ id: elsewhere.id, stage: "screening", personId: bravoPerson.id },
				cli,
			);

			const deleted = await call(r.companies.delete, { id: company.id }, mcp);
			expect(deleted).toEqual({});

			expect(
				(await failure(call(r.companies.get, { id: company.id }, cli))).code,
			).toBe("NOT_FOUND");
			for (const id of [one.id, two.id]) {
				const kept = await call(r.submissions.get, { id }, cli);
				expect(kept.companyId).toBeNull();
				expect(kept.company).toBeNull();
				expect(kept.companyName).toBe("Acme");
			}
			const staged = await call(r.submissions.get, { id: one.id }, cli);
			expect(staged.stages.at(-1)).toMatchObject({
				stage: "screening",
				personId: null,
			});

			// Another company's links are untouched.
			const untouched = await call(
				r.submissions.get,
				{ id: elsewhere.id },
				cli,
			);
			expect(untouched.companyId).toBe(other.id);
			expect(untouched.stages.at(-1)?.personId).toBe(bravoPerson.id);
		});

		test("a missing company is not found", async () => {
			const error = await failure(
				call(router().companies.delete, { id: 9999 }, cli),
			);
			expect(error.code).toBe("NOT_FOUND");
		});
	});
});
