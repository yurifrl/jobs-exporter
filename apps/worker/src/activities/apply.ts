// What an apply run does, one activity at a time: plan the form (through the
// driver), run the driver once, finish the attempt's row. Workflow code
// (workflows/applyRun.ts) only sequences these and decides what to stop on;
// everything that touches the database, the browser or the disk is here. See
// docs/designs/submission-manager-sm4-submit.md.
//
// The driver is told to execute a plan and decides nothing. The one activity
// that can press Submit (`applyRun`) is never retried.

import { access } from "node:fs/promises";
import {
	type BrowserDriver,
	buildPlan,
	PageReadError,
	type Plan,
} from "@exporter/apply";
import { evidencePath, writeEvidence } from "@exporter/apply/evidence";
import { getSnapshotById, renderHtml, toCv } from "@exporter/cv";
import {
	type AttemptOutcome,
	finishAttempt,
	getAttempt,
	getSubmission,
	renderLetterHtml,
	valuesFingerprint,
} from "@exporter/submissions";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

export type ApplyDeps = {
	db: PostgresJsDatabase;
	/** The driver of `SUBMIT_DRIVER`; null when it is off. */
	driver: BrowserDriver | null;
	/** `EVIDENCE_DIR`. */
	evidenceDir: string;
	now?: () => Date;
};

/** How long the page may take to load for the plan, and the driver to finish. */
const READ_TIMEOUT_MS = 60_000;
const RUN_TIMEOUT_MS = 150_000;
/** The file names the printed CV and cover letter are uploaded under. */
const CV_FILE_NAME = "cv.pdf";
const LETTER_FILE_NAME = "cover-letter.pdf";

/** The plan of an attempt, or why there is none. */
export type PlanResult =
	| {
			ok: true;
			kind: "preview" | "submit";
			plan: Plan;
			/** Files a plan uploads from this machine that are not there. */
			missingFiles: string[];
	  }
	| { ok: false; reason: string };

/** What the driver did, with the evidence already on disk. */
export type RunResult = {
	outcome: AttemptOutcome;
	reason: string | null;
	finalUrl: string | null;
	pageText: string | null;
	beforePath: string | null;
	afterPath: string | null;
};

/** A run that stopped before the driver: nothing sent, no evidence. */
const NOTHING_SENT = {
	outcome: "failed" as const,
	finalUrl: null,
	pageText: null,
	beforePath: null,
	afterPath: null,
};

export type FinishInput = {
	attemptId: number;
	outcome: AttemptOutcome;
	reason: string | null;
	finalUrl?: string | null;
	pageText?: string | null;
	beforePath?: string | null;
	afterPath?: string | null;
};

export function createApplyActivities(deps: ApplyDeps) {
	const { db, driver, evidenceDir } = deps;
	const now = deps.now ?? (() => new Date());

	/** The running attempt and its submission, or why there is none. */
	async function load(attemptId: number) {
		const attempt = await getAttempt(db, attemptId);
		if (!attempt) return { error: `Attempt ${attemptId} does not exist.` };
		if (attempt.finishedAt !== null) {
			return { error: `Attempt ${attemptId} already finished.` };
		}
		const stored = await getSubmission(db, attempt.submissionId);
		if (!stored) return { error: "The submission is gone." };
		return { attempt, stored };
	}

	return {
		/**
		 * Loads the form in the browser and works out what to fill. Reading a
		 * page changes nothing, so a failure of the browser or the network is
		 * retried; a page that cannot be used (a login, a captcha, LinkedIn) is
		 * an answer, not an error.
		 */
		async applyPlan({ attemptId }: { attemptId: number }): Promise<PlanResult> {
			const loaded = await load(attemptId);
			if ("error" in loaded) return { ok: false, reason: loaded.error ?? "" };
			const { attempt, stored } = loaded;
			if (driver === null) {
				return {
					ok: false,
					reason:
						"Sending through the app is off in the worker (SUBMIT_DRIVER).",
				};
			}
			if (driver.name !== attempt.driver) {
				return {
					ok: false,
					reason: `The attempt was made for the ${attempt.driver} driver but the worker runs ${driver.name}.`,
				};
			}
			if (stored.formUrl === null) {
				return { ok: false, reason: "The submission has no form link." };
			}
			// The values are what the user reviewed, or nothing is sent.
			if (valuesFingerprint(stored) !== attempt.fingerprint) {
				return {
					ok: false,
					reason: "The values changed after the click, so nothing was sent.",
				};
			}

			let html: string;
			try {
				html = (
					await driver.readPage(stored.formUrl, { timeoutMs: READ_TIMEOUT_MS })
				).html;
			} catch (error) {
				if (error instanceof PageReadError) {
					return { ok: false, reason: error.message };
				}
				throw error;
			}
			const plan = buildPlan(
				html,
				stored.formUrl,
				stored.fields.map((field) => ({
					label: field.label,
					type: field.type,
					value: field.value,
				})),
				{
					cv: stored.cvRevisionId === null ? null : { name: CV_FILE_NAME },
					coverLetter:
						stored.coverLetter === null
							? null
							: { name: LETTER_FILE_NAME, text: stored.coverLetter },
				},
			);
			const paths = plan.steps.flatMap((step) =>
				step.kind === "upload" && step.file.kind === "path"
					? [step.file.path]
					: [],
			);
			const missingFiles: string[] = [];
			for (const file of paths) {
				try {
					await access(file);
				} catch {
					missingFiles.push(file);
				}
			}
			return { ok: true, kind: attempt.kind, plan, missingFiles };
		},

		/**
		 * Runs the driver once: fills the plan and, for a submit, presses the
		 * button. Never retried: after the click a second run could send the
		 * application twice. The screenshots are written here, so they do not
		 * travel through Temporal.
		 */
		async applyRun({
			attemptId,
			plan,
		}: {
			attemptId: number;
			plan: Plan;
		}): Promise<RunResult> {
			const loaded = await load(attemptId);
			if ("error" in loaded) throw new Error(loaded.error);
			const { attempt, stored } = loaded;
			if (driver === null) throw new Error("SUBMIT_DRIVER is off");
			// The plan was made from the values the user approved. A save between the
			// two activities, the letter's included, must not go out under it.
			if (valuesFingerprint(stored) !== attempt.fingerprint) {
				return {
					...NOTHING_SENT,
					reason:
						"The values changed after the plan was made, so nothing was sent.",
				};
			}

			let cvHtml: string | null = null;
			if (plan.steps.some((s) => s.kind === "upload" && s.file.kind === "cv")) {
				// What was attached is a snapshot, which outlives its CV.
				const snapshot =
					stored.cvRevisionId === null
						? null
						: await getSnapshotById(db, stored.cvRevisionId);
				if (!snapshot) {
					return {
						...NOTHING_SENT,
						reason: "The attached CV is gone, so it cannot be uploaded.",
					};
				}
				cvHtml = renderHtml(toCv(snapshot), snapshot.template);
			}

			// Its text is the letter the user reviewed: it travels in the plan, so a
			// later save cannot change what is printed.
			let coverLetterHtml: string | null = null;
			for (const step of plan.steps) {
				if (step.kind === "upload" && step.file.kind === "letter") {
					coverLetterHtml = renderLetterHtml(step.file.text);
				}
			}

			const result = await driver.run(
				plan,
				{ preview: attempt.kind === "preview", timeoutMs: RUN_TIMEOUT_MS },
				{ cvHtml, coverLetterHtml },
			);

			let reason = result.reason;
			const save = async (
				which: "before" | "after",
				bytes: Uint8Array | null,
			): Promise<string | null> => {
				if (bytes === null) return null;
				const name = evidencePath(stored.id, attempt.id, which);
				try {
					await writeEvidence(evidenceDir, name, bytes);
					return name;
				} catch (error) {
					const why = error instanceof Error ? error.message : String(error);
					reason =
						`${reason ?? ""} (The ${which} screenshot could not be saved: ${why}.)`.trim();
					return null;
				}
			};
			const beforePath = await save("before", result.before);
			const afterPath = await save("after", result.after);
			return {
				outcome: result.outcome,
				reason,
				finalUrl: result.finalUrl,
				pageText: result.pageText,
				beforePath,
				afterPath,
			};
		},

		/** Writes the end of the attempt, its state and, once, the applied stage. */
		async applyFinish(input: FinishInput): Promise<void> {
			await finishAttempt(
				db,
				input.attemptId,
				{
					outcome: input.outcome,
					reason: input.reason,
					finalUrl: input.finalUrl,
					pageText: input.pageText,
					beforePath: input.beforePath,
					afterPath: input.afterPath,
				},
				now(),
			);
		},
	};
}

export type ApplyActivities = ReturnType<typeof createApplyActivities>;
