#!/usr/bin/env bun
// The fake harness: run by exporter-agent.py in place of `claude` or `omp`,
// with the real argv as its arguments. It reads the prompt, appends its argv
// and the prompt to `FAKE_HARNESS_LOG`, and replays a recorded stream of that
// harness line by line: the fork fixture when the argv resumes a session, the
// tool fixture otherwise. `FAKE_HARNESS_DELAY_MS` is the pause between lines.
//   FAKE_HARNESS_MODE=silent          end at once with code 1, writing nothing
//   FAKE_HARNESS_DIE_AFTER=<n>        end with code 137 after n lines (killed)
//   FAKE_HARNESS_KILL_RUNNER_AFTER=<n> after n lines, kill the turn's runner
//                                     (its parent) too, so no exit code is
//                                     written: the sandbox stopped

import { appendFileSync, readFileSync } from "node:fs";

const argv = process.argv.slice(2);
const prompt = readFileSync(0, "utf8");
if (process.env.FAKE_HARNESS_LOG) {
	appendFileSync(
		process.env.FAKE_HARNESS_LOG,
		`${JSON.stringify({ argv, prompt })}\n`,
	);
}
const harness = argv[0] === "omp" ? "omp" : "claude-code";
const forks = argv.includes("--resume") || argv.includes("--fork");
const fixture = `${harness}-${forks ? "fork" : "tool"}-turn.jsonl`;
const lines = readFileSync(
	new URL(`../src/harnesses/fixtures/${fixture}`, import.meta.url),
	"utf8",
)
	.split("\n")
	.filter((line) => line.trim() !== "");
if (process.env.FAKE_HARNESS_MODE === "silent") {
	console.error("fake-harness: told to end without output");
	process.exit(1);
}
const delay = Number(process.env.FAKE_HARNESS_DELAY_MS ?? "5");
const dieAfter = Number(process.env.FAKE_HARNESS_DIE_AFTER ?? "0");
const killRunnerAfter = Number(
	process.env.FAKE_HARNESS_KILL_RUNNER_AFTER ?? "0",
);
let written = 0;
for (const line of lines) {
	process.stdout.write(`${line}\n`);
	written++;
	if (written === killRunnerAfter) {
		process.kill(process.ppid, "SIGKILL");
		process.exit(137);
	}
	if (written === dieAfter) {
		console.error("fake-harness: killed");
		process.exit(137);
	}
	await new Promise((resolve) => setTimeout(resolve, delay));
}
