// Rewrites Temporal Schedules from the database. See "Schedules" in
// docs/designs/exporter-v1.md.
//
// The `filters` table is the source of truth for filter schedules, and the
// `plugins` table plus `FEED_SYNC_INTERVAL_HOURS` for feed syncs. `reconcile`
// compares what should exist with the Schedules Temporal holds (only those
// whose ID starts with `exporter-`): it creates the missing ones, replaces the
// changed ones and deletes the rest. It runs when the API starts, after any
// filter change, and every few minutes, so a change made while Temporal was
// down is repaired once it is back.
//
// Every Schedule starts `scheduledRunWorkflow`, which asks the API to run the
// filter or sync the feed as `schedule`: the same admit step as the page. The
// one exception is `exporter-sweep`, once a day, which asks the API to expire
// old postings (`retention.sweep`, "Retention" in the design). Under the
// substrate runtime with agents on, each valid agent file with a `schedule`
// gets `exporter-agent-<name>`, which asks the API to start a sandbox chat
// of that agent (`agents.chats.create`, S75 in docs/designs/substrate-agents.md).
// Missed runs are skipped (catch-up window of one minute), and a run does not
// start while the last one is unfinished (overlap SKIP; the admit step also
// refuses a second unfinished run of a filter and plugin).

import { type KnownOperations, readAgents } from "@exporter/agents";
import type { Schedule, SchedulesListOutput } from "@exporter/contract";
import {
	type ScheduledRunWorkflowArgs,
	TASK_QUEUE,
	WORKFLOWS,
} from "@exporter/contract/workflows";
import { filters } from "@exporter/filters";
import { plugins, sources } from "@exporter/runs";
import {
	type Client,
	ScheduleAlreadyRunning,
	ScheduleNotFoundError,
	type ScheduleOptions,
	ScheduleOverlapPolicy,
} from "@temporalio/client";
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { type AgentSettings, ConfigError, type Env } from "./config.ts";

/** Every Schedule this app keeps has an ID starting with this. */
export const SCHEDULE_PREFIX = "exporter-";
/** The memo key holding what a Schedule was made from. */
const FINGERPRINT = "exporterFingerprint";
export const DEFAULT_FEED_SYNC_INTERVAL_HOURS = 24;
/** How often `start` reconciles on its own, besides after changes. */
export const RECONCILE_EVERY_MS = 10 * 60 * 1000;

/** `FEED_SYNC_INTERVAL_HOURS`: a whole number from 1 to 720; default 24. */
export function readFeedSyncIntervalHours(env: Env = process.env): number {
	const raw = env.FEED_SYNC_INTERVAL_HOURS?.trim();
	if (!raw) return DEFAULT_FEED_SYNC_INTERVAL_HOURS;
	const hours = Number(raw);
	if (!/^\d+$/.test(raw) || hours < 1 || hours > 720) {
		throw new ConfigError(
			`Invalid environment variable FEED_SYNC_INTERVAL_HOURS: "${raw}" is not a whole number from 1 to 720`,
		);
	}
	return hours;
}

export type ScheduleSettings = {
	/** The zone cron expressions are read in (`APP_TIMEZONE`). */
	timeZone: string;
	feedSyncIntervalHours: number;
	/** Plugins the API never runs; they get no feed schedule. */
	blockedPlugins: readonly string[];
	/**
	 * Where agent files are read for their `schedule`: set only when agents
	 * are on and run in sandboxes (`AGENTS_RUNTIME=substrate`); unset, no
	 * agent gets a Schedule.
	 */
	agents?: { dir: string; operations: KnownOperations };
};

/** One Schedule that should exist. */
export type DesiredSchedule = {
	id: string;
	target: ScheduledRunWorkflowArgs;
	/** The cron expression, or `every 24h`. */
	spec: string;
	/** What the Schedule is made from; a change means it is replaced. */
	fingerprint: string;
	options: ScheduleOptions;
};

/** The ID of the one daily retention-sweep Schedule. */
export const SWEEP_SCHEDULE_ID = `${SCHEDULE_PREFIX}sweep`;
/** When the sweep fires, in the app's time zone: once a day, at night. */
export const SWEEP_CRON = "30 3 * * *";

export function scheduleId(target: ScheduledRunWorkflowArgs): string {
	if (target.kind === "sweep") return SWEEP_SCHEDULE_ID;
	if (target.kind === "agent") return `${SCHEDULE_PREFIX}agent-${target.agent}`;
	return target.kind === "filter"
		? `${SCHEDULE_PREFIX}filter-${target.filterId}`
		: `${SCHEDULE_PREFIX}feed-${target.plugin}`;
}

/** The Schedule for `target`, firing on a cron expression or an interval. */
export function desiredSchedule(
	target: ScheduledRunWorkflowArgs,
	when:
		| { cron: string }
		| {
				everyHours: number;
				/** Minutes into each interval it fires at, to spread feeds out. */
				offsetMinutes?: number;
		  },
	timeZone: string,
): DesiredSchedule {
	const id = scheduleId(target);
	const offset =
		"everyHours" in when && when.offsetMinutes ? when.offsetMinutes : 0;
	const spec =
		"cron" in when
			? { cronExpressions: [when.cron], timezone: timeZone }
			: {
					intervals: [
						{
							every: `${when.everyHours}h` as const,
							...(offset > 0 ? { offset: `${offset}m` as const } : {}),
						},
					],
				};
	const fingerprint = JSON.stringify({
		v: 1,
		spec,
		workflowType: WORKFLOWS.scheduledRun,
		taskQueue: TASK_QUEUE,
		target,
	});
	return {
		id,
		target,
		spec:
			"cron" in when
				? when.cron
				: `every ${when.everyHours}h${offset > 0 ? ` +${offset}m` : ""}`,
		fingerprint,
		options: {
			scheduleId: id,
			spec,
			action: {
				type: "startWorkflow",
				workflowType: WORKFLOWS.scheduledRun,
				taskQueue: TASK_QUEUE,
				// Temporal adds the fire time to this.
				workflowId: id,
				args: [target],
			},
			policies: {
				overlap: ScheduleOverlapPolicy.SKIP,
				catchupWindow: "1 minute",
			},
			memo: { [FINGERPRINT]: fingerprint },
		},
	};
}

/**
 * What should exist: one Schedule per enabled filter with a schedule, one
 * per loaded, unblocked feed plugin of a source that is on, the daily
 * retention sweep (always), and one per valid agent file with a `schedule`
 * when `settings.agents` is set.
 */
export async function desiredSchedules(
	db: PostgresJsDatabase,
	settings: ScheduleSettings,
): Promise<DesiredSchedule[]> {
	const scheduled = await db
		.select({ id: filters.id, schedule: filters.schedule })
		.from(filters)
		.where(and(isNotNull(filters.schedule), eq(filters.enabled, true)))
		.orderBy(asc(filters.id));
	// Only a source that is on is synced on a schedule.
	const feeds = await db
		.select({ name: plugins.name })
		.from(plugins)
		.innerJoin(
			sources,
			and(eq(sources.name, plugins.source), eq(sources.enabled, true)),
		)
		.where(and(eq(plugins.kind, "feed"), isNull(plugins.loadError)))
		.orderBy(asc(plugins.name));
	return [
		...scheduled.map((s) =>
			desiredSchedule(
				{ kind: "filter", filterId: s.id },
				{ cron: s.schedule as string },
				settings.timeZone,
			),
		),
		...staggered(
			feeds
				.map((f) => f.name)
				.filter((name) => !settings.blockedPlugins.includes(name)),
			settings,
		),
		desiredSchedule({ kind: "sweep" }, { cron: SWEEP_CRON }, settings.timeZone),
		...(await agentSchedules(settings)),
	];
}

/**
 * Where agent files are read for their `schedule`s: only when agents are on
 * and run in sandboxes (S75); undefined otherwise, so no agent gets a Schedule.
 */
export function scheduledAgents(
	settings: AgentSettings,
	operations: KnownOperations,
): ScheduleSettings["agents"] {
	return settings.agentsEnabled && settings.runtime === "substrate"
		? { dir: settings.agentsDir, operations }
		: undefined;
}

/** One Schedule per valid agent file with a `schedule`, when agents run in sandboxes. */
async function agentSchedules(
	settings: ScheduleSettings,
): Promise<DesiredSchedule[]> {
	if (settings.agents === undefined) return [];
	const files = await readAgents(
		settings.agents.dir,
		settings.agents.operations,
	);
	return files.flatMap((file) =>
		file.valid && file.schedule !== null
			? [
					desiredSchedule(
						{ kind: "agent", agent: file.name },
						{ cron: file.schedule.cron },
						settings.timeZone,
					),
				]
			: [],
	);
}

/**
 * One interval Schedule per feed, spread evenly over the interval by the
 * feed's place in the (name-ordered) list, so the feeds do not all sync at
 * once: with 9 feeds and 24 hours, one every 160 minutes.
 */
export function staggered(
	names: readonly string[],
	settings: Pick<ScheduleSettings, "feedSyncIntervalHours" | "timeZone">,
): DesiredSchedule[] {
	const minutes = settings.feedSyncIntervalHours * 60;
	return names.map((plugin, index) =>
		desiredSchedule(
			{ kind: "feed", plugin },
			{
				everyHours: settings.feedSyncIntervalHours,
				offsetMinutes: Math.floor((index * minutes) / names.length),
			},
			settings.timeZone,
		),
	);
}

/** A Schedule Temporal holds, as `reconcile` sees it. */
export type ExistingSchedule = {
	id: string;
	fingerprint: string | undefined;
	nextRunAt: Date | null;
};

/** The few Temporal calls `reconcile` makes. Tests pass a fake. */
export type ScheduleStore = {
	/** The Schedules whose ID starts with `exporter-`. */
	list(): Promise<ExistingSchedule[]>;
	/** The one Schedule, or undefined when there is none. */
	get(id: string): Promise<ExistingSchedule | undefined>;
	/** Throws `ScheduleAlreadyRunning` when the ID is taken. */
	create(schedule: DesiredSchedule): Promise<void>;
	/** Does nothing when there is no such Schedule. */
	delete(id: string): Promise<void>;
};

export type ReconcileResult = {
	created: string[];
	replaced: string[];
	deleted: string[];
	/** One line per Schedule that could not be written. */
	errors: string[];
};

/**
 * Makes Temporal hold exactly `desired`. A failure on one Schedule (an
 * expression Temporal refuses, say) does not stop the others; it is
 * returned in `errors`. A failure to list throws.
 */
export async function reconcile(
	desired: readonly DesiredSchedule[],
	store: ScheduleStore,
): Promise<ReconcileResult> {
	const result: ReconcileResult = {
		created: [],
		replaced: [],
		deleted: [],
		errors: [],
	};
	const existing = new Map((await store.list()).map((s) => [s.id, s]));
	const wanted = new Set(desired.map((d) => d.id));

	for (const schedule of desired) {
		try {
			// The list may lag behind a Schedule made a moment ago; asking for
			// the one Schedule does not.
			const held = existing.get(schedule.id) ?? (await store.get(schedule.id));
			if (held === undefined) {
				try {
					await store.create(schedule);
					result.created.push(schedule.id);
				} catch (error) {
					if (!(error instanceof ScheduleAlreadyRunning)) throw error;
					// Made by a reconcile running at the same moment: replace it.
					await store.delete(schedule.id);
					await store.create(schedule);
					result.replaced.push(schedule.id);
				}
			} else if (held.fingerprint !== schedule.fingerprint) {
				// A memo cannot be updated, so a changed Schedule is made again.
				await store.delete(schedule.id);
				await store.create(schedule);
				result.replaced.push(schedule.id);
			}
		} catch (error) {
			result.errors.push(`${schedule.id}: ${describe(error)}`);
		}
	}

	for (const id of existing.keys()) {
		if (wanted.has(id)) continue;
		try {
			await store.delete(id);
			result.deleted.push(id);
		} catch (error) {
			result.errors.push(`${id}: ${describe(error)}`);
		}
	}
	return result;
}

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function fingerprintOf(memo: Record<string, unknown> | undefined) {
	const value = memo?.[FINGERPRINT];
	return typeof value === "string" ? value : undefined;
}

/** The `ScheduleStore` over a Temporal client. */
export function temporalScheduleStore(client: Client): ScheduleStore {
	return {
		async list() {
			const found: ExistingSchedule[] = [];
			for await (const summary of client.schedule.list()) {
				if (!summary.scheduleId.startsWith(SCHEDULE_PREFIX)) continue;
				found.push({
					id: summary.scheduleId,
					fingerprint: fingerprintOf(summary.memo),
					nextRunAt: summary.info?.nextActionTimes[0] ?? null,
				});
			}
			return found;
		},
		async get(id) {
			try {
				const description = await client.schedule.getHandle(id).describe();
				return {
					id,
					fingerprint: fingerprintOf(description.memo),
					nextRunAt: description.info.nextActionTimes[0] ?? null,
				};
			} catch (error) {
				if (error instanceof ScheduleNotFoundError) return undefined;
				throw error;
			}
		},
		async create(schedule) {
			await client.schedule.create(schedule.options);
		},
		async delete(id) {
			try {
				await client.schedule.getHandle(id).delete();
			} catch (error) {
				if (!(error instanceof ScheduleNotFoundError)) throw error;
			}
		},
	};
}

/** What the router and the server use. */
export type Schedules = {
	/** Reconciles now; resolves with what changed. Throws when Temporal is unreachable. */
	reconcile(): Promise<ReconcileResult>;
	/**
	 * Asks for a reconcile soon, without waiting. Several asks while one runs
	 * make one more run after it.
	 */
	changed(): void;
	/** The app's Schedules with when each fires next. */
	list(): Promise<SchedulesListOutput>;
	/** Reconciles now and then every `RECONCILE_EVERY_MS`, until `stop`. */
	start(): void;
	stop(): void;
};

export type SchedulesDeps = {
	db: PostgresJsDatabase;
	settings: ScheduleSettings;
	/** The Temporal client; rejects when Temporal is unreachable. */
	client: () => Promise<Client>;
	/** Where outcomes are logged. Default: the console, one JSON line each. */
	log?: (entry: Record<string, unknown>) => void;
	/** Default: `temporalScheduleStore`. Tests pass a fake. */
	store?: (client: Client) => ScheduleStore;
};

export function createSchedules(deps: SchedulesDeps): Schedules {
	const log =
		deps.log ??
		((entry: Record<string, unknown>) => console.log(JSON.stringify(entry)));
	const storeFor = deps.store ?? temporalScheduleStore;
	let running: Promise<unknown> | undefined;
	let again = false;
	let timer: ReturnType<typeof setInterval> | undefined;

	async function reconcileNow(): Promise<ReconcileResult> {
		const desired = await desiredSchedules(deps.db, deps.settings);
		const result = await reconcile(desired, storeFor(await deps.client()));
		const changed =
			result.created.length + result.replaced.length + result.deleted.length;
		if (changed > 0 || result.errors.length > 0) {
			log({ event: "schedules.reconciled", ...result });
		}
		return result;
	}

	/** Runs one reconcile, logging a failure instead of throwing. */
	function runInBackground(): void {
		if (running !== undefined) {
			again = true;
			return;
		}
		running = reconcileNow()
			.catch((error) =>
				log({ event: "schedules.reconcile_failed", error: describe(error) }),
			)
			.finally(() => {
				running = undefined;
				if (again) {
					again = false;
					runInBackground();
				}
			});
	}

	return {
		reconcile: reconcileNow,
		changed: runInBackground,
		async list() {
			try {
				const store = storeFor(await deps.client());
				const held = await store.list();
				const schedules: Schedule[] = held
					.map((s): Schedule | undefined => {
						const target = targetOf(s.id);
						if (target === undefined) return undefined;
						return {
							id: s.id,
							kind: target.kind,
							filterId: target.kind === "filter" ? target.filterId : null,
							plugin: target.kind === "feed" ? target.plugin : null,
							agent: target.kind === "agent" ? target.agent : null,
							spec: specOf(s.fingerprint),
							nextRunAt: s.nextRunAt?.toISOString() ?? null,
						};
					})
					.filter((s) => s !== undefined)
					.sort((a, b) => a.id.localeCompare(b.id));
				return { schedules, error: null };
			} catch (error) {
				return { schedules: [], error: describe(error) };
			}
		},
		start() {
			runInBackground();
			timer ??= setInterval(runInBackground, RECONCILE_EVERY_MS);
			// Never the reason the process stays up.
			(timer as { unref?: () => void }).unref?.();
		},
		stop() {
			if (timer !== undefined) clearInterval(timer);
			timer = undefined;
		},
	};
}

/** The target a Schedule ID names, or undefined when it is not one of ours. */
export function targetOf(id: string): ScheduledRunWorkflowArgs | undefined {
	if (id === SWEEP_SCHEDULE_ID) return { kind: "sweep" };
	const filter = /^exporter-filter-(\d+)$/.exec(id);
	if (filter) return { kind: "filter", filterId: Number(filter[1]) };
	const feed = /^exporter-feed-(.+)$/.exec(id);
	if (feed) return { kind: "feed", plugin: feed[1] as string };
	const agent = /^exporter-agent-(.+)$/.exec(id);
	if (agent) return { kind: "agent", agent: agent[1] as string };
	return undefined;
}

/** The spec a Schedule was made from, read back from its fingerprint. */
function specOf(fingerprint: string | undefined): string {
	try {
		const { spec } = JSON.parse(fingerprint ?? "") as {
			spec?: {
				cronExpressions?: string[];
				intervals?: { every: string; offset?: string }[];
			};
		};
		const cron = spec?.cronExpressions?.[0];
		if (cron !== undefined) return cron;
		const interval = spec?.intervals?.[0];
		if (interval !== undefined) {
			return `every ${interval.every}${interval.offset ? ` +${interval.offset}` : ""}`;
		}
	} catch {
		// Not one of ours, or made by an older version.
	}
	return "unknown";
}
