// The store step of a run: origins, postings and jobs. See "A search run",
// "Data model" and "How repeats are handled" in docs/designs/exporter-v1.md.

import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { derive } from "./derive.ts";
import { mergeJobsOf } from "./merge.ts";
import { Posting } from "./shape.ts";
import { jobs, postingOrigins, rawPostings } from "./tables.ts";

/** What `storeRecords` needs from a plugin. A plugin from `@exporter/sources` fits. */
export type StorePlugin = {
	/** `source.provider`. */
	name: string;
	source: string;
	/**
	 * Top-level payload fields that change on every download, such as a
	 * timestamp or a signed link. Left out of the content hash so an
	 * unchanged posting adds no origin row.
	 */
	volatileFields?: readonly string[];
	normalize(raw: unknown): unknown;
};

export type StoreInput = {
	plugin: StorePlugin;
	/** The run that received the records. */
	runId: number;
	records: Iterable<unknown> | AsyncIterable<unknown>;
	/** The fetch time: `fetched_at`, and first and last seen. Defaults to now. */
	now?: Date;
	/**
	 * Counts to continue from, when a run resumes after an interruption.
	 * Default: zeros.
	 */
	start?: StoreResult;
	/** Called after each record with the counts so far (read, do not keep). */
	onRecord?: (soFar: Readonly<StoreResult>) => void;
};

export type StoreResult = {
	/** Records read. */
	fetched: number;
	/** Records that did not normalise to a valid posting. Kept as origin rows. */
	invalid: number;
	/** Valid records written to `raw_postings`, new or not. */
	stored: number;
	/** Postings (and so jobs) created by this call. */
	newPostings: number;
	/** Origin rows added: payloads not seen before from this plugin. */
	newOrigins: number;
	/** Every posting a valid record mapped to, each once, for linking. */
	postingIds: number[];
};

type Transaction = Parameters<
	Parameters<PostgresJsDatabase["transaction"]>[0]
>[0];

/**
 * Normalises each record with the plugin, upserts its posting on (source,
 * source posting ID) and keeps the payload as an origin row. A new posting
 * gets a new job. A record that does not normalise is kept as an origin row
 * with no posting and counted invalid; it does not stop the others.
 *
 * Safe to repeat: the same records again add no rows and only move
 * `last_seen_at` (an unchanged payload has the same content hash, so no
 * origin row is added). Each record is written in its own transaction.
 */
export async function storeRecords(
	db: PostgresJsDatabase,
	input: StoreInput,
): Promise<StoreResult> {
	const { plugin, runId } = input;
	const now = input.now ?? new Date();
	const result: StoreResult = input.start
		? { ...input.start, postingIds: [...input.start.postingIds] }
		: {
				fetched: 0,
				invalid: 0,
				stored: 0,
				newPostings: 0,
				newOrigins: 0,
				postingIds: [],
			};
	const seen = new Set<number>(result.postingIds);

	for await (const received of input.records) {
		result.fetched += 1;
		// Postgres refuses U+0000 and lone surrogates in text and jsonb.
		const raw = storableText(received);
		const posting = normalize(plugin, raw);
		const hash = contentHash(raw, plugin.volatileFields);
		const origin = {
			plugin: plugin.name,
			sourcePostingId: posting?.sourcePostingId ?? null,
			contentHash: hash,
			runId,
			payload: raw ?? null,
			fetchedAt: now,
		};

		let written: {
			postingId: number | null;
			created: boolean;
			newOrigin: boolean;
		};
		try {
			written = await db.transaction(async (tx) => {
				let postingId: number | null = null;
				let created = false;
				if (posting) {
					const upserted = await upsertPosting(tx, posting, now);
					postingId = upserted.id;
					created = upserted.created;
				}
				const inserted = await tx
					.insert(postingOrigins)
					.values({ ...origin, postingId })
					.onConflictDoNothing()
					.returning({ id: postingOrigins.id });
				return { postingId, created, newOrigin: inserted.length > 0 };
			});
		} catch (error) {
			// One record the database refuses must not fail the run: keep the
			// payload as an origin with no posting, if even that can be stored,
			// and count the record invalid.
			console.warn(
				JSON.stringify({
					event: "postings.store_record_failed",
					plugin: plugin.name,
					runId,
					sourcePostingId: posting?.sourcePostingId ?? null,
					error: error instanceof Error ? error.message : String(error),
				}),
			);
			let newOrigin = false;
			try {
				const inserted = await db
					.insert(postingOrigins)
					.values({ ...origin, sourcePostingId: null, postingId: null })
					.onConflictDoNothing()
					.returning({ id: postingOrigins.id });
				newOrigin = inserted.length > 0;
			} catch {
				// Not even the origin fits; the count below is all that is kept.
			}
			written = { postingId: null, created: false, newOrigin };
		}

		if (written.newOrigin) result.newOrigins += 1;
		if (written.created) result.newPostings += 1;
		if (written.postingId === null) {
			result.invalid += 1;
		} else {
			result.stored += 1;
			if (!seen.has(written.postingId)) {
				seen.add(written.postingId);
				result.postingIds.push(written.postingId);
			}
		}
		input.onRecord?.(result);
	}
	// Exact-link repeats (D34, D51): a posting that is or points at a stored
	// Greenhouse, Lever or Ashby job joins that job. Never fails the step.
	await mergeJobsOf(db, result.postingIds);
	return result;
}

/** The plugin's posting, or null when `normalize` throws or the shape is wrong. */
function normalize(plugin: StorePlugin, raw: unknown): Posting | null {
	let candidate: unknown;
	try {
		candidate = plugin.normalize(raw);
	} catch {
		return null;
	}
	const parsed = Posting.safeParse(candidate);
	if (!parsed.success || parsed.data.source !== plugin.source) return null;
	const posting = storableText(parsed.data);
	// Pay is stored as a Postgres integer. A larger amount is a parsing
	// mistake, not a salary: drop it rather than lose the posting.
	if (!fitsInt(posting.payMin) || !fitsInt(posting.payMax)) {
		posting.payMin = null;
		posting.payMax = null;
	}
	return posting;
}

const INT4_MAX = 2_147_483_647;

function fitsInt(amount: number | null): boolean {
	return amount === null || amount <= INT4_MAX;
}

/**
 * The value with every string and object key made storable by Postgres:
 * U+0000 removed and lone UTF-16 surrogates replaced (jsonb refuses both).
 */
function storableText<T>(value: T): T {
	if (typeof value === "string") {
		return value.replaceAll("\u0000", "").toWellFormed() as T;
	}
	if (Array.isArray(value)) return value.map(storableText) as T;
	if (isPlainObject(value)) {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [
				storableText(key),
				storableText(item),
			]),
		) as T;
	}
	return value;
}

/**
 * Updates the posting if it exists (an expired one included: it is made live
 * again); otherwise creates a job and the posting.
 * If another writer creates the same posting in between, the new job is
 * removed and the existing posting updated.
 */
async function upsertPosting(
	tx: Transaction,
	posting: Posting,
	now: Date,
): Promise<{ id: number; created: boolean }> {
	const { source, sourcePostingId, ...fields } = posting;
	const derived = derive(posting);
	const key = and(
		eq(rawPostings.source, source),
		eq(rawPostings.sourcePostingId, sourcePostingId),
	);
	const update = () =>
		tx
			.update(rawPostings)
			// A row that expired (retention.ts) comes back live: fields refreshed,
			// `expired_at` cleared, same ID, not counted new.
			.set({ ...fields, ...derived, lastSeenAt: now, expiredAt: null })
			.where(key)
			.returning({ id: rawPostings.id });

	const [existing] = await update();
	if (existing) return { id: existing.id, created: false };

	const [job] = await tx
		.insert(jobs)
		.values({ createdAt: now })
		.returning({ id: jobs.id });
	if (!job) throw new Error("inserting a job returned no row");
	const [created] = await tx
		.insert(rawPostings)
		.values({
			...posting,
			...derived,
			jobId: job.id,
			firstSeenAt: now,
			lastSeenAt: now,
		})
		.onConflictDoNothing()
		.returning({ id: rawPostings.id });
	if (created) return { id: created.id, created: true };

	await tx.delete(jobs).where(eq(jobs.id, job.id));
	const [raced] = await update();
	if (!raced) throw new Error("posting vanished during upsert");
	return { id: raced.id, created: false };
}

/**
 * SHA-256 over the payload as JSON with object keys sorted, leaving out the
 * top-level `volatileFields`. Key order and volatile fields do not change it.
 */
export function contentHash(
	payload: unknown,
	volatileFields: readonly string[] = [],
): string {
	let hashed = payload;
	if (isPlainObject(payload) && volatileFields.length > 0) {
		const drop = new Set(volatileFields);
		hashed = Object.fromEntries(
			Object.entries(payload).filter(([key]) => !drop.has(key)),
		);
	}
	return createHash("sha256").update(stableJson(hashed)).digest("hex");
}

function stableJson(value: unknown): string {
	if (Array.isArray(value)) {
		return `[${value.map((item) => stableJson(item ?? null)).join(",")}]`;
	}
	if (isPlainObject(value)) {
		const entries = Object.entries(value)
			.filter(([, item]) => item !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`);
		return `{${entries.join(",")}}`;
	}
	return JSON.stringify(value ?? null);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		!(value instanceof Date)
	);
}
