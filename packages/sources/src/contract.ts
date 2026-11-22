// The plugin contract. See "Plugins" in docs/designs/exporter-v1.md.
//
// A plugin is one file for one source through one provider, named
// `source.provider`. There are two kinds: a search plugin runs a live search at
// a provider; a feed plugin reads a job board's feed.

import type { Posting } from "@exporter/postings";
import type { FetchLike } from "./http.ts";

/** What a saved search asks for. */
export type SearchInput = {
	title: string;
	/** Where to look, for a provider that takes a location. Empty: anywhere. */
	locations: readonly string[];
	/** `only`: remote postings only. `any`: no remote filter. */
	remote: "only" | "any";
	maxAgeDays: number;
};

/** One record exactly as the provider returned it. */
export type RawRecord = unknown;

export type PollResult =
	| { status: "running" }
	| { status: "ready" }
	| { status: "failed"; reason: string };

/** Which search inputs the provider applies itself. */
export type AppliedInputs = {
	title: boolean;
	location: boolean;
	remote: boolean;
	age: boolean;
};

/**
 * Whether the provider bills no more than the record cap.
 * `unknown` until a real call has been checked against the bill; a plugin
 * that is not `yes` or `free` must not run unattended. `free`: nothing is
 * billed at all (a free public feed), so the cap and the monthly ceiling do
 * not apply (proposed, PLAN.md after D57).
 */
export type RecordLimitEnforcement = "yes" | "no" | "unknown" | "free";

/** What a plugin function receives besides its own arguments. */
export type PluginContext = {
	/** The environment to read secrets from (process.env, which Bun fills from the git-ignored `.env`). */
	env: Readonly<Record<string, string | undefined>>;
	/** Replaces the real network in tests. Passed on to `http.ts`. */
	fetch?: FetchLike;
	/** The current time, for tests. */
	now?: () => Date;
	/** Waits between a feed's pages; replaced in tests so they do not wait. */
	sleep?: (ms: number) => Promise<void>;
	/**
	 * A feed's progress, so a sync cut short (a worker restart) can resume.
	 * A feed calls it between boards or pages, once every record before that
	 * point has been yielded, with a plain-JSON cursor of its own. Optional:
	 * a feed that never calls it starts again from the beginning, which is
	 * safe because storing the same records twice adds nothing.
	 */
	checkpoint?: (cursor: unknown) => void;
	/** The last cursor the feed gave `checkpoint`, when a sync resumes. */
	resumeFrom?: unknown;
};

/** What `trigger` would send, without secrets. Makes no request. */
export type TriggerDescription = {
	method: string;
	url: string;
	body: unknown;
};

/** Every plugin is a `StorePlugin` of `@exporter/postings` as it is. */
type PluginBase = {
	/** `source.provider`, for example `linkedin.brightdata`. */
	name: string;
	source: string;
	provider: string;
	appliesInputs: AppliedInputs;
	enforcesRecordLimit: RecordLimitEnforcement;
	/** Environment variables the plugin cannot run without. */
	requiredEnv: readonly string[];
	/**
	 * Top-level raw fields that change on every fetch of the same posting (a
	 * scrape timestamp, an applicant count, a signed link). `storeRecords`
	 * leaves them out of the content hash, so an unchanged posting fetched
	 * again adds no origin row.
	 */
	volatileFields?: readonly string[];
	/**
	 * Maps one raw record to the posting shape of `@exporter/postings`, with
	 * no network access. Throws when the record has no usable source posting
	 * ID; `storeRecords` counts the record invalid.
	 */
	normalize(raw: RawRecord): Posting;
};

export type SearchPlugin = PluginBase & {
	kind: "search";
	/** What `trigger` would send for these arguments. Makes no request. */
	describeTrigger(
		search: SearchInput,
		cap: number,
		since: Date | null,
		ctx: PluginContext,
	): TriggerDescription;
	/** Starts the provider run and returns the provider's run ID. */
	trigger(
		search: SearchInput,
		cap: number,
		since: Date | null,
		ctx: PluginContext,
	): Promise<string>;
	poll(providerRunId: string, ctx: PluginContext): Promise<PollResult>;
	download(providerRunId: string, ctx: PluginContext): AsyncIterable<RawRecord>;
};

export type FeedPlugin = PluginBase & {
	kind: "feed";
	/** The most requests one sync may make. */
	maxRequests: number;
	/**
	 * Yields raw records, and stops at the first posting older than `since` or
	 * after `maxRequests` requests.
	 */
	sync(
		since: Date,
		maxRequests: number,
		ctx: PluginContext,
	): AsyncIterable<RawRecord>;
};

export type Plugin = SearchPlugin | FeedPlugin;
