/**
 * The environment variables the API reads.
 *
 * Four groups, validated separately:
 * - the server's (`readServerConfig`), checked once at start. A missing
 *   required variable stops the process with a message naming it.
 *   `DATABASE_URL` is read at start too, by `openReadWrite` in
 *   `@exporter/store`.
 * - the runs' (`readRunSettings`): the time zone and the defaults of a new
 *   filter, also checked once at start. All are optional. (The monthly record
 *   ceiling is not here: it is a setting in the database, `budget.update`.)
 * - the mail and calendar switches (`readMailSettings`), off unless set.
 * - the agents' switch and folder (`readAgentSettings`), off unless set.
 * - the submit driver and the evidence folder (`readApplySettings`), off
 *   unless set.
 * - the chat's (`readChatConfig`), checked only when the chat route is
 *   called, so the server starts and serves `ping` without a model key.
 */

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type Env = Record<string, string | undefined>;

export type ServerConfig = {
	/** Address to listen on. `API_HOST`, default `127.0.0.1`. */
	host: string;
	/** Port to listen on. `API_PORT`, default 4400. */
	port: number;
	/** `TEMPORAL_ADDRESS`, e.g. `temporal:7233`. Required. */
	temporalAddress: string;
};

export type ChatConfig = {
	/** `ANTHROPIC_API_KEY`. */
	apiKey: string;
	/** `CHAT_MODEL`, the model name. There is no default. */
	model: string;
};

export const DEFAULT_PORT = 4400;
/**
 * Loopback only, so running the API outside a container never listens on the
 * network. The Dockerfile sets `API_HOST=0.0.0.0`, which a container needs;
 * Compose publishes the port on 127.0.0.1 only.
 */
export const DEFAULT_HOST = "127.0.0.1";

/** A missing or invalid environment variable. The message names it. */
export class ConfigError extends Error {
	override name = "ConfigError";
}

function value(env: Env, name: string): string | undefined {
	const raw = env[name]?.trim();
	return raw === undefined || raw === "" ? undefined : raw;
}

function required(env: Env, names: string[]): string[] {
	const missing = names.filter((name) => value(env, name) === undefined);
	if (missing.length > 0) {
		throw new ConfigError(
			`Missing required environment variable${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}`,
		);
	}
	return names.map((name) => value(env, name) as string);
}

export function readServerConfig(env: Env = process.env): ServerConfig {
	const [temporalAddress] = required(env, ["TEMPORAL_ADDRESS"]) as [string];

	const rawPort = value(env, "API_PORT");
	const port = rawPort === undefined ? DEFAULT_PORT : Number(rawPort);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new ConfigError(
			`Invalid environment variable API_PORT: "${rawPort}" is not a port number`,
		);
	}

	return {
		host: value(env, "API_HOST") ?? DEFAULT_HOST,
		port,
		temporalAddress,
	};
}

export type RunSettings = {
	/** `APP_TIMEZONE`, the zone the month is counted in. */
	timeZone: string;
	/** `DEFAULT_MAX_AGE_DAYS`, for a filter created without one. */
	defaultMaxAgeDays: number;
	/** `DEFAULT_CAP`, for a filter created without one. */
	defaultCap: number;
	/**
	 * The plugin a run of a source uses when none is named, by source.
	 * `linkedin` comes from `LINKEDIN_PRIMARY`.
	 */
	primaryPlugins: Readonly<Record<string, string>>;
	/**
	 * Plugins this API never runs, even when a worker listed them: the offline
	 * `fake.local` unless `EXPORTER_FAKE_PLUGIN` is `1`.
	 */
	blockedPlugins: readonly string[];
};

export const DEFAULT_TIMEZONE = "America/Sao_Paulo";
export const DEFAULT_MAX_AGE_DAYS = 1;
export const DEFAULT_CAP = 250;
export const DEFAULT_LINKEDIN_PRIMARY = "linkedin.brightdata";

function wholeNumber(
	env: Env,
	name: string,
	min: number,
	max = Number.MAX_SAFE_INTEGER,
): number | undefined {
	const raw = value(env, name);
	if (raw === undefined) {
		return undefined;
	}
	const parsed = Number(raw);
	if (!/^\d+$/.test(raw) || parsed < min || parsed > max) {
		throw new ConfigError(
			`Invalid environment variable ${name}: "${raw}" is not a whole number from ${min}${max === Number.MAX_SAFE_INTEGER ? " up" : ` to ${max}`}`,
		);
	}
	return parsed;
}

/**
 * True for `UTC` or an IANA region name such as `America/Sao_Paulo`. The
 * zone is used both by JavaScript (Intl) and by Postgres (`AT TIME ZONE`),
 * and only region names mean the same to both: Postgres reads a raw offset
 * such as `-03:00` as POSIX, with the sign reversed, and `Etc/GMT+3` is
 * UTC-3, an easy mistake. `server.ts` also asks Postgres at startup.
 */
export function isRegionZone(timeZone: string): boolean {
	if (timeZone === "UTC") return true;
	return (
		/^[A-Z][A-Za-z]+(\/[A-Za-z0-9][A-Za-z0-9_+-]*)+$/.test(timeZone) &&
		!timeZone.startsWith("Etc/") &&
		!/[+-]\d/.test(timeZone)
	);
}

export function readRunSettings(env: Env = process.env): RunSettings {
	const timeZone = value(env, "APP_TIMEZONE") ?? DEFAULT_TIMEZONE;
	let known = true;
	try {
		new Intl.DateTimeFormat("en", { timeZone });
	} catch {
		known = false;
	}
	if (!known || !isRegionZone(timeZone)) {
		throw new ConfigError(
			`Invalid environment variable APP_TIMEZONE: "${timeZone}" is not an IANA region name such as America/Sao_Paulo, or UTC`,
		);
	}
	const linkedinPrimary =
		value(env, "LINKEDIN_PRIMARY") ?? DEFAULT_LINKEDIN_PRIMARY;
	if (!linkedinPrimary.startsWith("linkedin.")) {
		throw new ConfigError(
			`Invalid environment variable LINKEDIN_PRIMARY: "${linkedinPrimary}" is not a linkedin plugin`,
		);
	}
	return {
		timeZone,
		defaultMaxAgeDays:
			wholeNumber(env, "DEFAULT_MAX_AGE_DAYS", 1, 365) ?? DEFAULT_MAX_AGE_DAYS,
		defaultCap: wholeNumber(env, "DEFAULT_CAP", 1, 500) ?? DEFAULT_CAP,
		primaryPlugins: { linkedin: linkedinPrimary },
		blockedPlugins:
			value(env, "EXPORTER_FAKE_PLUGIN") === "1" ? [] : ["fake.local"],
	};
}

export type MailSettings = {
	/** `MAIL_ENABLED`: the `mail.*` operations work; off they answer "mail is turned off". */
	mailEnabled: boolean;
	/** `CALENDAR_ENABLED`: `calendar.upcoming` works. */
	calendarEnabled: boolean;
	/** `GWS_PATH`: the Google Workspace CLI binary, default `gws`. */
	gwsPath: string;
};

export const DEFAULT_GWS_PATH = "gws";

function flag(env: Env, name: string): boolean {
	const raw = value(env, name)?.toLowerCase();
	if (raw === undefined || raw === "0" || raw === "false") return false;
	if (raw === "1" || raw === "true") return true;
	throw new ConfigError(
		`Invalid environment variable ${name}: "${value(env, name)}" is not 1, 0, true or false`,
	);
}

/**
 * Mail and calendar (SM5, S14): both switches are off unless set, because the
 * containers have no `gws`. Checked once at start.
 */
export function readMailSettings(env: Env = process.env): MailSettings {
	return {
		mailEnabled: flag(env, "MAIL_ENABLED"),
		calendarEnabled: flag(env, "CALENDAR_ENABLED"),
		gwsPath: value(env, "GWS_PATH") ?? DEFAULT_GWS_PATH,
	};
}

export type AgentSettings = {
	/** `AGENTS_ENABLED`: `agents.run` works; off it answers "agents are turned off". */
	agentsEnabled: boolean;
	/** `AGENTS_DIR`: the folder of agent files, default `agents/` at the repository root. */
	agentsDir: string;
} & Partial<SubstrateSettings>;

/** `AGENTS_RUNTIME`'s values (S70). */
export const AGENTS_RUNTIMES = ["local", "substrate"] as const;
export type AgentsRuntime = (typeof AGENTS_RUNTIMES)[number];

export type SubstrateSettings = {
	/**
	 * `AGENTS_RUNTIME`: `local` (the default, SM6's loop on the worker) or
	 * `substrate` (chats in ax sandboxes, docs/designs/substrate-agents.md).
	 */
	runtime: AgentsRuntime;
	/** `SUBSTRATE_MAX_SANDBOXES`: chats holding a sandbox at once, 1 to 20; default 3. */
	maxSandboxes: number;
	/**
	 * `AGENT_WEBHOOK_TOKEN`: the bearer token of `POST /hooks/agents/<name>`
	 * (S75), at least 32 characters; null (unset): webhooks are off.
	 */
	webhookToken: string | null;
};

/**
 * Where agents run (S70), read beside `readAgentSettings` and merged into the
 * same settings. Checked once at start; a wrong value stops the API.
 */
export function readSubstrateSettings(
	env: Env = process.env,
): SubstrateSettings {
	const runtime = (value(env, "AGENTS_RUNTIME") ?? "local").toLowerCase();
	if (!(AGENTS_RUNTIMES as readonly string[]).includes(runtime)) {
		throw new ConfigError(
			`Invalid environment variable AGENTS_RUNTIME: "${runtime}" is not one of ${AGENTS_RUNTIMES.join(", ")}`,
		);
	}
	const raw = value(env, "SUBSTRATE_MAX_SANDBOXES") ?? "3";
	const max = Number(raw);
	if (!/^[0-9]+$/.test(raw) || max < 1 || max > 20) {
		throw new ConfigError(
			`Invalid environment variable SUBSTRATE_MAX_SANDBOXES: "${raw}" is not a whole number from 1 to 20`,
		);
	}
	const token = value(env, "AGENT_WEBHOOK_TOKEN") ?? null;
	if (token !== null && (token.length < 32 || /\s/.test(token))) {
		throw new ConfigError(
			"Invalid environment variable AGENT_WEBHOOK_TOKEN: it must be at least 32 characters with no spaces",
		);
	}
	return {
		runtime: runtime as AgentsRuntime,
		maxSandboxes: max,
		webhookToken: token,
	};
}

/** `agents/` at the repository root, found from this file's location. */
export const DEFAULT_AGENTS_DIR = fileURLToPath(
	new URL("../../../agents", import.meta.url),
);

/**
 * Agent runs (SM6, S14): the switch is off unless set, because a run spends
 * model tokens and writes through the API. Reading the files works either
 * way. Checked once at start.
 */
export function readAgentSettings(env: Env = process.env): AgentSettings {
	return {
		agentsEnabled: flag(env, "AGENTS_ENABLED"),
		agentsDir: value(env, "AGENTS_DIR")
			? resolve(value(env, "AGENTS_DIR") as string)
			: DEFAULT_AGENTS_DIR,
	};
}

export type FormSettings = {
	/** `FIRECRAWL_URL`: where Firecrawl Local is, without a trailing slash; null when not set. */
	firecrawlUrl: string | null;
	/** `FIRECRAWL_TOKEN`: sent as a bearer token when set. */
	firecrawlToken: string | null;
};

/**
 * Form reading (SM4): Firecrawl Local's address and token. Without the
 * address the `html` reader answers "Firecrawl is not configured"; the
 * Greenhouse reader works either way. Only the address's shape is checked
 * here; `firecrawlFetch` accepts only Firecrawl's own hosts.
 */
export function readFormSettings(env: Env = process.env): FormSettings {
	const raw = value(env, "FIRECRAWL_URL");
	let firecrawlUrl: string | null = null;
	if (raw !== undefined) {
		let parsed: URL | undefined;
		try {
			parsed = new URL(raw);
		} catch {
			parsed = undefined;
		}
		if (parsed === undefined || !/^https?:$/.test(parsed.protocol)) {
			throw new ConfigError(
				`Invalid environment variable FIRECRAWL_URL: "${raw}" is not an http or https address`,
			);
		}
		firecrawlUrl = raw.replace(/\/+$/, "");
	}
	return {
		firecrawlUrl,
		firecrawlToken: value(env, "FIRECRAWL_TOKEN") ?? null,
	};
}

export const SUBMIT_DRIVERS = ["off", "playwright", "firecrawl"] as const;
export type SubmitDriverName = (typeof SUBMIT_DRIVERS)[number];

export type ApplySettings = {
	/**
	 * `SUBMIT_DRIVER`: which browser fills and submits a form (S45). `off`, the
	 * default, means the page has no Submit button; the copy-and-paste page is
	 * the way to apply.
	 */
	submitDriver: SubmitDriverName;
	/** `EVIDENCE_DIR`: where the screenshots of attempts are kept. */
	evidenceDir: string;
	/** `APP_URL`: the address of the page, for the link given to the user. */
	appUrl: string;
};

/** `.tmp/evidence` at the repository root, found from this file's location. */
export const DEFAULT_EVIDENCE_DIR = fileURLToPath(
	new URL("../../../.tmp/evidence", import.meta.url),
);

/**
 * Submitting through the app (SM4, the submitting half). Off unless
 * `SUBMIT_DRIVER` says otherwise. `playwright` needs `PLAYWRIGHT_WS_URL` and
 * `firecrawl` needs `FIRECRAWL_URL`: the worker uses them, and a missing one
 * stops the process here rather than at the first click. Checked once at
 * start; the worker checks the same variables.
 */
export function readApplySettings(env: Env = process.env): ApplySettings {
	const raw = value(env, "SUBMIT_DRIVER")?.toLowerCase() ?? "off";
	if (!(SUBMIT_DRIVERS as readonly string[]).includes(raw)) {
		throw new ConfigError(
			`Invalid environment variable SUBMIT_DRIVER: "${raw}" is not one of ${SUBMIT_DRIVERS.join(", ")}`,
		);
	}
	const submitDriver = raw as SubmitDriverName;
	if (
		submitDriver === "playwright" &&
		value(env, "PLAYWRIGHT_WS_URL") === undefined
	) {
		throw new ConfigError(
			"Missing environment variable PLAYWRIGHT_WS_URL (needed by SUBMIT_DRIVER=playwright)",
		);
	}
	if (
		submitDriver === "firecrawl" &&
		value(env, "FIRECRAWL_URL") === undefined
	) {
		throw new ConfigError(
			"Missing environment variable FIRECRAWL_URL (needed by SUBMIT_DRIVER=firecrawl)",
		);
	}
	const app = value(env, "APP_URL");
	if (app !== undefined && !/^https?:\/\//.test(app)) {
		throw new ConfigError(
			`Invalid environment variable APP_URL: "${app}" is not an http or https address`,
		);
	}
	const port = value(env, "API_PORT") ?? String(DEFAULT_PORT);
	return {
		submitDriver,
		evidenceDir: value(env, "EVIDENCE_DIR")
			? resolve(value(env, "EVIDENCE_DIR") as string)
			: DEFAULT_EVIDENCE_DIR,
		appUrl: (app ?? `http://127.0.0.1:${port}`).replace(/\/+$/, ""),
	};
}

export function readChatConfig(env: Env = process.env): ChatConfig {
	const [apiKey, model] = required(env, [
		"ANTHROPIC_API_KEY",
		"CHAT_MODEL",
	]) as [string, string];
	return { apiKey, model };
}
