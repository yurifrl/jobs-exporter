import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	costly,
	listProcedures,
	read,
	contract as realContract,
} from "@exporter/contract";
import type { AnyContractRouter } from "@orpc/contract";
import * as z from "zod";
import { type Flag, flagsOf, formatResult, run } from "./main.ts";

/**
 * A contract for these tests only, built with the same helpers as the real
 * one. `run` makes its commands and flags from it exactly as it does from
 * the real contract; only the `contract` option differs.
 */
const testContract = {
	ping: realContract.ping,
	filters: {
		list: read
			.route({ method: "GET", path: "/filters", summary: "List filters" })
			.input(z.object({}))
			.output(z.array(z.object({ id: z.number(), name: z.string() }))),
		run: costly
			.route({ method: "POST", path: "/filters/run", summary: "Run one" })
			.input(
				z.object({
					filterId: z.number().int(),
					budget: z.number().optional(),
					sources: z.array(z.string()).optional(),
					dryRun: z.boolean().default(false),
					remote: z.enum(["only", "any"]).optional(),
					title: z.string().optional(),
				}),
			)
			.output(z.object({ runIds: z.array(z.number()) })),
		// A field no flag can carry: this command fails, the others work.
		odd: read
			.route({ method: "POST", path: "/filters/odd", summary: "Odd one" })
			.input(z.object({ filter: z.object({ text: z.string() }) }))
			.output(z.object({})),
	},
};

type Seen = {
	method: string;
	path: string;
	/** The query string, `?` included, or "" when there is none. */
	query: string;
	startedBy: string | null;
	body: unknown;
};
const seen: Seen[] = [];

const server = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	async fetch(request) {
		const { pathname, search } = new URL(request.url);
		if (pathname.startsWith("/hang/")) {
			// Accepts the connection and never answers.
			return new Promise<Response>(() => {});
		}
		const text = await request.text();
		seen.push({
			method: request.method,
			path: pathname,
			query: search,
			startedBy: request.headers.get("x-exporter-started-by"),
			body: text ? JSON.parse(text) : undefined,
		});
		if (pathname === "/api/ping") {
			return Response.json({ reply: "pong", via: "test server" });
		}
		if (pathname === "/api/filters") {
			return Response.json([
				{ id: 1, name: "Platform" },
				{ id: 2, name: "Staff" },
			]);
		}
		if (pathname === "/api/filters/run") {
			return Response.json({ runIds: [11] });
		}
		// The real contract's commands; the CLI does not check the answer's shape.
		if (pathname === "/api/submissions/12/text") {
			return Response.json({ text: "T" });
		}
		if (/^\/api\/(filters|runs|submissions)\/\d+$/.test(pathname)) {
			return Response.json({ id: Number(pathname.split("/").at(-1)) });
		}
		if (pathname === "/api/runs") {
			return Response.json({ runs: [] });
		}
		if (pathname.startsWith("/api/sources/")) {
			return Response.json({ name: pathname.split("/")[3] });
		}
		// The API's own refusal, in the shape every API error has.
		if (pathname.startsWith("/refuse/")) {
			return Response.json(
				{
					code: "FORBIDDEN",
					status: 403,
					message: "Refused: Host evil.test is not this app",
				},
				{ status: 403 },
			);
		}
		return Response.json(
			{ code: "NOT_FOUND", status: 404, message: "No route" },
			{ status: 404 },
		);
	},
});
const serverUrl = `http://127.0.0.1:${server.port}`;

afterAll(() => server.stop(true));
beforeEach(() => {
	seen.length = 0;
});

/** Runs the CLI in this process and collects what it printed. */
async function jobs(
	argv: string[],
	{
		contract = testContract,
		url = serverUrl,
		timeoutMs,
	}: { contract?: AnyContractRouter; url?: string; timeoutMs?: number } = {},
) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(argv, {
		contract,
		timeoutMs,
		env: { EXPORTER_API_URL: url },
		out: (text) => out.push(text),
		err: (text) => err.push(text),
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("flags", () => {
	it("turns a numeric flag into a number", async () => {
		const result = await jobs(["filters", "run", "--filter-id", "7"]);
		expect(result.code).toBe(0);
		expect(seen).toHaveLength(1);
		expect(seen[0]?.path).toBe("/api/filters/run");
		expect(seen[0]?.body).toEqual({ filterId: 7 });
	});

	it("converts decimals, booleans, lists and choices", async () => {
		const result = await jobs([
			"filters",
			"run",
			"--filter-id=7",
			"--budget",
			"2.5",
			"--sources",
			"linkedin,himalayas",
			"--sources",
			"remoteok",
			"--dry-run",
			"--remote",
			"only",
		]);
		expect(result.err).toBe("");
		expect(seen[0]?.body).toEqual({
			filterId: 7,
			budget: 2.5,
			sources: ["linkedin", "himalayas", "remoteok"],
			dryRun: true,
			remote: "only",
		});
	});

	it("rejects text where a number belongs, naming the flag", async () => {
		const result = await jobs(["filters", "run", "--filter-id", "seven"]);
		expect(result.code).toBe(2);
		expect(result.err).toContain("--filter-id");
		expect(result.err).toContain("seven");
		expect(seen).toHaveLength(0);
	});

	it("rejects a decimal where a whole number belongs", async () => {
		const result = await jobs(["filters", "run", "--filter-id", "7.5"]);
		expect(result.code).toBe(2);
		expect(result.err).toContain("whole number");
	});

	it("rejects a value outside the listed choices", async () => {
		const result = await jobs([
			"filters",
			"run",
			"--filter-id",
			"7",
			"--remote",
			"sometimes",
		]);
		expect(result.code).toBe(2);
		expect(result.err).toContain("only, any");
	});

	it("reports a missing required flag by name", async () => {
		const result = await jobs(["filters", "run", "--dry-run"]);
		expect(result.code).toBe(2);
		expect(result.err).toContain("Missing required flag: --filter-id");
		expect(seen).toHaveLength(0);
	});

	it("rejects an unknown flag", async () => {
		const result = await jobs(["filters", "run", "--filter-id", "7", "--nope"]);
		expect(result.code).toBe(2);
		expect(result.err).toContain("Unknown flag --nope");
		expect(seen).toHaveLength(0);
	});

	it("rejects an unknown flag on a command without flags", async () => {
		const result = await jobs(["ping", "--nope"], { contract: realContract });
		expect(result.code).toBe(2);
		expect(result.err).toContain("Unknown flag --nope");
	});

	it("makes one flag per input field, with its kind", () => {
		const input = testContract.filters.run["~orpc"].inputSchema;
		const flags: Partial<Flag>[] = [
			{ key: "filterId", flag: "filter-id", kind: "integer", many: false },
			{ key: "budget", flag: "budget", kind: "number", many: false },
			{ key: "sources", flag: "sources", kind: "string", many: true },
			{ key: "dryRun", flag: "dry-run", kind: "boolean", default: false },
			{
				key: "remote",
				flag: "remote",
				kind: "string",
				choices: ["only", "any"],
			},
			{ key: "title", flag: "title", kind: "string", required: false },
		];
		const made = flagsOf(input);
		expect(made).toHaveLength(flags.length);
		flags.forEach((flag, i) => {
			expect(made[i]).toMatchObject(flag);
		});
		expect(made[0]?.required).toBe(true);
		expect(made.slice(1).every((f) => !f.required)).toBe(true);
	});

	it("makes a flag for every input field of every procedure in the real contract, except a list of objects", () => {
		// These take a list of objects, which no flag can carry.
		const unsupported: Record<string, string> = {
			"submissions.setFields": '"fields"',
			"profile.set": '"entries"',
		};
		for (const { name, procedure } of listProcedures(realContract)) {
			const schema = procedure["~orpc"].inputSchema;
			expect(schema, name).toBeInstanceOf(z.ZodObject);
			const field = unsupported[name];
			if (field !== undefined) {
				expect(() => flagsOf(schema), name).toThrow(field);
				continue;
			}
			const fields = Object.keys((schema as z.ZodObject).shape);
			expect(flagsOf(schema).map((f) => f.key)).toEqual(fields);
		}
	});

	it("does not accept the field's own name as a flag", async () => {
		const result = await jobs(["filters", "run", "--filterId", "7"]);
		expect(result.code).toBe(2);
		expect(result.err).toContain("Unknown flag --filterId");
	});

	it("takes --help and --json as a value when a flag expects one", async () => {
		const result = await jobs([
			"filters",
			"run",
			"--filter-id",
			"7",
			"--title",
			"--help",
		]);
		expect(result.code).toBe(0);
		expect(seen[0]?.body).toEqual({ filterId: 7, title: "--help" });
		expect(result.out).toBe("runIds  [11]");

		const json = await jobs([
			"filters",
			"run",
			"--filter-id=7",
			"--title",
			"--json",
		]);
		expect(json.code).toBe(0);
		expect(seen[1]?.body).toEqual({ filterId: 7, title: "--json" });
		expect(json.out).toBe("runIds  [11]");
	});

	it("takes --help and --json as global flags where a flag name stands", async () => {
		const help = await jobs(["filters", "run", "--dry-run", "--help"]);
		expect(help.code).toBe(0);
		expect(help.out).toContain("Usage: jobs filters run");

		const leadingHelp = await jobs(["--help", "filters", "run"]);
		expect(leadingHelp.code).toBe(0);
		expect(leadingHelp.out).toContain("Usage: jobs filters run");

		const json = await jobs(["filters", "run", "--filter-id", "7", "--json"]);
		expect(JSON.parse(json.out)).toEqual({ runIds: [11] });
		const leading = await jobs(["--json", "filters", "list"]);
		expect(JSON.parse(leading.out)).toHaveLength(2);
		expect(seen).toHaveLength(2);
	});

	it("fails only the command whose input a flag cannot carry", async () => {
		const odd = await jobs(["filters", "odd"]);
		expect(odd.code).toBe(1);
		expect(odd.err).toContain("jobs filters odd cannot be run");
		expect(odd.err).toContain('"filter"');
		expect(seen).toHaveLength(0);

		expect((await jobs(["filters", "list"])).code).toBe(0);
		const help = await jobs(["--help"]);
		expect(help.code).toBe(0);
		expect(help.out).toMatch(/filters odd\s+read\s+Odd one/);
	});
});

describe("fields that may be null", () => {
	const real = { contract: realContract };

	it("makes a flag that also clears the field", () => {
		const input = realContract.filters.update["~orpc"].inputSchema;
		const schedule = flagsOf(input).find((f) => f.key === "schedule");
		expect(schedule).toMatchObject({
			flag: "schedule",
			kind: "string",
			many: false,
			nullable: true,
			required: false,
		});
	});

	it("sends null for --no-schedule", async () => {
		const result = await jobs(
			["filters", "update", "--id", "3", "--no-schedule"],
			real,
		);
		expect(result.err).toBe("");
		expect(result.code).toBe(0);
		expect(seen).toHaveLength(1);
		expect(seen[0]).toMatchObject({
			method: "PATCH",
			path: "/api/filters/3",
			query: "",
			body: { schedule: null },
		});
	});

	it("sends the text for --schedule x", async () => {
		const result = await jobs(
			["filters", "update", "--id", "3", "--schedule", "x"],
			real,
		);
		expect(result.code).toBe(0);
		expect(seen[0]?.body).toEqual({ schedule: "x" });
	});

	it('sends the text "null" as text, not as null', async () => {
		const result = await jobs(
			["filters", "update", "--id", "3", "--schedule=null"],
			real,
		);
		expect(result.code).toBe(0);
		expect(seen[0]?.body).toEqual({ schedule: "null" });
	});

	it("rejects a value or a set value with --no-schedule", async () => {
		const valued = await jobs(
			["filters", "update", "--id", "3", "--no-schedule=x"],
			real,
		);
		expect(valued.code).toBe(2);
		expect(valued.err).toContain("--no-schedule takes no value");

		const both = await jobs(
			["filters", "update", "--id", "3", "--schedule", "x", "--no-schedule"],
			real,
		);
		expect(both.code).toBe(2);
		expect(both.err).toContain("given twice");
		expect(seen).toHaveLength(0);
	});

	it("shows how to clear the field in the command's help", async () => {
		const result = await jobs(["filters", "update", "--help"], real);
		expect(result.code).toBe(0);
		expect(result.out).toContain("Usage: jobs filters update --id <integer>");
		expect(result.out).toMatch(
			/--schedule <string>\s+or --no-schedule to clear/,
		);
	});
});

describe("the real contract over HTTP", () => {
	const real = { contract: realContract };

	it("sends a GET command's flags as a query string", async () => {
		const result = await jobs(
			["runs", "list", "--filter-id", "3", "--status", "ok", "--limit", "5"],
			real,
		);
		expect(result.err).toBe("");
		expect(result.code).toBe(0);
		expect(seen).toHaveLength(1);
		expect(seen[0]).toMatchObject({
			method: "GET",
			path: "/api/runs",
			query: "?filterId=3&status=ok&limit=5",
			body: undefined,
		});
	});

	it("puts --id in the path of a GET command", async () => {
		const result = await jobs(["filters", "get", "--id", "3"], real);
		expect(result.code).toBe(0);
		expect(seen[0]).toMatchObject({
			method: "GET",
			path: "/api/filters/3",
			query: "",
		});
		expect(`${seen[0]?.path}${seen[0]?.query}`).toBe("/api/filters/3");
	});

	it("sends DELETE to the path with --id", async () => {
		const result = await jobs(["filters", "delete", "--id", "4"], real);
		expect(result.code).toBe(0);
		expect(seen[0]).toMatchObject({
			method: "DELETE",
			path: "/api/filters/4",
			query: "",
		});
	});

	it("lists every command, grouped, with effect and summary", async () => {
		const result = await jobs(["--help"], real);
		expect(result.code).toBe(0);
		for (const { path, procedure } of listProcedures(realContract)) {
			const summary = procedure["~orpc"].route.summary ?? "";
			const line = result.out
				.split("\n")
				.find((l) => l.trim().startsWith(`${path.join(" ")} `));
			expect(line, path.join(" ")).toBeDefined();
			expect(line).toContain(procedure["~orpc"].meta.effect);
			expect(line).toContain(summary);
		}
		// A blank line between groups.
		expect(result.out).toMatch(/filters run[^\n]*\n\n\s+runs list/);
	});

	it("lists a group's commands", async () => {
		const result = await jobs(["filters", "--help"], real);
		expect(result.code).toBe(0);
		expect(result.out).toContain("Usage: jobs filters <command>");
		expect(result.out).toMatch(/filters update\s+write\s+Change any fields/);
		expect(result.out).not.toContain("runs list");

		const bare = await jobs(["filters"], real);
		expect(bare.code).toBe(2);
		expect(bare.out).toContain("filters list");

		const flagged = await jobs(["filters", "--id", "3"], real);
		expect(flagged.code).toBe(2);
		expect(flagged.err).toContain("needs a command");
		expect(seen).toHaveLength(0);
	});
});

describe("commands", () => {
	it("rejects an unknown command", async () => {
		const result = await jobs(["nope"]);
		expect(result.code).toBe(2);
		expect(result.err).toContain('Unknown command "nope"');
		expect(seen).toHaveLength(0);
	});

	it("lists every command with its effect and summary", async () => {
		const result = await jobs(["--help"]);
		expect(result.code).toBe(0);
		expect(result.out).toMatch(/ping\s+read\s+Check that the API can reach/);
		expect(result.out).toMatch(/filters list\s+read\s+List filters/);
		expect(result.out).toMatch(/filters run\s+costly\s+Run one/);
	});

	it("lists a command's flags", async () => {
		const result = await jobs(["filters", "run", "--help"]);
		expect(result.code).toBe(0);
		expect(result.out).toContain("Usage: jobs filters run --filter-id");
		expect(result.out).toMatch(/--filter-id <integer>\s+required/);
		expect(result.out).toMatch(/--sources <string>\.\.\./);
		expect(result.out).toMatch(/--dry-run\s+default false/);
		expect(result.out).toContain("--remote <only|any>");
		expect(seen).toHaveLength(0);
	});
});

describe("ping", () => {
	it("prints the reply and says the CLI started it", async () => {
		const result = await jobs(["ping"], { contract: realContract });
		expect(result.code).toBe(0);
		expect(result.out).toBe("reply  pong\nvia    test server");
		expect(seen).toEqual([
			{
				method: "GET",
				path: "/api/ping",
				query: "",
				startedBy: "cli",
				body: undefined,
			},
		]);
	});

	it("prints the raw result with --json", async () => {
		const result = await jobs(["ping", "--json"], { contract: realContract });
		expect(JSON.parse(result.out)).toEqual({
			reply: "pong",
			via: "test server",
		});
	});
});

describe("output", () => {
	it("prints a list of records as a table", async () => {
		const result = await jobs(["filters", "list"]);
		expect(result.out).toBe("id  name\n1   Platform\n2   Staff");
	});

	it("prints an empty list as (none)", () => {
		expect(formatResult([])).toBe("(none)");
	});
});

describe("failures", () => {
	it("prints an API error's message and fails", async () => {
		const result = await jobs(["filters", "list"], {
			url: `${serverUrl}/elsewhere`,
		});
		expect(result.code).toBe(1);
		expect(result.err).toContain("API error: No route (NOT_FOUND, 404)");
		expect(result.out).toBe("");
	});

	it("prints the API's refusal with its reason and code", async () => {
		const result = await jobs(["filters", "list"], {
			url: `${serverUrl}/refuse`,
		});
		expect(result.code).toBe(1);
		expect(result.err).toContain(
			"API error: Refused: Host evil.test is not this app (FORBIDDEN, 403)",
		);
		expect(result.out).toBe("");
	});

	it("gives up on an API that never answers", async () => {
		const started = Date.now();
		const result = await jobs(["ping"], {
			contract: realContract,
			url: `${serverUrl}/hang`,
			timeoutMs: 200,
		});
		expect(result.code).toBe(1);
		expect(result.err).toBe(
			`The exporter API at ${serverUrl}/hang did not answer within 0.2 s.`,
		);
		expect(Date.now() - started).toBeLessThan(5_000);
	});

	it("prints the address of a stopped API and exits with an error code", async () => {
		// Take a free port, then stop listening on it.
		const stopped = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			fetch: () => new Response(),
		});
		const url = `http://127.0.0.1:${stopped.port}`;
		await stopped.stop(true);

		// The real program, as the `jobs` command starts it.
		const child = Bun.spawn(
			[process.execPath, `${import.meta.dir}/main.ts`, "ping"],
			{
				env: { ...process.env, EXPORTER_API_URL: url },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [code, out, err] = await Promise.all([
			child.exited,
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
		]);
		expect(code).toBe(1);
		expect(out).toBe("");
		expect(err).toContain(`Could not reach the exporter API at ${url}`);
		// One line, no stack trace.
		expect(err.trim().split("\n")).toHaveLength(1);
	});
});

describe("fields given as JSON", () => {
	const real = { contract: realContract };

	it("makes a json flag for a field marked for it", () => {
		const flags = flagsOf(realContract.sources.putSets["~orpc"].inputSchema);
		expect(flags.find((f) => f.key === "sets")).toMatchObject({
			flag: "sets",
			kind: "json",
			many: false,
			required: true,
		});
		const update = flagsOf(realContract.sources.update["~orpc"].inputSchema);
		expect(update.find((f) => f.key === "settings")).toMatchObject({
			flag: "settings",
			kind: "json",
			required: false,
		});
		// Still no flag for an object nobody marked.
		expect(update.find((f) => f.key === "acceptAll")).toMatchObject({
			kind: "boolean",
		});
	});

	it("sends the parsed JSON, and refuses text that is not JSON", async () => {
		const ok = await jobs(
			[
				"sources",
				"putSets",
				"--source",
				"linkedin",
				"--sets",
				'[{"custom":{"locations":["Brazil"]}}]',
			],
			real,
		);
		expect(ok.err).toBe("");
		expect(seen[0]).toMatchObject({
			method: "PUT",
			path: "/api/sources/linkedin/sets",
			body: { sets: [{ custom: { locations: ["Brazil"] } }] },
		});
		const bad = await jobs(
			["sources", "update", "--name", "linkedin", "--settings", "{nope"],
			real,
		);
		expect(bad.code).toBe(2);
		expect(bad.err).toContain("--settings needs JSON");
	});
});

describe("agents", () => {
	const real = { contract: realContract };

	it("runs an agent by name, with its inputs as a JSON list", async () => {
		await jobs(
			[
				"agents",
				"run",
				"--name",
				"field-filler",
				"--inputs",
				'[{"name":"submissionId","value":"12"}]',
			],
			real,
		);
		expect(seen[0]).toMatchObject({
			method: "POST",
			path: "/api/agents/field-filler/runs",
			startedBy: "cli",
			body: { inputs: [{ name: "submissionId", value: "12" }] },
		});
		const bad = await jobs(
			["agents", "run", "--name", "field-filler", "--inputs", "{nope"],
			real,
		);
		expect(bad.code).toBe(2);
		expect(bad.err).toContain("--inputs needs JSON");
	});
});

describe("submissions", () => {
	const real = { contract: realContract };

	it("cannot set fields from the command line, and sends nothing", async () => {
		const result = await jobs(["submissions", "setFields", "--id", "3"], real);
		expect(result.code).toBe(1);
		expect(result.err).toContain(
			"jobs submissions setFields cannot be run from the command line",
		);
		expect(result.err).toContain('"fields"');
		expect(seen).toHaveLength(0);
	});

	it("prints a result that is only text as that text", () => {
		expect(formatResult({ text: "a\nb" })).toBe("a\nb");
		expect(formatResult({ text: 1 })).toBe("text  1");
		expect(formatResult({ text: "x", other: 1 })).toBe("text   x\nother  1");
	});

	it("text prints the text; --json prints the raw result", async () => {
		const result = await jobs(["submissions", "text", "--id", "12"], real);
		expect(result.code).toBe(0);
		expect(seen[0]).toMatchObject({
			method: "GET",
			path: "/api/submissions/12/text",
		});
		expect(result.out).toBe("T");

		const json = await jobs(
			["submissions", "text", "--id", "12", "--json"],
			real,
		);
		expect(json.out).toBe(JSON.stringify({ text: "T" }, null, 2));
	});

	it("update sends the company ID in the body, and null with --no-company-id", async () => {
		await jobs(
			["submissions", "update", "--id", "2", "--company-id", "3"],
			real,
		);
		expect(seen[0]).toMatchObject({
			method: "PATCH",
			path: "/api/submissions/2",
		});
		expect(seen[0]?.body).toEqual({ companyId: 3 });
		await jobs(["submissions", "update", "--id", "2", "--no-company-id"], real);
		expect(seen[1]).toMatchObject({
			method: "PATCH",
			path: "/api/submissions/2",
		});
		expect(seen[1]?.body).toEqual({ companyId: null });
	});
});

describe("profile", () => {
	const real = { contract: realContract };

	it("cannot set profile entries from the command line, but can review, export and import", async () => {
		const result = await jobs(["profile", "set"], real);
		expect(result.code).toBe(1);
		expect(result.err).toContain(
			"jobs profile set cannot be run from the command line",
		);
		expect(result.err).toContain('"entries"');
		expect(seen).toHaveLength(0);

		for (const [args, method, path] of [
			[["profile", "list", "--reviewed", "no"], "GET", "/api/profile/entries"],
			[
				["profile", "review", "--ids", "1", "--ids", "2"],
				"POST",
				"/api/profile/review",
			],
			[["profile", "exportYaml"], "GET", "/api/profile/yaml"],
			[
				["profile", "importYaml", "--text", "profile:"],
				"POST",
				"/api/profile/yaml",
			],
		] as const) {
			seen.length = 0;
			await jobs([...args], real);
			expect(seen[0], args.join(" ")).toMatchObject({ method, path });
		}
	});
});

describe("cv", () => {
	const real = { contract: realContract };

	it("takes the items of setItems and the lists of setPicks as JSON text or from a file, and refuses a missing or bad one", async () => {
		const items = [{ id: "skill-go", weight: 8 }];
		const folder = mkdtempSync(join(tmpdir(), "jobs-cli-"));
		const file = join(folder, "items.json");
		writeFileSync(file, JSON.stringify(items));
		const bad = join(folder, "bad.json");
		writeFileSync(bad, "{nope");
		const removeFile = join(folder, "remove.json");
		writeFileSync(removeFile, JSON.stringify(["skill-perl"]));
		try {
			for (const [args, method, path, body] of [
				[
					["cv", "setItems", "--items", JSON.stringify(items)],
					"POST",
					"/api/cv/items",
					{ items },
				],
				[
					["cv", "setItems", "--items-file", file],
					"POST",
					"/api/cv/items",
					{ items },
				],
				[
					[
						"cv",
						"setPicks",
						"--id",
						"3",
						"--add",
						JSON.stringify([{ item: "skill-go" }]),
						"--remove-file",
						removeFile,
					],
					"POST",
					"/api/cv/versions/3/picks",
					{ add: [{ item: "skill-go" }], remove: ["skill-perl"] },
				],
			] as const) {
				seen.length = 0;
				const result = await jobs([...args], real);
				// The test server has no answer for these routes; the request is what counts.
				expect(result.code, args.join(" ")).not.toBe(2);
				expect(seen[0], args.join(" ")).toMatchObject({ method, path, body });
			}
			seen.length = 0;
			for (const [args, message] of [
				[["cv", "setItems"], "Missing required flag: --items"],
				[
					["cv", "setItems", "--items-file", join(folder, "none.json")],
					"could not read the file",
				],
				[["cv", "setItems", "--items-file", bad], "is not JSON"],
				[["cv", "setItems", "--items-file"], "needs a file path"],
				[
					["cv", "setItems", "--items", "[]", "--items-file", file],
					"--items was given twice",
				],
			] as const) {
				const result = await jobs([...args], real);
				expect(result.code, args.join(" ")).toBe(2);
				expect(result.err, args.join(" ")).toContain(message);
			}
			expect(seen).toHaveLength(0);
			const help = await jobs(["cv", "setItems", "--help"], real);
			expect(help.out).toContain("--items-file <path>");
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	});

	it("can read, pick, import, export and render from the command line", async () => {
		for (const [args, method, path] of [
			[
				["cv", "listItems", "--kind", "skill", "--not-in-version-id", "3"],
				"GET",
				"/api/cv/items",
			],
			[["cv", "listVersions"], "GET", "/api/cv/versions"],
			[
				["cv", "getVersion", "--id", "3", "--snapshot", "2"],
				"GET",
				"/api/cv/versions/3",
			],
			[
				[
					"cv",
					"createVersion",
					"--name",
					"Acme",
					"--item-ids",
					"1",
					"--item-ids",
					"2",
				],
				"POST",
				"/api/cv/versions",
			],
			[
				["cv", "createVersion", "--name", "Fork", "--from-version-id", "3"],
				"POST",
				"/api/cv/versions",
			],
			[
				["cv", "updateVersion", "--id", "3", "--template", "classic"],
				"PATCH",
				"/api/cv/versions/3",
			],
			[
				["cv", "duplicateItem", "--id", "skill-go", "--in-version-id", "3"],
				"POST",
				"/api/cv/items/skill-go/duplicate",
			],
			[
				["cv", "review", "--id", "3", "--all", "accept"],
				"POST",
				"/api/cv/versions/3/review",
			],
			[["cv", "exportYaml", "--id", "3"], "GET", "/api/cv/versions/3/yaml"],
			[
				["cv", "exportToFile", "--id", "3", "--path", "/tmp/cv.yml"],
				"POST",
				"/api/cv/versions/3/file",
			],
			[["cv", "exportToFile", "--id", "3"], "POST", "/api/cv/versions/3/file"],
			[
				[
					"cv",
					"exportToFile",
					"--id",
					"3",
					"--path",
					"/tmp/cv.yml",
					"--write",
					"no",
				],
				"POST",
				"/api/cv/versions/3/file",
			],
			[
				["cv", "importYaml", "--text", "title: x", "--name", "Sam"],
				"POST",
				"/api/cv/yaml",
			],
			[
				[
					"cv",
					"importYaml",
					"--text",
					"title: x",
					"--target",
					"version",
					"--version-id",
					"3",
					"--file-name",
					"cv.yml",
				],
				"POST",
				"/api/cv/yaml",
			],
			[
				["cv", "html", "--id", "3", "--template", "classic"],
				"GET",
				"/api/cv/html",
			],
			[["cv", "text", "--snapshot-id", "5"], "GET", "/api/cv/text"],
			[
				["submissions", "attachCv", "--id", "4", "--version-id", "3"],
				"POST",
				"/api/submissions/4/cv",
			],
		] as const) {
			seen.length = 0;
			await jobs([...args], real);
			expect(seen[0], args.join(" ")).toMatchObject({ method, path });
		}
	});

	it("takes a readable id wherever an item is named, as text", async () => {
		seen.length = 0;
		await jobs(["cv", "deleteItem", "--id", "tech-lead-sre-team"], real);
		expect(seen[0]).toMatchObject({
			method: "DELETE",
			path: "/api/cv/items/tech-lead-sre-team",
		});
		await jobs(["cv", "exportYaml", "--id", "3", "--with-ids", "yes"], real);
		expect(seen[1]).toMatchObject({
			method: "GET",
			path: "/api/cv/versions/3/yaml",
			query: "?withIds=yes",
		});
	});

	it("sends the item IDs as a list and the version to attach in the body", async () => {
		await jobs(
			[
				"cv",
				"createVersion",
				"--name",
				"Acme",
				"--item-ids",
				"1",
				"--item-ids",
				"2",
			],
			real,
		);
		// Text, because an item may be named by its readable id too; the API
		// reads a number as text as the number.
		expect(seen[0]?.body).toEqual({ name: "Acme", itemIds: ["1", "2"] });
		await jobs(
			["submissions", "attachCv", "--id", "4", "--version-id", "3"],
			real,
		);
		expect(seen[1]?.body).toEqual({ versionId: 3 });
	});
});

describe("mail, calendar and the pipeline", () => {
	const real = { contract: realContract };

	it("maps each operation to its route, with lists and the draft to send", async () => {
		for (const [args, method, path] of [
			[["submissions", "pipeline"], "GET", "/api/submissions/pipeline"],
			[
				[
					"submissions",
					"readForm",
					"--id",
					"4",
					"--url",
					"https://acme.test/a",
				],
				"POST",
				"/api/submissions/4/form/read",
			],
			[
				["mail", "search", "--id", "4", "--query", "from:sam", "--limit", "5"],
				"POST",
				"/api/submissions/4/mail/search",
			],
			[
				["mail", "link", "--id", "4", "--gmail-thread-id", "t1"],
				"POST",
				"/api/submissions/4/threads",
			],
			[
				["mail", "unlink", "--id", "4", "--thread-id", "2"],
				"DELETE",
				"/api/submissions/4/threads/2",
			],
			[
				["mail", "listThreads", "--id", "4"],
				"GET",
				"/api/submissions/4/threads",
			],
			[
				["mail", "readThread", "--id", "4", "--thread-id", "2"],
				"POST",
				"/api/submissions/4/threads/2/read",
			],
			[["mail", "listDrafts", "--id", "4"], "GET", "/api/submissions/4/drafts"],
			[
				["mail", "deleteDraft", "--id", "4", "--draft-id", "7"],
				"DELETE",
				"/api/submissions/4/drafts/7",
			],
			[
				["mail", "send", "--id", "4", "--draft-id", "7"],
				"POST",
				"/api/submissions/4/drafts/7/send",
			],
			[
				["calendar", "upcoming", "--days", "14"],
				"GET",
				"/api/calendar/upcoming",
			],
		] as const) {
			seen.length = 0;
			await jobs([...args], real);
			expect(seen[0], args.join(" ")).toMatchObject({ method, path });
		}
	});

	it("sends the addresses of a draft as lists", async () => {
		await jobs(
			[
				"mail",
				"setDraft",
				"--id",
				"4",
				"--to",
				"sam@acme.test",
				"--to",
				"kim@acme.test",
				"--cc",
				"lee@acme.test",
				"--subject",
				"Hi",
				"--body",
				"Text",
			],
			real,
		);
		expect(seen[0]?.body).toEqual({
			to: ["sam@acme.test", "kim@acme.test"],
			cc: ["lee@acme.test"],
			subject: "Hi",
			body: "Text",
		});
		expect(seen[0]?.path).toBe("/api/submissions/4/drafts");
	});
});
