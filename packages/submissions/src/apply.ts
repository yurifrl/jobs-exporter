// Applying through the app (SM4, the submitting half): the fingerprint of the
// values the user reviewed, the attempts with their evidence, and the state of
// `submissions.apply_action`. See docs/designs/submission-manager-sm4-submit.md.
//
// A missing row gives `null` or a named refusal, never an error the router
// must translate. Functions that write take the clock; none reads it.

import { createHash } from "node:crypto";
import { and, desc, eq, isNull, lt } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type {
	PostgresJsDatabase,
	PostgresJsQueryResultHKT,
} from "drizzle-orm/postgres-js";
import { getSubmission } from "./store.ts";
import type { FieldType } from "./tables.ts";
import {
	type AttemptDriver,
	type AttemptKind,
	type AttemptOutcome,
	STAGES,
	submissionAttempts,
	submissionStages,
	submissions,
} from "./tables.ts";
import type { FieldValue } from "./values.ts";

type Db = PgDatabase<PostgresJsQueryResultHKT>;

export type StoredAttempt = typeof submissionAttempts.$inferSelect;

/** An attempt that has run this long without finishing is closed as failed. */
export const STALE_ATTEMPT_MS = 15 * 60 * 1000;

/** The most characters of page text an attempt keeps. */
export const PAGE_TEXT_LIMIT = 20_000;

/** What the fingerprint covers: the link, the CV, the letter and every field. */
export type Fingerprinted = {
	formUrl: string | null;
	cvRevisionId: number | null;
	/** The letter text (S62); null when there is none. */
	coverLetter: string | null;
	/** In position order, then ID (as `getSubmission` lists them). */
	fields: {
		id: number;
		label: string;
		type: FieldType;
		value: FieldValue | null;
	}[];
};

/**
 * SHA-256 over the form link, each field's ID, label, type and value parts in
 * position order, the attached CV revision ID and the letter text (S27,
 * S62). The user's click carries the fingerprint of what the page showed; the
 * app refuses when it differs.
 */
export function valuesFingerprint(submission: Fingerprinted): string {
	const parts = (value: FieldValue | null) =>
		value === null
			? null
			: (Object.keys(value) as (keyof FieldValue)[])
					.filter((key) => value[key] !== undefined)
					.sort()
					.map((key) => [key, value[key]]);
	const canonical = JSON.stringify([
		submission.formUrl,
		submission.cvRevisionId,
		submission.coverLetter,
		submission.fields.map((field) => [
			field.id,
			field.label,
			field.type,
			parts(field.value),
		]),
	]);
	return createHash("sha256").update(canonical).digest("hex");
}

export type ApprovalResult =
	| { ok: true }
	| { ok: false; reason: "missing" | "submitted" | "in_progress" };

/** `awaiting_approval`: an AI asked the user to review. Not from a final or running state. */
export async function requestApproval(
	db: PostgresJsDatabase,
	submissionId: number,
	now: Date,
): Promise<ApprovalResult> {
	return db.transaction(async (tx) => {
		const [row] = await tx
			.select({ applyAction: submissions.applyAction })
			.from(submissions)
			.where(eq(submissions.id, submissionId))
			.for("update");
		if (!row) return { ok: false, reason: "missing" };
		if (row.applyAction === "submitted") {
			return { ok: false, reason: "submitted" };
		}
		if (row.applyAction === "in_progress") {
			return { ok: false, reason: "in_progress" };
		}
		await tx
			.update(submissions)
			.set({ applyAction: "awaiting_approval", updatedAt: now })
			.where(eq(submissions.id, submissionId));
		return { ok: true };
	});
}

export type CreateAttemptInput = {
	submissionId: number;
	kind: AttemptKind;
	driver: AttemptDriver;
	/** The fingerprint the user's click carried. */
	fingerprint: string;
	now: Date;
};

export type CreateAttemptResult =
	| { ok: true; attempt: StoredAttempt }
	| {
			ok: false;
			reason: "missing" | "changed" | "submitted" | "running";
	  };

const STALE_REASON =
	"The run never finished (the worker may have stopped). The form may have been sent: check the employer's email or the application page before trying again.";

/**
 * Starts an attempt: under the submission's row lock it checks that the values
 * are those the user reviewed, that the submission is not already submitted and
 * that no attempt is running (one older than `STALE_ATTEMPT_MS` is closed as
 * failed first). A submit sets the state to `in_progress`.
 */
export async function createAttempt(
	db: PostgresJsDatabase,
	input: CreateAttemptInput,
): Promise<CreateAttemptResult> {
	return db.transaction(async (tx) => {
		const [locked] = await tx
			.select({ id: submissions.id })
			.from(submissions)
			.where(eq(submissions.id, input.submissionId))
			.for("update");
		if (!locked) return { ok: false, reason: "missing" };

		await closeStale(tx, input.submissionId, input.now);
		const stored = await getSubmission(tx, input.submissionId);
		if (!stored) return { ok: false, reason: "missing" };
		if (valuesFingerprint(stored) !== input.fingerprint) {
			return { ok: false, reason: "changed" };
		}
		if (stored.applyAction === "submitted") {
			return { ok: false, reason: "submitted" };
		}
		const [running] = await tx
			.select({ id: submissionAttempts.id })
			.from(submissionAttempts)
			.where(
				and(
					eq(submissionAttempts.submissionId, input.submissionId),
					isNull(submissionAttempts.finishedAt),
				),
			);
		if (running) return { ok: false, reason: "running" };

		const [created] = await tx
			.insert(submissionAttempts)
			.values({
				submissionId: input.submissionId,
				kind: input.kind,
				driver: input.driver,
				fingerprint: input.fingerprint,
				workflowId: "pending",
				startedAt: input.now,
			})
			.returning();
		if (!created) throw new Error("The attempt was not stored.");
		const [attempt] = await tx
			.update(submissionAttempts)
			.set({ workflowId: `apply-run-${created.id}` })
			.where(eq(submissionAttempts.id, created.id))
			.returning();
		if (!attempt) throw new Error("The attempt was not stored.");
		if (input.kind === "submit") {
			await tx
				.update(submissions)
				.set({ applyAction: "in_progress", updatedAt: input.now })
				.where(eq(submissions.id, input.submissionId));
		}
		return { ok: true, attempt };
	});
}

/** Closes an attempt of this submission that has run too long, as failed. */
async function closeStale(db: Db, submissionId: number, now: Date) {
	const cutoff = new Date(now.getTime() - STALE_ATTEMPT_MS);
	const stale = await db
		.select({ id: submissionAttempts.id })
		.from(submissionAttempts)
		.where(
			and(
				eq(submissionAttempts.submissionId, submissionId),
				isNull(submissionAttempts.finishedAt),
				lt(submissionAttempts.startedAt, cutoff),
			),
		);
	for (const { id } of stale) {
		await finishIn(db, id, { outcome: "failed", reason: STALE_REASON }, now);
	}
}

export type FinishAttemptInput = {
	outcome: AttemptOutcome;
	reason?: string | null;
	finalUrl?: string | null;
	pageText?: string | null;
	beforePath?: string | null;
	afterPath?: string | null;
};

/** The attempt as finished, or `null` when it is missing or already finished. */
export async function finishAttempt(
	db: PostgresJsDatabase,
	id: number,
	finish: FinishAttemptInput,
	now: Date,
): Promise<StoredAttempt | null> {
	return db.transaction((tx) => finishIn(tx, id, finish, now));
}

async function finishIn(
	db: Db,
	id: number,
	finish: FinishAttemptInput,
	now: Date,
): Promise<StoredAttempt | null> {
	const [open] = await db
		.select()
		.from(submissionAttempts)
		.where(
			and(eq(submissionAttempts.id, id), isNull(submissionAttempts.finishedAt)),
		)
		.for("update");
	if (!open) return null;
	// A preview can only be previewed or failed, a submit submitted or failed.
	if (
		(open.kind === "preview" && finish.outcome === "submitted") ||
		(open.kind === "submit" && finish.outcome === "previewed")
	) {
		throw new Error(`A ${open.kind} attempt cannot end as ${finish.outcome}.`);
	}
	const [attempt] = await db
		.update(submissionAttempts)
		.set({
			outcome: finish.outcome,
			reason: finish.reason ?? null,
			finalUrl: finish.finalUrl ?? null,
			pageText: finish.pageText?.slice(0, PAGE_TEXT_LIMIT) ?? null,
			beforePath: finish.beforePath ?? null,
			afterPath: finish.afterPath ?? null,
			finishedAt: now,
		})
		.where(eq(submissionAttempts.id, id))
		.returning();
	if (!attempt) return null;

	if (open.kind === "submit") {
		if (finish.outcome === "submitted") {
			await db
				.update(submissions)
				.set({ applyAction: "submitted", updatedAt: now })
				.where(eq(submissions.id, open.submissionId));
			await addAppliedStage(db, open.submissionId, now);
		} else {
			await db
				.update(submissions)
				.set({ applyAction: "failed", updatedAt: now })
				.where(eq(submissions.id, open.submissionId));
		}
	}
	return attempt;
}

/** The stage row `applied`, unless the newest stage is already `applied` or later. */
async function addAppliedStage(db: Db, submissionId: number, now: Date) {
	const [newest] = await db
		.select({ stage: submissionStages.stage })
		.from(submissionStages)
		.where(eq(submissionStages.submissionId, submissionId))
		.orderBy(desc(submissionStages.enteredAt), desc(submissionStages.id))
		.limit(1);
	if (newest && STAGES.indexOf(newest.stage) >= STAGES.indexOf("applied")) {
		return;
	}
	await db.insert(submissionStages).values({
		submissionId,
		stage: "applied",
		enteredAt: now,
		note: "submitted by the app",
		setBy: "user",
	});
}

/** The attempts of a submission, the newest first. */
export async function listAttempts(
	db: Db,
	submissionId: number,
): Promise<StoredAttempt[]> {
	return db
		.select()
		.from(submissionAttempts)
		.where(eq(submissionAttempts.submissionId, submissionId))
		.orderBy(desc(submissionAttempts.id));
}

export async function getAttempt(
	db: Db,
	id: number,
): Promise<StoredAttempt | null> {
	const [attempt] = await db
		.select()
		.from(submissionAttempts)
		.where(eq(submissionAttempts.id, id));
	return attempt ?? null;
}

/** Whether an attempt of the submission is running now. */
export async function hasRunningAttempt(
	db: Db,
	submissionId: number,
): Promise<boolean> {
	const [running] = await db
		.select({ id: submissionAttempts.id })
		.from(submissionAttempts)
		.where(
			and(
				eq(submissionAttempts.submissionId, submissionId),
				isNull(submissionAttempts.finishedAt),
			),
		)
		.limit(1);
	return running !== undefined;
}
