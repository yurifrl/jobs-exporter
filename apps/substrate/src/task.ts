// A chat's ax task: the manifest, its state, bringing it up, suspending and
// deleting it, and the Gateway check (S77). Every `ax` call goes through
// ax.ts. See "Where it runs" in docs/designs/substrate-agents.md.

import type { Ax } from "./ax.ts";
import { AxError } from "./ax.ts";

export type TaskSettings = {
	image: string;
	gateway: string;
	memory: string;
};

/**
 * The task: `sleep infinity` keeps the sandbox up between messages, `debug`
 * is what `ax ssh` needs, and the model key is a placeholder that the
 * Gateway replaces outside the sandbox. `atespace` is ax's own field name.
 */
export function taskManifest(name: string, settings: TaskSettings): string {
	return `apiVersion: ax.io/v1alpha1
kind: Task
metadata: { name: ${name}, atespace: default }
spec:
  profile:
    image: "${settings.image}"
    resources: { limits: { cpu: "1", memory: ${settings.memory} } }
  commands: ["sleep", "infinity"]
  env:
    - name: ANTHROPIC_API_KEY
      value: placeholder
  gateway: { name: ${settings.gateway} }
  debug: true
`;
}

/** The cluster has no room for the task: asking again does not help. */
export class NoRoomError extends Error {
	override name = "NoRoom";
}

/** The Gateway lets a LinkedIn host through: no sandbox may start (S77). */
export class GatewayRefusedError extends Error {
	override name = "GatewayRefused";
}

/** `RUNNING`, `SUSPENDED`, ... or null when the task does not exist. */
export async function taskState(ax: Ax, name: string): Promise<string | null> {
	try {
		const yaml = await ax.run(["get", "task", name]);
		return /^\s*state:\s*(?:TASK_STATE_)?(\w+)/m.exec(yaml)?.[1] ?? "UNKNOWN";
	} catch (error) {
		if (error instanceof AxError && /NotFound|not found/i.test(error.stderr)) {
			return null;
		}
		throw error;
	}
}

const isLive = (state: string | null) =>
	state === "RUNNING" || state === "WORKING";

/** How long a task may take to run after it was created or resumed. */
const START_TIMEOUT_MS = 5 * 60_000;

/**
 * Creates the task if it is missing, resumes it if it is not running, and
 * waits until it runs. `beat` is called while it waits (the activity's
 * heartbeat). "no worker has room for the actor" fails at once.
 */
export async function bringUpTask(
	ax: Ax,
	name: string,
	settings: TaskSettings,
	beat: () => void,
	sleep: (ms: number) => Promise<void> = (ms) =>
		new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<void> {
	let state = await taskState(ax, name);
	if (state === null) {
		await applyManifest(ax, taskManifest(name, settings));
		state = await taskState(ax, name);
	}
	if (!isLive(state)) {
		try {
			await ax.run(["resume", "task", name]);
		} catch (error) {
			const said = error instanceof AxError ? error.stderr : String(error);
			if (/no worker has room/i.test(said)) {
				throw new NoRoomError(
					`the cluster has no room for the sandbox: ${lastLineOf(said)}`,
				);
			}
			// resume waits at most 5 minutes ("deadline exceeded"): keep polling.
			if (!/deadline/i.test(said)) throw error;
		}
	}
	const deadline = Date.now() + START_TIMEOUT_MS;
	while (!isLive(state)) {
		beat();
		if (state === "SUCCEEDED" || state === "FAILED") {
			throw new Error(`task ${name} ended: ${state}`);
		}
		if (Date.now() > deadline) {
			throw new Error(`task ${name} is not running after 5 minutes: ${state}`);
		}
		await sleep(2000);
		state = await taskState(ax, name);
	}
}

/** `ax apply -f -` with the manifest on stdin. */
async function applyManifest(ax: Ax, manifest: string): Promise<void> {
	await ax.run(["apply", "-f", "-"], { stdin: manifest });
}

export async function suspendTask(ax: Ax, name: string): Promise<void> {
	await ax.run(["suspend", "task", name]);
}

/** Deletes the task; one that is already gone is fine. */
export async function deleteTask(ax: Ax, name: string): Promise<void> {
	try {
		await ax.run(["delete", "task", name]);
	} catch (error) {
		if (error instanceof AxError && /NotFound|not found/i.test(error.stderr)) {
			return;
		}
		throw error;
	}
}

/** A host name that reaches LinkedIn. */
const LINKEDIN = /linkedin|licdn|lnkd\.in/i;

/**
 * Reads the Gateway's allowed hosts (`ax get gateway <name>`) and refuses
 * when one reaches LinkedIn. It never probes LinkedIn itself.
 */
export async function checkGateway(ax: Ax, gateway: string): Promise<string[]> {
	const yaml = await ax.run(["get", "gateway", gateway]);
	const hosts = [
		...yaml.matchAll(/^\s*-\s*([A-Za-z0-9*.-]+\.[A-Za-z]{2,})\s*$/gm),
	]
		.map((match) => match[1] ?? "")
		.filter((host) => host !== "");
	const linkedin = hosts.find((host) => LINKEDIN.test(host));
	if (linkedin !== undefined) {
		throw new GatewayRefusedError(
			`the Gateway ${gateway} allows a LinkedIn host (${linkedin}); sandboxes are off until it is removed`,
		);
	}
	return hosts;
}

function lastLineOf(text: string): string {
	const lines = text
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	return lines.at(-1) ?? text.trim();
}
