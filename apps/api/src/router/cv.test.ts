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
					revisionNumber: 1,
					frozen: false,
					itemCount: 4,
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

	describe("YAML and the renders", () => {
		test("importYaml with the CV shape needs a name and makes the pool and a version", async () => {
			const noName = await failure(
				call(router().cv.importYaml, { text: CV_YAML }, cli),
			);
			expect(noName.code).toBe("BAD_REQUEST");
			expect(noName.message).toContain("name is required");

			const { itemsAdded, version } = await call(
				router().cv.importYaml,
				{ text: CV_YAML, name: "Sam CV" },
				cli,
			);
			// 3 header lines, 1 summary, 2 skills, 1 experience, 2 bullets.
			expect(itemsAdded).toBe(9);
			expect(version).toMatchObject({
				name: "Sam CV",
				revision: { skillsTitle: "Skills", skillsMinWeight: 2 },
			});
			const again = await call(
				router().cv.importYaml,
				{ text: CV_YAML, name: "Sam CV 2" },
				cli,
			);
			expect(again.itemsAdded).toBe(0);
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

		test("importYaml with the archive shape only adds to the pool; a file that does not parse is a BAD_REQUEST", async () => {
			const archive = await call(
				router().cv.importYaml,
				{
					text: "summaries:\n  - title: Staff\n    content: A paragraph\ndeclined_drafts:\n  - why: no\n    content: A draft\n",
				},
				cli,
			);
			expect(archive).toEqual({ itemsAdded: 3, version: null });
			expect(
				(await call(router().cv.listItems, {}, cli)).items.map((i) => i.kind),
			).toEqual(["summary"]);
			const error = await failure(
				call(router().cv.importYaml, { text: "title: [", name: "x" }, cli),
			);
			expect(error.code).toBe("BAD_REQUEST");
			expect(error.message).toContain("not valid YAML");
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
			expect(back.itemsAdded).toBe(0);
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
