// The substrate host's settings. It reads the same `.env` as the API and the
// worker. See "Settings" in docs/designs/substrate-agents.md.

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	AX_CONTEXT_DEFAULT,
	DEFAULT_MAX_SANDBOXES,
	MAX_SANDBOXES_LIMIT,
} from "@exporter/agents/chat-rules";

/** The image the proof of concept ran, pinned by digest. */
export const DEFAULT_IMAGE =
	"ghcr.io/yurifrl/ax/claude-code:v0.4.0-rc.1@sha256:1f2297a7ead80607bacc20134f703da0283a7233a5dcff38daa228b849c121e3";

/** The only Gateway known to keep LinkedIn out (S77). */
export const GATEWAY = "claude-code";

/** `AX_CONTEXT=none`: name no kube context (the host runs in the cluster). */
export const AX_CONTEXT_NONE = "none";

export const DEFAULT_API_URL = "http://127.0.0.1:4400";

/** `agents/` at the repository root, found from this file's location. */
export const DEFAULT_AGENTS_DIR = fileURLToPath(
	new URL("../../../agents", import.meta.url),
);

export type SubstrateConfig = {
	temporalAddress: string;
	/** Never print it: it holds a password. */
	databaseUrl: string;
	apiUrl: string;
	/** `AX_PATH`: the `ax` program; tests point it at the fake. */
	axPath: string;
	/**
	 * `AX_CONTEXT`: the kube context every `ax` call names; null (`none`):
	 * no `--context`, so ax and the kubectl it starts use the pod's own
	 * service account (in the cluster).
	 */
	axContext: string | null;
	/**
	 * `AX_SERVER`: the ax server every `ax` call names with `--server` (in the
	 * tailnet, http://ax.syscd.space:18080); null: ax's own kubectl tunnel.
	 */
	axServer: string | null;
	image: string;
	gateway: typeof GATEWAY;
	/** `SUBSTRATE_TASK_PREFIX`: a chat's task is `<prefix><chat id>`. */
	taskPrefix: string;
	taskMemory: string;
	maxSandboxes: number;
	/** `CHAT_MODEL`: the model of a chat whose model is `default`. */
	chatModel: string | null;
	agentMaxTokens: number;
	agentsDir: string;
};

/** Thrown when a variable is missing or invalid. The message names it. */
export class ConfigError extends Error {
	override name = "ConfigError";
}

type Env = Record<string, string | undefined>;

export function loadConfig(env: Env = process.env): SubstrateConfig {
	const gateway = env.SUBSTRATE_GATEWAY?.trim() || GATEWAY;
	if (gateway !== GATEWAY) {
		throw new ConfigError(
			"SUBSTRATE_GATEWAY must be claude-code: it is the only Gateway known to keep LinkedIn out",
		);
	}
	const prefix = env.SUBSTRATE_TASK_PREFIX?.trim() || "exporter-chat-";
	if (!/^[a-z][a-z0-9-]{0,40}-$/.test(prefix)) {
		throw new ConfigError(
			`Invalid environment variable SUBSTRATE_TASK_PREFIX: "${prefix}" is not lower-case letters, digits and dashes ending in a dash`,
		);
	}
	const memory = env.SUBSTRATE_TASK_MEMORY?.trim() || "2Gi";
	if (!/^[0-9]+(Mi|Gi)$/.test(memory)) {
		throw new ConfigError(
			`Invalid environment variable SUBSTRATE_TASK_MEMORY: "${memory}" is not a size such as 2Gi or 512Mi`,
		);
	}
	const maxSandboxes = positiveInteger(
		env,
		"SUBSTRATE_MAX_SANDBOXES",
		DEFAULT_MAX_SANDBOXES,
	);
	if (maxSandboxes > MAX_SANDBOXES_LIMIT) {
		throw new ConfigError(
			`Invalid environment variable SUBSTRATE_MAX_SANDBOXES: "${maxSandboxes}" is not a whole number from 1 to ${MAX_SANDBOXES_LIMIT}`,
		);
	}
	const axServer = env.AX_SERVER?.trim() || null;
	if (axServer !== null && !/^https?:\/\/[^\s/]+\/?$/.test(axServer)) {
		throw new ConfigError(
			`Invalid environment variable AX_SERVER: "${axServer}" is not an address such as http://ax.syscd.space:18080`,
		);
	}
	return {
		temporalAddress: required(env, "TEMPORAL_ADDRESS"),
		databaseUrl: required(env, "DATABASE_URL"),
		apiUrl: env.API_URL?.trim() || DEFAULT_API_URL,
		axPath: env.AX_PATH?.trim() || "ax",
		axContext: axContext(env),
		axServer,
		image: env.SUBSTRATE_IMAGE?.trim() || DEFAULT_IMAGE,
		gateway: GATEWAY,
		taskPrefix: prefix,
		taskMemory: memory,
		maxSandboxes,
		chatModel: env.CHAT_MODEL?.trim() || null,
		agentMaxTokens: positiveInteger(env, "AGENT_MAX_TOKENS", 400_000),
		agentsDir: env.AGENTS_DIR?.trim()
			? resolve(env.AGENTS_DIR.trim())
			: DEFAULT_AGENTS_DIR,
	};
}

/** `AX_CONTEXT`: unset is the Mac's context, `none` names no context. */
function axContext(env: Env): string | null {
	const raw = env.AX_CONTEXT?.trim() || AX_CONTEXT_DEFAULT;
	return raw === AX_CONTEXT_NONE ? null : raw;
}

function positiveInteger(env: Env, name: string, fallback: number): number {
	const raw = env[name]?.trim();
	if (!raw) return fallback;
	if (!/^[0-9]+$/.test(raw) || Number(raw) < 1) {
		throw new ConfigError(
			`Invalid environment variable ${name}: "${raw}" is not a whole number above zero`,
		);
	}
	return Number(raw);
}

function required(env: Env, name: string): string {
	const value = env[name]?.trim();
	if (!value) {
		throw new ConfigError(`Missing required environment variable: ${name}`);
	}
	return value;
}
