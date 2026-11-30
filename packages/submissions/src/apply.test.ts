// The fingerprint, the attempts and the state of applying, against a real
// Postgres (see store.test.ts for how it is set up and why it is throwaway).

import { randomBytes } from "node:crypto";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	createAttempt,
	finishAttempt,
	getAttempt,
	hasRunningAttempt,
	listAttempts,
	requestApproval,
	STALE_ATTEMPT_MS,
	valuesFingerprint,
} from "./apply.ts";
import {
	addStage,
	createSubmission,
	deleteField,
	getSubmission,
	setFields,
	updateSubmission,
} from "./store.ts";
import {
	submissionAttempts,
	submissionFieldOptions,
	submissionFields,
	submissionFieldValues,
	submissionStages,
	submissions,
} from "./tables.ts";

const databaseUrl = process.env.TEST_DATABASE_URL ?? "";
if (!databaseUrl) {
	process.stderr.write(
		"apply.test.ts: skipping the Postgres tests because TEST_DATABASE_URL is not set.\n",
	);
}

const NOW = new Date("2026-11-22T10:00:00Z");
const LATER = new Date("2026-11-22T10:05:00Z");

describe("valuesFingerprint", () => {
	const base = {
		formUrl: "https://jobs.example.test/apply",
		cvRevisionId: 3,
		coverLetter: null,
		fields: [
			{
				id: 1,
				label: "Name",
				type: "text" as const,
				value: { text: "Ada" },
			},
			{ id: 2, label: "Cover", type: "file" as const, value: null },
		],
	};

	it("is the same for the same values, whatever the order of a value's keys", () => {
		const again = structuredClone(base);
		expect(valuesFingerprint(again)).toBe(valuesFingerprint(base));
		const money = (value: Record<string, unknown>) =>
			valuesFingerprint({
				...base,
				fields: [{ id: 1, label: "Pay", type: "money", value } as never],
			});
		expect(money({ amount: 1, currency: "EUR", period: "year" })).toBe(
			money({ period: "year", currency: "EUR", amount: 1 }),
		);
		expect(valuesFingerprint(base)).toMatch(/^[0-9a-f]{64}$/);
	});

	it("changes with the link, the CV, the letter and each field's label, type or value", () => {
		const reference = valuesFingerprint(base);
		const changed = [
			{ ...base, formUrl: "https://jobs.example.test/other" },
			{ ...base, cvRevisionId: 4 },
			{ ...base, cvRevisionId: null },
			{ ...base, coverLetter: "Dear Acme," },
			{
				...base,
				fields: [
					{ ...base.fields[0], value: { text: "Ada L" } },
					base.fields[1],
				],
			},
			{
				...base,
				fields: [{ ...base.fields[0], label: "Full name" }, base.fields[1]],
			},
			{
				...base,
				fields: [{ ...base.fields[0], type: "long_text" }, base.fields[1]],
			},
			{ ...base, fields: [base.fields[1], base.fields[0]] },
			{ ...base, fields: [base.fields[0]] },
		];
		for (const other of changed) {
			expect(valuesFingerprint(other as never)).not.toBe(reference);
		}
	});
});

describe.skipIf(!databaseUrl)("applying against Postgres", () => {
	const schema = `apply_test_${randomBytes(4).toString("hex")}`;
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
			generateDrizzleJson({
				submissions,
				submissionStages,
				submissionFields,
				submissionFieldOptions,
				submissionFieldValues,
				submissionAttempts,
			}),
		);
		for (const statement of statements) {
			await client.unsafe(statement.replaceAll('"public".', ""));
		}
	});
	afterAll(async () => {
		if (!client) return;
		await client.unsafe(`drop schema ${schema} cascade`);
		await client.end({ timeout: 5 });
	});
	beforeEach(async () => {
		await client.unsafe(
			"truncate submission_attempts, submission_field_values, submission_field_options, submission_fields, submission_stages, submissions restart identity cascade",
		);
	});

	async function make() {
		const id = await createSubmission(
			db,
			{
				title: "Engineer",
				companyName: "Acme",
				formUrl: "https://jobs.example.test/apply",
				setBy: "yuri",
			},
			NOW,
		);
		await setFields(db, {
			submissionId: id,
			items: [{ label: "Name", type: "text", value: { text: "Ada" } }],
			origin: "yuri",
			protectYuriValues: false,
			now: NOW,
		});
		return id;
	}

	const fingerprintOf = async (id: number) => {
		const stored = await getSubmission(db, id);
		if (!stored) throw new Error("missing");
		return valuesFingerprint(stored);
	};

	const stateOf = async (id: number) =>
		(await getSubmission(db, id))?.applyAction;

	async function start(id: number, kind: "preview" | "submit", now = NOW) {
		return createAttempt(db, {
			submissionId: id,
			kind,
			driver: "playwright",
			fingerprint: await fingerprintOf(id),
			now,
		});
	}

	describe("createAttempt", () => {
		it("starts a submit: the attempt runs and the state is in_progress", async () => {
			const id = await make();
			const result = await start(id, "submit");
			expect(result.ok).toBe(true);
			if (!result.ok) return;
			expect(result.attempt).toMatchObject({
				submissionId: id,
				kind: "submit",
				driver: "playwright",
				outcome: null,
				finishedAt: null,
				workflowId: `apply-run-${result.attempt.id}`,
			});
			expect(await stateOf(id)).toBe("in_progress");
			expect(await hasRunningAttempt(db, id)).toBe(true);
		});

		it("a preview leaves the state alone", async () => {
			const id = await make();
			await requestApproval(db, id, NOW);
			const result = await start(id, "preview");
			expect(result.ok).toBe(true);
			expect(await stateOf(id)).toBe("awaiting_approval");
		});

		it("refuses a fingerprint that is not the current one, and writes nothing", async () => {
			const id = await make();
			const old = await fingerprintOf(id);
			await setFields(db, {
				submissionId: id,
				items: [{ label: "Name", value: { text: "Ada Lovelace" } }],
				origin: "yuri",
				protectYuriValues: false,
				now: LATER,
			});
			const result = await createAttempt(db, {
				submissionId: id,
				kind: "submit",
				driver: "playwright",
				fingerprint: old,
				now: LATER,
			});
			expect(result).toEqual({ ok: false, reason: "changed" });
			expect(await listAttempts(db, id)).toEqual([]);
			expect(await stateOf(id)).toBe("not_started");
		});

		it("refuses a missing submission, a submitted one and a second running attempt", async () => {
			expect(
				await createAttempt(db, {
					submissionId: 99,
					kind: "submit",
					driver: "playwright",
					fingerprint: "x",
					now: NOW,
				}),
			).toEqual({ ok: false, reason: "missing" });

			const id = await make();
			const first = await start(id, "submit");
			expect(first.ok).toBe(true);
			expect(await start(id, "preview")).toEqual({
				ok: false,
				reason: "running",
			});
			expect(await start(id, "submit")).toEqual({
				ok: false,
				reason: "running",
			});
			if (!first.ok) return;
			await finishAttempt(
				db,
				first.attempt.id,
				{ outcome: "submitted" },
				LATER,
			);
			expect(await start(id, "submit", LATER)).toEqual({
				ok: false,
				reason: "submitted",
			});
			expect(await start(id, "preview", LATER)).toEqual({
				ok: false,
				reason: "submitted",
			});
		});

		it("closes an attempt that ran too long, as failed, and then starts the new one", async () => {
			const id = await make();
			const stuck = await start(id, "submit");
			if (!stuck.ok) throw new Error("not started");
			const much = new Date(NOW.getTime() + STALE_ATTEMPT_MS + 1000);
			const fresh = await start(id, "submit", much);
			expect(fresh.ok).toBe(true);
			const closed = await getAttempt(db, stuck.attempt.id);
			expect(closed).toMatchObject({ outcome: "failed" });
			expect(closed?.reason).toMatch(/may have been sent/);
			expect((await listAttempts(db, id)).map((a) => a.id)).toEqual([2, 1]);
		});

		it("allows one running attempt for a submission only, in the database too", async () => {
			const id = await make();
			await client.unsafe(
				`insert into submission_attempts (submission_id, kind, driver, fingerprint, workflow_id) values (${id}, 'submit', 'playwright', 'f', 'w1')`,
			);
			await expect(
				client.unsafe(
					`insert into submission_attempts (submission_id, kind, driver, fingerprint, workflow_id) values (${id}, 'preview', 'playwright', 'f', 'w2')`,
				),
			).rejects.toThrow();
		});
	});

	describe("finishAttempt", () => {
		it("a submit that was sent: submitted, with the evidence, and one applied stage", async () => {
			const id = await make();
			const started = await start(id, "submit");
			if (!started.ok) throw new Error("not started");
			const done = await finishAttempt(
				db,
				started.attempt.id,
				{
					outcome: "submitted",
					finalUrl: "https://jobs.example.test/thanks",
					pageText: "Thank you",
					beforePath: "1/1-before.png",
					afterPath: "1/1-after.png",
				},
				LATER,
			);
			expect(done).toMatchObject({
				outcome: "submitted",
				finalUrl: "https://jobs.example.test/thanks",
				pageText: "Thank you",
				beforePath: "1/1-before.png",
				afterPath: "1/1-after.png",
				finishedAt: LATER,
			});
			const stored = await getSubmission(db, id);
			expect(stored?.applyAction).toBe("submitted");
			expect(stored?.stages.map((s) => s.stage)).toEqual(["saved", "applied"]);
			expect(stored?.stages[1]).toMatchObject({
				note: "submitted by the app",
				setBy: "yuri",
				enteredAt: LATER,
			});
			// Finished once: a second finish changes nothing.
			expect(
				await finishAttempt(
					db,
					started.attempt.id,
					{ outcome: "failed" },
					LATER,
				),
			).toBeNull();
			expect((await getSubmission(db, id))?.stages).toHaveLength(2);
		});

		it("adds no applied stage when the newest stage is already applied or later", async () => {
			for (const stage of ["applied", "interviewing", "rejected"] as const) {
				const id = await make();
				await addStage(db, {
					submissionId: id,
					stage,
					setBy: "yuri",
					now: NOW,
					timeZone: "UTC",
				});
				const started = await start(id, "submit");
				if (!started.ok) throw new Error("not started");
				await finishAttempt(
					db,
					started.attempt.id,
					{ outcome: "submitted" },
					LATER,
				);
				const stored = await getSubmission(db, id);
				expect(stored?.applyAction).toBe("submitted");
				expect(stored?.stages.map((s) => s.stage)).toEqual(["saved", stage]);
			}
		});

		it("a failed submit sets the state failed, keeps the reason and can be tried again", async () => {
			const id = await make();
			const started = await start(id, "submit");
			if (!started.ok) throw new Error("not started");
			await finishAttempt(
				db,
				started.attempt.id,
				{ outcome: "failed", reason: "the page shows a captcha" },
				LATER,
			);
			const stored = await getSubmission(db, id);
			expect(stored?.applyAction).toBe("failed");
			expect(stored?.stages.map((s) => s.stage)).toEqual(["saved"]);
			expect(await getAttempt(db, started.attempt.id)).toMatchObject({
				outcome: "failed",
				reason: "the page shows a captcha",
			});
			expect((await start(id, "preview", LATER)).ok).toBe(true);
		});

		it("a preview never changes the state or the stages", async () => {
			const id = await make();
			const started = await start(id, "preview");
			if (!started.ok) throw new Error("not started");
			await finishAttempt(
				db,
				started.attempt.id,
				{ outcome: "previewed" },
				LATER,
			);
			const stored = await getSubmission(db, id);
			expect(stored?.applyAction).toBe("not_started");
			expect(stored?.stages).toHaveLength(1);
			expect(await hasRunningAttempt(db, id)).toBe(false);
		});

		it("refuses an outcome that does not fit the kind, and keeps 20,000 characters of text", async () => {
			const id = await make();
			const started = await start(id, "preview");
			if (!started.ok) throw new Error("not started");
			await expect(
				finishAttempt(db, started.attempt.id, { outcome: "submitted" }, LATER),
			).rejects.toThrow(/cannot end as submitted/);
			const done = await finishAttempt(
				db,
				started.attempt.id,
				{ outcome: "previewed", pageText: "x".repeat(25_000) },
				LATER,
			);
			expect(done?.pageText).toHaveLength(20_000);
		});
	});

	describe("requestApproval and leaving it", () => {
		it("moves a not started or failed submission to awaiting_approval, and not a final or running one", async () => {
			const id = await make();
			expect(await requestApproval(db, id, NOW)).toEqual({ ok: true });
			expect(await stateOf(id)).toBe("awaiting_approval");
			expect(await requestApproval(db, id, NOW)).toEqual({ ok: true });
			expect(await requestApproval(db, 99, NOW)).toEqual({
				ok: false,
				reason: "missing",
			});
			const started = await start(id, "submit");
			expect(await requestApproval(db, id, NOW)).toEqual({
				ok: false,
				reason: "in_progress",
			});
			if (!started.ok) throw new Error("not started");
			await finishAttempt(db, started.attempt.id, { outcome: "failed" }, LATER);
			expect(await requestApproval(db, id, LATER)).toEqual({ ok: true });
			const second = await start(id, "submit", LATER);
			if (!second.ok) throw new Error("not started");
			await finishAttempt(
				db,
				second.attempt.id,
				{ outcome: "submitted" },
				LATER,
			);
			expect(await requestApproval(db, id, LATER)).toEqual({
				ok: false,
				reason: "submitted",
			});
		});

		it("a changed value, a removed field, a new link or CV leaves awaiting_approval", async () => {
			const id = await make();
			const change = [
				() =>
					setFields(db, {
						submissionId: id,
						items: [{ label: "Name", value: { text: "Ada B" } }],
						origin: "yuri",
						protectYuriValues: false,
						now: LATER,
					}),
				() =>
					setFields(db, {
						submissionId: id,
						items: [{ label: "Phone", type: "text" }],
						origin: "yuri",
						protectYuriValues: false,
						now: LATER,
					}),
				async () => {
					const stored = await getSubmission(db, id);
					const field = stored?.fields[0];
					if (field) await deleteField(db, id, field.id, LATER);
				},
				() =>
					updateSubmission(
						db,
						id,
						{ formUrl: "https://other.example.test/a" },
						LATER,
					),
				() => updateSubmission(db, id, { cvRevisionId: 7 }, LATER),
			];
			for (const act of change) {
				await requestApproval(db, id, NOW);
				expect(await stateOf(id)).toBe("awaiting_approval");
				await act();
				expect(await stateOf(id)).toBe("not_started");
			}
		});

		it("a change that does not touch the values leaves it", async () => {
			const id = await make();
			await requestApproval(db, id, NOW);
			await updateSubmission(db, id, { note: "a note" }, LATER);
			await updateSubmission(db, id, { title: "Other title" }, LATER);
			expect(await stateOf(id)).toBe("awaiting_approval");
		});
	});

	it("removes the attempts with the submission", async () => {
		const id = await make();
		await start(id, "preview");
		await db.delete(submissions).where(eq(submissions.id, id));
		expect(await listAttempts(db, id)).toEqual([]);
	});
});
