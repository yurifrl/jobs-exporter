// The feed plugin `lever.api`: Lever's public Postings API, fetched directly
// (`feedFetch`, D57), over a list of company sites (`lever.api.boards.ts`).
//
// From the API docs (https://github.com/lever/postings-api) and real answers
// (2026-11-22):
//   * `GET https://api.lever.co/v0/postings/{site}?mode=json` returns every
//     published posting of one company as a JSON array. No key. An unknown
//     site answers 404.
//   * Posting fields: id (a UUID), text (the title), categories { location,
//     commitment, team, department, allLocations }, country (ISO alpha-2),
//     workplaceType (remote, hybrid, onsite, unspecified), createdAt (Unix
//     milliseconds), hostedUrl (jobs.lever.co/{site}/{id}), applyUrl,
//     descriptionPlain, lists [{ text, content (HTML) }], additionalPlain,
//     and sometimes salaryRange { min, max, currency, interval } with
//     interval "per-year-salary", "per-month-salary" or "per-hour-wage".
//   * The answer has no company name; the list gives it.
//   * A site holds every open posting, old or new. Every posting is yielded
//     on each sync, whatever its age (D72): reading the whole list is what
//     tells the store a posting is still open (`last_seen_at`). `since` is
//     not used.
//
// One request per site, a short pause between sites. A site that fails is
// skipped; the sync fails only when more than half the sites fail.

import {
	htmlToText,
	Posting,
	readDate,
	readWorkplace,
} from "@exporter/postings";
import * as z from "zod";
import type { FeedPlugin, PluginContext, RawRecord } from "./contract.ts";
import {
	amount,
	type BoardCursor,
	checkMaxRequests,
	feedJson,
	httpUrl,
	pause,
	record,
	resumeBoards,
	strings,
	structuredPay,
	text,
	withPayInText,
} from "./feeds.ts";
import { LEVER_BOARDS } from "./lever.api.boards.ts";

/**
 * The source's own setting: which companies' boards to read, by board token.
 * Empty or left out means every board in `LEVER_BOARDS`; a token not in it is
 * refused.
 */
export const settingsFields = z.strictObject({
	companies: z
		.array(
			z.enum(LEVER_BOARDS.map((board) => board.token) as [string, ...string[]]),
		)
		.default([])
		.meta({
			title: "Companies",
			description: "Board tokens to read; empty means every board",
		}),
});

const NAME = "lever.api";
const BOARD_PAUSE_MS = 500;
/** Added to each posting: the site it came from, and the company's name. */
export const BOARD_FIELD = "board_token";
export const COMPANY_FIELD = "board_company";

export function boardUrl(site: string): string {
	return `https://api.lever.co/v0/postings/${encodeURIComponent(site)}?mode=json`;
}

function created(job: Record<string, unknown>) {
	const ms = amount(job.createdAt);
	if (ms === null || ms <= 0) return null;
	return readDate(new Date(ms).toISOString(), new Date(0));
}

const INTERVALS: Record<string, string> = {
	"per-year-salary": "year",
	"per-month-salary": "month",
	"per-week-salary": "week",
	"per-hour-wage": "hour",
	"per-day-wage": "day",
};

/** The description, its lists and the closing text, as plain text. */
function description(job: Record<string, unknown>): string {
	const parts = [
		htmlToText(text(job.description)) || (text(job.descriptionPlain) ?? ""),
	];
	for (const entry of Array.isArray(job.lists) ? job.lists : []) {
		const list = record(entry);
		if (list === null) continue;
		const heading = text(list.text);
		const body = htmlToText(text(list.content));
		parts.push([heading, body].filter(Boolean).join("\n"));
	}
	parts.push(
		htmlToText(text(job.additional)) || (text(job.additionalPlain) ?? ""),
	);
	return parts.filter((p) => p.trim() !== "").join("\n\n");
}

/**
 * Maps one Lever posting (with its `board_token`) to a posting. Pure. Throws
 * when the posting has no id or site, or the result is not a valid posting.
 */
export function normalize(raw: RawRecord): Posting {
	const job = record(raw);
	if (job === null) throw new Error(`${NAME}: the record is not an object`);
	const id = text(job.id);
	const site = text(job[BOARD_FIELD]);
	if (id === null || site === null) {
		throw new Error(`${NAME}: the record has no id or ${BOARD_FIELD}`);
	}
	const categories = record(job.categories) ?? {};
	const locations = strings(categories.allLocations);
	const locationText =
		locations.length > 1 ? locations.join("; ") : text(categories.location);
	const workplaceType = text(job.workplaceType);
	const date = created(job);
	const salary = record(job.salaryRange);
	const interval = text(salary?.interval);
	const text_ = description(job);
	const pay = withPayInText(
		structuredPay({
			min: amount(salary?.min),
			max: amount(salary?.max),
			currency: text(salary?.currency),
			period: interval === null ? null : (INTERVALS[interval] ?? interval),
		}),
		text_,
	);
	const url =
		httpUrl(job.hostedUrl) ??
		`https://jobs.lever.co/${encodeURIComponent(site)}/${encodeURIComponent(id)}`;
	return Posting.parse({
		source: "lever",
		sourcePostingId: id,
		url,
		applyUrl: httpUrl(job.applyUrl) ?? url,
		title: text(job.text) ?? "",
		company: text(job[COMPANY_FIELD]) ?? site,
		locationText,
		workplace: readWorkplace({
			label: workplaceType === "unspecified" ? null : workplaceType,
			locationText,
		}),
		postedAt: date?.at ?? null,
		postedPrecision: date?.precision ?? null,
		payMin: pay.min,
		payMax: pay.max,
		payCurrency: pay.currency,
		payText: pay.text,
		description: text_,
	});
}

/**
 * Reads the sites in order, one request each, until `maxRequests`. Yields
 * each posting listed, with its site and company added; `since` is not used
 * (the whole site is read every time).
 */
async function* sync(
	_since: Date,
	maxRequests: number,
	ctx: PluginContext,
): AsyncIterable<RawRecord> {
	checkMaxRequests(NAME, maxRequests);
	const { companies } = settingsFields.parse(ctx.settings ?? {});
	const boards = (
		companies.length === 0
			? LEVER_BOARDS
			: LEVER_BOARDS.filter((board) => companies.includes(board.token))
	).slice(0, maxRequests);
	const resumed = resumeBoards(ctx);
	const failed = resumed.failed;
	for (let index = resumed.next; index < boards.length; index += 1) {
		const board = boards[index] as (typeof boards)[number];
		// Every record of the boards before this one has been yielded.
		ctx.checkpoint?.({ next: index, failed } satisfies BoardCursor);
		if (index > resumed.next) await pause(ctx, BOARD_PAUSE_MS);
		let body: unknown;
		try {
			body = await feedJson(NAME, boardUrl(board.token), ctx);
		} catch (error) {
			failed.push(
				`${board.token} (${error instanceof Error ? error.message : String(error)})`,
			);
			continue;
		}
		for (const raw of Array.isArray(body) ? body : []) {
			const job = record(raw);
			if (job === null) continue;
			yield { ...job, [BOARD_FIELD]: board.token, [COMPANY_FIELD]: board.name };
		}
	}
	if (failed.length > boards.length / 2) {
		throw new Error(
			`${NAME}: ${failed.length} of ${boards.length} sites failed, such as ${failed.slice(0, 3).join("; ")}`,
		);
	}
}

export const plugin: FeedPlugin = {
	name: NAME,
	source: "lever",
	provider: "api",
	kind: "feed",
	appliesInputs: { title: false, location: false, remote: false, age: false },
	// A free public API: nothing is billed. `maxRequests` bounds the requests.
	enforcesRecordLimit: "free",
	settingsFields,
	requiredEnv: [],
	volatileFields: [],
	maxRequests: LEVER_BOARDS.length,
	sync,
	normalize,
};

export default plugin;
