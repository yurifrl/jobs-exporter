// Cluster checks of sandbox chats, run by hand (docs/designs/substrate-agents.md,
// "Slices"): `task substrate:smoke -- basic [--record]`.
//
// It drives a running stack through its API, as the page does: an API with
// AGENTS_ENABLED=1 and AGENTS_RUNTIME=substrate on a throwaway database, its
// worker, and a substrate host started with SUBSTRATE_TASK_PREFIX=exporter-test-.
// It refuses to go on when a chat's task is not named exporter-test-*, never
// has more than one sandbox alive, and deletes what it made, even on failure
// (through the API, then with `ax delete task` for an exporter-test-* task).
//
//   SMOKE_API_URL   the API, default http://127.0.0.1:4400
//   AX_CONTEXT      default admin@talos-default
//   AX_SERVER       the ax server (--server), as the host takes it; unset: ax's tunnel
//
// `--record` copies the first turn's raw harness stream from the sandbox into
// apps/substrate/src/harnesses/fixtures/ (the parser's fixtures).
//
// Scenarios: basic (slice 1); stream (slice 2); stop and restart (slice 3);
// pause and room (slice 4); omp (slice 5, `--record` for its fixtures);
// agent-file (slice 6: the API with AGENTS_DIR=apps/substrate/test/agents);
// subagents (slice 7); webhook (slice 8: the API with the same AGENTS_DIR and
// AGENT_WEBHOOK_TOKEN, which this script reads from its own environment).
//
// `restart` and `room` run their own substrate host, and `pause` its own
// API, worker and host (from this environment, the same variables `task dev`
// reads), so the stack's own must be stopped first. `restart` kills the host,
// with its `ax` processes, in the middle of a turn and starts a new one;
// `pause` restarts all three while the chat is paused; `room` starts the
// host with SUBSTRATE_TASK_MEMORY=64Gi. Logs go to .tmp/smoke/.

import { mkdirSync, openSync, writeFileSync } from "node:fs";
import { appFetch } from "@exporter/sources";

const API = process.env.SMOKE_API_URL ?? "http://127.0.0.1:4400";
const CONTEXT = process.env.AX_CONTEXT ?? "admin@talos-default";
const PREFIX = "exporter-test-";
const FIXTURES = new URL(
	"../apps/substrate/src/harnesses/fixtures/",
	import.meta.url,
).pathname;

type Part = {
	attempt: number;
	kind: string;
	toolName: string | null;
	input: string;
	output: string | null;
};
type Message = {
	id: number;
	state: string;
	error: string | null;
	parts: Part[];
};
type Chat = {
	id: number;
	state: string;
	error: string | null;
	taskName: string | null;
	messages: Message[];
};

const log = (line: string) =>
	console.log(`${new Date().toISOString().slice(11, 19)} ${line}`);

async function api<T>(
	method: string,
	path: string,
	body?: unknown,
): Promise<T> {
	const response = await appFetch(`${API}/api${path}`, {
		method,
		headers: {
			"content-type": "application/json",
			"x-exporter-started-by": "cli",
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await response.text();
	if (!response.ok) {
		throw new Error(`${method} ${path}: ${response.status} ${text}`);
	}
	return JSON.parse(text) as T;
}

/** `ax` as the host runs it: no proxy, and `--server` when AX_SERVER is set. */
async function ax(args: string[]): Promise<{ code: number; out: string }> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (/proxy/i.test(key) || value === undefined) continue;
		env[key] = value;
	}
	const server = process.env.AX_SERVER?.trim();
	const global = [
		"--context",
		CONTEXT,
		...(server ? ["--server", server] : []),
	];
	for (let attempt = 1; ; attempt++) {
		const child = Bun.spawn(["ax", ...global, ...args], {
			env,
			stdout: "pipe",
			stderr: "pipe",
		});
		const [out, err, code] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
			child.exited,
		]);
		const transport =
			/waiting for kubectl port-forward|timed out waiting for port-forward|does not have a service port|while waiting for connections to become ready|error reading server preface|health check failed/;
		if (code !== 0 && attempt < 5 && transport.test(err)) {
			await Bun.sleep(3000);
			continue;
		}
		return { code, out: code === 0 ? out : err || out };
	}
}

async function until(
	what: string,
	id: number,
	done: (chat: Chat) => boolean,
	ms: number,
): Promise<Chat> {
	const deadline = Date.now() + ms;
	for (;;) {
		const chat = await api<Chat>("GET", `/agents/chats/${id}`);
		if (done(chat)) return chat;
		if (chat.state === "failed") {
			throw new Error(`${what}: the chat failed: ${chat.error}`);
		}
		const failed = chat.messages.find((m) => m.state === "failed");
		if (failed) throw new Error(`${what}: message failed: ${failed.error}`);
		if (Date.now() > deadline) {
			throw new Error(`${what}: not after ${ms / 1000}s (state ${chat.state})`);
		}
		await Bun.sleep(1000);
	}
}

function check(ok: boolean, what: string): void {
	if (!ok) throw new Error(`check failed: ${what}`);
	log(`ok: ${what}`);
}

async function basic(record: boolean): Promise<void> {
	await substrateReady();
	const t0 = Date.now();
	const created = await api<{ id: number }>("POST", "/agents/chats", {
		title: "smoke basic",
		text: "Write /workspace/hello.txt containing hi, then answer done.",
	});
	log(`created chat ${created.id}`);
	let taskName: string | null = null;
	try {
		const first = await until(
			"the first reply",
			created.id,
			(chat) => chat.messages[0]?.state === "done",
			6 * 60_000,
		);
		taskName = first.taskName;
		check(
			taskName?.startsWith(PREFIX) === true,
			`the task is named ${PREFIX}* (${taskName})`,
		);
		const firstMessage = first.messages[0] as Message;
		const text = firstMessage.parts
			.filter((p) => p.kind === "text")
			.map((p) => p.input)
			.join("")
			.trim();
		const tools = firstMessage.parts.filter((p) => p.kind === "tool");
		log(
			`first reply after ${Math.round((Date.now() - t0) / 1000)}s: "${text}", tools: ${tools.map((p) => p.toolName).join(", ")}`,
		);
		check(/\bdone\b/i.test(text), "the first reply says done");
		check(tools.length > 0, "the first reply has a tool part");
		check(
			tools.every((p) => p.output !== null),
			"every tool part has its output",
		);

		const listedTasks = await ax(["get", "tasks"]);
		check(
			listedTasks.out.split("\n").filter((l) => l.includes(PREFIX)).length <= 3,
			"at most 3 exporter-test-* sandboxes",
		);
		const file = await ax([
			"ssh",
			taskName as string,
			"--",
			"cat",
			"/workspace/hello.txt",
		]);
		check(
			file.out.trim() === "hi",
			`the sandbox has /workspace/hello.txt = "${file.out.trim()}"`,
		);
		if (record) {
			const turn = `/workspace/.exporter/turns/m${firstMessage.id}-a1/out.jsonl`;
			const raw = await ax(["ssh", taskName as string, "--", "cat", turn]);
			if (raw.code !== 0) throw new Error(`could not read ${turn}: ${raw.out}`);
			writeFileSync(`${FIXTURES}claude-code-tool-turn.jsonl`, raw.out);
			log(
				`recorded ${raw.out.split("\n").length - 1} lines into claude-code-tool-turn.jsonl`,
			);
		}

		await api("POST", `/agents/chats/${created.id}/messages`, {
			text: "What did you write?",
		});
		const second = await until(
			"the second reply",
			created.id,
			(chat) => chat.messages[1]?.state === "done",
			5 * 60_000,
		);
		const secondMessage = second.messages[1] as Message;
		const answer = secondMessage.parts
			.filter((p) => p.kind === "text")
			.map((p) => p.input)
			.join("")
			.trim();
		log(`second reply: "${answer}"`);
		check(
			/hello\.txt|\bhi\b/i.test(answer),
			"the second reply recalls the file",
		);
		if (record) {
			const turn = `/workspace/.exporter/turns/m${secondMessage.id}-a1/out.jsonl`;
			const raw = await ax(["ssh", taskName as string, "--", "cat", turn]);
			if (raw.code === 0) {
				writeFileSync(`${FIXTURES}claude-code-fork-turn.jsonl`, raw.out);
				log("recorded the second turn into claude-code-fork-turn.jsonl");
			}
		}
	} finally {
		await cleanUp(created.id, taskName);
	}
	const after = await ax(["get", "tasks"]);
	check(
		taskName !== null && !after.out.includes(taskName),
		`the task ${taskName} is gone`,
	);
	log(`smoke basic passed in ${Math.round((Date.now() - t0) / 1000)}s`);
}

/** One Server-Sent Event of the chat stream, and when this script read it. */
type StreamEvent = { kind: string; data: unknown; at: number };

/**
 * Reads `/agents/stream` as the page does, handing each event to `onEvent`
 * with the local time it arrived. Returns a function that closes it.
 */
async function openStream(
	query: string,
	onEvent: (event: StreamEvent) => void,
): Promise<() => void> {
	const controller = new AbortController();
	const response = await appFetch(`${API}/agents/stream${query}`, {
		signal: controller.signal,
	});
	if (!response.ok || response.body === null) {
		throw new Error(`the stream answered ${response.status}`);
	}
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	void (async () => {
		let buffer = "";
		for (;;) {
			const chunk = await reader.read().catch(() => ({ done: true as const }));
			if (chunk.done) return;
			const at = Date.now();
			buffer += decoder.decode(chunk.value, { stream: true });
			let end = buffer.indexOf("\n\n");
			while (end >= 0) {
				const block = buffer.slice(0, end);
				buffer = buffer.slice(end + 2);
				end = buffer.indexOf("\n\n");
				const kind = /^event: (.+)$/m.exec(block)?.[1];
				const data = /^data: (.+)$/m.exec(block)?.[1];
				if (kind && data) onEvent({ kind, data: JSON.parse(data), at });
			}
		}
	})();
	return () => controller.abort();
}

/**
 * The sandbox's clock minus this Mac's, from `date` over `ax ssh`: the
 * sample with the shortest round trip, and half of it as the error.
 */
async function clockOffset(
	task: string,
): Promise<{ offsetMs: number; errorMs: number }> {
	let best: { offsetMs: number; errorMs: number } | null = null;
	for (let i = 0; i < 4; i++) {
		const t0 = Date.now();
		const said = await ax(["ssh", task, "--", "date", "+%s.%N"]);
		const t1 = Date.now();
		const remote = Number.parseFloat(said.out.trim()) * 1000;
		if (said.code !== 0 || !Number.isFinite(remote)) continue;
		const sample = { offsetMs: remote - (t0 + t1) / 2, errorMs: (t1 - t0) / 2 };
		if (best === null || sample.errorMs < best.errorMs) best = sample;
	}
	if (best === null) throw new Error("could not read the sandbox's clock");
	return best;
}

/** Deletes a chat through the API and waits for its tombstone; then checks its task is gone. */
async function cleanUp(chatId: number, taskName: string | null): Promise<void> {
	const deleted = await api<{ deleted: number[] }>(
		"DELETE",
		`/agents/chats/${chatId}`,
	).catch((error: unknown) => {
		log(`delete through the API failed: ${String(error)}`);
		return { deleted: [] };
	});
	log(`asked to delete chats ${deleted.deleted.join(", ")}`);
	const deadline = Date.now() + 3 * 60_000;
	for (;;) {
		const tombstones = await api<{ chats: { id: number }[] }>(
			"GET",
			"/agents/chats?state=deleted",
		).catch(() => ({ chats: [] }));
		if (tombstones.chats.some((chat) => chat.id === chatId)) {
			log(`chat ${chatId} is deleted`);
			break;
		}
		if (Date.now() > deadline) {
			log(`chat ${chatId} did not reach deleted in 3 minutes`);
			break;
		}
		await Bun.sleep(1000);
	}
	if (taskName?.startsWith(PREFIX)) {
		const gone = await ax(["get", "task", taskName]);
		if (gone.code === 0) {
			log(`the task ${taskName} is still there: deleting it directly`);
			await ax(["delete", "task", taskName]);
		}
	}
}

async function substrateReady(): Promise<void> {
	const listed = await api<{ substrate?: { state: string; message: string } }>(
		"GET",
		"/agents",
	);
	check(
		listed.substrate?.state === "ready",
		`the substrate is ready (${listed.substrate?.message ?? "agents.list has no substrate: runtime local"})`,
	);
}

/**
 * Slice 2: the first part reaches the page's stream within 2 s of the
 * harness writing it. The agent runs `date` once; the tool part's output is
 * the sandbox's time when it ran, and the moment its event reaches this
 * script is compared with it, corrected by the clocks' offset.
 */
async function stream(): Promise<void> {
	await substrateReady();
	const { cursor } = await api<{ cursor: number }>("GET", "/agents/chats");
	const t0 = Date.now();
	const created = await api<{ id: number }>("POST", "/agents/chats", {
		title: "smoke stream",
		text: "Run this exact command with Bash once: date +%s.%N\nThen answer with only its output.",
	});
	log(`created chat ${created.id}`);
	const events: StreamEvent[] = [];
	const close = await openStream(
		`?chat=${created.id}&after=${cursor}`,
		(event) => events.push(event),
	);
	let taskName: string | null = null;
	try {
		const done = await until(
			"the reply",
			created.id,
			(chat) => chat.messages[0]?.state === "done",
			6 * 60_000,
		);
		taskName = done.taskName;
		check(
			taskName?.startsWith(PREFIX) === true,
			`the task is named ${PREFIX}* (${taskName})`,
		);
		await Bun.sleep(1500);
		type PartEvent = {
			messageId: number;
			part: { kind: string; output: string | null; input: string };
		};
		const parts = events.filter((e) => e.kind === "part");
		const kinds = [...new Set(events.map((e) => e.kind))];
		log(
			`stream events: ${events.length} (${kinds.join(", ")}), ${parts.length} part events`,
		);
		check(parts.length > 0, "parts arrived through the stream");
		const firstPart = parts[0] as StreamEvent;
		const working = events.find(
			(e) =>
				e.kind === "message" &&
				(e.data as { message: { state: string } }).message.state === "running",
		);
		log(
			`the first part arrived ${((firstPart.at - t0) / 1000).toFixed(1)} s after the chat was created${working ? `, ${((firstPart.at - working.at) / 1000).toFixed(1)} s after the turn started` : ""}`,
		);
		const tool = parts.find((e) => {
			const output = (e.data as PartEvent).part.output;
			return output !== null && /\d{9,}\.\d+/.test(output);
		});
		check(
			tool !== undefined,
			"the tool part's output (the sandbox's date) came through the stream",
		);
		const ranAt =
			Number.parseFloat(
				/(\d{9,}\.\d+)/.exec(
					((tool as StreamEvent).data as PartEvent).part.output ?? "",
				)?.[1] ?? "",
			) * 1000;
		const clock = await clockOffset(taskName as string);
		const latency = (tool as StreamEvent).at - (ranAt - clock.offsetMs);
		log(
			`clock offset ${clock.offsetMs.toFixed(0)} ms (± ${clock.errorMs.toFixed(0)} ms); the tool's output reached the stream ${latency.toFixed(0)} ms after the command ran`,
		);
		check(
			latency <= 2000,
			`the part arrived within 2 s of the harness writing it (${(latency / 1000).toFixed(2)} s, ± ${(clock.errorMs / 1000).toFixed(2)} s)`,
		);
	} finally {
		close();
		await cleanUp(created.id, taskName);
	}
	const after = await ax(["get", "tasks"]);
	check(
		taskName !== null && !after.out.includes(taskName),
		`the task ${taskName} is gone`,
	);
	log(`smoke stream passed in ${Math.round((Date.now() - t0) / 1000)}s`);
}

/** A message as the scenarios read it, with its parts' text. */
function textOf(message: Message | undefined): string {
	return (message?.parts ?? [])
		.filter((p) => p.kind === "text")
		.map((p) => p.input)
		.join("")
		.trim();
}

const LOGS = new URL("../.tmp/smoke/", import.meta.url).pathname;
const ROOT = new URL("../", import.meta.url).pathname;

/**
 * A part of the stack this script runs itself, from this environment: its
 * own process group, so a kill takes its `ax` processes with it, as a crash
 * or a sleeping Mac would. Nothing outlives the script: `stopAll` ends them.
 */
const owned = new Map<string, ReturnType<typeof Bun.spawn>>();
let runs = 0;

function startOwned(
	name: "substrate" | "worker" | "api",
	env: Record<string, string> = {},
): void {
	const where = {
		substrate: ["apps/substrate", "src/main.ts"],
		worker: ["apps/worker", "src/worker.ts"],
		api: ["apps/api", "src/server.ts"],
	}[name];
	mkdirSync(LOGS, { recursive: true });
	const logFile = `${LOGS}${name}-${++runs}.log`;
	const out = openSync(logFile, "a");
	const child = Bun.spawn(["bun", where[1] as string], {
		cwd: `${ROOT}${where[0]}`,
		env: { ...process.env, ...env },
		stdout: out,
		stderr: out,
		detached: true,
	});
	owned.set(name, child);
	log(`started the ${name} (pid ${child.pid}, log ${logFile})`);
}

function killOwned(name: string, signal: "SIGKILL" | "SIGTERM"): void {
	const child = owned.get(name);
	if (child === undefined) return;
	try {
		process.kill(-child.pid, signal);
	} catch {
		// Already gone.
	}
	owned.delete(name);
	log(
		`${signal === "SIGKILL" ? "killed" : "stopped"} the ${name} (pid ${child.pid})`,
	);
}

async function stopAll(): Promise<void> {
	for (const [name, child] of [...owned]) {
		killOwned(name, "SIGTERM");
		await Promise.race([child.exited, Bun.sleep(15_000)]);
	}
}

/** Waits until the API answers, for an API this script restarted. */
async function apiUp(ms = 60_000): Promise<void> {
	const deadline = Date.now() + ms;
	for (;;) {
		const up = await api("GET", "/ping").then(
			() => true,
			() => false,
		);
		if (up) return;
		if (Date.now() > deadline) throw new Error("the API did not come back");
		await Bun.sleep(500);
	}
}

/**
 * Waits until the substrate state is ready (a restarted host may take a
 * probe or two; ax's tunnel may be slow to open). `SMOKE_READY_MS` lengthens
 * the wait, 3 minutes by default.
 */
async function readyAgain(
	ms = Number(process.env.SMOKE_READY_MS ?? 180_000),
): Promise<void> {
	const deadline = Date.now() + ms;
	let said = "";
	for (;;) {
		const listed = await api<{
			substrate?: { state: string; message: string };
		}>("GET", "/agents").catch((error: unknown) => ({
			substrate: { state: "error", message: String(error) },
		}));
		if (listed.substrate?.state === "ready") return;
		said = listed.substrate?.message ?? "agents.list has no substrate";
		if (Date.now() > deadline) {
			throw new Error(`the substrate is not ready again: ${said}`);
		}
		await Bun.sleep(2000);
	}
}

/**
 * Slice 3: Stop during `sleep 60`. A first turn sets a word to remember; the
 * second runs `sleep 60` and is stopped; the third is answered from the
 * session of the first, so it knows the word and not the stopped command.
 */
async function stop(): Promise<void> {
	await substrateReady();
	const t0 = Date.now();
	const created = await api<{ id: number }>("POST", "/agents/chats", {
		title: "smoke stop",
		text: "Remember the word BANANA. Answer only: ok.",
	});
	log(`created chat ${created.id}`);
	let taskName: string | null = null;
	try {
		const first = await until(
			"the first reply",
			created.id,
			(chat) => chat.messages[0]?.state === "done",
			6 * 60_000,
		);
		taskName = first.taskName;
		check(
			taskName?.startsWith(PREFIX) === true,
			`the task is named ${PREFIX}*`,
		);
		await api("POST", `/agents/chats/${created.id}/messages`, {
			text: "Run this exact command with Bash: sleep 60 && echo SLEPT. Then answer done.",
		});
		const sleeping = await until(
			"the sleep",
			created.id,
			(chat) =>
				chat.messages[1]?.state === "running" &&
				(chat.messages[1]?.parts ?? []).some(
					(p) =>
						p.kind === "tool" && p.output === null && /sleep 60/.test(p.input),
				),
			3 * 60_000,
		);
		log(`the second turn runs sleep 60 (message ${sleeping.messages[1]?.id})`);
		await Bun.sleep(3000);
		const asked = Date.now();
		await api("POST", `/agents/chats/${created.id}/stop`, {});
		const stopped = await until(
			"the stopped message",
			created.id,
			(chat) => chat.messages[1]?.state === "stopped",
			60_000,
		);
		const tookMs = Date.now() - asked;
		log(
			`Stop took ${(tookMs / 1000).toFixed(1)} s to show the message stopped`,
		);
		check(
			tookMs <= 10_000,
			`the turn stopped within 10 s (${(tookMs / 1000).toFixed(1)} s)`,
		);
		check(
			stopped.messages[1]?.error === null,
			"the stopped message has no error",
		);
		// The sandbox's side of Stop (killing the turn's processes) goes on
		// after the message shows stopped: give it a few seconds.
		let sleeps = "";
		for (let i = 0; i < 10; i++) {
			const said = await ax([
				"ssh",
				taskName as string,
				"--",
				"sh",
				"-c",
				"for p in /proc/[0-9]*; do tr '\\0' ' ' < $p/cmdline 2>/dev/null; echo; done | grep -c '^sleep 60' || true",
			]);
			sleeps = said.out.trim();
			if (sleeps === "0") break;
			await Bun.sleep(2000);
		}
		check(sleeps === "0", `no sleep 60 runs in the sandbox (${sleeps})`);

		await api("POST", `/agents/chats/${created.id}/messages`, {
			text: "Which word did I ask you to remember, and which shell commands have you run in this conversation? If none, say none.",
		});
		const third = await until(
			"the third reply",
			created.id,
			(chat) => chat.messages[2]?.state === "done",
			5 * 60_000,
		);
		const answer = textOf(third.messages[2]);
		log(`third reply: "${answer}"`);
		check(
			/banana/i.test(answer),
			"the third reply knows the word from the first turn",
		);
		check(
			!/sleep|SLEPT/i.test(answer),
			"the third reply does not mention the stopped turn",
		);
	} finally {
		await cleanUp(created.id, taskName);
	}
	log(`smoke stop passed in ${Math.round((Date.now() - t0) / 1000)}s`);
}

/**
 * Slice 3: the substrate host is killed (with its `ax` processes) during a
 * 40 s turn and started again; the turn re-attaches and ends done once.
 */
async function restart(): Promise<void> {
	startOwned("substrate");
	try {
		await readyAgain();
		const t0 = Date.now();
		const created = await api<{ id: number }>("POST", "/agents/chats", {
			title: "smoke restart",
			text: "Run this exact command with Bash: sleep 40 && echo FORTY. Then answer with its output.",
		});
		log(`created chat ${created.id}`);
		let taskName: string | null = null;
		try {
			const running = await until(
				"the sleep",
				created.id,
				(chat) =>
					(chat.messages[0]?.parts ?? []).some(
						(p) => p.kind === "tool" && /sleep 40/.test(p.input),
					),
				6 * 60_000,
			);
			taskName = running.taskName;
			const message = running.messages[0] as Message;
			await Bun.sleep(5000);
			killOwned("substrate", "SIGKILL");
			await Bun.sleep(3000);
			startOwned("substrate");
			const done = await until(
				"the reply after the restart",
				created.id,
				(chat) => chat.messages[0]?.state === "done",
				6 * 60_000,
			);
			const after = done.messages[0] as Message & { attempts?: number };
			const tool = after.parts.find((p) => p.kind === "tool");
			log(
				`done ${Math.round((Date.now() - t0) / 1000)} s after the start; tool output "${tool?.output?.trim()}", reply "${textOf(after)}"`,
			);
			check(after.state === "done", "the message ended done");
			check(
				tool?.output?.includes("FORTY") === true,
				"the tool part has the command's output",
			);
			check(
				after.parts.every((p) => p.attempt === 1),
				"every part is attempt 1: the turn was re-attached, not run again",
			);
			const turns = await ax([
				"ssh",
				taskName as string,
				"--",
				"ls",
				"/workspace/.exporter/turns",
			]);
			const folders = turns.out
				.split(/\s+/)
				.filter((f) => f.startsWith(`m${message.id}-`));
			check(
				folders.length === 1 && folders[0] === `m${message.id}-a1`,
				`one turn ran for the message (${folders.join(", ")})`,
			);
		} finally {
			await cleanUp(created.id, taskName);
		}
		log(`smoke restart passed in ${Math.round((Date.now() - t0) / 1000)}s`);
	} finally {
		await stopAll();
	}
}

/**
 * Slice 4: a chat writes a file and answers; it is paused (its task is
 * suspended); the API, the worker and the host are restarted; Continue
 * brings it back, and the agent still has its file and remembers its words.
 */
async function pause(): Promise<void> {
	const stack = ["api", "worker", "substrate"] as const;
	for (const name of stack) startOwned(name);
	try {
		await apiUp();
		await readyAgain();
		const t0 = Date.now();
		const created = await api<{ id: number }>("POST", "/agents/chats", {
			title: "smoke pause",
			text: "Write /workspace/note.txt containing the word KIWI, then answer with the single word: written.",
		});
		log(`created chat ${created.id}`);
		let taskName: string | null = null;
		try {
			const first = await until(
				"the first reply",
				created.id,
				(chat) => chat.messages[0]?.state === "done",
				6 * 60_000,
			);
			taskName = first.taskName;
			log(`first reply: "${textOf(first.messages[0])}"`);
			const asked = Date.now();
			await api("POST", `/agents/chats/${created.id}/pause`, {});
			await until(
				"the paused chat",
				created.id,
				(chat) => chat.state === "paused",
				3 * 60_000,
			);
			log(`paused in ${((Date.now() - asked) / 1000).toFixed(1)} s`);
			// A suspended task reads "Unknown" in `ax get tasks` and `state: 8`
			// in `ax get task` (observed); its Ready condition says why.
			const yaml = (await ax(["get", "task", taskName as string])).out;
			const reason = /reason: (\w+)\s+message: (.+)/.exec(
				yaml.slice(yaml.indexOf("type: Ready")),
			);
			log(
				`the task's Ready condition: ${reason?.[1]} (${reason?.[2]?.trim()})`,
			);
			check(reason?.[1] === "Suspended", "the task is suspended");
			const listed = await api<{ substrate?: { sandboxes: { live: number } } }>(
				"GET",
				"/agents",
			);
			check(
				listed.substrate?.sandboxes.live === 0,
				"a paused chat holds no sandbox place",
			);

			for (const name of stack) killOwned(name, "SIGTERM");
			await Bun.sleep(5000);
			for (const name of stack) startOwned(name);
			await apiUp();
			await readyAgain();

			const resumedAt = Date.now();
			await api("POST", `/agents/chats/${created.id}/continue`, {});
			await until(
				"the chat back up",
				created.id,
				(chat) => chat.state === "ready",
				6 * 60_000,
			);
			log(`continued in ${((Date.now() - resumedAt) / 1000).toFixed(1)} s`);
			await api("POST", `/agents/chats/${created.id}/messages`, {
				text: "Without using any tool: which file did you write, and what was your exact answer to my first message? Then read the file with a tool and give its content.",
			});
			const second = await until(
				"the reply after Continue",
				created.id,
				(chat) => chat.messages[1]?.state === "done",
				5 * 60_000,
			);
			const answer = textOf(second.messages[1]);
			log(`reply after Continue: "${answer}"`);
			check(/note\.txt/i.test(answer), "it recalls the file it wrote");
			check(/written/i.test(answer), "it recalls its words");
			check(/KIWI/.test(answer), "the file is still there with its content");
		} finally {
			await cleanUp(created.id, taskName);
		}
		log(`smoke pause passed in ${Math.round((Date.now() - t0) / 1000)}s`);
	} finally {
		await stopAll();
	}
}

/**
 * Slice 4: with SUBSTRATE_TASK_MEMORY=64Gi the cluster has no room for the
 * sandbox; the chat fails with the cluster's words, and no task is left.
 */
async function room(): Promise<void> {
	startOwned("substrate", { SUBSTRATE_TASK_MEMORY: "64Gi" });
	try {
		await readyAgain();
		const t0 = Date.now();
		const created = await api<{ id: number }>("POST", "/agents/chats", {
			title: "smoke room",
			text: "Answer ok.",
		});
		log(`created chat ${created.id}`);
		const task = `${PREFIX}${created.id}`;
		let error: string | null = null;
		try {
			const deadline = Date.now() + 6 * 60_000;
			for (;;) {
				const chat = await api<Chat>("GET", `/agents/chats/${created.id}`);
				if (chat.state === "failed") {
					error = chat.error;
					break;
				}
				if (Date.now() > deadline) throw new Error("the chat did not fail");
				await Bun.sleep(1000);
			}
			log(
				`the chat failed after ${Math.round((Date.now() - t0) / 1000)} s: ${error}`,
			);
			check(
				/no worker has room/i.test(error ?? ""),
				"the chat's error is the cluster's no-room answer",
			);
			const left = await ax(["get", "task", task]);
			check(left.code !== 0, `no task ${task} is left`);
		} finally {
			await cleanUp(created.id, task);
		}
		log(`smoke room passed in ${Math.round((Date.now() - t0) / 1000)}s`);
	} finally {
		await stopAll();
	}
}

/** The live processes of a sandbox whose command line matches `pattern` (zombies left out). */
async function liveProcesses(task: string, pattern: string): Promise<string[]> {
	const said = await ax([
		"ssh",
		task,
		"--",
		"sh",
		"-c",
		"for p in /proc/[0-9]*; do s=$(cut -d' ' -f3 $p/stat 2>/dev/null); [ \"$s\" = Z ] && continue; c=$(tr '\\0' ' ' < $p/cmdline 2>/dev/null); [ -n \"$c\" ] && echo \"$p $c\"; done",
	]);
	const re = new RegExp(pattern);
	return said.out
		.split("\n")
		.filter((line) => re.test(line) && !/for p in \/proc/.test(line));
}

/**
 * Slice 5: a blank omp chat. A tool turn (omp is installed at setup), a
 * dependent second message answered from memory, Stop during `sleep 60`
 * (no omp process or sleep left), and Pause, Continue and recall. With
 * `--record` the first two turns' raw streams become the omp fixtures.
 */
async function omp(record: boolean): Promise<void> {
	await readyAgain();
	const t0 = Date.now();
	const created = await api<{ id: number }>("POST", "/agents/chats", {
		title: "smoke omp",
		harness: "omp",
		// Haiku on omp may skip thinking on an easy task (observed twice on
		// 2026-12-14); a small sum it must reason about makes it think.
		text: "Think step by step before you act: work out 17 times 23 and whether the result is prime. Then write /workspace/hello.txt containing hi with one bash command, and answer done.",
	});
	log(`created omp chat ${created.id}`);
	let taskName: string | null = null;
	try {
		const first = await until(
			"the first reply",
			created.id,
			(chat) => chat.messages[0]?.state === "done",
			10 * 60_000,
		);
		taskName = first.taskName;
		check(
			taskName?.startsWith(PREFIX) === true,
			`the task is named ${PREFIX}* (${taskName})`,
		);
		const firstMessage = first.messages[0] as Message;
		const tools = firstMessage.parts.filter((p) => p.kind === "tool");
		const thinking = firstMessage.parts.filter((p) => p.kind === "thinking");
		log(
			`first reply after ${Math.round((Date.now() - t0) / 1000)}s: "${textOf(firstMessage)}", tools: ${tools.map((p) => p.toolName).join(", ")}, thinking: ${thinking.map((p) => p.input.length).join(", ")} characters`,
		);
		check(/\bdone\b/i.test(textOf(firstMessage)), "the first reply says done");
		check(tools.length > 0, "the first reply has a tool part");
		check(
			tools.every((p) => p.output !== null),
			"every tool part has its output",
		);
		const file = await ax([
			"ssh",
			taskName as string,
			"--",
			"cat",
			"/workspace/hello.txt",
		]);
		check(
			file.out.trim() === "hi",
			"the sandbox has /workspace/hello.txt = hi",
		);
		if (record) {
			const turn = `/workspace/.exporter/turns/m${firstMessage.id}-a1/out.jsonl`;
			const raw = await ax(["ssh", taskName as string, "--", "cat", turn]);
			if (raw.code !== 0) throw new Error(`could not read ${turn}: ${raw.out}`);
			writeFileSync(`${FIXTURES}omp-tool-turn.jsonl`, raw.out);
			log(
				`recorded ${raw.out.split("\n").length - 1} lines into omp-tool-turn.jsonl`,
			);
		}

		await api("POST", `/agents/chats/${created.id}/messages`, {
			text: "Without using any tool: what did you write, and where?",
		});
		const second = await until(
			"the second reply",
			created.id,
			(chat) => chat.messages[1]?.state === "done",
			5 * 60_000,
		);
		const secondMessage = second.messages[1] as Message;
		log(`second reply: "${textOf(secondMessage)}"`);
		check(
			/hello\.txt/i.test(textOf(secondMessage)),
			"the second reply recalls the file",
		);
		check(
			secondMessage.parts.every((p) => p.kind !== "tool"),
			"the second reply used no tool",
		);
		const thought = [firstMessage, secondMessage]
			.flatMap((m) => m.parts)
			.filter((p) => p.kind === "thinking" && p.input.trim() !== "");
		check(thought.length > 0, "omp streamed thinking text");
		if (record) {
			const turn = `/workspace/.exporter/turns/m${secondMessage.id}-a1/out.jsonl`;
			const raw = await ax(["ssh", taskName as string, "--", "cat", turn]);
			if (raw.code === 0) {
				writeFileSync(`${FIXTURES}omp-fork-turn.jsonl`, raw.out);
				log("recorded the second turn into omp-fork-turn.jsonl");
			}
		}
		const before = await liveProcesses(taskName as string, "\\bomp\\b|bun");
		log(
			`omp or bun processes between turns: ${before.length} (${before.join(" | ")})`,
		);

		await api("POST", `/agents/chats/${created.id}/messages`, {
			text: "Run this exact command with bash: sleep 60 && echo SLEPT. Then answer done.",
		});
		await until(
			"the sleep",
			created.id,
			(chat) =>
				chat.messages[2]?.state === "running" &&
				(chat.messages[2]?.parts ?? []).some(
					(p) =>
						p.kind === "tool" && p.output === null && /sleep 60/.test(p.input),
				),
			3 * 60_000,
		);
		await Bun.sleep(3000);
		const asked = Date.now();
		await api("POST", `/agents/chats/${created.id}/stop`, {});
		await until(
			"the stopped message",
			created.id,
			(chat) => chat.messages[2]?.state === "stopped",
			60_000,
		);
		const tookMs = Date.now() - asked;
		check(
			tookMs <= 10_000,
			`the omp turn stopped within 10 s (${(tookMs / 1000).toFixed(1)} s)`,
		);
		let left: string[] = [];
		for (let i = 0; i < 10; i++) {
			left = await liveProcesses(taskName as string, "sleep 60|\\bomp\\b|bun");
			if (left.length === 0) break;
			await Bun.sleep(2000);
		}
		check(
			left.length === 0,
			`no sleep, omp or bun process is left after Stop (${left.join(" | ") || "none"})`,
		);

		await api("POST", `/agents/chats/${created.id}/pause`, {});
		await until(
			"the paused chat",
			created.id,
			(c) => c.state === "paused",
			10 * 60_000,
		);
		log("paused");
		const resumedAt = Date.now();
		await api("POST", `/agents/chats/${created.id}/continue`, {});
		await until(
			"the chat back up",
			created.id,
			(c) => c.state === "ready",
			8 * 60_000,
		);
		log(`continued in ${((Date.now() - resumedAt) / 1000).toFixed(1)} s`);
		await api("POST", `/agents/chats/${created.id}/messages`, {
			text: "Without using any tool: which file did you write first, and which shell commands have you run in this conversation?",
		});
		const last = await until(
			"the reply after Continue",
			created.id,
			(chat) => chat.messages[3]?.state === "done",
			5 * 60_000,
		);
		const answer = textOf(last.messages[3]);
		log(`reply after Continue: "${answer}"`);
		check(/hello\.txt/i.test(answer), "it recalls the file after Continue");
		check(
			!/sleep|SLEPT/i.test(answer),
			"it does not remember the stopped turn",
		);
	} finally {
		await cleanUp(created.id, taskName);
	}
	log(`smoke omp passed in ${Math.round((Date.now() - t0) / 1000)}s`);
}

type Request = {
	requestId: string;
	kind: string;
	name: string | null;
	state: string;
	ok: boolean | null;
	answer: string | null;
	createdAt: string;
	answeredAt: string | null;
};

/**
 * Slice 6: agent files in sandboxes, against a throwaway database with one
 * made-up submission. The API must read the test agent files
 * (AGENTS_DIR=apps/substrate/test/agents). A file listing an attended
 * operation is invalid and refused. For each harness, a `shell: false` file
 * with `tools: [submissions.get, submissions.setFields]` reads the
 * submission and writes a field through the app (as `agent`, so the field
 * is marked AI), and has no shell.
 */
async function agentFile(): Promise<void> {
	await readyAgain();
	const t0 = Date.now();
	const listed = await api<{
		agents: { name: string; valid: boolean; error: string | null }[];
	}>("GET", "/agents");
	const names = listed.agents.map((a) => a.name);
	if (!names.includes("smoke-note-writer")) {
		throw new Error(
			"the API does not read the test agent files: start it with AGENTS_DIR=apps/substrate/test/agents",
		);
	}
	const submitter = listed.agents.find((a) => a.name === "smoke-submitter");
	check(
		submitter?.valid === false &&
			/only for the page and the CLI/.test(submitter.error ?? ""),
		`a file listing submissions.submit is invalid (${submitter?.error})`,
	);
	const refused = await api("POST", "/agents/chats", {
		agent: "smoke-submitter",
	}).then(
		() => "created",
		(error: unknown) => String(error),
	);
	check(/agent_invalid|not valid/.test(refused), "and it cannot start a chat");

	const submission = await api<{ id: number; title: string }>(
		"POST",
		"/submissions",
		{ title: "Smoke platform engineer", companyName: "Smoke Example Ltd" },
	);
	log(`made-up submission ${submission.id}`);

	for (const agent of ["smoke-note-writer", "smoke-note-writer-omp"]) {
		const started = Date.now();
		const created = await api<{ id: number; harness: string }>(
			"POST",
			"/agents/chats",
			{
				agent,
				inputs: [{ name: "submissionId", value: String(submission.id) }],
			},
		);
		log(`created chat ${created.id} for ${agent} (${created.harness})`);
		let taskName: string | null = null;
		try {
			const done = await until(
				`${agent}'s reply`,
				created.id,
				(chat) => chat.messages[0]?.state === "done",
				10 * 60_000,
			);
			taskName = done.taskName;
			const message = done.messages[0] as Message;
			const answer = textOf(message);
			const tools = message.parts.filter((p) => p.kind === "tool");
			log(
				`${agent} answered after ${Math.round((Date.now() - started) / 1000)} s: "${answer}"; tools: ${tools.map((p) => p.toolName).join(", ")}`,
			);
			const detail = await api<{ requests: Request[] }>(
				"GET",
				`/agents/chats/${created.id}`,
			);
			for (const request of detail.requests) {
				const took =
					request.answeredAt === null
						? "unanswered"
						: `${Date.parse(request.answeredAt) - Date.parse(request.createdAt)} ms on the host`;
				log(
					`  request ${request.kind} ${request.name}: ${request.state}, ok ${request.ok}, ${took}`,
				);
			}
			const called = detail.requests.map((r) => `${r.name}:${r.ok}`);
			check(
				called.includes("submissions_get:true") &&
					called.includes("submissions_setFields:true"),
				`${agent} called submissions_get and submissions_setFields through the host (${called.join(", ")})`,
			);
			check(
				tools.every(
					(p) =>
						!/^(bash|Bash|Read|Edit|Write|read|edit|write)$/.test(
							p.toolName ?? "",
						),
				),
				`${agent} ran no built-in tool`,
			);
			check(!/shell: yes/i.test(answer), `${agent} says it has no shell`);
			const spec = await ax([
				"ssh",
				taskName as string,
				"--",
				"cat",
				`/workspace/.exporter/turns/m${message.id}-a1/spec.json`,
			]);
			const argv = (JSON.parse(spec.out) as { argv: string[] }).argv;
			const toolsArg = argv[argv.indexOf("--tools") + 1] ?? "";
			log(`  --tools "${toolsArg}"`);
			check(
				!/bash/i.test(toolsArg),
				`${agent}'s harness was given no shell tool`,
			);
			if (created.harness === "claude-code") {
				// The tools Claude Code itself says it has, in its init event:
				// with `--tools ""` only the MCP tools, so no built-in one.
				const out = await ax([
					"ssh",
					taskName as string,
					"--",
					"head",
					"-c",
					"200000",
					`/workspace/.exporter/turns/m${message.id}-a1/out.jsonl`,
				]);
				const init = out.out
					.split("\n")
					.flatMap((line) => {
						try {
							return [JSON.parse(line) as Record<string, unknown>];
						} catch {
							return [];
						}
					})
					.find((ev) => ev.type === "system" && ev.subtype === "init");
				const listed = (init?.tools ?? []) as string[];
				log(`  Claude Code's init lists the tools: ${listed.join(", ")}`);
				check(
					listed.length > 0 &&
						listed.every((tool) => tool.startsWith("mcp__exporter__")),
					`${agent}'s Claude Code has only the app's MCP tools, no built-in one`,
				);
			}
			const read = await api<{
				fields: { label: string; value: unknown; valueOrigin: string | null }[];
			}>("GET", `/submissions/${submission.id}`);
			const field = read.fields.find((f) => f.label === "Smoke note");
			log(`  the field: ${JSON.stringify(field)}`);
			check(
				field !== undefined &&
					JSON.stringify(field.value).includes("Smoke platform engineer"),
				"the field holds the submission's title",
			);
			check(
				field?.valueOrigin === "ai",
				"the field is marked as written by AI (valueOrigin ai)",
			);
		} finally {
			await cleanUp(created.id, taskName);
		}
	}
	log(`smoke agent-file passed in ${Math.round((Date.now() - t0) / 1000)}s`);
}

type ChatRow = {
	id: number;
	parentChatId: number | null;
	level: number;
	state: string;
	taskName: string | null;
};

/** The chats under a top-level chat, by ID. */
async function chatsUnder(rootId: number): Promise<ChatRow[]> {
	const listed = await api<{ chats: (ChatRow & { rootChatId: number })[] }>(
		"GET",
		"/agents/chats",
	);
	return listed.chats
		.filter((chat) => chat.rootChatId === rootId && chat.id !== rootId)
		.sort((a, b) => a.id - b.id);
}

/** Pids of this Mac's `ax ssh` running the request watcher of a task. */
async function watcherPids(task: string): Promise<number[]> {
	const found = Bun.spawnSync([
		"pgrep",
		"-f",
		`ssh ${task} -- .*exporter-agent watch`,
	]);
	return new TextDecoder()
		.decode(found.stdout)
		.split("\n")
		.filter((line) => line.trim() !== "")
		.map(Number);
}

/**
 * Slice 7: subagents (the proof of concept's scenarios 1, 6, 5 and 8, in
 * that order, never more than 3 sandboxes). A blank Claude Code chat starts a
 * child that writes a poem in its own sandbox and quotes it; the parent's
 * request watcher is killed while it waits on the child, and the child gets
 * the message once; the child starts a grandchild (level 3), whose own start
 * is refused; deleting the parent deletes all three and their tasks.
 */
async function subagents(): Promise<void> {
	await readyAgain();
	const t0 = Date.now();
	const parent = await api<{ id: number }>("POST", "/agents/chats", {
		title: "smoke subagents",
		text: "Use your agents_start tool (wait for it) to start one agent with this task: 'Write /workspace/poem.txt containing a two-line poem about the sea, then answer with exactly the poem.' Then answer me with the poem it answered, word for word.",
	});
	log(`created parent chat ${parent.id}`);
	const tasks = new Set<string>();
	try {
		const first = await until(
			"the parent's first answer",
			parent.id,
			(chat) => chat.messages[0]?.state === "done",
			15 * 60_000,
		);
		const parentTask = first.taskName as string;
		tasks.add(parentTask);
		const [child] = await chatsUnder(parent.id);
		if (child === undefined) throw new Error("no child chat was made");
		tasks.add(child.taskName as string);
		log(
			`1. the parent answered after ${Math.round((Date.now() - t0) / 1000)} s; child ${child.id} at level ${child.level} (${child.taskName})`,
		);
		check(
			child.parentChatId === parent.id && child.level === 2,
			"the child is under the parent, at level 2",
		);
		const poem = await ax([
			"ssh",
			child.taskName as string,
			"--",
			"cat",
			"/workspace/poem.txt",
		]);
		const lines = poem.out
			.split("\n")
			.map((l) => l.trim())
			.filter(Boolean);
		log(`   the child's poem.txt: ${JSON.stringify(lines)}`);
		check(
			poem.code === 0 && lines.length >= 2,
			"the poem is in the child's sandbox",
		);
		const inParent = await ax([
			"ssh",
			parentTask,
			"--",
			"test",
			"-e",
			"/workspace/poem.txt",
		]);
		check(inParent.code !== 0, "and not in the parent's");
		const answer = textOf(first.messages[0]);
		check(
			answer.includes(lines[0] as string),
			"the parent quotes the child's answer",
		);

		// 6. The watcher dies while the parent waits on the child.
		await api("POST", `/agents/chats/${parent.id}/messages`, {
			text: `Use your agents_send tool (wait for it) to send agent ${child.id} this message: 'Run this exact command with Bash: sleep 20. Then answer with the second line of the poem you wrote, from memory.' Then tell me what it answered.`,
		});
		let killed = 0;
		const deadline = Date.now() + 8 * 60_000;
		for (;;) {
			const detail = await api<{ requests: Request[] }>(
				"GET",
				`/agents/chats/${parent.id}`,
			);
			const waiting = detail.requests.find(
				(r) => r.kind === "agents_send" && r.state === "handling",
			);
			if (waiting !== undefined) {
				const pids = await watcherPids(parentTask);
				for (const pid of pids) process.kill(pid, "SIGKILL");
				killed = pids.length;
				log(
					`6. killed the parent's watcher (${pids.join(", ")}) while it handled agents_send ${waiting.requestId}`,
				);
				break;
			}
			if (Date.now() > deadline)
				throw new Error("the parent never called agents_send");
			await Bun.sleep(500);
		}
		check(killed > 0, "a watcher was running and was killed");
		const second = await until(
			"the parent's second answer",
			parent.id,
			(chat) => chat.messages[1]?.state === "done",
			10 * 60_000,
		);
		log(`   the parent's second answer: "${textOf(second.messages[1])}"`);
		const childDetail = await api<{ messages: { sentBy: string }[] }>(
			"GET",
			`/agents/chats/${child.id}`,
		);
		const fromParent = childDetail.messages.filter((m) => m.sentBy === "agent");
		check(
			fromParent.length === 2,
			`the child got the parent's message once (${fromParent.length} messages from the parent)`,
		);
		check(
			textOf(second.messages[1]).includes(lines[1] as string),
			"the parent got the child's answer",
		);

		// 5. Level 3: the child starts a grandchild, whose own start is refused.
		await api("POST", `/agents/chats/${parent.id}/messages`, {
			text: `Use your agents_send tool (wait for it) to send agent ${child.id} this message: 'Use your agents_start tool (wait for it) to start one agent with this task: Use your agents_start tool to start one more agent with the task "say hi", and answer with the exact text the tool returned.' Then tell me exactly what it answered.`,
		});
		await until(
			"the parent's third answer",
			parent.id,
			(chat) => chat.messages[2]?.state === "done",
			15 * 60_000,
		);
		const grandchild = (await chatsUnder(parent.id)).find(
			(chat) => chat.parentChatId === child.id,
		);
		if (grandchild === undefined) throw new Error("the child made no agent");
		tasks.add(grandchild.taskName as string);
		const gDetail = await api<{ requests: Request[] }>(
			"GET",
			`/agents/chats/${grandchild.id}`,
		);
		const refusal = gDetail.requests.find((r) => r.kind === "agents_start");
		log(
			`5. grandchild ${grandchild.id} at level ${grandchild.level}: its agents_start answered ${refusal?.ok}: ${refusal?.answer}`,
		);
		check(grandchild.level === 3, "the grandchild is at level 3");
		check(
			refusal?.ok === false &&
				/nest at most 3 levels/.test(refusal.answer ?? ""),
			"its agents_start was refused at level 3",
		);
		const listed = await ax(["get", "tasks"]);
		const alive = listed.out
			.split("\n")
			.filter((l) => l.includes(PREFIX)).length;
		check(alive <= 3, `never more than 3 sandboxes (${alive} now)`);
	} finally {
		// 8. Deleting the parent deletes all of them.
		const startedDelete = Date.now();
		await cleanUp(parent.id, null);
		const under = await api<{ chats: { id: number; rootChatId: number }[] }>(
			"GET",
			"/agents/chats?state=deleted",
		);
		const gone = under.chats.filter((c) => c.rootChatId === parent.id).length;
		log(
			`8. deleting the parent deleted ${gone} chats in ${((Date.now() - startedDelete) / 1000).toFixed(1)} s`,
		);
		for (const task of tasks) {
			for (let i = 0; i < 60; i++) {
				if ((await ax(["get", "task", task])).code !== 0) break;
				await Bun.sleep(2000);
			}
			const left = await ax(["get", "task", task]);
			if (left.code === 0 && task.startsWith(PREFIX)) {
				log(`the task ${task} is still there: deleting it directly`);
				await ax(["delete", "task", task]);
			}
			check(left.code !== 0, `the task ${task} is gone`);
		}
	}
	log(`smoke subagents passed in ${Math.round((Date.now() - t0) / 1000)}s`);
}

/**
 * Slice 8: the agents' webhook. A POST without the token is refused (401); one
 * with it starts a chat of `smoke-hook` as `webhook`, whose agent answers the
 * code word it was sent. The API must read the test agent files and have
 * AGENT_WEBHOOK_TOKEN, the same value this script has.
 */
async function webhook(): Promise<void> {
	await readyAgain();
	const token = process.env.AGENT_WEBHOOK_TOKEN?.trim() ?? "";
	if (token === "")
		throw new Error("set AGENT_WEBHOOK_TOKEN, as the API has it");
	const t0 = Date.now();
	const hook = (headers: Record<string, string>, body: unknown) =>
		appFetch(`${API}/hooks/agents/smoke-hook`, {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body: JSON.stringify(body),
		});
	const refused = await hook({}, { text: "no token" });
	check(refused.status === 401, `without the token: ${refused.status}`);
	const wrong = await hook(
		{ authorization: "Bearer wrong-token-of-enough-length-xxxxxxxxxx" },
		{ text: "wrong token" },
	);
	check(wrong.status === 401, `with a wrong token: ${wrong.status}`);
	const word = `PELICAN${Math.floor(Math.random() * 900 + 100)}`;
	const started = await hook(
		{ authorization: `Bearer ${token}` },
		{ text: `The code word is ${word}.`, inputs: { source: "smoke" } },
	);
	const body = (await started.json()) as {
		chatId?: number;
		url?: string;
		message?: string;
	};
	check(
		started.status === 202 && typeof body.chatId === "number",
		`with the token: ${started.status} ${JSON.stringify(body)}`,
	);
	const chatId = body.chatId as number;
	let taskName: string | null = null;
	try {
		const done = await until(
			"the webhook chat's answer",
			chatId,
			(chat) => chat.messages[0]?.state === "done",
			10 * 60_000,
		);
		taskName = done.taskName;
		const detail = await api<{
			startedBy: string;
			messages: { sentBy: string; text: string }[];
		}>("GET", `/agents/chats/${chatId}`);
		const answer = textOf(done.messages[0]);
		log(
			`chat ${chatId} answered after ${Math.round((Date.now() - t0) / 1000)} s: "${answer}"`,
		);
		check(detail.startedBy === "webhook", "the chat is started by webhook");
		check(
			detail.messages[0]?.sentBy === "webhook",
			"its message is sent by webhook",
		);
		check(answer.includes(word), `the agent answered the code word ${word}`);
		check(
			body.url?.endsWith(`/#agents/${chatId}`) === true,
			`the answer links the chat (${body.url})`,
		);
	} finally {
		await cleanUp(chatId, taskName);
	}
	log(`smoke webhook passed in ${Math.round((Date.now() - t0) / 1000)}s`);
}

const [scenario, ...flags] = process.argv.slice(2);
if (scenario === "basic") {
	await basic(flags.includes("--record"));
} else if (scenario === "stream") {
	await stream();
} else if (scenario === "stop") {
	await stop();
} else if (scenario === "restart") {
	await restart();
} else if (scenario === "pause") {
	await pause();
} else if (scenario === "room") {
	await room();
} else if (scenario === "omp") {
	await omp(flags.includes("--record"));
} else if (scenario === "agent-file") {
	await agentFile();
} else if (scenario === "subagents") {
	await subagents();
} else if (scenario === "webhook") {
	await webhook();
} else {
	console.error(
		"usage: bun scripts/substrate-smoke.ts basic [--record] | stream | stop | restart | pause | room | omp [--record] | agent-file | subagents | webhook",
	);
	process.exit(2);
}
