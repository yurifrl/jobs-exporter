// Study sources: the citations a page, check, clip, drill, diagram or card stands on.
// `putSources` upserts by normalized URL, refuses LinkedIn, holds forum hosts
// to the anecdotal tier, and will not change the tier of a source that live
// cards use, or that a stored page's check, clip, drill or diagram needs. See "Data" under "3. The gates" in docs/designs/study-st2.md.
import { type PageProblem, problem } from "@exporter/blocks";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "./db.ts";
import { canonicalFosdemUrl, isFosdemEventUrl } from "./fosdem.ts";
import { type Block, orderedBlocks } from "./page-document.ts";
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
 * The stored form of a URL: lower-case host with no trailing dot, no
 * fragment, no `utm_*` parameters, no trailing `/`. Null when it is not an
 * http or https URL.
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
	const host = url.hostname.toLowerCase().replace(/\.+$/, "");
	const port = url.port ? `:${url.port}` : "";
	return `${url.protocol}//${host}${port}${path}${search}`;
}

/**
 * Talk pages whose transcript a Reading may quote (L30, L37): InfoQ's
 * presentations, `https://www.infoq.com/presentations/<slug>`.
 */
export const READING_HOSTS = ["www.infoq.com"] as const;
const READING_PATH = /^\/presentations\/[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Whether a stored source URL is a talk page on a reading host. */
export function isReadingTalk(url: string): boolean {
	let u: URL;
	try {
		u = new URL(url);
	} catch {
		return false;
	}
	return (
		u.protocol === "https:" &&
		(READING_HOSTS as readonly string[]).includes(u.host) &&
		!u.search &&
		READING_PATH.test(u.pathname)
	);
}

/**
 * Whether a stored URL is a talk whose words are a transcript (a FOSDEM talk
 * page or one of its files on video.fosdem.org, an InfoQ presentation in any
 * case and under a locale such as `/br/`): curated at most (L35), since a
 * talk is not official documentation and FOSDEM's subtitles are machine-made.
 */
export function isTalkPage(url: string): boolean {
	let u: URL;
	try {
		u = new URL(url);
	} catch {
		return false;
	}
	const host = hostOf(u);
	return (
		isFosdemEventUrl(u) ||
		host === "video.fosdem.org" ||
		(host === "infoq.com" &&
			/^\/(?:[a-z]{2}\/)?presentations\//i.test(u.pathname))
	);
}

/**
 * The sources a block stands on and the tier each needs: a check's, a
 * playlist check's, a drill's and a diagram's are primary; a clip's, a
 * playlist clip's and a reading's are not anecdotal.
 */
export function sourceNeeds(
	block: Block,
): { source: number; needs: "primary" | "not_anecdotal"; path: string }[] {
	switch (block.type) {
		case "Check":
		case "Drill":
		case "Diagram":
			return [{ source: block.props.source, needs: "primary", path: "source" }];
		case "Clip":
		case "Reading":
			return [
				{ source: block.props.source, needs: "not_anecdotal", path: "source" },
			];
		case "Playlist": {
			const p = block.props;
			if (p.mode === "stops")
				return [
					{
						source: p.clip.source,
						needs: "not_anecdotal",
						path: "clip/source",
					},
					...p.stops.map((stop, i) => ({
						source: stop.source,
						needs: "primary" as const,
						path: `stops/${i}/source`,
					})),
				];
			return p.items.flatMap((item, i) => [
				{
					source: item.clip.source,
					needs: "not_anecdotal" as const,
					path: `items/${i}/clip/source`,
				},
				...("checks" in item ? item.checks : []).map((check, j) => ({
					source: check.source,
					needs: "primary" as const,
					path: `items/${i}/checks/${j}/source`,
				})),
			]);
		}
		default:
			return [];
	}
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
		const parsed = new URL(url);
		if (isFosdemEventUrl(parsed)) {
			// One talk is one row: fosdem.org's address becomes the archive's.
			const canonical = canonicalFosdemUrl(parsed);
			if (canonical === null) {
				problems.push(
					problem(
						"invalid_url",
						`${at}/url`,
						`"${item.url}" is not a FOSDEM talk page https://archive.fosdem.org/<year>/schedule/event/<slug>`,
					),
				);
				return;
			}
			urls[i] = canonical;
		}
		const host = hostOf(parsed);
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
		} else if (item.tier === "primary" && isTalkPage(urls[i] as string)) {
			problems.push(
				problem(
					"tier_not_allowed",
					`${at}/tier`,
					`a talk page is a transcript of what was said, curated at most, not primary (${urls[i]})`,
				),
			);
		}
		const first = urls.indexOf(urls[i] as string);
		if (first < i) {
			problems.push(
				problem(
					"duplicate_item",
					`${at}/url`,
					`the same URL as source ${first} (${urls[i]})`,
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
					.flatMap(([key, block]) =>
						sourceNeeds(block).map((need) => ({ key, block, ...need })),
					)
					.find(
						(need) =>
							need.source === row.id &&
							(need.needs === "primary"
								? tier !== "primary"
								: tier === "anecdotal"),
					);
				if (use) {
					const { key, block } = use;
					problems.push(
						problem(
							"source_in_use",
							`/sources/${i}/tier`,
							`source ${row.id} backs the ${block.type.toLowerCase()} "${key}" on a stored page, which needs ${use.needs === "primary" ? "a primary source" : "a source that is not anecdotal"}; it cannot become ${tier}`,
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
