import type { AnyContractRouter } from "@orpc/contract";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import {
	contract,
	costly,
	EFFECTS,
	effectOf,
	listProcedures,
	NoInput,
	read,
	write,
} from "./index.ts";

const procedures = listProcedures(contract);

/** Fails the test when a procedure's shape is missing or is not a Zod shape. */
function zodShape(schema: unknown): z.ZodType {
	if (!(schema instanceof z.ZodType)) {
		throw new Error("expected a Zod shape");
	}
	return schema;
}

describe("the contract", () => {
	it("lists every operation, groups joined with dots", () => {
		expect(procedures.map((p) => p.name)).toEqual([
			"ping",
			"searches.list",
			"searches.get",
			"searches.create",
			"searches.update",
			"searches.delete",
			"searches.run",
			"runs.list",
			"runs.get",
			"runs.abandon",
			"budget.get",
			"postings.list",
			"postings.get",
			"postings.classify",
			"classifier.status",
			"stats.bySearch",
			"stats.payByTitle",
			"stats.topSkills",
			"sql.query",
			"plugins.list",
			"feeds.sync",
			"schedules.list",
			"submissions.create",
			"submissions.get",
			"submissions.list",
			"submissions.update",
			"submissions.delete",
			"submissions.setFields",
			"submissions.deleteField",
			"submissions.addStage",
			"submissions.deleteStage",
			"submissions.text",
			"submissions.suggestions",
			"companies.create",
			"companies.get",
			"companies.list",
			"companies.update",
			"companies.delete",
			"companies.addPerson",
			"companies.updatePerson",
			"companies.deletePerson",
			"profile.list",
			"profile.get",
			"profile.set",
			"profile.delete",
			"profile.review",
			"profile.exportYaml",
			"profile.importYaml",
		]);
		expect(procedures.find((p) => p.name === "searches.run")?.path).toEqual([
			"searches",
			"run",
		]);
	});

	it("has no write or costly procedure reachable by GET", () => {
		expect(writesOverGet(contract)).toEqual([]);
		// The check itself notices one.
		const route = { method: "GET", path: "/x" } as const;
		expect(
			writesOverGet({
				a: read.route(route).input(NoInput),
				b: write.route(route).input(NoInput),
				g: { c: costly.route(route).input(NoInput) },
			}),
		).toEqual(["b", "g.c"]);
	});

	it("has no two procedures with the same method and path", () => {
		const routes = procedures.map(
			({ procedure }) =>
				`${procedure["~orpc"].route.method} ${procedure["~orpc"].route.path}`,
		);
		expect(new Set(routes).size).toBe(routes.length);
	});

	it("has no two procedures with the same name", () => {
		const names = procedures.map((p) => p.name);
		expect(new Set(names).size).toBe(names.length);
	});

	describe.each(procedures)("$name", ({ procedure }) => {
		const { inputSchema, outputSchema } = procedure["~orpc"];

		it("has a route with a method, a path and a summary", () => {
			const { route } = procedure["~orpc"];
			expect(route.method).toBeDefined();
			expect(route.path).toMatch(/^\//);
			expect(route.summary?.length).toBeGreaterThan(10);
		});

		it("has an effect label", () => {
			expect(EFFECTS).toContain(effectOf(procedure));
		});

		// Chat tools (`@orpc/ai-sdk`) and MCP tools both need an object input
		// shape, so a procedure without input declares `NoInput`.
		it("has an input shape that converts to a JSON Schema object", () => {
			expect(z.toJSONSchema(zodShape(inputSchema))).toMatchObject({
				type: "object",
			});
		});

		it("has an output shape that converts to JSON Schema", () => {
			expect(z.toJSONSchema(zodShape(outputSchema))).toHaveProperty("type");
		});
	});
});

/** Names of the procedures that change or spend but are reachable by GET. */
function writesOverGet(from: AnyContractRouter): string[] {
	return listProcedures(from)
		.filter(
			({ procedure }) =>
				effectOf(procedure) !== "read" &&
				procedure["~orpc"].route.method === "GET",
		)
		.map(({ name }) => name);
}

describe("GET inputs", () => {
	const gets = procedures.filter(
		({ procedure }) => procedure["~orpc"].route.method === "GET",
	);

	// Query strings and path parameters arrive as strings.
	it.each(gets)(
		"$name takes no boolean, which a query string cannot carry",
		({ procedure }) => {
			const schema = z.toJSONSchema(zodShape(procedure["~orpc"].inputSchema), {
				io: "input",
			}) as { properties?: Record<string, { type?: unknown }> };
			for (const field of Object.values(schema.properties ?? {})) {
				expect(field.type).not.toBe("boolean");
			}
		},
	);

	it("reads the classifier's filters from a query string (D70, proposed)", () => {
		const list = zodShape(contract.postings.list["~orpc"].inputSchema);
		expect(
			list.parse({
				brazil: "open",
				degree: "not-strict",
				seniority: "staff",
				roleFamily: "ai-infra",
				skills: "kubernetes,terraform",
				maxYears: "8",
				nearBrazilTime: "yes",
			}),
		).toMatchObject({
			brazil: "open",
			maxYears: 8,
			skills: "kubernetes,terraform",
		});
		expect(list.safeParse({ skills: "Kubernetes, terraform" }).success).toBe(
			false,
		);
		expect(list.safeParse({ brazil: "maybe" }).success).toBe(false);
		const classify = zodShape(contract.postings.classify["~orpc"].inputSchema);
		expect(classify.parse({})).toEqual({ all: false });
	});

	it("coerce IDs, limits and pages from strings", () => {
		const get = zodShape(contract.searches.get["~orpc"].inputSchema);
		expect(get.parse({ id: "7" })).toEqual({ id: 7 });
		expect(get.safeParse({ id: "x" }).success).toBe(false);
		expect(get.safeParse({ id: "0" }).success).toBe(false);

		const list = zodShape(contract.postings.list["~orpc"].inputSchema);
		expect(list.parse({})).toEqual({
			scope: "searches",
			sort: "posted",
			page: 1,
			limit: 100,
		});
		expect(list.parse({ scope: "all" })).toMatchObject({ scope: "all" });
		expect(list.safeParse({ scope: "mine" }).success).toBe(false);
		expect(
			list.parse({
				searchId: "3",
				page: "2",
				limit: "500",
				workplace: "remote",
				openToBrazil: "yes",
				degree: "not-strict",
				minPayUsd: "120000",
				sort: "pay",
			}),
		).toEqual({
			scope: "searches",
			searchId: 3,
			page: 2,
			limit: 500,
			workplace: "remote",
			openToBrazil: "yes",
			degree: "not-strict",
			minPayUsd: 120000,
			sort: "pay",
		});
		expect(list.safeParse({ openToBrazil: "true" }).success).toBe(false);
		expect(list.safeParse({ limit: "501" }).success).toBe(false);
		expect(list.safeParse({ postedSince: "2026-11-01" }).success).toBe(true);
		expect(
			list.safeParse({ postedSince: "2026-11-01T09:00:00-03:00" }).success,
		).toBe(true);
		expect(list.safeParse({ postedSince: "last week" }).success).toBe(false);

		const runs = zodShape(contract.runs.list["~orpc"].inputSchema);
		expect(runs.parse({ status: "ok" })).toEqual({ status: "ok", limit: 100 });
		expect(runs.safeParse({ status: "done" }).success).toBe(false);
	});
});

describe("searches", () => {
	it("create fills remote and sources and leaves the environment's defaults to the API", () => {
		const create = zodShape(contract.searches.create["~orpc"].inputSchema);
		expect(create.parse({ identifier: "go", title: "Go engineer" })).toEqual({
			identifier: "go",
			title: "Go engineer",
			remote: "any",
			sources: [],
		});
		expect(create.parse({ title: "Go engineer" })).toEqual({
			title: "Go engineer",
			remote: "any",
			sources: [],
		});
		expect(create.safeParse({ identifier: "a", title: "" }).success).toBe(
			false,
		);
		expect(
			create.safeParse({ identifier: "a", title: "x", remote: "hybrid" })
				.success,
		).toBe(false);
	});

	it("update needs only the ID", () => {
		const update = zodShape(contract.searches.update["~orpc"].inputSchema);
		expect(update.parse({ id: 1 })).toEqual({ id: 1 });
		expect(update.parse({ id: 1, schedule: null })).toEqual({
			id: 1,
			schedule: null,
		});
		expect(update.parse({ id: "1", recordCap: 20 })).toEqual({
			id: 1,
			recordCap: 20,
		});
	});

	it("run takes a plugin named source.provider", () => {
		const run = zodShape(contract.searches.run["~orpc"].inputSchema);
		expect(run.safeParse({ id: 1, plugin: "linkedin.apify" }).success).toBe(
			true,
		);
		expect(run.safeParse({ id: 1, plugin: "linkedin" }).success).toBe(false);
	});
});

describe("feeds", () => {
	it("sync is costly, by POST, and takes a plugin named source.provider", () => {
		const { sync } = contract.feeds;
		expect(effectOf(sync)).toBe("costly");
		// Free feeds: the budget check neither refuses nor counts a sync.
		expect(sync["~orpc"].meta.billsRecords).toBe(false);
		expect(sync["~orpc"].route.method).toBe("POST");
		const input = zodShape(sync["~orpc"].inputSchema);
		expect(input.parse({ plugin: "himalayas.api" })).toEqual({
			plugin: "himalayas.api",
		});
		expect(input.safeParse({ plugin: "himalayas" }).success).toBe(false);
		expect(input.safeParse({}).success).toBe(false);
	});
});

describe("submissions", () => {
	const input = (name: keyof typeof contract.submissions) =>
		zodShape(contract.submissions[name]["~orpc"].inputSchema);

	it("setFields coerces the ID and takes a list of fields", () => {
		expect(
			input("setFields").parse({
				id: "7",
				fields: [{ label: "Name", type: "text", value: { text: "Alex" } }],
			}),
		).toEqual({
			id: 7,
			fields: [{ label: "Name", type: "text", value: { text: "Alex" } }],
		});
	});

	it("setFields refuses no field, more than 100, unknown keys, types and parts", () => {
		const setFields = input("setFields");
		const item = { label: "x", type: "text" };
		expect(setFields.safeParse({ id: 1, fields: [] }).success).toBe(false);
		expect(
			setFields.safeParse({ id: 1, fields: Array(100).fill(item) }).success,
		).toBe(true);
		expect(
			setFields.safeParse({ id: 1, fields: Array(101).fill(item) }).success,
		).toBe(false);
		expect(
			setFields.safeParse({ id: 1, fields: [{ ...item, values: {} }] }).success,
		).toBe(false);
		expect(
			setFields.safeParse({ id: 1, fields: [{ ...item, type: "number" }] })
				.success,
		).toBe(false);
		expect(
			setFields.safeParse({
				id: 1,
				fields: [{ ...item, value: { currency: "USD " } }],
			}).success,
		).toBe(false);
		expect(
			setFields.safeParse({
				id: 1,
				fields: [{ ...item, value: { text: "x", colour: "red" } }],
			}).success,
		).toBe(false);
	});

	it("setFields accepts a null value and a money value in lower case", () => {
		const setFields = input("setFields");
		expect(
			setFields.safeParse({
				id: 1,
				fields: [{ label: "x", value: null }],
			}).success,
		).toBe(true);
		expect(
			setFields.safeParse({
				id: 1,
				fields: [
					{
						label: "Pay",
						type: "money",
						value: { currency: "usd", amount: 5, period: "hour" },
					},
				],
			}).success,
		).toBe(true);
	});

	it("list defaults the page and the limit and refuses an unknown stage", () => {
		const list = input("list");
		expect(list.parse({})).toEqual({ page: 1, limit: 100 });
		expect(list.parse({ stage: "applied", companyId: "3" })).toEqual({
			stage: "applied",
			companyId: 3,
			page: 1,
			limit: 100,
		});
		expect(list.safeParse({ stage: "hired" }).success).toBe(false);
	});

	it("create takes http and https links only, and no blank title", () => {
		const create = input("create");
		expect(create.safeParse({ postingId: 5 }).success).toBe(true);
		expect(create.safeParse({ title: "  " }).success).toBe(false);
		expect(create.safeParse({ formUrl: "javascript:alert(1)" }).success).toBe(
			false,
		);
		expect(create.safeParse({ formUrl: "ftp://x.test" }).success).toBe(false);
		expect(create.safeParse({ formUrl: "https://x.test/a" }).success).toBe(
			true,
		);
	});

	it("update keeps null as given", () => {
		expect(
			input("update").parse({ id: 1, companyId: null, formUrl: null }),
		).toEqual({ id: 1, companyId: null, formUrl: null });
	});
});

describe("submissions and the profile", () => {
	const setFields = zodShape(
		contract.submissions.setFields["~orpc"].inputSchema,
	);
	const item = { label: "Name", type: "text" };

	it("setFields takes fromProfile and profileKey on an item", () => {
		expect(
			setFields.safeParse({
				id: 1,
				fields: [
					{ ...item, fromProfile: "identity.full_name" },
					{ ...item, value: { text: "x" }, profileKey: null },
				],
			}).success,
		).toBe(true);
		expect(
			setFields.safeParse({ id: 1, fields: [{ ...item, fromProfile: 5 }] })
				.success,
		).toBe(false);
	});

	it("suggestions is a read by GET that takes the submission's ID", () => {
		const { suggestions } = contract.submissions;
		expect(effectOf(suggestions)).toBe("read");
		expect(suggestions["~orpc"].route.method).toBe("GET");
		expect(
			zodShape(suggestions["~orpc"].inputSchema).parse({ id: "4" }),
		).toEqual({
			id: 4,
		});
	});
});

describe("profile", () => {
	const input = (name: keyof typeof contract.profile) =>
		zodShape(contract.profile[name]["~orpc"].inputSchema);

	it("list takes yes or no for reviewed, never a boolean, and refuses anything else", () => {
		const list = input("list");
		expect(list.parse({})).toEqual({});
		expect(list.parse({ section: "pay", reviewed: "no" })).toEqual({
			section: "pay",
			reviewed: "no",
		});
		expect(list.safeParse({ reviewed: true }).success).toBe(false);
		expect(list.safeParse({ reviewed: "maybe" }).success).toBe(false);
	});

	it("set takes 1 to 200 entries with a key like section.name and refuses unknown keys", () => {
		const set = input("set");
		const entry = {
			key: "identity.full_name",
			label: "Full name",
			type: "text",
		};
		expect(set.safeParse({ entries: [] }).success).toBe(false);
		expect(set.safeParse({ entries: Array(200).fill(entry) }).success).toBe(
			true,
		);
		expect(set.safeParse({ entries: Array(201).fill(entry) }).success).toBe(
			false,
		);
		for (const key of ["nodot", "Identity.name", "a..b", "a.b c", ""]) {
			expect(set.safeParse({ entries: [{ ...entry, key }] }).success, key).toBe(
				false,
			);
		}
		expect(
			set.safeParse({ entries: [{ ...entry, key: "a.b.c" }] }).success,
		).toBe(true);
		expect(
			set.safeParse({ entries: [{ ...entry, reviewed: true }] }).success,
		).toBe(false);
		expect(
			set.safeParse({
				entries: [
					{ ...entry, value: null, sourceSubmissionId: null, overwrite: true },
				],
			}).success,
		).toBe(true);
		expect(
			set.safeParse({ entries: [{ ...entry, type: "number" }] }).success,
		).toBe(false);
	});

	it("review is attended only; every other operation is open to MCP and the chat", () => {
		const attended = procedures
			.filter((p) => p.name.startsWith("profile."))
			.filter((p) => p.procedure["~orpc"].meta.attendedOnly === true)
			.map((p) => p.name);
		expect(attended).toEqual(["profile.review"]);
	});

	it("review takes a list of IDs and exports and imports take text", () => {
		expect(input("review").safeParse({ ids: [] }).success).toBe(false);
		expect(input("review").parse({ ids: [1, 2] })).toEqual({ ids: [1, 2] });
		expect(input("exportYaml").parse({})).toEqual({});
		expect(input("importYaml").parse({ text: "profile:" })).toEqual({
			text: "profile:",
		});
		expect(input("importYaml").safeParse({}).success).toBe(false);
	});

	it("routes: get and delete by ID, the rest on /profile", () => {
		const route = (name: keyof typeof contract.profile) =>
			`${contract.profile[name]["~orpc"].route.method} ${contract.profile[name]["~orpc"].route.path}`;
		expect(route("get")).toBe("GET /profile/entries/{id}");
		expect(route("delete")).toBe("DELETE /profile/entries/{id}");
		expect(route("exportYaml")).toBe("GET /profile/yaml");
		expect(route("importYaml")).toBe("POST /profile/yaml");
	});
});

describe("companies", () => {
	const input = (name: keyof typeof contract.companies) =>
		zodShape(contract.companies[name]["~orpc"].inputSchema);

	it("list defaults the page and the limit and keeps the name", () => {
		expect(input("list").parse({ name: "Acme" })).toEqual({
			name: "Acme",
			page: 1,
			limit: 100,
		});
	});

	it("create takes a name and http and https links only", () => {
		const create = input("create");
		expect(create.safeParse({ name: "Acme" }).success).toBe(true);
		expect(create.safeParse({ name: "  " }).success).toBe(false);
		expect(
			create.safeParse({ name: "X", website: "javascript:alert(1)" }).success,
		).toBe(false);
	});

	it("update keeps null as given", () => {
		expect(
			input("update").parse({ id: "2", website: null, notes: null }),
		).toEqual({ id: 2, website: null, notes: null });
	});
});

describe("postings", () => {
	const summary = z.toJSONSchema(
		zodShape(contract.postings.list["~orpc"].outputSchema),
	) as unknown as {
		properties: {
			postings: { items: { properties: Record<string, unknown> } };
		};
	};

	it("lists leave out descriptions", () => {
		expect(summary.properties.postings.items.properties).not.toHaveProperty(
			"description",
		);
	});

	it("get returns the description, the matched searches and the job's other postings", () => {
		expect(
			z.toJSONSchema(zodShape(contract.postings.get["~orpc"].outputSchema)),
		).toMatchObject({
			properties: {
				posting: { properties: { description: { type: "string" } } },
				matchedSearches: {
					type: "array",
					items: { properties: { how: { enum: ["provider", "local"] } } },
				},
				sameJob: { type: "array" },
			},
			required: ["posting", "matchedSearches", "sameJob"],
		});
	});
});

describe("ping", () => {
	const { meta } = contract.ping["~orpc"];
	const inputSchema = zodShape(contract.ping["~orpc"].inputSchema);
	const outputSchema = zodShape(contract.ping["~orpc"].outputSchema);

	it("is a read", () => {
		expect(meta.effect).toBe("read");
	});

	it("takes no input", () => {
		expect(z.toJSONSchema(inputSchema)).toMatchObject({
			type: "object",
			properties: {},
		});
		expect(inputSchema.parse({})).toEqual({});
	});

	it("replies with a reply and what produced it", () => {
		expect(z.toJSONSchema(outputSchema)).toMatchObject({
			type: "object",
			properties: { reply: { type: "string" }, via: { type: "string" } },
			required: ["reply", "via"],
		});
		expect(outputSchema.safeParse({ reply: "pong" }).success).toBe(false);
	});
});

describe("effectOf", () => {
	it("returns undefined for a procedure without a label", async () => {
		const { oc } = await import("@orpc/contract");
		expect(effectOf(oc.output(z.string()))).toBeUndefined();
	});
});
