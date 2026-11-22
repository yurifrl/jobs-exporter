// Reads the pay of every stored posting again from its newest raw record,
// with the plugins' current `normalize`, and then recomputes the derived
// fields (`backfillDerived`, which gives the yearly USD figure). Run after a
// pay reader or a plugin's pay mapping changes, so rows stored before the
// change are corrected. Fetches nothing; safe to repeat.
//
//   bun scripts/renormalize-pay.ts             # update, then report
//   bun scripts/renormalize-pay.ts --dry-run   # report what would change
//   bun scripts/renormalize-pay.ts --dry-run --show   # and print each change
//
// Needs DATABASE_URL.

import { backfillDerived, type Posting, rawPostings } from "@exporter/postings";
import { type Plugin, pluginLoaders } from "@exporter/sources";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

export type StoredPay = Pick<
	Posting,
	"payMin" | "payMax" | "payCurrency" | "payText"
>;

/** The pay fields of `next` when any differs from `stored`, else null. Pure. */
export function payChange(
	stored: StoredPay,
	next: StoredPay,
): StoredPay | null {
	const same =
		stored.payMin === next.payMin &&
		stored.payMax === next.payMax &&
		stored.payCurrency === next.payCurrency &&
		stored.payText === next.payText;
	return same
		? null
		: {
				payMin: next.payMin,
				payMax: next.payMax,
				payCurrency: next.payCurrency,
				payText: next.payText,
			};
}

/** Every plugin's `normalize`, by name; a plugin that needs a variable is loaded anyway. */
async function normalizers(): Promise<Map<string, Plugin["normalize"]>> {
	const found = new Map<string, Plugin["normalize"]>();
	for (const loader of pluginLoaders({ EXPORTER_FAKE_PLUGIN: "1" })) {
		const module = await loader.load();
		const plugin = module.default as Partial<Plugin> | undefined;
		if (typeof plugin?.normalize === "function") {
			found.set(loader.name, plugin.normalize.bind(plugin));
		}
	}
	return found;
}

type Row = {
	posting_id: number;
	plugin: string;
	payload: unknown;
	pay_min: number | null;
	pay_max: number | null;
	pay_currency: string | null;
	pay_text: string | null;
};

async function main(argv: readonly string[]): Promise<void> {
	const dryRun = argv.includes("--dry-run");
	const show = argv.includes("--show");
	const url = process.env.DATABASE_URL?.trim();
	if (!url) {
		console.error("renormalize-pay: DATABASE_URL is not set");
		process.exit(2);
	}
	const client = postgres(url, { max: 2, onnotice: () => {} });
	const db = drizzle(client);
	const normalize = await normalizers();
	let scanned = 0;
	let changed = 0;
	let failed = 0;
	const byPlugin = new Map<string, number>();
	let lastId = 0;
	try {
		for (;;) {
			// The newest raw record of each posting, from a plugin of its source.
			const rows = await client<Row[]>`
				select distinct on (o.posting_id)
					o.posting_id, o.plugin, o.payload,
					p.pay_min, p.pay_max, p.pay_currency, p.pay_text
				from posting_origins o
				join raw_postings p on p.id = o.posting_id
				where o.posting_id > ${lastId}
					and split_part(o.plugin, '.', 1) = p.source
				order by o.posting_id, o.fetched_at desc, o.id desc
				limit 500`;
			if (rows.length === 0) break;
			for (const row of rows) {
				scanned += 1;
				const read = normalize.get(row.plugin);
				if (!read) continue;
				let next: Posting;
				try {
					next = read(row.payload);
				} catch {
					failed += 1;
					continue;
				}
				const change = payChange(
					{
						payMin: row.pay_min,
						payMax: row.pay_max,
						payCurrency: row.pay_currency,
						payText: row.pay_text,
					},
					next,
				);
				if (change === null) continue;
				changed += 1;
				if (show) {
					console.log(
						`${row.posting_id} ${row.plugin}: ${row.pay_min}-${row.pay_max} ${row.pay_currency} ${JSON.stringify(row.pay_text)} -> ${change.payMin}-${change.payMax} ${change.payCurrency} ${JSON.stringify(change.payText)}`,
					);
				}
				byPlugin.set(row.plugin, (byPlugin.get(row.plugin) ?? 0) + 1);
				if (!dryRun) {
					await db
						.update(rawPostings)
						.set(change)
						.where(eq(rawPostings.id, row.posting_id));
				}
			}
			lastId = rows[rows.length - 1]?.posting_id ?? lastId;
		}
		console.log(
			`renormalize-pay: ${scanned} postings read, ${changed} with new pay${dryRun ? " (dry run, nothing written)" : ""}, ${failed} raw records no longer normalize`,
		);
		for (const [plugin, count] of byPlugin)
			console.log(`  ${plugin}: ${count}`);
		if (!dryRun) {
			const derived = await backfillDerived(db);
			console.log(
				`renormalize-pay: derived fields checked on ${derived.scanned} postings, ${derived.changed} updated`,
			);
			const [stats] = await db
				.select({
					withUsd: sql<number>`count(${rawPostings.payYearlyUsd})::int`,
					maxUsd: sql<number | null>`max(${rawPostings.payYearlyUsd})`,
				})
				.from(rawPostings);
			console.log(
				`renormalize-pay: ${stats?.withUsd} postings with a yearly USD figure, highest ${stats?.maxUsd}`,
			);
		}
	} finally {
		await client.end();
	}
}

if (import.meta.main) {
	await main(process.argv.slice(2));
}
