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
	it("lists every operation of milestones 1 to 4, groups joined with dots", () => {
		expect(procedures.map((p) => p.name)).toEqual([
			"ping",
			"filters.list",
			"filters.get",
			"filters.create",
			"filters.update",
			"filters.delete",
			"filters.removePostings",
			"filters.run",
			"runs.list",
			"runs.get",
			"runs.abandon",
			"budget.get",
			"postings.list",
			"postings.get",
			"postings.keep",
			"postings.classify",
			"retention.get",
			"retention.update",
			"retention.sweep",
			"classifier.status",
			"stats.byFilter",
			"stats.payByTitle",
			"stats.topSkills",
			"sql.query",
			"sources.list",
			"sources.update",
			"sources.putSets",
			"plugins.list",
			"feeds.sync",
			"schedules.list",
		]);
		expect(procedures.find((p) => p.name === "filters.run")?.path).toEqual([
			"filters",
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
		const get = zodShape(contract.filters.get["~orpc"].inputSchema);
		expect(get.parse({ id: "7" })).toEqual({ id: 7 });
		expect(get.safeParse({ id: "x" }).success).toBe(false);
		expect(get.safeParse({ id: "0" }).success).toBe(false);

		const list = zodShape(contract.postings.list["~orpc"].inputSchema);
		expect(list.parse({})).toEqual({
			sort: "posted",
			page: 1,
			limit: 100,
		});
		expect(list.parse({ scope: "all" })).not.toHaveProperty("scope");
		expect(
			list.parse({
				filterId: "3",
				page: "2",
				limit: "500",
				workplace: "remote",
				openToBrazil: "yes",
				degree: "not-strict",
				minPayUsd: "120000",
				sort: "pay",
			}),
		).toEqual({
			filterId: 3,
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

describe("filters", () => {
	it("create fills workplace and leaves the environment's defaults to the API", () => {
		const create = zodShape(contract.filters.create["~orpc"].inputSchema);
		expect(create.parse({ title: "Go engineer" })).toEqual({
			title: "Go engineer",
			workplace: "remote",
		});
		expect(
			create.parse({ title: "Go engineer", workplace: "any", cap: 500 }),
		).toEqual({
			title: "Go engineer",
			workplace: "any",
			cap: 500,
		});
		expect(create.safeParse({ title: "" }).success).toBe(false);
		expect(create.safeParse({ title: "x", workplace: "hybrid" }).success).toBe(
			false,
		);
		expect(create.safeParse({ title: "x", workplace: "only" }).success).toBe(
			false,
		);
	});

	it("limits the cap to 500", () => {
		const create = zodShape(contract.filters.create["~orpc"].inputSchema);
		expect(create.safeParse({ title: "x", cap: 501 }).success).toBe(false);
		expect(create.safeParse({ title: "x", cap: 0 }).success).toBe(false);
		const update = zodShape(contract.filters.update["~orpc"].inputSchema);
		expect(update.safeParse({ id: 1, cap: 501 }).success).toBe(false);
	});

	it("has no identifier", () => {
		const create = zodShape(contract.filters.create["~orpc"].inputSchema);
		expect(create.parse({ title: "x", identifier: "y" })).not.toHaveProperty(
			"identifier",
		);
		const filter = z.toJSONSchema(
			zodShape(contract.filters.get["~orpc"].outputSchema),
		) as unknown as { properties: Record<string, unknown> };
		expect(filter.properties).not.toHaveProperty("identifier");
		expect(Object.keys(filter.properties).sort()).toEqual(
			[
				"id",
				"title",
				"source",
				"workplace",
				"schedule",
				"maxAgeDays",
				"cap",
				"enabled",
				"createdAt",
			].sort(),
		);
	});

	it("update needs only the ID", () => {
		const update = zodShape(contract.filters.update["~orpc"].inputSchema);
		expect(update.parse({ id: 1 })).toEqual({ id: 1 });
		expect(update.parse({ id: 1, schedule: null })).toEqual({
			id: 1,
			schedule: null,
		});
		expect(update.parse({ id: "1", cap: 20 })).toEqual({
			id: 1,
			cap: 20,
		});
	});

	it("run takes a plugin named source.provider", () => {
		const run = zodShape(contract.filters.run["~orpc"].inputSchema);
		expect(run.safeParse({ id: 1, plugin: "linkedin.apify" }).success).toBe(
			true,
		);
		expect(run.safeParse({ id: 1, plugin: "linkedin" }).success).toBe(false);
	});

	it("removePostings is a write only a person calls, by POST", () => {
		const { removePostings } = contract.filters;
		expect(effectOf(removePostings)).toBe("write");
		expect(removePostings["~orpc"].meta.attendedOnly).toBe(true);
		expect(removePostings["~orpc"].route.method).toBe("POST");
		const input = zodShape(removePostings["~orpc"].inputSchema);
		expect(input.parse({ id: "4" })).toEqual({ id: 4 });
	});
});

describe("retention", () => {
	it("get is a read; update and sweep are writes only a person calls, the sweep also by its schedule", () => {
		const { get, update, sweep } = contract.retention;
		expect(effectOf(get)).toBe("read");
		expect(get["~orpc"].meta.attendedOnly).toBeUndefined();
		for (const op of [update, sweep]) {
			expect(effectOf(op)).toBe("write");
			expect(op["~orpc"].meta.attendedOnly).toBe(true);
			expect(op["~orpc"].route.method).not.toBe("GET");
		}
		expect(update["~orpc"].meta.alsoSchedule).toBeUndefined();
		expect(sweep["~orpc"].meta.alsoSchedule).toBe(true);
	});

	it("takes a TTL of 1 to 365 whole days", () => {
		const input = zodShape(contract.retention.update["~orpc"].inputSchema);
		expect(input.parse({ ttlDays: 7 })).toEqual({ ttlDays: 7 });
		for (const bad of [0, 366, 2.5, "7"]) {
			expect(input.safeParse({ ttlDays: bad }).success).toBe(false);
		}
	});

	it("keeps a posting by ID, over PUT, an agent may call it", () => {
		const { keep } = contract.postings;
		expect(effectOf(keep)).toBe("write");
		expect(keep["~orpc"].meta.attendedOnly).toBeUndefined();
		const input = zodShape(keep["~orpc"].inputSchema);
		expect(input.parse({ id: "4", keep: true })).toEqual({ id: 4, keep: true });
		expect(input.safeParse({ id: 4 }).success).toBe(false);
	});

	it("lists postings by keep yes or no", () => {
		const input = zodShape(contract.postings.list["~orpc"].inputSchema);
		expect(input.parse({ keep: "yes" })).toMatchObject({ keep: "yes" });
		expect(input.safeParse({ keep: "maybe" }).success).toBe(false);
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

	it("get returns the description, the matched filters and the job's other postings", () => {
		expect(
			z.toJSONSchema(zodShape(contract.postings.get["~orpc"].outputSchema)),
		).toMatchObject({
			properties: {
				posting: { properties: { description: { type: "string" } } },
				matchedFilters: {
					type: "array",
					items: { properties: { how: { enum: ["provider", "local"] } } },
				},
				sameJob: { type: "array" },
			},
			required: ["posting", "matchedFilters", "sameJob"],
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

describe("sources", () => {
	it("putSets leaves the filter out for the source-wide set, and takes a cap without limit", () => {
		const input = zodShape(contract.sources.putSets["~orpc"].inputSchema);
		expect(
			input.parse({ source: "linkedin", sets: [{ custom: {}, cap: 5000 }] }),
		).toEqual({
			source: "linkedin",
			filterId: null,
			sets: [{ custom: {}, cap: 5000 }],
		});
		expect(
			input.parse({ source: "linkedin", filterId: "3", sets: [] }),
		).toEqual({
			source: "linkedin",
			filterId: 3,
			sets: [],
		});
		expect(
			input.safeParse({ source: "linkedin", sets: [{ custom: {}, cap: 0 }] })
				.success,
		).toBe(false);
	});

	it("update takes any of enabled, settings and acceptAll", () => {
		const input = zodShape(contract.sources.update["~orpc"].inputSchema);
		expect(input.parse({ name: "greenhouse" })).toEqual({ name: "greenhouse" });
		expect(
			input.parse({
				name: "greenhouse",
				enabled: true,
				settings: { companies: ["a"] },
				acceptAll: false,
			}),
		).toEqual({
			name: "greenhouse",
			enabled: true,
			settings: { companies: ["a"] },
			acceptAll: false,
		});
	});

	it("marks the reads and the writes", () => {
		expect(effectOf(contract.sources.list)).toBe("read");
		expect(effectOf(contract.sources.update)).toBe("write");
		expect(effectOf(contract.sources.putSets)).toBe("write");
	});
});
