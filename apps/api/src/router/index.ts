import {
	contract,
	type ListedProcedure,
	listProcedures,
	operationsByName,
} from "@exporter/contract";
import type { Http } from "@exporter/forms";
import type { Run } from "@exporter/mail";
import type { FetchLike } from "@exporter/sources";
import type { Engines } from "@exporter/study";
import type { AnyContractRouter } from "@orpc/contract";
import { type AnyProcedure, isProcedure } from "@orpc/server";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import {
	type AgentSettings,
	type ApplySettings,
	DEFAULT_AGENTS_DIR,
	DEFAULT_EVIDENCE_DIR,
	type FormSettings,
	type MailSettings,
	type RunSettings,
} from "../config.ts";
import type { Schedules } from "../schedules.ts";
import type {
	CancelAgentRun,
	DescribeClassify,
	ProbeSubstrate,
	RunPing,
	SignalChat,
	StartAgentRun,
	StartApplyRun,
	StartClassify,
	StartFeedSync,
	StartSearchRun,
} from "../temporal.ts";
import { agentsRouter } from "./agents.ts";
import { type Admit, effectGate, os } from "./base.ts";
import { budgetGate } from "./budget.ts";
import { type ChatsDeps, chatsRouter, createSubstrateStatus } from "./chats.ts";
import { classifierRouter } from "./classifier.ts";
import { companiesRouter } from "./companies.ts";
import { cvRouter } from "./cv.ts";
import { feedsRouter } from "./feeds.ts";
import { filtersRouter } from "./filters.ts";
import { calendarRouter, mailRouter } from "./mail.ts";
import { pagesRouter } from "./pages.ts";
import { ping } from "./ping.ts";
import { pluginsRouter, postingsRouter } from "./postings.ts";
import { profileRouter } from "./profile.ts";
import { retentionRouter } from "./retention.ts";
import { budgetRouter, runsRouter } from "./runs.ts";
import { schedulesRouter } from "./schedules.ts";
import { sourcesRouter } from "./sources.ts";
import { sqlRouter } from "./sql.ts";
import { statsRouter } from "./stats.ts";
import { studyRouter } from "./study.ts";
import { submissionsRouter } from "./submissions.ts";

export type { Admit, ApiContext } from "./base.ts";

/** What the handlers need from outside. Tests pass fakes. */
export type RouterDeps = {
	runPing: RunPing;
	/** The read-write connection (`DATABASE_URL`); tests pass a test database. */
	db: PostgresJsDatabase;
	/**
	 * The read-only connection (`DATABASE_READONLY_URL`) `sql.query` runs on.
	 * Without it `sql.query` answers 503.
	 */
	readonlyDb?: PostgresJsDatabase;
	/** The spending limit and a new filter's defaults (`readRunSettings`). */
	settings: RunSettings;
	/** Starts the search-run workflow of an admitted run. */
	startSearchRun: StartSearchRun;
	/** Starts the feed-sync workflow of an admitted sync run. */
	startFeedSync: StartFeedSync;
	/** Starts the classifier sweep (D70, proposed). */
	startClassify: StartClassify;
	/** Starts the agent-run workflow of a recorded agent run (SM6). */
	startAgentRun: StartAgentRun;
	/** Asks Temporal to cancel an agent run's workflow. */
	cancelAgentRun: CancelAgentRun;
	/** Starts the apply-run workflow of a recorded attempt (SM4, submitting). */
	startApplyRun: StartApplyRun;
	/**
	 * The submit driver, the evidence folder and the page's address (SM4): without
	 * it the driver is off and the page has no Submit button.
	 */
	apply?: ApplySettings;
	/**
	 * The agents' switch and folder (SM6): without it running agents is off,
	 * and the files are read from the default folder.
	 */
	agents?: AgentSettings;
	/** Reads the classifier sweep's state from Temporal. */
	describeClassify: DescribeClassify;
	/**
	 * Sandbox chats (docs/designs/substrate-agents.md): signals a chat's
	 * workflow, starting it when needed. Without it no chat can start.
	 */
	signalChat?: SignalChat;
	/** Asks the substrate host whether `ax` answers. */
	probeSubstrate?: ProbeSubstrate;
	/**
	 * Admits `costly` calls. Default: the budget check (`budgetGate`), which
	 * refuses when no ceiling is set or the month has reached it.
	 */
	admit?: Admit;
	/** The clock. Default: the real one. */
	now?: () => Date;
	/**
	 * Keeps Temporal Schedules in step with the filters (schedules.ts).
	 * Without it, `schedules.list` reports that and filter changes touch no
	 * Schedule.
	 */
	schedules?: Schedules;
	/**
	 * Gmail and Calendar through `gws` (SM5): the switches and the function that
	 * runs one `gws` command. Without it both are off, whatever the settings say.
	 */
	mail?: { settings: MailSettings; run: Run };
	/**
	 * Reading a form's fields (SM4) and a page (`pages.read`, L13): Firecrawl's
	 * address and the HTTP the readers use (`formsHttp`). Without it Firecrawl is not configured and no request
	 * is made.
	 */
	forms?: { settings: FormSettings; http: Http };
	/**
	 * The HTTP under `fosdemFetch` for `study.transcript` (video.fosdem.org:
	 * GET of a `.vtt`, HEAD of a video). Left out, `fosdemFetch` uses the
	 * global fetch; tests inject one (`testDeps` refuses every request).
	 */
	fosdemHttp?: FetchLike;
	/** The exercise engines (ST5); left out, sql checks answer engine_unavailable. */
	engines?: Engines;
	/** How `study.transcript` waits between FOSDEM requests; tests skip the wait. */
	fosdemSleep?: (ms: number) => Promise<void>;
};

/**
 * The contract's implementation. `os.router` is typed by the contract, so a
 * procedure added to the contract and not added here fails the typecheck.
 */
/**
 * What sandbox chats need, built once per app: `agents.chats.*` and the
 * webhook (hooks.ts) share it, and with it the substrate probe's cache.
 */
export function chatsDeps(deps: RouterDeps): ChatsDeps {
	const settings = deps.agents ?? {
		agentsEnabled: false,
		agentsDir: DEFAULT_AGENTS_DIR,
	};
	return {
		db: deps.db,
		now: deps.now ?? (() => new Date()),
		settings,
		operations: operationsByName(contract),
		signalChat:
			deps.signalChat ??
			(async () => {
				throw new Error("Temporal is not configured for sandbox chats");
			}),
		substrateStatus: createSubstrateStatus({
			db: deps.db,
			settings,
			probe:
				deps.probeSubstrate ??
				(async () => {
					throw new Error("Temporal is not configured for the substrate probe");
				}),
		}),
	};
}

export function createRouter(
	deps: RouterDeps,
	chats: ChatsDeps = chatsDeps(deps),
) {
	const now = deps.now ?? (() => new Date());
	const { db, settings } = deps;
	const admit = deps.admit ?? budgetGate({ db, settings, now });
	const mailDeps = deps.mail ?? {
		settings: { mailEnabled: false, calendarEnabled: false, gwsPath: "gws" },
		run: async () => {
			throw new Error("gws is not configured");
		},
	};
	const formsDeps = deps.forms ?? {
		settings: { firecrawlUrl: null, firecrawlToken: null },
		http: async () => {
			throw new Error("no HTTP is configured for the form readers");
		},
	};
	const applySettings: ApplySettings = deps.apply ?? {
		submitDriver: "off",
		evidenceDir: DEFAULT_EVIDENCE_DIR,
		appUrl: "http://127.0.0.1:4400",
	};
	const agentSettings = chats.settings;
	const { substrateStatus } = chats;
	return os.use(effectGate(admit)).router({
		ping: ping(deps.runPing),
		filters: filtersRouter({
			db,
			settings,
			startSearchRun: deps.startSearchRun,
			now,
			schedulesChanged: deps.schedules?.changed,
			startClassify: deps.startClassify,
		}),
		sources: sourcesRouter({
			db,
			settings,
			now,
			schedulesChanged: deps.schedules?.changed,
			startClassify: deps.startClassify,
		}),
		runs: runsRouter(db),
		budget: budgetRouter({ db, settings, now }),
		postings: postingsRouter({
			db,
			timeZone: settings.timeZone,
			startClassify: deps.startClassify,
		}),
		retention: retentionRouter({ db, now }),
		classifier: classifierRouter({
			db,
			describeClassify: deps.describeClassify,
		}),
		stats: statsRouter({ db, timeZone: settings.timeZone }),
		sql: sqlRouter({ readonlyDb: deps.readonlyDb }),
		plugins: pluginsRouter(db),
		feeds: feedsRouter({
			db,
			settings,
			startFeedSync: deps.startFeedSync,
			now,
		}),
		schedules: schedulesRouter(deps.schedules),
		submissions: submissionsRouter({
			db,
			now,
			timeZone: settings.timeZone,
			forms: formsDeps,
			apply: applySettings,
			startApplyRun: deps.startApplyRun,
		}),
		companies: companiesRouter({ db, now }),
		profile: profileRouter({ db, now, timeZone: settings.timeZone }),
		cv: cvRouter({ db, now }),
		mail: mailRouter({ db, now, ...mailDeps }),
		calendar: calendarRouter({ db, now, ...mailDeps }),
		agents: {
			...agentsRouter({
				db,
				now,
				settings: agentSettings,
				operations: operationsByName(contract),
				startAgentRun: deps.startAgentRun,
				cancelAgentRun: deps.cancelAgentRun,
				substrateStatus,
			}),
			chats: chatsRouter(chats),
		},
		study: studyRouter({
			db,
			now,
			timeZone: settings.timeZone,
			fosdemHttp: deps.fosdemHttp,
			fosdemSleep: deps.fosdemSleep,
			engines: deps.engines,
		}),
		pages: pagesRouter({ forms: formsDeps }),
	});
}

export type ApiRouter = ReturnType<typeof createRouter>;

export type ImplementedProcedure = ListedProcedure & {
	/** The name as a chat or MCP tool: dots are not allowed there. */
	toolName: string;
	/** The handler for the contract procedure. */
	implementation: AnyProcedure;
};

/**
 * Every contract procedure with its handler, in contract order. The MCP
 * endpoint and the chat tools are both made from this list, so neither can
 * miss a procedure. Throws when the router lacks one. `from` is the contract
 * (tests pass their own).
 */
export function listImplemented(
	router: unknown,
	from: AnyContractRouter = contract,
): ImplementedProcedure[] {
	return listProcedures(from).map((listed) => {
		let node: unknown = router;
		for (const key of listed.path) {
			node =
				typeof node === "object" && node !== null
					? (node as Record<string, unknown>)[key]
					: undefined;
		}
		if (!isProcedure(node)) {
			throw new Error(
				`The contract procedure "${listed.name}" has no implementation in the router`,
			);
		}
		return {
			...listed,
			toolName: listed.name.replaceAll(".", "_"),
			implementation: node,
		};
	});
}
