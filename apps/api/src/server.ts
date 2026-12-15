/**
 * The API process. Start with `bun src/server.ts`.
 *
 * Routes (all behind the Host and Origin check):
 *   GET  /api/openapi.json   the OpenAPI file
 *   *    /api/...            one route per contract procedure (GET /api/ping)
 *   POST /chat               the chat
 *   GET  /chat/status        whether the chat is configured
 *   POST /mcp                the MCP endpoint
 *   GET  /agents/stream      sandbox chat changes, as Server-Sent Events
 *   POST /hooks/agents/<name> starts an agent's sandbox chat (AGENT_WEBHOOK_TOKEN)
 *   GET  /, /assets/...      the web page, from apps/web/dist (WEB_DIST_DIR)
 */
import { contract, operationsByName } from "@exporter/contract";
import { backfillDerived } from "@exporter/postings";
import {
	openReadOnly,
	openReadWrite,
	ConfigError as StoreConfigError,
} from "@exporter/store";
import { sql } from "drizzle-orm";
import { createApp } from "./app.ts";
import {
	ConfigError,
	readAgentSettings,
	readApplySettings,
	readFormSettings,
	readMailSettings,
	readRunSettings,
	readServerConfig,
	readSubstrateSettings,
} from "./config.ts";
import { createEngines } from "./exercises/engines.ts";
import { formsHttp } from "./forms.ts";
import { GWS_TIMEOUT_MS, runGws } from "./gws.ts";
import { allowedHosts, serverHosts } from "./origin.ts";
import {
	createSchedules,
	readFeedSyncIntervalHours,
	scheduledAgents,
} from "./schedules.ts";
import { staticDirFromEnv } from "./static.ts";
import { createTemporal } from "./temporal.ts";

/** Runs `read`; a configuration error stops the process with its message. */
function orExit<T>(read: () => T): T {
	try {
		return read();
	} catch (error) {
		if (error instanceof ConfigError || error instanceof StoreConfigError) {
			console.error(`api: ${error.message}`);
			process.exit(1);
		}
		throw error;
	}
}

const config = orExit(() => readServerConfig());
const settings = orExit(() => readRunSettings());
// Gmail and Calendar through `gws`; both off unless MAIL_ENABLED / CALENDAR_ENABLED.
const mailSettings = orExit(() => readMailSettings());
// Agent runs; off unless AGENTS_ENABLED (the files are readable either way).
// AGENTS_RUNTIME (local by default) and SUBSTRATE_MAX_SANDBOXES: sandbox chats
// on the ax substrate (docs/designs/substrate-agents.md).
const agentSettings = orExit(() => ({
	...readAgentSettings(),
	...readSubstrateSettings(),
}));
// Submitting through a browser driver; off unless SUBMIT_DRIVER is set.
const applySettings = orExit(() => readApplySettings());
// Form reading; Firecrawl Local's address is optional (the Greenhouse reader
// works without it).
const formSettings = orExit(() => readFormSettings());
// `DATABASE_URL`, required. The pool connects on the first query.
const database = orExit(() => openReadWrite());
// `DATABASE_READONLY_URL`, optional: `sql.query` answers 503 without it.
const readonly = process.env.DATABASE_READONLY_URL?.trim()
	? orExit(() => openReadOnly())
	: undefined;
if (readonly === undefined) {
	console.log("api: DATABASE_READONLY_URL is not set; sql.query is off");
}
// Postgres must know APP_TIMEZONE as Intl does (`isRegionZone`). Checked in
// the background: the server still starts while the database is down.
database.db
	.execute(
		sql`select 1 from pg_timezone_names where name = ${settings.timeZone}`,
	)
	.then((rows) => {
		if (rows.length === 0) {
			console.error(
				`api: Invalid environment variable APP_TIMEZONE: Postgres does not know the time zone "${settings.timeZone}"`,
			);
			process.exit(1);
		}
	})
	.catch((error: unknown) => {
		console.warn(
			`api: could not check APP_TIMEZONE with Postgres: ${error instanceof Error ? error.message : String(error)}`,
		);
	});
// Created here, connected on the first call: the server starts without it.
const temporal = createTemporal(config.temporalAddress);
// Temporal Schedules rewritten from the database now, after filter changes
// and every few minutes; a failure (Temporal down) is logged and retried.
const schedules = createSchedules({
	db: database.db,
	settings: {
		timeZone: settings.timeZone,
		feedSyncIntervalHours: orExit(() => readFeedSyncIntervalHours()),
		blockedPlugins: settings.blockedPlugins,
		// Agent files' `schedule`s start sandbox chats (S75): only when agents
		// are on and run in sandboxes.
		agents: scheduledAgents(agentSettings, operationsByName(contract)),
	},
	client: temporal.client,
});
const app = createApp({
	runPing: temporal.runPing,
	startSearchRun: temporal.startSearchRun,
	startFeedSync: temporal.startFeedSync,
	startClassify: temporal.startClassify,
	startAgentRun: temporal.startAgentRun,
	startApplyRun: temporal.startApplyRun,
	apply: applySettings,
	cancelAgentRun: temporal.cancelAgentRun,
	signalChat: temporal.signalChat,
	probeSubstrate: temporal.probeSubstrate,
	describeClassify: temporal.describeClassify,
	agents: agentSettings,
	schedules,
	db: database.db,
	readonlyDb: readonly?.db,
	settings,
	mail: {
		settings: mailSettings,
		run: (args) =>
			runGws(args, { timeoutMs: GWS_TIMEOUT_MS, path: mailSettings.gwsPath }),
	},
	forms: { settings: formSettings, http: formsHttp(formSettings) },
	// SQL exercises run in PGlite in a child process, started on first use and
	// stopped after 2 idle minutes; off with SQL_EXERCISES=off.
	engines: createEngines(process.env),
	allowedHosts: allowedHosts(config.port, process.env.ALLOWED_HOSTS),
	serverHosts: serverHosts(config.port),
	staticDir: staticDirFromEnv(),
});

const server = Bun.serve({
	hostname: config.host,
	port: config.port,
	// Seconds. Bun's default of 10 would cut a chat answer or a slow ping.
	idleTimeout: 120,
	fetch: app.fetch,
});

console.log(`api: listening on http://${server.hostname}:${server.port}`);

// Recomputes the derived posting fields (remote scope, degree, USD pay) so a
// changed reader applies to rows stored before it (D64, proposed). In the
// background; a failure is logged and the server keeps running.
backfillDerived(database.db).then(
	({ scanned, changed }) =>
		console.log(
			`api: derived fields checked on ${scanned} postings, ${changed} updated`,
		),
	(error: unknown) =>
		console.error(
			`api: derived-field backfill failed: ${error instanceof Error ? error.message : String(error)}`,
		),
);
schedules.start();

/**
 * In-flight requests (a chat answer may stream for a while) get this long to
 * finish after a stop signal; then their connections are closed. Docker
 * kills the process 10 seconds after `docker stop`.
 */
const SHUTDOWN_GRACE_MS = 5_000;

let stopping = false;
async function shutdown(): Promise<void> {
	if (stopping) {
		return;
	}
	stopping = true;
	schedules.stop();
	// The page's chat streams never end on their own.
	await app.close();
	// `stop()` refuses new connections at once and resolves when the open
	// requests are done; `stop(true)` closes them.
	await Promise.race([
		server.stop(),
		Bun.sleep(SHUTDOWN_GRACE_MS).then(() => server.stop(true)),
	]);
	await Promise.allSettled([
		temporal.close(),
		database.close(),
		readonly?.close(),
	]);
	process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
