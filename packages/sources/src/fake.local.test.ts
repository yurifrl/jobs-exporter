// The offline plugin: it never touches the network, honours the cap, and
// normalizes its records into valid postings.

import { contentHash, type StorePlugin } from "@exporter/postings";
import { describe, expect, it } from "vitest";
import type { PluginContext, RawRecord, SearchInput } from "./contract.ts";
import { plugin } from "./fake.local.ts";

const NOW = new Date("2026-11-21T12:00:00Z");
const search: SearchInput = {
	identifier: "fake",
	title: "engineer",
	remote: "any",
	maxAgeDays: 5,
};

function context(now = NOW): PluginContext {
	return {
		env: {},
		now: () => now,
		fetch: async () => {
			throw new Error("fake.local made a request");
		},
	};
}

async function records(cap: number, now = NOW): Promise<RawRecord[]> {
	const ctx = context(now);
	const id = await plugin.trigger(search, cap, null, ctx);
	expect(await plugin.poll(id, ctx)).toEqual({ status: "ready" });
	const out: RawRecord[] = [];
	for await (const record of plugin.download(id, ctx)) out.push(record);
	return out;
}

describe("fake.local", () => {
	it("is a search plugin that bills nothing and needs no secret", () => {
		expect(plugin).toMatchObject({
			name: "fake.local",
			source: "fake",
			provider: "local",
			kind: "search",
			enforcesRecordLimit: "yes",
			requiredEnv: [],
		});
		expect(plugin.describeTrigger(search, 3, null, context()).method).toBe(
			"NONE",
		);
	});

	it("returns three records, never more than the cap", async () => {
		expect(await records(50)).toHaveLength(3);
		expect(await records(2)).toHaveLength(2);
	});

	it("normalizes every record into a recent posting", async () => {
		const postings = (await records(50)).map((r) => plugin.normalize(r));
		expect(postings.map((p) => p.sourcePostingId)).toEqual([
			"fake-1",
			"fake-2",
			"fake-3",
		]);
		for (const posting of postings) {
			expect(posting.source).toBe("fake");
			expect(new URL(posting.url).hostname).toBe("fake.invalid");
			expect(posting.postedAt?.getTime()).toBeLessThan(NOW.getTime());
		}
	});

	it("gives the same content hash on a later download", async () => {
		const later = new Date(NOW.getTime() + 86_400_000);
		const [first] = await records(1);
		const [again] = await records(1, later);
		const store = plugin as StorePlugin;
		expect(contentHash(again, store.volatileFields)).toBe(
			contentHash(first, store.volatileFields),
		);
	});

	it("refuses a run ID it did not make and a record without an id", async () => {
		await expect(plugin.poll("other", context())).rejects.toThrow(/run ID/);
		expect(() => plugin.normalize({ title: "x" })).toThrow(/no id/);
	});
});
