// Test helpers for the feed plugins: a fake network that serves synthetic
// pages by address and records every request. Nothing here opens a
// connection.

import { readFileSync } from "node:fs";
import path from "node:path";
import type { PluginContext, RawRecord } from "../contract.ts";
import type { FetchLike } from "../http.ts";

export const NOW = new Date("2026-11-21T12:00:00Z");

const FIXTURES = path.join(import.meta.dirname, "..", "test-fixtures");

export function fixtureText(name: string): string {
	return readFileSync(path.join(FIXTURES, name), "utf8");
}

export function fixtureJson<T = unknown>(name: string): T {
	return JSON.parse(fixtureText(name)) as T;
}

export type Route = () => Response;

export function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

export function xml(body: string): Response {
	return new Response(body, {
		headers: { "content-type": "application/rss+xml" },
	});
}

/** A fake network: each address answers from `routes`; any other fails the test. */
export function fakeNetwork(routes: Record<string, Route>) {
	const calls: string[] = [];
	const network: FetchLike = async (input) => {
		const url = String(input);
		calls.push(url);
		const route = routes[url];
		if (route === undefined) throw new Error(`unexpected request to ${url}`);
		return route();
	};
	return { calls, network };
}

/** A context with an empty environment, the fake network and no waiting. */
export function feedContext(
	network: FetchLike,
	env: Record<string, string | undefined> = {},
): PluginContext & { pauses: number[] } {
	const pauses: number[] = [];
	return {
		env,
		fetch: network,
		now: () => NOW,
		sleep: async (ms) => {
			pauses.push(ms);
		},
		pauses,
	};
}

export async function collect(
	records: AsyncIterable<RawRecord>,
): Promise<RawRecord[]> {
	const out: RawRecord[] = [];
	for await (const record of records) out.push(record);
	return out;
}

/** The `_case` label a synthetic record carries. */
export function caseOf(record: RawRecord): string {
	return String((record as { _case?: unknown })._case ?? "");
}
