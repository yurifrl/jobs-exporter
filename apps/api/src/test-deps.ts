/**
 * Dependencies for tests that need no database: a connection that is never
 * reachable, the default run settings without a ceiling, and a workflow
 * starter that records what it was asked to start. Used by tests only.
 */
import type { SearchRunWorkflowArgs } from "@exporter/contract/workflows";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import {
	DEFAULT_LINKEDIN_PRIMARY,
	DEFAULT_MAX_AGE_DAYS,
	DEFAULT_RECORD_CAP,
	DEFAULT_TIMEZONE,
	type RunSettings,
} from "./config.ts";
import type { RouterDeps } from "./router/index.ts";
import type { RunPing, StartSearchRun } from "./temporal.ts";

export const testSettings: RunSettings = {
	ceiling: undefined,
	timeZone: DEFAULT_TIMEZONE,
	defaultMaxAgeDays: DEFAULT_MAX_AGE_DAYS,
	defaultRecordCap: DEFAULT_RECORD_CAP,
	primaryPlugins: { linkedin: DEFAULT_LINKEDIN_PRIMARY },
	blockedPlugins: ["fake.local"],
};

/** Nothing listens on port 1: a query fails at once. Nothing connects until one. */
export const unreachableDb = drizzle(
	postgres("postgres://test@127.0.0.1:1/unreachable", {
		max: 1,
		connect_timeout: 1,
		onnotice: () => {},
	}),
);

/** A workflow starter that records each start instead of calling Temporal. */
export function recordingStarter(): StartSearchRun & {
	started: SearchRunWorkflowArgs[];
} {
	const started: SearchRunWorkflowArgs[] = [];
	const start = async (args: SearchRunWorkflowArgs) => {
		started.push(args);
	};
	return Object.assign(start, { started });
}

export function testDeps(
	runPing: RunPing,
	over: Partial<RouterDeps> = {},
): RouterDeps {
	return {
		runPing,
		db: unreachableDb,
		settings: testSettings,
		startSearchRun: recordingStarter(),
		startFeedSync: recordingStarter(),
		startClassify: async () => ({
			workflowId: "exporter-classify",
			alreadyRunning: false,
		}),
		describeClassify: async () => ({
			state: "none",
			startedAt: null,
			closedAt: null,
			totals: null,
			error: null,
		}),
		...over,
	};
}
