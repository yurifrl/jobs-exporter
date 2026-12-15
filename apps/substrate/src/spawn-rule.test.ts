// The host's spawn rule (S69): in this app only src/ax.ts starts a process,
// and it starts only `ax` (AX_PATH), with an argument array, never a shell.
// The test helpers (test/fake-ax.ts) may start python3 and nothing else.
// The lint configuration bans node:child_process here too; this test also
// catches what the lint rule cannot see (Bun.spawn, worker threads).

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const APP = path.resolve(import.meta.dirname, "..");
const AX = "src/ax.ts";
const TEST = /\.test\.ts$/;
const STARTS = /child_process|Bun\s*\.\s*spawn|worker_threads|Bun\s*\.\s*\$/;

function files(folder: string): string[] {
	return readdirSync(path.join(APP, folder), { recursive: true })
		.map(String)
		.filter((file) => /\.(ts|js|mjs|cjs)$/.test(file))
		.map((file) => `${folder}/${file.split(path.sep).join("/")}`)
		.sort();
}

const read = (file: string) => readFileSync(path.join(APP, file), "utf8");

/** The text with comments removed, so a comment cannot hide or fake a match. */
const code = (text: string) =>
	text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("the spawn rule", () => {
	it("finds the files", () => {
		expect(files("src")).toContain(AX);
		expect(files("test")).toContain("test/fake-ax.ts");
	});

	it("lets no source file but src/ax.ts start a process", () => {
		const starting = files("src")
			.filter((file) => !TEST.test(file))
			.filter((file) => STARTS.test(code(read(file))));
		expect(starting).toEqual([AX]);
	});

	it("has ax.ts start only AX_PATH, with an argument array and no shell", () => {
		const text = code(read(AX));
		expect(text).not.toMatch(/shell\s*:\s*true/);
		expect(text).not.toMatch(
			/\b(exec|execSync|execFile|execFileSync|spawnSync|fork)\s*\(/,
		);
		const calls = [...text.matchAll(/\bspawn\s*\(\s*([^,]+),/g)].map((m) =>
			m[1]?.trim(),
		);
		expect(calls).toEqual(["options.path"]);
		expect(text).toMatch(/path:\s*string/);
		// The context when set goes first, then the server when set, then the
		// caller's arguments, as an array.
		expect(text).toMatch(/\[\.\.\.context, \.\.\.server, \.\.\.args\]/);
		expect(text).toMatch(
			/context = options\.context \? \["--context", options\.context\] : \[\]/,
		);
		expect(text).toMatch(
			/server = options\.server \? \["--server", options\.server\] : \[\]/,
		);
	});

	it("lets test files and helpers start only python3", () => {
		const helpers = [
			...files("test"),
			...files("src").filter((f) => TEST.test(f)),
		]
			.filter((file) => file !== "src/spawn-rule.test.ts")
			.filter((file) => STARTS.test(code(read(file))));
		for (const file of helpers) {
			const targets = [
				...code(read(file)).matchAll(/\bspawn(?:Sync)?\s*\(\s*([^,)]+)/g),
			].map((m) => m[1]?.trim());
			expect(targets.length, file).toBeGreaterThan(0);
			expect(new Set(targets), file).toEqual(new Set(['"python3"']));
			expect(code(read(file)), file).not.toMatch(/shell\s*:\s*true/);
		}
	});

	it("is backed by the lint configuration", () => {
		const config = JSON.parse(
			readFileSync(path.join(APP, "../../biome.json"), "utf8"),
		) as {
			overrides: {
				includes: string[];
				linter?: {
					rules?: {
						style?: {
							noRestrictedImports?: {
								options?: { paths?: Record<string, string> };
							};
						};
					};
				};
			}[];
		};
		const banning = config.overrides.find((override) =>
			override.includes.includes("!apps/substrate/src/ax.ts"),
		);
		const paths =
			banning?.linter?.rules?.style?.noRestrictedImports?.options?.paths ?? {};
		expect(Object.keys(paths)).toEqual(
			expect.arrayContaining([
				"node:child_process",
				"child_process",
				"node:worker_threads",
			]),
		);
		expect(banning?.includes).toEqual(
			expect.arrayContaining([
				"!apps/substrate/src/ax.ts",
				"!apps/substrate/test/**",
				"!apps/substrate/**/*.test.ts",
			]),
		);
	});
});
