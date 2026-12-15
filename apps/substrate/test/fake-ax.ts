#!/usr/bin/env bun
// The fake `ax` (docs/designs/substrate-agents.md, "Slices"), pointed to by
// `AX_PATH` in tests. It never touches a cluster. Tasks are folders under
// `FAKE_AX_DIR`, each with a `state` file. It answers:
//   apply -f -                       (the manifest on stdin; the task is SUSPENDED)
//   get task <name> | get tasks | get gateway <name>
//   resume | suspend | delete task <name>
//   ssh <task> -- sh -ec <script>    (setup: kept as setup.sh, not run)
//   ssh <task> -- ... /usr/local/bin/exporter-agent <args>
//       runs exporter-agent.py here, its root moved into the task's folder
//       (EXPORTER_AGENT_ROOT), with the harness replaced by FAKE_HARNESS.
// `FAKE_AX_FAIL=noroom` makes `resume` answer the cluster's "no worker has
// room for the actor". `FAKE_AX_FAIL=transport` makes the first `turn start`
// fail before any output: the turn starts, its harness ends at once without
// a line (`FAKE_HARNESS_MODE=silent`), and the connection drops with ax's
// "error reading server preface". `FAKE_AX_FAIL=router` makes the first call
// fail as `ax ssh` does when its port-forward to the cluster's router does not
// open. Every call is appended to `<FAKE_AX_DIR>/calls.log` (without the
// global flags), the `--server` it named (or `-`) to `servers.log`, and the
// `--context` it named (or `-`) to `contexts.log`.

import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";

const dir = process.env.FAKE_AX_DIR ?? "";
if (dir === "") {
	console.error("fake-ax: FAKE_AX_DIR is not set");
	process.exit(2);
}
const AGENT = new URL("../src/sandbox/exporter-agent.py", import.meta.url)
	.pathname;

let args = process.argv.slice(2);
let server = "-";
let context = "-";
while (args[0] === "--context" || args[0] === "--server") {
	if (args[0] === "--server") server = args[1] ?? "";
	else context = args[1] ?? "";
	args = args.slice(2);
}
appendFileSync(path.join(dir, "calls.log"), `${JSON.stringify(args)}\n`);
appendFileSync(path.join(dir, "servers.log"), `${server}\n`);
appendFileSync(path.join(dir, "contexts.log"), `${context}\n`);
const routerFailed = path.join(dir, "router-failed");
if (process.env.FAKE_AX_FAIL === "router" && !existsSync(routerFailed)) {
	writeFileSync(routerFailed, "");
	console.error(
		"Error: timed out waiting for port-forward to svc/atenet-router",
	);
	process.exit(1);
}

const taskDir = (name: string) => path.join(dir, "tasks", name);
const stateOf = (name: string) =>
	existsSync(taskDir(name))
		? readFileSync(path.join(taskDir(name), "state"), "utf8").trim()
		: null;
const setState = (name: string, state: string) =>
	writeFileSync(path.join(taskDir(name), "state"), state);

function notFound(name: string): never {
	console.error(
		`Error: rpc error: code = NotFound desc = task "${name}" not found`,
	);
	process.exit(1);
}

const [verb, kind, name] = args;
if (verb === "apply") {
	const manifest = readFileSync(0, "utf8");
	const task = /name:\s*([a-z0-9-]+)/.exec(manifest)?.[1];
	if (!task || !/atespace: default/.test(manifest)) {
		console.error("fake-ax: not a task manifest");
		process.exit(1);
	}
	mkdirSync(path.join(taskDir(task), "workspace"), { recursive: true });
	writeFileSync(path.join(taskDir(task), "manifest.yaml"), manifest);
	setState(task, "SUSPENDED");
	console.log(`task.ax.io/${task} created`);
} else if (verb === "get" && kind === "tasks") {
	console.log("NAME   ATESPACE   STATE   ACTOR   AGE");
	const root = path.join(dir, "tasks");
	for (const task of existsSync(root) ? readdirSync(root) : []) {
		console.log(`${task}   default   TASK_STATE_${stateOf(task)}   -   1m`);
	}
} else if (verb === "get" && kind === "task" && name) {
	const state = stateOf(name) ?? notFound(name);
	console.log(
		`metadata:\n    name: ${name}\nstatus:\n    state: TASK_STATE_${state}`,
	);
} else if (verb === "get" && kind === "gateway" && name) {
	const hosts = (
		process.env.FAKE_AX_GATEWAY_HOSTS ??
		"api.anthropic.com,github.com,registry.npmjs.org"
	).split(",");
	console.log(
		`kind: Gateway\nmetadata:\n    name: ${name}\nspec:\n    egress:\n        - https:\n            hostnames:\n${hosts.map((h) => `                - ${h}`).join("\n")}`,
	);
} else if (verb === "resume" && kind === "task" && name) {
	if (stateOf(name) === null) notFound(name);
	if (process.env.FAKE_AX_FAIL === "noroom") {
		console.error(
			"Error: rpc error: code = ResourceExhausted desc = no worker has room for the actor",
		);
		process.exit(1);
	}
	setState(name, "RUNNING");
	console.log(`task.ax.io/${name} resumed`);
} else if (verb === "suspend" && kind === "task" && name) {
	if (stateOf(name) === null) notFound(name);
	setState(name, "SUSPENDED");
	console.log(`task.ax.io/${name} suspended`);
} else if (verb === "delete" && kind === "task" && name) {
	if (stateOf(name) === null) notFound(name);
	// A turn still running in the "sandbox" goes with it.
	spawnSync("python3", [AGENT, "turn", "stop"], {
		env: { ...process.env, EXPORTER_AGENT_ROOT: taskDir(name) },
	});
	rmSync(taskDir(name), { recursive: true, force: true });
	console.log(`task.ax.io/${name} deleted`);
} else if (verb === "ssh" && kind) {
	if (stateOf(kind) !== "RUNNING") {
		console.error(`Error: task ${kind} is not running`);
		process.exit(1);
	}
	const command = args.slice(args.indexOf("--") + 1);
	if (command[0] === "sh") {
		writeFileSync(path.join(taskDir(kind), "setup.sh"), command.at(-1) ?? "");
	} else {
		const at = command.findIndex((part) => part.endsWith("/exporter-agent"));
		if (at < 0) {
			console.error(`fake-ax: cannot run ${command.join(" ")}`);
			process.exit(1);
		}
		const agentArgs = command.slice(at + 1);
		const failOnce = path.join(dir, "transport-failed");
		const dropIt =
			process.env.FAKE_AX_FAIL === "transport" &&
			agentArgs[0] === "turn" &&
			agentArgs[1] === "start" &&
			!existsSync(failOnce);
		if (dropIt) writeFileSync(failOnce, "");
		const run = spawnSync("python3", [AGENT, ...agentArgs], {
			env: {
				...process.env,
				EXPORTER_AGENT_ROOT: taskDir(kind),
				EXPORTER_AGENT_FAKE_HARNESS: process.env.FAKE_HARNESS ?? "",
				...(dropIt ? { FAKE_HARNESS_MODE: "silent" } : {}),
			},
			stdio: dropIt ? ["inherit", "ignore", "inherit"] : "inherit",
		});
		if (dropIt) {
			console.error(
				"Error: rpc error: code = Unavailable desc = error reading server preface: EOF",
			);
			process.exit(1);
		}
		process.exit(run.status ?? 1);
	}
} else {
	console.error(`fake-ax: unknown command ${args.join(" ")}`);
	process.exit(64);
}
