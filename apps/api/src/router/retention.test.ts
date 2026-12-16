// `retention.*`, `postings.keep`, the keep filter, and an expired posting
// leaving and returning (D72), against a real Postgres named by
// TEST_DATABASE_URL (see test-db.ts). Without the variable these tests are
// skipped. Nothing is fetched.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { postingClassifications } from "@exporter/classify";
import type { StartedBy } from "@exporter/contract";
import {
	filterDismissals,
	filterPostings,
	filters,
	removePostings,
} from "@exporter/filters";
import {
	jobs,
	type Posting,
	postingOrigins,
	postings,
	rawPostings,
	type StorePlugin,
	storeRecords,
} from "@exporter/postings";
import { plugins, runs, sources } from "@exporter/runs";
import {
	createSubmission,
	submissionStages,
	submissions,
} from "@exporter/submissions";
import { call, ORPCError } from "@orpc/server";
import { eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createApp } from "../app.ts";
import { allowedHosts } from "../origin.ts";
import {
	createTestDatabase,
	TEST_DATABASE_URL,
	type TestDatabase,
} from "../test-db.ts";
import { testDeps, testSettings } from "../test-deps.ts";
import { createRouter } from "./index.ts";
import { linkFeedPostings } from "./postings.ts";

const pong = async () => ({ reply: "pong" as const, worker: "test" });
const as = (startedBy: StartedBy) => ({ context: { startedBy } });
const cli = as("cli");

const day = (n: number) => new Date(Date.UTC(2026, 10, n));
/** The sweep runs on day 20; the TTL is 7 days. */
const NOW = day(20);

async function failure(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	return error as ORPCError<string, { reason?: string } | undefined>;
}

if (!TEST_DATABASE_URL) {
	process.stderr.write(
		"retention.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

/** The greenhouse feed, as `storeRecords` takes a plugin. */
const greenhouse: StorePlugin = {
	name: "greenhouse.api",
	source: "greenhouse",
	normalize(raw): Posting {
		const record = raw as { id: string; title: string; description: string };
		return {
			source: "greenhouse",
			sourcePostingId: record.id,
			url: `https://example.com/${record.id}`,
			applyUrl: null,
			title: record.title,
			company: "Acme",
			locationText: "Remote",
			workplace: "remote",
			postedAt: null,
			postedPrecision: null,
			payMin: null,
			payMax: null,
			payCurrency: null,
			payText: null,
			description: record.description,
		};
	},
};

describe.skipIf(!TEST_DATABASE_URL)("retention (Postgres)", () => {
	let test_db: TestDatabase;
	let db: PostgresJsDatabase;

	beforeAll(async () => {
		test_db = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_retention_test_${process.pid}`,
		);
		db = test_db.db;
	});
	afterAll(async () => {
		await test_db?.drop();
	});
	beforeEach(async () => {
		await test_db.reset();
		await db.insert(plugins).values([
			{
				name: "greenhouse.api",
				source: "greenhouse",
				provider: "api",
				kind: "feed",
				enforcesRecordLimit: "free",
			},
			{
				name: "lever.api",
				source: "lever",
				provider: "api",
				kind: "feed",
				enforcesRecordLimit: "free",
			},
			{
				name: "linkedin.brightdata",
				source: "linkedin",
				provider: "brightdata",
				kind: "search",
				enforcesRecordLimit: "yes",
			},
		]);
		await db.insert(sources).values([
			{ name: "greenhouse", enabled: true },
			{ name: "lever", enabled: true },
			{ name: "linkedin", enabled: true },
		]);
	});

	function router(now: Date = NOW) {
		return createRouter(
			testDeps(pong, { db, settings: testSettings, now: () => now }),
		);
	}

	async function addFilter(title = "engineer") {
		const [row] = await db
			.insert(filters)
			.values({ title, workplace: "any", maxAgeDays: 5, cap: 10 })
			.returning();
		return row as typeof filters.$inferSelect;
	}

	/** A run of `plugin` that started at `startedAt`. */
	async function addRun(
		plugin: string,
		kind: "search" | "feed_sync" | "local_link",
		status: "ok" | "failed" | "running",
		startedAt: Date,
		filterId: number | null = null,
	) {
		const [run] = await db
			.insert(runs)
			.values({
				filterId,
				plugin,
				kind,
				startedBy: "cli",
				status,
				recordCap: 0,
				startedAt,
			})
			.returning();
		return (run as typeof runs.$inferSelect).id;
	}

	/** A posting last seen at `lastSeen`, with a payload and a classification. */
	async function addPosting(
		source: string,
		n: number,
		lastSeen: Date,
		fields: { keep?: boolean; title?: string } = {},
	) {
		const [job] = await db.insert(jobs).values({}).returning();
		const [row] = await db
			.insert(rawPostings)
			.values({
				source,
				sourcePostingId: `p${n}`,
				jobId: (job as { id: number }).id,
				url: `https://example.com/${n}`,
				title: fields.title ?? `Engineer ${n}`,
				company: "Acme",
				workplace: "remote",
				description: "Long description",
				firstSeenAt: day(1),
				lastSeenAt: lastSeen,
				keep: fields.keep ?? false,
			})
			.returning({ id: rawPostings.id });
		const id = (row as { id: number }).id;
		await db.insert(postingOrigins).values({
			plugin: `${source}.api`,
			sourcePostingId: `p${n}`,
			contentHash: `hash-${n}`,
			postingId: id,
			runId: 1,
			payload: { n },
			fetchedAt: lastSeen,
		});
		await db.insert(postingClassifications).values({
			postingId: id,
			version: 1,
			workplace: "remote",
			remoteScope: "unknown",
			brazil: "unverified",
			brazilReason: "",
			degree: "unknown",
			hiringModel: "unknown",
			seniority: "unknown",
			roleFamily: "other",
			skills: [],
			evidence: {},
			classifiedBy: {},
			confidence: {},
			needsJev: false,
			classifiedAt: lastSeen,
		});
		return id;
	}

	const link = (filterId: number, postingId: number, runId = 1) =>
		db
			.insert(filterPostings)
			.values({ filterId, postingId, firstRunId: runId });

	const rowOf = async (id: number) => {
		const [row] = await db
			.select()
			.from(rawPostings)
			.where(eq(rawPostings.id, id));
		return row as typeof rawPostings.$inferSelect;
	};
	const visible = async () =>
		(await db.select({ id: postings.id }).from(postings)).map((r) => r.id);

	describe("retention.get and retention.update", () => {
		test("the TTL is 7 days, changed by a person, kept to 1 to 365", async () => {
			const r = router();
			expect(await call(r.retention.get, {}, cli)).toEqual({ ttlDays: 7 });
			expect(
				await call(r.retention.update, { ttlDays: 14 }, as("page")),
			).toEqual({ ttlDays: 14 });
			expect(await call(r.retention.get, {}, as("mcp"))).toEqual({
				ttlDays: 14,
			});
			for (const bad of [0, 366, 1.5]) {
				await expect(
					call(r.retention.update, { ttlDays: bad }, cli),
				).rejects.toThrow();
			}
			expect(await call(r.retention.get, {}, cli)).toEqual({ ttlDays: 14 });
		});

		test("update is refused for chat, MCP, an agent and the schedule", async () => {
			for (const who of ["chat", "mcp", "schedule", "agent"] as const) {
				const refused = await failure(
					call(router().retention.update, { ttlDays: 3 }, as(who)),
				);
				expect(refused.code).toBe("FORBIDDEN");
				expect(refused.data?.reason).toBe("attended_only");
			}
			expect(await call(router().retention.get, {}, cli)).toEqual({
				ttlDays: 7,
			});
		});
	});

	describe("retention.sweep", () => {
		test("is refused for chat, MCP and an agent, and allowed for the page, the CLI and the schedule", async () => {
			for (const who of ["chat", "mcp", "agent"] as const) {
				const refused = await failure(
					call(router().retention.sweep, {}, as(who)),
				);
				expect(refused.code).toBe("FORBIDDEN");
				expect(refused.data?.reason).toBe("attended_only");
			}
			for (const who of ["page", "cli", "schedule"] as const) {
				expect(await call(router().retention.sweep, {}, as(who))).toEqual({
					ttlDays: 7,
					total: 0,
					bySource: [],
				});
			}
		});

		test("expires what the rules allow, per source, and says how many", async () => {
			await addRun("greenhouse.api", "feed_sync", "ok", day(19));
			await addRun("lever.api", "feed_sync", "ok", day(19));
			await db
				.update(sources)
				.set({ enabled: false })
				.where(eq(sources.name, "lever"));
			const old = await addPosting("greenhouse", 1, day(1));
			const old2 = await addPosting("greenhouse", 2, day(2));
			const kept = await addPosting("greenhouse", 3, day(1), { keep: true });
			const recent = await addPosting("greenhouse", 4, day(18));
			// A source that is off: never swept, though it has an ok run.
			const off = await addPosting("lever", 5, day(1));
			// A source with no fetch at all.
			const never = await addPosting("linkedin", 6, day(1));

			const result = await call(router().retention.sweep, {}, as("schedule"));
			expect(result).toEqual({
				ttlDays: 7,
				total: 2,
				bySource: [{ source: "greenhouse", expired: 2 }],
			});
			for (const id of [old, old2]) {
				expect((await rowOf(id)).expiredAt).toEqual(NOW);
			}
			for (const id of [kept, recent, off, never]) {
				expect((await rowOf(id)).expiredAt).toBeNull();
			}
		});

		test("counts only successful search and feed-sync runs that started after the row was last seen", async () => {
			const stale = await addPosting("greenhouse", 1, day(1));
			// Failed, still running, a local link, and a run that started before
			// the row was last seen: none of these shows the job is gone.
			await addRun("greenhouse.api", "feed_sync", "failed", day(19));
			await addRun("greenhouse.api", "feed_sync", "running", day(19));
			await addRun("greenhouse.api", "local_link", "ok", day(19));
			await addRun("greenhouse.api", "feed_sync", "ok", day(0));
			expect(await call(router().retention.sweep, {}, cli)).toMatchObject({
				total: 0,
			});
			expect((await rowOf(stale)).expiredAt).toBeNull();

			// A successful search run of the source counts as well.
			const search = await addPosting("linkedin", 2, day(1));
			await addRun("linkedin.brightdata", "search", "ok", day(19));
			expect(await call(router().retention.sweep, {}, cli)).toMatchObject({
				total: 1,
				bySource: [{ source: "linkedin", expired: 1 }],
			});
			expect((await rowOf(search)).expiredAt).toEqual(NOW);
			expect((await rowOf(stale)).expiredAt).toBeNull();

			await addRun("greenhouse.api", "feed_sync", "ok", day(19));
			expect(await call(router().retention.sweep, {}, cli)).toMatchObject({
				total: 1,
			});
			expect((await rowOf(stale)).expiredAt).toEqual(NOW);
		});

		test("follows the TTL setting", async () => {
			await addRun("greenhouse.api", "feed_sync", "ok", day(19));
			const id = await addPosting("greenhouse", 1, day(14));
			expect(await call(router().retention.sweep, {}, cli)).toMatchObject({
				total: 0,
			});
			await call(router().retention.update, { ttlDays: 5 }, cli);
			expect(await call(router().retention.sweep, {}, cli)).toMatchObject({
				ttlDays: 5,
				total: 1,
			});
			expect((await rowOf(id)).expiredAt).toEqual(NOW);
		});

		test("drops the description, payloads and links; keeps the row, classification and dismissals; hides it", async () => {
			await addRun("greenhouse.api", "feed_sync", "ok", day(19));
			const filter = await addFilter();
			const other = await addFilter("designer");
			const id = await addPosting("greenhouse", 1, day(1));
			const stays = await addPosting("greenhouse", 2, day(18));
			await link(filter.id, id);
			await link(filter.id, stays);
			// `other` dismissed it: the mark must outlive the expiry.
			await db.insert(filterDismissals).values({
				filterId: other.id,
				postingId: id,
			});
			expect(await visible()).toEqual([id, stays]);

			await call(router().retention.sweep, {}, cli);

			const row = await rowOf(id);
			expect(row).toMatchObject({
				id,
				source: "greenhouse",
				sourcePostingId: "p1",
				title: "Engineer 1",
				company: "Acme",
				description: "",
				firstSeenAt: day(1),
			});
			expect(row.expiredAt).toEqual(NOW);
			expect(
				await db
					.select()
					.from(postingOrigins)
					.where(eq(postingOrigins.postingId, id)),
			).toHaveLength(0);
			expect(
				await db
					.select()
					.from(filterPostings)
					.where(eq(filterPostings.postingId, id)),
			).toHaveLength(0);
			expect(
				await db
					.select()
					.from(filterDismissals)
					.where(eq(filterDismissals.postingId, id)),
			).toHaveLength(1);
			expect(
				await db
					.select()
					.from(postingClassifications)
					.where(eq(postingClassifications.postingId, id)),
			).toHaveLength(1);
			// The other row, last seen within the TTL, is untouched.
			expect((await rowOf(stays)).description).toBe("Long description");

			// No view shows it.
			expect(await visible()).toEqual([stays]);
			const r = router();
			expect(
				(await call(r.postings.list, {}, cli)).postings.map((p) => p.id),
			).toEqual([stays]);
			expect((await failure(call(r.postings.get, { id }, cli))).code).toBe(
				"NOT_FOUND",
			);
			expect(
				(await failure(call(r.postings.keep, { id, keep: true }, cli))).code,
			).toBe("NOT_FOUND");
			const classified = await db.execute<{ posting_id: number }>(
				sql`select posting_id from visible_classifications order by posting_id`,
			);
			expect([...classified].map((c) => c.posting_id)).toEqual([stays]);
			const visibleJobs = await db.execute<{ id: number }>(
				sql`select id from visible_jobs`,
			);
			expect([...visibleJobs]).toHaveLength(1);
		});
	});

	describe("a posting that expired and is listed again", () => {
		test("keeps its ID and classification, is not new, is linked again, and a dismissed pair stays dismissed", async () => {
			await addRun("greenhouse.api", "feed_sync", "ok", day(19));
			const kept = await addFilter("engineer");
			const dismissing = await addFilter("engineer");
			const id = await addPosting("greenhouse", 1, day(1));
			await link(kept.id, id);
			await link(dismissing.id, id);
			// `dismissing` removes the posting: it is unlinked and dismissed.
			await removePostings(db, dismissing.id);
			await call(router().retention.sweep, {}, cli);
			expect((await rowOf(id)).expiredAt).toEqual(NOW);
			expect(await visible()).toEqual([]);

			// While expired, linking the source's stored rows skips it.
			const runId = await addRun("greenhouse.api", "local_link", "ok", day(20));
			expect(
				await linkFeedPostings(db, {
					filter: kept,
					source: "greenhouse",
					runId,
				}),
			).toBe(0);

			// The source lists it again.
			const syncRun = await addRun(
				"greenhouse.api",
				"feed_sync",
				"ok",
				day(21),
			);
			const stored = await storeRecords(db, {
				plugin: greenhouse,
				runId: syncRun,
				records: [{ id: "p1", title: "Engineer 1", description: "Fresh text" }],
				now: day(21),
			});
			expect(stored).toMatchObject({ newPostings: 0, postingIds: [id] });
			expect(await rowOf(id)).toMatchObject({
				id,
				description: "Fresh text",
				expiredAt: null,
				lastSeenAt: day(21),
			});
			expect(await db.select().from(jobs)).toHaveLength(1);

			// The normal link step links it to the filter that kept it, and not
			// to the one that dismissed it.
			for (const filter of [kept, dismissing]) {
				await linkFeedPostings(db, {
					filter,
					source: "greenhouse",
					runId: syncRun,
				});
			}
			const links = await db.select().from(filterPostings);
			expect(links.map((l) => [l.filterId, l.postingId])).toEqual([
				[kept.id, id],
			]);
			expect(await visible()).toEqual([id]);

			// Its classification never left: the classifier has nothing to redo.
			const [classification] = await db
				.select()
				.from(postingClassifications)
				.where(eq(postingClassifications.postingId, id));
			expect(classification).toMatchObject({ postingId: id, version: 1 });
		});
	});

	describe("postings.keep", () => {
		test("keeps and unkeeps a posting, which an agent may do, and the list shows and filters it", async () => {
			const filter = await addFilter();
			const a = await addPosting("greenhouse", 1, day(18));
			const b = await addPosting("greenhouse", 2, day(18));
			await link(filter.id, a);
			await link(filter.id, b);
			const r = router();

			for (const who of ["mcp", "chat", "page"] as const) {
				expect(
					await call(r.postings.keep, { id: a, keep: true }, as(who)),
				).toEqual({ id: a, keep: true });
				expect(
					await call(r.postings.keep, { id: a, keep: false }, as(who)),
				).toEqual({ id: a, keep: false });
			}
			await call(r.postings.keep, { id: a, keep: true }, as("mcp"));
			expect((await rowOf(a)).keep).toBe(true);

			const all = await call(r.postings.list, {}, cli);
			expect(all.postings.map((p) => [p.id, p.keep]).sort()).toEqual([
				[a, true],
				[b, false],
			]);
			const yes = await call(r.postings.list, { keep: "yes" }, cli);
			expect(yes.postings.map((p) => p.id)).toEqual([a]);
			expect(yes.total).toBe(1);
			const no = await call(r.postings.list, { keep: "no" }, cli);
			expect(no.postings.map((p) => p.id)).toEqual([b]);
			const detail = await call(r.postings.get, { id: a }, cli);
			expect(detail.posting.keep).toBe(true);
		});

		test("refuses an ID that is not a posting: unknown, or no enabled filter links it", async () => {
			const unlinked = await addPosting("greenhouse", 1, day(18));
			for (const id of [999, unlinked]) {
				const error = await failure(
					call(router().postings.keep, { id, keep: true }, cli),
				);
				expect(error.code).toBe("NOT_FOUND");
			}
			expect((await rowOf(unlinked)).keep).toBe(false);
		});

		test("never expires a posting a submission points at, whatever its stage; the same row expires with none", async () => {
			await addRun("greenhouse.api", "feed_sync", "ok", day(19));
			const draft = await addPosting("greenhouse", 1, day(1));
			const rejected = await addPosting("greenhouse", 2, day(1));
			const none = await addPosting("greenhouse", 3, day(1));
			const submit = (postingId: number | null) =>
				createSubmission(
					db,
					{
						postingId,
						title: "Engineer",
						companyName: "Acme",
						setBy: "user",
					},
					NOW,
				);
			await submit(draft);
			const second = await submit(rejected);
			await db.insert(submissionStages).values({
				submissionId: second,
				stage: "rejected",
				enteredAt: NOW,
				setBy: "user",
			});
			// A submission with no posting protects nothing.
			await submit(null);

			expect(await call(router().retention.sweep, {}, cli)).toEqual({
				ttlDays: 7,
				total: 1,
				bySource: [{ source: "greenhouse", expired: 1 }],
			});
			expect((await rowOf(none)).expiredAt).toEqual(NOW);
			for (const id of [draft, rejected]) {
				const row = await rowOf(id);
				expect(row.expiredAt).toBeNull();
				expect(row.description).toBe("Long description");
				expect(row.keep).toBe(false);
			}
		});

		test("a kept posting is not expired, and stays kept when unkept and swept later", async () => {
			await addRun("greenhouse.api", "feed_sync", "ok", day(19));
			const filter = await addFilter();
			const id = await addPosting("greenhouse", 1, day(1));
			await link(filter.id, id);
			const r = router();
			await call(r.postings.keep, { id, keep: true }, cli);
			expect(await call(r.retention.sweep, {}, cli)).toMatchObject({
				total: 0,
			});
			expect(await visible()).toEqual([id]);
			await call(r.postings.keep, { id, keep: false }, cli);
			expect(await call(r.retention.sweep, {}, cli)).toMatchObject({
				total: 1,
			});
		});
	});

	describe("sources.list", () => {
		test("does not count a posting with a submission as expiring", async () => {
			await addRun("greenhouse.api", "feed_sync", "ok", day(19));
			const held = await addPosting("greenhouse", 1, day(1));
			await addPosting("greenhouse", 2, day(1));
			await createSubmission(
				db,
				{
					postingId: held,
					title: "Engineer",
					companyName: "Acme",
					setBy: "user",
				},
				NOW,
			);
			const { sources: listed } = await call(router().sources.list, {}, cli);
			expect(listed.find((s) => s.name === "greenhouse")?.counts).toEqual({
				raw: 2,
				postings: 0,
				expiring: 1,
			});
		});

		test("counts only live rows as stored, and says how many are past the TTL", async () => {
			await addRun("greenhouse.api", "feed_sync", "ok", day(19));
			await addPosting("greenhouse", 1, day(1));
			await addPosting("greenhouse", 2, day(2));
			await addPosting("greenhouse", 3, day(1), { keep: true });
			await addPosting("greenhouse", 4, day(18));
			const r = router();
			const count = async () => {
				const { sources: listed } = await call(r.sources.list, {}, cli);
				return listed.find((s) => s.name === "greenhouse")?.counts;
			};
			expect(await count()).toEqual({ raw: 4, postings: 0, expiring: 2 });
			await call(r.retention.sweep, {}, cli);
			// Expired rows are not stored rows; nothing is past the TTL any more.
			expect(await count()).toEqual({ raw: 2, postings: 0, expiring: 0 });
			await call(r.retention.update, { ttlDays: 1 }, cli);
			expect(await count()).toEqual({ raw: 2, postings: 0, expiring: 1 });
		});
	});

	describe("linking a stored posting to a submission (L17)", () => {
		/** A Greenhouse row of the acmebank board, stored but linked to no filter. */
		async function boardPosting(n: number, jobId: string, lastSeen = day(1)) {
			const id = await addPosting("greenhouse", n, lastSeen, {
				title: "Pessoa Especialista de Plataforma",
			});
			await db
				.update(rawPostings)
				.set({
					sourcePostingId: `acmebank:${jobId}`,
					url: `https://job-boards.greenhouse.io/acmebank/jobs/${jobId}`,
					description: "Kubernetes, Terraform, observability",
				})
				.where(eq(rawPostings.id, id));
			return id;
		}
		const handEntered = (formUrl: string) =>
			createSubmission(
				db,
				{ title: "Platform", companyName: "Acme Bank", formUrl, setBy: "user" },
				NOW,
			);

		test("finds a posting no filter matches by the form link, links it, and postings.get reads its description", async () => {
			const posting = await boardPosting(1, "4000000001");
			const other = await boardPosting(2, "4000000002");
			const filter = await addFilter();
			await link(filter.id, other);
			const formUrl =
				"https://job-boards.greenhouse.io/acmebank/jobs/4000000001";
			const submission = await handEntered(formUrl);
			const r = router();
			const mcp = as("mcp");

			// Not in the view, so neither in the list nor readable by ID yet.
			expect(await visible()).toEqual([other]);
			expect(
				(await failure(call(r.postings.get, { id: posting }, mcp))).code,
			).toBe("NOT_FOUND");

			expect(await call(r.postings.findByUrl, { url: formUrl }, mcp)).toEqual({
				postings: [
					{
						id: posting,
						source: "greenhouse",
						title: "Pessoa Especialista de Plataforma",
						company: "Acme",
						url: formUrl,
						applyUrl: null,
						matchedBy: "ats",
						matchesFilter: false,
						expired: false,
						submissionIds: [],
					},
				],
			});
			const [matched] = (
				await call(
					r.postings.findByUrl,
					{ url: "https://job-boards.greenhouse.io/acmebank/jobs/4000000002" },
					mcp,
				)
			).postings;
			expect(matched?.matchesFilter).toBe(true);

			const updated = await call(
				r.submissions.update,
				{ id: submission, postingId: posting },
				mcp,
			);
			expect(updated.postingId).toBe(posting);
			const read = await call(r.postings.get, { id: posting }, mcp);
			expect(read.posting.description).toBe(
				"Kubernetes, Terraform, observability",
			);
			const again = await call(r.postings.findByUrl, { url: formUrl }, mcp);
			expect(again.postings[0]?.submissionIds).toEqual([submission]);

			// Over HTTP the static route wins over /postings/{id}.
			const app = createApp({
				...testDeps(pong, { db, settings: testSettings, now: () => NOW }),
				allowedHosts: allowedHosts(4400),
			});
			const response = await app.fetch(
				new Request(
					`http://localhost:4400/api/postings/by-url?url=${encodeURIComponent(formUrl)}`,
					{
						headers: { host: "localhost:4400", "x-exporter-started-by": "cli" },
					},
				),
			);
			expect(response.status).toBe(200);
			expect(
				(
					(await response.json()) as { postings: { id: number }[] }
				).postings.map((p) => p.id),
			).toEqual([posting]);

			// null removes the link.
			const unlinked = await call(
				r.submissions.update,
				{ id: submission, postingId: null },
				mcp,
			);
			expect(unlinked.postingId).toBeNull();
		});

		test("refuses an unknown or expired posting and leaves the submission as it was", async () => {
			const expired = await boardPosting(1, "4000000003");
			await db
				.update(rawPostings)
				.set({ expiredAt: day(10), description: "" })
				.where(eq(rawPostings.id, expired));
			const submission = await handEntered(
				"https://job-boards.greenhouse.io/acmebank/jobs/4000000003",
			);
			const r = router();
			const unknown = await failure(
				call(r.submissions.update, { id: submission, postingId: 99_999 }, cli),
			);
			expect(unknown.code).toBe("NOT_FOUND");
			const gone = await failure(
				call(r.submissions.update, { id: submission, postingId: expired }, cli),
			);
			expect(gone.code).toBe("BAD_REQUEST");
			expect(gone.message).toContain("expired");
			const found = await call(
				r.postings.findByUrl,
				{ url: "https://job-boards.greenhouse.io/acmebank/jobs/4000000003" },
				cli,
			);
			expect(found.postings[0]?.expired).toBe(true);
			const [row] = await db
				.select({ postingId: submissions.postingId })
				.from(submissions)
				.where(eq(submissions.id, submission));
			expect(row?.postingId).toBeNull();
		});

		test("a posting linked by update never expires; unlinked, it does", async () => {
			await addRun("greenhouse.api", "feed_sync", "ok", day(19));
			const posting = await boardPosting(1, "4000000004");
			const submission = await handEntered(
				"https://job-boards.greenhouse.io/acmebank/jobs/4000000004",
			);
			await call(
				router().submissions.update,
				{ id: submission, postingId: posting },
				cli,
			);
			expect((await call(router().retention.sweep, {}, cli)).total).toBe(0);
			expect((await rowOf(posting)).expiredAt).toBeNull();
			await call(
				router().submissions.update,
				{ id: submission, postingId: null },
				cli,
			);
			expect((await call(router().retention.sweep, {}, cli)).total).toBe(1);
			expect((await rowOf(posting)).expiredAt).toEqual(NOW);
		});
	});
});
