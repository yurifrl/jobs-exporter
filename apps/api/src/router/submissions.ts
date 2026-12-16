import { readEvidence } from "@exporter/apply/evidence";
import {
	companyNameKey,
	EmptyCompanyNameError,
	findCompanyByKey,
	getCompany,
	getPerson,
} from "@exporter/companies";
import {
	AI_CALLERS,
	type Field,
	type FieldInput,
	type Skipped,
	type StageRow,
	type StartedBy,
	type Submission,
	type SubmissionAttempt,
	type SubmissionSummary,
} from "@exporter/contract";
import {
	renderText as renderCvText,
	snapshotSendable,
	snapshotVersion,
	toCv,
	versionOfRevision,
} from "@exporter/cv";
import { FormReadError, type Http, labelKey, readForm } from "@exporter/forms";
import { findByLink, postings, rawPostings } from "@exporter/postings";
import {
	copyValue,
	getEntryByKey,
	listEntries,
	suggestFor,
	valueText,
} from "@exporter/profile";
import { isLinkedInHost, isNonPublicPageHost } from "@exporter/sources";
import {
	addStage,
	createAttempt,
	createSubmission,
	deleteField,
	deleteStage,
	deleteSubmission,
	FieldInputError,
	finishAttempt,
	getAttempt,
	getSubmission,
	hasRunningAttempt,
	listAttempts,
	listSubmissions,
	type Origin,
	readPipelineRows,
	renderLetterHtml,
	renderText,
	requestApproval,
	StageDateError,
	type StoredAttempt,
	type StoredField,
	type StoredStage,
	type StoredSubmission,
	type SubmissionSummary as StoredSummary,
	setFields,
	summarise,
	updateSubmission,
	valuesFingerprint,
} from "@exporter/submissions";
import { ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { ApplySettings, FormSettings } from "../config.ts";
import { type StartApplyRun, StartFailed } from "../temporal.ts";
import { os } from "./base.ts";

export type SubmissionsDeps = {
	db: PostgresJsDatabase;
	now: () => Date;
	/** The app's time zone, which decides what "today" is for a stage date. */
	timeZone: string;
	/** Firecrawl's address and the HTTP the form readers use (SM4). */
	forms: { settings: FormSettings; http: Http };
	/** The submit driver, the evidence folder and the page's address (SM4). */
	apply: ApplySettings;
	/** Starts the apply-run workflow of a recorded attempt (SM4). */
	startApplyRun: StartApplyRun;
};

/** Who wrote a value: everyone but the page and the CLI is AI (an agent too). */
function originOf(startedBy: StartedBy): Origin {
	return startedBy === "page" || startedBy === "cli" ? "user" : "ai";
}

function notFound(what: string, id: number): ORPCError<"NOT_FOUND", unknown> {
	return new ORPCError("NOT_FOUND", { message: `No ${what} with ID ${id}` });
}

function toField(field: StoredField): Field {
	return { ...field, updatedAt: field.updatedAt.toISOString() };
}

export function toStageRow(row: StoredStage): StageRow {
	return { ...row, enteredAt: row.enteredAt.toISOString() };
}

function toSummary(row: StoredSummary): SubmissionSummary {
	return {
		id: row.id,
		postingId: row.postingId,
		companyId: row.companyId,
		title: row.title,
		companyName: row.companyName,
		formUrl: row.formUrl,
		currentStage: row.currentStage,
		stageEnteredAt: row.stageEnteredAt.toISOString(),
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

function toAttempt(row: StoredAttempt): SubmissionAttempt {
	return {
		id: row.id,
		submissionId: row.submissionId,
		kind: row.kind,
		driver: row.driver,
		outcome: row.outcome,
		reason: row.reason,
		finalUrl: row.finalUrl,
		pageText: row.pageText,
		hasBefore: row.beforePath !== null,
		hasAfter: row.afterPath !== null,
		fingerprint: row.fingerprint,
		workflowId: row.workflowId,
		startedAt: row.startedAt.toISOString(),
		finishedAt: row.finishedAt?.toISOString() ?? null,
	};
}

/** Whether a form link is on LinkedIn (or a LinkedIn short link). */
function onLinkedIn(link: string): boolean {
	try {
		return isLinkedInHost(new URL(link).hostname);
	} catch {
		return false;
	}
}

/** Whether a form link is an address, localhost or a name with no dot: not a page to open. */
function notPublic(link: string): boolean {
	try {
		return isNonPublicPageHost(new URL(link).hostname);
	} catch {
		return false;
	}
}

function toSubmission(
	row: StoredSubmission,
	company: { id: number; name: string } | null,
	cvVersion: { id: number; name: string } | null,
	canSubmit: Submission["canSubmit"],
): Submission {
	return {
		id: row.id,
		postingId: row.postingId,
		companyId: row.companyId,
		title: row.title,
		companyName: row.companyName,
		formUrl: row.formUrl,
		applyAction: row.applyAction,
		fingerprint: valuesFingerprint(row),
		canSubmit,
		cvText: row.cvText,
		cvRevisionId: row.cvRevisionId,
		cvVersionName: cvVersion?.name ?? null,
		cvVersionId: cvVersion?.id ?? null,
		coverLetter: row.coverLetter,
		coverLetterUpdatedAt: row.coverLetterUpdatedAt?.toISOString() ?? null,
		note: row.note,
		company,
		currentStage: row.currentStage,
		fields: row.fields.map(toField),
		stages: row.stages.map(toStageRow),
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

/** A form link is stored only when it is an `http` or `https` address. */
function formLink(...candidates: (string | null)[]): string | undefined {
	return (
		candidates.find((c) => c !== null && /^https?:\/\//i.test(c)) ?? undefined
	);
}

const lower = (text: string) => text.trim().toLowerCase();

/** A `fromProfile` item that cannot be filled: the field, and why. */
type Unfilled = { item: FieldInput; reason: string };

export function submissionsRouter({
	db,
	now,
	timeZone,
	forms,
	apply,
	startApplyRun,
}: SubmissionsDeps) {
	/**
	 * Why the submission cannot be sent through the app now, or null when it
	 * can. The first reason that holds, in the order a person would fix them.
	 */
	async function whyNotSubmit(row: StoredSubmission): Promise<string | null> {
		if (apply.submitDriver === "off") {
			return "Sending through the app is turned off (SUBMIT_DRIVER). Use the copy-and-paste page (Copy all).";
		}
		if (row.formUrl === null) return "The submission has no form link.";
		if (onLinkedIn(row.formUrl)) {
			return "LinkedIn links are applied by hand: open the page yourself and use Copy all. The app never opens LinkedIn.";
		}
		if (notPublic(row.formUrl)) {
			return "The form link is not a public address (an IP address, localhost or a name with no dot), so the app does not open it. Use the copy-and-paste page (Copy all).";
		}
		if (row.applyAction === "submitted") return "It is already submitted.";
		const cv = await whyNotSendCv(row);
		if (cv !== null) return cv;
		if (await hasRunningAttempt(db, row.id)) return "An attempt is running.";
		return null;
	}

	/**
	 * Why the attached CV cannot be sent, or null (S67): attaching is free, but
	 * a snapshot taken while Claude's changes waited for the user is sent only once
	 * they reviewed the CV and it still renders the same. Any other snapshot is
	 * sent as it is (S60). The copy-and-paste page is not sending and is not
	 * gated.
	 */
	async function whyNotSendCv(row: StoredSubmission): Promise<string | null> {
		if (row.cvRevisionId === null) return null;
		const check = await snapshotSendable(db, row.cvRevisionId);
		if (check.ok) return null;
		if (check.reason === "deleted") {
			return "The attached CV was taken before the user reviewed it, and the CV was deleted: attach a CV again before it can be sent.";
		}
		if (check.reason === "waiting") {
			return `Claude changed CV "${check.name}" and the user has not approved it: they review it on the CV page (#cv/${check.versionId}) before it can be sent.`;
		}
		return `CV "${check.name}" changed since it was attached (#cv/${check.versionId}): attach it again (Update snapshot) before it can be sent.`;
	}

	/** The submission as the contract shows it, with its company's name. */
	/**
	 * The stored posting a form link names, for a submission with none: only
	 * when exactly one unexpired row is the same ATS job (`matchedBy: "ats"`),
	 * never a looser match and never for a LinkedIn address. The `submissions`
	 * and `postings` packages stay apart; this is where they meet.
	 */
	async function postingOfLink(formUrl: string | null | undefined) {
		if (!formUrl || !URL.canParse(formUrl)) return undefined;
		if (isLinkedInHost(new URL(formUrl).hostname)) return undefined;
		const ats = (await findByLink(db, formUrl)).filter(
			(match) => match.matchedBy === "ats",
		);
		const [only] = ats;
		return ats.length === 1 && only && !only.expired ? only.id : undefined;
	}

	async function present(id: number): Promise<Submission> {
		const stored = await getSubmission(db, id);
		if (!stored) throw notFound("submission", id);
		const company =
			stored.companyId === null ? null : await getCompany(db, stored.companyId);
		const cvVersion =
			stored.cvRevisionId === null
				? null
				: await versionOfRevision(db, stored.cvRevisionId);
		const reason = await whyNotSubmit(stored);
		return toSubmission(
			stored,
			company ? { id: company.id, name: company.name } : null,
			cvVersion ? { id: cvVersion.versionId, name: cvVersion.name } : null,
			{ allowed: reason === null, reason },
		);
	}

	/**
	 * Turns each `fromProfile` item into a plain one: the entry's value, its key
	 * as `profileKey` and `profile: <key>` as the note. An item that cannot be
	 * filled loses `fromProfile` and is listed in `unfilled`. The `submissions`
	 * package never sees the profile.
	 */
	async function resolveProfile(
		submissionId: number,
		items: readonly FieldInput[],
	): Promise<{ items: FieldInput[]; unfilled: Unfilled[] }> {
		if (!items.some((item) => item.fromProfile !== undefined)) {
			return { items: [...items], unfilled: [] };
		}
		const stored = await getSubmission(db, submissionId);
		if (!stored) throw notFound("submission", submissionId);

		const unfilled: Unfilled[] = [];
		const resolved: FieldInput[] = [];
		for (const [index, item] of items.entries()) {
			const { fromProfile: key, ...rest } = item;
			if (key === undefined) {
				resolved.push(item);
				continue;
			}
			const name = item.label ? `Field "${item.label}"` : `Item ${index + 1}`;
			if (item.value !== undefined) {
				throw new ORPCError("BAD_REQUEST", {
					message: `${name}: send either value or fromProfile, not both`,
				});
			}
			if (item.profileKey !== undefined) {
				throw new ORPCError("BAD_REQUEST", {
					message: `${name}: send either profileKey or fromProfile, not both`,
				});
			}

			// The field the item names, as `setFields` finds it, or the new one.
			const label = item.label === undefined ? undefined : lower(item.label);
			const matches = stored.fields.filter((field) =>
				item.id !== undefined
					? field.id === item.id
					: label !== undefined && lower(field.label) === label,
			);
			const target = matches.length === 1 ? matches[0] : undefined;
			const type = target?.type ?? item.type;
			if (type === undefined) {
				throw new ORPCError("BAD_REQUEST", {
					message: `${name}: a type is required to fill a new field from the profile`,
				});
			}
			const options = target?.options ?? item.options ?? [];

			const entry = await getEntryByKey(db, key);
			let reason: string | undefined;
			if (!entry) reason = `no profile entry with key ${key}`;
			else if (entry.reviewedAt === null) {
				reason = `profile entry ${key} is not reviewed`;
			} else {
				const copy = copyValue({ type, options }, entry);
				if (copy.ok) {
					resolved.push({
						...rest,
						value: copy.value,
						profileKey: key,
						originNote: item.originNote ?? `profile: ${key}`,
					});
					continue;
				}
				reason = copy.reason;
			}
			resolved.push(rest);
			unfilled.push({ item: rest, reason });
		}
		return { items: resolved, unfilled };
	}

	/** The attempt of `preview` and `submit`: checks, records, starts the workflow. */
	async function startAttempt(
		id: number,
		fingerprint: string,
		kind: "preview" | "submit",
	): Promise<SubmissionAttempt> {
		const name = `submissions.${kind}`;
		const stored = await getSubmission(db, id);
		if (!stored) throw notFound("submission", id);
		if (apply.submitDriver === "off") {
			throw new ORPCError("PRECONDITION_FAILED", {
				message: `Refused "${name}": sending through the app is turned off (SUBMIT_DRIVER)`,
				data: { reason: "driver_off" },
			});
		}
		if (stored.formUrl === null) {
			throw new ORPCError("PRECONDITION_FAILED", {
				message: `Refused "${name}": the submission has no form link`,
				data: { reason: "no_form_link" },
			});
		}
		if (onLinkedIn(stored.formUrl)) {
			throw new ORPCError("PRECONDITION_FAILED", {
				message: `Refused "${name}": LinkedIn is applied by hand; the app never opens it`,
				data: { reason: "linkedin" },
			});
		}
		if (notPublic(stored.formUrl)) {
			throw new ORPCError("PRECONDITION_FAILED", {
				message: `Refused "${name}": the form link is not a public address, so the app does not open it`,
				data: { reason: "not_public" },
			});
		}
		// A submitted one is refused below as submitted.
		const cv =
			stored.applyAction === "submitted" ? null : await whyNotSendCv(stored);
		if (cv !== null) {
			throw new ORPCError("PRECONDITION_FAILED", {
				message: `Refused "${name}": ${cv}`,
				data: { reason: "cv_not_ready" },
			});
		}
		const created = await createAttempt(db, {
			submissionId: id,
			kind,
			driver: apply.submitDriver,
			fingerprint,
			now: now(),
		});
		if (!created.ok) {
			if (created.reason === "missing") throw notFound("submission", id);
			throw new ORPCError("CONFLICT", {
				message: `Refused "${name}": ${
					created.reason === "changed"
						? "the values changed since you reviewed them"
						: created.reason === "submitted"
							? "the submission is already submitted"
							: "an attempt is already running"
				}`,
				data: { reason: created.reason },
			});
		}
		const { attempt } = created;
		try {
			await startApplyRun({
				workflowId: attempt.workflowId,
				attemptId: attempt.id,
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			// The workflow did not start, so nothing was sent.
			await finishAttempt(
				db,
				attempt.id,
				{
					outcome: "failed",
					reason: `The run did not start: ${message}`,
				},
				now(),
			);
			throw new ORPCError("SERVICE_UNAVAILABLE", {
				message: `Refused "${name}": workflow_not_started: ${message}`,
				data: {
					reason: "workflow_not_started",
					...(error instanceof StartFailed ? { sent: error.sent } : {}),
				},
			});
		}
		return toAttempt(attempt);
	}

	return {
		create: os.submissions.create.handler(async ({ input, context }) => {
			let { title, companyName, formUrl } = input;
			if (input.postingId !== undefined) {
				const [posting] = await db
					.select({
						title: postings.title,
						company: postings.company,
						url: postings.url,
						applyUrl: postings.applyUrl,
					})
					.from(postings)
					.where(eq(postings.id, input.postingId));
				if (!posting) throw notFound("posting", input.postingId);
				title ??= posting.title;
				companyName ??= posting.company;
				formUrl ??= formLink(posting.applyUrl, posting.url);
			} else if (title === undefined || companyName === undefined) {
				throw new ORPCError("BAD_REQUEST", {
					message:
						"title and companyName are required when there is no postingId",
				});
			}

			// The company record is linked when its key matches. A name with no
			// key (only punctuation) links nothing and is not an error.
			let companyId: number | null = null;
			try {
				const company = await findCompanyByKey(db, companyNameKey(companyName));
				companyId = company?.id ?? null;
			} catch (error) {
				if (!(error instanceof EmptyCompanyNameError)) throw error;
			}

			const linked =
				input.postingId === undefined
					? await postingOfLink(formUrl)
					: undefined;
			const id = await createSubmission(
				db,
				{
					postingId: input.postingId ?? linked,
					companyId,
					title,
					companyName,
					formUrl,
					cvText: input.cvText,
					note: input.note,
					setBy: originOf(context.startedBy),
				},
				now(),
			);
			return { ...(await present(id)), postingLinked: linked !== undefined };
		}),

		get: os.submissions.get.handler(({ input }) => present(input.id)),

		list: os.submissions.list.handler(async ({ input }) => {
			const { submissions, total } = await listSubmissions(db, input);
			return {
				submissions: submissions.map(toSummary),
				page: input.page,
				limit: input.limit,
				total,
			};
		}),

		update: os.submissions.update.handler(async ({ input }) => {
			const { id, ...changes } = input;
			if (typeof changes.companyId === "number") {
				if (!(await getCompany(db, changes.companyId))) {
					throw notFound("company", changes.companyId);
				}
			}
			// Any stored posting, matched by a filter or not (L17); not an
			// expired one, whose description is gone. Pointing at it is what keeps
			// it from expiring (`notInASubmission`, retention.ts).
			if (typeof changes.postingId === "number") {
				const [posting] = await db
					.select({ expiredAt: rawPostings.expiredAt })
					.from(rawPostings)
					.where(eq(rawPostings.id, changes.postingId));
				if (!posting) throw notFound("posting", changes.postingId);
				if (posting.expiredAt !== null) {
					throw new ORPCError("BAD_REQUEST", {
						message: `Posting ${changes.postingId} expired: its description is gone, so it is not linked`,
					});
				}
			}
			// A new form link on a submission with no posting looks for its posting.
			let linked: number | undefined;
			if (
				typeof changes.formUrl === "string" &&
				changes.postingId === undefined
			) {
				const current = await getSubmission(db, id);
				if (current && current.postingId === null) {
					linked = await postingOfLink(changes.formUrl);
				}
			}
			const updated = await updateSubmission(
				db,
				id,
				linked === undefined ? changes : { ...changes, postingId: linked },
				now(),
			);
			if (!updated) throw notFound("submission", id);
			return { ...(await present(id)), postingLinked: linked !== undefined };
		}),

		delete: os.submissions.delete.handler(async ({ input }) => {
			if (!(await deleteSubmission(db, input.id))) {
				throw notFound("submission", input.id);
			}
			return {};
		}),

		setFields: os.submissions.setFields.handler(async ({ input, context }) => {
			const { startedBy } = context;
			try {
				const { items, unfilled } = await resolveProfile(
					input.id,
					input.fields,
				);
				const result = await setFields(db, {
					submissionId: input.id,
					items,
					origin: originOf(startedBy),
					// Chat, MCP and agents are held to S40; they only narrow what is
					// allowed, so the API takes the claim "agent" from a request.
					protectUserValues: AI_CALLERS.includes(startedBy),
					now: now(),
				});
				if (!result) throw notFound("submission", input.id);
				// A field that could not be filled is skipped, with the reason.
				const notFilled = unfilled.flatMap(({ item, reason }): Skipped[] => {
					const label =
						item.label === undefined ? undefined : lower(item.label);
					const field = result.fields.find((f) =>
						item.id !== undefined ? f.id === item.id : lower(f.label) === label,
					);
					return field ? [{ id: field.id, label: field.label, reason }] : [];
				});
				return {
					fields: result.fields.map(toField),
					skipped: [...result.skipped, ...notFilled],
				};
			} catch (error) {
				if (error instanceof FieldInputError) {
					throw new ORPCError("BAD_REQUEST", { message: error.message });
				}
				throw error;
			}
		}),

		deleteField: os.submissions.deleteField.handler(async ({ input }) => {
			if (!(await deleteField(db, input.id, input.fieldId, now()))) {
				throw notFound(`field of submission ${input.id}`, input.fieldId);
			}
			return {};
		}),

		addStage: os.submissions.addStage.handler(async ({ input, context }) => {
			if (
				input.personId !== undefined &&
				!(await getPerson(db, input.personId))
			) {
				throw notFound("person", input.personId);
			}
			try {
				const added = await addStage(db, {
					submissionId: input.id,
					stage: input.stage,
					date: input.date,
					outcome: input.outcome,
					note: input.note,
					personId: input.personId,
					setBy: originOf(context.startedBy),
					now: now(),
					timeZone,
				});
				if (!added) throw notFound("submission", input.id);
			} catch (error) {
				if (error instanceof StageDateError) {
					throw new ORPCError("BAD_REQUEST", { message: error.message });
				}
				throw error;
			}
			return present(input.id);
		}),

		deleteStage: os.submissions.deleteStage.handler(async ({ input }) => {
			const result = await deleteStage(db, input.id, input.stageId, now());
			if (result === "missing") {
				throw notFound(`stage row of submission ${input.id}`, input.stageId);
			}
			if (result === "last") {
				throw new ORPCError("CONFLICT", {
					message: `Stage row ${input.stageId} is the last of submission ${input.id}; a submission keeps at least one`,
				});
			}
			return {};
		}),

		text: os.submissions.text.handler(async ({ input }) => {
			const stored = await getSubmission(db, input.id);
			if (!stored) throw notFound("submission", input.id);
			return { text: renderText(stored) };
		}),

		attachCv: os.submissions.attachCv.handler(async ({ input }) => {
			if (input.versionId === null) {
				// Detaching leaves the text.
				const updated = await updateSubmission(
					db,
					input.id,
					{ cvRevisionId: null },
					now(),
				);
				if (!updated) throw notFound("submission", input.id);
				return present(input.id);
			}
			const { versionId } = input;
			await db.transaction(async (tx) => {
				if (!(await getSubmission(tx, input.id))) {
					throw notFound("submission", input.id);
				}
				// A snapshot keeps what the user attached, whatever happens to the items.
				// A CV that waits for their approval is attached as it renders today;
				// the approval gates sending (S67, `whyNotSendCv`).
				const snapshot = await snapshotVersion(tx, versionId, now());
				if (!snapshot) throw notFound("CV", versionId);
				await updateSubmission(
					tx,
					input.id,
					{
						cvRevisionId: snapshot.revisionId,
						cvText: renderCvText(toCv(snapshot.version)),
					},
					now(),
				);
			});
			return present(input.id);
		}),

		setCoverLetter: os.submissions.setCoverLetter.handler(async ({ input }) => {
			const updated = await updateSubmission(
				db,
				input.id,
				{ coverLetter: input.text },
				now(),
			);
			if (!updated) throw notFound("submission", input.id);
			return present(input.id);
		}),

		deleteCoverLetter: os.submissions.deleteCoverLetter.handler(
			async ({ input }) => {
				// A submission without a letter is returned as it is.
				const updated = await updateSubmission(
					db,
					input.id,
					{ coverLetter: null },
					now(),
				);
				if (!updated) throw notFound("submission", input.id);
				return present(input.id);
			},
		),

		coverLetterHtml: os.submissions.coverLetterHtml.handler(
			async ({ input }) => {
				if (!(await getSubmission(db, input.id))) {
					throw notFound("submission", input.id);
				}
				return { html: renderLetterHtml(input.text) };
			},
		),

		pipeline: os.submissions.pipeline.handler(async () => {
			const rows = await readPipelineRows(db);
			// The CV version names come from `cv`, one lookup for each revision.
			const versions = new Map<number, { id: number; name: string }>();
			for (const revisionId of new Set(rows.map((row) => row.cvRevisionId))) {
				if (revisionId === null) continue;
				const version = await versionOfRevision(db, revisionId);
				if (version) {
					versions.set(revisionId, {
						id: version.versionId,
						name: version.name,
					});
				}
			}
			return summarise(rows, versions, now());
		}),

		readForm: os.submissions.readForm.handler(async ({ input }) => {
			const stored = await getSubmission(db, input.id);
			if (!stored) throw notFound("submission", input.id);
			const link = input.url ?? stored.formUrl;
			if (link === null) {
				throw new ORPCError("BAD_REQUEST", {
					message: `Submission ${input.id} has no form link; give a url`,
				});
			}
			let url: URL;
			try {
				url = new URL(link);
			} catch {
				throw new ORPCError("BAD_REQUEST", {
					message: `"${link}" is not an address`,
				});
			}
			const { firecrawlUrl, firecrawlToken } = forms.settings;
			try {
				const read = await readForm(url, {
					http: forms.http,
					firecrawl:
						firecrawlUrl === null
							? null
							: { url: firecrawlUrl, token: firecrawlToken },
				});
				const have = new Set(stored.fields.map((f) => labelKey(f.label)));
				return {
					url: link,
					...read,
					fields: read.fields.map((field) => ({
						...field,
						exists: have.has(labelKey(field.label)),
					})),
				};
			} catch (error) {
				if (error instanceof FormReadError && error.kind === "not_configured") {
					throw new ORPCError("PRECONDITION_FAILED", {
						message: `${error.message} (FIRECRAWL_URL). Add the fields by hand or paste them to the AI`,
					});
				}
				// Firecrawl or Greenhouse did not answer as expected, or the access
				// rule refused the address.
				throw new ORPCError("BAD_GATEWAY", {
					message: `Reading the form failed: ${error instanceof Error ? error.message : String(error)}`,
				});
			}
		}),

		requestApproval: os.submissions.requestApproval.handler(
			async ({ input }) => {
				const stored = await getSubmission(db, input.id);
				if (!stored) throw notFound("submission", input.id);
				const refusal = await whyNotSubmit(stored);
				// A running attempt or a submitted one is the same answer here.
				if (refusal !== null) {
					throw new ORPCError("PRECONDITION_FAILED", {
						message: `Refused "submissions.requestApproval": ${refusal}`,
						data: { reason: "cannot_submit" },
					});
				}
				const result = await requestApproval(db, input.id, now());
				if (!result.ok) {
					throw result.reason === "missing"
						? notFound("submission", input.id)
						: new ORPCError("CONFLICT", {
								message: `Refused "submissions.requestApproval": the submission is ${result.reason === "submitted" ? "already submitted" : "being submitted"}`,
							});
				}
				return {
					submission: await present(input.id),
					link: `${apply.appUrl}/#submission/${input.id}/apply`,
				};
			},
		),

		preview: os.submissions.preview.handler(async ({ input }) =>
			startAttempt(input.id, input.fingerprint, "preview"),
		),

		submit: os.submissions.submit.handler(async ({ input }) =>
			startAttempt(input.id, input.fingerprint, "submit"),
		),

		listAttempts: os.submissions.listAttempts.handler(async ({ input }) => {
			if (!(await getSubmission(db, input.id))) {
				throw notFound("submission", input.id);
			}
			return {
				attempts: (await listAttempts(db, input.id)).map(toAttempt),
			};
		}),

		attemptImage: os.submissions.attemptImage.handler(async ({ input }) => {
			const attempt = await getAttempt(db, input.attemptId);
			if (!attempt || attempt.submissionId !== input.id) {
				throw notFound(`attempt of submission ${input.id}`, input.attemptId);
			}
			const file =
				input.which === "before" ? attempt.beforePath : attempt.afterPath;
			const bytes =
				file === null ? null : await readEvidence(apply.evidenceDir, file);
			if (bytes === null) {
				throw new ORPCError("NOT_FOUND", {
					message: `Attempt ${attempt.id} has no "${input.which}" screenshot`,
				});
			}
			return {
				mime: "image/png" as const,
				base64: Buffer.from(bytes).toString("base64"),
			};
		}),

		suggestions: os.submissions.suggestions.handler(async ({ input }) => {
			const stored = await getSubmission(db, input.id);
			if (!stored) throw notFound("submission", input.id);
			const entries = await listEntries(db, { reviewed: true });
			return {
				suggestions: suggestFor(stored.fields, entries).flatMap(
					({ fieldId, entry, matchedBy }) => {
						const field = stored.fields.find((f) => f.id === fieldId);
						const text = valueText(entry.type, entry.value);
						if (!field || text === null) return [];
						return [
							{
								fieldId,
								fieldLabel: field.label,
								entryId: entry.id,
								entryKey: entry.key,
								entryLabel: entry.label,
								valueText: text,
								matchedBy,
							},
						];
					},
				),
			};
		}),
	};
}
