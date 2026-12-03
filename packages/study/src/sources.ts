// Study sources: the citations a page, check, clip, drill, diagram or card stands on.
// `putSources` upserts by normalized URL, refuses LinkedIn, holds forum hosts
// to the anecdotal tier, and will not change the tier of a source that live
// cards use, or that a stored page's check, clip, drill or diagram needs. See "Data" under "3. The gates" in docs/designs/study-st2.md.
import { type PageProblem, problem } from "@exporter/blocks";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "./db.ts";
import { orderedBlocks } from "./page-document.ts";
import { StudyRefusal } from "./refusal.ts";
import {
	type SourceTier,
	studyCards,
	studyPages,
	studySources,
} from "./tables.ts";

export type SourceRow = typeof studySources.$inferSelect;

export type SourceInput = {
	url: string;
	title: string;
	tier: SourceTier;
	readAt?: Date | null;
};

/** Hosts whose pages are only ever anecdotal: forums and review sites. */
const ANECDOTAL = [
	/^reddit\.com$/,
	/^glassdoor\.[a-z.]+$/,
	/^teamblind\.com$/,
	/^blind\.com$/,
];

/** The host without a leading `www.`; subdomains keep their labels. */
function hostOf(url: URL): string {
	return url.hostname
		.toLowerCase()
		.replace(/\.+$/, "")
		.replace(/^www\./, "");
}

/** Whether `host` is `domain` or one of its subdomains, by pattern. */
function under(host: string, pattern: RegExp): boolean {
	const labels = host.split(".");
	for (let i = 0; i < labels.length - 1; i++) {
		if (pattern.test(labels.slice(i).join("."))) return true;
	}
	return false;
}

export function isAnecdotalHost(host: string): boolean {
	return ANECDOTAL.some((pattern) => under(host, pattern));
}

export function isLinkedInHost(host: string): boolean {
	return under(host, /^linkedin\.com$/) || under(host, /^lnkd\.in$/);
}

/**
 * The stored form of a URL: lower-case host, no fragment, no `utm_*`
 * parameters, no trailing `/`. Null when it is not an http or https URL.
 */
export function normalizeUrl(input: string): string | null {
	let url: URL;
	try {
		url = new URL(input.trim());
	} catch {
		return null;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return null;
	for (const name of [...url.searchParams.keys()]) {
		if (name.toLowerCase().startsWith("utm_")) url.searchParams.delete(name);
	}
	const path = url.pathname.replace(/\/+$/, "");
	const search = url.searchParams.size > 0 ? `?${url.searchParams}` : "";
	return `${url.protocol}//${url.host.toLowerCase()}${path}${search}`;
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

/** The video ID of a YouTube video address, or null for anything else. */
export function youtubeVideoId(input: string): string | null {
	let url: URL;
	try {
		url = new URL(input);
	} catch {
		return null;
	}
	const host = hostOf(url);
	const segments = url.pathname.split("/").filter(Boolean);
	let id: string | null | undefined = null;
	if (
		(host === "youtube.com" || host === "m.youtube.com") &&
		segments[0] === "watch"
	) {
		id = url.searchParams.get("v");
	} else if (host === "youtu.be") {
		id = segments.length === 1 ? segments[0] : null;
	} else if (
		(host === "youtube.com" || host === "youtube-nocookie.com") &&
		segments[0] === "embed" &&
		segments.length === 2
	) {
		id = segments[1];
	}
	return id && YOUTUBE_ID.test(id) ? id : null;
}

export async function listSources(
	db: Db,
	query: { tier?: SourceTier } = {},
): Promise<SourceRow[]> {
	return db
		.select()
		.from(studySources)
		.where(query.tier ? eq(studySources.tier, query.tier) : undefined)
		.orderBy(asc(studySources.id));
}

export async function sourcesByIds(
	db: Db,
	ids: readonly number[],
): Promise<Map<number, SourceRow>> {
	if (ids.length === 0) return new Map();
	const rows = await db
		.select()
		.from(studySources)
		.where(inArray(studySources.id, [...new Set(ids)]));
	return new Map(rows.map((row) => [row.id, row]));
}

/**
 * Adds or updates sources by normalized URL, all or nothing. Returns them in
 * the order given, with their IDs.
 */
export async function putSources(
	db: Db,
	items: readonly SourceInput[],
	now: Date,
): Promise<SourceRow[]> {
	const problems: PageProblem[] = [];
	const urls: string[] = [];
	items.forEach((item, i) => {
		const at = `/sources/${i}`;
		const url = normalizeUrl(item.url);
		urls.push(url ?? "");
		if (url === null) {
			problems.push(
				problem(
					"invalid_url",
					`${at}/url`,
					`"${item.url}" is not an http or https URL`,
				),
			);
			return;
		}
		const host = hostOf(new URL(url));
		if (isLinkedInHost(host)) {
			problems.push(
				problem(
					"linkedin_refused",
					`${at}/url`,
					`LinkedIn is never a study source (${host})`,
				),
			);
		} else if (isAnecdotalHost(host) && item.tier !== "anecdotal") {
			problems.push(
				problem(
					"tier_not_allowed",
					`${at}/tier`,
					`${host} is a forum: its tier is anecdotal, not ${item.tier}`,
				),
			);
		}
		const first = urls.indexOf(url);
		if (first < i) {
			problems.push(
				problem(
					"duplicate_item",
					`${at}/url`,
					`the same URL as source ${first} (${url})`,
				),
			);
		}
	});
	if (problems.length > 0) throw new StudyRefusal("sources_refused", problems);

	return db.transaction(async (tx) => {
		const existing = await tx
			.select()
			.from(studySources)
			.where(inArray(studySources.url, urls));
		const byUrl = new Map(existing.map((row) => [row.url, row]));
		const changedTier = existing.filter((row) => {
			const i = urls.indexOf(row.url);
			return items[i]?.tier !== row.tier;
		});
		if (changedTier.length > 0) {
			const inUse = await tx
				.selectDistinct({ sourceId: studyCards.sourceId })
				.from(studyCards)
				.where(
					and(
						inArray(
							studyCards.sourceId,
							changedTier.map((row) => row.id),
						),
						isNull(studyCards.retiredAt),
					),
				);
			for (const { sourceId } of inUse) {
				const row = changedTier.find((r) => r.id === sourceId) as SourceRow;
				const i = urls.indexOf(row.url);
				problems.push(
					problem(
						"source_in_use",
						`/sources/${i}/tier`,
						`source ${row.id} is ${row.tier} and live cards use it; its tier cannot change`,
					),
				);
			}
			// A stored page's check needs a primary source and its clip one that
			// is not anecdotal. The page lock keeps a page write from adding such
			// a use between this read and the change.
			await tx.execute(
				sql`select pg_advisory_xact_lock(hashtext('study_pages'))`,
			);
			const pages = await tx
				.select({ topicId: studyPages.topicId, document: studyPages.document })
				.from(studyPages);
			for (const row of changedTier) {
				if (inUse.some((u) => u.sourceId === row.id)) continue;
				const i = urls.indexOf(row.url);
				const tier = items[i]?.tier as SourceTier;
				const use = pages
					.flatMap((page) => orderedBlocks(page.document))
					.find(
						([, block]) =>
							((block.type === "Check" ||
								block.type === "Drill" ||
								block.type === "Diagram") &&
								block.props.source === row.id &&
								tier !== "primary") ||
							(block.type === "Clip" &&
								block.props.source === row.id &&
								tier === "anecdotal"),
					);
				if (use) {
					const [key, block] = use;
					problems.push(
						problem(
							"source_in_use",
							`/sources/${i}/tier`,
							`source ${row.id} backs the ${block.type.toLowerCase()} "${key}" on a stored page, which needs ${block.type === "Clip" ? "a source that is not anecdotal" : "a primary source"}; it cannot become ${tier}`,
						),
					);
				}
			}
			if (problems.length > 0)
				throw new StudyRefusal("sources_refused", problems);
		}
		const out: SourceRow[] = [];
		for (const [i, item] of items.entries()) {
			const url = urls[i] as string;
			const values = {
				title: item.title,
				tier: item.tier,
				...(item.readAt === undefined ? {} : { readAt: item.readAt }),
			};
			const found = byUrl.get(url);
			const [row] = found
				? await tx
						.update(studySources)
						.set({ ...values, updatedAt: now })
						.where(eq(studySources.id, found.id))
						.returning()
				: await tx
						.insert(studySources)
						.values({ url, ...values, createdAt: now, updatedAt: now })
						.returning();
			out.push(row as SourceRow);
		}
		return out;
	});
}
