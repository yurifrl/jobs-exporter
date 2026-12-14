import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	agentToolSchema,
	checkInputs,
	checkRuntime,
	inputsFromTool,
	type KnownOperations,
	parseAgent,
	readAgents,
} from "./definition.ts";

const KNOWN: KnownOperations = new Map([
	["submissions.get", { attendedOnly: false }],
	["submissions.setFields", { attendedOnly: false }],
	["profile.list", { attendedOnly: false }],
	["mail.send", { attendedOnly: true }],
	["mail.search", { attendedOnly: true }],
	["mail.link", { attendedOnly: true }],
	["agents.run", { attendedOnly: false }],
]);

const FILE = `name: field-filler
description: Fill a submission's fields
inputs:
  submissionId: { type: number, description: The submission to fill, required: true }
  note: { type: text }
model: default
maxSteps: 12
tools:
  - submissions.get
  - profile.list
agents:
  - answer-writer
instructions: |
  You fill the fields.
`;

describe("parseAgent", () => {
	it("reads a valid file, with the defaults filled in", () => {
		const def = parseAgent("field-filler.yaml", FILE, KNOWN);
		expect(def).toMatchObject({
			name: "field-filler",
			description: "Fill a submission's fields",
			model: "default",
			maxSteps: 12,
			tools: ["submissions.get", "profile.list"],
			agents: ["answer-writer"],
			valid: true,
			error: null,
		});
		expect(def.inputs).toEqual([
			{
				name: "submissionId",
				type: "number",
				description: "The submission to fill",
				required: true,
			},
			{ name: "note", type: "text", description: "", required: false },
		]);
		expect(def.instructions).toBe("You fill the fields.");
		const minimal = parseAgent(
			"a.yaml",
			"name: a\ndescription: d\ninstructions: i\n",
			KNOWN,
		);
		expect(minimal).toMatchObject({
			model: "default",
			maxSteps: 12,
			tools: [],
			agents: [],
			inputs: [],
			harness: "claude-code",
			shell: false,
			maxTurnMinutes: 30,
			schedule: null,
			webhook: false,
			valid: true,
		});
	});

	it("reads a schedule and a webhook (S75)", () => {
		const def = parseAgent(
			"a.yaml",
			[
				"name: a",
				"description: d",
				"instructions: i",
				"inputs: { submissionId: { type: number, required: true } }",
				"schedule:",
				'  cron: "0 8 * * 1-5"',
				"  message: Prepare notes for today's interviews.",
				"  inputs: { submissionId: 12 }",
				"webhook: true",
			].join("\n"),
			KNOWN,
		);
		expect(def).toMatchObject({
			schedule: {
				cron: "0 8 * * 1-5",
				message: "Prepare notes for today's interviews.",
				inputs: [{ name: "submissionId", value: "12" }],
			},
			webhook: true,
			valid: true,
		});
	});

	it("checks a schedule's inputs and the shape of its cron", () => {
		const wrongInputs = parseAgent(
			"a.yaml",
			"name: a\ndescription: d\ninstructions: i\ninputs: { submissionId: { type: number, required: true } }\nschedule: { cron: '0 8 * * *', message: m, inputs: { note: x } }\n",
			KNOWN,
		);
		expect(wrongInputs.valid).toBe(false);
		expect(wrongInputs.error).toBe('schedule.inputs: a has no input "note"');
		const missing = parseAgent(
			"a.yaml",
			"name: a\ndescription: d\ninstructions: i\ninputs: { submissionId: { type: number, required: true } }\nschedule: { cron: '0 8 * * *', message: m }\n",
			KNOWN,
		);
		expect(missing.error).toBe(
			'schedule.inputs: input "submissionId" is required',
		);
		const badCron = parseAgent(
			"a.yaml",
			"name: a\ndescription: d\ninstructions: i\nschedule: { cron: 'every day', message: m }\n",
			KNOWN,
		);
		expect(badCron.error).toBe(
			"schedule.cron: must be a cron expression of five fields",
		);
		const spaced = parseAgent(
			"a.yaml",
			"name: a\ndescription: d\ninstructions: i\nschedule: { cron: '0  8 * *   1-5', message: m }\n",
			KNOWN,
		);
		expect(spaced.schedule?.cron).toBe("0 8 * * 1-5");
	});

	it("reads the sandbox fields: harness, shell and maxTurnMinutes", () => {
		const def = parseAgent(
			"a.yaml",
			"name: a\ndescription: d\ninstructions: i\nharness: omp\nshell: true\nmaxTurnMinutes: 90\n",
			KNOWN,
		);
		expect(def).toMatchObject({
			harness: "omp",
			shell: true,
			maxTurnMinutes: 90,
			valid: true,
		});
	});

	const broken: [string, string, string][] = [
		["text that is not YAML", "name: [unclosed", "not valid YAML"],
		[
			"a missing instructions field",
			"name: a\ndescription: d\n",
			"instructions",
		],
		[
			"a name that is not the file's",
			"name: b\ndescription: d\ninstructions: i\n",
			'name "b" must equal the file name "a"',
		],
		[
			"an unknown key",
			"name: a\ndescription: d\ninstructions: i\ntool: []\n",
			"tool",
		],
		[
			"maxSteps above 40",
			"name: a\ndescription: d\ninstructions: i\nmaxSteps: 41\n",
			"maxSteps",
		],
		[
			"an unknown operation",
			"name: a\ndescription: d\ninstructions: i\ntools: [submissions.nothing]\n",
			'"submissions.nothing" is not an operation',
		],
		[
			"an attended-only operation",
			"name: a\ndescription: d\ninstructions: i\ntools: [mail.send]\n",
			"only for the page and the CLI",
		],
		[
			"mail.search, which an AI may not call",
			"name: a\ndescription: d\ninstructions: i\ntools: [mail.search]\n",
			"only for the page and the CLI",
		],
		[
			"mail.link, which an AI may not call",
			"name: a\ndescription: d\ninstructions: i\ntools: [mail.link]\n",
			"only for the page and the CLI",
		],
		[
			"agents.run as a tool",
			"name: a\ndescription: d\ninstructions: i\ntools: [agents.run]\n",
			"through its agents list",
		],
		[
			"an agent that calls itself",
			"name: a\ndescription: d\ninstructions: i\nagents: [a]\n",
			"cannot call itself",
		],
		[
			"a submissionId input that is not a number",
			"name: a\ndescription: d\ninstructions: i\ninputs:\n  submissionId: { type: text }\n",
			"submissionId must have type number",
		],
		[
			"a harness that does not exist",
			"name: a\ndescription: d\ninstructions: i\nharness: pi\n",
			"harness",
		],
		[
			"maxTurnMinutes above 240",
			"name: a\ndescription: d\ninstructions: i\nmaxTurnMinutes: 241\n",
			"maxTurnMinutes",
		],
		[
			"shell that is not yes or no",
			"name: a\ndescription: d\ninstructions: i\nshell: sometimes\n",
			"shell",
		],
		[
			"an input type that does not exist",
			"name: a\ndescription: d\ninstructions: i\ninputs:\n  x: { type: file }\n",
			"inputs.x.type",
		],
	];
	it.each(broken)("refuses %s", (_what, text, reason) => {
		const def = parseAgent("a.yaml", text, KNOWN);
		expect(def.valid).toBe(false);
		expect(def.error).toContain(reason);
		expect(def.name).toBe("a");
	});
});

describe("checkRuntime", () => {
	it("refuses a shell agent on the local runtime only", () => {
		expect(checkRuntime({ name: "x", shell: true }, "local")).toBe(
			'agent "x" needs a sandbox (shell: true); set AGENTS_RUNTIME=substrate',
		);
		expect(
			checkRuntime({ name: "x", shell: true }, "substrate"),
		).toBeUndefined();
		expect(checkRuntime({ name: "x", shell: false }, "local")).toBeUndefined();
	});

	it("refuses the reserved names runs and chats", () => {
		for (const name of ["runs", "chats"]) {
			const def = parseAgent(
				`${name}.yaml`,
				`name: ${name}\ndescription: d\ninstructions: i\n`,
				KNOWN,
			);
			expect(def.error).toBe(`"${name}" is a reserved name`);
		}
	});
});

describe("readAgents", () => {
	let dir: string;
	beforeAll(async () => {
		dir = await mkdtemp(path.join(tmpdir(), "agents-"));
		const write = (file: string, text: string) =>
			writeFile(path.join(dir, file), text);
		await write("b.yaml", "name: b\ndescription: d\ninstructions: i\n");
		await write(
			"a.yaml",
			"name: a\ndescription: d\ninstructions: i\nagents: [b]\n",
		);
		await write("notes.md", "not an agent");
		await write(
			"c.yaml",
			"name: c\ndescription: d\ninstructions: i\nagents: [missing]\n",
		);
		await write(
			"x.yaml",
			"name: x\ndescription: d\ninstructions: i\nagents: [y]\n",
		);
		await write(
			"y.yaml",
			"name: y\ndescription: d\ninstructions: i\nagents: [z]\n",
		);
		await write(
			"z.yaml",
			"name: z\ndescription: d\ninstructions: i\nagents: [x]\n",
		);
		await write("bad.yaml", "name: [");
	});
	afterAll(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it("lists the files sorted by name, ignoring other files, with each file's verdict", async () => {
		const agents = await readAgents(dir, KNOWN);
		expect(agents.map((a) => [a.name, a.valid])).toEqual([
			["a", true],
			["b", true],
			["bad", false],
			["c", false],
			["x", false],
			["y", false],
			["z", false],
		]);
	});

	it("marks an agent that lists a file that does not exist", async () => {
		const c = (await readAgents(dir, KNOWN)).find((a) => a.name === "c");
		expect(c?.error).toContain('there is no agent file "missing"');
	});

	it("marks every agent in a cycle, naming the path", async () => {
		const agents = await readAgents(dir, KNOWN);
		for (const name of ["x", "y", "z"]) {
			expect(agents.find((a) => a.name === name)?.error).toContain(
				"calls itself through other agents",
			);
		}
		expect(agents.find((a) => a.name === "x")?.error).toContain(
			"x -> y -> z -> x",
		);
	});

	it("has no agents when the folder does not exist", async () => {
		expect(await readAgents(path.join(dir, "nowhere"), KNOWN)).toEqual([]);
	});
});

describe("checkInputs", () => {
	const def = parseAgent("field-filler.yaml", FILE, KNOWN);

	it("accepts the inputs and reads the submission's ID", () => {
		expect(
			checkInputs(def, [
				{ name: "submissionId", value: " 12 " },
				{ name: "note", value: "be brief" },
			]),
		).toEqual({
			ok: true,
			inputs: [
				{ name: "submissionId", value: "12" },
				{ name: "note", value: "be brief" },
			],
			submissionId: 12,
		});
	});

	it("drops an empty optional value", () => {
		expect(
			checkInputs(def, [
				{ name: "submissionId", value: "3" },
				{ name: "note", value: "  " },
			]),
		).toMatchObject({
			ok: true,
			inputs: [{ name: "submissionId", value: "3" }],
		});
	});

	it.each([
		[[], 'input "submissionId" is required'],
		[[{ name: "submissionId", value: "abc" }], "must be a number"],
		[[{ name: "submissionId", value: "1.5" }], "positive whole number"],
		[[{ name: "submissionId", value: "0" }], "positive whole number"],
		[
			[
				{ name: "submissionId", value: "1" },
				{ name: "nope", value: "x" },
			],
			'has no input "nope"',
		],
		[
			[
				{ name: "submissionId", value: "1" },
				{ name: "submissionId", value: "2" },
			],
			"given twice",
		],
	])("refuses %j", (given, reason) => {
		const result = checkInputs(def, given);
		expect(result.ok).toBe(false);
		expect(result.ok === false && result.error).toContain(reason);
	});

	it("reads yes_no in lower case and refuses anything else", () => {
		const yn = {
			name: "a",
			inputs: [
				{
					name: "flag",
					type: "yes_no" as const,
					description: "",
					required: true,
				},
			],
		};
		expect(checkInputs(yn, [{ name: "flag", value: "YES" }])).toMatchObject({
			ok: true,
			inputs: [{ name: "flag", value: "yes" }],
		});
		expect(checkInputs(yn, [{ name: "flag", value: "maybe" }]).ok).toBe(false);
	});
});

describe("an agent as a tool", () => {
	const def = parseAgent("field-filler.yaml", FILE, KNOWN);

	it("has the inputs as its schema", () => {
		expect(agentToolSchema(def)).toEqual({
			type: "object",
			properties: {
				submissionId: { type: "number", description: "The submission to fill" },
				note: { type: "string" },
			},
			required: ["submissionId"],
			additionalProperties: false,
		});
	});

	it("turns what the model sent into text inputs", () => {
		expect(inputsFromTool({ submissionId: 12, note: "x", skip: null })).toEqual(
			[
				{ name: "submissionId", value: "12" },
				{ name: "note", value: "x" },
			],
		);
		expect(inputsFromTool("nonsense")).toEqual([]);
	});
});
