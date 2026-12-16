import { checkPage, type PageDocument } from "@exporter/blocks";
import { describe, expect, test } from "vitest";
import { retireCard } from "./cards.ts";
import { setDemand } from "./demand.ts";
import { getPage, PAGE_CAP, patchPage, putPage } from "./pages.ts";
import { StudyRefusal, VersionConflict } from "./refusal.ts";
import { putSources } from "./sources.ts";
import { type StartedBy, studySources } from "./tables.ts";
import {
	databaseUrl,
	fakeTracker,
	seedFixtures,
	TZ,
	useDatabase,
} from "./testdb.ts";

const NOW = new Date("2026-12-02T12:00:00Z");
const T = "k8s-networking";

// biome-ignore lint/suspicious/noExplicitAny: tests edit arbitrary JSON
type Json = any;

async function failure(promise: Promise<unknown>): Promise<unknown> {
	return promise.then(
		() => undefined,
		(e: unknown) => e,
	);
}

async function codesOf(promise: Promise<unknown>): Promise<string[]> {
	const error = await failure(promise);
	expect(error).toBeInstanceOf(StudyRefusal);
	expect((error as StudyRefusal).reason).toBe("page_refused");
	return (error as StudyRefusal).problems.map((p) => p.code);
}

describe.skipIf(!databaseUrl)("pages (Postgres)", () => {
	const state = useDatabase();
	const tracker = fakeTracker([
		{
			id: 1,
			title: "SRE",
			companyName: "Acme Bank",
			companyId: null,
			stage: "interviewing",
			stageIds: [5, 6],
			stages: ["interviewing", "saved"],
			createdAt: new Date("2026-11-25T12:00:00Z"),
			enteredAt: [
				new Date("2026-11-25T12:00:00Z"),
				new Date("2026-11-25T12:00:00Z"),
			],
		},
		{
			id: 2,
			title: "Platform",
			companyName: "Acme",
			companyId: null,
			stage: "rejected",
			stageIds: [7],
			stages: ["rejected"],
			createdAt: new Date("2026-11-25T12:00:00Z"),
			enteredAt: [new Date("2026-11-25T12:00:00Z")],
		},
	]);
	const cli: { startedBy: StartedBy; now: Date; timeZone: string } = {
		startedBy: "cli",
		now: NOW,
		timeZone: TZ,
	};

	async function seed() {
		const seeded = await seedFixtures(state.db, tracker, NOW);
		const put = (document: unknown, topic = T, options = cli) =>
			putPage(state.db, tracker, { topic, document }, options);
		const doc = (): Json => structuredClone(seeded.document);
		return { ...seeded, put, doc };
	}

	test("the fixture page passes checkPage and is accepted as version 1 with its revision", async () => {
		const { doc } = await seed();
		expect(
			(
				await getPage(
					state.db,
					tracker,
					{ topic: T },
					{ now: NOW, timeZone: TZ },
				)
			).videos,
		).toEqual({
			"kube-proxy": {
				year: 2025,
				talkUrl:
					"https://archive.fosdem.org/2025/schedule/event/fosdem-2025-4146-discovering-the-magic-behind-opentelemetry-instrumentation",
				webm: "https://video.fosdem.org/2025/ud2120/fosdem-2025-4146-discovering-the-magic-behind-opentelemetry-instrumentation.av1.webm",
				mp4: "https://video.fosdem.org/2025/ud2120/fosdem-2025-4146-discovering-the-magic-behind-opentelemetry-instrumentation.mp4",
				vtt: "https://video.fosdem.org/2025/ud2120/fosdem-2025-4146-discovering-the-magic-behind-opentelemetry-instrumentation.vtt",
			},
		});
		expect(checkPage(doc()).ok).toBe(true);
		const page = await getPage(
			state.db,
			tracker,
			{ topic: T },
			{ now: NOW, timeZone: TZ },
		);
		expect(page).toMatchObject({
			version: 1,
			writtenBy: "cli",
			changed: Object.keys(doc().elements).filter((k) => k !== "page"),
		});
		expect(page.document).toEqual(doc());
		expect(page.why.dns).toEqual({
			kind: "source",
			text: "source: Kubernetes docs: Service",
		});
		const revisions =
			await state.client`select version, written_by from study_page_revisions`;
		expect(revisions.map((r) => [r.version, r.written_by])).toEqual([
			[1, "cli"],
		]);
	});

	test("topic_mismatch", async () => {
		const { put, doc } = await seed();
		const d = doc();
		d.elements.page.children = d.elements.page.children.filter(
			(k: string) => k !== "cards",
		);
		delete d.elements.cards;
		expect(await codesOf(put(d, "sql-indexes"))).toEqual(["topic_mismatch"]);
	});

	test("ref_unresolved: demand with no demand in play", async () => {
		const { put, doc } = await seed();
		const d = doc();
		d.elements.summary.props.why = { kind: "demand", ref: `topic:${T}/demand` };
		expect(await codesOf(put(d))).toEqual(["ref_unresolved"]);
		await setDemand(
			state.db,
			tracker,
			[{ slug: T, title: "K8s", demand: [{ submissionId: 2, quote: "k8s" }] }],
			NOW,
		);
		expect(await codesOf(put(d))).toEqual(["ref_unresolved"]);
		await setDemand(
			state.db,
			tracker,
			[{ slug: T, title: "K8s", demand: [{ submissionId: 1, quote: "k8s" }] }],
			NOW,
		);
		expect((await put(d)).version).toBe(2);
	});

	test("ref_unresolved: a source that does not exist", async () => {
		const { put, doc } = await seed();
		const d = doc();
		d.elements.summary.props.why = { kind: "source", ref: "source:999" };
		expect(await codesOf(put(d))).toEqual(["ref_unresolved"]);
	});

	test("ref_unresolved: weakness with no evidence", async () => {
		const { put, doc } = await seed();
		const d = doc();
		d.elements.summary.props.why = {
			kind: "weakness",
			ref: `topic:${T}/mastery`,
		};
		expect(await codesOf(put(d))).toEqual(["ref_unresolved"]);
	});

	test("ref_unresolved: an interview stage that is not the submission's", async () => {
		const { put, doc } = await seed();
		const d = doc();
		d.elements.summary.props.why = {
			kind: "interview",
			ref: "submission:1/stage:7",
		};
		expect(await codesOf(put(d))).toEqual(["ref_unresolved"]);
		d.elements.summary.props.why = {
			kind: "interview",
			ref: "submission:1/stage:6",
		};
		const page = await put(d);
		expect(page.version).toBe(2);
		const read = await getPage(
			state.db,
			tracker,
			{ topic: T },
			{ now: NOW, timeZone: TZ },
		);
		expect(read.why.summary).toEqual({
			kind: "interview",
			text: "Acme Bank · interviewing",
		});
	});

	test("source_unknown", async () => {
		const { put, doc } = await seed();
		const d = doc();
		d.elements.sources.props.items.push(999);
		expect(await codesOf(put(d))).toEqual(["source_unknown"]);
	});

	test("source_not_on_page", async () => {
		const { put, doc, sources } = await seed();
		const d = doc();
		d.elements.dns.props.source = sources.sql;
		expect(await codesOf(put(d))).toEqual(["source_not_on_page"]);
	});

	test("source_tier: a check whose source is not primary", async () => {
		const { put, doc, sources } = await seed();
		const d = doc();
		d.elements.dns.props.source = sources.blog;
		d.elements.sources.props.items.push(sources.blog);
		expect(await codesOf(put(d))).toEqual(["source_tier"]);
	});

	test("source_tier: a clip whose source is anecdotal", async () => {
		const { put, doc } = await seed();
		const [anecdotal] = await putSources(
			state.db,
			[
				{
					url: "https://archive.fosdem.org/2025/schedule/event/fosdem-2025-9999-another-talk",
					title: "Someone's take",
					tier: "anecdotal",
				},
			],
			NOW,
		);
		const d = doc();
		d.elements["kube-proxy"].props.source = anecdotal?.id;
		d.elements.sources.props.items.push(anecdotal?.id);
		expect(await codesOf(put(d))).toEqual(["source_tier"]);
	});

	test("clip_not_fosdem: a blog, a YouTube video, and a fosdem.org address stored raw", async () => {
		const { put, doc, sources } = await seed();
		const d = doc();
		d.elements["kube-proxy"].props.source = sources.blog;
		d.elements.sources.props.items.push(sources.blog);
		expect(await codesOf(put(d))).toEqual(["clip_not_fosdem"]);
		// Rows written around putSources, which would refuse or canonicalize them.
		for (const url of [
			"https://www.youtube.com/watch?v=0Omvgd7Hg1I",
			"https://fosdem.org/2025/schedule/event/x",
			"https://archive.fosdem.org/2025/schedule/event/x/",
		]) {
			const [row] = await state.db
				.insert(studySources)
				.values({
					url,
					title: "raw",
					tier: "curated",
					createdAt: NOW,
					updatedAt: NOW,
				})
				.returning();
			const raw = doc();
			raw.elements["kube-proxy"].props.source = row?.id;
			raw.elements.sources.props.items.push(row?.id);
			expect(await codesOf(put(raw)), url).toEqual(["clip_not_fosdem"]);
		}
	});

	test("clip_no_subtitles: a FOSDEM 2024 talk", async () => {
		const { put, doc } = await seed();
		const [old] = await putSources(
			state.db,
			[
				{
					url: "https://archive.fosdem.org/2024/schedule/event/fosdem-2024-1234-a-talk/",
					title: "A 2024 talk",
					tier: "curated",
				},
			],
			NOW,
		);
		const d = doc();
		d.elements["kube-proxy"].props.source = old?.id;
		d.elements.sources.props.items.push(old?.id);
		expect(await codesOf(put(d))).toEqual(["clip_no_subtitles"]);
	});

	test("card_unknown", async () => {
		const { put, doc } = await seed();
		const d = doc();
		d.elements.cards.props.cards.push(999);
		expect(await codesOf(put(d))).toEqual(["card_unknown"]);
	});

	test("card_retired", async () => {
		const { put, doc, k8sCards } = await seed();
		await retireCard(
			state.db,
			tracker,
			{ id: k8sCards[0] as number },
			{ startedBy: "cli", now: NOW, timeZone: TZ },
		);
		expect(await codesOf(put(doc()))).toEqual(["card_retired"]);
	});

	test("card_topic_mismatch", async () => {
		const { put, doc, cards, sources } = await seed();
		const d = doc();
		d.elements.cards.props.cards.push(
			cards.find((c) => c.topic === "sql-indexes")?.id,
		);
		d.elements.sources.props.items.push(sources.sql);
		expect(await codesOf(put(d))).toEqual(["card_topic_mismatch"]);
	});

	test("page_cap: the fourth new page by an AI caller today is refused; the CLI is not capped", async () => {
		const { put, sources } = await seed();
		const slugs = ["topic-a", "topic-b", "topic-c", "topic-d", "topic-e"];
		await setDemand(
			state.db,
			tracker,
			slugs.map((slug) => ({ slug, title: slug, demand: [] })),
			NOW,
		);
		const small = (topic: string): PageDocument => ({
			root: "page",
			elements: {
				page: {
					type: "Page",
					props: { topic, title: topic },
					children: ["summary", "sources"],
				},
				summary: {
					type: "Summary",
					props: {
						topic,
						why: { kind: "source", ref: `source:${sources.k8s}` },
						lines: ["One line."],
					},
				},
				sources: { type: "Sources", props: { items: [sources.k8s] } },
			},
		});
		const mcp = { ...cli, startedBy: "mcp" as const };
		for (const slug of slugs.slice(0, PAGE_CAP))
			await put(small(slug), slug, mcp);
		expect(
			await codesOf(
				put(small("topic-d"), "topic-d", { ...cli, startedBy: "agent" }),
			),
		).toEqual(["page_cap"]);
		// Changing an existing page is not a new page.
		expect((await put(small("topic-a"), "topic-a", mcp)).version).toBe(2);
		expect((await put(small("topic-e"), "topic-e", cli)).version).toBe(1);
		expect(
			(
				await put(small("topic-d"), "topic-d", {
					...mcp,
					now: new Date("2026-12-03T03:00:00Z"),
				})
			).version,
		).toBe(1);
	});

	test("version_conflict", async () => {
		const { doc } = await seed();
		const conflict = await failure(
			putPage(
				state.db,
				tracker,
				{ topic: T, document: doc(), expectedVersion: 5 },
				cli,
			),
		);
		expect(conflict).toBeInstanceOf(VersionConflict);
		expect((conflict as VersionConflict).version).toBe(1);
		expect(
			await failure(
				putPage(
					state.db,
					tracker,
					{ topic: T, document: doc(), expectedVersion: null },
					cli,
				),
			),
		).toBeInstanceOf(VersionConflict);
		expect(
			(
				await putPage(
					state.db,
					tracker,
					{ topic: T, document: doc(), expectedVersion: 1 },
					cli,
				)
			).version,
		).toBe(2);
	});

	test("collects structure and data problems in one refusal", async () => {
		const { put, doc } = await seed();
		const d = doc();
		d.elements["kube-proxy"].props.end = 1;
		d.elements.cards.props.cards.push(999);
		expect((await codesOf(put(d))).sort()).toEqual([
			"card_unknown",
			"clip_bad_range",
		]);
	});

	test("patchPage goes through the same gates, and a refused page keeps its last good version", async () => {
		const { sources } = await seed();
		const patch = (ops: Json[], expectedVersion?: number) =>
			patchPage(state.db, tracker, { topic: T, ops, expectedVersion }, cli);
		expect(
			await codesOf(
				patch([
					{
						op: "replace",
						path: "/elements/dns/props/source",
						value: sources.blog,
					},
					{
						op: "add",
						path: "/elements/sources/props/items/-",
						value: sources.blog,
					},
				]),
			),
		).toEqual(["source_tier"]);
		expect(
			await codesOf(
				patch([{ op: "replace", path: "/elements/nope/props/x", value: 1 }]),
			),
		).toEqual(["patch_path_missing"]);
		let page = await getPage(
			state.db,
			tracker,
			{ topic: T },
			{ now: NOW, timeZone: TZ },
		);
		expect(page.version).toBe(1);
		const done = await patch(
			[
				{
					op: "replace",
					path: "/elements/summary/props/lines",
					value: ["New line."],
				},
			],
			1,
		);
		expect(done.version).toBe(2);
		page = await getPage(
			state.db,
			tracker,
			{ topic: T },
			{ now: NOW, timeZone: TZ },
		);
		expect(page.changed).toEqual(["summary"]);
		expect(
			await failure(
				patch(
					[{ op: "test", path: "/elements/summary/props/topic", value: T }],
					1,
				),
			),
		).toBeInstanceOf(VersionConflict);
	});

	test("patchPage refuses a path through __proto__, so a page never loses a field it was checked with", async () => {
		await seed();
		const why = { kind: "source", ref: "source:1" };
		expect(
			await codesOf(
				patchPage(
					state.db,
					tracker,
					{
						topic: T,
						ops: [
							{ op: "remove", path: "/elements/summary/props/why" },
							{
								op: "add",
								path: "/elements/summary/props/__proto__",
								value: { why },
							},
						],
					},
					cli,
				),
			),
		).toEqual(["patch_invalid"]);
		const [row] = await state.client`select version, document from study_pages`;
		expect(row?.version).toBe(1);
		expect(row?.document.elements.summary.props.why).toBeDefined();
	});

	test("putPage checks the document as it will be stored: a field only on a prototype is not there", async () => {
		const { put, doc } = await seed();
		const d = doc();
		const { why, ...rest } = d.elements.summary.props;
		d.elements.summary.props = Object.assign(Object.create({ why }), rest);
		expect(await codesOf(put(d))).toContain("invalid_block");
		const [row] = await state.client`select version from study_pages`;
		expect(row?.version).toBe(1);
	});

	test("getPage of a stored page that no longer passes returns it with its problems", async () => {
		const { doc } = await seed();
		const d = doc();
		delete d.elements.summary.props.why;
		await state.client`update study_pages set document = ${JSON.stringify(d)}::jsonb`;
		await state.client`update study_page_revisions set document = ${JSON.stringify(d)}::jsonb`;
		const page = await getPage(
			state.db,
			tracker,
			{ topic: T },
			{ now: NOW, timeZone: TZ },
		);
		expect(page.document).toEqual(d);
		expect(page.problems.map((p) => p.code)).toEqual(["invalid_block"]);
		expect(page.why).toEqual({});
	});

	test("flags on blocks resolve themselves when the block changes or goes; card flags when the card retires", async () => {
		const { put, doc, k8sCards } = await seed();
		const [{ id: pageId }] =
			(await state.client`select id from study_pages`) as unknown as [
				{ id: number },
			];
		await state.client`insert into study_flags (page_id, block_key, started_by, created_at) values
			(${pageId}, 'dns', 'page', ${NOW.toISOString()}), (${pageId}, 'mtu', 'page', ${NOW.toISOString()}), (${pageId}, 'summary', 'page', ${NOW.toISOString()})`;
		await state.client`insert into study_flags (card_id, started_by, created_at) values (${k8sCards[0] as number}, 'page', ${NOW.toISOString()})`;
		const d = doc();
		d.elements.dns.props.explain = "Rewritten.";
		d.elements.page.children = d.elements.page.children.filter(
			(k: string) => k !== "mtu",
		);
		delete d.elements.mtu;
		d.elements.cards.props.cards = d.elements.cards.props.cards.slice(1);
		await put(d);
		await retireCard(
			state.db,
			tracker,
			{ id: k8sCards[0] as number },
			{ startedBy: "cli", now: NOW, timeZone: TZ },
		);
		const flags =
			await state.client`select block_key, card_id, resolution from study_flags order by id`;
		expect(flags.map((f) => [f.block_key ?? f.card_id, f.resolution])).toEqual([
			["dns", "block_changed"],
			["mtu", "block_removed"],
			["summary", null],
			[k8sCards[0], "card_retired"],
		]);
	});
});
