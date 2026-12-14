// Schedules: `reconcile` against an in-memory store, and the whole
// rewrite (database to Temporal) against a real Postgres named by
// TEST_DATABASE_URL and Temporal's test environment (never the live server).

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { TASK_QUEUE, WORKFLOWS } from "@exporter/contract/workflows";
import { filters } from "@exporter/filters";
import { plugins, sources } from "@exporter/runs";
import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { eq } from "drizzle-orm";
import {
	createSchedules,
	type DesiredSchedule,
	desiredSchedule,
	desiredSchedules,
	type ExistingSchedule,
	readFeedSyncIntervalHours,
	reconcile,
	type ScheduleStore,
	SWEEP_CRON,
	SWEEP_SCHEDULE_ID,
	scheduledAgents,
	staggered,
	targetOf,
} from "./schedules.ts";
import {
	createTestDatabase,
	TEST_DATABASE_URL,
	type TestDatabase,
} from "./test-db.ts";

const TZ = "America/Sao_Paulo";

/** A store holding Schedules in a map, recording each call. */
function memoryStore(initial: ExistingSchedule[] = []) {
	const held = new Map(initial.map((s) => [s.id, s]));
	const calls: string[] = [];
	const store: ScheduleStore = {
		async list() {
			return [...held.values()];
		},
		async get(id) {
			return held.get(id);
		},
		async create(schedule: DesiredSchedule) {
			calls.push(`create ${schedule.id}`);
			held.set(schedule.id, {
				id: schedule.id,
				fingerprint: schedule.fingerprint,
				nextRunAt: null,
			});
		},
		async delete(id) {
			calls.push(`delete ${id}`);
			held.delete(id);
		},
	};
	return { store, held, calls };
}

describe("reconcile", () => {
	const daily = desiredSchedule(
		{ kind: "filter", filterId: 1 },
		{ cron: "0 8 * * *" },
		TZ,
	);
	const feed = desiredSchedule(
		{ kind: "feed", plugin: "remotive.api" },
		{ everyHours: 24 },
		TZ,
	);

	test("creates the missing, replaces the changed, deletes the rest", async () => {
		const { store, calls } = memoryStore([
			{ id: daily.id, fingerprint: "old", nextRunAt: null },
			{ id: "exporter-search-9", fingerprint: "x", nextRunAt: null },
		]);
		const result = await reconcile([daily, feed], store);
		expect(result).toEqual({
			created: [feed.id],
			replaced: [daily.id],
			deleted: ["exporter-search-9"],
			errors: [],
		});
		expect(calls).toEqual([
			`delete ${daily.id}`,
			`create ${daily.id}`,
			`create ${feed.id}`,
			"delete exporter-search-9",
		]);
	});

	test("leaves an unchanged Schedule alone", async () => {
		const { store, calls } = memoryStore();
		await reconcile([daily, feed], store);
		calls.length = 0;
		const again = await reconcile([daily, feed], store);
		expect(again).toEqual({
			created: [],
			replaced: [],
			deleted: [],
			errors: [],
		});
		expect(calls).toEqual([]);
	});

	test("one Schedule that fails does not stop the others", async () => {
		const { store, held } = memoryStore();
		const create = store.create;
		store.create = async (s) => {
			if (s.id === daily.id) throw new Error("bad spec");
			await create(s);
		};
		const result = await reconcile([daily, feed], store);
		expect(result.errors).toEqual([`${daily.id}: bad spec`]);
		expect([...held.keys()]).toEqual([feed.id]);
	});

	test("a changed cron or interval changes the fingerprint", () => {
		const other = desiredSchedule(
			{ kind: "filter", filterId: 1 },
			{ cron: "0 9 * * *" },
			TZ,
		);
		expect(other.fingerprint).not.toBe(daily.fingerprint);
		expect(other.id).toBe(daily.id);
	});
});

describe("feed schedules", () => {
	test("are spread evenly over the interval", () => {
		const made = staggered(["a.api", "b.api", "c.api", "d.api"], {
			feedSyncIntervalHours: 24,
			timeZone: TZ,
		});
		expect(made.map((s) => s.spec)).toEqual([
			"every 24h",
			"every 24h +360m",
			"every 24h +720m",
			"every 24h +1080m",
		]);
		expect(made[1]?.options.spec).toEqual({
			intervals: [{ every: "24h", offset: "360m" }],
		});
	});
});

describe("schedule IDs and settings", () => {
	test("an ID names its target, and only ours do", () => {
		expect(targetOf("exporter-filter-12")).toEqual({
			kind: "filter",
			filterId: 12,
		});
		expect(targetOf("exporter-feed-himalayas.api")).toEqual({
			kind: "feed",
			plugin: "himalayas.api",
		});
		expect(targetOf("exporter-sweep")).toEqual({ kind: "sweep" });
		expect(targetOf("exporter-agent-company-brief")).toEqual({
			kind: "agent",
			agent: "company-brief",
		});
		expect(targetOf("someone-else")).toBeUndefined();
	});

	test("agent files get Schedules only when agents are on and run in sandboxes (S75)", () => {
		const known = new Map([["submissions.get", { attendedOnly: false }]]);
		expect(
			scheduledAgents(
				{ agentsEnabled: true, agentsDir: "/a", runtime: "substrate" },
				known,
			),
		).toEqual({ dir: "/a", operations: known });
		expect(
			scheduledAgents(
				{ agentsEnabled: true, agentsDir: "/a", runtime: "local" },
				known,
			),
		).toBeUndefined();
		expect(
			scheduledAgents({ agentsEnabled: true, agentsDir: "/a" }, known),
		).toBeUndefined();
		expect(
			scheduledAgents(
				{ agentsEnabled: false, agentsDir: "/a", runtime: "substrate" },
				known,
			),
		).toBeUndefined();
	});

	test("the retention sweep fires once a day through the scheduled-run workflow", () => {
		const sweep = desiredSchedule({ kind: "sweep" }, { cron: SWEEP_CRON }, TZ);
		expect(sweep.id).toBe("exporter-sweep");
		expect(sweep.id).toBe(SWEEP_SCHEDULE_ID);
		expect(sweep.spec).toBe("30 3 * * *");
		expect(sweep.options.action).toMatchObject({
			type: "startWorkflow",
			workflowType: WORKFLOWS.scheduledRun,
			args: [{ kind: "sweep" }],
		});
		expect(sweep.options.spec).toEqual({
			cronExpressions: ["30 3 * * *"],
			timezone: TZ,
		});
	});

	test("FEED_SYNC_INTERVAL_HOURS defaults to 24 and is checked", () => {
		expect(readFeedSyncIntervalHours({})).toBe(24);
		expect(readFeedSyncIntervalHours({ FEED_SYNC_INTERVAL_HOURS: "6" })).toBe(
			6,
		);
		expect(() =>
			readFeedSyncIntervalHours({ FEED_SYNC_INTERVAL_HOURS: "0" }),
		).toThrow('Invalid environment variable FEED_SYNC_INTERVAL_HOURS: "0"');
	});
});

describe.skipIf(!TEST_DATABASE_URL)("schedules (Postgres and Temporal)", () => {
	let testDb: TestDatabase;
	let env: TestWorkflowEnvironment;

	beforeAll(async () => {
		testDb = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_schedules_test_${process.pid}`,
		);
		env = await TestWorkflowEnvironment.createLocal();
	}, 60_000);

	afterAll(async () => {
		await env?.teardown();
		await testDb?.drop();
	});

	beforeEach(async () => {
		await testDb.reset();
		for await (const s of env.client.schedule.list()) {
			await env.client.schedule.getHandle(s.scheduleId).delete();
		}
	});

	function schedules(client = async () => env.client) {
		const logged: Record<string, unknown>[] = [];
		return {
			logged,
			schedules: createSchedules({
				db: testDb.db,
				settings: {
					timeZone: TZ,
					feedSyncIntervalHours: 24,
					blockedPlugins: ["fake.local"],
				},
				client,
				log: (entry) => logged.push(entry),
			}),
		};
	}

	async function addFilter(schedule: string | null, enabled = true) {
		const [row] = await testDb.db
			.insert(filters)
			.values({
				title: "SRE",
				workplace: "remote",
				schedule,
				maxAgeDays: 5,
				cap: 10,
				enabled,
			})
			.returning();
		return row as typeof filters.$inferSelect;
	}

	test("wants the daily sweep even when there is nothing else", async () => {
		const wanted = await desiredSchedules(testDb.db, {
			timeZone: TZ,
			feedSyncIntervalHours: 24,
			blockedPlugins: [],
		});
		expect(wanted.map((s) => s.id)).toEqual(["exporter-sweep"]);
		expect(wanted[0]?.target).toEqual({ kind: "sweep" });
	});

	test("wants one Schedule per valid agent file with a schedule (S75)", async () => {
		const dir = await mkdtemp(path.join(tmpdir(), "agents-"));
		try {
			const file = (name: string, extra: string) =>
				writeFile(
					path.join(dir, `${name}.yaml`),
					`name: ${name}\ndescription: d\ninstructions: i\n${extra}`,
				);
			await file(
				"morning-notes",
				"schedule:\n  cron: '0 8 * * 1-5'\n  message: Prepare notes.\n",
			);
			await file("no-schedule", "webhook: true\n");
			await file(
				"broken",
				"tools: [submissions.submit]\nschedule: { cron: '0 9 * * *', message: m }\n",
			);
			const known = new Map([["submissions.submit", { attendedOnly: true }]]);
			const settings = {
				timeZone: TZ,
				feedSyncIntervalHours: 24,
				blockedPlugins: [],
			};
			const wanted = await desiredSchedules(testDb.db, {
				...settings,
				agents: { dir, operations: known },
			});
			expect(wanted.map((s) => s.id)).toEqual([
				"exporter-sweep",
				"exporter-agent-morning-notes",
			]);
			const agent = wanted[1] as DesiredSchedule;
			expect(agent.target).toEqual({ kind: "agent", agent: "morning-notes" });
			expect(agent.options.spec).toEqual({
				cronExpressions: ["0 8 * * 1-5"],
				timezone: TZ,
			});
			expect(agent.options.policies?.overlap).toBe(ScheduleOverlapPolicy.SKIP);
			// Without `agents` (the local runtime), no agent gets one.
			expect(
				(await desiredSchedules(testDb.db, settings)).map((s) => s.id),
			).toEqual(["exporter-sweep"]);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("writes one Schedule per scheduled filter and per feed, and keeps them in step", async () => {
		const scheduled = await addFilter("0 8 * * *");
		await addFilter(null);
		await addFilter("0 9 * * *", false);
		await testDb.db.insert(plugins).values([
			{
				name: "remotive.api",
				source: "remotive",
				provider: "api",
				kind: "feed",
			},
			{ name: "fake.local", source: "fake", provider: "local", kind: "feed" },
			{
				name: "linkedin.brightdata",
				source: "linkedin",
				provider: "brightdata",
				kind: "search",
			},
			// A feed whose source is off gets no Schedule.
			{
				name: "remoteok.api",
				source: "remoteok",
				provider: "api",
				kind: "feed",
			},
		]);
		await testDb.db.insert(sources).values([
			{ name: "remotive", enabled: true },
			{ name: "fake", enabled: true },
			{ name: "linkedin", enabled: true },
			{ name: "remoteok", enabled: false },
		]);
		// Not ours: left alone.
		await env.client.schedule.create({
			scheduleId: "someone-else",
			spec: { intervals: [{ every: "1h" }] },
			action: {
				type: "startWorkflow",
				workflowType: WORKFLOWS.ping,
				taskQueue: TASK_QUEUE,
				args: [],
			},
		});

		const { schedules: s } = schedules();
		const first = await s.reconcile();
		expect(first.created.sort()).toEqual([
			"exporter-feed-remotive.api",
			`exporter-filter-${scheduled.id}`,
			"exporter-sweep",
		]);

		const described = await env.client.schedule
			.getHandle(`exporter-filter-${scheduled.id}`)
			.describe();
		expect(described.action).toMatchObject({
			type: "startWorkflow",
			workflowType: WORKFLOWS.scheduledRun,
			taskQueue: TASK_QUEUE,
			args: [{ kind: "filter", filterId: scheduled.id }],
		});
		expect(described.spec.timezone).toBe(TZ);
		expect(described.policies.overlap).toBe("SKIP");
		expect(described.info.nextActionTimes.length).toBeGreaterThan(0);

		// Nothing changed: nothing written.
		expect(await s.reconcile()).toMatchObject({
			created: [],
			replaced: [],
			deleted: [],
		});

		// A changed schedule is replaced; a removed one is deleted.
		await testDb.db
			.update(filters)
			.set({ schedule: "0 */12 * * *" })
			.where(eq(filters.id, scheduled.id));
		expect((await s.reconcile()).replaced).toEqual([
			`exporter-filter-${scheduled.id}`,
		]);
		await testDb.db
			.update(filters)
			.set({ schedule: null })
			.where(eq(filters.id, scheduled.id));
		// The sweep Schedule is always wanted: it is not deleted.
		expect((await s.reconcile()).deleted).toEqual([
			`exporter-filter-${scheduled.id}`,
		]);
		const other = await env.client.schedule
			.getHandle("someone-else")
			.describe();
		expect(other.scheduleId).toBe("someone-else");
	}, 60_000);

	test("lists the app's Schedules with when each fires next", async () => {
		const scheduled = await addFilter("@daily");
		const { schedules: s } = schedules();
		await s.reconcile();
		// The list is read from Temporal's visibility store, which may lag.
		let listed = await s.list();
		for (let i = 0; i < 50 && listed.schedules.length < 2; i++) {
			await Bun.sleep(100);
			listed = await s.list();
		}
		expect(listed.error).toBeNull();
		expect(listed.schedules).toEqual([
			{
				id: `exporter-filter-${scheduled.id}`,
				kind: "filter",
				filterId: scheduled.id,
				plugin: null,
				agent: null,
				spec: "@daily",
				nextRunAt: expect.any(String),
			},
			{
				id: "exporter-sweep",
				kind: "sweep",
				filterId: null,
				plugin: null,
				agent: null,
				spec: SWEEP_CRON,
				nextRunAt: expect.any(String),
			},
		]);
	}, 60_000);

	test("a change made while Temporal was down is written once it is back", async () => {
		const scheduled = await addFilter("0 8 * * *");
		let up = false;
		const { schedules: s, logged } = schedules(async () => {
			if (!up) throw new Error("Temporal is down");
			return env.client;
		});

		await expect(s.reconcile()).rejects.toThrow("Temporal is down");
		s.changed();
		await Bun.sleep(50);
		expect(logged).toContainEqual({
			event: "schedules.reconcile_failed",
			error: "Temporal is down",
		});
		expect((await s.list()).error).toBe("Temporal is down");

		up = true;
		expect((await s.reconcile()).created.sort()).toEqual([
			`exporter-filter-${scheduled.id}`,
			"exporter-sweep",
		]);
	}, 60_000);
});
