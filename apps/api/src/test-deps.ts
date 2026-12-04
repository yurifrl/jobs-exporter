/**
 * Dependencies for tests that need no database: a connection that is never
 * reachable, the default run settings, and a workflow
 * starter that records what it was asked to start. Used by tests only.
 */
import type { SearchRunWorkflowArgs } from "@exporter/contract/workflows";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import {
	DEFAULT_CAP,
	DEFAULT_LINKEDIN_PRIMARY,
	DEFAULT_MAX_AGE_DAYS,
	DEFAULT_TIMEZONE,
	type RunSettings,
} from "./config.ts";
import type { RouterDeps } from "./router/index.ts";
import type {
	CancelAgentRun,
	RunPing,
	StartAgentRun,
	StartApplyRun,
	StartSearchRun,
} from "./temporal.ts";

export const testSettings: RunSettings = {
	timeZone: DEFAULT_TIMEZONE,
	defaultMaxAgeDays: DEFAULT_MAX_AGE_DAYS,
	defaultCap: DEFAULT_CAP,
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

/** An agent-run starter that records each start instead of calling Temporal. */
export function recordingAgentStarter(): StartAgentRun & {
	started: Parameters<StartAgentRun>[0][];
} {
	const started: Parameters<StartAgentRun>[0][] = [];
	const start: StartAgentRun = async (args) => {
		started.push(args);
	};
	return Object.assign(start, { started });
}

/** An apply-run starter that records each start instead of calling Temporal. */
export function recordingApplyStarter(): StartApplyRun & {
	started: Parameters<StartApplyRun>[0][];
} {
	const started: Parameters<StartApplyRun>[0][] = [];
	const start: StartApplyRun = async (args) => {
		started.push(args);
	};
	return Object.assign(start, { started });
}

/** An agent-run canceller that records each workflow it was asked to cancel. */
export function recordingAgentCanceller(): CancelAgentRun & {
	cancelled: string[];
} {
	const cancelled: string[] = [];
	const cancel: CancelAgentRun = async (workflowId) => {
		cancelled.push(workflowId);
	};
	return Object.assign(cancel, { cancelled });
}

export function testDeps(
	runPing: RunPing,
	over: Partial<RouterDeps> = {},
): RouterDeps {
	return {
		runPing,
		// No test reaches FOSDEM: a test of study.transcript injects its own.
		fosdemHttp: async () => {
			throw new Error("tests make no request to video.fosdem.org");
		},
		// study.transcript's gap between FOSDEM requests takes no time in tests.
		fosdemSleep: async () => {},
		db: unreachableDb,
		settings: testSettings,
		startSearchRun: recordingStarter(),
		startFeedSync: recordingStarter(),
		startClassify: async () => ({
			workflowId: "exporter-classify",
			alreadyRunning: false,
		}),
		startAgentRun: recordingAgentStarter(),
		startApplyRun: recordingApplyStarter(),
		cancelAgentRun: async () => {},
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
