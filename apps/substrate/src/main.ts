// The substrate host (S69): a Temporal worker with activities only, on the
// task queue `exporter-substrate`, on the Mac that has `ax` and the kube
// context. It runs every activity that touches a sandbox and writes the
// turns' parts to Postgres. It serves no HTTP. Start: `bun src/main.ts`.

import { SUBSTRATE_TASK_QUEUE } from "@exporter/contract/workflows";
import { openReadWrite } from "@exporter/store";
import { NativeConnection, Worker } from "@temporalio/worker";
import { createSubstrateActivities } from "./activities.ts";
import { createAx } from "./ax.ts";
import { loadConfig, type SubstrateConfig } from "./config.ts";
import { createOperationCaller } from "./operations.ts";
import { checkGateway } from "./task.ts";

async function run(config: SubstrateConfig): Promise<void> {
	const database = openReadWrite({ DATABASE_URL: config.databaseUrl });
	const ax = createAx({ path: config.axPath, context: config.axContext });
	// Said at start, and refused at every bring-up while it holds (S77).
	await checkGateway(ax, config.gateway).then(
		(hosts) =>
			console.log(
				`substrate: the Gateway ${config.gateway} allows ${hosts.length} hosts, none of them LinkedIn`,
			),
		(error: unknown) =>
			console.error(`substrate: Gateway check failed: ${describe(error)}`),
	);
	let connection: NativeConnection;
	try {
		connection = await NativeConnection.connect({
			address: config.temporalAddress,
		});
	} catch (error) {
		throw new Error(
			`Cannot reach Temporal at ${config.temporalAddress} (TEMPORAL_ADDRESS): ${describe(error)}`,
		);
	}
	try {
		const worker = await Worker.create({
			connection,
			taskQueue: SUBSTRATE_TASK_QUEUE,
			// A cancel reaches a turn within about 2 s.
			maxHeartbeatThrottleInterval: "2 seconds",
			defaultHeartbeatThrottleInterval: "2 seconds",
			shutdownGraceTime: "10 seconds",
			shutdownForceTime: "30 seconds",
			activities: createSubstrateActivities({
				db: database.db,
				ax,
				task: {
					image: config.image,
					gateway: config.gateway,
					memory: config.taskMemory,
				},
				taskPrefix: config.taskPrefix,
				chatModel: config.chatModel,
				maxTokens: config.agentMaxTokens,
				callOperation: createOperationCaller({ apiUrl: config.apiUrl }),
				log: (line) => console.log(line),
			}),
		});
		console.log(
			`Substrate host started: task queue "${SUBSTRATE_TASK_QUEUE}", Temporal at ${config.temporalAddress}, ax context ${config.axContext}, tasks named ${config.taskPrefix}<id>, model ${config.chatModel ?? "(CHAT_MODEL unset)"}`,
		);
		await worker.run();
		console.log("Substrate host stopped.");
	} finally {
		await connection.close();
		await database.close();
	}
}

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

try {
	await run(loadConfig());
} catch (error) {
	console.error(
		error instanceof Error && error.name === "ConfigError"
			? `substrate: ${error.message}`
			: `substrate: failed: ${describe(error)}`,
	);
	process.exitCode = 1;
}
