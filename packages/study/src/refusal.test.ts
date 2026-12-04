// Every refusal code thrown in packages/blocks or packages/study, or by the
// story bank in packages/profile (ST6), is in PAGE_REFUSALS, the list pageWritingRules() prints, so an agent is never
// refused with a code the rules do not explain. `problem()` takes only those
// codes at compile time; this test reads the sources as well, so a code that
// reaches a refusal another way (a walk message, an Invalid) is caught too.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PAGE_REFUSALS, pageWritingRules } from "@exporter/blocks";
import { describe, expect, test } from "vitest";

const here = import.meta.dirname;
const DIRS = [here, join(here, "../../blocks/src")];

/** The story bank throws study codes from its own package (it does not import blocks). */
const FILES = [join(here, "../../profile/src/stories.ts")];

function sources(): { file: string; text: string }[] {
	const files = FILES.map((file) => ({
		file,
		text: readFileSync(file, "utf8"),
	}));
	return files.concat(
		DIRS.flatMap((dir) =>
			readdirSync(dir)
				.filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
				.map((f) => ({
					file: join(dir, f),
					text: readFileSync(join(dir, f), "utf8"),
				})),
		),
	);
}

/** The codes thrown: the first argument of problem/add/refuse/badAnswer, an Invalid, a walk message. */
function thrownCodes(text: string, file: string): string[] {
	const codes = [
		...text.matchAll(/\b(?:problem|add|refuse|badAnswer)\(\s*"([a-z_]+)"/g),
		...text.matchAll(/\binvalid: "([a-z_]+)"/g),
	].map((m) => m[1] as string);
	if (file.endsWith("check.ts")) {
		const walk = text.slice(
			text.indexOf("export function walk"),
			text.indexOf("\n}\n", text.indexOf("export function walk")),
		);
		codes.push(
			...[...walk.matchAll(/`([a-z]+(?:_[a-z]+)+): /g)].map(
				(m) => m[1] as string,
			),
		);
	}
	return codes;
}

describe("refusal codes", () => {
	test("every code thrown in blocks or study is in PAGE_REFUSALS and printed by the rules", () => {
		const rules = pageWritingRules();
		const found = new Set<string>();
		for (const { file, text } of sources()) {
			for (const code of thrownCodes(text, file)) {
				found.add(code);
				expect(Object.keys(PAGE_REFUSALS), `${code} in ${file}`).toContain(
					code,
				);
				expect(rules, code).toContain(`- ${code}: `);
			}
		}
		// The scan does find the codes: a sample from each place they are thrown.
		for (const code of [
			"patch_invalid",
			"shared_element",
			"not_a_number",
			"source_in_use",
			"retire_breaks_page",
			"already_retired",
			"date_in_future",
			"probe_item_full",
			"story_not_draft",
			"draft_cap",
		]) {
			expect(found, code).toContain(code);
		}
	});
});
