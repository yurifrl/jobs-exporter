#!/usr/bin/env bun
// The fake harness: run by exporter-agent.py in place of `claude`, with the
// real argv as its arguments. It reads the prompt, appends its argv and the
// prompt to `FAKE_HARNESS_LOG`, and replays a recorded stream line by line:
// the fork fixture when the argv resumes a session, the tool fixture
// otherwise. `FAKE_HARNESS_DELAY_MS` is the pause between lines.

import { appendFileSync, readFileSync } from "node:fs";

const argv = process.argv.slice(2);
const prompt = readFileSync(0, "utf8");
if (process.env.FAKE_HARNESS_LOG) {
	appendFileSync(
		process.env.FAKE_HARNESS_LOG,
		`${JSON.stringify({ argv, prompt })}\n`,
	);
}
const fixture = argv.includes("--resume")
	? "claude-code-fork-turn.jsonl"
	: "claude-code-tool-turn.jsonl";
const lines = readFileSync(
	new URL(`../src/harnesses/fixtures/${fixture}`, import.meta.url),
	"utf8",
)
	.split("\n")
	.filter((line) => line.trim() !== "");
const delay = Number(process.env.FAKE_HARNESS_DELAY_MS ?? "5");
for (const line of lines) {
	process.stdout.write(`${line}\n`);
	await new Promise((resolve) => setTimeout(resolve, delay));
}
