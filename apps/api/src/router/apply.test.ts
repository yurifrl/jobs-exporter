// Submitting through the app (SM4, the submitting half): requestApproval,
// preview, submit, listAttempts and attemptImage against a real Postgres
// named by TEST_DATABASE_URL (see test-db.ts), with a recording workflow
// starter. No browser opens, no workflow runs and nothing is sent anywhere.
// Without the variable these tests are skipped.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { readAgents } from "@exporter/agents";
import {
	type CvItem,
	contract,
	operationsByName,
	type StartedBy,
} from "@exporter/contract";
import {
	createSubmission,
	finishAttempt,
	getSubmission,
	listAttempts,
	setFields,
	submissionAttempts,
	submissions,
	updateSubmission,
	valuesFingerprint,
} from "@exporter/submissions";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { call, ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createApp } from "../app.ts";
import { type ApplySettings, DEFAULT_EVIDENCE_DIR } from "../config.ts";
import { allowedHosts } from "../origin.ts";
import { StartFailed } from "../temporal.ts";
import {
	createTestDatabase,
	TEST_DATABASE_URL,
	type TestDatabase,
} from "../test-db.ts";
import { recordingApplyStarter, testDeps } from "../test-deps.ts";
import { createRouter, type RouterDeps } from "./index.ts";

if (!TEST_DATABASE_URL) {
	process.stderr.write(
		"apply.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const BASE = "http://localhost:4400";
const pong = async () => ({ reply: "pong" as const, worker: "test" });
const as = (startedBy: StartedBy) => ({ context: { startedBy } });
const page = as("page");
const cli = as("cli");
const mcp = as("mcp");
const chat = as("chat");
const agent = as("agent");
const schedule = as("schedule");

async function failure(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	return error as ORPCError<string, unknown>;
}

const FORM = "https://jobs.example.test/apply";

describe.skipIf(!TEST_DATABASE_URL)("submitting operations (Postgres)", () => {
	let test_db: TestDatabase;
	let db: PostgresJsDatabase;
	let evidence: string;
	let clock = new Date("2026-11-22T12:00:00Z");
	let starter: ReturnType<typeof recordingApplyStarter>;

	const on = (): ApplySettings => ({
		submitDriver: "playwright",
		evidenceDir: evidence,
		appUrl: "http://127.0.0.1:4400",
	});

	beforeAll(async () => {
		test_db = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_apply_test_${process.pid}`,
		);
		db = test_db.db;
		evidence = await mkdtemp(path.join(tmpdir(), "api-evidence-"));
	});
	afterAll(async () => {
		await test_db?.drop();
		await rm(evidence, { recursive: true, force: true });
	});
	beforeEach(async () => {
		await test_db.reset();
		clock = new Date("2026-11-22T12:00:00Z");
		starter = recordingApplyStarter();
	});

	function deps(over: Partial<RouterDeps> = {}): RouterDeps {
		return testDeps(pong, {
			db,
			now: () => clock,
			apply: on(),
			startApplyRun: starter,
			...over,
		});
	}
	const router = (over: Partial<RouterDeps> = {}) => createRouter(deps(over));
	const off = () =>
		router({ apply: { ...on(), submitDriver: "off" as const } });

	async function submission(formUrl: string | null = FORM) {
		const id = await createSubmission(
			db,
			{
				title: "Platform engineer",
				companyName: "Acme",
				formUrl,
				setBy: "user",
			},
			clock,
		);
		await setFields(db, {
			submissionId: id,
			items: [{ label: "Name", type: "text", value: { text: "Ada" } }],
			origin: "user",
			protectUserValues: false,
			now: clock,
		});
		return id;
	}

	async function fingerprintOf(id: number) {
		const stored = await getSubmission(db, id);
		if (!stored) throw new Error("missing");
		return valuesFingerprint(stored);
	}
	const stateOf = async (id: number) =>
		(await getSubmission(db, id))?.applyAction;

	describe("get", () => {
		test("carries the fingerprint, which follows the values, and whether it can be submitted", async () => {
			const id = await submission();
			const r = router();
			const first = await call(r.submissions.get, { id }, page);
			expect(first.fingerprint).toBe(await fingerprintOf(id));
			expect(first.canSubmit).toEqual({ allowed: true, reason: null });
			expect(first.applyAction).toBe("not_started");

			await call(
				r.submissions.setFields,
				{ id, fields: [{ label: "Name", value: { text: "Ada L" } }] },
				page,
			);
			const second = await call(r.submissions.get, { id }, page);
			expect(second.fingerprint).not.toBe(first.fingerprint);
		});

		test("says why it cannot be submitted: driver off, no link, LinkedIn, submitted, running", async () => {
			const id = await submission();
			const none = await submission(null);
			const linkedin = await submission("https://www.linkedin.com/jobs/view/1");
			const reason = async (r: ReturnType<typeof router>, i: number) =>
				(await call(r.submissions.get, { id: i }, page)).canSubmit;

			expect(await reason(off(), id)).toMatchObject({
				allowed: false,
				reason: expect.stringContaining("Copy all"),
			});
			expect(await reason(router(), none)).toMatchObject({
				allowed: false,
				reason: "The submission has no form link.",
			});
			expect(await reason(router(), linkedin)).toMatchObject({
				allowed: false,
				reason: expect.stringContaining("applied by hand"),
			});
			const r = router();
			await call(
				r.submissions.submit,
				{ id, fingerprint: await fingerprintOf(id) },
				page,
			);
			expect(await reason(r, id)).toMatchObject({
				allowed: false,
				reason: "An attempt is running.",
			});
			const [attempt] = await listAttempts(db, id);
			await finishAttempt(
				db,
				attempt?.id ?? 0,
				{ outcome: "submitted" },
				clock,
			);
			expect(await reason(r, id)).toMatchObject({
				allowed: false,
				reason: "It is already submitted.",
			});
		});
	});

	describe("requestApproval", () => {
		test("is open to MCP, the chat and an agent: awaiting approval, with the page's link", async () => {
			for (const who of [mcp, chat, agent, page]) {
				const id = await submission();
				const answer = await call(
					router().submissions.requestApproval,
					{ id },
					who,
				);
				expect(answer.link).toBe(
					`http://127.0.0.1:4400/#submission/${id}/apply`,
				);
				expect(answer.submission.applyAction).toBe("awaiting_approval");
				expect(answer.submission.fingerprint).toBe(await fingerprintOf(id));
				expect(await stateOf(id)).toBe("awaiting_approval");
			}
			expect(starter.started).toEqual([]);
		});

		test("a later change to a value takes it out of awaiting approval", async () => {
			const id = await submission();
			const r = router();
			await call(r.submissions.requestApproval, { id }, mcp);
			await call(
				r.submissions.setFields,
				{
					id,
					fields: [
						{ label: "Name", value: { text: "Ada B" }, overwrite: true },
					],
				},
				mcp,
			);
			expect(await stateOf(id)).toBe("not_started");
		});

		test("is refused for a LinkedIn link, telling the user to apply by hand, and changes nothing", async () => {
			for (const link of [
				"https://www.linkedin.com/jobs/view/123",
				"https://lnkd.in/abc",
			]) {
				const id = await submission(link);
				const error = await failure(
					call(router().submissions.requestApproval, { id }, mcp),
				);
				expect(error.code).toBe("PRECONDITION_FAILED");
				expect(error.message).toMatch(/LinkedIn/);
				expect(error.message).toMatch(/by hand/);
				expect(await stateOf(id)).toBe("not_started");
			}
		});

		test("is refused with no form link, with the driver off (pointing to the copy-and-paste page), and after it was submitted", async () => {
			const none = await submission(null);
			const e1 = await failure(
				call(router().submissions.requestApproval, { id: none }, mcp),
			);
			expect(e1.code).toBe("PRECONDITION_FAILED");
			expect(e1.message).toMatch(/no form link/);

			const id = await submission();
			const e2 = await failure(
				call(off().submissions.requestApproval, { id }, mcp),
			);
			expect(e2.code).toBe("PRECONDITION_FAILED");
			expect(e2.message).toMatch(/SUBMIT_DRIVER/);
			expect(e2.message).toMatch(/Copy all/);
			expect(await stateOf(id)).toBe("not_started");

			const r = router();
			await call(
				r.submissions.submit,
				{ id, fingerprint: await fingerprintOf(id) },
				page,
			);
			const [attempt] = await listAttempts(db, id);
			await finishAttempt(
				db,
				attempt?.id ?? 0,
				{ outcome: "submitted" },
				clock,
			);
			const e3 = await failure(
				call(r.submissions.requestApproval, { id }, mcp),
			);
			expect(e3.message).toMatch(/already submitted/);
			expect(await stateOf(id)).toBe("submitted");
		});

		test("are refused for a form link that is an address, localhost or a name with no dot, and record nothing", async () => {
			const links = [
				"http://127.0.0.1:4400/api/ping",
				"http://localhost./x",
				"http://api:4400/x",
				"http://[::1]/x",
				"http://169.254.169.254/latest",
			];
			for (const link of links) {
				const target = await submission(link);
				const shown = (
					await call(router().submissions.get, { id: target }, page)
				).canSubmit;
				expect(shown, link).toMatchObject({
					allowed: false,
					reason: expect.stringContaining("not a public address"),
				});
				for (const operation of ["preview", "submit"] as const) {
					const error = await failure(
						call(
							router().submissions[operation],
							{ id: target, fingerprint: await fingerprintOf(target) },
							page,
						),
					);
					expect(error.code, link).toBe("PRECONDITION_FAILED");
					expect(error.data, link).toMatchObject({ reason: "not_public" });
				}
				expect(await listAttempts(db, target)).toEqual([]);
			}
			expect(starter.started).toEqual([]);
		});

		test("a missing submission is not found", async () => {
			const error = await failure(
				call(router().submissions.requestApproval, { id: 999 }, mcp),
			);
			expect(error.code).toBe("NOT_FOUND");
		});
	});

	describe("a CV Claude changed (S67: approval gates sending, not attaching)", () => {
		/** The user's CV picks Go; Claude writes Rust, adds it and attaches the CV. */
		async function attachedClaudeCv() {
			const r = router();
			const [go] = (
				await call(
					r.cv.setItems,
					{ items: [{ kind: "skill", title: "Go", weight: 9 }] },
					page,
				)
			).items as [CvItem];
			const [rust] = (
				await call(
					r.cv.setItems,
					{ items: [{ kind: "skill", title: "Rust", weight: 8 }] },
					mcp,
				)
			).items as [CvItem];
			const cv = await call(
				r.cv.createVersion,
				{ name: "Main", itemIds: [go.id] },
				page,
			);
			await call(
				r.cv.setPicks,
				{ id: cv.id, add: [{ item: rust.id }], reason: "asks for Rust" },
				mcp,
			);
			const id = await submission();
			const attached = await call(
				r.submissions.attachCv,
				{ id, versionId: cv.id },
				mcp,
			);
			return { id, cv, rust, attached };
		}

		test("attaches it with Claude's picks in, and refuses sending until the user reviews it", async () => {
			const { id, cv, attached } = await attachedClaudeCv();
			expect(attached.cvText).toContain("Rust");
			expect(attached.canSubmit.allowed).toBe(false);
			expect(attached.canSubmit.reason).toContain(`#cv/${cv.id}`);
			expect(attached.canSubmit.reason).toMatch(/not approved/);

			const r = router();
			const asked = await failure(
				call(r.submissions.requestApproval, { id }, mcp),
			);
			expect(asked.code).toBe("PRECONDITION_FAILED");
			expect(asked.message).toContain(`CV "Main"`);
			expect(asked.message).toContain(`#cv/${cv.id}`);
			expect(await stateOf(id)).toBe("not_started");
			for (const operation of ["preview", "submit"] as const) {
				const error = await failure(
					call(
						r.submissions[operation],
						{ id, fingerprint: await fingerprintOf(id) },
						page,
					),
				);
				expect(error.code).toBe("PRECONDITION_FAILED");
				expect(error.data).toMatchObject({ reason: "cv_not_ready" });
			}
			expect(await listAttempts(db, id)).toEqual([]);
			expect(starter.started).toEqual([]);
			// The copy-and-paste page is not sending.
			const { text } = await call(r.submissions.text, { id }, page);
			expect(text).toContain("Rust");

			// Accepting keeps the CV as attached: nothing to attach again.
			clock = new Date(clock.getTime() + 60_000);
			await call(r.cv.review, { id: cv.id, all: "accept" }, page);
			const answer = await call(r.submissions.requestApproval, { id }, mcp);
			expect(answer.submission.canSubmit).toEqual({
				allowed: true,
				reason: null,
			});
		});

		test("a reject after attaching is refused as changed until the CV is attached again", async () => {
			const { id, cv, rust } = await attachedClaudeCv();
			clock = new Date(clock.getTime() + 60_000);
			const r = router();
			await call(
				r.cv.review,
				{ id: cv.id, decisions: [{ item: rust.id, decision: "reject" }] },
				page,
			);
			const shown = (await call(r.submissions.get, { id }, page)).canSubmit;
			expect(shown.allowed).toBe(false);
			expect(shown.reason).toMatch(/changed since it was attached/);
			expect(shown.reason).toContain(`#cv/${cv.id}`);
			const asked = await failure(
				call(r.submissions.requestApproval, { id }, mcp),
			);
			expect(asked.message).toMatch(/attach it again/);
			const error = await failure(
				call(
					r.submissions.submit,
					{ id, fingerprint: await fingerprintOf(id) },
					page,
				),
			);
			expect(error.data).toMatchObject({ reason: "cv_not_ready" });

			const again = await call(
				r.submissions.attachCv,
				{ id, versionId: cv.id },
				page,
			);
			expect(again.cvText).not.toContain("Rust");
			expect(again.canSubmit).toEqual({ allowed: true, reason: null });
			await call(r.submissions.requestApproval, { id }, mcp);
			expect(await stateOf(id)).toBe("awaiting_approval");
		});

		test("a rename, a brief or a submission link after the approval leaves it sendable", async () => {
			const { id, cv } = await attachedClaudeCv();
			const r = router();
			await call(r.cv.review, { id: cv.id, all: "accept" }, page);
			await call(
				r.cv.updateVersion,
				{ id: cv.id, name: "Renamed", brief: "Wants Rust", submissionId: id },
				mcp,
			);
			const shown = (await call(r.submissions.get, { id }, page)).canSubmit;
			expect(shown).toEqual({ allowed: true, reason: null });
		});

		test("a CV the user attached is sent as attached, whatever they do to it later (S60)", async () => {
			const r = router();
			const [go, rust] = (
				await call(
					r.cv.setItems,
					{
						items: [
							{ kind: "skill", title: "Go", weight: 9 },
							{ kind: "skill", title: "Rust", weight: 8 },
						],
					},
					page,
				)
			).items as [CvItem, CvItem];
			const cv = await call(
				r.cv.createVersion,
				{ name: "Main", itemIds: [go.id] },
				page,
			);
			const id = await submission();
			await call(r.submissions.attachCv, { id, versionId: cv.id }, page);
			clock = new Date(clock.getTime() + 60_000);
			await call(
				r.cv.setPicks,
				{ id: cv.id, add: [{ item: rust.id }], remove: [go.id] },
				page,
			);
			await call(r.cv.updateVersion, { id: cv.id, template: "classic" }, page);
			const shown = (await call(r.submissions.get, { id }, page)).canSubmit;
			expect(shown).toEqual({ allowed: true, reason: null });
		});

		test("Claude editing the text of its own item makes the CV need approval again, then changed", async () => {
			const { id, cv, rust } = await attachedClaudeCv();
			const r = router();
			await call(r.cv.review, { id: cv.id, all: "accept" }, page);
			await call(
				r.cv.setItems,
				{ items: [{ id: rust.id, title: "Rust (async)" }] },
				mcp,
			);
			const waiting = (await call(r.submissions.get, { id }, page)).canSubmit;
			expect(waiting.reason).toMatch(/not approved/);
			await call(r.cv.review, { id: cv.id, all: "accept" }, page);
			const changed = (await call(r.submissions.get, { id }, page)).canSubmit;
			expect(changed.reason).toMatch(/changed since it was attached/);
		});

		test("deleting the CV after attaching it unreviewed does not open the way to sending", async () => {
			const { id, cv } = await attachedClaudeCv();
			const r = router();
			await call(r.cv.deleteVersion, { id: cv.id }, mcp);
			const shown = (await call(r.submissions.get, { id }, page)).canSubmit;
			expect(shown.allowed).toBe(false);
			expect(shown.reason).toMatch(/deleted/);
			const asked = await failure(
				call(r.submissions.requestApproval, { id }, mcp),
			);
			expect(asked.code).toBe("PRECONDITION_FAILED");
			expect(asked.message).toMatch(/deleted/);
			expect(await stateOf(id)).toBe("not_started");
		});

		test("a submitted submission says it is submitted, not that the CV waits", async () => {
			const { id } = await attachedClaudeCv();
			await db
				.update(submissions)
				.set({ applyAction: "submitted" })
				.where(eq(submissions.id, id));
			const r = router();
			const shown = (await call(r.submissions.get, { id }, page)).canSubmit;
			expect(shown.reason).toBe("It is already submitted.");
			const asked = await failure(
				call(r.submissions.requestApproval, { id }, mcp),
			);
			expect(asked.message).toMatch(/already submitted/);
			const error = await failure(
				call(
					r.submissions.submit,
					{ id, fingerprint: await fingerprintOf(id) },
					page,
				),
			);
			expect(error.code).toBe("CONFLICT");
			expect(error.message).toMatch(/already submitted/);
		});
	});

	describe("preview and submit", () => {
		test("are refused from MCP, the chat, an agent and the schedule, and record and start nothing", async () => {
			const id = await submission();
			const fingerprint = await fingerprintOf(id);
			for (const operation of ["preview", "submit"] as const) {
				for (const who of [mcp, chat, agent, schedule]) {
					const error = await failure(
						call(router().submissions[operation], { id, fingerprint }, who),
					);
					expect(error.code).toBe("FORBIDDEN");
					expect(error.data).toMatchObject({ reason: "attended_only" });
				}
			}
			expect(await listAttempts(db, id)).toEqual([]);
			expect(starter.started).toEqual([]);
			expect(await stateOf(id)).toBe("not_started");
		});

		test("from the page or the CLI, a submit records a running attempt, starts its workflow and sets in progress", async () => {
			for (const who of [page, cli]) {
				const id = await submission();
				const attempt = await call(
					router().submissions.submit,
					{ id, fingerprint: await fingerprintOf(id) },
					who,
				);
				expect(attempt).toMatchObject({
					submissionId: id,
					kind: "submit",
					driver: "playwright",
					outcome: null,
					finishedAt: null,
					hasBefore: false,
					hasAfter: false,
					workflowId: `apply-run-${attempt.id}`,
				});
				expect(starter.started.at(-1)).toEqual({
					attemptId: attempt.id,
					workflowId: `apply-run-${attempt.id}`,
				});
				expect(await stateOf(id)).toBe("in_progress");
			}
		});

		test("a preview records the attempt and leaves the state", async () => {
			const id = await submission();
			const attempt = await call(
				router().submissions.preview,
				{ id, fingerprint: await fingerprintOf(id) },
				page,
			);
			expect(attempt.kind).toBe("preview");
			expect(starter.started).toHaveLength(1);
			expect(await stateOf(id)).toBe("not_started");
		});

		test("a fingerprint that is not the current one is a conflict, and nothing is recorded or started", async () => {
			const id = await submission();
			const reviewed = await fingerprintOf(id);
			await setFields(db, {
				submissionId: id,
				items: [{ label: "Name", value: { text: "Someone else" } }],
				origin: "ai",
				protectUserValues: false,
				now: clock,
			});
			for (const operation of ["preview", "submit"] as const) {
				const error = await failure(
					call(
						router().submissions[operation],
						{ id, fingerprint: reviewed },
						page,
					),
				);
				expect(error.code).toBe("CONFLICT");
				expect(error.message).toMatch(
					/the values changed since you reviewed them/,
				);
			}
			expect(await listAttempts(db, id)).toEqual([]);
			expect(starter.started).toEqual([]);
		});

		test("a changed link or CV is also a changed fingerprint", async () => {
			const id = await submission();
			const reviewed = await fingerprintOf(id);
			await updateSubmission(db, id, { formUrl: `${FORM}?v=2` }, clock);
			const error = await failure(
				call(router().submissions.submit, { id, fingerprint: reviewed }, page),
			);
			expect(error.code).toBe("CONFLICT");
		});

		test("an already submitted submission cannot be previewed or submitted again", async () => {
			const id = await submission();
			const r = router();
			await call(
				r.submissions.submit,
				{ id, fingerprint: await fingerprintOf(id) },
				page,
			);
			const [attempt] = await listAttempts(db, id);
			await finishAttempt(
				db,
				attempt?.id ?? 0,
				{ outcome: "submitted" },
				clock,
			);
			for (const operation of ["preview", "submit"] as const) {
				const error = await failure(
					call(
						r.submissions[operation],
						{ id, fingerprint: await fingerprintOf(id) },
						page,
					),
				);
				expect(error.code).toBe("CONFLICT");
				expect(error.message).toMatch(/already submitted/);
			}
			expect(starter.started).toHaveLength(1);
		});

		test("a failed submission can be previewed and submitted again", async () => {
			const id = await submission();
			const r = router();
			await call(
				r.submissions.submit,
				{ id, fingerprint: await fingerprintOf(id) },
				page,
			);
			const [attempt] = await listAttempts(db, id);
			await finishAttempt(
				db,
				attempt?.id ?? 0,
				{ outcome: "failed", reason: "the page shows a captcha" },
				clock,
			);
			expect(await stateOf(id)).toBe("failed");
			await call(
				r.submissions.preview,
				{ id, fingerprint: await fingerprintOf(id) },
				page,
			);
			expect(starter.started).toHaveLength(2);
		});

		test("a second attempt while one is running is a conflict", async () => {
			const id = await submission();
			const r = router();
			const fingerprint = await fingerprintOf(id);
			await call(r.submissions.submit, { id, fingerprint }, page);
			for (const operation of ["preview", "submit"] as const) {
				const error = await failure(
					call(r.submissions[operation], { id, fingerprint }, page),
				);
				expect(error.code).toBe("CONFLICT");
				expect(error.message).toMatch(/already running/);
			}
			expect(starter.started).toHaveLength(1);
		});

		test("are refused with the driver off, with no link and for LinkedIn, and record nothing", async () => {
			const id = await submission();
			const none = await submission(null);
			const linkedin = await submission("https://www.linkedin.com/jobs/view/9");
			const refused = [
				[off(), id, "driver_off"],
				[router(), none, "no_form_link"],
				[router(), linkedin, "linkedin"],
			] as const;
			for (const [r, target, reason] of refused) {
				const error = await failure(
					call(
						r.submissions.submit,
						{ id: target, fingerprint: await fingerprintOf(target) },
						page,
					),
				);
				expect(error.code).toBe("PRECONDITION_FAILED");
				expect(error.data).toMatchObject({ reason });
				expect(await listAttempts(db, target)).toEqual([]);
			}
			expect(starter.started).toEqual([]);
		});

		test("a missing submission is not found", async () => {
			const error = await failure(
				call(
					router().submissions.submit,
					{ id: 999, fingerprint: "a".repeat(64) },
					page,
				),
			);
			expect(error.code).toBe("NOT_FOUND");
		});

		test("when the workflow does not start the attempt fails with the reason and nothing is left running", async () => {
			const id = await submission();
			const broken = router({
				startApplyRun: async () => {
					throw new StartFailed("no Temporal", false, new Error("down"));
				},
			});
			const error = await failure(
				call(
					broken.submissions.submit,
					{ id, fingerprint: await fingerprintOf(id) },
					page,
				),
			);
			expect(error.code).toBe("SERVICE_UNAVAILABLE");
			expect(error.data).toMatchObject({
				reason: "workflow_not_started",
				sent: false,
			});
			const [attempt] = await listAttempts(db, id);
			expect(attempt).toMatchObject({ outcome: "failed" });
			expect(attempt?.reason).toMatch(/did not start/);
			expect(await stateOf(id)).toBe("failed");
			// Try again once Temporal is back.
			await call(
				router().submissions.submit,
				{ id, fingerprint: await fingerprintOf(id) },
				page,
			);
		});
	});

	describe("listAttempts and attemptImage", () => {
		test("listAttempts is open to MCP, newest first, with no file paths", async () => {
			const id = await submission();
			const r = router();
			const fingerprint = await fingerprintOf(id);
			const first = await call(
				r.submissions.preview,
				{ id, fingerprint },
				page,
			);
			await finishAttempt(
				db,
				first.id,
				{
					outcome: "previewed",
					reason: "Not filled: Phone",
					beforePath: `${id}/${first.id}-before.png`,
				},
				clock,
			);
			const second = await call(
				r.submissions.submit,
				{ id, fingerprint },
				page,
			);
			const list = await call(r.submissions.listAttempts, { id }, mcp);
			expect(list.attempts.map((a) => a.id)).toEqual([second.id, first.id]);
			expect(list.attempts[1]).toMatchObject({
				outcome: "previewed",
				reason: "Not filled: Phone",
				hasBefore: true,
				hasAfter: false,
			});
			expect(JSON.stringify(list)).not.toContain("-before.png");
			expect(
				(await call(r.submissions.listAttempts, { id }, agent)).attempts,
			).toHaveLength(2);
			const error = await failure(
				call(r.submissions.listAttempts, { id: 999 }, mcp),
			);
			expect(error.code).toBe("NOT_FOUND");
		});

		test("attemptImage is refused from MCP, the chat and an agent, and reads the file for the page", async () => {
			const id = await submission();
			const r = router();
			const attempt = await call(
				r.submissions.preview,
				{ id, fingerprint: await fingerprintOf(id) },
				page,
			);
			const name = `${id}/${attempt.id}-before.png`;
			await mkdir(path.join(evidence, String(id)), { recursive: true });
			await writeFile(path.join(evidence, name), Buffer.from("PNGDATA"));
			await finishAttempt(
				db,
				attempt.id,
				{ outcome: "previewed", beforePath: name },
				clock,
			);
			for (const who of [mcp, chat, agent]) {
				const error = await failure(
					call(
						r.submissions.attemptImage,
						{ id, attemptId: attempt.id, which: "before" },
						who,
					),
				);
				expect(error.code).toBe("FORBIDDEN");
				expect(error.data).toMatchObject({ reason: "attended_only" });
			}
			const image = await call(
				r.submissions.attemptImage,
				{ id, attemptId: attempt.id, which: "before" },
				page,
			);
			expect(image).toEqual({
				mime: "image/png",
				base64: Buffer.from("PNGDATA").toString("base64"),
			});
			// No "after" screenshot, another submission's attempt, a missing file.
			for (const [target, attemptId, which] of [
				[id, attempt.id, "after"],
				[id + 1, attempt.id, "before"],
				[id, 999, "before"],
			] as const) {
				const error = await failure(
					call(
						r.submissions.attemptImage,
						{ id: target, attemptId, which },
						page,
					),
				);
				expect(error.code).toBe("NOT_FOUND");
			}
			await rm(path.join(evidence, name));
			const gone = await failure(
				call(
					r.submissions.attemptImage,
					{ id, attemptId: attempt.id, which: "before" },
					page,
				),
			);
			expect(gone.code).toBe("NOT_FOUND");
		});

		test("a stored path that leaves the evidence folder is not read", async () => {
			const id = await submission();
			const attempt = await call(
				router().submissions.preview,
				{ id, fingerprint: await fingerprintOf(id) },
				page,
			);
			await db
				.update(submissionAttempts)
				.set({ afterPath: "../../etc/passwd" })
				.where(eq(submissionAttempts.id, attempt.id));
			const error = await failure(
				call(
					router().submissions.attemptImage,
					{ id, attemptId: attempt.id, which: "after" },
					page,
				),
			);
			expect(error.code).toBe("NOT_FOUND");
		});
	});

	describe("over HTTP and as tools", () => {
		test("an agent or MCP caller by header is refused on preview, submit and attemptImage, and the tools are not offered", async () => {
			const id = await submission();
			const fingerprint = await fingerprintOf(id);
			const app = createApp({ ...deps(), allowedHosts: allowedHosts(4400) });
			const request = (
				method: string,
				url: string,
				startedBy: string,
				body?: unknown,
			) =>
				app.fetch(
					new Request(`${BASE}/api${url}`, {
						method,
						headers: {
							host: "localhost:4400",
							"content-type": "application/json",
							"x-exporter-started-by": startedBy,
						},
						body: body === undefined ? undefined : JSON.stringify(body),
					}),
				);
			// The header only narrows: `agent` is the one an HTTP caller can claim.
			for (const startedBy of ["agent"]) {
				expect(
					(
						await request("POST", `/submissions/${id}/preview`, startedBy, {
							fingerprint,
						})
					).status,
				).toBe(403);
				expect(
					(
						await request("POST", `/submissions/${id}/submit`, startedBy, {
							fingerprint,
						})
					).status,
				).toBe(403);
				expect(
					(
						await request(
							"GET",
							`/submissions/${id}/attempts/1/image?which=before`,
							startedBy,
						)
					).status,
				).toBe(403);
			}
			expect(starter.started).toEqual([]);
			expect(await listAttempts(db, id)).toEqual([]);
			// requestApproval is open over HTTP too.
			const approval = await request(
				"POST",
				`/submissions/${id}/approval`,
				"agent",
				{},
			);
			expect(approval.status).toBe(200);

			const client = new Client({ name: "apply-test", version: "0.0.0" });
			await client.connect(
				new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
					fetch: (input, init) => {
						const req = new Request(String(input), init);
						req.headers.set("host", "localhost:4400");
						return app.fetch(req);
					},
				}),
			);
			try {
				const names = (await client.listTools()).tools.map((t) => t.name);
				expect(names).toContain("submissions_requestApproval");
				expect(names).toContain("submissions_listAttempts");
				for (const hidden of [
					"submissions_preview",
					"submissions_submit",
					"submissions_attemptImage",
				]) {
					expect(names).not.toContain(hidden);
				}
			} finally {
				await client.close();
			}
		});

		test("none of the three can be named in an agent file", async () => {
			const dir = await mkdtemp(path.join(tmpdir(), "apply-agents-"));
			try {
				for (const [name, tool] of [
					["preview", "submissions.preview"],
					["submit", "submissions.submit"],
					["attempt-image", "submissions.attemptImage"],
				]) {
					await writeFile(
						path.join(dir, `${name}.yaml`),
						`name: ${name}\ndescription: x\ntools: [${tool}]\ninstructions: x\n`,
					);
				}
				await writeFile(
					path.join(dir, "approver.yaml"),
					"name: approver\ndescription: x\ntools: [submissions.requestApproval, submissions.listAttempts]\ninstructions: x\n",
				);
				const files = await readAgents(dir, operationsByName(contract));
				const byName = new Map(files.map((f) => [f.name, f]));
				for (const name of ["preview", "submit", "attempt-image"]) {
					expect(byName.get(name)?.valid, name).toBe(false);
					expect(byName.get(name)?.error, name).toContain(
						"is only for the page and the CLI",
					);
				}
				expect(byName.get("approver")?.valid).toBe(true);
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		});
	});

	test("a submission removed takes its attempts with it", async () => {
		const id = await submission();
		await call(
			router().submissions.preview,
			{ id, fingerprint: await fingerprintOf(id) },
			page,
		);
		await db.delete(submissions).where(eq(submissions.id, id));
		expect(await listAttempts(db, id)).toEqual([]);
	});

	test("the default evidence folder is under the repository's .tmp", () => {
		expect(DEFAULT_EVIDENCE_DIR.endsWith(path.join(".tmp", "evidence"))).toBe(
			true,
		);
	});
});
