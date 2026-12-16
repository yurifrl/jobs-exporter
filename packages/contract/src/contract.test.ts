import type { AnyContractRouter } from "@orpc/contract";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import {
	APPLY_ACTIONS,
	COVER_LETTER_LIMIT,
	contract,
	costly,
	DRAFT_STATUSES,
	EFFECTS,
	effectOf,
	isCoverLetterLabel,
	listProcedures,
	NoInput,
	operationsByName,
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
			"budget.update",
			"postings.list",
			"postings.get",
			"postings.keep",
			"postings.findByUrl",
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
			"submissions.attachCv",
			"submissions.setCoverLetter",
			"submissions.deleteCoverLetter",
			"submissions.coverLetterHtml",
			"submissions.pipeline",
			"submissions.requestApproval",
			"submissions.preview",
			"submissions.submit",
			"submissions.listAttempts",
			"submissions.attemptImage",
			"submissions.readForm",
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
			"profile.listStories",
			"profile.setStory",
			"profile.deleteStory",
			"profile.reviewStory",
			"cv.listItems",
			"cv.listTags",
			"cv.setItems",
			"cv.duplicateItem",
			"cv.deleteItem",
			"cv.listVersions",
			"cv.getVersion",
			"cv.createVersion",
			"cv.updateVersion",
			"cv.deleteVersion",
			"cv.setPicks",
			"cv.review",
			"cv.exportYaml",
			"cv.exportToFile",
			"cv.importYaml",
			"cv.html",
			"cv.text",
			"mail.search",
			"mail.link",
			"mail.unlink",
			"mail.listThreads",
			"mail.readThread",
			"mail.setDraft",
			"mail.listDrafts",
			"mail.deleteDraft",
			"mail.send",
			"mail.resolveDraft",
			"calendar.upcoming",
			"agents.list",
			"agents.get",
			"agents.run",
			"agents.getRun",
			"agents.listRuns",
			"agents.cancelRun",
			"agents.chats.create",
			"agents.chats.send",
			"agents.chats.retry",
			"agents.chats.stop",
			"agents.chats.pause",
			"agents.chats.continue",
			"agents.chats.list",
			"agents.chats.get",
			"agents.chats.delete",
			"study.catalog",
			"study.listSources",
			"study.putSources",
			"study.putDataset",
			"study.listDatasets",
			"study.transcript",
			"study.setDemand",
			"study.setInterview",
			"study.company",
			"study.debrief",
			"study.updateDebrief",
			"study.deleteDebrief",
			"study.listDebriefs",
			"study.tagQuestion",
			"study.suggestTopics",
			"study.pickStories",
			"study.addProbes",
			"study.listProbes",
			"study.retireProbe",
			"study.practice",
			"study.listCards",
			"study.addCards",
			"study.retireCard",
			"study.deleteCard",
			"study.getPage",
			"study.putPage",
			"study.patchPage",
			"study.deletePage",
			"study.listTopics",
			"study.progress",
			"study.nextSession",
			"study.grade",
			"study.answer",
			"study.runExercise",
			"study.flag",
			"study.listFlags",
			"study.home",
			"study.library",
			"study.star",
			"study.setHomeLayout",
			"study.resetProgress",
			"pages.read",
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

describe("budget", () => {
	it("get is a read; update is a write only a person calls, by PUT", () => {
		const { get, update } = contract.budget;
		expect(effectOf(get)).toBe("read");
		expect(get["~orpc"].meta.attendedOnly).toBeUndefined();
		expect(effectOf(update)).toBe("write");
		expect(update["~orpc"].meta.attendedOnly).toBe(true);
		expect(update["~orpc"].meta.alsoSchedule).toBeUndefined();
		expect(update["~orpc"].route.method).toBe("PUT");
	});

	it("takes a whole number of 0 or more, or null for no limit", () => {
		const input = zodShape(contract.budget.update["~orpc"].inputSchema);
		expect(input.parse({ ceiling: 2000 })).toEqual({ ceiling: 2000 });
		expect(input.parse({ ceiling: 0 })).toEqual({ ceiling: 0 });
		expect(input.parse({ ceiling: null })).toEqual({ ceiling: null });
		for (const bad of [-1, 2.5, "100", 2_147_483_648]) {
			expect(input.safeParse({ ceiling: bad }).success).toBe(false);
		}
		expect(input.safeParse({}).success).toBe(false);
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

	it("setCoverLetter takes the text, refuses a blank one and anything over the limit", () => {
		const set = input("setCoverLetter");
		expect(set.parse({ id: "7", text: " Dear Acme, " })).toEqual({
			id: 7,
			text: " Dear Acme, ",
		});
		for (const text of ["", "  \n "]) {
			expect(set.safeParse({ id: 7, text }).success, text).toBe(false);
		}
		expect(
			set.safeParse({ id: 7, text: "x".repeat(COVER_LETTER_LIMIT + 1) })
				.success,
		).toBe(false);
	});

	it("coverLetterHtml prints a draft, so its text may be empty", () => {
		const html = input("coverLetterHtml");
		expect(html.parse({ id: "7", text: "" })).toEqual({ id: 7, text: "" });
		expect(
			html.safeParse({ id: 7, text: "x".repeat(COVER_LETTER_LIMIT + 1) })
				.success,
		).toBe(false);
		expect(html.safeParse({ id: 7 }).success).toBe(false);
	});

	it("deleteCoverLetter takes the ID alone, and the routes sit under the submission", () => {
		expect(input("deleteCoverLetter").parse({ id: "7" })).toEqual({ id: 7 });
		expect(contract.submissions.deleteCoverLetter["~orpc"].route).toMatchObject(
			{
				method: "DELETE",
				path: "/submissions/{id}/cover-letter",
			},
		);
		expect(contract.submissions.coverLetterHtml["~orpc"].route).toMatchObject({
			method: "POST",
			path: "/submissions/{id}/cover-letter/html",
		});
	});
});

describe("the cover letter label", () => {
	it("matches the names a form gives it, in the listed languages", () => {
		for (const label of [
			"Cover letter",
			"COVER-LETTER",
			"Carta de apresentação",
			"carta de motivacao",
			"Carta de motivação",
			"Lettre de motivation",
			"Anschreiben",
			"Motivation Letter",
		]) {
			expect(isCoverLetterLabel(label), label).toBe(true);
		}
	});

	it("leaves every other field alone, a word that only contains it included", () => {
		for (const label of [
			"Resume",
			"CV",
			"Coverage area",
			"Recover letters",
			"Why do you want this job?",
			"LinkedIn",
		]) {
			expect(isCoverLetterLabel(label), label).toBe(false);
		}
	});

	it("is not a link to the letter: a label that also says url or link", () => {
		for (const label of [
			"Cover letter URL",
			"Link to cover letter",
			"Cover letter (link)",
			"Anschreiben link",
			"Motivation letter: https://example.test/letter",
		]) {
			expect(isCoverLetterLabel(label), label).toBe(false);
		}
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

	it("review and reviewStory (ST6) are attended only; every other operation is open to MCP and the chat", () => {
		const attended = procedures
			.filter((p) => p.name.startsWith("profile."))
			.filter((p) => p.procedure["~orpc"].meta.attendedOnly === true)
			.map((p) => p.name);
		expect(attended).toEqual(["profile.review", "profile.reviewStory"]);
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

describe("cv", () => {
	const input = (name: keyof typeof contract.cv) =>
		zodShape(contract.cv[name]["~orpc"].inputSchema);
	const route = (name: keyof typeof contract.cv) =>
		`${contract.cv[name]["~orpc"].route.method} ${contract.cv[name]["~orpc"].route.path}`;

	it("routes as the design lists them", () => {
		expect(
			Object.keys(contract.cv).map((name) => [
				name,
				route(name as keyof typeof contract.cv),
			]),
		).toEqual([
			["listItems", "GET /cv/items"],
			["listTags", "GET /cv/tags"],
			["setItems", "POST /cv/items"],
			["duplicateItem", "POST /cv/items/{id}/duplicate"],
			["deleteItem", "DELETE /cv/items/{id}"],
			["listVersions", "GET /cv/versions"],
			["getVersion", "GET /cv/versions/{id}"],
			["createVersion", "POST /cv/versions"],
			["updateVersion", "PATCH /cv/versions/{id}"],
			["deleteVersion", "DELETE /cv/versions/{id}"],
			["setPicks", "POST /cv/versions/{id}/picks"],
			["review", "POST /cv/versions/{id}/review"],
			["exportYaml", "GET /cv/versions/{id}/yaml"],
			["exportToFile", "POST /cv/versions/{id}/file"],
			["importYaml", "POST /cv/yaml"],
			["html", "GET /cv/html"],
			["text", "GET /cv/text"],
		]);
		expect(route("deleteItem")).toBe("DELETE /cv/items/{id}");
	});

	it("reads are GET and read, the rest write, and every one is open to MCP and the chat except the review and the export to a file, which only a person may call", () => {
		const reads = [
			"listItems",
			"listTags",
			"listVersions",
			"getVersion",
			"exportYaml",
			"html",
			"text",
		];
		for (const name of Object.keys(contract.cv)) {
			const procedure = contract.cv[name as keyof typeof contract.cv];
			expect(effectOf(procedure), name).toBe(
				reads.includes(name) ? "read" : "write",
			);
			expect(procedure["~orpc"].route.method === "GET", name).toBe(
				reads.includes(name),
			);
			if (name === "review" || name === "exportToFile") {
				expect(procedure["~orpc"].meta.attendedOnly, name).toBe(true);
			} else {
				expect(procedure["~orpc"].meta.attendedOnly, name).toBeUndefined();
			}
		}
		expect(effectOf(contract.submissions.attachCv)).toBe("write");
	});

	it("GET inputs coerce their numbers and take yes, no or all, never a boolean", () => {
		expect(input("listItems").parse({})).toEqual({});
		expect(
			input("listItems").parse({ kind: "skill", notInVersionId: "3" }),
		).toEqual({ kind: "skill", notInVersionId: 3 });
		expect(input("listItems").safeParse({ kind: "poem" }).success).toBe(false);
		expect(input("getVersion").parse({ id: "3", snapshot: "2" })).toEqual({
			id: 3,
			snapshot: 2,
		});
		expect(input("getVersion").safeParse({ id: 3, snapshot: 0 }).success).toBe(
			false,
		);
		expect(input("html").parse({ id: "1", template: "classic" })).toEqual({
			id: 1,
			template: "classic",
		});
		expect(input("html").safeParse({ id: 1, template: "fancy" }).success).toBe(
			false,
		);
		expect(input("html").parse({ snapshotId: "4" })).toEqual({ snapshotId: 4 });
		expect(input("html").safeParse({}).success).toBe(false);
		expect(input("html").safeParse({ id: 1, snapshotId: 2 }).success).toBe(
			false,
		);
		expect(input("text").parse({ id: "5" })).toEqual({ id: 5 });
		expect(input("text").safeParse({}).success).toBe(false);
	});

	it("setItems takes 1 to 200 items and refuses unknown keys and kinds", () => {
		const set = input("setItems");
		const item = { kind: "skill", title: "Go", weight: 9 };
		expect(set.safeParse({ items: [] }).success).toBe(false);
		expect(set.safeParse({ items: Array(200).fill(item) }).success).toBe(true);
		expect(set.safeParse({ items: Array(201).fill(item) }).success).toBe(false);
		expect(set.safeParse({ items: [{ ...item, colour: "red" }] }).success).toBe(
			false,
		);
		expect(set.safeParse({ items: [{ ...item, kind: "poem" }] }).success).toBe(
			false,
		);
		expect(
			set.safeParse({
				items: [{ id: 3, link: null, weight: null, note: null }],
			}).success,
		).toBe(true);
	});

	it("createVersion takes a name and either items or a CV to fork", () => {
		const create = input("createVersion");
		expect(create.safeParse({}).success).toBe(false);
		expect(create.safeParse({ name: "  " }).success).toBe(false);
		expect(
			create.parse({ name: " Acme ", itemIds: [1, 2], withBullets: "no" }),
		).toEqual({ name: "Acme", itemIds: [1, 2], withBullets: "no" });
		expect(
			create.parse({ name: "Copy", fromVersionId: 4, submissionId: 9 }),
		).toEqual({ name: "Copy", fromVersionId: 4, submissionId: 9 });
	});

	it("updateVersion clears the link with null and bounds the minimum weight", () => {
		const update = input("updateVersion");
		expect(update.parse({ id: "2", submissionId: null })).toEqual({
			id: 2,
			submissionId: null,
		});
		expect(update.safeParse({ id: 2, skillsMinWeight: 0 }).success).toBe(false);
		expect(update.safeParse({ id: 2, skillsMinWeight: 11 }).success).toBe(
			false,
		);
		expect(update.safeParse({ id: 2, skillsTitle: " " }).success).toBe(false);
	});

	it("setPicks takes adds, removes and an order, each by number or readable id", () => {
		const set = input("setPicks");
		expect(
			set.parse({
				id: "1",
				add: [
					{ item: "skill-go" },
					{ item: 7, after: null, withBullets: "yes" },
					{ item: "led-platform", after: "tech-lead" },
				],
				remove: ["skill-perl", 3],
				order: ["skill-go", "skill-rust"],
				reason: "The posting asks for Go",
			}),
		).toEqual({
			id: 1,
			add: [
				{ item: "skill-go" },
				{ item: 7, after: null, withBullets: "yes" },
				{ item: "led-platform", after: "tech-lead" },
			],
			remove: ["skill-perl", 3],
			order: ["skill-go", "skill-rust"],
			reason: "The posting asks for Go",
		});
		expect(set.parse({ id: 1 })).toEqual({ id: 1 });
		expect(set.safeParse({ id: 1, add: [{ item: "Bad Id" }] }).success).toBe(
			false,
		);
		expect(
			set.safeParse({ id: 1, add: [{ item: 1, colour: "x" }] }).success,
		).toBe(false);
		expect(
			set.safeParse({ id: 1, add: [{ item: 1, withBullets: true }] }).success,
		).toBe(false);
	});

	it("duplicateItem takes an item and an optional CV to pick the copy in", () => {
		const made = input("duplicateItem");
		expect(
			made.parse({ id: "skill-go", inVersionId: "2", reason: "r" }),
		).toEqual({ id: "skill-go", inVersionId: 2, reason: "r" });
		expect(made.parse({ id: 4 })).toEqual({ id: 4 });
		expect(made.safeParse({ inVersionId: 2 }).success).toBe(false);
	});

	it("takes a number or a readable id wherever an item is named, and refuses a malformed id", () => {
		const cv = (name: keyof typeof contract.cv) =>
			zodShape(contract.cv[name]["~orpc"].inputSchema);
		expect(cv("deleteItem").parse({ id: "7" })).toEqual({ id: 7 });
		expect(cv("deleteItem").parse({ id: 7 })).toEqual({ id: 7 });
		expect(cv("deleteItem").parse({ id: "tech-lead-sre-team" })).toEqual({
			id: "tech-lead-sre-team",
		});
		for (const bad of [
			"Tech Lead",
			"ab",
			"x".repeat(61),
			"double--hyphen",
			"",
		]) {
			expect(cv("deleteItem").safeParse({ id: bad }).success, bad).toBe(false);
		}
		expect(
			cv("createVersion").parse({ name: "V", itemIds: [1, "2", "skill-go"] }),
		).toEqual({ name: "V", itemIds: [1, 2, "skill-go"] });
		const set = cv("setItems");
		expect(
			set.safeParse({
				items: [
					{ id: "skill-go", slug: "golang" },
					{
						kind: "bullet",
						parentId: "engineer-acme",
						text: "x",
						slug: "x-bullet",
					},
				],
			}).success,
		).toBe(true);
		expect(set.safeParse({ items: [{ slug: "Not Valid" }] }).success).toBe(
			false,
		);
		expect(cv("exportYaml").parse({ id: 1, withIds: "yes" })).toEqual({
			id: 1,
			withIds: "yes",
		});
		expect(
			cv("exportYaml").safeParse({ id: 1, withIds: "maybe" }).success,
		).toBe(false);
	});

	it("exportToFile takes a CV ID and an optional path, null to clear it", () => {
		const file = zodShape(contract.cv.exportToFile["~orpc"].inputSchema);
		expect(file.parse({ id: "3" })).toEqual({ id: 3 });
		expect(file.parse({ id: 3, path: " /tmp/cv.yml " })).toEqual({
			id: 3,
			path: "/tmp/cv.yml",
		});
		expect(file.parse({ id: 3, path: null })).toEqual({ id: 3, path: null });
		expect(file.safeParse({ id: 3, path: "  " }).success).toBe(false);
		expect(file.safeParse({ path: "/tmp/cv.yml" }).success).toBe(false);
		expect(file.parse({ id: 3, path: "/tmp/cv.yml", write: "no" })).toEqual({
			id: 3,
			path: "/tmp/cv.yml",
			write: "no",
		});
		// Saving without writing needs the path to save.
		expect(file.safeParse({ id: 3, write: "no" }).success).toBe(false);
		expect(file.safeParse({ id: 3, path: null, write: "no" }).success).toBe(
			false,
		);
		expect(
			file.safeParse({ id: 3, path: "/tmp/cv.yml", write: false }).success,
		).toBe(false);
		const output = zodShape(contract.cv.exportToFile["~orpc"].outputSchema);
		expect(output.parse({ path: "/tmp/cv.yml", changed: true })).toEqual({
			path: "/tmp/cv.yml",
			changed: true,
		});
	});

	it("review takes decisions or all, one of them, and only a person may call it", () => {
		const review = zodShape(contract.cv.review["~orpc"].inputSchema);
		expect(
			review.parse({
				id: "3",
				decisions: [
					{ item: "skill-go", decision: "accept" },
					{ item: 4, decision: "reject" },
				],
			}),
		).toEqual({
			id: 3,
			decisions: [
				{ item: "skill-go", decision: "accept" },
				{ item: 4, decision: "reject" },
			],
		});
		expect(review.parse({ id: 3, all: "accept" })).toEqual({
			id: 3,
			all: "accept",
		});
		expect(review.safeParse({ id: 3 }).success).toBe(false);
		expect(
			review.safeParse({
				id: 3,
				all: "accept",
				decisions: [{ item: 1, decision: "accept" }],
			}).success,
		).toBe(false);
		expect(review.safeParse({ id: 3, all: "reject" }).success).toBe(false);
		expect(
			review.safeParse({ id: 3, decisions: [{ item: 1, decision: "maybe" }] })
				.success,
		).toBe(false);
		expect(effectOf(contract.cv.review)).toBe("write");
		expect(contract.cv.review["~orpc"].meta.attendedOnly).toBe(true);
	});

	it("importYaml takes text, an optional name, target, versionId and fileName; attachCv takes a version ID or null", () => {
		expect(input("importYaml").parse({ text: "title: x" })).toEqual({
			text: "title: x",
		});
		expect(input("importYaml").safeParse({}).success).toBe(false);
		expect(
			input("importYaml").parse({
				text: "title: x",
				target: "version",
				versionId: "4",
				fileName: "cv.yml",
			}),
		).toEqual({
			text: "title: x",
			target: "version",
			versionId: 4,
			fileName: "cv.yml",
		});
		expect(
			input("importYaml").safeParse({ text: "x", target: "branch" }).success,
		).toBe(false);
		expect(input("importYaml").parse({ text: "x", target: "library" })).toEqual(
			{ text: "x", target: "library" },
		);
		const attach = zodShape(contract.submissions.attachCv["~orpc"].inputSchema);
		expect(attach.parse({ id: "3", versionId: 5 })).toEqual({
			id: 3,
			versionId: 5,
		});
		expect(attach.parse({ id: 3, versionId: null })).toEqual({
			id: 3,
			versionId: null,
		});
		expect(attach.safeParse({ id: 3 }).success).toBe(false);
		expect(contract.submissions.attachCv["~orpc"].route).toMatchObject({
			method: "POST",
			path: "/submissions/{id}/cv",
		});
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

describe("mail and calendar", () => {
	const input = (name: keyof typeof contract.mail) =>
		zodShape(contract.mail[name]["~orpc"].inputSchema);
	const route = (name: keyof typeof contract.mail) =>
		`${contract.mail[name]["~orpc"].route.method} ${contract.mail[name]["~orpc"].route.path}`;

	it("routes as the design lists them", () => {
		expect(
			Object.keys(contract.mail).map((name) => [
				name,
				route(name as keyof typeof contract.mail),
			]),
		).toEqual([
			["search", "POST /submissions/{id}/mail/search"],
			["link", "POST /submissions/{id}/threads"],
			["unlink", "DELETE /submissions/{id}/threads/{threadId}"],
			["listThreads", "GET /submissions/{id}/threads"],
			["readThread", "POST /submissions/{id}/threads/{threadId}/read"],
			["setDraft", "POST /submissions/{id}/drafts"],
			["listDrafts", "GET /submissions/{id}/drafts"],
			["deleteDraft", "DELETE /submissions/{id}/drafts/{draftId}"],
			["send", "POST /submissions/{id}/drafts/{draftId}/send"],
			["resolveDraft", "POST /submissions/{id}/drafts/{draftId}/resolve"],
		]);
		expect(contract.calendar.upcoming["~orpc"].route).toMatchObject({
			method: "GET",
			path: "/calendar/upcoming",
		});
		expect(contract.submissions.pipeline["~orpc"].route).toMatchObject({
			method: "GET",
			path: "/submissions/pipeline",
		});
	});

	it("every operation is a read or a write; search, link, send and resolveDraft are attended only", () => {
		const reads = ["search", "listThreads", "readThread", "listDrafts"];
		for (const name of Object.keys(contract.mail)) {
			const procedure = contract.mail[name as keyof typeof contract.mail];
			expect(effectOf(procedure), name).toBe(
				reads.includes(name) ? "read" : "write",
			);
		}
		const attended = procedures
			.filter((p) => p.procedure["~orpc"].meta.attendedOnly === true)
			.map((p) => p.name);
		expect(attended.filter((name) => name.startsWith("mail."))).toEqual([
			"mail.search",
			"mail.link",
			"mail.send",
			"mail.resolveDraft",
		]);
		expect(effectOf(contract.calendar.upcoming)).toBe("read");
		expect(effectOf(contract.submissions.pipeline)).toBe("read");
	});

	it("search takes a limit of 1 to 25 (10 by default) and a query that is not blank", () => {
		expect(input("search").parse({ id: "4" })).toEqual({ id: 4, limit: 10 });
		expect(input("search").parse({ id: 4, limit: 25, query: "acme" })).toEqual({
			id: 4,
			limit: 25,
			query: "acme",
		});
		expect(input("search").safeParse({ id: 4, limit: 26 }).success).toBe(false);
		expect(input("search").safeParse({ id: 4, limit: 0 }).success).toBe(false);
		expect(input("search").safeParse({ id: 4, query: "  " }).success).toBe(
			false,
		);
	});

	it("link needs a Gmail thread ID; the thread routes take the link's ID", () => {
		expect(input("link").safeParse({ id: 1 }).success).toBe(false);
		expect(input("link").parse({ id: 1, gmailThreadId: " abc " })).toEqual({
			id: 1,
			gmailThreadId: "abc",
		});
		expect(input("readThread").parse({ id: "1", threadId: "2" })).toEqual({
			id: 1,
			threadId: 2,
		});
	});

	it("setDraft takes addresses as lists, a null thread for a new conversation, and refuses unknown shapes", () => {
		expect(
			input("setDraft").parse({
				id: 1,
				draftId: 3,
				threadId: null,
				to: ["sam@acme.test"],
				cc: [],
				subject: "Hi",
				body: "Text",
				overwrite: true,
			}),
		).toMatchObject({ draftId: 3, threadId: null, overwrite: true });
		expect(
			input("setDraft").safeParse({ id: 1, to: "sam@acme.test" }).success,
		).toBe(false);
		expect(input("setDraft").safeParse({ id: 1, threadId: 0 }).success).toBe(
			false,
		);
	});

	it("resolveDraft takes the outcome sent or draft and a draft's status can be sending", () => {
		expect(
			input("resolveDraft").parse({ id: "1", draftId: 2, outcome: "sent" }),
		).toEqual({ id: 1, draftId: 2, outcome: "sent" });
		expect(
			input("resolveDraft").safeParse({ id: 1, draftId: 2, outcome: "sending" })
				.success,
		).toBe(false);
		expect(input("resolveDraft").safeParse({ id: 1, draftId: 2 }).success).toBe(
			false,
		);
		expect(DRAFT_STATUSES).toEqual(["draft", "sending", "sent"]);
	});

	it("calendar.upcoming takes 1 to 90 days, 30 by default", () => {
		const upcoming = zodShape(contract.calendar.upcoming["~orpc"].inputSchema);
		expect(upcoming.parse({})).toEqual({ days: 30 });
		expect(upcoming.parse({ days: "90" })).toEqual({ days: 90 });
		expect(upcoming.safeParse({ days: 91 }).success).toBe(false);
		expect(upcoming.safeParse({ days: 0 }).success).toBe(false);
	});
});

describe("agents", () => {
	// The sandbox chats are a router of their own under agents (below).
	const { chats: _chats, ...runs } = contract.agents;
	const input = (name: keyof typeof runs) =>
		zodShape(runs[name]["~orpc"].inputSchema);

	it("has the routes of the design", () => {
		expect(
			Object.entries(runs).map(([name, procedure]) => [
				name,
				`${procedure["~orpc"].route.method} ${procedure["~orpc"].route.path}`,
			]),
		).toEqual([
			["list", "GET /agents"],
			["get", "GET /agents/{name}"],
			["run", "POST /agents/{name}/runs"],
			["getRun", "GET /agents/runs/{id}"],
			["listRuns", "GET /agents/runs"],
			["cancelRun", "POST /agents/runs/{id}/cancel"],
		]);
	});

	it("is reads and writes only, none attended only: chat, MCP and the page may all start a run", () => {
		const reads = ["list", "get", "getRun", "listRuns"];
		for (const [name, procedure] of Object.entries(runs)) {
			expect(effectOf(procedure), name).toBe(
				reads.includes(name) ? "read" : "write",
			);
			expect(procedure["~orpc"].meta.attendedOnly, name).toBeUndefined();
		}
	});

	it("run takes the agent's name and a list of named values, none by default", () => {
		expect(input("run").parse({ name: " field-filler " })).toEqual({
			name: "field-filler",
			inputs: [],
		});
		expect(
			input("run").parse({
				name: "field-filler",
				inputs: [{ name: "submissionId", value: "12" }],
			}),
		).toMatchObject({ inputs: [{ name: "submissionId", value: "12" }] });
		expect(
			input("run").safeParse({ name: "a", inputs: [{ name: "x" }] }).success,
		).toBe(false);
		expect(input("run").safeParse({ name: " " }).success).toBe(false);
		expect(
			input("run").safeParse({
				name: "a",
				inputs: Array.from({ length: 31 }, () => ({ name: "x", value: "1" })),
			}).success,
		).toBe(false);
	});

	it("listRuns takes an agent, a submission and a limit of 1 to 200 (50 by default)", () => {
		expect(input("listRuns").parse({})).toEqual({ limit: 50 });
		expect(
			input("listRuns").parse({
				agent: "cv-tailor",
				submissionId: "7",
				limit: "5",
			}),
		).toEqual({ agent: "cv-tailor", submissionId: 7, limit: 5 });
		expect(input("listRuns").safeParse({ limit: 201 }).success).toBe(false);
	});

	it("takes the run's ID by path and coerces it", () => {
		expect(input("getRun").parse({ id: "3" })).toEqual({ id: 3 });
		expect(input("cancelRun").safeParse({ id: 0 }).success).toBe(false);
	});

	it("operationsByName names every operation with whether only a person may call it", () => {
		const known = operationsByName(contract);
		expect(known.get("submissions.get")).toEqual({ attendedOnly: false });
		expect(known.get("mail.send")).toEqual({ attendedOnly: true });
		expect(known.get("mail.search")).toEqual({ attendedOnly: true });
		expect(known.get("mail.link")).toEqual({ attendedOnly: true });
		expect(known.get("mail.readThread")).toEqual({ attendedOnly: false });
		expect(known.get("mail.listThreads")).toEqual({ attendedOnly: false });
		expect(known.get("agents.run")).toEqual({ attendedOnly: false });
		expect(known.has("submissions.nothing")).toBe(false);
		expect(known.size).toBe(procedures.length);
	});
});

describe("agents.chats", () => {
	const chats = contract.agents.chats;
	const input = (name: keyof typeof chats) =>
		zodShape(chats[name]["~orpc"].inputSchema);

	it("has the routes of the design, with retry and delete for a person only", () => {
		expect(
			Object.entries(chats).map(([name, procedure]) => [
				name,
				`${procedure["~orpc"].route.method} ${procedure["~orpc"].route.path}`,
				effectOf(procedure),
				procedure["~orpc"].meta.attendedOnly === true,
			]),
		).toEqual([
			["create", "POST /agents/chats", "write", false],
			["send", "POST /agents/chats/{id}/messages", "write", false],
			[
				"retry",
				"POST /agents/chats/{id}/messages/{messageId}/retry",
				"write",
				true,
			],
			["stop", "POST /agents/chats/{id}/stop", "write", false],
			["pause", "POST /agents/chats/{id}/pause", "write", false],
			["continue", "POST /agents/chats/{id}/continue", "write", false],
			["list", "GET /agents/chats", "read", false],
			["get", "GET /agents/chats/{id}", "read", false],
			["delete", "DELETE /agents/chats/{id}", "write", true],
		]);
	});

	it("create takes an optional agent, harness, title, text and inputs", () => {
		expect(input("create").parse({})).toEqual({});
		expect(
			input("create").parse({ harness: "omp", text: " hi ", title: " T " }),
		).toEqual({ harness: "omp", text: "hi", title: "T" });
		expect(input("create").safeParse({ harness: "pi" }).success).toBe(false);
		expect(input("create").safeParse({ title: "x".repeat(121) }).success).toBe(
			false,
		);
		expect(input("create").safeParse({ text: " " }).success).toBe(false);
	});

	it("send takes the chat and a text of at most 100,000 characters", () => {
		expect(input("send").parse({ id: "4", text: "go" })).toEqual({
			id: 4,
			text: "go",
		});
		expect(
			input("send").safeParse({ id: 4, text: "x".repeat(100_001) }).success,
		).toBe(false);
	});

	it("list takes a state and a limit of 1 to 200 (100 by default)", () => {
		expect(input("list").parse({})).toEqual({ limit: 100 });
		expect(input("list").parse({ state: "ready", limit: "5" })).toEqual({
			state: "ready",
			limit: 5,
		});
		expect(input("list").safeParse({ state: "gone" }).success).toBe(false);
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

describe("submissions.readForm (SM4)", () => {
	const { readForm } = contract.submissions;
	const input = zodShape(readForm["~orpc"].inputSchema);

	it("is a read, a POST under the submission", () => {
		expect(effectOf(readForm)).toBe("read");
		expect(readForm["~orpc"].route).toMatchObject({
			method: "POST",
			path: "/submissions/{id}/form/read",
		});
		expect(readForm["~orpc"].meta.attendedOnly).toBeUndefined();
	});

	it("takes an ID and an optional http or https url", () => {
		expect(input.parse({ id: "4" })).toEqual({ id: 4 });
		expect(input.parse({ id: 4, url: " https://acme.test/apply " })).toEqual({
			id: 4,
			url: "https://acme.test/apply",
		});
		expect(input.safeParse({ id: 4, url: "ftp://acme.test" }).success).toBe(
			false,
		);
		expect(input.safeParse({ id: 4, url: "not a url" }).success).toBe(false);
		expect(input.safeParse({ url: "https://acme.test" }).success).toBe(false);
	});

	it("answers with the reader, mode, fields with exists, and a note", () => {
		const output = zodShape(readForm["~orpc"].outputSchema);
		const answer = {
			url: "https://acme.test/apply",
			reader: "html",
			mode: "browser",
			fields: [
				{
					label: "Email",
					type: "text",
					required: true,
					hint: null,
					options: [],
					exists: false,
				},
			],
			note: null,
		};
		expect(output.parse(answer)).toEqual(answer);
		expect(output.safeParse({ ...answer, reader: "other" }).success).toBe(
			false,
		);
	});
});

describe("applying through the app (SM4, the submitting half)", () => {
	const { requestApproval, preview, submit, listAttempts, attemptImage } =
		contract.submissions;
	const hash = "a".repeat(64);

	it("the three attended operations are preview, submit and attemptImage; the other two are open", () => {
		const attended = procedures
			.filter((p) => p.name.startsWith("submissions."))
			.filter((p) => p.procedure["~orpc"].meta.attendedOnly === true)
			.map((p) => p.name);
		expect(attended).toEqual([
			"submissions.preview",
			"submissions.submit",
			"submissions.attemptImage",
		]);
		expect(requestApproval["~orpc"].meta.attendedOnly).toBeUndefined();
		expect(listAttempts["~orpc"].meta.attendedOnly).toBeUndefined();
		expect(effectOf(requestApproval)).toBe("write");
		expect(effectOf(preview)).toBe("write");
		expect(effectOf(submit)).toBe("write");
		expect(effectOf(listAttempts)).toBe("read");
		expect(effectOf(attemptImage)).toBe("read");
	});

	it("routes", () => {
		const route = (p: {
			"~orpc": { route: { method?: string; path?: string } };
		}) => `${p["~orpc"].route.method} ${p["~orpc"].route.path}`;
		expect(route(requestApproval)).toBe("POST /submissions/{id}/approval");
		expect(route(preview)).toBe("POST /submissions/{id}/preview");
		expect(route(submit)).toBe("POST /submissions/{id}/submit");
		expect(route(listAttempts)).toBe("GET /submissions/{id}/attempts");
		expect(route(attemptImage)).toBe(
			"GET /submissions/{id}/attempts/{attemptId}/image",
		);
	});

	it("preview and submit take an ID and the fingerprint reviewed, nothing else", () => {
		for (const op of [preview, submit]) {
			const input = zodShape(op["~orpc"].inputSchema);
			expect(input.parse({ id: "4", fingerprint: hash })).toEqual({
				id: 4,
				fingerprint: hash,
			});
			expect(input.safeParse({ id: 4 }).success).toBe(false);
			expect(input.safeParse({ id: 4, fingerprint: "abc" }).success).toBe(
				false,
			);
		}
	});

	it("attemptImage takes which screenshot, and no boolean is on a GET", () => {
		const input = zodShape(attemptImage["~orpc"].inputSchema);
		expect(input.parse({ id: "4", attemptId: "9", which: "after" })).toEqual({
			id: 4,
			attemptId: 9,
			which: "after",
		});
		expect(
			input.safeParse({ id: 4, attemptId: 9, which: "middle" }).success,
		).toBe(false);
		for (const op of [listAttempts, attemptImage]) {
			const shape = JSON.stringify(
				z.toJSONSchema(op["~orpc"].inputSchema as z.ZodType, { io: "input" }),
			);
			expect(shape).not.toContain('"boolean"');
		}
	});

	it("a submission carries the fingerprint and whether it can be submitted", () => {
		const schema = zodShape(contract.submissions.get["~orpc"].outputSchema);
		const keys = Object.keys(
			(schema as unknown as { shape: Record<string, unknown> }).shape,
		);
		expect(keys).toContain("fingerprint");
		expect(keys).toContain("canSubmit");
		expect(APPLY_ACTIONS).toEqual([
			"not_started",
			"awaiting_approval",
			"in_progress",
			"submitted",
			"failed",
		]);
	});

	it("an attempt is running while it has no outcome", () => {
		const output = zodShape(submit["~orpc"].outputSchema);
		const running = {
			id: 1,
			submissionId: 4,
			kind: "submit",
			driver: "playwright",
			outcome: null,
			reason: null,
			finalUrl: null,
			pageText: null,
			hasBefore: false,
			hasAfter: false,
			fingerprint: hash,
			workflowId: "apply-run-1",
			startedAt: "2026-11-22T10:00:00.000Z",
			finishedAt: null,
		};
		expect(output.parse(running)).toEqual(running);
		expect(output.safeParse({ ...running, outcome: "done" }).success).toBe(
			false,
		);
		expect(output.safeParse({ ...running, driver: "puppeteer" }).success).toBe(
			false,
		);
	});
});

describe("study", () => {
	const study = procedures.filter((p) => p.path[0] === "study");
	const input = (name: keyof typeof contract.study) =>
		zodShape(contract.study[name]["~orpc"].inputSchema);

	it("effects and routes are the design's; only the deletes and the user's debriefs are attended only", () => {
		const reads = [
			"catalog",
			"listSources",
			"listDatasets",
			"transcript",
			"listCards",
			"getPage",
			"listTopics",
			"progress",
			"nextSession",
			"listFlags",
			"home",
			"runExercise",
			"company",
			"listDebriefs",
			"suggestTopics",
			"listProbes",
			"library",
		];
		for (const { path, procedure } of study) {
			expect(effectOf(procedure), path.join(".")).toBe(
				reads.includes(path[1] as string) ? "read" : "write",
			);
		}
		expect(
			study
				.filter((p) => p.procedure["~orpc"].meta.attendedOnly === true)
				.map((p) => p.name),
		).toEqual([
			"study.debrief",
			"study.updateDebrief",
			"study.deleteDebrief",
			"study.deleteCard",
			"study.deletePage",
			"study.star",
			"study.setHomeLayout",
			"study.resetProgress",
		]);
		expect(contract.study.putPage["~orpc"].route).toMatchObject({
			method: "PUT",
			path: "/study/topics/{topic}/page",
		});
		expect(contract.study.patchPage["~orpc"].route.method).toBe("PATCH");
	});

	it("types a page loosely, keeping unknown top-level keys for checkPage", () => {
		const parsed = input("putPage").parse({
			topic: "k8s-networking",
			document: { root: "page", elements: {}, state: { x: 1 } },
		});
		expect(parsed).toMatchObject({ document: { state: { x: 1 } } });
		expect(
			input("putPage").safeParse({
				topic: "K8s",
				document: { root: "page", elements: {} },
			}).success,
		).toBe(false);
	});

	it("a session is 1 to 60 minutes, 12 by default; a flag names a card or a block, not both", () => {
		// The router gives 12 minutes, or 20 for a mock, when none are sent.
		expect(input("nextSession").parse({})).toEqual({});
		expect(input("nextSession").parse({ minutes: "30" })).toEqual({
			minutes: 30,
		});
		expect(
			input("nextSession").parse({
				companyId: "2",
				preset: "mock",
				round: "behavioural",
			}),
		).toEqual({ companyId: 2, preset: "mock", round: "behavioural" });
		expect(input("nextSession").safeParse({ round: "panel" }).success).toBe(
			false,
		);
		expect(input("nextSession").safeParse({ minutes: 61 }).success).toBe(false);
		expect(input("flag").safeParse({ cardId: 3 }).success).toBe(true);
		expect(
			input("flag").safeParse({ topic: "k8s-networking", block: "dns" })
				.success,
		).toBe(true);
		expect(input("flag").safeParse({ topic: "k8s-networking" }).success).toBe(
			false,
		);
		expect(
			input("flag").safeParse({
				cardId: 3,
				topic: "k8s-networking",
				block: "dns",
			}).success,
		).toBe(false);
		expect(z.toJSONSchema(input("flag")).type).toBe("object");
	});

	it("caps the batches: 50 sources, 20 cards, 50 patch ops", () => {
		const source = { url: "https://example.com", title: "T", tier: "primary" };
		expect(
			input("putSources").safeParse({ sources: Array(50).fill(source) })
				.success,
		).toBe(true);
		expect(
			input("putSources").safeParse({ sources: Array(51).fill(source) })
				.success,
		).toBe(false);
		const card = { topic: "k8s-networking", front: "Q", back: "A", source: 1 };
		expect(
			input("addCards").safeParse({ cards: Array(21).fill(card) }).success,
		).toBe(false);
		const op = { op: "test", path: "/elements/a", value: 1 };
		expect(
			input("patchPage").safeParse({ topic: "abc", ops: Array(51).fill(op) })
				.success,
		).toBe(false);
	});

	it("an answer takes an item key, a drill run of 1 to 10 choices, and up to 30 minutes", () => {
		const base = { topic: "incident-response", block: "checkout" };
		const drill = { kind: "drill", choices: [0, 0, 0] };
		expect(input("answer").safeParse({ ...base, answer: drill }).success).toBe(
			true,
		);
		expect(
			input("answer").safeParse({
				...base,
				answer: { kind: "drill", choices: [] },
			}).success,
		).toBe(false);
		expect(
			input("answer").safeParse({
				...base,
				answer: { kind: "drill", choices: Array(11).fill(0) },
			}).success,
		).toBe(false);
		expect(
			input("answer").safeParse({ ...base, item: "stop-1", answer: drill })
				.success,
		).toBe(true);
		expect(
			input("answer").safeParse({
				...base,
				item: "x".repeat(33),
				answer: drill,
			}).success,
		).toBe(false);
		expect(
			input("answer").safeParse({
				...base,
				answer: drill,
				durationMs: 1_800_000,
			}).success,
		).toBe(true);
		expect(
			input("answer").safeParse({
				...base,
				answer: drill,
				durationMs: 1_800_001,
			}).success,
		).toBe(false);
		// A card's grade keeps the 5-minute cap.
		expect(
			input("grade").safeParse({ id: 1, rating: "good", durationMs: 300_001 })
				.success,
		).toBe(false);
	});

	it("putDataset takes a slug name, a kind (series, sql, shell) and the data as a JSON object", () => {
		const dataset = {
			name: "checkout-latency",
			title: "Checkout latency",
			kind: "series",
			data: { axis: {}, series: [] },
		};
		expect(input("putDataset").safeParse(dataset).success).toBe(true);
		expect(
			input("putDataset").safeParse({ ...dataset, name: "Checkout" }).success,
		).toBe(false);
		for (const kind of ["sql", "shell"])
			expect(input("putDataset").safeParse({ ...dataset, kind }).success).toBe(
				true,
			);
		// PromQL's metrics kind is not built yet (ST5 slice 3).
		expect(
			input("putDataset").safeParse({ ...dataset, kind: "metrics" }).success,
		).toBe(false);
		expect(contract.study.putDataset["~orpc"].route).toMatchObject({
			method: "POST",
			path: "/study/datasets",
		});
	});

	it("answer takes the exercise answers (ST5) within their caps", () => {
		const base = { topic: "postgres", block: "per-service" };
		const ok = (answer: unknown) =>
			input("answer").safeParse({ ...base, answer }).success;
		expect(ok({ kind: "sql", query: "select 1" })).toBe(true);
		expect(ok({ kind: "sql", query: "x".repeat(4001) })).toBe(false);
		expect(ok({ kind: "sql", query: "" })).toBe(false);
		expect(ok({ kind: "manifest", yaml: "a: 1" })).toBe(true);
		expect(ok({ kind: "manifest", yaml: "x".repeat(8001) })).toBe(false);
		expect(
			ok({ kind: "shell", text: "OOMKilled", commands: ["kubectl get pods"] }),
		).toBe(true);
		expect(ok({ kind: "shell", text: "x".repeat(201) })).toBe(false);
		expect(
			ok({ kind: "shell", text: "a", commands: Array(51).fill("ls") }),
		).toBe(false);
		expect(ok({ kind: "promql", query: "up" })).toBe(false);
	});

	it("runExercise is a read open to every caller, POST /study/run, query at most 4,000 characters", () => {
		const procedure = contract.study.runExercise;
		expect(effectOf(procedure)).toBe("read");
		expect(procedure["~orpc"].meta.attendedOnly).toBeUndefined();
		expect(procedure["~orpc"].route).toMatchObject({
			method: "POST",
			path: "/study/run",
		});
		const run = (query: string) =>
			input("runExercise").safeParse({ topic: "postgres", block: "q", query })
				.success;
		expect(run("select 1")).toBe(true);
		expect(run("x".repeat(4001))).toBe(false);
	});
});

describe("pages.read and postings.findByUrl (ST3)", () => {
	it("are reads open to MCP and the chat", () => {
		for (const procedure of [
			contract.pages.read,
			contract.postings.findByUrl,
		]) {
			expect(effectOf(procedure)).toBe("read");
			expect(procedure["~orpc"].meta.attendedOnly).toBeUndefined();
		}
		expect(contract.pages.read["~orpc"].route).toMatchObject({
			method: "POST",
			path: "/pages/read",
		});
		expect(contract.postings.findByUrl["~orpc"].route).toMatchObject({
			method: "GET",
			path: "/postings/by-url",
		});
	});

	it("submissions.update takes a posting ID or null", () => {
		const input = contract.submissions.update["~orpc"].inputSchema;
		expect(
			input?.["~standard"].validate({ id: 1, postingId: 5 }),
		).toMatchObject({
			value: { id: 1, postingId: 5 },
		});
		expect(
			input?.["~standard"].validate({ id: 1, postingId: null }),
		).toMatchObject({
			value: { id: 1, postingId: null },
		});
		expect(
			input?.["~standard"].validate({ id: 1, postingId: "fromFormUrl" }),
		).toHaveProperty("issues");
	});
});

describe("ST6: debriefs, stories, probes and practice", () => {
	const study = (name: keyof typeof contract.study) =>
		zodShape(contract.study[name]["~orpc"].inputSchema);
	const profile = (name: keyof typeof contract.profile) =>
		zodShape(contract.profile[name]["~orpc"].inputSchema);

	it("only the user reviews a story: profile.reviewStory is attended only, the rest of the bank is open", () => {
		const meta = (name: keyof typeof contract.profile) =>
			contract.profile[name]["~orpc"].meta;
		expect(meta("reviewStory").attendedOnly).toBe(true);
		for (const name of ["listStories", "setStory", "deleteStory"] as const)
			expect(meta(name).attendedOnly, name).toBeUndefined();
		expect(
			contract.study.tagQuestion["~orpc"].meta.attendedOnly,
		).toBeUndefined();
		expect(contract.study.practice["~orpc"].meta.attendedOnly).toBeUndefined();
	});

	it("a debrief has 1 to 20 questions, each with an outcome, a day held and an explicit advanceStage", () => {
		const question = {
			text: "How does a canary roll back?",
			outcome: "blanked",
		};
		const debrief = {
			submissionId: 1,
			heldOn: "2026-12-04",
			kind: "technical",
			advanceStage: true,
			questions: [question],
		};
		expect(study("debrief").safeParse(debrief).success).toBe(true);
		expect(
			study("debrief").safeParse({ ...debrief, questions: [] }).success,
		).toBe(false);
		expect(
			study("debrief").safeParse({
				...debrief,
				questions: Array(21).fill(question),
			}).success,
		).toBe(false);
		expect(
			study("debrief").safeParse({
				...debrief,
				questions: [{ text: "Q" }],
			}).success,
		).toBe(false);
		const { advanceStage: _, ...without } = debrief;
		expect(study("debrief").safeParse(without).success).toBe(false);
		expect(
			study("debrief").safeParse({ ...debrief, heldOn: "4 Dec" }).success,
		).toBe(false);
		expect(
			study("debrief").safeParse({ ...debrief, kind: "panel" }).success,
		).toBe(false);
	});

	it("a CV quote in setDemand holds at least 15 characters and 3 words", () => {
		const demand = (quote: string) =>
			study("setDemand").safeParse({
				topics: [
					{
						slug: "k8s",
						title: "K8s",
						demand: [],
						cv: [{ cvItemId: 1, quote }],
					},
				],
			}).success;
		expect(demand("x")).toBe(false);
		expect(demand("Kubernetes-platform")).toBe(false);
		expect(demand("Cut costs 37%")).toBe(false);
		expect(demand("Cut costs by 37%")).toBe(true);
	});

	it("practice names a story or a probe, never both; a story has 1 to 4 competencies from the list", () => {
		expect(
			study("practice").safeParse({
				storyId: 1,
				outcome: "nailed",
				covered: [0, 1],
			}).success,
		).toBe(true);
		expect(
			study("practice").safeParse({
				storyId: 1,
				probeId: 2,
				outcome: "nailed",
				covered: [],
			}).success,
		).toBe(false);
		expect(
			study("practice").safeParse({ outcome: "nailed", covered: [] }).success,
		).toBe(false);
		expect(z.toJSONSchema(study("practice")).type).toBe("object");
		const story = {
			title: "Cut the bill",
			situation: "S",
			task: "T",
			action: "A",
			result: "R",
			competencies: ["ownership"],
		};
		expect(profile("setStory").safeParse(story).success).toBe(true);
		expect(
			profile("setStory").safeParse({ ...story, competencies: [] }).success,
		).toBe(false);
		expect(
			profile("setStory").safeParse({
				...story,
				competencies: [
					"ownership",
					"conflict",
					"failure",
					"delivery",
					"influence",
				],
			}).success,
		).toBe(false);
		expect(
			profile("setStory").safeParse({ ...story, competencies: ["depth"] })
				.success,
		).toBe(false);
	});

	it("caps probes: 1 to 15 per call, 2 to 5 points of at most 160 characters; picks 0 to 3", () => {
		const probe = {
			cvItemId: 1,
			question: "How did you measure 37%?",
			points: ["a", "b"],
		};
		expect(study("addProbes").safeParse({ probes: [probe] }).success).toBe(
			true,
		);
		expect(
			study("addProbes").safeParse({ probes: Array(16).fill(probe) }).success,
		).toBe(false);
		expect(
			study("addProbes").safeParse({ probes: [{ ...probe, points: ["a"] }] })
				.success,
		).toBe(false);
		expect(
			study("addProbes").safeParse({
				probes: [{ ...probe, points: ["a", "b".repeat(161)] }],
			}).success,
		).toBe(false);
		expect(
			study("pickStories").safeParse({
				submissionId: 1,
				storyIds: [1, 2, 3, 4],
			}).success,
		).toBe(false);
		expect(study("listProbes").parse({})).toEqual({ stale: "all" });
	});
});
