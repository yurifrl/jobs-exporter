// Runs the apply-run workflow end to end in Temporal's test environment (never
// the live server), against a real Postgres named by TEST_DATABASE_URL (see
// feedSync.test.ts). The browser driver is a fake: no browser opens, nothing is
// fetched and nothing is sent. Without the variable the tests are skipped.

import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	type BrowserDriver,
	type DriverDeps,
	type DriverOptions,
	type DriverResult,
	PageReadError,
	type Plan,
} from "@exporter/apply";
import {
	type ApplyRunResult,
	type ApplyRunWorkflowArgs,
	TASK_QUEUE,
	WORKFLOWS,
} from "@exporter/contract/workflows";
import {
	createVersion,
	cvItems,
	cvItemTags,
	cvPicks,
	cvRevisionItems,
	cvRevisions,
	cvVersions,
	snapshotVersion,
} from "@exporter/cv";
import {
	createAttempt,
	createSubmission,
	getAttempt,
	getSubmission,
	setFields,
	submissionAttempts,
	submissionFieldOptions,
	submissionFields,
	submissionFieldValues,
	submissionStages,
	submissions,
	updateSubmission,
	valuesFingerprint,
} from "@exporter/submissions";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { bundleWorkflowCode, Worker } from "@temporalio/worker";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApplyActivities } from "../activities/apply.ts";

const DB_URL = process.env.TEST_DATABASE_URL;
if (!DB_URL) {
	process.stderr.write(
		"applyRun.test.ts: database tests skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const DATABASE = `worker_apply_test_${process.pid}`;
const FORM_URL = "https://jobs.example.test/apply";
const NOW = new Date("2026-11-22T12:00:00Z");

const FORM = `<html><body><form action="/send" method="post">
<label for="name">Full name *</label><input id="name" name="name" required>
<label for="email">Email *</label><input id="email" name="email" required>
<label for="phone">Phone</label><input id="phone" name="phone">
<button type="submit" id="go">Send</button></form></body></html>`;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

/** A driver that records what it was asked and answers as scripted. */
function fakeDriver() {
	const state = {
		html: FORM,
		readError: null as Error | null,
		runResult: null as DriverResult | null,
		runError: null as Error | null,
		reads: [] as string[],
		runs: [] as {
			plan: Plan;
			options: DriverOptions;
			deps: DriverDeps;
		}[],
	};
	const driver: BrowserDriver = {
		name: "playwright",
		async readPage(url) {
			state.reads.push(url);
			if (state.readError) throw state.readError;
			return { html: state.html, finalUrl: url };
		},
		async run(plan, options, deps) {
			state.runs.push({ plan, options, deps });
			if (state.runError) throw state.runError;
			if (state.runResult) return state.runResult;
			return {
				outcome: options.preview ? "previewed" : "submitted",
				reason: null,
				finalUrl: options.preview ? FORM_URL : `${FORM_URL}/thanks`,
				pageText: "Thank you",
				before: PNG,
				after: options.preview ? null : PNG,
			};
		},
	};
	return { driver, state };
}

describe.skipIf(!DB_URL)("applyRunWorkflow (Postgres)", () => {
	const clients: postgres.Sql[] = [];
	let db: PostgresJsDatabase;
	let env: TestWorkflowEnvironment;
	let workflowBundle: Awaited<ReturnType<typeof bundleWorkflowCode>>;
	let evidence: string;
	let fake: ReturnType<typeof fakeDriver>;

	const admin = () =>
		postgres(DB_URL as string, { max: 1, onnotice: () => {} });

	beforeAll(async () => {
		const a = admin();
		await a.unsafe(`drop database if exists ${DATABASE}`);
		await a.unsafe(`create database ${DATABASE}`);
		await a.end();
		const client = postgres(DB_URL as string, {
			max: 6,
			onnotice: () => {},
			database: DATABASE,
		});
		clients.push(client);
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
				cvItems,
				cvItemTags,
				cvPicks,
				cvVersions,
				cvRevisions,
				cvRevisionItems,
			}),
		);
		for (const statement of statements) await db.execute(sql.raw(statement));
		evidence = await mkdtemp(path.join(tmpdir(), "apply-run-test-"));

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
		await Promise.all(clients.map((c) => c.end({ timeout: 5 })));
		const a = admin();
		await a.unsafe(`drop database if exists ${DATABASE} with (force)`);
		await a.end();
		if (evidence) await rm(evidence, { recursive: true, force: true });
	});

	beforeEach(async () => {
		fake = fakeDriver();
		await db.execute(
			sql`truncate submissions, submission_stages, submission_fields, submission_field_options, submission_field_values, submission_attempts, cv_items, cv_item_tags, cv_picks, cv_versions, cv_revisions, cv_revision_items restart identity cascade`,
		);
	});

	/** A submission whose name and email are filled, as the user would have it. */
	async function submission(extra: { phone?: boolean; link?: string } = {}) {
		const id = await createSubmission(
			db,
			{
				title: "Engineer",
				companyName: "Acme",
				formUrl: extra.link ?? FORM_URL,
				setBy: "user",
			},
			NOW,
		);
		await setFields(db, {
			submissionId: id,
			items: [
				{ label: "Full name", type: "text", value: { text: "Ada Lovelace" } },
				{
					label: "Email",
					type: "text",
					value: { text: "ada@example.test" },
				},
				...(extra.phone
					? [{ label: "Phone", type: "text" as const, value: { text: "1" } }]
					: []),
			],
			origin: "user",
			protectUserValues: false,
			now: NOW,
		});
		return id;
	}

	async function attempt(id: number, kind: "preview" | "submit") {
		const stored = await getSubmission(db, id);
		if (!stored) throw new Error("missing");
		const created = await createAttempt(db, {
			submissionId: id,
			kind,
			driver: "playwright",
			fingerprint: valuesFingerprint(stored),
			now: NOW,
		});
		if (!created.ok) throw new Error(created.reason);
		return created.attempt;
	}

	/** Runs the workflow for an attempt to its end. */
	async function execute(
		attemptId: number,
		over: { driver?: BrowserDriver | null } = {},
	): Promise<ApplyRunResult> {
		const stored = await getAttempt(db, attemptId);
		const worker = await Worker.create({
			connection: env.nativeConnection,
			taskQueue: TASK_QUEUE,
			workflowBundle,
			activities: createApplyActivities({
				db,
				driver: over.driver === undefined ? fake.driver : over.driver,
				evidenceDir: evidence,
				now: () => NOW,
			}),
		});
		const args: ApplyRunWorkflowArgs = { attemptId };
		const handle = await env.client.workflow.start<
			(a: ApplyRunWorkflowArgs) => Promise<ApplyRunResult>
		>(WORKFLOWS.applyRun, {
			args: [args],
			taskQueue: TASK_QUEUE,
			workflowId: stored?.workflowId ?? `apply-run-${attemptId}`,
		});
		return worker.runUntil(handle.result());
	}

	it("a submit: fills the form once, keeps the evidence, sets the state and adds one applied stage", async () => {
		const id = await submission();
		const started = await attempt(id, "submit");
		const result = await execute(started.id);
		expect(result).toEqual({ outcome: "submitted", reason: null });

		expect(fake.state.reads).toEqual([FORM_URL]);
		expect(fake.state.runs).toHaveLength(1);
		const [run] = fake.state.runs;
		expect(run?.options.preview).toBe(false);
		expect(run?.plan.steps).toEqual([
			{ kind: "fill", selector: "#name", value: "Ada Lovelace" },
			{ kind: "fill", selector: "#email", value: "ada@example.test" },
		]);
		expect(run?.plan.submitSelector).toBe("#go");

		const done = await getAttempt(db, started.id);
		expect(done).toMatchObject({
			outcome: "submitted",
			reason: null,
			finalUrl: `${FORM_URL}/thanks`,
			pageText: "Thank you",
			beforePath: `${id}/${started.id}-before.png`,
			afterPath: `${id}/${started.id}-after.png`,
		});
		expect(done?.finishedAt).toEqual(NOW);
		expect(
			new Uint8Array(
				await readFile(path.join(evidence, done?.beforePath ?? "")),
			),
		).toEqual(PNG);
		expect(
			(await stat(path.join(evidence, done?.afterPath ?? ""))).mode & 0o777,
		).toBe(0o600);

		const stored = await getSubmission(db, id);
		expect(stored?.applyAction).toBe("submitted");
		expect(stored?.stages.map((s) => s.stage)).toEqual(["saved", "applied"]);
		expect(stored?.stages[1]).toMatchObject({
			note: "submitted by the app",
			setBy: "user",
		});
	});

	it("a preview runs with preview set, keeps one screenshot and changes nothing else", async () => {
		const id = await submission();
		const started = await attempt(id, "preview");
		const result = await execute(started.id);
		expect(result.outcome).toBe("previewed");
		expect(fake.state.runs[0]?.options.preview).toBe(true);
		const done = await getAttempt(db, started.id);
		expect(done).toMatchObject({
			outcome: "previewed",
			beforePath: `${id}/${started.id}-before.png`,
			afterPath: null,
		});
		const stored = await getSubmission(db, id);
		expect(stored?.applyAction).toBe("not_started");
		expect(stored?.stages).toHaveLength(1);
	});

	it("a required control with no value stops a submit before the driver runs, and lists it", async () => {
		const id = await submission();
		// The form asks for a phone as well, and the submission has none.
		fake.state.html = FORM.replace(
			'<label for="phone">Phone</label><input id="phone" name="phone">',
			'<label for="phone">Phone *</label><input id="phone" name="phone" required>',
		);
		const started = await attempt(id, "submit");
		const result = await execute(started.id);
		expect(result.outcome).toBe("failed");
		expect(result.reason).toMatch(/Nothing was sent/);
		expect(result.reason).toMatch(/Required controls with no value: Phone\./);
		expect(fake.state.runs).toEqual([]);
		const done = await getAttempt(db, started.id);
		expect(done).toMatchObject({ outcome: "failed", beforePath: null });
		expect((await getSubmission(db, id))?.applyAction).toBe("failed");
		expect((await getSubmission(db, id))?.stages).toHaveLength(1);
	});

	it("a preview with a required control missing still runs, and lists what is missing and what fits no control", async () => {
		const id = await submission();
		await setFields(db, {
			submissionId: id,
			items: [{ label: "Pet's name", type: "text", value: { text: "Rex" } }],
			origin: "user",
			protectUserValues: false,
			now: NOW,
		});
		fake.state.html = FORM.replace(
			'<label for="phone">Phone</label><input id="phone" name="phone">',
			'<label for="phone">Phone *</label><input id="phone" name="phone" required>',
		);
		const started = await attempt(id, "preview");
		const result = await execute(started.id);
		expect(result.outcome).toBe("previewed");
		expect(result.reason).toContain("Required controls with no value: Phone.");
		expect(result.reason).toContain("Fields left unfilled: Pet's name.");
		expect(fake.state.runs).toHaveLength(1);
		expect((await getAttempt(db, started.id))?.reason).toBe(result.reason);
	});

	it("a submit lists values that fit no control in its reason but goes ahead", async () => {
		const id = await submission();
		await setFields(db, {
			submissionId: id,
			items: [{ label: "Pet's name", type: "text", value: { text: "Rex" } }],
			origin: "user",
			protectUserValues: false,
			now: NOW,
		});
		const started = await attempt(id, "submit");
		const result = await execute(started.id);
		expect(result.outcome).toBe("submitted");
		expect(result.reason).toBe("Fields left unfilled: Pet's name.");
		expect(fake.state.runs).toHaveLength(1);
	});

	it("a file that is not on this machine stops the run before the driver", async () => {
		const id = await submission();
		await setFields(db, {
			submissionId: id,
			items: [
				{
					label: "Reference",
					type: "file",
					value: { fileName: "ref.pdf", fileLocation: "/no/such/ref.pdf" },
				},
			],
			origin: "user",
			protectUserValues: false,
			now: NOW,
		});
		fake.state.html = FORM.replace(
			"<button",
			'<label for="ref">Reference</label><input id="ref" type="file" name="ref"><button',
		);
		const started = await attempt(id, "submit");
		const result = await execute(started.id);
		expect(result.outcome).toBe("failed");
		expect(result.reason).toContain("Files not found on this machine");
		expect(result.reason).toContain("/no/such/ref.pdf");
		expect(fake.state.runs).toEqual([]);
	});

	it("a file that is there is uploaded by its path", async () => {
		const file = path.join(evidence, "reference.txt");
		await writeFile(file, "letter");
		const id = await submission();
		await setFields(db, {
			submissionId: id,
			items: [
				{
					label: "Reference",
					type: "file",
					value: { fileName: "reference.txt", fileLocation: file },
				},
			],
			origin: "user",
			protectUserValues: false,
			now: NOW,
		});
		fake.state.html = FORM.replace(
			"<button",
			'<label for="ref">Reference</label><input id="ref" type="file" name="ref"><button',
		);
		const started = await attempt(id, "preview");
		await execute(started.id);
		expect(fake.state.runs[0]?.plan.steps).toContainEqual({
			kind: "upload",
			selector: "#ref",
			file: { kind: "path", path: file, name: "reference.txt" },
		});
	});

	it("an attached CV is printed from its frozen revision and handed to the driver", async () => {
		const id = await submission();
		const version = await createVersion(
			db,
			{ name: "CV for Acme" },
			NOW,
			"user",
		);
		const sent = await snapshotVersion(db, version.id, NOW);
		await updateSubmission(db, id, { cvRevisionId: sent?.revisionId }, NOW);
		await setFields(db, {
			submissionId: id,
			items: [{ label: "Resume", type: "file", value: { fileName: "cv.pdf" } }],
			origin: "user",
			protectUserValues: false,
			now: NOW,
		});
		fake.state.html = FORM.replace(
			"<button",
			'<label for="cv">Resume *</label><input id="cv" type="file" name="cv"><button',
		);
		const started = await attempt(id, "preview");
		const result = await execute(started.id);
		expect(result.outcome).toBe("previewed");
		const [run] = fake.state.runs;
		expect(run?.plan.steps).toContainEqual({
			kind: "upload",
			selector: "#cv",
			file: { kind: "cv", name: "cv.pdf" },
		});
		expect(run?.deps.cvHtml).toMatch(/<html/i);
	});

	it("a written cover letter fills a text field as text, with no PDF", async () => {
		const id = await submission();
		await updateSubmission(
			db,
			id,
			{ coverLetter: "Dear Acme,\n\nHello." },
			NOW,
		);
		await setFields(db, {
			submissionId: id,
			items: [{ label: "Cover letter", type: "long_text", value: null }],
			origin: "user",
			protectUserValues: false,
			now: NOW,
		});
		fake.state.html = FORM.replace(
			"<button",
			'<label for="letter">Cover letter *</label><textarea id="letter" name="letter" required></textarea><button',
		);
		const started = await attempt(id, "preview");
		const result = await execute(started.id);
		expect(result.outcome).toBe("previewed");
		const [run] = fake.state.runs;
		expect(run?.plan.steps).toContainEqual({
			kind: "fill",
			selector: "#letter",
			value: "Dear Acme,\n\nHello.",
		});
		expect(run?.plan.unmatchedRequired).toEqual([]);
		// The text goes in as text; no PDF is printed unless a file control asks.
		expect(run?.deps.coverLetterHtml).toBeNull();
	});

	it("a cover letter file control gets the printed letter as a PDF", async () => {
		const id = await submission();
		await updateSubmission(db, id, { coverLetter: "Dear Acme," }, NOW);
		await setFields(db, {
			submissionId: id,
			items: [{ label: "Cover letter", type: "file", value: null }],
			origin: "user",
			protectUserValues: false,
			now: NOW,
		});
		fake.state.html = FORM.replace(
			"<button",
			'<label for="letter">Cover letter *</label><input id="letter" type="file" name="letter" required><button',
		);
		const started = await attempt(id, "preview");
		const result = await execute(started.id);
		expect(result.outcome).toBe("previewed");
		const [run] = fake.state.runs;
		expect(run?.plan.steps).toContainEqual({
			kind: "upload",
			selector: "#letter",
			file: { kind: "letter", name: "cover-letter.pdf", text: "Dear Acme," },
		});
		expect(run?.deps.coverLetterHtml).toContain("Dear Acme,");
	});

	it("an attach-or-paste letter question gets the text, and the reason says the file was left", async () => {
		const id = await submission();
		await updateSubmission(db, id, { coverLetter: "Dear Acme," }, NOW);
		await setFields(db, {
			submissionId: id,
			items: [{ label: "Cover letter", type: "long_text", value: null }],
			origin: "user",
			protectUserValues: false,
			now: NOW,
		});
		fake.state.html = FORM.replace(
			"<button",
			'<label for="letter_file">Cover letter</label><input id="letter_file" type="file" name="letter_file">' +
				'<label for="letter_text">Cover letter</label><textarea id="letter_text" name="letter_text"></textarea><button',
		);
		const started = await attempt(id, "submit");
		const result = await execute(started.id);
		expect(result.outcome).toBe("submitted");
		const [run] = fake.state.runs;
		expect(run?.plan.steps).toContainEqual({
			kind: "fill",
			selector: "#letter_text",
			value: "Dear Acme,",
		});
		expect(result.reason).toContain(
			"The cover letter was pasted into the form's text box; the file input was left empty.",
		);
	});

	it("the PDF is the letter in the plan, not the submission's letter now", async () => {
		const id = await submission();
		await updateSubmission(db, id, { coverLetter: "Dear Acme," }, NOW);
		const started = await attempt(id, "preview");
		const activities = createApplyActivities({
			db,
			driver: fake.driver,
			evidenceDir: evidence,
			now: () => NOW,
		});
		const plan: Plan = {
			url: FORM_URL,
			steps: [
				{
					kind: "upload",
					selector: "#letter",
					file: {
						kind: "letter",
						name: "cover-letter.pdf",
						text: "Dear approved,",
					},
				},
			],
			submitSelector: "#go",
			unmatchedRequired: [],
			unusedFields: [],
			notes: [],
			problems: [],
		};
		const result = await activities.applyRun({ attemptId: started.id, plan });
		expect(result.outcome).toBe("previewed");
		const [run] = fake.state.runs;
		expect(run?.deps.coverLetterHtml).toContain("Dear approved,");
		expect(run?.deps.coverLetterHtml).not.toContain("Dear Acme,");
	});

	it("a letter saved between the plan and the run stops the run", async () => {
		const id = await submission();
		await updateSubmission(db, id, { coverLetter: "Dear Acme," }, NOW);
		await setFields(db, {
			submissionId: id,
			items: [{ label: "Cover letter", type: "file", value: null }],
			origin: "user",
			protectUserValues: false,
			now: NOW,
		});
		fake.state.html = FORM.replace(
			"<button",
			'<label for="letter">Cover letter *</label><input id="letter" type="file" name="letter" required><button',
		);
		const started = await attempt(id, "preview");
		const activities = createApplyActivities({
			db,
			driver: fake.driver,
			evidenceDir: evidence,
			now: () => NOW,
		});
		const planned = await activities.applyPlan({ attemptId: started.id });
		if (!planned.ok) throw new Error(planned.reason);
		expect(planned.plan.steps).toContainEqual({
			kind: "upload",
			selector: "#letter",
			file: { kind: "letter", name: "cover-letter.pdf", text: "Dear Acme," },
		});
		await updateSubmission(db, id, { coverLetter: "Something else." }, NOW);
		const result = await activities.applyRun({
			attemptId: started.id,
			plan: planned.plan,
		});
		expect(result.outcome).toBe("failed");
		expect(result.reason).toBe(
			"The values changed after the plan was made, so nothing was sent.",
		);
		expect(fake.state.runs).toEqual([]);
	});

	it("a page with no form, or two submit buttons, fails with the reason and runs nothing", async () => {
		for (const [html, reason] of [
			["<html><body><p>Closed</p></body></html>", /No form was found/],
			[
				FORM.replace("<button", '<button type="submit">Draft</button><button'),
				/2 submit buttons/,
			],
		] as const) {
			fake = fakeDriver();
			fake.state.html = html;
			const id = await submission();
			const started = await attempt(id, "submit");
			const result = await execute(started.id);
			expect(result.outcome).toBe("failed");
			expect(result.reason).toMatch(reason);
			expect(fake.state.runs).toEqual([]);
			await db.execute(
				sql`truncate submissions, submission_stages, submission_fields, submission_field_options, submission_field_values, submission_attempts restart identity cascade`,
			);
		}
	});

	it("a page the driver cannot use (a login, a captcha, LinkedIn) fails with the driver's words", async () => {
		fake.state.readError = new PageReadError(
			"the page shows a login form (a password field)",
		);
		const id = await submission();
		const started = await attempt(id, "submit");
		const result = await execute(started.id);
		expect(result).toEqual({
			outcome: "failed",
			reason: "the page shows a login form (a password field)",
		});
		expect(fake.state.runs).toEqual([]);
		expect((await getSubmission(db, id))?.applyAction).toBe("failed");
	});

	it("values that changed after the click send nothing and the driver is not even asked to read the page", async () => {
		const id = await submission();
		const started = await attempt(id, "submit");
		await setFields(db, {
			submissionId: id,
			items: [{ label: "Full name", value: { text: "Someone Else" } }],
			origin: "ai",
			protectUserValues: false,
			now: NOW,
		});
		const result = await execute(started.id);
		expect(result.outcome).toBe("failed");
		expect(result.reason).toMatch(/values changed after the click/);
		expect(fake.state.reads).toEqual([]);
		expect(fake.state.runs).toEqual([]);
	});

	it("the driver is run once and never again when it throws, and the reason warns that it may have been sent", async () => {
		fake.state.runError = new Error("the browser crashed");
		const id = await submission();
		const started = await attempt(id, "submit");
		const result = await execute(started.id);
		expect(result.outcome).toBe("failed");
		expect(result.reason).toContain("the browser crashed");
		expect(result.reason).toMatch(/may have been sent/);
		expect(fake.state.runs).toHaveLength(1);
		const stored = await getSubmission(db, id);
		expect(stored?.applyAction).toBe("failed");
		expect(stored?.stages).toHaveLength(1);
	});

	it("a failed result from the driver is kept with its screenshots, and the state is failed", async () => {
		fake.state.runResult = {
			outcome: "failed",
			reason: "the form showed errors after the click: Email: invalid",
			finalUrl: FORM_URL,
			pageText: "Fix the form",
			before: PNG,
			after: PNG,
		};
		const id = await submission();
		const started = await attempt(id, "submit");
		const result = await execute(started.id);
		expect(result).toEqual({
			outcome: "failed",
			reason: "the form showed errors after the click: Email: invalid",
		});
		expect(await getAttempt(db, started.id)).toMatchObject({
			outcome: "failed",
			afterPath: `${id}/${started.id}-after.png`,
		});
		expect((await getSubmission(db, id))?.applyAction).toBe("failed");
	});

	it("with the driver off in the worker, the attempt fails and says so", async () => {
		const id = await submission();
		const started = await attempt(id, "submit");
		const result = await execute(started.id, { driver: null });
		expect(result.outcome).toBe("failed");
		expect(result.reason).toMatch(/SUBMIT_DRIVER/);
	});
});
