// The CV operations against a real Postgres named by TEST_DATABASE_URL (see
// test-db.ts). Without the variable, these tests are skipped.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import type {
	CvItem,
	CvItemInput,
	CvVersion,
	StartedBy,
} from "@exporter/contract";
import { createSubmission } from "@exporter/submissions";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { call, ORPCError } from "@orpc/server";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createApp } from "../app.ts";
import { allowedHosts } from "../origin.ts";
import {
	createTestDatabase,
	TEST_DATABASE_URL,
	type TestDatabase,
} from "../test-db.ts";
import { testDeps } from "../test-deps.ts";
import { createRouter, type RouterDeps } from "./index.ts";

if (!TEST_DATABASE_URL) {
	process.stderr.write(
		"cv.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const BASE = "http://localhost:4400";
const HOST = { host: "localhost:4400" };
const pong = async () => ({ reply: "pong" as const, worker: "test" });

const as = (startedBy: StartedBy) => ({ context: { startedBy } });
const cli = as("cli");

/** What a call failed with. */
async function failure(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	return error as ORPCError<string, unknown>;
}

/** An invented CV in the site's shape, small. */
const CV_YAML = `title: Platform Engineer
location: Nowhere Land
email: sam@example.com
content: "Builds platforms."
proficiencies:
  title: Skills
  min_weight: 2
  items:
    - title: Go
      weight: 9
    - title: Perl
      weight: 1
previous:
  title: Experience
  items:
    - title: Staff Engineer - Brightloom
      period: 02/2024 to Present
      context: "A made-up lamp maker."
      contents:
        - Cut the pipeline from 30 to 6 minutes
        - Wrote lamp-ctl
`;

describe.skipIf(!TEST_DATABASE_URL)("CV operations (Postgres)", () => {
	let test_db: TestDatabase;
	let db: PostgresJsDatabase;
	let clock = new Date("2026-11-22T12:00:00Z");

	beforeAll(async () => {
		test_db = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_cv_test_${process.pid}`,
		);
		db = test_db.db;
	});

	afterAll(async () => {
		await test_db?.drop();
	});

	beforeEach(async () => {
		await test_db.reset();
		clock = new Date("2026-11-22T12:00:00Z");
	});

	function deps(over: Partial<RouterDeps> = {}): RouterDeps {
		return testDeps(pong, { db, now: () => clock, ...over });
	}

	const router = () => createRouter(deps());

	const setItems = async (items: CvItemInput[], who = cli) =>
		(await call(router().cv.setItems, { items }, who)).items;

	/** A pool with a header line, two skills, a job with two bullets. */
	async function seed() {
		const [name, go, rust, job] = await setItems([
			{ kind: "header", title: "name", text: "Sam Rivers" },
			{ kind: "skill", title: "Go", weight: 9 },
			{ kind: "skill", title: "Rust", weight: 4 },
			{
				kind: "experience",
				title: "Engineer - Acme",
				text: "Makes anvils.",
				period: "01/2020 to Present",
			},
		]);
		const [b1, b2] = await setItems([
			{ kind: "bullet", parentId: job?.id, text: "Cut build time" },
			{ kind: "bullet", parentId: job?.id, text: "Ran on-call" },
		]);
		return {
			name: name as CvItem,
			go: go as CvItem,
			rust: rust as CvItem,
			job: job as CvItem,
			b1: b1 as CvItem,
			b2: b2 as CvItem,
		};
	}

	const makeVersion = (name: string, itemIds: number[], more = {}) =>
		call(router().cv.createVersion, { name, itemIds, ...more }, cli);

	const newSubmission = () =>
		createSubmission(
			db,
			{ title: "SRE", companyName: "Acme", setBy: "yuri" },
			clock,
		);

	const rowOf = (version: CvVersion, itemId: number) => {
		const row = version.items.find((item) => item.itemId === itemId);
		if (!row) throw new Error(`No row for pool item ${itemId}`);
		return row;
	};

	describe("the pool", () => {
		test("setItems creates and changes, listItems filters, deleteItem removes", async () => {
			const { go, job, b1 } = await seed();
			expect(go).toMatchObject({
				kind: "skill",
				weight: 9,
				archived: false,
				createdAt: clock.toISOString(),
			});
			const [changed] = await setItems([
				{ id: go.id, weight: 7, archived: true },
			]);
			expect(changed).toMatchObject({ weight: 7, archived: true });

			const visible = await call(router().cv.listItems, {}, cli);
			expect(visible.items.map((i) => i.title ?? i.text)).toEqual([
				"name",
				"Rust",
				"Engineer - Acme",
				"Cut build time",
				"Ran on-call",
			]);
			const archived = await call(
				router().cv.listItems,
				{ archived: "yes" },
				cli,
			);
			expect(archived.items.map((i) => i.id)).toEqual([go.id]);
			const bullets = await call(
				router().cv.listItems,
				{ kind: "bullet", archived: "all" },
				cli,
			);
			expect(bullets.items.map((i) => i.parentId)).toEqual([job.id, job.id]);

			await call(router().cv.deleteItem, { id: job.id }, cli);
			const left = await call(router().cv.listItems, { archived: "all" }, cli);
			expect(left.items.some((i) => i.id === b1.id)).toBe(false);
			expect(
				(await failure(call(router().cv.deleteItem, { id: job.id }, cli))).code,
			).toBe("NOT_FOUND");
		});

		test("a bad item is a BAD_REQUEST that names the item, a missing parent is NOT_FOUND, and nothing is written", async () => {
			const error = await failure(
				call(
					router().cv.setItems,
					{
						items: [
							{ kind: "summary", text: "kept?" },
							{ kind: "skill", title: "Go" },
						],
					},
					cli,
				),
			);
			expect(error.code).toBe("BAD_REQUEST");
			expect(error.message).toContain("Item 2");
			expect(
				(await call(router().cv.listItems, { archived: "all" }, cli)).items,
			).toEqual([]);
			const missing = await failure(
				call(
					router().cv.setItems,
					{ items: [{ kind: "bullet", parentId: 99, text: "x" }] },
					cli,
				),
			);
			expect(missing.code).toBe("NOT_FOUND");
		});
	});

	describe("versions", () => {
		test("create picks the items and a bullet's parent, list and get read them", async () => {
			const { name, go, b2, job, b1 } = await seed();
			const version = await makeVersion("Acme CV", [go.id, b2.id, name.id]);
			expect(version).toMatchObject({
				name: "Acme CV",
				submissionId: null,
				revision: {
					number: 1,
					frozen: false,
					frozenAt: null,
					note: "created",
					skillsTitle: "Skills",
					skillsMinWeight: 1,
				},
			});
			expect(version.items.map((i) => i.itemId)).toEqual([
				name.id,
				go.id,
				job.id,
				b2.id,
			]);
			expect(version.items.some((i) => i.itemId === b1.id)).toBe(false);

			const listed = await call(router().cv.listVersions, {}, cli);
			expect(listed.versions).toEqual([
				{
					id: version.id,
					name: "Acme CV",
					submissionId: null,
					fromVersionId: null,
					fromVersionName: null,
					fromRevisionNumber: null,
					createdBy: "yuri",
					revisionNumber: 1,
					revisionCount: 1,
					pending: 0,
					sentRevisionNumber: null,
					poolNewer: 0,
					changes: null,
					behindParent: null,
					aheadOfParent: null,
					frozen: false,
					itemCount: 4,
					archivedCount: 0,
					updatedAt: clock.toISOString(),
				},
			]);
			const read = await call(router().cv.getVersion, { id: version.id }, cli);
			expect(read).toEqual(version);
		});

		test("create refuses a taken name (CONFLICT), a missing item or submission (NOT_FOUND), and items with a copy (BAD_REQUEST)", async () => {
			const { go } = await seed();
			const first = await makeVersion("Taken", [go.id]);
			expect((await failure(makeVersion("Taken", [go.id]))).code).toBe(
				"CONFLICT",
			);
			expect((await failure(makeVersion("Other", [999]))).code).toBe(
				"NOT_FOUND",
			);
			expect(
				(await failure(makeVersion("Other", [go.id], { submissionId: 99 })))
					.code,
			).toBe("NOT_FOUND");
			expect(
				(
					await failure(
						makeVersion("Other", [go.id], { fromVersionId: first.id }),
					)
				).code,
			).toBe("BAD_REQUEST");
			expect(
				(
					await failure(
						call(
							router().cv.createVersion,
							{ name: "Other", fromVersionId: 99 },
							cli,
						),
					)
				).code,
			).toBe("NOT_FOUND");
		});

		test("getVersion answers NOT_FOUND for a missing version or revision, and reads an older revision", async () => {
			const { go } = await seed();
			const version = await makeVersion("V", [go.id]);
			expect(
				(await failure(call(router().cv.getVersion, { id: 99 }, cli))).code,
			).toBe("NOT_FOUND");
			const missing = await failure(
				call(router().cv.getVersion, { id: version.id, revision: 3 }, cli),
			);
			expect(missing.code).toBe("NOT_FOUND");
			expect(missing.message).toContain("revision 3");
			await call(router().cv.refreshVersion, { id: version.id }, cli);
			const first = await call(
				router().cv.getVersion,
				{ id: version.id, revision: 1 },
				cli,
			);
			expect(first.revision.number).toBe(1);
			expect(first.revisions.map((r) => r.number)).toEqual([1, 2]);
		});

		test("the tailoring flow: copy a version for a submission, edit the copy, the original is untouched", async () => {
			const { go, job, rust } = await seed();
			const original = await makeVersion("General", [go.id, job.id]);
			const submissionId = await newSubmission();
			const copy = await call(
				router().cv.createVersion,
				{ name: "Acme tailored", fromVersionId: original.id, submissionId },
				cli,
			);
			expect(copy.submissionId).toBe(submissionId);
			const edited = await call(
				router().cv.setVersionItems,
				{
					id: copy.id,
					items: [
						{ id: rowOf(copy, job.id).id, text: "Makes anvils for Acme." },
						{ itemId: rust.id, weight: 8 },
						{ kind: "skill", title: "Lua", weight: 3 },
					],
				},
				cli,
			);
			expect(rowOf(edited, job.id)).toMatchObject({
				text: "Makes anvils for Acme.",
				overridden: ["text"],
				base: { text: "Makes anvils." },
			});
			expect(rowOf(edited, rust.id)).toMatchObject({
				weight: 8,
				overridden: ["weight"],
			});
			expect(edited.items.find((i) => i.title === "Lua")?.itemId).toBeNull();
			const untouched = await call(
				router().cv.getVersion,
				{ id: original.id },
				cli,
			);
			expect(rowOf(untouched, job.id).text).toBe("Makes anvils.");
			expect(untouched.items.some((i) => i.title === "Lua")).toBe(false);
		});

		test("setVersionItems answers BAD_REQUEST for a bad entry and NOT_FOUND for a missing item or version, writing nothing", async () => {
			const { go, job } = await seed();
			const version = await makeVersion("V", [go.id, job.id]);
			const bad = await failure(
				call(
					router().cv.setVersionItems,
					{
						id: version.id,
						items: [
							{ id: rowOf(version, go.id).id, text: "changed" },
							{ title: "x" },
						],
					},
					cli,
				),
			);
			expect(bad.code).toBe("BAD_REQUEST");
			expect(bad.message).toContain("Item 2");
			expect(
				(
					await failure(
						call(
							router().cv.setVersionItems,
							{ id: version.id, items: [{ id: 9999, title: "x" }] },
							cli,
						),
					)
				).code,
			).toBe("NOT_FOUND");
			expect(
				(
					await failure(
						call(
							router().cv.setVersionItems,
							{ id: 99, items: [{ itemId: go.id }] },
							cli,
						),
					)
				).code,
			).toBe("NOT_FOUND");
			const same = await call(router().cv.getVersion, { id: version.id }, cli);
			expect(rowOf(same, go.id).text).toBeNull();
		});

		test("updateVersion renames, links, and changes titles; removeVersionItem removes an item with its bullets", async () => {
			const { go, job } = await seed();
			const version = await makeVersion("V", [go.id, job.id]);
			const submissionId = await newSubmission();
			const updated = await call(
				router().cv.updateVersion,
				{
					id: version.id,
					name: "Renamed",
					submissionId,
					skillsTitle: "Stack",
					skillsMinWeight: 5,
				},
				cli,
			);
			expect(updated).toMatchObject({
				name: "Renamed",
				submissionId,
				revision: { skillsTitle: "Stack", skillsMinWeight: 5 },
			});
			expect(
				(
					await failure(
						call(
							router().cv.updateVersion,
							{ id: version.id, submissionId: 99 },
							cli,
						),
					)
				).code,
			).toBe("NOT_FOUND");
			expect(
				(
					await failure(
						call(router().cv.updateVersion, { id: 99, name: "x" }, cli),
					)
				).code,
			).toBe("NOT_FOUND");
			const cleared = await call(
				router().cv.updateVersion,
				{ id: version.id, submissionId: null },
				cli,
			);
			expect(cleared.submissionId).toBeNull();

			const removed = await call(
				router().cv.removeVersionItem,
				{ id: version.id, itemId: rowOf(cleared, job.id).id },
				cli,
			);
			expect(removed.items.map((i) => i.itemId)).toEqual([go.id]);
			expect(
				(
					await failure(
						call(
							router().cv.removeVersionItem,
							{ id: version.id, itemId: rowOf(cleared, job.id).id },
							cli,
						),
					)
				).code,
			).toBe("NOT_FOUND");
		});

		test("refreshVersion reports what changed under an edit", async () => {
			const { go, job } = await seed();
			const version = await makeVersion("V", [go.id, job.id]);
			await call(
				router().cv.setVersionItems,
				{
					id: version.id,
					items: [{ id: rowOf(version, job.id).id, text: "Mine" }],
				},
				cli,
			);
			clock = new Date("2026-11-22T13:00:00Z");
			await setItems([
				{ id: job.id, text: "Makes anvils and hammers." },
				{ id: go.id, title: "Golang" },
			]);
			const result = await call(
				router().cv.refreshVersion,
				{ id: version.id },
				cli,
			);
			expect(result.refreshed).toBe(2);
			expect(result.version.revision).toMatchObject({
				number: 2,
				note: "update from the pool",
			});
			const row = rowOf(result.version, job.id);
			expect(result.changedUnderOverride).toEqual([row.id]);
			expect(row).toMatchObject({
				text: "Mine",
				baseChanged: true,
				base: { text: "Makes anvils and hammers." },
			});
			expect(rowOf(result.version, go.id).title).toBe("Golang");
			expect(
				(await failure(call(router().cv.refreshVersion, { id: 99 }, cli))).code,
			).toBe("NOT_FOUND");
		});
	});

	describe("attaching to a submission", () => {
		test("freezes the revision, writes the text, and shows the version on the submission", async () => {
			const { name, go, job } = await seed();
			const version = await makeVersion("Acme CV", [name.id, go.id, job.id]);
			const id = await newSubmission();
			const before = await call(router().submissions.get, { id }, cli);
			expect(before).toMatchObject({
				cvText: null,
				cvRevisionId: null,
				cvVersionName: null,
			});

			clock = new Date("2026-11-22T14:00:00Z");
			const attached = await call(
				router().submissions.attachCv,
				{ id, versionId: version.id },
				cli,
			);
			const { text } = await call(router().cv.text, { id: version.id }, cli);
			expect(attached).toMatchObject({
				cvRevisionId: version.revision.id,
				cvVersionName: "Acme CV",
				cvText: text,
				updatedAt: clock.toISOString(),
			});
			expect(text).toContain("Sam Rivers");
			expect(text).toContain("Go");
			const frozen = await call(
				router().cv.getVersion,
				{ id: version.id },
				cli,
			);
			expect(frozen.revision).toMatchObject({
				frozen: true,
				frozenAt: clock.toISOString(),
			});

			// `submissions.text` keeps working unchanged: the CV is in it.
			const submissionText = await call(router().submissions.text, { id }, cli);
			expect(submissionText.text).toContain(`CV\n${text}`);
		});

		test("an edit after attaching goes into a new revision, and the attached one stays as it was", async () => {
			const { go, rust } = await seed();
			const version = await makeVersion("Acme CV", [go.id]);
			const id = await newSubmission();
			const attached = await call(
				router().submissions.attachCv,
				{ id, versionId: version.id },
				cli,
			);
			const edited = await call(
				router().cv.setVersionItems,
				{ id: version.id, items: [{ itemId: rust.id }] },
				cli,
			);
			expect(edited.revision).toMatchObject({
				number: 2,
				frozen: false,
				note: "copy of revision 1 before edit",
			});
			const frozen = await call(
				router().cv.getVersion,
				{ id: version.id, revision: 1 },
				cli,
			);
			expect(frozen.items.map((i) => i.itemId)).toEqual([go.id]);
			const submission = await call(router().submissions.get, { id }, cli);
			expect(submission.cvRevisionId).toBe(attached.cvRevisionId);
			expect(submission.cvText).toBe(attached.cvText);

			// Attaching again takes the newest revision.
			const again = await call(
				router().submissions.attachCv,
				{ id, versionId: version.id },
				cli,
			);
			expect(again.cvRevisionId).toBe(edited.revision.id);
			expect(again.cvText).toContain("Rust");
		});

		test("detaching clears the link and leaves the text; the text stays editable", async () => {
			const { go } = await seed();
			const version = await makeVersion("V", [go.id]);
			const id = await newSubmission();
			const attached = await call(
				router().submissions.attachCv,
				{ id, versionId: version.id },
				cli,
			);
			const detached = await call(
				router().submissions.attachCv,
				{ id, versionId: null },
				cli,
			);
			expect(detached).toMatchObject({
				cvRevisionId: null,
				cvVersionName: null,
				cvText: attached.cvText,
			});
			const edited = await call(
				router().submissions.update,
				{ id, cvText: "my own" },
				cli,
			);
			expect(edited.cvText).toBe("my own");
		});

		test("answers NOT_FOUND for a missing submission or version, and writes nothing", async () => {
			const { go } = await seed();
			const version = await makeVersion("V", [go.id]);
			const id = await newSubmission();
			expect(
				(
					await failure(
						call(
							router().submissions.attachCv,
							{ id: 99, versionId: version.id },
							cli,
						),
					)
				).code,
			).toBe("NOT_FOUND");
			expect(
				(
					await failure(
						call(router().submissions.attachCv, { id, versionId: 99 }, cli),
					)
				).code,
			).toBe("NOT_FOUND");
			expect(
				(
					await failure(
						call(
							router().submissions.attachCv,
							{ id: 99, versionId: null },
							cli,
						),
					)
				).code,
			).toBe("NOT_FOUND");
			// The failed attach did not freeze anything.
			const read = await call(router().cv.getVersion, { id: version.id }, cli);
			expect(read.revision.frozen).toBe(false);
		});

		test("deleting a version is refused while a submission has one of its revisions, naming it", async () => {
			const { go, rust } = await seed();
			const version = await makeVersion("V", [go.id]);
			const id = await newSubmission();
			await call(
				router().submissions.attachCv,
				{ id, versionId: version.id },
				cli,
			);
			// A later revision does not free the version.
			await call(
				router().cv.setVersionItems,
				{ id: version.id, items: [{ itemId: rust.id }] },
				cli,
			);
			const error = await failure(
				call(router().cv.deleteVersion, { id: version.id }, cli),
			);
			expect(error.code).toBe("CONFLICT");
			expect(error.message).toContain(`submission ${id}`);
			expect(
				(await call(router().cv.listVersions, {}, cli)).versions,
			).toHaveLength(1);

			await call(router().submissions.attachCv, { id, versionId: null }, cli);
			await call(router().cv.deleteVersion, { id: version.id }, cli);
			expect(
				(
					await failure(
						call(router().cv.deleteVersion, { id: version.id }, cli),
					)
				).code,
			).toBe("NOT_FOUND");
		});

		test("deleting a pool item keeps what a frozen revision shows", async () => {
			const { go } = await seed();
			const version = await makeVersion("V", [go.id]);
			const id = await newSubmission();
			await call(
				router().submissions.attachCv,
				{ id, versionId: version.id },
				cli,
			);
			await call(router().cv.deleteItem, { id: go.id }, cli);
			const kept = await call(
				router().cv.getVersion,
				{ id: version.id, revision: 1 },
				cli,
			);
			expect(kept.items[0]).toMatchObject({ itemId: null, title: "Go" });
		});
	});

	describe("readable ids", () => {
		test("listItems and getVersion return them, and a new item gets one from its title", async () => {
			const { go, job, b1 } = await seed();
			expect([go.slug, job.slug, b1.slug]).toEqual([
				"skill-go",
				"engineer-acme",
				"cut-build-time",
			]);
			const listed = await call(router().cv.listItems, {}, cli);
			expect(listed.items.map((i) => i.slug)).toContain("engineer-acme");
			const version = await makeVersion("V", [go.id, job.id]);
			expect(version.items.map((i) => i.slug)).toEqual([
				"skill-go",
				"engineer-acme",
				"cut-build-time",
				"ran-call",
			]);
			expect(version.items.every((i) => i.entryKey > 0)).toBe(true);
		});

		test("setItems renames, a taken id is a CONFLICT and a malformed one a BAD_REQUEST", async () => {
			const { go, rust } = await seed();
			const [renamed] = await setItems([{ id: go.id, slug: "golang" }]);
			expect(renamed?.slug).toBe("golang");
			const taken = await failure(
				call(
					router().cv.setItems,
					{ items: [{ id: rust.id, slug: "golang" }] },
					cli,
				),
			);
			expect(taken.code).toBe("CONFLICT");
			expect(taken.message).toContain("already used");
			for (const slug of ["Not Valid", "ab", "x".repeat(61), "2024"]) {
				const bad = await failure(
					call(router().cv.setItems, { items: [{ id: rust.id, slug }] }, cli),
				);
				expect(bad.code, slug).toBe("BAD_REQUEST");
			}
		});

		test("a readable id stands for the number in the pool and version operations", async () => {
			const { go, rust, job } = await seed();
			const [changed] = await setItems([{ id: "skill-go", weight: 3 }]);
			expect(changed).toMatchObject({ id: go.id, weight: 3 });
			const [bullet] = await setItems([
				{ kind: "bullet", parentId: "engineer-acme", text: "Wrote docs" },
			]);
			expect(bullet?.parentId).toBe(job.id);
			const version = await call(
				router().cv.createVersion,
				{ name: "By id", itemIds: ["skill-go", rust.id] },
				cli,
			);
			expect(version.items.map((i) => i.itemId)).toEqual([go.id, rust.id]);
			const edited = await call(
				router().cv.setVersionItems,
				{
					id: version.id,
					items: [{ id: "rust", weight: 8 }, { itemId: "engineer-acme" }],
				},
				cli,
			);
			expect(rowOf(edited, rust.id).weight).toBe(8);
			expect(
				edited.items.find((i) => i.slug === "engineer-acme"),
			).toBeDefined();
			const removed = await call(
				router().cv.removeVersionItem,
				{ id: version.id, itemId: "rust" },
				cli,
			);
			expect(removed.items.some((i) => i.itemId === rust.id)).toBe(false);
			await call(router().cv.deleteItem, { id: "skill-go" }, cli);
			expect(
				(
					await call(router().cv.listItems, { archived: "all" }, cli)
				).items.some((i) => i.id === go.id),
			).toBe(false);
		});

		test("an unknown id is NOT_FOUND, a number or id of another shape a BAD_REQUEST", async () => {
			const { go } = await seed();
			const version = await makeVersion("V", [go.id]);
			for (const [name, input] of [
				["deleteItem", { id: "nothing-here" }],
				["setItems", { items: [{ id: "nothing-here", note: "x" }] }],
				["createVersion", { name: "X", itemIds: ["nothing-here"] }],
				[
					"setVersionItems",
					{ id: version.id, items: [{ id: "nothing-here" }] },
				],
				[
					"setVersionItems",
					{ id: version.id, items: [{ itemId: "nothing-here" }] },
				],
				["removeVersionItem", { id: version.id, itemId: "nothing-here" }],
			] as const) {
				const error = await failure(
					call((router().cv as never)[name], input as never, cli),
				);
				expect(error.code, name).toBe("NOT_FOUND");
			}
			const bad = await failure(
				call(router().cv.deleteItem, { id: "Not An Id" }, cli),
			);
			expect(bad.code).toBe("BAD_REQUEST");
		});

		test("the routes take a readable id in the path, and exportYaml writes ids when asked", async () => {
			const app = createApp({ ...deps(), allowedHosts: allowedHosts(4400) });
			const send = (method: string, path: string) =>
				app.fetch(new Request(`${BASE}/api${path}`, { method, headers: HOST }));
			const { go, job } = await seed();
			const version = await makeVersion("V", [go.id, job.id]);
			const plain = await send("GET", `/cv/versions/${version.id}/yaml`);
			expect(((await plain.json()) as { text: string }).text).not.toContain(
				"id:",
			);
			const withIds = await send(
				"GET",
				`/cv/versions/${version.id}/yaml?withIds=yes`,
			);
			const { text } = (await withIds.json()) as { text: string };
			expect(text).toContain("id: skill-go");
			expect(text).toContain("id: engineer-acme");
			expect(text).toContain("id: cut-build-time");

			const gone = await send(
				"DELETE",
				`/cv/versions/${version.id}/items/skill-go`,
			);
			expect(gone.status).toBe(200);
			const after = await call(router().cv.getVersion, { id: version.id }, cli);
			expect(after.items.some((i) => i.itemId === go.id)).toBe(false);
			const removed = await send("DELETE", "/cv/items/engineer-acme");
			expect(removed.status).toBe(200);
			const missing = await send("DELETE", "/cv/items/engineer-acme");
			expect(missing.status).toBe(404);
		});
	});

	describe("authors and restoring", () => {
		test("the page and the CLI write as Yuri; chat, MCP and agents as Claude", async () => {
			const { go } = await seed();
			for (const [startedBy, author] of [
				["page", "yuri"],
				["cli", "yuri"],
				["chat", "claude"],
				["mcp", "claude"],
				["agent", "claude"],
			] as const) {
				const version = await call(
					router().cv.createVersion,
					{ name: `By ${startedBy}`, itemIds: [go.id] },
					as(startedBy),
				);
				expect(version, startedBy).toMatchObject({
					createdBy: author,
					revision: { author },
					fromVersionId: null,
				});
			}
		});

		test("an edit by the other author is a new revision, an edit by the same author is not", async () => {
			const { go, rust } = await seed();
			const version = await makeVersion("V", [go.id, rust.id]);
			const page = as("page");
			const mcp = as("mcp");
			const same = await call(
				router().cv.setVersionItems,
				{ id: version.id, items: [{ id: "skill-go", weight: 5 }] },
				page,
			);
			expect(same.revisions).toHaveLength(1);
			const claude = await call(
				router().cv.setVersionItems,
				{ id: version.id, items: [{ id: "skill-go", weight: 6 }] },
				mcp,
			);
			expect(claude.revisions.map((r) => [r.number, r.author, r.note])).toEqual(
				[
					[1, "yuri", "created"],
					[2, "claude", "Claude's edit of revision 1"],
				],
			);
			expect(claude.revision.author).toBe("claude");
			// Removing, and section titles, follow the same rule.
			const removed = await call(
				router().cv.removeVersionItem,
				{ id: version.id, itemId: "rust" },
				page,
			);
			expect(removed.revisions.map((r) => [r.number, r.author])).toEqual([
				[1, "yuri"],
				[2, "claude"],
				[3, "yuri"],
			]);
			// Only Yuri changes the section titles.
			const refused = await failure(
				call(
					router().cv.updateVersion,
					{ id: version.id, skillsTitle: "Stack" },
					mcp,
				),
			);
			expect(refused.code).toBe("BAD_REQUEST");
			expect(refused.message).toContain("Only Yuri changes the section titles");
			await call(
				router().cv.setVersionItems,
				{ id: version.id, items: [{ id: "skill-go", weight: 2 }] },
				mcp,
			);
			const titled = await call(
				router().cv.updateVersion,
				{ id: version.id, skillsTitle: "Stack" },
				page,
			);
			expect(titled.revision).toMatchObject({ number: 5, author: "yuri" });
			const renamed = await call(
				router().cv.updateVersion,
				{ id: version.id, name: "Renamed" },
				page,
			);
			expect(renamed.revisions).toHaveLength(5);
			const refreshed = await call(
				router().cv.refreshVersion,
				{ id: version.id },
				page,
			);
			expect(refreshed.version.revision).toMatchObject({
				number: 6,
				author: "yuri",
			});
			const listed = await call(router().cv.listVersions, {}, cli);
			expect(listed.versions[0]).toMatchObject({
				revisionCount: 6,
				createdBy: "yuri",
			});
		});

		test("a copy of a version says where it came from", async () => {
			const { go } = await seed();
			const base = await makeVersion("Base", [go.id]);
			const copy = await call(
				router().cv.createVersion,
				{ name: "Tailored", fromVersionId: base.id },
				as("agent"),
			);
			expect(copy).toMatchObject({
				createdBy: "claude",
				fromVersionId: base.id,
				fromVersionName: "Base",
				fromRevisionNumber: 1,
			});
			const read = await call(router().cv.getVersion, { id: copy.id }, cli);
			expect(read).toEqual(copy);
			await call(router().cv.deleteVersion, { id: base.id }, cli);
			const after = await call(router().cv.getVersion, { id: copy.id }, cli);
			expect(after).toMatchObject({
				fromVersionId: null,
				fromVersionName: null,
				fromRevisionNumber: null,
				createdBy: "claude",
			});
		});

		test("importYaml writes the version as the caller", async () => {
			const imported = await call(
				router().cv.importYaml,
				{ text: CV_YAML, name: "By Claude" },
				as("mcp"),
			);
			expect(imported.version).toMatchObject({
				createdBy: "claude",
				revision: { author: "claude" },
			});
			expect(imported.version?.revisions).toHaveLength(1);
		});

		test("restoreRevision copies an old revision as a new one, written by the caller", async () => {
			const { go, rust } = await seed();
			const version = await makeVersion("V", [go.id, rust.id]);
			await call(
				router().cv.setVersionItems,
				{ id: version.id, items: [{ id: "skill-go", weight: 1 }] },
				as("mcp"),
			);
			const restored = await call(
				router().cv.restoreRevision,
				{ id: version.id, revision: 1 },
				as("page"),
			);
			expect(restored.revision).toMatchObject({
				number: 3,
				author: "yuri",
				note: "restored from revision 1",
			});
			expect(rowOf(restored, go.id).weight).toBe(9);
			expect(restored.items.map((i) => [i.slug, i.entryKey])).toEqual(
				version.items.map((i) => [i.slug, i.entryKey]),
			);
			const byClaude = await call(
				router().cv.restoreRevision,
				{ id: version.id, revision: "2" },
				as("chat"),
			);
			expect(byClaude.revision).toMatchObject({ number: 4, author: "claude" });
			expect(rowOf(byClaude, go.id).weight).toBe(1);
		});

		test("restoreRevision restores a frozen revision, and says what is missing", async () => {
			const { go } = await seed();
			const version = await makeVersion("V", [go.id]);
			const id = await newSubmission();
			await call(
				router().submissions.attachCv,
				{ id, versionId: version.id },
				cli,
			);
			const restored = await call(
				router().cv.restoreRevision,
				{ id: version.id, revision: 1 },
				cli,
			);
			expect(restored.revisions.map((r) => [r.number, r.frozen])).toEqual([
				[1, true],
				[2, false],
			]);
			const noRevision = await failure(
				call(router().cv.restoreRevision, { id: version.id, revision: 9 }, cli),
			);
			expect(noRevision.code).toBe("NOT_FOUND");
			const noVersion = await failure(
				call(router().cv.restoreRevision, { id: 999, revision: 1 }, cli),
			);
			expect(noVersion.code).toBe("NOT_FOUND");
		});

		test("restoreRevision has a route, and an AI caller may call it", async () => {
			const app = createApp({ ...deps(), allowedHosts: allowedHosts(4400) });
			const { go } = await seed();
			const version = await makeVersion("V", [go.id]);
			const response = await app.fetch(
				new Request(`${BASE}/api/cv/versions/${version.id}/restore`, {
					method: "POST",
					headers: { ...HOST, "content-type": "application/json" },
					body: JSON.stringify({ revision: 1 }),
				}),
			);
			expect(response.status).toBe(200);
			expect(((await response.json()) as CvVersion).revision.number).toBe(2);
		});
	});

	describe("review", () => {
		const page = as("page");
		/** A version of Yuri's that Claude (through MCP) has changed four ways. */
		async function proposal() {
			const { go, rust, job } = await seed();
			const version = await makeVersion("V", [go.id, rust.id, job.id]);
			const claude = await call(
				router().cv.setVersionItems,
				{
					id: version.id,
					items: [
						{
							id: "cut-build-time",
							text: "Cut build time by half",
							reason: "the posting asks for speed",
						},
						{ id: "ran-call", position: 0 },
					],
				},
				as("mcp"),
			);
			await call(
				router().cv.removeVersionItem,
				{ id: version.id, itemId: "rust", reason: "not asked for" },
				as("mcp"),
			);
			return { version, claude };
		}

		test("getVersion shows pending entries with their reason, change and what they were", async () => {
			const { version } = await proposal();
			const read = await call(router().cv.getVersion, { id: version.id }, page);
			expect(read.pending).toBe(3);
			const bullet = read.items.find((i) => i.slug === "cut-build-time");
			expect(bullet).toMatchObject({
				review: "pending",
				reason: "the posting asks for speed",
				change: "reworded",
				removed: false,
				before: { text: "Cut build time", position: 0 },
			});
			expect(read.items.find((i) => i.slug === "rust")).toMatchObject({
				removed: true,
				change: "removed",
				reason: "not asked for",
			});
			expect(read.items.find((i) => i.slug === "skill-go")).toMatchObject({
				review: null,
				change: null,
				before: null,
			});
			const html = await call(router().cv.html, { id: version.id }, page);
			expect(html.text).not.toContain("Rust");
			expect(html.text).toContain("Cut build time by half");
		});

		test("accepts and rejects one entry each, and the first decision makes Yuri's revision", async () => {
			const { version } = await proposal();
			const done = await call(
				router().cv.review,
				{
					id: version.id,
					decisions: [
						{ entry: "cut-build-time", decision: "reject" },
						{ entry: "rust", decision: "accept" },
					],
				},
				page,
			);
			expect(done.revisions.map((r) => [r.number, r.author])).toEqual([
				[1, "yuri"],
				[2, "claude"],
				[3, "yuri"],
			]);
			expect(done.pending).toBe(1);
			expect(done.items.some((i) => i.slug === "rust")).toBe(false);
			expect(done.items.find((i) => i.slug === "cut-build-time")?.text).toBe(
				"Cut build time",
			);
			const all = await call(
				router().cv.review,
				{ id: version.id, all: "accept" },
				cli,
			);
			expect(all.pending).toBe(0);
			expect(all.revisions).toHaveLength(3);
		});

		test("refuses an entry that does not wait with BAD_REQUEST, and a missing version with NOT_FOUND", async () => {
			const { version } = await proposal();
			const bad = await failure(
				call(
					router().cv.review,
					{
						id: version.id,
						decisions: [{ entry: "skill-go", decision: "accept" }],
					},
					page,
				),
			);
			expect(bad.code).toBe("BAD_REQUEST");
			expect(
				(
					await failure(
						call(router().cv.review, { id: 999, all: "accept" }, page),
					)
				).code,
			).toBe("NOT_FOUND");
			// decisions or all, one of them.
			for (const input of [
				{ id: version.id },
				{
					id: version.id,
					all: "accept",
					decisions: [{ entry: "rust", decision: "accept" }],
				},
			] as const) {
				const error = await failure(
					call(router().cv.review, input as never, page),
				);
				expect(error.code).toBe("BAD_REQUEST");
			}
		});

		test("is refused for chat, MCP and agent callers, and is not an MCP tool", async () => {
			const { version } = await proposal();
			for (const startedBy of ["chat", "mcp", "agent"] as const) {
				const error = await failure(
					call(
						router().cv.review,
						{ id: version.id, all: "accept" },
						as(startedBy),
					),
				);
				expect(error.code, startedBy).toBe("FORBIDDEN");
			}
			const app = createApp({ ...deps(), allowedHosts: allowedHosts(4400) });
			const client = new Client({ name: "cv-review-test", version: "0.0.0" });
			await client.connect(
				new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
					fetch: (input, init) => {
						const request = new Request(String(input), init);
						request.headers.set("host", HOST.host);
						return app.fetch(request);
					},
				}),
			);
			try {
				const names = (await client.listTools()).tools.map((t) => t.name);
				expect(names).not.toContain("cv_review");
				expect(names).toContain("cv_restoreRevision");
			} finally {
				await client.close();
			}
		});

		test("keeps a reason only on an AI's change, and stores the brief", async () => {
			const { go } = await seed();
			const version = await call(
				router().cv.createVersion,
				{ name: "Briefed", itemIds: [go.id], brief: "Wants Go." },
				page,
			);
			expect(version.brief).toBe("Wants Go.");
			const byYuri = await call(
				router().cv.setVersionItems,
				{
					id: version.id,
					items: [{ id: "skill-go", weight: 3, reason: "mine" }],
				},
				page,
			);
			expect(byYuri.items[0]).toMatchObject({ reason: null, review: null });
			const briefed = await call(
				router().cv.updateVersion,
				{ id: version.id, brief: "Wants Go and Rust. Gap: Zig." },
				as("agent"),
			);
			expect(briefed.brief).toBe("Wants Go and Rust. Gap: Zig.");
			expect(briefed.revisions).toHaveLength(1);
			const cleared = await call(
				router().cv.updateVersion,
				{ id: version.id, brief: null },
				page,
			);
			expect(cleared.brief).toBeNull();
		});

		test("a version with changes waiting cannot be attached, and can after they are decided", async () => {
			const { version } = await proposal();
			const id = await newSubmission();
			const refused = await failure(
				call(
					router().submissions.attachCv,
					{ id, versionId: version.id },
					page,
				),
			);
			expect(refused.code).toBe("CONFLICT");
			expect(refused.message).toContain("3 changes wait for review");
			expect(refused.message).toContain("#cvversion/");
			await call(router().cv.review, { id: version.id, all: "accept" }, page);
			const attached = await call(
				router().submissions.attachCv,
				{ id, versionId: version.id },
				page,
			);
			expect(attached.cvRevisionId).not.toBeNull();
			expect(attached.cvText).not.toContain("Rust");
		});
	});

	describe("merging", () => {
		const page = as("page");

		/** "Main" with Go, Rust and the job, and a fork of it with one bullet reworded. */
		async function forked() {
			const { go, rust, job } = await seed();
			const main = await makeVersion("Main", [go.id, rust.id, job.id]);
			const fork = await call(
				router().cv.createVersion,
				{ name: "Tailored", fromVersionId: main.id },
				page,
			);
			await call(
				router().cv.setVersionItems,
				{
					id: fork.id,
					items: [{ id: "cut-build-time", text: "Cut it in half" }],
				},
				page,
			);
			return { main, fork };
		}

		test("brings the fork's change into the parent as a pending change, and listVersions says how far the fork is", async () => {
			const { main, fork } = await forked();
			const before = await call(router().cv.listVersions, {}, page);
			expect(before.versions.find((v) => v.id === fork.id)).toMatchObject({
				behindParent: 0,
				aheadOfParent: 1,
			});
			expect(before.versions.find((v) => v.id === main.id)).toMatchObject({
				behindParent: null,
				aheadOfParent: null,
			});
			const dry = await call(
				router().cv.merge,
				{ id: main.id, fromVersionId: fork.id, dryRun: "yes" },
				page,
			);
			expect(dry).toMatchObject({
				versionId: main.id,
				revisionNumber: null,
				dryRun: true,
				counts: { reworded: 1, added: 0, removed: 0, moved: 0 },
				entries: [
					{ slug: "cut-build-time", change: "reworded", conflict: false },
				],
			});
			const merged = await call(
				router().cv.merge,
				{ id: main.id, fromVersionId: fork.id },
				page,
			);
			expect(merged).toMatchObject({
				versionId: main.id,
				versionName: "Main",
				sourceVersionName: "Tailored",
				revisionNumber: 2,
				base: { kind: "fork", revisionNumber: 1 },
			});
			const read = await call(router().cv.getVersion, { id: main.id }, page);
			expect(read.pending).toBe(1);
			expect(read.revisions.map((r) => r.merge)).toEqual([
				null,
				{
					sourceVersionId: fork.id,
					sourceVersionName: "Tailored",
					sourceRevisionNumber: 1,
				},
			]);
			const after = await call(router().cv.listVersions, {}, page);
			expect(after.versions.find((v) => v.id === fork.id)).toMatchObject({
				behindParent: 0,
				aheadOfParent: 0,
			});
		});

		test("an AI's merge lands as pending changes written by Claude, and a version is not merged into itself", async () => {
			const { main, fork } = await forked();
			const byAi = await call(
				router().cv.merge,
				{ id: main.id, fromVersionId: fork.id },
				as("mcp"),
			);
			expect(byAi.revisionNumber).toBe(2);
			const read = await call(router().cv.getVersion, { id: main.id }, page);
			expect(read.revision).toMatchObject({ author: "claude" });
			expect(read.pending).toBe(1);
			// Changes wait in Main now: another merge is refused, and the dry run says why.
			const refused = await failure(
				call(router().cv.merge, { id: main.id, fromVersionId: fork.id }, page),
			);
			expect(refused.code).toBe("CONFLICT");
			const dry = await call(
				router().cv.merge,
				{ id: main.id, fromVersionId: fork.id, dryRun: "yes" },
				page,
			);
			expect(dry.blocked).toBe("Review the 1 change waiting in Main first.");
			const self = await failure(
				call(router().cv.merge, { id: main.id, fromVersionId: main.id }, page),
			);
			expect(self.code).toBe("BAD_REQUEST");
			const missing = await failure(
				call(router().cv.merge, { id: main.id, fromVersionId: 999 }, page),
			);
			expect(missing.code).toBe("NOT_FOUND");
		});

		test("has a route", async () => {
			const app = createApp({ ...deps(), allowedHosts: allowedHosts(4400) });
			const { main, fork } = await forked();
			const response = await app.fetch(
				new Request(`${BASE}/api/cv/versions/${main.id}/merge`, {
					method: "POST",
					headers: { ...HOST, "content-type": "application/json" },
					body: JSON.stringify({ fromVersionId: fork.id, dryRun: "yes" }),
				}),
			);
			expect(response.status).toBe(200);
			expect(
				((await response.json()) as { counts: { reworded: number } }).counts
					.reworded,
			).toBe(1);
		});
	});

	describe("archived entries", () => {
		const page = as("page");

		test("setVersionItems archives and shows an entry, listVersions counts them, and an AI's change waits", async () => {
			const { go, rust, job } = await seed();
			const version = await makeVersion("V", [go.id, rust.id, job.id]);
			const archived = await call(
				router().cv.setVersionItems,
				{ id: version.id, items: [{ id: "rust", archived: true }] },
				page,
			);
			expect(archived.items.find((i) => i.slug === "rust")).toMatchObject({
				archived: true,
				poolArchived: false,
				review: null,
			});
			const listed = await call(router().cv.listVersions, {}, page);
			expect(listed.versions[0]).toMatchObject({
				itemCount: archived.items.length - 1,
				archivedCount: 1,
			});
			const html = await call(router().cv.html, { id: version.id }, page);
			expect(html.text).not.toContain("Rust");
			const byAi = await call(
				router().cv.setVersionItems,
				{
					id: version.id,
					items: [{ id: "skill-go", archived: true, reason: "not asked for" }],
				},
				as("mcp"),
			);
			expect(byAi.items.find((i) => i.slug === "skill-go")).toMatchObject({
				archived: true,
				review: "pending",
				change: "archived",
				reason: "not asked for",
			});
			const refused = await failure(
				call(
					router().submissions.attachCv,
					{ id: await newSubmission(), versionId: version.id },
					page,
				),
			);
			expect(refused.code).toBe("CONFLICT");
		});

		test("addRestOfPool brings in every missing entry archived, for every caller", async () => {
			const { go } = await seed();
			const version = await makeVersion("V", [go.id]);
			const done = await call(
				router().cv.addRestOfPool,
				{ id: version.id },
				page,
			);
			expect(done.added).toBeGreaterThan(0);
			expect(done.version.items.filter((i) => i.archived).length).toBe(
				done.added,
			);
			expect(done.version.revision.note).toBe(
				"brought in the rest of the pool",
			);
			const again = await call(
				router().cv.addRestOfPool,
				{ id: version.id },
				as("mcp"),
			);
			expect(again.added).toBe(0);
			const missing = await failure(
				call(router().cv.addRestOfPool, { id: 999 }, page),
			);
			expect(missing.code).toBe("NOT_FOUND");
		});
	});

	describe("comparing", () => {
		const page = as("page");

		test("compare, listVersions and getVersion carry what the page needs", async () => {
			const { go, rust, job } = await seed();
			const version = await makeVersion("V", [go.id, rust.id, job.id]);
			await call(
				router().submissions.attachCv,
				{ id: await newSubmission(), versionId: version.id },
				page,
			);
			await call(
				router().cv.setVersionItems,
				{
					id: version.id,
					items: [
						{ id: "cut-build-time", text: "Cut it in half", reason: "speed" },
						{ kind: "skill", title: "Elixir", weight: 2 },
					],
				},
				as("mcp"),
			);
			const compared = await call(
				router().cv.compare,
				{ id: version.id },
				as("chat"),
			);
			expect(compared.shown.revision.number).toBe(2);
			expect(compared.other).toMatchObject({ versionName: "V" });
			expect(compared.other.revision).toMatchObject({
				number: 1,
				frozen: true,
			});
			expect(compared.counts).toMatchObject({
				added: 1,
				reworded: 1,
				removed: 0,
			});
			expect(
				compared.entries.filter((e) => e.change).map((e) => [e.slug, e.change]),
			).toEqual([
				["elixir", "added"],
				["cut-build-time", "reworded"],
			]);
			const withFirst = await call(
				router().cv.compare,
				{ id: version.id, withRevision: "1" },
				page,
			);
			expect(withFirst.counts).toEqual(compared.counts);
			const missing = await failure(
				call(router().cv.compare, { id: version.id, revision: 9 }, page),
			);
			expect(missing.code).toBe("NOT_FOUND");
			const noEarlier = await failure(
				call(router().cv.compare, { id: version.id, revision: 1 }, page),
			);
			expect(noEarlier.code).toBe("BAD_REQUEST");

			const listed = await call(router().cv.listVersions, {}, page);
			expect(listed.versions[0]).toMatchObject({
				revisionCount: 2,
				pending: 2,
				sentRevisionNumber: 1,
				poolNewer: 0,
				changes: null,
			});
			const read = await call(
				router().cv.getVersion,
				{ id: version.id, withPool: "yes" },
				page,
			);
			expect(read.revisions.map((r) => r.counts)).toEqual([
				null,
				expect.objectContaining({ added: 1, reworded: 1 }),
			]);
			expect(read.items.find((i) => i.slug === "skill-go")).toMatchObject({
				archived: false,
				usedIn: 0,
			});
			// The header line is the one pool item the version does not have.
			expect(read.pool?.map((p) => p.slug)).toEqual(["name"]);
			expect(
				(await call(router().cv.getVersion, { id: version.id }, page)).pool,
			).toBeUndefined();
		});

		test("listItems and setItems return how many versions have each item, and the pool comes with withPool", async () => {
			const { go, rust } = await seed();
			await makeVersion("A", [go.id]);
			await makeVersion("B", [go.id]);
			const listed = await call(router().cv.listItems, {}, page);
			expect(listed.items.find((i) => i.id === go.id)?.usedIn).toBe(2);
			expect(listed.items.find((i) => i.id === rust.id)?.usedIn).toBe(0);
			const [changed] = await setItems([{ id: go.id, note: "n" }]);
			expect(changed?.usedIn).toBe(2);
			const version = await makeVersion("C", [rust.id]);
			const read = await call(
				router().cv.getVersion,
				{ id: version.id, withPool: "yes" },
				page,
			);
			expect(read.pool?.find((p) => p.id === go.id)).toMatchObject({
				slug: "skill-go",
				kind: "skill",
				parent: null,
				usedIn: 2,
				archived: false,
			});
			expect(read.pool?.some((p) => p.id === rust.id)).toBe(false);
		});

		test("compare has a route and is an MCP tool", async () => {
			const app = createApp({ ...deps(), allowedHosts: allowedHosts(4400) });
			const { go } = await seed();
			const version = await makeVersion("V", [go.id]);
			await call(
				router().cv.setVersionItems,
				{ id: version.id, items: [{ id: "skill-go", weight: 2 }] },
				as("mcp"),
			);
			const response = await app.fetch(
				new Request(
					`${BASE}/api/cv/versions/${version.id}/compare?withRevision=1`,
					{
						headers: HOST,
					},
				),
			);
			expect(response.status).toBe(200);
			const body = (await response.json()) as { counts: { reworded: number } };
			expect(body.counts.reworded).toBe(1);
		});
	});

	describe("pool text", () => {
		test("setItems writes contentBy by caller, and reviewed is for a person only", async () => {
			const [mine] = await setItems([
				{ kind: "skill", title: "Mine", weight: 5 },
			]);
			expect(mine?.contentBy).toBe("yuri");
			const [theirs] = await call(
				router().cv.setItems,
				{ items: [{ kind: "skill", title: "Theirs", weight: 5 }] },
				as("mcp"),
			).then((r) => r.items);
			expect(theirs?.contentBy).toBe("claude");
			const [edited] = await call(
				router().cv.setItems,
				{ items: [{ id: "mine", weight: 7 }] },
				as("chat"),
			).then((r) => r.items);
			expect(edited?.contentBy).toBe("claude");
			for (const startedBy of ["chat", "mcp", "agent"] as const) {
				const refused = await failure(
					call(
						router().cv.setItems,
						{ items: [{ id: "theirs", reviewed: true }] },
						as(startedBy),
					),
				);
				expect(refused.code, startedBy).toBe("BAD_REQUEST");
				expect(refused.message).toContain("only Yuri marks");
			}
			const [read] = await call(
				router().cv.setItems,
				{ items: [{ id: "theirs", reviewed: true }] },
				as("page"),
			).then((r) => r.items);
			expect(read?.contentBy).toBe("yuri");
			const listed = await call(router().cv.listItems, {}, as("page"));
			expect(listed.items.map((i) => [i.slug, i.contentBy])).toEqual([
				["mine", "claude"],
				["theirs", "yuri"],
			]);
		});

		test("a version shows the pool's Claude-written text as a change after Update from pool", async () => {
			await setItems([{ kind: "skill", title: "Alpha", weight: 5 }]);
			const [alpha] = await call(router().cv.listItems, {}, cli).then(
				(r) => r.items,
			);
			const version = await makeVersion("V", [alpha?.id as number]);
			await call(
				router().cv.setItems,
				{ items: [{ id: "alpha", weight: 7 }] },
				as("mcp"),
			);
			const refreshed = await call(
				router().cv.refreshVersion,
				{ id: version.id },
				as("page"),
			);
			const entry = refreshed.version.items[0];
			expect(entry).toMatchObject({
				review: "pending",
				reason: "Claude changed this pool entry.",
				change: "reworded",
				poolContentBy: "claude",
				weight: 7,
			});
			expect(refreshed.version.pending).toBe(1);
			const withPool = await call(
				router().cv.getVersion,
				{ id: version.id, withPool: "yes" },
				as("page"),
			);
			expect(withPool.pool).toEqual([]);
		});
	});

	describe("YAML and the renders", () => {
		test("importYaml with the CV shape needs a name and makes the pool and a version", async () => {
			const noName = await failure(
				call(router().cv.importYaml, { text: CV_YAML }, cli),
			);
			expect(noName.code).toBe("BAD_REQUEST");
			expect(noName.message).toContain("name is required");

			const { poolCreated, version } = await call(
				router().cv.importYaml,
				{ text: CV_YAML, name: "Sam CV" },
				cli,
			);
			// 3 header lines, 1 summary, 2 skills, 1 experience, 2 bullets.
			expect(poolCreated).toBe(9);
			expect(version).toMatchObject({
				name: "Sam CV",
				revision: { skillsTitle: "Skills", skillsMinWeight: 2 },
			});
			const again = await call(
				router().cv.importYaml,
				{ text: CV_YAML, name: "Sam CV 2" },
				cli,
			);
			expect(again.poolCreated).toBe(0);
			expect(
				(
					await failure(
						call(
							router().cv.importYaml,
							{ text: CV_YAML, name: "Sam CV 2" },
							cli,
						),
					)
				).code,
			).toBe("CONFLICT");
		});

		test("importYaml takes summaries, highlights and notes, and a file that does not parse is a BAD_REQUEST", async () => {
			const text =
				"summaries:\n  - title: Staff\n    content: A paragraph\nprevious:\n  items:\n    - title: Dev - Acme\n      contents:\n        - text: A draft\n          note: no\n";
			const pool = await call(
				router().cv.importYaml,
				{ text, target: "pool", archived: "yes" },
				cli,
			);
			expect(pool).toEqual({
				poolCreated: 3,
				poolReused: 0,
				entriesAdded: 0,
				entriesChanged: 0,
				sectionTitlesSet: 0,
				version: null,
				revision: null,
			});
			const items = (
				await call(router().cv.listItems, { archived: "yes" }, cli)
			).items;
			expect(items.map((i) => i.kind).sort()).toEqual([
				"bullet",
				"experience",
				"summary",
			]);
			expect(items.find((i) => i.kind === "bullet")?.note).toBe("no");
			// A new version of the same file, all archived, and the file back with notes.
			const made = await call(
				router().cv.importYaml,
				{ text, name: "Notes", archived: "yes" },
				cli,
			);
			expect(made.version?.items.every((i) => i.archived)).toBe(true);
			const id = made.version?.id as number;
			const plain = (await call(router().cv.exportYaml, { id }, cli)).text;
			expect(plain).toBe("{}\n");
			await call(
				router().cv.setVersionItems,
				{
					id,
					items: made.version?.items.map((i) => ({
						id: i.id,
						archived: false,
					})) as never,
				},
				cli,
			);
			const withIds = (
				await call(router().cv.exportYaml, { id, withIds: "yes" }, cli)
			).text;
			expect(withIds).toContain("note: no");
			const error = await failure(
				call(router().cv.importYaml, { text: "title: [", name: "x" }, cli),
			);
			expect(error.code).toBe("BAD_REQUEST");
			expect(error.message).toContain("not valid YAML");
		});

		test("importYaml targets: a new version, one existing version (as the caller), or the pool; archived creates archived entries", async () => {
			const first = await call(
				router().cv.importYaml,
				{ text: CV_YAML, name: "Sam CV" },
				cli,
			);
			expect(first).toMatchObject({
				revision: 1,
				entriesAdded: 9,
				poolReused: 0,
			});
			const versionId = first.version?.id as number;
			const extra =
				"title: Platform Engineer\nproficiencies:\n  items:\n    - title: Zig\n      weight: 6\n";
			const into = await call(
				router().cv.importYaml,
				{
					text: extra,
					target: "version",
					versionId,
					fileName: "extra.yml",
					archived: "yes",
				},
				as("mcp"),
			);
			expect(into).toMatchObject({
				poolCreated: 1,
				entriesAdded: 1,
				revision: 2,
			});
			expect(into.version?.revision).toMatchObject({
				number: 2,
				author: "claude",
				note: "import of YAML (extra.yml)",
			});
			expect(into.version?.items.find((i) => i.title === "Zig")).toMatchObject({
				review: "pending",
				reason: "Imported from YAML.",
				archived: true,
			});
			const pool = await call(
				router().cv.importYaml,
				{ text: CV_YAML, target: "pool" },
				cli,
			);
			expect(pool).toMatchObject({
				poolCreated: 0,
				version: null,
				revision: null,
			});
			const noVersion = await failure(
				call(router().cv.importYaml, { text: CV_YAML, target: "version" }, cli),
			);
			expect(noVersion.code).toBe("BAD_REQUEST");
			const missing = await failure(
				call(
					router().cv.importYaml,
					{ text: CV_YAML, target: "version", versionId: 999 },
					cli,
				),
			);
			expect(missing.code).toBe("NOT_FOUND");
		});

		test("exportYaml writes the version in the site's shape, and it imports back to the same pool", async () => {
			const { version } = await call(
				router().cv.importYaml,
				{ text: CV_YAML, name: "Sam CV" },
				cli,
			);
			const { text } = await call(
				router().cv.exportYaml,
				{ id: version?.id as number },
				cli,
			);
			expect(text).toContain("title: Platform Engineer");
			expect(text).toContain("min_weight: 2");
			expect(text).toContain("period: 02/2024 to Present");
			const back = await call(
				router().cv.importYaml,
				{ text, name: "Round trip" },
				cli,
			);
			expect(back.poolCreated).toBe(0);
			expect(
				(await failure(call(router().cv.exportYaml, { id: 99 }, cli))).code,
			).toBe("NOT_FOUND");
		});

		test("html and text render the version's revision", async () => {
			const { version } = await call(
				router().cv.importYaml,
				{ text: CV_YAML, name: "Sam CV" },
				cli,
			);
			const id = version?.id as number;
			const { text: html } = await call(router().cv.html, { id }, cli);
			expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
			expect(html).toContain('<h3 class="entry-title">Staff Engineer</h3>');
			expect(html).toContain("02/2024 – Present");
			// Perl weighs 1, under the minimum of 2.
			expect(html).toContain("<p>Go</p>");
			const withTemplate = await call(
				router().cv.html,
				{ id, revision: 1, template: "site" },
				cli,
			);
			expect(withTemplate.text).toBe(html);
			const { text } = await call(router().cv.text, { id }, cli);
			expect(text).toContain("EXPERIENCE\n");
			expect(text).toContain("- Wrote lamp-ctl");
			expect(
				(await failure(call(router().cv.html, { id, revision: 5 }, cli))).code,
			).toBe("NOT_FOUND");
			expect(
				(await failure(call(router().cv.text, { id: 99 }, cli))).code,
			).toBe("NOT_FOUND");
		});
	});

	describe("through MCP", () => {
		test("every CV operation is a tool, the deletes are destructive, and an agent can tailor a version", async () => {
			const app = createApp({ ...deps(), allowedHosts: allowedHosts(4400) });
			const client = new Client({ name: "cv-test", version: "0.0.0" });
			await client.connect(
				new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
					fetch: (input, init) => {
						const request = new Request(String(input), init);
						request.headers.set("host", HOST.host);
						return app.fetch(request);
					},
				}),
			);
			try {
				const { go } = await seed();
				const base = await makeVersion("General", [go.id]);
				const copy = await client.callTool({
					name: "cv_createVersion",
					arguments: { name: "Tailored", fromVersionId: base.id },
				});
				expect(copy.isError).toBeUndefined();
				const created = copy.structuredContent as CvVersion;
				expect(created.name).toBe("Tailored");
				const edited = await client.callTool({
					name: "cv_setVersionItems",
					arguments: {
						id: created.id,
						items: [{ id: created.items[0]?.id, title: "Go, Golang" }],
					},
				});
				expect((edited.structuredContent as CvVersion).items[0]).toMatchObject({
					title: "Go, Golang",
					overridden: ["title"],
				});

				const { tools } = await client.listTools();
				const names = tools.map((t) => t.name);
				for (const name of [
					"cv_listItems",
					"cv_setItems",
					"cv_deleteItem",
					"cv_listVersions",
					"cv_getVersion",
					"cv_createVersion",
					"cv_updateVersion",
					"cv_deleteVersion",
					"cv_setVersionItems",
					"cv_removeVersionItem",
					"cv_refreshVersion",
					"cv_restoreRevision",
					"cv_merge",
					"cv_addRestOfPool",
					"cv_compare",
					"cv_exportYaml",
					"cv_importYaml",
					"cv_html",
					"cv_text",
					"submissions_attachCv",
				]) {
					expect(names, name).toContain(name);
				}
				const hint = (name: string) =>
					tools.find((t) => t.name === name)?.annotations;
				for (const name of [
					"cv_deleteItem",
					"cv_deleteVersion",
					"cv_removeVersionItem",
				]) {
					expect(hint(name)?.destructiveHint, name).toBe(true);
				}
				expect(hint("cv_setItems")).not.toHaveProperty("destructiveHint");
				expect(hint("cv_getVersion")?.readOnlyHint).toBe(true);
				expect(hint("submissions_attachCv")?.readOnlyHint).toBe(false);
			} finally {
				await client.close();
			}
		});
	});
});
