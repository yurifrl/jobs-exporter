// The feed plugin `greenhouse.api`: Greenhouse's public Job Board API,
// fetched directly (`feedFetch`, D57), over a list of company boards
// (`greenhouse.api.boards.ts`).
//
// From the API docs (https://developers.greenhouse.io/job-board.html) and
// real answers (2026-11-22):
//   * `GET https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true`
//     returns every open job of one company's board in one answer:
//     { jobs: [...], meta: { total } }. No paging, no key. An unknown token
//     answers 404.
//   * Job fields: id (number), absolute_url (the job's page: usually
//     job-boards.greenhouse.io/{token}/jobs/{id}, sometimes the company's
//     own careers page with ?gh_jid={id}), title, company_name,
//     location { name } (free text: "Remote, United States", "São Paulo",
//     "New York, NY"), first_published and updated_at (ISO 8601 with offset),
//     content (the description as ESCAPED HTML), departments, offices.
//   * Pay is not a field of the list; many US jobs state a range in the
//     description, which is read when it does (`payInText`).
//   * A board holds every open job, old or new. Every job is yielded on each
//     sync, whatever its age (D72): a sync that reads the whole list is what
//     tells the store a job is still open (`last_seen_at`). `since` is not
//     used. `postedAt` is `first_published`.
//
// One request per board, a short pause between boards, one board at a time.
// A board that fails (gone, renamed, a 5xx) is skipped; the sync fails only
// when more than half the boards fail.

import {
	htmlToText,
	Posting,
	readDate,
	readWorkplace,
} from "@exporter/postings";
import * as z from "zod";
import type { FeedPlugin, PluginContext, RawRecord } from "./contract.ts";
import {
	type BoardCursor,
	checkMaxRequests,
	feedJson,
	httpUrl,
	pause,
	payInText,
	record,
	resumeBoards,
	text,
} from "./feeds.ts";
import { GREENHOUSE_BOARDS } from "./greenhouse.api.boards.ts";

const NAME = "greenhouse.api";
const BOARD_PAUSE_MS = 500;
/**
 * The source's own setting: which companies' boards to read. Empty or left
 * out means every board in `GREENHOUSE_BOARDS`; a token not in it is refused.
 */
export const settingsFields = z.strictObject({
	companies: z
		.array(z.enum(GREENHOUSE_BOARDS as [string, ...string[]]))
		.default([])
		.meta({
			title: "Companies",
			description: "Board tokens to read; empty means every board",
		}),
});

/** Added to each job: the board it came from, which its ID needs. */
export const BOARD_FIELD = "board_token";

export function boardUrl(token: string): string {
	return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs?content=true`;
}

function date(value: unknown) {
	const read = readDate(value, new Date(0));
	return read !== null && read.precision !== "relative" ? read : null;
}

function jobId(job: Record<string, unknown>): string | null {
	const id = job.id;
	if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) {
		return String(id);
	}
	return text(id);
}

/**
 * Maps one Greenhouse job (with its `board_token`) to a posting. Pure.
 * Throws when the job has no id or board, or the result is not a valid
 * posting.
 */
export function normalize(raw: RawRecord): Posting {
	const job = record(raw);
	if (job === null) throw new Error(`${NAME}: the record is not an object`);
	const id = jobId(job);
	const board = text(job[BOARD_FIELD]);
	if (id === null || board === null) {
		throw new Error(`${NAME}: the record has no id or ${BOARD_FIELD}`);
	}
	const locationText = text(record(job.location)?.name);
	const posted = date(job.first_published) ?? date(job.updated_at);
	const description = htmlToText(text(job.content));
	const pay = payInText(description);
	const url =
		httpUrl(job.absolute_url) ??
		`https://job-boards.greenhouse.io/${encodeURIComponent(board)}/jobs/${encodeURIComponent(id)}`;
	return Posting.parse({
		source: "greenhouse",
		sourcePostingId: `${board}:${id}`,
		url,
		// The application form is on the job's page.
		applyUrl: url,
		title: text(job.title) ?? "",
		company: text(job.company_name) ?? board,
		locationText,
		workplace: readWorkplace({ locationText }),
		postedAt: posted?.at ?? null,
		postedPrecision: posted?.precision ?? null,
		payMin: pay?.min ?? null,
		payMax: pay?.max ?? null,
		payCurrency: pay?.currency ?? null,
		payText: pay?.text ?? null,
		description,
	});
}

/**
 * Reads the boards in order, one request each, until `maxRequests`. Yields
 * each job listed, with its board token added; `since` is not used (the
 * whole board is read every time).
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
			? GREENHOUSE_BOARDS
			: GREENHOUSE_BOARDS.filter((token) => companies.includes(token))
	).slice(0, maxRequests);
	const resumed = resumeBoards(ctx);
	const failed = resumed.failed;
	for (let index = resumed.next; index < boards.length; index += 1) {
		const token = boards[index] as (typeof boards)[number];
		// Every record of the boards before this one has been yielded.
		ctx.checkpoint?.({ next: index, failed } satisfies BoardCursor);
		if (index > resumed.next) await pause(ctx, BOARD_PAUSE_MS);
		let body: Record<string, unknown> | null;
		try {
			body = record(await feedJson(NAME, boardUrl(token), ctx));
		} catch (error) {
			failed.push(
				`${token} (${error instanceof Error ? error.message : String(error)})`,
			);
			continue;
		}
		const jobs = Array.isArray(body?.jobs) ? body.jobs : [];
		for (const raw of jobs) {
			const job = record(raw);
			if (job === null) continue;
			yield { ...job, [BOARD_FIELD]: token };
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
	source: "greenhouse",
	provider: "api",
	kind: "feed",
	// A feed takes no search: it returns everything, and linking filters.
	appliesInputs: { title: false, location: false, remote: false, age: false },
	// A free public API: nothing is billed. `maxRequests` bounds the requests.
	enforcesRecordLimit: "free",
	settingsFields,
	requiredEnv: [],
	volatileFields: [],
	maxRequests: GREENHOUSE_BOARDS.length,
	sync,
	normalize,
};

export default plugin;
