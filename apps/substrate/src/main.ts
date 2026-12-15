// The substrate host (S69): a Temporal worker with activities only, on the
// task queue `exporter-substrate`, on the Mac that has `ax` and the kube
// context. It runs every activity that touches a sandbox and writes the
// turns' parts to Postgres. It serves no HTTP. Start: `bun src/main.ts`.

import { contract, operationsByName } from "@exporter/contract";
import {
	CHAT_SIGNALS,
	SUBSTRATE_TASK_QUEUE,
	TASK_QUEUE,
	WORKFLOWS,
} from "@exporter/contract/workflows";
import { openReadWrite } from "@exporter/store";
import { Client, Connection } from "@temporalio/client";
import { NativeConnection, Worker } from "@temporalio/worker";
import { createSubstrateActivities } from "./activities.ts";
import { createAx } from "./ax.ts";
import { loadConfig, type SubstrateConfig } from "./config.ts";
import { createOperationCaller } from "./operations.ts";
import { createSubagentTools, type SignalChat } from "./subagents.ts";
import { checkGateway } from "./task.ts";

async function run(config: SubstrateConfig): Promise<void> {
	const database = openReadWrite({ DATABASE_URL: config.databaseUrl });
	const ax = createAx({
		path: config.axPath,
		context: config.axContext,
		server: config.axServer,
	});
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
	// Subagents: a chat the host makes for an agent is woken like one the API
	// makes (`signalWithStart`, so a chat whose workflow ended gets a new one).
	const clientConnection = await Connection.connect({
		address: config.temporalAddress,
	});
	const client = new Client({ connection: clientConnection });
	const signalChat: SignalChat = async (chat, signal) => {
		await client.workflow.signalWithStart(WORKFLOWS.agentChat, {
			workflowId: chat.workflowId,
			taskQueue: TASK_QUEUE,
			args: [{ chatId: chat.id }],
			signal: CHAT_SIGNALS[signal],
			signalArgs: [],
		});
	};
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
				agentTool: createSubagentTools({
					db: database.db,
					signalChat,
					agentsDir: config.agentsDir,
					operations: operationsByName(contract),
					maxSandboxes: config.maxSandboxes,
				}),
				log: (line) => console.log(line),
			}),
		});
		console.log(
			`Substrate host started: task queue "${SUBSTRATE_TASK_QUEUE}", Temporal at ${config.temporalAddress}, ax context ${config.axContext ?? "(none: in-cluster service account)"}${config.axServer ? ` through ${config.axServer}` : ""}, tasks named ${config.taskPrefix}<id>, model ${config.chatModel ?? "(CHAT_MODEL unset)"}`,
		);
		await worker.run();
		console.log("Substrate host stopped.");
	} finally {
		await clientConnection.close();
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
