// `stats.bySearch`, `stats.payByTitle` and `stats.topSkills` (M7). The
// figures are computed here from plain rows: medians cannot be added up from
// per-group results, and the database is small enough to read.

import { postings } from "@exporter/postings";
import { runs } from "@exporter/runs";
import { searches, searchPostings } from "@exporter/searches";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { os } from "./base.ts";
import { postingsFilter } from "./postings.ts";

// Figures ---------------------------------------------------------------

/** The `q` quantile (0 to 1) of sorted values, interpolated; null when empty. */
export function quantile(sorted: readonly number[], q: number): number | null {
	if (sorted.length === 0) return null;
	const at = (sorted.length - 1) * q;
	const low = Math.floor(at);
	const high = Math.ceil(at);
	const a = sorted[low] as number;
	const b = sorted[high] as number;
	return Math.round(a + (b - a) * (at - low));
}

const ascending = (values: number[]) => values.sort((a, b) => a - b);

/** Fewer values than this are too few to tell an outlier. */
const OUTLIER_MIN_VALUES = 5;

/**
 * Splits sorted values into those kept and those far above the rest: more
 * than three interquartile ranges above the third quartile (Tukey's outer
 * fence), and never nearer than half the median, so a group of many equal
 * values does not cast out every other one. Only the high side: a low local
 * salary in a title group is real (an account executive in Latin America),
 * while the misread figures found were all too high. With fewer than five
 * values all are kept.
 */
export function withoutOutliers(sorted: readonly number[]): {
	kept: number[];
	outliers: number[];
} {
	if (sorted.length < OUTLIER_MIN_VALUES) {
		return { kept: [...sorted], outliers: [] };
	}
	const q1 = quantile(sorted, 0.25) as number;
	const q3 = quantile(sorted, 0.75) as number;
	const median = quantile(sorted, 0.5) as number;
	const spread = Math.max(3 * (q3 - q1), median / 2);
	const kept: number[] = [];
	const outliers: number[] = [];
	for (const value of sorted) {
		(value > q3 + spread ? outliers : kept).push(value);
	}
	return { kept, outliers };
}
const ratio = (part: number, whole: number) =>
	whole === 0 ? 0 : Math.round((part / whole) * 1000) / 1000;

type PayRow = {
	jobId: number;
	payMin: number | null;
	payMax: number | null;
	payCurrency: string | null;
	payYearlyUsd: number | null;
};

/** The middle of a stated yearly range, in its own currency. */
function middle(row: PayRow): number | null {
	if (row.payMin !== null && row.payMax !== null) {
		return (row.payMin + row.payMax) / 2;
	}
	return row.payMin ?? row.payMax;
}

function payCoverage(rows: readonly PayRow[]) {
	const byCurrency = new Map<string, number[]>();
	let withPay = 0;
	const usd: number[] = [];
	for (const row of rows) {
		const amount = middle(row);
		if (amount === null) continue;
		withPay += 1;
		const currency = row.payCurrency ?? "unknown";
		const list = byCurrency.get(currency) ?? [];
		list.push(amount);
		byCurrency.set(currency, list);
		if (row.payYearlyUsd !== null) usd.push(row.payYearlyUsd);
	}
	return {
		withPay,
		coverage: ratio(withPay, rows.length),
		medianUsd: quantile(ascending(usd), 0.5),
		byCurrency: [...byCurrency.entries()]
			.map(([currency, amounts]) => {
				const sorted = ascending(amounts);
				return {
					currency,
					postings: sorted.length,
					median: quantile(sorted, 0.5) as number,
					min: Math.round(sorted[0] as number),
					max: Math.round(sorted[sorted.length - 1] as number),
				};
			})
			.sort((a, b) => b.postings - a.postings),
	};
}

type CountRow = PayRow & { source: string };

/** Counts and pay for a group of postings, per source too. */
function groupCount(
	rows: readonly CountRow[],
	cappedSources: ReadonlySet<string>,
) {
	const bySource = new Map<string, CountRow[]>();
	for (const row of rows) {
		const list = bySource.get(row.source) ?? [];
		list.push(row);
		bySource.set(row.source, list);
	}
	const sources = [...bySource.entries()]
		.map(([source, list]) => ({
			source,
			jobs: new Set(list.map((r) => r.jobId)).size,
			postings: list.length,
			atLeast: cappedSources.has(source),
			pay: payCoverage(list),
		}))
		.sort((a, b) => b.postings - a.postings);
	return {
		jobs: new Set(rows.map((r) => r.jobId)).size,
		postings: rows.length,
		atLeast: sources.some((s) => s.atLeast),
		pay: payCoverage(rows),
		sources,
	};
}

// Titles ----------------------------------------------------------------

const ROLE_WORD =
	/\b(engineer|developer|architect|manager|designer|analyst|scientist|administrator|admin|specialist|consultant|lead|director|sre|devops|programmer|writer|recruiter|marketer|executive|representative|officer|head)\b/;

const SENIORITY =
	/\b(senior|sr|jr|junior|(?<!technical )staff|principal|lead(?=\s+[a-z])|mid|mid-level|intermediate|entry[- ]level|associate|i{1,3}|iv|[1-4]|remote|contract|contractor|freelance|full[- ]time|part[- ]time|hybrid|m\/f\/d|f\/m\/d|m\/w\/d|w\/m\/d)\b/g;

/**
 * A job title as a group name: lower case, the part that names the role,
 * without seniority and contract words, with common spellings joined
 * ("Sr. Back-End Engineer II" and "Backend Engineer" are one group).
 */
export function normalizeTitle(title: string): string {
	const lower = title
		.toLowerCase()
		.replaceAll("&", " and ")
		.replaceAll(/[’']/g, "")
		.replaceAll(/\./g, " ");
	const parts = lower
		.split(/\s[-–—|]\s|[|(),:/]|\s@\s|\bat\b/)
		.map((p) => p.trim())
		.filter((p) => p !== "");
	const role = parts.find((p) => ROLE_WORD.test(p)) ?? parts[0] ?? lower;
	return role
		.replaceAll(/\bback[- ]end\b/g, "backend")
		.replaceAll(/\bfront[- ]end\b/g, "frontend")
		.replaceAll(/\bfull[- ]stack\b/g, "fullstack")
		.replaceAll(/\bdev ops\b/g, "devops")
		.replaceAll(/\bsre\b/g, "site reliability engineer")
		.replaceAll(/\bswe\b/g, "software engineer")
		.replaceAll(
			/\bsite reliability engineering\b/g,
			"site reliability engineer",
		)
		.replaceAll(/\bengineer engineer\b/g, "engineer")
		.replaceAll(SENIORITY, " ")
		.replaceAll(/[^a-z0-9+#\s-]/g, " ")
		.replaceAll(/\s+/g, " ")
		.trim();
}

// Skills ----------------------------------------------------------------

/** Skill name and the pattern that finds it in lower-case text. */
export const SKILLS: readonly [string, RegExp][] = [
	["TypeScript", /\btypescript\b/],
	["JavaScript", /\bjavascript\b/],
	["Node.js", /\bnode(\.?js)?\b/],
	["React", /\breact(\.?js)?\b/],
	["Next.js", /\bnext\.?js\b/],
	["Vue", /\bvue(\.?js)?\b/],
	["Angular", /\bangular\b/],
	["Python", /\bpython\b/],
	// "go" is an English word: only in lists, "in Go", or before a role word.
	[
		"Go",
		/\bgolang\b|[,(/]\s*go\b(?!-)|\bgo\s*[,)/]|\b(in|with) go\b(?!-)|\bgo (developer|engineer|programming|language|services|microservices|backend)\b/,
	],
	["Rust", /\brust\b/],
	["Java", /\bjava\b(?!script)/],
	["Kotlin", /\bkotlin\b/],
	["Scala", /\bscala\b/],
	["C#", /\bc#|\.net\b/],
	["C++", /\bc\+\+/],
	["Ruby", /\bruby\b|\brails\b/],
	["PHP", /\bphp\b/],
	["Elixir", /\belixir\b/],
	["Swift", /\bswift\b/],
	["SQL", /\bsql\b/],
	["PostgreSQL", /\bpostgres(ql)?\b/],
	["MySQL", /\bmysql\b/],
	["MongoDB", /\bmongo(db)?\b/],
	["Redis", /\bredis\b/],
	["Elasticsearch", /\belastic(search)?\b|\bopensearch\b/],
	["Kafka", /\bkafka\b/],
	["RabbitMQ", /\brabbitmq\b/],
	["GraphQL", /\bgraphql\b/],
	["gRPC", /\bgrpc\b/],
	["REST APIs", /\brest(ful)?\b(\s+apis?)?/],
	["Microservices", /\bmicro-?services?\b/],
	["AWS", /\baws\b|\bamazon web services\b/],
	["GCP", /\bgcp\b|\bgoogle cloud\b/],
	["Azure", /\bazure\b/],
	["Kubernetes", /\bkubernetes\b|\bk8s\b|\beks\b|\bgke\b|\baks\b/],
	["Docker", /\bdocker\b|\bcontainers?\b/],
	["Terraform", /\bterraform\b|\bopentofu\b/],
	["Pulumi", /\bpulumi\b/],
	["Ansible", /\bansible\b/],
	["Helm", /\bhelm\b/],
	["Argo CD", /\bargo ?cd\b|\bargo\b/],
	["CI/CD", /\bci\/cd\b|\bcontinuous (integration|delivery|deployment)\b/],
	["GitHub Actions", /\bgithub actions\b/],
	["Jenkins", /\bjenkins\b/],
	["GitOps", /\bgitops\b/],
	["Linux", /\blinux\b/],
	["Prometheus", /\bprometheus\b/],
	["Grafana", /\bgrafana\b/],
	["Datadog", /\bdatadog\b/],
	["OpenTelemetry", /\bopentelemetry\b|\botel\b/],
	["Observability", /\bobservability\b/],
	["SRE", /\bsre\b|\bsite reliability\b/],
	["DevOps", /\bdevops\b/],
	["Platform engineering", /\bplatform engineer(ing)?\b/],
	["Incident response", /\bincident (response|management)\b|\bon-?call\b/],
	["Serverless", /\bserverless\b|\blambda\b/],
	["Security", /\bsecurity\b|\bsecops\b|\bdevsecops\b/],
	["Networking", /\bnetworking\b|\btcp\/ip\b|\bdns\b/],
	["Distributed systems", /\bdistributed systems?\b/],
	["Machine learning", /\bmachine learning\b|\bml\b/],
	[
		"LLMs / GenAI",
		/\bllms?\b|\bgenerative ai\b|\bgenai\b|\blarge language models?\b/,
	],
	["AI agents", /\bai agents?\b|\bagentic\b/],
	["Data engineering", /\bdata engineer(ing)?\b|\betl\b|\bdata pipelines?\b/],
	["Spark", /\bspark\b/],
	["Airflow", /\bairflow\b/],
	["Snowflake", /\bsnowflake\b/],
	["dbt", /\bdbt\b/],
	["Temporal", /\btemporal\.io\b|\btemporal workflows?\b/],
	["Bash", /\bbash\b|\bshell scripting\b/],
	["Git", /\bgit\b/],
	["Agile", /\bagile\b|\bscrum\b/],
	["SaaS", /\bsaas\b/],
	["Fintech", /\bfintech\b|\bpayments?\b/],
	["Startup", /\bstart-?ups?\b/],
	["English", /\benglish\b/],
	["Mentoring", /\bmentor(ing|ship)?\b/],
	["Leadership", /\bleadership\b|\bpeople management\b/],
	["Customer-facing", /\bcustomer[- ]facing\b|\bclient[- ]facing\b/],
	["Sales", /\bsales\b/],
	["Figma", /\bfigma\b/],
];

/** The skills a text mentions. */
export function skillsIn(text: string): string[] {
	const lower = text.toLowerCase();
	return SKILLS.filter(([, pattern]) => pattern.test(lower)).map(
		([name]) => name,
	);
}

// Router ----------------------------------------------------------------

export function statsRouter(deps: {
	db: PostgresJsDatabase;
	timeZone: string;
}) {
	const { db } = deps;
	const payColumns = {
		id: postings.id,
		jobId: postings.jobId,
		source: postings.source,
		payMin: postings.payMin,
		payMax: postings.payMax,
		payCurrency: postings.payCurrency,
		payYearlyUsd: postings.payYearlyUsd,
	};

	return {
		bySearch: os.stats.bySearch.handler(async () => {
			const [allRows, linked, searchRows, capped] = await Promise.all([
				db.select(payColumns).from(postings),
				db
					.select({ searchId: searchPostings.searchId, ...payColumns })
					.from(searchPostings)
					.innerJoin(postings, eq(postings.id, searchPostings.postingId)),
				db
					.select({
						id: searches.id,
						identifier: searches.identifier,
						title: searches.title,
					})
					.from(searches)
					.orderBy(asc(searches.id)),
				db
					.selectDistinct({
						searchId: runs.searchId,
						source: sql<string>`split_part(${runs.plugin}, '.', 1)`,
					})
					.from(runs)
					.where(and(isNotNull(runs.searchId), eq(runs.capHit, true))),
			]);
			const cappedBySearch = new Map<number, Set<string>>();
			for (const row of capped) {
				if (row.searchId === null) continue;
				const set = cappedBySearch.get(row.searchId) ?? new Set<string>();
				set.add(row.source);
				cappedBySearch.set(row.searchId, set);
			}
			const linkedBySearch = new Map<number, CountRow[]>();
			for (const row of linked) {
				const list = linkedBySearch.get(row.searchId) ?? [];
				list.push(row);
				linkedBySearch.set(row.searchId, list);
			}
			return {
				searches: searchRows.map((search) => ({
					...search,
					...groupCount(
						linkedBySearch.get(search.id) ?? [],
						cappedBySearch.get(search.id) ?? new Set(),
					),
				})),
				all: groupCount(allRows, new Set()),
			};
		}),

		payByTitle: os.stats.payByTitle.handler(async ({ input }) => {
			const rows = await db
				.select({
					id: postings.id,
					title: postings.title,
					payYearlyUsd: postings.payYearlyUsd,
				})
				.from(postings)
				.where(postingsFilter(input, deps.timeZone));
			const groups = new Map<
				string,
				{ postings: number; pay: { id: number; usd: number }[] }
			>();
			for (const row of rows) {
				const title = normalizeTitle(row.title) || row.title.toLowerCase();
				const group = groups.get(title) ?? { postings: 0, pay: [] };
				group.postings += 1;
				if (row.payYearlyUsd !== null) {
					group.pay.push({ id: row.id, usd: row.payYearlyUsd });
				}
				groups.set(title, group);
			}
			const titles = [...groups.entries()]
				.filter(([, group]) => group.postings >= input.minPostings)
				.map(([title, group]) => {
					const { kept: sorted, outliers } = withoutOutliers(
						ascending(group.pay.map((p) => p.usd)),
					);
					const low = sorted[0] ?? 0;
					const high = sorted.at(-1) ?? 0;
					return {
						title,
						postings: group.postings,
						withPay: sorted.length,
						outliers: outliers.length,
						coverage: ratio(sorted.length, group.postings),
						medianUsd: quantile(sorted, 0.5),
						p75Usd: quantile(sorted, 0.75),
						maxUsd: sorted.length > 0 ? high : null,
						examples: group.pay
							.filter((p) => p.usd >= low && p.usd <= high)
							.sort((a, b) => b.usd - a.usd)
							.slice(0, 3)
							.map((p) => p.id),
					};
				})
				.filter((group) => group.withPay >= input.minWithPay)
				.sort(
					(a, b) =>
						(b.medianUsd ?? -1) - (a.medianUsd ?? -1) ||
						b.postings - a.postings,
				)
				.slice(0, input.limit);
			return {
				postings: rows.length,
				withPay: rows.filter((r) => r.payYearlyUsd !== null).length,
				titles,
			};
		}),

		topSkills: os.stats.topSkills.handler(async ({ input }) => {
			const rows = await db
				.select({
					title: postings.title,
					description: postings.description,
					payYearlyUsd: postings.payYearlyUsd,
				})
				.from(postings)
				.where(postingsFilter(input, deps.timeZone));
			const counts = new Map<string, { postings: number; usd: number[] }>();
			for (const row of rows) {
				for (const skill of skillsIn(`${row.title}\n${row.description}`)) {
					const count = counts.get(skill) ?? { postings: 0, usd: [] };
					count.postings += 1;
					if (row.payYearlyUsd !== null) count.usd.push(row.payYearlyUsd);
					counts.set(skill, count);
				}
			}
			const skills = [...counts.entries()]
				.map(([skill, count]) => ({
					skill,
					postings: count.postings,
					share: ratio(count.postings, rows.length),
					medianUsd: quantile(ascending(count.usd), 0.5),
				}))
				.sort((a, b) => b.postings - a.postings)
				.slice(0, input.limit);
			return { postings: rows.length, skills };
		}),
	};
}
