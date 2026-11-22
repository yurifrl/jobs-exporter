// The search plugin `fake.local`: an offline stand-in for a provider, for
// running the whole run path (Run → worker → postings stored → Runs and
// Postings tabs) in the live app with no network and nothing billed.
//
// It is in the plugin list only when EXPORTER_FAKE_PLUGIN=1 (see `index.ts`).
// It never opens a connection: `trigger` makes an ID, `poll` says ready, and
// `download` yields synthetic records from memory. The records have fixed IDs,
// so running again stores no new postings. Their links point at the reserved
// `.invalid` domain, which never resolves.

import { Posting } from "@exporter/postings";
import type {
	RawRecord,
	SearchPlugin,
	TriggerDescription,
} from "./contract.ts";

const HOUR_MS = 60 * 60 * 1000;

type FakeRecord = {
	id: string;
	title: string;
	company: string;
	location: string;
	workplace: "remote" | "hybrid" | "onsite";
	postedAt: string;
	description: string;
};

const TEMPLATES: readonly Omit<FakeRecord, "postedAt">[] = [
	{
		id: "fake-1",
		title: "Fake Senior Backend Engineer",
		company: "Fake Company One",
		location: "Remote, Worldwide",
		workplace: "remote",
		description: "A synthetic posting from the fake.local plugin.",
	},
	{
		id: "fake-2",
		title: "Fake Staff Platform Engineer",
		company: "Fake Company Two",
		location: "Remote, Brazil",
		workplace: "remote",
		description: "A synthetic posting from the fake.local plugin.",
	},
	{
		id: "fake-3",
		title: "Fake TypeScript Developer",
		company: "Fake Company Three",
		location: "São Paulo, Brazil",
		workplace: "hybrid",
		description: "A synthetic posting from the fake.local plugin.",
	},
];

/** The provider run ID carries the cap, so `download` can honour it. */
function runId(cap: number, now: Date): string {
	return `fake-run-${cap}-${now.getTime()}`;
}

function capOf(providerRunId: string): number {
	const match = /^fake-run-(\d+)-(\d+)$/.exec(providerRunId);
	if (!match) throw new Error(`fake.local: unknown run ID ${providerRunId}`);
	return Number(match[1]);
}

function describe(cap: number): TriggerDescription {
	return { method: "NONE", url: "fake.local (no request)", body: { cap } };
}

export function normalize(raw: RawRecord): Posting {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		throw new Error("fake.local: the record is not an object");
	}
	const record = raw as Partial<FakeRecord>;
	if (typeof record.id !== "string" || record.id === "") {
		throw new Error("fake.local: the record has no id");
	}
	return Posting.parse({
		source: "fake",
		sourcePostingId: record.id,
		url: `https://fake.invalid/jobs/${record.id}`,
		applyUrl: null,
		title: record.title ?? "",
		company: record.company ?? "",
		locationText: record.location ?? null,
		workplace: record.workplace ?? "unknown",
		postedAt: record.postedAt ? new Date(record.postedAt) : null,
		postedPrecision: record.postedAt ? "exact" : null,
		payMin: null,
		payMax: null,
		payCurrency: null,
		payText: null,
		description: record.description ?? "",
	});
}

export const plugin: SearchPlugin = {
	name: "fake.local",
	source: "fake",
	provider: "local",
	kind: "search",
	appliesInputs: { title: false, location: false, remote: false, age: false },
	// It bills nothing and never returns more records than the cap.
	enforcesRecordLimit: "yes",
	requiredEnv: [],
	// The times move on every download; the posting itself does not.
	volatileFields: ["fetchedAt", "postedAt"],

	describeTrigger(_search, cap) {
		return describe(cap);
	},
	async trigger(_search, cap, _since, ctx) {
		return runId(cap, ctx.now?.() ?? new Date());
	},
	async poll(providerRunId) {
		capOf(providerRunId);
		return { status: "ready" };
	},
	async *download(providerRunId, ctx) {
		const cap = capOf(providerRunId);
		const now = ctx.now?.() ?? new Date();
		for (const [index, template] of TEMPLATES.slice(0, cap).entries()) {
			yield {
				...template,
				postedAt: new Date(now.getTime() - (index + 1) * HOUR_MS).toISOString(),
				fetchedAt: now.toISOString(),
			};
		}
	},
	normalize,
};

export default plugin;
