// The CV operations against a real Postgres named by TEST_DATABASE_URL (see
// test-db.ts). Without the variable, these tests are skipped. The rules of the
// model are tested in packages/cv; these tests are about the API layer: the
// schemas, the errors, who writes (the caller) and what each surface offers.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CvItem, StartedBy } from "@exporter/contract";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { call, ORPCError } from "@orpc/server";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createApp } from "../app.ts";
import { chatTools } from "../chat.ts";
import { allowedHosts } from "../origin.ts";
import {
	createTestDatabase,
	TEST_DATABASE_URL,
	type TestDatabase,
} from "../test-db.ts";
import { testDeps } from "../test-deps.ts";
import { createRouter, listImplemented, type RouterDeps } from "./index.ts";

if (!TEST_DATABASE_URL) {
	process.stderr.write(
		"cv.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const BASE = "http://localhost:4400";
const pong = async () => ({ reply: "pong" as const, worker: "test" });

const as = (startedBy: StartedBy) => ({ context: { startedBy } });
const cli = as("cli");
const mcp = as("mcp");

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
const CV_YAML = `name: Sam Rivers
title: Platform Engineer
phone: "+1 555 0100"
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

	function deps(): RouterDeps {
		return testDeps(pong, { db, now: () => clock });
	}
	const router = () => createRouter(deps());

	/** A library: a name, two skills, a job with two bullets. */
	async function seed() {
		const r = router();
		const [name, go, rust, job] = (
			await call(
				r.cv.setItems,
				{
					items: [
						{ kind: "header", title: "name", text: "Sam Rivers" },
						{ kind: "skill", title: "Go", weight: 9 },
						{ kind: "skill", title: "Rust", weight: 4 },
						{
							kind: "experience",
							title: "Engineer - Acme",
							text: "Makes anvils.",
							period: "01/2020 to Present",
						},
					],
				},
				cli,
			)
		).items as [CvItem, CvItem, CvItem, CvItem];
		const [b1, b2] = (
			await call(
				r.cv.setItems,
				{
					items: [
						{ kind: "bullet", parentId: job.id, text: "Cut build time" },
						{ kind: "bullet", parentId: job.id, text: "Ran on-call" },
					],
				},
				cli,
			)
		).items as [CvItem, CvItem];
		return { name, go, rust, job, b1, b2 };
	}

	const makeVersion = (name: string, itemIds: (number | string)[], more = {}) =>
		call(router().cv.createVersion, { name, itemIds, ...more }, cli);

	describe("the library", () => {
		test("lists items with usedIn and notInVersionId, and sets and deletes them", async () => {
			const { go, rust, job } = await seed();
			const cv = await makeVersion("General", [go.id]);
			const listed = await call(router().cv.listItems, {}, cli);
			const byId = new Map(listed.items.map((i) => [i.id, i]));
			expect(byId.get(go.id)?.usedIn).toEqual([{ id: cv.id, name: "General" }]);
			expect(byId.get(rust.id)?.usedIn).toEqual([]);
			expect(byId.get(go.id)).toMatchObject({
				slug: "skill-go",
				contentBy: "user",
			});

			const rest = await call(
				router().cv.listItems,
				{ notInVersionId: cv.id, kind: "skill" },
				cli,
			);
			expect(rest.items.map((i) => i.id)).toEqual([rust.id]);

			const [renamed] = (
				await call(
					router().cv.setItems,
					{ items: [{ id: rust.id, note: "weak" }] },
					cli,
				)
			).items;
			expect(renamed?.note).toBe("weak");

			// Picked: refused, naming the CV. Unpicked: deleted.
			const refused = await failure(
				call(router().cv.deleteItem, { id: go.id }, cli),
			);
			expect(refused.code).toBe("CONFLICT");
			expect(refused.message).toContain("General");
			await call(router().cv.setPicks, { id: cv.id, remove: [go.id] }, cli);
			await call(router().cv.deleteItem, { id: go.id }, cli);
			const missing = await failure(
				call(router().cv.deleteItem, { id: go.id }, cli),
			);
			expect(missing.code).toBe("NOT_FOUND");
			await call(router().cv.deleteItem, { id: job.slug }, cli);
		});

		test("setItems refuses unknown keys and bad input", async () => {
			const unknown = await failure(
				call(
					router().cv.setItems,
					{
						items: [{ kind: "skill", title: "Go", weight: 5, archived: true }],
					} as never,
					cli,
				),
			);
			expect(unknown.code).toBe("BAD_REQUEST");
			const noWeight = await failure(
				call(
					router().cv.setItems,
					{ items: [{ kind: "skill", title: "Go" }] },
					cli,
				),
			);
			expect(noWeight.code).toBe("BAD_REQUEST");
			const noItem = await failure(
				call(router().cv.setItems, { items: [{ id: "nope", note: "x" }] }, cli),
			);
			expect(noItem.code).toBe("NOT_FOUND");
		});

		test("duplicateItem copies above the original, with and without picking it in a CV", async () => {
			const { go, rust } = await seed();
			const cv = await makeVersion("General", [go.id, rust.id]);
			const plain = await call(router().cv.duplicateItem, { id: go.id }, cli);
			expect(plain.version).toBeNull();
			expect(plain.item).toMatchObject({
				slug: "skill-go-v2",
				title: "Go",
				weight: 9,
				contentBy: "user",
			});
			expect(
				(await call(router().cv.getVersion, { id: cv.id }, cli)).items.length,
			).toBe(2);
			const listed = (await call(router().cv.listItems, { kind: "skill" }, cli))
				.items;
			expect(listed.map((i) => i.slug)).toEqual([
				"skill-go-v2",
				"skill-go",
				"rust",
			]);

			const picked = await call(
				router().cv.duplicateItem,
				{ id: "skill-go", inVersionId: cv.id },
				cli,
			);
			expect(picked.item.slug).toBe("skill-go-v3");
			expect(picked.version?.items.map((i) => [i.slug, i.pending])).toEqual([
				["skill-go-v3", null],
				["skill-go", null],
				["rust", null],
			]);

			const none = await failure(
				call(router().cv.duplicateItem, { id: "nope" }, cli),
			);
			expect(none.code).toBe("NOT_FOUND");
		});
	});

	describe("CVs", () => {
		test("create, fork, update, list, get and delete", async () => {
			const { go, rust } = await seed();
			const base = await makeVersion("General", [go.id, rust.id], {
				brief: "Wants Go.",
			});
			expect(base).toMatchObject({
				name: "General",
				template: "site",
				needsApproval: false,
				pending: 0,
				snapshot: null,
				createdBy: "user",
			});
			expect(base.items.map((i) => i.slug)).toEqual(["skill-go", "rust"]);

			const fork = await call(
				router().cv.createVersion,
				{ name: "Tailored", fromVersionId: base.id },
				cli,
			);
			expect(fork.fromVersionId).toBe(base.id);
			expect(fork.fromVersionName).toBe("General");
			expect(fork.items.map((i) => i.slug)).toEqual(["skill-go", "rust"]);

			const clash = await failure(
				call(router().cv.createVersion, { name: "General" }, cli),
			);
			expect(clash.code).toBe("CONFLICT");
			const both = await failure(
				call(
					router().cv.createVersion,
					{ name: "Both", fromVersionId: base.id, itemIds: [go.id] },
					cli,
				),
			);
			expect(both.code).toBe("BAD_REQUEST");
			const noSubmission = await failure(
				call(
					router().cv.createVersion,
					{ name: "Linked", submissionId: 9999 },
					cli,
				),
			);
			expect(noSubmission.code).toBe("NOT_FOUND");

			clock = new Date("2026-11-22T13:00:00Z");
			const updated = await call(
				router().cv.updateVersion,
				{
					id: fork.id,
					name: "Tailored 2",
					template: "classic",
					skillsMinWeight: 5,
				},
				cli,
			);
			expect(updated).toMatchObject({
				name: "Tailored 2",
				template: "classic",
				skillsMinWeight: 5,
				needsApproval: false,
			});
			const badWeight = await failure(
				call(
					router().cv.updateVersion,
					{ id: fork.id, skillsMinWeight: 11 },
					cli,
				),
			);
			expect(badWeight.code).toBe("BAD_REQUEST");
			const none = await failure(
				call(router().cv.updateVersion, { id: 9999, name: "x" }, cli),
			);
			expect(none.code).toBe("NOT_FOUND");

			const { versions } = await call(router().cv.listVersions, {}, cli);
			expect(versions.map((v) => v.name)).toEqual(["General", "Tailored 2"]);
			expect(versions[1]).toMatchObject({
				id: fork.id,
				fromVersionId: base.id,
				fromVersionName: "General",
				createdBy: "user",
				submissionId: null,
				template: "classic",
				needsApproval: false,
				pending: 0,
				itemCount: 2,
				sentAt: null,
				updatedAt: "2026-11-22T13:00:00.000Z",
			});

			const got = await call(router().cv.getVersion, { id: base.id }, cli);
			expect(got.brief).toBe("Wants Go.");
			expect(got.items[0]).toMatchObject({
				slug: "skill-go",
				usedIn: [
					{ id: base.id, name: "General" },
					{ id: fork.id, name: "Tailored 2" },
				],
				pending: null,
				contentBy: "user",
			});

			await call(router().cv.deleteVersion, { id: fork.id }, cli);
			const gone = await failure(
				call(router().cv.getVersion, { id: fork.id }, cli),
			);
			expect(gone.code).toBe("NOT_FOUND");
			const snapshotMissing = await failure(
				call(router().cv.getVersion, { id: base.id, snapshot: 3 }, cli),
			);
			expect(snapshotMissing.code).toBe("NOT_FOUND");
		});

		test("setPicks adds, removes and orders, with parents and bullets", async () => {
			const { go, rust, job, b1, b2 } = await seed();
			const cv = await makeVersion("General", []);
			const r = router();
			// A bullet brings its experience; the experience alone has no bullets.
			let version = await call(
				r.cv.setPicks,
				{ id: cv.id, add: [{ item: b2.id }, { item: "skill-go" }] },
				cli,
			);
			expect(version.items.map((i) => i.slug)).toEqual([
				"skill-go",
				job.slug,
				b2.slug,
			]);
			version = await call(
				r.cv.setPicks,
				{
					id: cv.id,
					add: [{ item: rust.id, after: null }, { item: b1.id }],
					order: [go.id, rust.id],
				},
				cli,
			);
			expect(version.items.map((i) => i.slug)).toEqual([
				"skill-go",
				"rust",
				job.slug,
				b1.slug,
				b2.slug,
			]);
			version = await call(r.cv.setPicks, { id: cv.id, remove: [job.id] }, cli);
			expect(version.items.map((i) => i.slug)).toEqual(["skill-go", "rust"]);
			version = await call(
				r.cv.setPicks,
				{ id: cv.id, add: [{ item: job.id, withBullets: "yes" }] },
				cli,
			);
			expect(version.items.map((i) => i.slug)).toEqual([
				"skill-go",
				"rust",
				job.slug,
				b1.slug,
				b2.slug,
			]);

			const unknown = await failure(
				call(r.cv.setPicks, { id: cv.id, add: [{ item: "nope" }] }, cli),
			);
			expect(unknown.code).toBe("NOT_FOUND");
			const noCv = await failure(
				call(r.cv.setPicks, { id: 9999, add: [{ item: go.id }] }, cli),
			);
			expect(noCv.code).toBe("NOT_FOUND");
			const strict = await failure(
				call(
					r.cv.setPicks,
					{ id: cv.id, add: [{ item: go.id, archived: true }] } as never,
					cli,
				),
			);
			expect(strict.code).toBe("BAD_REQUEST");
		});
	});

	describe("who writes", () => {
		test("the page and the CLI are the user; chat, MCP and agents are Claude", async () => {
			const { go, rust } = await seed();
			for (const [startedBy, author] of [
				["page", "user"],
				["cli", "user"],
				["chat", "claude"],
				["mcp", "claude"],
				["agent", "claude"],
			] as const) {
				const created = await call(
					router().cv.createVersion,
					{ name: `By ${startedBy}`, itemIds: [go.id] },
					as(startedBy),
				);
				expect(created.createdBy, startedBy).toBe(author);
				expect(created.needsApproval, startedBy).toBe(author === "claude");
				expect(created.items[0]?.pending, startedBy).toBe(
					author === "claude" ? "added" : null,
				);
			}
			const item = await call(
				router().cv.setItems,
				{ items: [{ kind: "skill", title: "Zig", weight: 3 }] },
				mcp,
			);
			expect(item.items[0]?.contentBy).toBe("claude");
			const refused = await failure(
				call(
					router().cv.setItems,
					{ items: [{ id: rust.id, text: "x", title: "Rust 2" }] },
					mcp,
				),
			);
			expect(refused.code).toBe("BAD_REQUEST");
			expect(refused.message).toContain("cv.duplicateItem");
			const reviewed = await failure(
				call(
					router().cv.setItems,
					{ items: [{ id: "zig", reviewed: true }] },
					mcp,
				),
			);
			expect(reviewed.code).toBe("BAD_REQUEST");
			const read = await call(
				router().cv.setItems,
				{ items: [{ id: "zig", reviewed: true }] },
				cli,
			);
			expect(read.items[0]?.contentBy).toBe("user");
		});

		test("Claude's picks are marked with a reason, and the user settles them with cv.review", async () => {
			const { go, rust } = await seed();
			const cv = await makeVersion("General", [go.id, rust.id]);
			const proposed = await call(
				router().cv.setPicks,
				{ id: cv.id, remove: [rust.id], reason: "No Rust asked" },
				mcp,
			);
			expect(proposed.needsApproval).toBe(true);
			expect(proposed.pending).toBe(1);
			expect(proposed.items.find((i) => i.slug === "rust")).toMatchObject({
				pending: "removed",
				reason: "No Rust asked",
			});
			// Rendered as if accepted: Rust is out.
			const html = await call(router().cv.html, { id: cv.id }, cli);
			expect(html.text).toContain("Go");
			expect(html.text).not.toContain("Rust");

			const copied = await call(
				router().cv.duplicateItem,
				{ id: go.id, inVersionId: cv.id, reason: "Wording" },
				mcp,
			);
			expect(copied.item.contentBy).toBe("claude");
			expect(copied.version?.items.map((i) => [i.slug, i.pending])).toEqual([
				["skill-go-v2", "added"],
				["skill-go", null],
				["rust", "removed"],
			]);
			// Claude rewords its own copy, never the user's item.
			const reworded = await call(
				router().cv.setItems,
				{ items: [{ id: "skill-go-v2", title: "Golang" }] },
				mcp,
			);
			expect(reworded.items[0]).toMatchObject({
				title: "Golang",
				contentBy: "claude",
			});
			const refused = await failure(
				call(
					router().cv.setItems,
					{ items: [{ id: "skill-go", title: "Golang" }] },
					mcp,
				),
			);
			expect(refused.code).toBe("BAD_REQUEST");
			expect(refused.message).toContain("cv.duplicateItem");

			for (const input of [
				{ id: cv.id },
				{ id: cv.id, decisions: [], all: "accept" },
				{ id: cv.id, decisions: [{ item: "skill-go", decision: "maybe" }] },
			]) {
				const error = await failure(
					call(router().cv.review, input as never, cli),
				);
				expect(error.code).toBe("BAD_REQUEST");
			}
			const half = await call(
				router().cv.review,
				{ id: cv.id, decisions: [{ item: "rust", decision: "reject" }] },
				cli,
			);
			expect(half.needsApproval).toBe(true);
			expect(half.items.find((i) => i.slug === "rust")?.pending).toBeNull();
			const all = await call(
				router().cv.review,
				{ id: cv.id, all: "accept" },
				cli,
			);
			expect(all.needsApproval).toBe(false);
			expect(all.items.map((i) => i.slug)).toEqual([
				"skill-go-v2",
				"skill-go",
				"rust",
			]);
			const nothing = await failure(
				call(
					router().cv.review,
					{ id: cv.id, decisions: [{ item: "rust", decision: "accept" }] },
					cli,
				),
			);
			expect(nothing.code).toBe("BAD_REQUEST");
		});
	});

	describe("attaching a CV", () => {
		async function submission(title = "Engineer") {
			return call(
				router().submissions.create,
				{ title, companyName: `${title} Inc` },
				cli,
			);
		}

		test("writes a snapshot, which stays exact after edits, deletes and the CV's own deletion", async () => {
			const { name, go, rust } = await seed();
			const cv = await makeVersion("General", [name.id, go.id, rust.id]);
			const sub = await submission();
			const attached = await call(
				router().submissions.attachCv,
				{ id: sub.id, versionId: cv.id },
				cli,
			);
			expect(attached.cvVersionName).toBe("General");
			expect(attached.cvVersionId).toBe(cv.id);
			expect(attached.cvRevisionId).not.toBeNull();
			const sent = attached.cvText as string;
			expect(sent).toContain("Sam Rivers");
			expect(sent).toContain("Go, Rust");
			const first = attached.cvRevisionId as number;

			// Edit an item, unpick and delete another.
			await call(
				router().cv.setItems,
				{ items: [{ id: go.id, title: "Golang" }] },
				cli,
			);
			await call(router().cv.setPicks, { id: cv.id, remove: [rust.id] }, cli);
			await call(router().cv.deleteItem, { id: rust.id }, cli);

			const snapshot = await call(
				router().cv.getVersion,
				{ id: cv.id, snapshot: 1 },
				cli,
			);
			expect(snapshot.snapshot).toMatchObject({ id: first, number: 1 });
			expect(snapshot.items.map((i) => i.text ?? i.title)).toEqual([
				"Sam Rivers",
				"Go",
				"Rust",
			]);
			const live = await call(router().cv.text, { id: cv.id }, cli);
			expect(live.text).toContain("Golang");
			expect(live.text).not.toContain("Rust");
			const old = await call(router().cv.text, { snapshotId: first }, cli);
			expect(old.text).toBe(sent);

			const again = await call(
				router().submissions.attachCv,
				{ id: (await submission("Second")).id, versionId: cv.id },
				cli,
			);
			expect(again.cvRevisionId).not.toBe(first);
			expect(again.cvText).toContain("Golang");
			const { versions } = await call(router().cv.listVersions, {}, cli);
			expect(versions[0]?.sentAt).toBe("2026-11-22T12:00:00.000Z");

			// The CV goes: the snapshot and the submission stay.
			await call(router().cv.deleteVersion, { id: cv.id }, cli);
			const html = await call(router().cv.html, { snapshotId: first }, cli);
			expect(html.text).toContain("Go");
			expect(html.text).toContain("Rust");
			const kept = await call(router().submissions.get, { id: sub.id }, cli);
			expect(kept.cvText).toBe(sent);
			expect(kept.cvRevisionId).toBe(first);
			expect(kept.cvVersionId).toBeNull();
		});

		test("attaches a CV that needs approval for any caller, detaches, and reports missing ones (S67)", async () => {
			const { go } = await seed();
			const cv = await call(
				router().cv.createVersion,
				{ name: "By Claude", itemIds: [go.id] },
				mcp,
			);
			const sub = await submission();
			const attached = await call(
				router().submissions.attachCv,
				{ id: sub.id, versionId: cv.id },
				mcp,
			);
			expect(attached.cvRevisionId).not.toBeNull();
			expect(attached.cvText).toContain("Go");
			// The approval stays for the user's review.
			const { versions } = await call(router().cv.listVersions, {}, cli);
			expect(versions.find((v) => v.id === cv.id)?.needsApproval).toBe(true);
			const detached = await call(
				router().submissions.attachCv,
				{ id: sub.id, versionId: null },
				cli,
			);
			expect(detached.cvRevisionId).toBeNull();
			expect(detached.cvText).toBe(attached.cvText);
			const noCv = await failure(
				call(
					router().submissions.attachCv,
					{ id: sub.id, versionId: 9999 },
					cli,
				),
			);
			expect(noCv.code).toBe("NOT_FOUND");
			const noSub = await failure(
				call(
					router().submissions.attachCv,
					{ id: 9999, versionId: cv.id },
					cli,
				),
			);
			expect(noSub.code).toBe("NOT_FOUND");
		});
	});

	describe("YAML and the renders", () => {
		test("imports into a new CV, into a CV and into the library, by the user and by Claude", async () => {
			const r = router();
			const made = await call(
				r.cv.importYaml,
				{ text: CV_YAML, name: "Imported" },
				cli,
			);
			expect(made).toMatchObject({
				itemsCreated: 10,
				itemsReused: 0,
				picksAdded: 10,
				sectionTitlesSet: 3,
			});
			expect(made.version?.name).toBe("Imported");
			expect(made.version?.needsApproval).toBe(false);
			expect(made.version?.skillsMinWeight).toBe(2);

			// The same file again, into the CV: nothing to add.
			const same = await call(
				r.cv.importYaml,
				{ text: CV_YAML, target: "version", versionId: made.version?.id },
				cli,
			);
			expect(same).toMatchObject({ itemsCreated: 0, picksAdded: 0 });

			// A file with other text for an id: that piece is a conflict and is skipped.
			const exported = await call(
				r.cv.exportYaml,
				{ id: made.version?.id as number, withIds: "yes" },
				cli,
			);
			const changed = exported.text.replace(
				"Builds platforms.",
				"Builds fast platforms.",
			);
			const clash = await call(
				r.cv.importYaml,
				{ text: changed, target: "version", versionId: made.version?.id },
				mcp,
			);
			expect(clash).toMatchObject({ itemsCreated: 0, picksAdded: 0 });
			expect(clash.conflicts.map((c) => c.id)).toEqual(["builds-platforms"]);
			expect(clash.version?.needsApproval).toBe(false);

			const lib = await call(
				r.cv.importYaml,
				{ text: CV_YAML.replace("Go\n", "Zig\n"), target: "library" },
				mcp,
			);
			expect(lib).toMatchObject({
				itemsCreated: 1,
				picksAdded: 0,
				version: null,
			});
			const zig = (
				await call(r.cv.listItems, { kind: "skill" }, cli)
			).items.find((i) => i.title === "Zig");
			expect(zig?.contentBy).toBe("claude");

			const noName = await failure(
				call(r.cv.importYaml, { text: CV_YAML }, cli),
			);
			expect(noName.code).toBe("BAD_REQUEST");
			const noTarget = await failure(
				call(r.cv.importYaml, { text: CV_YAML, target: "version" }, cli),
			);
			expect(noTarget.code).toBe("BAD_REQUEST");
			const bad = await failure(
				call(r.cv.importYaml, { text: "a: [", name: "Bad" }, cli),
			);
			expect(bad.code).toBe("BAD_REQUEST");
			const unknownTarget = await failure(
				call(r.cv.importYaml, { text: CV_YAML, target: "pool" } as never, cli),
			);
			expect(unknownTarget.code).toBe("BAD_REQUEST");
		});

		test("tags: set by either caller, listed, filtered, and written to YAML with ids", async () => {
			const r = router();
			const { go, rust, job, b1 } = await seed();
			// The user tags a bullet and a skill; Claude (MCP) tags an existing item, which is not content.
			await call(
				r.cv.setItems,
				{
					items: [
						{ id: b1.id, tags: [" Leadership ", "SRE team"] },
						{ id: go.id, tags: ["lang"] },
					],
				},
				cli,
			);
			const byClaude = await call(
				r.cv.setItems,
				{ items: [{ id: rust.id, tags: ["lang"] }] },
				mcp,
			);
			expect(byClaude.items[0]).toMatchObject({
				tags: ["lang"],
				contentBy: "user",
			});
			const bad = await failure(
				call(r.cv.setItems, { items: [{ id: go.id, tags: ["no_good"] }] }, cli),
			);
			expect(bad.code).toBe("BAD_REQUEST");
			expect(bad.message).toContain('"no_good" is not a valid tag');
			// A tag that looks like a version is an ordinary tag.
			await call(
				r.cv.setItems,
				{ items: [{ id: go.id, tags: ["lang", "v2"] }] },
				cli,
			);
			const { item: copy } = await call(r.cv.duplicateItem, { id: go.id }, cli);
			expect(copy).toMatchObject({ tags: ["lang", "v2"] });
			const v2 = copy;

			const listed = await call(r.cv.listItems, { tag: "lang" }, cli);
			expect(listed.items.map((i) => i.id).sort((a, b) => a - b)).toEqual(
				[go.id, rust.id, v2.id].sort((a, b) => a - b),
			);
			expect(
				(await call(r.cv.listItems, { tag: "v2" }, cli)).items.map((i) => i.id),
			).toEqual([v2.id, go.id]);
			expect(await call(r.cv.listTags, {}, cli)).toEqual({
				tags: [
					{ tag: "lang", count: 3 },
					{ tag: "v2", count: 2 },
					{ tag: "leadership", count: 1 },
					{ tag: "sre-team", count: 1 },
				],
			});

			// The CV shows the tags, also on the other wordings.
			const cv = await makeVersion("Tagged", [go.id, job.id, b1.id]);
			const shown = await call(r.cv.getVersion, { id: cv.id }, cli);
			const goItem = shown.items.find((i) => i.id === go.id);
			expect(goItem).toMatchObject({ tags: ["lang", "v2"] });
			expect(shown.items.find((i) => i.id === b1.id)?.tags).toEqual([
				"leadership",
				"sre-team",
			]);

			// YAML: only with ids, and it reads back.
			const plain = await call(r.cv.exportYaml, { id: cv.id }, cli);
			const withIds = await call(
				r.cv.exportYaml,
				{ id: cv.id, withIds: "yes" },
				cli,
			);
			expect(plain.text).not.toContain("tags");
			expect(withIds.text).toContain("- leadership");
			const back = await call(
				r.cv.importYaml,
				{ text: withIds.text, name: "Back" },
				cli,
			);
			expect(back.itemsCreated).toBe(0);
		});

		test("exports the same content with and without ids, and renders in both templates", async () => {
			const r = router();
			const { version } = await call(
				r.cv.importYaml,
				{ text: CV_YAML, name: "Imported" },
				cli,
			);
			const id = version?.id as number;
			const plain = await call(r.cv.exportYaml, { id }, cli);
			const withIds = await call(r.cv.exportYaml, { id, withIds: "yes" }, cli);
			expect(withIds.text).toContain("id:");
			expect(plain.text).not.toContain("id:");
			expect(plain.text).toContain("phone: +1 555 0100");
			// Re-importing the plain file as a new CV exports the same content.
			const again = await call(
				r.cv.importYaml,
				{ text: plain.text, name: "Again" },
				cli,
			);
			const second = await call(
				r.cv.exportYaml,
				{ id: again.version?.id as number },
				cli,
			);
			expect(second.text).toBe(plain.text);

			const site = await call(r.cv.html, { id }, cli);
			const classic = await call(r.cv.html, { id, template: "classic" }, cli);
			expect(site.text).toContain("<!DOCTYPE html>");
			expect(classic.text).toContain("<!DOCTYPE html>");
			expect(classic.text).not.toBe(site.text);
			expect(classic.text).toContain("Sam Rivers");
			await call(r.cv.updateVersion, { id, template: "classic" }, cli);
			const byDefault = await call(r.cv.html, { id }, cli);
			expect(byDefault.text).toBe(classic.text);

			const text = await call(r.cv.text, { id }, cli);
			expect(text.text).toContain("Sam Rivers");
			expect(text.text).toContain("+1 555 0100");
			expect(text.text).not.toContain("Perl");

			for (const op of ["html", "text"] as const) {
				const neither = await failure(
					call(r[op === "html" ? "cv" : "cv"][op], {} as never, cli),
				);
				expect(neither.code, op).toBe("BAD_REQUEST");
				const both = await failure(
					call(r.cv[op], { id, snapshotId: 1 } as never, cli),
				);
				expect(both.code, op).toBe("BAD_REQUEST");
			}
			const gone = await failure(call(r.cv.html, { id: 9999 }, cli));
			expect(gone.code).toBe("NOT_FOUND");
			const noSnapshot = await failure(
				call(r.cv.text, { snapshotId: 9999 }, cli),
			);
			expect(noSnapshot.code).toBe("NOT_FOUND");
		});
	});

	describe("through MCP", () => {
		async function connect() {
			const app = createApp({ ...deps(), allowedHosts: allowedHosts(4400) });
			const client = new Client({ name: "cv-test", version: "0.0.0" });
			await client.connect(
				new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
					fetch: (input, init) => {
						const request = new Request(String(input), init);
						request.headers.set("host", "localhost:4400");
						return app.fetch(request);
					},
				}),
			);
			return client;
		}

		test("the new operations are tools, review and the removed ones are not, and an agent can tailor a CV", async () => {
			const client = await connect();
			try {
				const { go } = await seed();
				const base = await makeVersion("General", [go.id]);
				const forked = await client.callTool({
					name: "cv_createVersion",
					arguments: { name: "Tailored", fromVersionId: base.id },
				});
				expect(forked.isError).toBeUndefined();
				const fork = forked.structuredContent as { id: number };
				const picked = await client.callTool({
					name: "cv_setPicks",
					arguments: { id: fork.id, remove: ["skill-go"], reason: "Not asked" },
				});
				expect(picked.structuredContent).toMatchObject({
					needsApproval: true,
					pending: 1,
				});
				const refused = await client.callTool({
					name: "cv_setItems",
					arguments: { items: [{ id: "skill-go", title: "Golang" }] },
				});
				expect(refused.isError).toBe(true);

				const { tools } = await client.listTools();
				const names = tools.map((t) => t.name);
				for (const name of [
					"cv_listItems",
					"cv_listTags",
					"cv_setItems",
					"cv_duplicateItem",
					"cv_deleteItem",
					"cv_listVersions",
					"cv_getVersion",
					"cv_createVersion",
					"cv_updateVersion",
					"cv_deleteVersion",
					"cv_setPicks",
					"cv_exportYaml",
					"cv_importYaml",
					"cv_html",
					"cv_text",
					"submissions_attachCv",
				]) {
					expect(names, name).toContain(name);
				}
				for (const name of [
					"cv_review",
					"cv_setVersionItems",
					"cv_removeVersionItem",
					"cv_refreshVersion",
					"cv_restoreRevision",
					"cv_compare",
					"cv_merge",
					"cv_addRestOfPool",
				]) {
					expect(names, name).not.toContain(name);
				}
				const hint = (name: string) =>
					tools.find((t) => t.name === name)?.annotations;
				for (const name of ["cv_deleteItem", "cv_deleteVersion"]) {
					expect(hint(name)?.destructiveHint, name).toBe(true);
				}
				expect(hint("cv_getVersion")?.readOnlyHint).toBe(true);
				expect(hint("cv_setPicks")).not.toHaveProperty("destructiveHint");
			} finally {
				await client.close();
			}
		});

		test("cv.review is for the user only: chat, MCP and agents are refused", async () => {
			const { go } = await seed();
			const cv = await makeVersion("General", [go.id]);
			for (const startedBy of ["chat", "mcp", "agent"] as const) {
				const error = await failure(
					call(router().cv.review, { id: cv.id, all: "accept" }, as(startedBy)),
				);
				expect(error.code, startedBy).toBe("FORBIDDEN");
			}
			const page = await call(
				router().cv.review,
				{ id: cv.id, all: "accept" },
				as("page"),
			);
			expect(page.needsApproval).toBe(false);
		});

		test("cv.exportToFile saves the path on the CV, writes the file, and a fork does not take the path", async () => {
			const { go } = await seed();
			const cv = await makeVersion("Site", [go.id]);
			const folder = await mkdtemp(join(tmpdir(), "api-cv-file-"));
			try {
				const path = join(folder, "cv.yml");
				expect(
					await call(router().cv.exportToFile, { id: cv.id, path }, cli),
				).toEqual({ path, changed: true });
				expect(await readFile(path, "utf8")).toContain("Go");
				const saved = await call(router().cv.getVersion, { id: cv.id }, cli);
				expect(saved.exportPath).toBe(path);
				expect(
					await call(router().cv.exportToFile, { id: cv.id }, as("page")),
				).toEqual({ path, changed: false });
				const fork = await call(
					router().cv.createVersion,
					{ name: "For a job", fromVersionId: cv.id },
					cli,
				);
				expect(fork.exportPath).toBeNull();
				const none = await failure(
					call(router().cv.exportToFile, { id: fork.id }, cli),
				);
				expect(none.code).toBe("BAD_REQUEST");
				// write no: saves a good path and writes nothing; a bad one is
				// refused and not saved.
				const other = join(folder, "other.yml");
				expect(
					await call(
						router().cv.exportToFile,
						{ id: fork.id, path: other, write: "no" },
						cli,
					),
				).toEqual({ path: other, changed: false });
				expect(await readdir(folder)).toEqual(["cv.yml"]);
				expect(
					(await call(router().cv.getVersion, { id: fork.id }, cli)).exportPath,
				).toBe(other);
				const bad = await failure(
					call(
						router().cv.exportToFile,
						{ id: fork.id, path: join(folder, "cv.txt"), write: "no" },
						cli,
					),
				);
				expect(bad.code).toBe("BAD_REQUEST");
				expect(
					(await call(router().cv.getVersion, { id: fork.id }, cli)).exportPath,
				).toBe(other);
				const relative = await failure(
					call(router().cv.exportToFile, { id: cv.id, path: "cv.yml" }, cli),
				);
				expect(relative.code).toBe("BAD_REQUEST");
			} finally {
				await rm(folder, { recursive: true, force: true });
			}
		});
	});
});

describe("cv.exportToFile (no database)", () => {
	test("is refused for chat, MCP and an agent before anything runs, and is not offered to them", async () => {
		const folder = await mkdtemp(join(tmpdir(), "api-cv-file-"));
		try {
			const path = join(folder, "cv.yml");
			// The database is unreachable: a refusal that came from the handler
			// would be another error.
			const router = createRouter(testDeps(pong));
			for (const startedBy of ["chat", "mcp", "agent"] as const) {
				const error = await failure(
					call(router.cv.exportToFile, { id: 1, path }, as(startedBy)),
				);
				expect(error.code, startedBy).toBe("FORBIDDEN");
				const saving = await failure(
					call(
						router.cv.exportToFile,
						{ id: 1, path, write: "no" },
						as(startedBy),
					),
				);
				expect(saving.code, startedBy).toBe("FORBIDDEN");
				expect(error.code, startedBy).toBe("FORBIDDEN");
				expect(error.data, startedBy).toMatchObject({
					reason: "attended_only",
				});
			}
			expect(await readdir(folder)).toEqual([]);
			expect(Object.keys(chatTools(listImplemented(router)))).not.toContain(
				"cv_exportToFile",
			);
			expect(Object.keys(chatTools(listImplemented(router)))).toContain(
				"cv_exportYaml",
			);
		} finally {
			await rm(folder, { recursive: true, force: true });
		}
	});
});
