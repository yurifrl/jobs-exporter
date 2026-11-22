// Exact-link merging of jobs (D34, D51). See "How repeats are handled" in
// docs/designs/exporter-v1.md and identity rule 5 in .agents/plans/PLAN.md.
//
// A posting whose link (its page or its apply link) points at a Greenhouse,
// Lever or Ashby job is the same job as that ATS posting, and as any other
// posting that points at it. Their jobs are merged into the oldest one. Only
// the link's text is read: no redirect is followed and nothing is fetched.
//
// The same LinkedIn posting through two providers needs nothing here: both
// plugins give source `linkedin` and the LinkedIn job ID, so the upsert on
// (source, source posting ID) keeps one posting with an origin row each.

import { and, eq, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { jobs, rawPostings } from "./tables.ts";

export const ATS_SYSTEMS = ["greenhouse", "lever", "ashby"] as const;
export type AtsSystem = (typeof ATS_SYSTEMS)[number];

/** One ATS job a link points at. The ID alone is unique within a system. */
export type AtsJob = {
	system: AtsSystem;
	/** The company's board name; null when the link does not show it (`gh_jid`). */
	slug: string | null;
	/** Greenhouse: digits. Lever and Ashby: a lowercase UUID. */
	id: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIGITS = /^\d{3,}$/;

function hostIs(host: string, domain: string): boolean {
	return host === domain || host.endsWith(`.${domain}`);
}

/** The ATS job a URL points at directly, without looking inside parameters. */
function directAtsJob(url: URL): AtsJob | null {
	const host = url.hostname.toLowerCase();
	const parts = url.pathname.split("/").filter((p) => p !== "");
	const params = url.searchParams;

	if (hostIs(host, "greenhouse.io")) {
		// boards-api.greenhouse.io/v1/boards/<slug>/jobs/<id>
		if (parts[0] === "v1" && parts[1] === "boards" && parts[3] === "jobs") {
			const id = parts[4];
			if (parts[2] && id && DIGITS.test(id)) {
				return { system: "greenhouse", slug: parts[2].toLowerCase(), id };
			}
		}
		// (job-)boards.greenhouse.io/embed/job_app?for=<slug>&token=<id>
		if (parts[0] === "embed") {
			const id = params.get("token");
			const slug = params.get("for");
			if (id && DIGITS.test(id)) {
				return { system: "greenhouse", slug: slug?.toLowerCase() || null, id };
			}
		}
		// (job-)boards.greenhouse.io/<slug>/jobs/<id>
		if (parts[1] === "jobs" && parts[0] && parts[2] && DIGITS.test(parts[2])) {
			return {
				system: "greenhouse",
				slug: parts[0].toLowerCase(),
				id: parts[2],
			};
		}
	}
	if (hostIs(host, "lever.co")) {
		// jobs.lever.co/<slug>/<uuid>[/apply], jobs.eu.lever.co the same
		if (parts[0] && parts[1] && UUID.test(parts[1])) {
			return {
				system: "lever",
				slug: parts[0].toLowerCase(),
				id: parts[1].toLowerCase(),
			};
		}
	}
	if (hostIs(host, "ashbyhq.com")) {
		// jobs.ashbyhq.com/<slug>/<uuid>[/application]
		if (parts[0] && parts[1] && UUID.test(parts[1])) {
			return {
				system: "ashby",
				slug: parts[0].toLowerCase(),
				id: parts[1].toLowerCase(),
			};
		}
	}
	// A company's own careers page embedding the board: ?gh_jid=<id>, ?ashby_jid=<uuid>.
	const ghJid = params.get("gh_jid");
	if (ghJid && DIGITS.test(ghJid)) {
		return { system: "greenhouse", slug: null, id: ghJid };
	}
	const ashbyJid = params.get("ashby_jid");
	if (ashbyJid && UUID.test(ashbyJid)) {
		return { system: "ashby", slug: null, id: ashbyJid.toLowerCase() };
	}
	return null;
}

/**
 * The ATS job a link points at, or null. Also looks one level into query
 * parameters that hold a whole URL (a tracking or "external apply" wrapper
 * such as `...?url=https%3A%2F%2Fboards.greenhouse.io%2F...`).
 */
export function atsJobOf(
	link: string | null | undefined,
	depth = 0,
): AtsJob | null {
	if (!link || !URL.canParse(link)) return null;
	const url = new URL(link);
	if (url.protocol !== "https:" && url.protocol !== "http:") return null;
	const direct = directAtsJob(url);
	if (direct !== null || depth > 0) return direct;
	for (const value of url.searchParams.values()) {
		if (/^https?:\/\//i.test(value)) {
			const inner = atsJobOf(value, depth + 1);
			if (inner !== null) return inner;
		}
	}
	return null;
}

/** The ATS job an ATS posting is, read from its own key (no link needed). */
function ownAtsJob(posting: PostingLinks): AtsJob | null {
	const system = ATS_SYSTEMS.find((s) => s === posting.source);
	if (system === undefined) return null;
	const fromUrl = atsJobOf(posting.url);
	if (system === "greenhouse") {
		// `<board token>:<job id>`, as the Greenhouse feed stores it.
		const match = /^(?:([^:]+):)?(\d+)$/.exec(posting.sourcePostingId);
		if (!match?.[2]) return fromUrl;
		return {
			system,
			slug: match[1]?.toLowerCase() ?? fromUrl?.slug ?? null,
			id: match[2],
		};
	}
	const id = posting.sourcePostingId.toLowerCase();
	if (!UUID.test(id)) return fromUrl;
	return { system, slug: fromUrl?.slug ?? null, id };
}

export type PostingLinks = {
	source: string;
	sourcePostingId: string;
	url: string;
	applyUrl: string | null;
};

/** Every ATS job a posting is or points at, each once. */
export function atsJobsOf(posting: PostingLinks): AtsJob[] {
	const found = [
		ownAtsJob(posting),
		atsJobOf(posting.url),
		atsJobOf(posting.applyUrl),
	];
	const unique = new Map<string, AtsJob>();
	for (const job of found) {
		if (job === null) continue;
		const key = `${job.system}:${job.id}`;
		const known = unique.get(key);
		if (!known || (known.slug === null && job.slug !== null))
			unique.set(key, job);
	}
	return [...unique.values()];
}

/**
 * The exact identity of PLAN.md rule 5: `ats:<system>:<slug>:<job id>`, with
 * `_` for a slug the link does not show. Null when the posting points at no
 * ATS job.
 */
export function atsIdentity(posting: PostingLinks): string | null {
	const [job] = atsJobsOf(posting);
	return job ? `ats:${job.system}:${job.slug ?? "_"}:${job.id}` : null;
}

const ATS_LINK =
	"(greenhouse\\.io|lever\\.co|ashbyhq\\.com|gh_jid=|ashby_jid=)";

/** A SQL test for "this posting may be or point at an ATS job". Narrows a batch. */
export const MAY_POINT_AT_ATS: SQL = sql`(${rawPostings.source} in ('greenhouse', 'lever', 'ashby')
	or ${rawPostings.url} ~* ${ATS_LINK} or ${rawPostings.applyUrl} ~* ${ATS_LINK})`;

/**
 * Postings from other sources whose links may point at an ATS job. Only they
 * can join two jobs: ATS postings never share a job ID among themselves.
 */
const POINTS_AT_ATS: SQL = sql`(${rawPostings.source} not in ('greenhouse', 'lever', 'ashby')
	and (${rawPostings.url} ~* ${ATS_LINK} or ${rawPostings.applyUrl} ~* ${ATS_LINK}))`;

/**
 * Expired rows (retention.ts) take no part in finding what to merge. They
 * still move with their job when it is merged away (the update below does
 * not use this), so no row is left pointing at a deleted job.
 */
const LIVE: SQL = isNull(rawPostings.expiredAt);

type Db = Pick<
	PostgresJsDatabase,
	"select" | "update" | "delete" | "transaction"
>;

type LinkRow = PostingLinks & { id: number; jobId: number };

const LINK_COLUMNS = {
	id: rawPostings.id,
	jobId: rawPostings.jobId,
	source: rawPostings.source,
	sourcePostingId: rawPostings.sourcePostingId,
	url: rawPostings.url,
	applyUrl: rawPostings.applyUrl,
};

const CHUNK = 5000;

function chunks<T>(items: readonly T[]): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += CHUNK)
		out.push(items.slice(i, i + CHUNK));
	return out;
}

const keyOf = (job: AtsJob) => `${job.system}:${job.id}`;

/**
 * Merges the jobs of these postings with the jobs of every posting that is
 * or points at the same ATS job. The postings of each group move to its
 * oldest job; the emptied jobs are deleted. A few queries per call, whatever
 * the number of postings. A group that fails to merge is logged and skipped:
 * merging never fails the store step. Returns how many jobs were merged away.
 */
export async function mergeJobsOf(
	db: Db,
	postingIds: readonly number[],
): Promise<number> {
	// ATS job key -> the jobs that hold a posting which is or points at it.
	const groups = new Map<string, Set<number>>();
	const add = (row: LinkRow) => {
		for (const job of atsJobsOf(row)) {
			const group = groups.get(keyOf(job)) ?? new Set<number>();
			group.add(row.jobId);
			groups.set(keyOf(job), group);
		}
	};

	// 1. The given postings that may be or point at an ATS job.
	const selected: LinkRow[] = [];
	for (const chunk of chunks(postingIds)) {
		selected.push(
			...(await db
				.select(LINK_COLUMNS)
				.from(rawPostings)
				.where(and(inArray(rawPostings.id, chunk), MAY_POINT_AT_ATS, LIVE))),
		);
	}
	if (selected.length === 0) return 0;
	for (const row of selected) add(row);
	const wanted = new Set(groups.keys());

	// 2. Postings of other sources that point at one of those jobs.
	const pointers = await db
		.select(LINK_COLUMNS)
		.from(rawPostings)
		.where(and(POINTS_AT_ATS, LIVE));
	for (const row of pointers) {
		if (atsJobsOf(row).some((job) => wanted.has(keyOf(job)))) add(row);
	}

	// 3. The ATS postings, by their own key, that the given pointers name.
	const named = new Map<AtsSystem, Set<string>>();
	for (const row of selected) {
		if ((ATS_SYSTEMS as readonly string[]).includes(row.source)) continue;
		for (const job of atsJobsOf(row)) {
			const ids = named.get(job.system) ?? new Set<string>();
			ids.add(job.id);
			named.set(job.system, ids);
		}
	}
	for (const [system, ids] of named) {
		const key =
			system === "greenhouse"
				? sql`split_part(${rawPostings.sourcePostingId}, ':', 2)`
				: sql`lower(${rawPostings.sourcePostingId})`;
		for (const chunk of chunks([...ids])) {
			const rows = await db
				.select(LINK_COLUMNS)
				.from(rawPostings)
				.where(
					and(
						LIVE,
						eq(rawPostings.source, system),
						or(
							inArray(key, chunk),
							inArray(rawPostings.sourcePostingId, chunk),
						),
					),
				);
			for (const row of rows) add(row);
		}
	}

	// 4. Jobs joined by any shared ATS job form one group (union-find).
	const parent = new Map<number, number>();
	const find = (id: number): number => {
		let root = id;
		while ((parent.get(root) ?? root) !== root)
			root = parent.get(root) as number;
		parent.set(id, root);
		return root;
	};
	for (const group of groups.values()) {
		const [first, ...rest] = [...group];
		if (first === undefined) continue;
		for (const other of rest) parent.set(find(other), find(first));
	}
	const components = new Map<number, number[]>();
	for (const id of parent.keys()) {
		const root = find(id);
		components.set(root, [...(components.get(root) ?? []), id]);
	}

	let merged = 0;
	for (const members of components.values()) {
		const jobIds = [...new Set(members)];
		if (jobIds.length < 2) continue;
		const keep = Math.min(...jobIds);
		const away = jobIds.filter((id) => id !== keep);
		try {
			await db.transaction(async (tx) => {
				await tx
					.update(rawPostings)
					.set({ jobId: keep })
					.where(inArray(rawPostings.jobId, away));
				await tx.delete(jobs).where(inArray(jobs.id, away));
			});
			merged += away.length;
		} catch (error) {
			console.warn(
				JSON.stringify({
					event: "postings.merge_failed",
					jobIds,
					error: error instanceof Error ? error.message : String(error),
				}),
			);
		}
	}
	return merged;
}

/** `mergeJobsOf` for one posting. */
export function mergeExactLinks(db: Db, postingId: number): Promise<number> {
	return mergeJobsOf(db, [postingId]);
}

/**
 * Merges every stored posting that may point at an ATS job: the backfill for
 * rows stored before merging existed. Safe to repeat.
 */
export async function mergeAllExactLinks(
	db: Db,
): Promise<{ checked: number; merged: number }> {
	const rows = await db
		.select({ id: rawPostings.id })
		.from(rawPostings)
		.where(and(MAY_POINT_AT_ATS, LIVE))
		.orderBy(rawPostings.id);
	const merged = await mergeJobsOf(
		db,
		rows.map((r) => r.id),
	);
	return { checked: rows.length, merged };
}
