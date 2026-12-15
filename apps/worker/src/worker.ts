import { fileURLToPath } from "node:url";
import {
	type BrowserDriver,
	createFirecrawlDriver,
	createPlaywrightDriver,
} from "@exporter/apply";
import { createJev } from "@exporter/classify";
import { TASK_QUEUE } from "@exporter/contract/workflows";
import { firecrawlFetch, loadPlugins } from "@exporter/sources";
import { type Connection, openReadWrite } from "@exporter/store";
import { NativeConnection, Worker } from "@temporalio/worker";
import { anthropicModels, createAgentActivities } from "./activities/agent.ts";
import { createAgentChatActivities } from "./activities/agentChat.ts";
import { createApplyActivities } from "./activities/apply.ts";
import { createClassifyActivities } from "./activities/classify.ts";
import { createFeedSyncActivities } from "./activities/feedSync.ts";
import { describeWorker } from "./activities/index.ts";
import { createScheduledRunActivities } from "./activities/scheduledRun.ts";
import { createSearchRunActivities } from "./activities/searchRun.ts";
import { type Config, loadConfig } from "./config.ts";
import { recordPlugins } from "./plugins.ts";

/**
 * The driver `SUBMIT_DRIVER` names, or null when it is off. The firecrawl
 * driver sends only through `firecrawlFetch` (the access rule), and its
 * capabilities are what `FIRECRAWL_ACTIONS` says: Firecrawl Local cannot
 * click or type, so it is off unless set.
 */
function submitDriver(config: Config): BrowserDriver | null {
	if (config.submitDriver === "playwright" && config.playwrightWsUrl) {
		return createPlaywrightDriver({ wsUrl: config.playwrightWsUrl });
	}
	if (config.submitDriver === "firecrawl" && config.firecrawlUrl) {
		return createFirecrawlDriver({
			url: config.firecrawlUrl,
			token: config.firecrawlToken,
			http: (input, init) => firecrawlFetch(input, init),
			capabilities: async () => ({ actions: config.firecrawlActions }),
		});
	}
	return null;
}

async function run(config: Config): Promise<void> {
	// One pool for the worker's life. Nothing connects until the first query.
	const database: Connection = openReadWrite({
		DATABASE_URL: config.databaseUrl,
	});
	try {
		const loaded = await loadPlugins();
		for (const failure of loaded.loadErrors) {
			console.error(
				`worker: plugin ${failure.name} failed to load: ${failure.error}`,
			);
		}
		try {
			await recordPlugins(database.db, loaded);
		} catch (error) {
			// Not fatal: ping still works, and search runs report their own
			// database errors. Usually the migrations have not run yet.
			console.error(
				`worker: could not write the plugin list to the database: ${describe(error)}`,
			);
		}

		let connection: NativeConnection;
		try {
			connection = await NativeConnection.connect({
				address: config.temporalAddress,
			});
		} catch (error) {
			throw new Error(
				`Cannot reach Temporal at ${config.temporalAddress} (TEMPORAL_ADDRESS): ${describe(error)}`,
				{ cause: error },
			);
		}

		try {
			const worker = await Worker.create({
				connection,
				taskQueue: TASK_QUEUE,
				// On SIGINT or SIGTERM (the default `shutdownSignals`) the worker
				// stops polling and gives running activities this long to finish.
				// Then it cancels them: a feed sync stops at its next record,
				// checkpoint or pause, fails the attempt, and Temporal retries it
				// on the next worker from its last heartbeat. A search run's poll
				// is a short activity on a workflow timer and just finishes.
				shutdownGraceTime: "10 seconds",
				// A hung activity must not keep the process alive for ever.
				shutdownForceTime: "30 seconds",
				workflowsPath: fileURLToPath(
					new URL("./workflows/index.ts", import.meta.url),
				),
				activities: {
					describeWorker,
					...createSearchRunActivities({
						db: database.db,
						plugins: loaded.plugins,
						env: process.env,
					}),
					...createFeedSyncActivities({
						db: database.db,
						plugins: loaded.plugins,
						env: process.env,
					}),
					...createScheduledRunActivities({ apiUrl: config.apiUrl }),
					...createAgentActivities({
						db: database.db,
						apiUrl: config.apiUrl,
						agentsDir: config.agentsDir,
						model: anthropicModels(config),
						maxTokens: config.agentMaxTokens,
					}),
					// Sandbox chats: the DB steps only; `ax` runs on the substrate host.
					...createAgentChatActivities({ db: database.db }),
					...createApplyActivities({
						db: database.db,
						driver: submitDriver(config),
						evidenceDir: config.evidenceDir,
					}),
					...createClassifyActivities({
						db: database.db,
						jev: config.openrouterApiKey
							? createJev({ apiKey: config.openrouterApiKey })
							: null,
					}),
				},
			});

			console.log(
				`Worker started: task queue "${TASK_QUEUE}", Temporal at ${config.temporalAddress}, ${await describeWorker()}, classifier: ${config.openrouterApiKey ? "rules and Jev (OpenRouter)" : "rules only (OPENROUTER_API_KEY unset)"}, agents: ${config.anthropicApiKey ? "model configured" : "no model (ANTHROPIC_API_KEY unset)"}, submit driver: ${config.submitDriver}, plugins: ${
					loaded.plugins.map((p) => p.name).join(", ") || "none"
				}`,
			);
			// Temporal's runtime listens for SIGINT and SIGTERM: it drains (see
			// `shutdownGraceTime` above), and then `run()` resolves.
			await worker.run();
			console.log("Worker stopped.");
		} finally {
			await connection.close();
		}
	} finally {
		await database.close();
	}
}

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

try {
	await run(loadConfig());
	// Exit explicitly: Temporal's native runtime can keep the event loop alive
	// after a drain, and a worker that never ends is never restarted.
	process.exit(0);
} catch (error) {
	// One line, no stack trace; the API prints its errors the same way. A
	// ConfigError (ours or the store's) names the variable and nothing else.
	console.error(
		error instanceof Error && error.name === "ConfigError"
			? `worker: ${error.message}`
			: `worker: failed: ${describe(error)}`,
	);
	// Exit explicitly, not with `exitCode`: after a failed start (Temporal briefly
	// down) the native runtime held the process open for 11 hours, and the pod sat
	// "Running" with a dead worker, so Kubernetes never restarted it. `run()`'s
	// `finally` blocks have closed the connection and the database by now.
	process.exit(1);
}
