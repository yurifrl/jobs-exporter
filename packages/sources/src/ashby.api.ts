// The feed plugin `ashby.api`: Ashby's public job-board API, fetched directly
// (`feedFetch`, D57), over a list of company boards (`ashby.api.boards.ts`).
//
// From the API docs (https://developers.ashbyhq.com/docs/public-job-posting-api)
// and real answers (2026-11-22):
//   * `GET https://api.ashbyhq.com/posting-api/job-board/{board}?includeCompensation=true`
//     returns every published job of one company: { apiVersion, jobs }. No
//     key. An unknown board answers 404.
//   * Job fields: id (a UUID), title, department, team, employmentType
//     ("FullTime", ...), location, secondaryLocations [{ location }],
//     publishedAt (ISO 8601), isListed, isRemote, workplaceType ("Remote",
//     "Hybrid", "OnSite"), jobUrl (jobs.ashbyhq.com/{board}/{id}), applyUrl,
//     descriptionHtml, descriptionPlain, and compensation, whose
//     summaryComponents hold { compensationType: "Salary", interval:
//     "1 YEAR" | "1 MONTH" | "1 HOUR", currencyCode, minValue, maxValue }.
//   * The answer has no company name; the list gives it.
//   * A board holds every open job. Every listed job is yielded on each
//     sync, whatever its age (D72): reading the whole list is what tells the
//     store a job is still open (`last_seen_at`). `since` is not used. An
//     unlisted job is left out.
//
// One request per board, a short pause between boards. A board that fails is
// skipped; the sync fails only when more than half the boards fail.

import {
	htmlToText,
	Posting,
	readDate,
	readWorkplace,
} from "@exporter/postings";
import * as z from "zod";
import { ASHBY_BOARDS } from "./ashby.api.boards.ts";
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
	structuredPay,
	text,
	withPayInText,
} from "./feeds.ts";

/**
 * The source's own setting: which companies' boards to read, by board token.
 * Empty or left out means every board in `ASHBY_BOARDS`; a token not in it is
 * refused.
 */
export const settingsFields = z.strictObject({
	companies: z
		.array(
			z.enum(ASHBY_BOARDS.map((board) => board.token) as [string, ...string[]]),
		)
		.default([])
		.meta({
			title: "Companies",
			description: "Board tokens to read; empty means every board",
		}),
});

const NAME = "ashby.api";
const BOARD_PAUSE_MS = 500;
/** Added to each job: the board it came from, and the company's name. */
export const BOARD_FIELD = "board_token";
export const COMPANY_FIELD = "board_company";

export function boardUrl(board: string): string {
	return `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(board)}?includeCompensation=true`;
}

function published(job: Record<string, unknown>) {
	const read = readDate(job.publishedAt, new Date(0));
	return read !== null && read.precision !== "relative" ? read : null;
}

const INTERVALS: Record<string, string> = {
	"1 YEAR": "year",
	"1 MONTH": "month",
	"1 WEEK": "week",
	"2 WEEK": "fortnight",
	"1 HOUR": "hour",
};

/** The first salary component of the compensation, if any. */
function salary(job: Record<string, unknown>) {
	const components = record(job.compensation)?.summaryComponents;
	for (const entry of Array.isArray(components) ? components : []) {
		const component = record(entry);
		if (component === null || component.compensationType !== "Salary") continue;
		const interval = text(component.interval);
		return structuredPay({
			min: amount(component.minValue),
			max: amount(component.maxValue),
			currency: text(component.currencyCode),
			period: interval === null ? null : (INTERVALS[interval] ?? interval),
			text: text(record(job.compensation)?.scrapeableCompensationSalarySummary),
		});
	}
	return structuredPay({ min: null, max: null, currency: null, period: null });
}

/** The main location, then the others. */
function location(job: Record<string, unknown>): string | null {
	const others = (
		Array.isArray(job.secondaryLocations) ? job.secondaryLocations : []
	)
		.map((entry) => text(record(entry)?.location))
		.filter((name): name is string => name !== null);
	const all = [
		...new Set([text(job.location), ...others].filter((n) => n !== null)),
	];
	return all.length > 0 ? all.join("; ") : null;
}

/**
 * Maps one Ashby job (with its `board_token`) to a posting. Pure. Throws
 * when the job has no id or board, or the result is not a valid posting.
 */
export function normalize(raw: RawRecord): Posting {
	const job = record(raw);
	if (job === null) throw new Error(`${NAME}: the record is not an object`);
	const id = text(job.id);
	const board = text(job[BOARD_FIELD]);
	if (id === null || board === null) {
		throw new Error(`${NAME}: the record has no id or ${BOARD_FIELD}`);
	}
	const locationText = location(job);
	const date = published(job);
	const description =
		htmlToText(text(job.descriptionHtml)) || (text(job.descriptionPlain) ?? "");
	const pay = withPayInText(salary(job), description);
	const url =
		httpUrl(job.jobUrl) ??
		`https://jobs.ashbyhq.com/${encodeURIComponent(board)}/${encodeURIComponent(id)}`;
	return Posting.parse({
		source: "ashby",
		sourcePostingId: id,
		url,
		applyUrl: httpUrl(job.applyUrl) ?? url,
		title: text(job.title) ?? "",
		company: text(job[COMPANY_FIELD]) ?? board,
		locationText,
		workplace: readWorkplace({
			label: text(job.workplaceType),
			remote: job.isRemote === true,
			locationText,
		}),
		postedAt: date?.at ?? null,
		postedPrecision: date?.precision ?? null,
		payMin: pay.min,
		payMax: pay.max,
		payCurrency: pay.currency,
		payText: pay.text,
		description,
	});
}

/**
 * Reads the boards in order, one request each, until `maxRequests`. Yields
 * each listed job, with its board and company added; `since` is not used
 * (the whole board is read every time).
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
			? ASHBY_BOARDS
			: ASHBY_BOARDS.filter((board) => companies.includes(board.token))
	).slice(0, maxRequests);
	const resumed = resumeBoards(ctx);
	const failed = resumed.failed;
	for (let index = resumed.next; index < boards.length; index += 1) {
		const board = boards[index] as (typeof boards)[number];
		// Every record of the boards before this one has been yielded.
		ctx.checkpoint?.({ next: index, failed } satisfies BoardCursor);
		if (index > resumed.next) await pause(ctx, BOARD_PAUSE_MS);
		let body: Record<string, unknown> | null;
		try {
			body = record(await feedJson(NAME, boardUrl(board.token), ctx));
		} catch (error) {
			failed.push(
				`${board.token} (${error instanceof Error ? error.message : String(error)})`,
			);
			continue;
		}
		for (const raw of Array.isArray(body?.jobs) ? body.jobs : []) {
			const job = record(raw);
			if (job === null || job.isListed === false) continue;
			yield { ...job, [BOARD_FIELD]: board.token, [COMPANY_FIELD]: board.name };
		}
	}
	if (failed.length > boards.length / 2) {
		throw new Error(
			`${NAME}: ${failed.length} of ${boards.length} boards failed, such as ${failed.slice(0, 3).join("; ")}`,
		);
	}
}

export const plugin: FeedPlugin = {
	name: NAME,
	source: "ashby",
	provider: "api",
	kind: "feed",
	appliesInputs: { title: false, location: false, remote: false, age: false },
	// A free public API: nothing is billed. `maxRequests` bounds the requests.
	enforcesRecordLimit: "free",
	settingsFields,
	requiredEnv: [],
	volatileFields: [],
	maxRequests: ASHBY_BOARDS.length,
	sync,
	normalize,
};

export default plugin;
