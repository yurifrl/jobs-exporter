// How long buildEntries takes over a large library: 64 topic pages of 23
// pieces (about 1,550 entries), the review's synthetic snapshot. Every home,
// Library and star call builds the entries, so this bounds their CPU time.
import type { PageDocument } from "@exporter/blocks";
import { describe, expect, test } from "vitest";
import { buildEntries } from "./entries.ts";
import type { SnapshotTopic } from "./snapshot.ts";
import {
	type BlockSpec,
	newCard,
	snapshotOf,
	submission,
	topicOf,
} from "./testsnapshot.ts";

function largeSnapshot() {
	const submissions = Array.from({ length: 14 }, (_, i) =>
		submission(i + 1, "applied", `Co ${i + 1}`, i + 1),
	);
	const topics: SnapshotTopic[] = [];
	for (let i = 0; i < 64; i++) {
		const specs: BlockSpec[] = [];
		for (let j = 0; j < 23; j++) {
			const m = j % 6;
			if (m === 0) specs.push({ deck: [] });
			else if (m === 1) specs.push({ check: "choice", key: `c-${j}` });
			else if (m === 2) specs.push({ check: "numeric", key: `n-${j}` });
			else if (m === 3) specs.push({ clip: 2, key: `clip-${j}` });
			else if (m === 4 && j < 18) specs.push({ reading: true, key: `r-${j}` });
			else if (m === 4) specs.push({ check: "order", key: `o-${j}` });
			else specs.push({ playlist: "plain", key: `p-${j}` });
		}
		const topic = topicOf(`topic-${i}`, {
			demand: [1 + (i % 14), 1 + ((i + 3) % 14)],
			page: specs,
			cards: (id) => Array.from({ length: 50 }, () => newCard(id)),
		});
		// Ten cards in each deck.
		let k = 0;
		const document = topic.page?.document as PageDocument;
		for (const element of Object.values(document.elements))
			if (element.type === "Deck") {
				element.props.cards = topic.cards.slice(k, k + 10).map((c) => c.id);
				k += 10;
			}
		topics.push(topic);
	}
	return snapshotOf({ topics, submissions });
}

describe("buildEntries over a large library", () => {
	test("about 1,550 entries in well under 60 ms on a warm run", () => {
		const snapshot = largeSnapshot();
		const run = () => {
			const start = performance.now();
			const entries = buildEntries(snapshot, new Map(), new Map());
			return { entries, ms: performance.now() - start };
		};
		run(); // warm up
		const runs = [run(), run(), run()];
		expect(runs[0]?.entries.length).toBeGreaterThan(1500);
		// The best of three, so one slow moment on a busy machine does not fail it.
		const best = Math.min(...runs.map((r) => r.ms));
		console.info(`buildEntries: ${best.toFixed(1)} ms for 1,550 entries`);
		expect(best).toBeLessThan(60);
	});
});
