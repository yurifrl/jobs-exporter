import { describe, expect, test } from "vitest";
import { addCards } from "./cards.ts";
import { setDemand } from "./demand.ts";
import { StudyRefusal } from "./refusal.ts";
import {
	listSources,
	normalizeUrl,
	putSources,
	youtubeVideoId,
} from "./sources.ts";
import { databaseUrl, fakeTracker, TZ, useDatabase } from "./testdb.ts";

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
});

describe("youtubeVideoId", () => {
	test("reads the four YouTube address forms and nothing else", () => {
		const id = "0Omvgd7Hg1I";
		for (const url of [
			`https://www.youtube.com/watch?v=${id}`,
			`https://youtu.be/${id}`,
			`https://www.youtube.com/embed/${id}`,
			`https://www.youtube-nocookie.com/embed/${id}`,
		]) {
			expect(youtubeVideoId(url), url).toBe(id);
		}
		expect(youtubeVideoId("https://www.youtube.com/watch?v=short")).toBeNull();
		expect(youtubeVideoId("https://vimeo.com/12345678901")).toBeNull();
		expect(youtubeVideoId("https://www.youtube.com/@channel")).toBeNull();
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
				],
				NOW,
			),
		);
		expect(error.reason).toBe("sources_refused");
		expect(error.problems.map((p) => p.code)).toEqual(["linkedin_refused"]);
		expect(await listSources(state.db)).toEqual([]);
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
});
