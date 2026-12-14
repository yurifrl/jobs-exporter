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
//
// `--record` copies the first turn's raw harness stream from the sandbox into
// apps/substrate/src/harnesses/fixtures/ (the parser's fixtures).
//
// Scenarios: basic (slice 1). Later slices add theirs.

import { writeFileSync } from "node:fs";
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

/** `ax` with the proof of concept's environment: no AX_SERVER, no proxy. */
async function ax(args: string[]): Promise<{ code: number; out: string }> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (key === "AX_SERVER" || /proxy/i.test(key) || value === undefined) {
			continue;
		}
		env[key] = value;
	}
	for (let attempt = 1; ; attempt++) {
		const child = Bun.spawn(["ax", "--context", CONTEXT, ...args], {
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
			/waiting for kubectl port-forward|error reading server preface|health check failed/;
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
	const listed = await api<{ substrate?: { state: string; message: string } }>(
		"GET",
		"/agents",
	);
	check(
		listed.substrate?.state === "ready",
		`the substrate is ready (${listed.substrate?.message ?? "agents.list has no substrate: runtime local"})`,
	);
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
		const deleted = await api<{ deleted: number[] }>(
			"DELETE",
			`/agents/chats/${created.id}`,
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
			if (tombstones.chats.some((chat) => chat.id === created.id)) {
				log(`chat ${created.id} is deleted`);
				break;
			}
			if (Date.now() > deadline) {
				log(`chat ${created.id} did not reach deleted in 3 minutes`);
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
	const after = await ax(["get", "tasks"]);
	check(
		taskName !== null && !after.out.includes(taskName),
		`the task ${taskName} is gone`,
	);
	log(`smoke basic passed in ${Math.round((Date.now() - t0) / 1000)}s`);
}

const [scenario, ...flags] = process.argv.slice(2);
if (scenario === "basic") {
	await basic(flags.includes("--record"));
} else {
	console.error("usage: bun scripts/substrate-smoke.ts basic [--record]");
	process.exit(2);
}
