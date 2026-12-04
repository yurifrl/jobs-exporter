import { describe, expect, test } from "vitest";
import { addCards } from "./cards.ts";
import { setDemand } from "./demand.ts";
import { putPage } from "./pages.ts";
import { StudyRefusal } from "./refusal.ts";
import {
	isTalkPage,
	listSources,
	normalizeUrl,
	putSources,
} from "./sources.ts";
import type { SourceTier } from "./tables.ts";
import {
	databaseUrl,
	fakeTracker,
	seedFixtures,
	TZ,
	useDatabase,
} from "./testdb.ts";

// biome-ignore lint/suspicious/noExplicitAny: tests edit arbitrary JSON
type Json = any;

const NOW = new Date("2026-12-02T12:00:00Z");

async function refusal(promise: Promise<unknown>): Promise<StudyRefusal> {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(StudyRefusal);
	return error as StudyRefusal;
}

describe("normalizeUrl", () => {
	test("lower-cases the host, drops the fragment, utm_* and the trailing slash", () => {
		expect(
			normalizeUrl("https://Kubernetes.IO/docs/Concepts/?utm_source=x&a=1#top"),
		).toBe("https://kubernetes.io/docs/Concepts?a=1");
		expect(normalizeUrl("https://example.com/")).toBe("https://example.com");
		expect(normalizeUrl("ftp://example.com/x")).toBeNull();
		expect(normalizeUrl("not a url")).toBeNull();
	});

	test("drops a trailing dot from the host", () => {
		expect(normalizeUrl("https://fosdem.org./2025/schedule/event/x")).toBe(
			"https://fosdem.org/2025/schedule/event/x",
		);
		expect(normalizeUrl("https://Kubernetes.IO.:443/docs")).toBe(
			"https://kubernetes.io/docs",
		);
	});
});

describe("isTalkPage", () => {
	test("a FOSDEM video file, a FOSDEM page with a trailing dot, and InfoQ presentations in any case or locale are talks", () => {
		for (const url of [
			"https://video.fosdem.org/2025/ud2120/x.av1.webm",
			"https://fosdem.org./2025/schedule/event/x",
			"https://www.infoq.com/Presentations/x",
			"https://www.infoq.com/br/presentations/x",
			"https://archive.fosdem.org/2025/schedule/event/x",
			"https://www.infoq.com/presentations/x",
		])
			expect(isTalkPage(url), url).toBe(true);
		for (const url of [
			"https://www.infoq.com/articles/x",
			"https://kubernetes.io/docs/x",
			"https://www.infoq.com/brx/presentations/x",
		])
			expect(isTalkPage(url), url).toBe(false);
	});
});

describe.skipIf(!databaseUrl)("putSources (Postgres)", () => {
	const state = useDatabase();

	test("upserts by normalized URL", async () => {
		const [first] = await putSources(
			state.db,
			[
				{
					url: "https://Kubernetes.io/docs/x/?utm_medium=y#a",
					title: "K8s",
					tier: "primary",
				},
			],
			NOW,
		);
		const [second] = await putSources(
			state.db,
			[
				{
					url: "https://kubernetes.io/docs/x",
					title: "K8s docs",
					tier: "primary",
				},
			],
			NOW,
		);
		expect(second?.id).toBe(first?.id);
		expect(second?.title).toBe("K8s docs");
		expect(await listSources(state.db)).toHaveLength(1);
	});

	test("refuses LinkedIn, and the whole batch with it", async () => {
		const error = await refusal(
			putSources(
				state.db,
				[
					{ url: "https://example.com/a", title: "A", tier: "primary" },
					{
						url: "https://www.linkedin.com/pulse/x",
						title: "L",
						tier: "curated",
					},
					{
						url: "https://www.linkedin.com../pulse/y",
						title: "L2",
						tier: "curated",
					},
				],
				NOW,
			),
		);
		expect(error.reason).toBe("sources_refused");
		expect(error.problems.map((p) => p.code)).toEqual([
			"linkedin_refused",
			"linkedin_refused",
		]);
		expect(await listSources(state.db)).toEqual([]);
	});

	test("a talk is never primary, through any of its addresses", async () => {
		const urls = [
			"https://video.fosdem.org/2025/ud2120/x.av1.webm",
			"https://fosdem.org./2025/schedule/event/x",
			"https://www.infoq.com/Presentations/x",
			"https://www.infoq.com/br/presentations/x",
		];
		const error = await refusal(
			putSources(
				state.db,
				urls.map((url, i) => ({ url, title: `T${i}`, tier: "primary" })),
				NOW,
			),
		);
		expect(error.problems.map((p) => [p.code, p.path])).toEqual(
			urls.map((_, i) => ["tier_not_allowed", `/sources/${i}/tier`]),
		);
	});

	test("holds forum hosts to the anecdotal tier", async () => {
		const error = await refusal(
			putSources(
				state.db,
				[
					{
						url: "https://old.reddit.com/r/sre/x",
						title: "R",
						tier: "curated",
					},
					{
						url: "https://www.glassdoor.co.uk/Interview/x",
						title: "G",
						tier: "primary",
					},
					{ url: "https://teamblind.com/post/x", title: "B", tier: "curated" },
				],
				NOW,
			),
		);
		expect(error.problems.map((p) => p.code)).toEqual([
			"tier_not_allowed",
			"tier_not_allowed",
			"tier_not_allowed",
		]);
		const [ok] = await putSources(
			state.db,
			[
				{
					url: "https://old.reddit.com/r/sre/x",
					title: "R",
					tier: "anecdotal",
				},
			],
			NOW,
		);
		expect(ok?.tier).toBe("anecdotal");
	});

	test("source_in_use: a source live cards use keeps its tier", async () => {
		const [source] = await putSources(
			state.db,
			[{ url: "https://kubernetes.io/a", title: "K", tier: "primary" }],
			NOW,
		);
		await setDemand(
			state.db,
			fakeTracker(),
			[{ slug: "k8s", title: "K8s", demand: [] }],
			NOW,
		);
		await addCards(
			state.db,
			[{ topic: "k8s", front: "Q", back: "A", source: source?.id as number }],
			{
				startedBy: "cli",
				now: NOW,
				timeZone: TZ,
			},
		);
		const error = await refusal(
			putSources(
				state.db,
				[{ url: "https://kubernetes.io/a", title: "K", tier: "curated" }],
				NOW,
			),
		);
		expect(error.problems.map((p) => p.code)).toEqual(["source_in_use"]);
		// The title may still change.
		const [renamed] = await putSources(
			state.db,
			[{ url: "https://kubernetes.io/a", title: "K2", tier: "primary" }],
			NOW,
		);
		expect(renamed?.title).toBe("K2");
	});

	test("source_in_use: a source a stored page's check or clip uses keeps the tier that page needs", async () => {
		const tracker = fakeTracker();
		const { document, sources } = await seedFixtures(state.db, tracker, NOW);
		const [extra] = await putSources(
			state.db,
			[{ url: "https://kubernetes.io/b", title: "B", tier: "primary" }],
			NOW,
		);
		const id = extra?.id as number;
		const d = structuredClone(document) as Json;
		d.elements.dns.props.source = id;
		d.elements.sources.props.items.push(id);
		await putPage(
			state.db,
			tracker,
			{ topic: "k8s-networking", document: d },
			{ startedBy: "cli", now: NOW, timeZone: TZ },
		);
		const tier = (url: string, t: SourceTier, title = "B") =>
			putSources(state.db, [{ url, title, tier: t }], NOW);
		// A check needs a primary source: no other tier.
		const check = await refusal(tier("https://kubernetes.io/b", "curated"));
		expect(check.problems.map((p) => p.code)).toEqual(["source_in_use"]);
		// A clip's source may be anything but anecdotal.
		const [video] = await listSources(state.db, {}).then((all) =>
			all.filter((s) => s.id === sources.video),
		);
		const clip = await refusal(
			tier(video?.url as string, "anecdotal", video?.title),
		);
		expect(clip.problems.map((p) => p.code)).toEqual(["source_in_use"]);
		// A talk page is never primary (L35), in use or not.
		const primary = await refusal(
			tier(video?.url as string, "primary", video?.title),
		);
		expect(primary.problems.map((p) => p.code)).toEqual(["tier_not_allowed"]);
	});
});
