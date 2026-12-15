// What a recorded Claude Code stream says of itself, for tests that replay it:
// its session, its last reply and its usage. Re-recording a fixture
// (`task substrate:smoke -- basic --record`) changes these values.

import { readFileSync } from "node:fs";

/** What the fixture says of itself: its session, last reply and usage. */
export function facts(fixture: string) {
	const events = readFileSync(
		new URL(`../src/harnesses/fixtures/${fixture}`, import.meta.url),
		"utf8",
	)
		.split("\n")
		.filter((line) => line.trim() !== "")
		.map((line) => JSON.parse(line));
	const result = events.find((e) => e.type === "result");
	const usage = result.usage;
	return {
		session: result.session_id as string,
		at: events.filter((e) => e.type === "assistant").at(-1).uuid as string,
		input:
			usage.input_tokens +
			usage.cache_creation_input_tokens +
			usage.cache_read_input_tokens,
		output: usage.output_tokens as number,
	};
}
