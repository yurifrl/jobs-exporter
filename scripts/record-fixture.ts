// Records one fixture: makes ONE capped, billed provider call through a named
// plugin and saves the raw payload under fixtures/<plugin>/.
//
//   bun scripts/record-fixture.ts --plugin linkedin.brightdata \
//     --title "staff engineer" --location "Brazil" --remote only \
//     --cap 5 --max-age-days 5
//
// Or fetches a run that was already triggered, without triggering again:
//
//   bun scripts/record-fixture.ts --plugin linkedin.brightdata --snapshot s_abc
//
// It is the only way to call a provider outside a search run or a feed sync.
// Run it only when the user asks.
//
// What bounds the spending is the cap: at most MAX_CAP records per call,
// checked when the arguments are read and again where the request is built.
// The terminal check and the typed confirmation are friction, not a barrier:
// a program such as `script` or `expect` can fake a terminal and type the word.

import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
	loadPlugins,
	type PluginContext,
	type SearchInput,
	type SearchPlugin,
	type TriggerDescription,
} from "@exporter/sources";

export const CONFIRMATION_WORD = "record";
/** The most records one recording may ask for. */
export const MAX_CAP = 50;
/** The widest age the plugin still sends as a date filter. */
export const MAX_AGE_DAYS = 30;
const POLL_EVERY_MS = 10_000;
const POLL_DEADLINE_MS = 30 * 60_000;

export const USAGE = `Usage:
  bun scripts/record-fixture.ts --plugin <source.provider> --title <text>
      [--location <text>] --remote <only|any> --cap <records> --max-age-days <days>
  bun scripts/record-fixture.ts --plugin <source.provider> --snapshot <provider run ID>

The first form makes ONE billed provider call, capped at --cap records (at most
${MAX_CAP}), and saves the payload under fixtures/<plugin>/. All of --plugin,
--title, --remote, --cap and --max-age-days (1 to ${MAX_AGE_DAYS}) are required;
none has a default.

The second form polls and downloads a run that was already triggered, for
example after a timeout. It triggers nothing.

Both need a terminal, the provider token in the environment and a typed
confirmation.`;

export class UsageError extends Error {
	override name = "UsageError";
}

export type Options =
	| { mode: "record"; plugin: string; search: SearchInput; cap: number }
	| { mode: "resume"; plugin: string; providerRunId: string };

type Fetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** Everything the recording touches outside its own code. Tests replace it. */
export type Deps = {
	env: Readonly<Record<string, string | undefined>>;
	/** Whether a person is at a terminal (stdin and stdout). */
	isTerminal: boolean;
	/** Asks a question and returns the typed answer. */
	ask: (question: string) => Promise<string>;
	out: (text: string) => void;
	err: (text: string) => void;
	/** The network. Every request still goes through the plugin's provider. */
	fetch: Fetch;
	now: () => number;
	sleep: (ms: number) => Promise<void>;
	/** The folder that holds one folder per plugin. */
	fixturesDir: string;
};

function wholeNumber(
	text: string | undefined,
	flag: string,
	max: number,
): number {
	if (text === undefined) throw new UsageError(`${flag} is required`);
	if (!/^[1-9]\d*$/.test(text) || Number(text) > max) {
		throw new UsageError(
			`${flag} must be a whole number from 1 to ${max}, got "${text}"`,
		);
	}
	return Number(text);
}

function text(value: string | undefined, flag: string): string {
	if (value === undefined || value.trim() === "") {
		throw new UsageError(`${flag} is required`);
	}
	return value.trim();
}

/**
 * The cap and the age, checked again right where the request is built, so a
 * caller that skips `parseOptions` cannot send more.
 */
export function checkLimits(search: SearchInput, cap: number): number {
	if (!Number.isInteger(cap) || cap < 1 || cap > MAX_CAP) {
		throw new Error(`the cap must be a whole number from 1 to ${MAX_CAP}`);
	}
	const age = search.maxAgeDays;
	if (!Number.isInteger(age) || age < 1 || age > MAX_AGE_DAYS) {
		throw new Error(
			`the maximum age must be a whole number of days from 1 to ${MAX_AGE_DAYS}`,
		);
	}
	return cap;
}

const SEARCH_FLAGS = ["title", "location", "remote", "cap", "max-age-days"];

/** Reads the arguments. Returns `help` when asked for the usage. */
export function parseOptions(argv: readonly string[]): Options | "help" {
	let values: Record<string, string | boolean | undefined>;
	try {
		values = parseArgs({
			args: [...argv],
			strict: true,
			allowPositionals: false,
			options: {
				plugin: { type: "string" },
				title: { type: "string" },
				location: { type: "string" },
				remote: { type: "string" },
				cap: { type: "string" },
				"max-age-days": { type: "string" },
				snapshot: { type: "string" },
				help: { type: "boolean", short: "h" },
			},
		}).values;
	} catch (error) {
		throw new UsageError(
			error instanceof Error ? error.message : String(error),
		);
	}
	if (values.help === true) return "help";
	const string = (name: string) => values[name] as string | undefined;

	const plugin = text(string("plugin"), "--plugin");

	const snapshot = string("snapshot");
	if (snapshot !== undefined) {
		const providerRunId = text(snapshot, "--snapshot");
		if (!/^[\w-]+$/.test(providerRunId)) {
			throw new UsageError(
				`--snapshot must be a provider run ID such as s_abc123, got "${providerRunId}"`,
			);
		}
		const extra = SEARCH_FLAGS.filter((name) => values[name] !== undefined);
		if (extra.length > 0) {
			throw new UsageError(
				`--snapshot fetches a run that already exists and takes only --plugin; drop ${extra.map((name) => `--${name}`).join(", ")}`,
			);
		}
		return { mode: "resume", plugin, providerRunId };
	}

	const title = text(string("title"), "--title");
	const remote = string("remote");
	if (remote !== "only" && remote !== "any") {
		throw new UsageError('--remote is required and must be "only" or "any"');
	}
	const cap = wholeNumber(string("cap"), "--cap", MAX_CAP);
	const maxAgeDays = wholeNumber(
		string("max-age-days"),
		"--max-age-days",
		MAX_AGE_DAYS,
	);
	const location = string("location")?.trim();

	// A location is the custom field of the LinkedIn plugins.
	const search: SearchInput = {
		title,
		remote,
		maxAgeDays,
		custom:
			location !== undefined && location !== ""
				? { locations: [location] }
				: {},
	};
	return { mode: "record", plugin, search, cap };
}

/** A time that is safe in a file name: 2026-11-21T19-30-00Z. */
export function fileStamp(at: Date): string {
	return `${at.toISOString().slice(0, 19).replaceAll(":", "-")}Z`;
}

/**
 * Whether a failed poll is worth asking again: no answer, a timeout, a busy
 * or broken server, or an answer the plugin could not read. A refusal such as
 * a 401 or 404 is not. Only the provider's own "failed" or "canceled" ends a
 * run; that comes back as a poll result, not as an error.
 */
function worthRetrying(error: unknown): boolean {
	const status =
		typeof error === "object" && error !== null
			? (error as { status?: unknown }).status
			: undefined;
	if (typeof status !== "number") return false;
	return (
		status === 0 ||
		status === 408 ||
		status === 429 ||
		status >= 500 ||
		(status >= 200 && status < 300)
	);
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Runs one recording and returns the exit code. */
export async function record(
	argv: readonly string[],
	deps: Deps,
): Promise<number> {
	const say = (line: string) => deps.out(`${line}\n`);
	const complain = (line: string) => deps.err(`record-fixture: ${line}\n`);
	const refuse = (line: string) => {
		complain(`refused. ${line}`);
		return 2;
	};

	// Reading the arguments touches nothing else.
	let options: Options | "help";
	try {
		options = parseOptions(argv);
	} catch (error) {
		if (!(error instanceof UsageError)) throw error;
		complain(`${error.message}\n\n${USAGE}`);
		return 2;
	}
	if (options === "help") {
		say(USAGE);
		return 0;
	}

	// Before any file, plugin or network access: a person at a terminal.
	if (!deps.isTerminal) {
		return refuse(
			"This script makes a billed provider call and runs only from a terminal, with a person typing the confirmation. Nothing was sent.",
		);
	}

	const { plugins, loadErrors } = await loadPlugins();
	const found = plugins.find((p) => p.name === options.plugin);
	if (found === undefined) {
		const failed = loadErrors.find((e) => e.name === options.plugin);
		return refuse(
			failed
				? `Plugin ${options.plugin} failed to load: ${failed.error}`
				: `No plugin named ${options.plugin}. Known: ${plugins.map((p) => p.name).join(", ") || "none"}.`,
		);
	}
	if (found.kind !== "search") {
		return refuse(
			`${found.name} is a ${found.kind} plugin; only search plugins run here.`,
		);
	}
	const plugin: SearchPlugin = found;

	// The plugin's secrets, removed from anything saved or printed.
	const secrets = plugin.requiredEnv
		.map((name) => deps.env[name] ?? "")
		.filter((value) => value.trim() !== "");
	const redact = (value: string) =>
		secrets.reduce(
			(t, secret) => t.replaceAll(secret, "[token removed]"),
			value,
		);

	// Every request the plugin sends passes here after the provider's host
	// check. The trigger answer is kept, because it is the only trace of a
	// billed run whose ID did not come back.
	let sent = false;
	let keepAnswer = false;
	let triggerAnswer: { status: number; body: string } | null = null;
	const fetch: Fetch = async (input, init) => {
		sent = true;
		const response = await deps.fetch(input, init);
		if (keepAnswer) {
			let body: string;
			try {
				body = redact(await response.clone().text());
			} catch (error) {
				body = `(the body could not be read: ${redact(messageOf(error))})`;
			}
			triggerAnswer = { status: response.status, body };
		}
		return response;
	};
	const ctx: PluginContext = {
		env: deps.env,
		fetch,
		now: () => new Date(deps.now()),
	};

	say(`Plugin:  ${plugin.name}`);
	let request: TriggerDescription | null = null;
	if (options.mode === "record") {
		const { search, cap } = options;
		request = plugin.describeTrigger(
			search,
			checkLimits(search, cap),
			null,
			ctx,
		);
		say(`Cap:     ${cap} records (at most ${MAX_CAP})`);
		say(
			`Limit enforced by the provider (bills no more than the cap): ${plugin.enforcesRecordLimit}`,
		);
		say(`Search:  ${JSON.stringify(search)}`);
		say(`Request: ${request.method} ${request.url}`);
		say(`Body:    ${JSON.stringify(request.body, null, 2)}`);
		say("\nThis is ONE billed call to the provider.");
	} else {
		say(`Run:     ${options.providerRunId}`);
		say(
			"\nThis polls and downloads a run that already exists. Nothing is triggered.",
		);
	}

	const answer = await deps.ask(
		`Type "${CONFIRMATION_WORD}" to go ahead, anything else to stop: `,
	);
	if (answer.trim() !== CONFIRMATION_WORD) {
		return refuse("Not confirmed. Nothing was sent.");
	}

	const startedAt = deps.now();
	const folder = path.join(deps.fixturesDir, plugin.name);
	await mkdir(folder, { recursive: true });
	const base = path.join(folder, fileStamp(new Date(startedAt)));
	const metaFile = `${base}.meta.json`;
	const sidecar: Record<string, unknown> = {
		plugin: plugin.name,
		mode: options.mode,
		startedAt: new Date(startedAt).toISOString(),
	};
	const save = async (changes: Record<string, unknown>) => {
		Object.assign(sidecar, changes);
		await writeFile(metaFile, `${JSON.stringify(sidecar, null, "\t")}\n`, {
			mode: 0o600,
		});
	};
	const resumeCommand = (id: string) =>
		`bun scripts/record-fixture.ts --plugin ${plugin.name} --snapshot ${id}`;

	let providerRunId: string;
	if (options.mode === "record") {
		const { search, cap } = options;
		// Written before the call, so a crash during it still leaves a trace.
		await save({
			search,
			cap,
			since: null,
			request,
			providerRunId: null,
			status: "triggering",
		});
		keepAnswer = true;
		try {
			providerRunId = await plugin.trigger(
				search,
				checkLimits(search, cap),
				null,
				ctx,
			);
		} catch (error) {
			const message = redact(messageOf(error));
			if (!sent) {
				await unlink(metaFile);
				complain(`refused before sending: ${message}. Nothing was sent.`);
				return 2;
			}
			await save({
				status: "trigger failed",
				error: message,
				triggerResponse: triggerAnswer,
			});
			complain(
				`the trigger failed: ${message}\nThe provider may have started a billed run anyway. Check its dashboard before triggering again. What came back is in ${metaFile}.`,
			);
			return 1;
		} finally {
			keepAnswer = false;
		}
		await save({
			providerRunId,
			status: "triggered",
			triggerResponse: triggerAnswer,
		});
		say(`Provider run ID: ${providerRunId}`);
	} else {
		providerRunId = options.providerRunId;
		await save({ providerRunId, status: "polling" });
	}

	const deadline = startedAt + POLL_DEADLINE_MS;
	for (;;) {
		let ready = false;
		try {
			const state = await plugin.poll(providerRunId, ctx);
			if (state.status === "ready") ready = true;
			if (state.status === "failed") {
				await save({
					status: "failed",
					failure: state.reason,
					durationMs: deps.now() - startedAt,
				});
				complain(`the provider run failed: ${state.reason}`);
				return 1;
			}
			if (!ready) deps.out(".");
		} catch (error) {
			const message = redact(messageOf(error));
			if (!sent) {
				// Only on --snapshot: refused before any request, so no trace.
				await unlink(metaFile);
				complain(`refused before sending: ${message}. Nothing was sent.`);
				return 2;
			}
			if (!worthRetrying(error)) {
				await save({ status: "poll refused", error: message });
				complain(
					`polling run ${providerRunId} failed: ${message}\nDo not trigger again. Once the cause is fixed, resume with:\n  ${resumeCommand(providerRunId)}`,
				);
				return 1;
			}
			await save({ lastPollError: message });
			say(`\nPoll failed, asking again: ${message}`);
		}
		if (ready) break;
		if (deps.now() > deadline) {
			await save({ status: "timed out while polling" });
			complain(
				`run ${providerRunId} was not ready after 30 minutes. Do not trigger again; the run may still finish and is billed once. Fetch it later with:\n  ${resumeCommand(providerRunId)}`,
			);
			return 1;
		}
		await deps.sleep(POLL_EVERY_MS);
	}

	const records: unknown[] = [];
	try {
		for await (const item of plugin.download(providerRunId, ctx)) {
			records.push(item);
		}
	} catch (error) {
		const message = redact(messageOf(error));
		await save({ status: "download failed", error: message });
		complain(
			`downloading run ${providerRunId} failed: ${message}\nDo not trigger again. Fetch it with:\n  ${resumeCommand(providerRunId)}`,
		);
		return 1;
	}
	await writeFile(`${base}.json`, `${JSON.stringify(records, null, "\t")}\n`, {
		mode: 0o600,
	});
	const finishedAt = deps.now();
	const durationMs = finishedAt - startedAt;
	const counts: Record<string, unknown> = { recordCount: records.length };
	if (options.mode === "record") {
		counts.capHit = records.length >= options.cap;
		counts.overCap = records.length > options.cap;
	}
	await save({
		status: "ok",
		finishedAt: new Date(finishedAt).toISOString(),
		durationMs,
		...counts,
	});

	say(
		`\nSaved ${records.length} records in ${Math.round(durationMs / 1000)} s:`,
	);
	say(`  ${base}.json`);
	say(`  ${metaFile}`);
	if (options.mode === "record" && records.length > options.cap) {
		say(
			`WARNING: ${records.length} records came back for a cap of ${options.cap}. The provider did not hold the limit.`,
		);
	}
	return 0;
}

if (import.meta.main) {
	const deps: Deps = {
		env: process.env,
		isTerminal: process.stdin.isTTY === true && process.stdout.isTTY === true,
		async ask(question) {
			const prompt = createInterface({
				input: process.stdin,
				output: process.stdout,
			});
			try {
				return await prompt.question(question);
			} finally {
				prompt.close();
			}
		},
		out: (t) => process.stdout.write(t),
		err: (t) => process.stderr.write(t),
		fetch: (input, init) => globalThis.fetch(input, init),
		now: () => Date.now(),
		sleep: (ms) => sleep(ms),
		fixturesDir: path.join(import.meta.dirname, "..", "fixtures"),
	};
	record(process.argv.slice(2), deps).then(
		(code) => {
			process.exitCode = code;
		},
		(error: unknown) => {
			process.stderr.write(`record-fixture: ${messageOf(error)}\n`);
			process.exitCode = 1;
		},
	);
}
