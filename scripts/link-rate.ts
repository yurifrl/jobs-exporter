// Measures the share of stored LinkedIn postings whose apply link (or page
// link) points at a Greenhouse, Lever or Ashby job in a pattern the merge
// reads (D51). That share decides whether a confirmation page for other
// possible repeats is built later. Reads the database only; fetches nothing.
//
//   bun scripts/link-rate.ts            # report, as text
//   bun scripts/link-rate.ts --json     # report, as JSON
//   bun scripts/link-rate.ts --merge    # first merge exact-link repeats in
//                                       # rows stored before merging existed
//
// Reads the raw layer (`raw_postings`, D72), which the read-only role cannot
// read, so it needs DATABASE_URL.

import {
	ATS_SYSTEMS,
	type AtsSystem,
	atsJobOf,
	mergeAllExactLinks,
	rawPostings,
} from "@exporter/postings";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

export type LinkRow = {
	jobId: number;
	url: string;
	applyUrl: string | null;
};

export type LinkRate = {
	/** Stored LinkedIn postings. */
	linkedin: number;
	/** Of those, with any apply link. */
	withApplyLink: number;
	/** Of those, whose apply link or page points at an ATS job. */
	withAtsLink: number;
	/** `withAtsLink` by system. */
	bySystem: Record<AtsSystem, number>;
	/** Of `withAtsLink`, whose job also holds a stored posting from that ATS. */
	joinedToAtsPosting: number;
	/** withAtsLink / linkedin, 0 when there are none. */
	share: number;
};

/**
 * The counts, from the LinkedIn rows and the set of jobs that hold a posting
 * from an ATS source. Pure.
 */
export function linkRate(
	rows: readonly LinkRow[],
	jobsWithAtsPosting: ReadonlySet<number>,
): LinkRate {
	const bySystem = Object.fromEntries(ATS_SYSTEMS.map((s) => [s, 0])) as Record<
		AtsSystem,
		number
	>;
	let withApplyLink = 0;
	let withAtsLink = 0;
	let joined = 0;
	for (const row of rows) {
		if (row.applyUrl !== null && row.applyUrl.trim() !== "") withApplyLink += 1;
		const job = atsJobOf(row.applyUrl) ?? atsJobOf(row.url);
		if (job === null) continue;
		withAtsLink += 1;
		bySystem[job.system] += 1;
		if (jobsWithAtsPosting.has(row.jobId)) joined += 1;
	}
	return {
		linkedin: rows.length,
		withApplyLink,
		withAtsLink,
		bySystem,
		joinedToAtsPosting: joined,
		share: rows.length === 0 ? 0 : withAtsLink / rows.length,
	};
}

function percent(part: number, whole: number): string {
	return whole === 0 ? "n/a" : `${((100 * part) / whole).toFixed(1)}%`;
}

export function formatReport(rate: LinkRate): string {
	return [
		`LinkedIn postings stored:           ${rate.linkedin}`,
		`  with an apply link:               ${rate.withApplyLink} (${percent(rate.withApplyLink, rate.linkedin)})`,
		`  pointing at a Greenhouse, Lever or Ashby job: ${rate.withAtsLink} (${percent(rate.withAtsLink, rate.linkedin)})`,
		...ATS_SYSTEMS.map((s) => `    ${s.padEnd(12)} ${rate.bySystem[s]}`),
		`  joined to a stored ATS posting:   ${rate.joinedToAtsPosting} (${percent(rate.joinedToAtsPosting, rate.withAtsLink)} of those)`,
	].join("\n");
}

async function main(argv: readonly string[]): Promise<void> {
	const merge = argv.includes("--merge");
	const json = argv.includes("--json");
	const url = process.env.DATABASE_URL?.trim();
	if (!url) {
		console.error("link-rate: DATABASE_URL is not set");
		process.exit(2);
	}
	const client = postgres(url, { max: 1, onnotice: () => {} });
	try {
		const db = drizzle(client);
		let merged: { checked: number; merged: number } | undefined;
		if (merge) merged = await mergeAllExactLinks(db);
		const rows = await db
			.select({
				jobId: rawPostings.jobId,
				url: rawPostings.url,
				applyUrl: rawPostings.applyUrl,
			})
			.from(rawPostings)
			.where(
				and(eq(rawPostings.source, "linkedin"), isNull(rawPostings.expiredAt)),
			);
		const atsJobs = await db
			.selectDistinct({ jobId: rawPostings.jobId })
			.from(rawPostings)
			.where(
				and(
					inArray(rawPostings.source, [...ATS_SYSTEMS]),
					isNull(rawPostings.expiredAt),
				),
			);
		const rate = linkRate(rows, new Set(atsJobs.map((r) => r.jobId)));
		if (json) {
			console.log(JSON.stringify({ ...rate, merged }, null, 2));
		} else {
			if (merged) {
				console.log(
					`Merged ${merged.merged} jobs after checking ${merged.checked} postings.\n`,
				);
			}
			console.log(formatReport(rate));
		}
	} finally {
		await client.end({ timeout: 5 });
	}
}

if (import.meta.main) {
	await main(process.argv.slice(2));
}
