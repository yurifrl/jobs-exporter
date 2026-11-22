// The skills the app looks for in a posting's title and description:
// `stats.topSkills` counts them and the `skill` posting filter finds them.

import { postings } from "@exporter/postings";
import { type SQL, sql } from "drizzle-orm";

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

/** The skill of that name, ignoring case; undefined when there is none. */
export function findSkill(name: string): string | undefined {
	const lower = name.trim().toLowerCase();
	return SKILLS.find(([skill]) => skill.toLowerCase() === lower)?.[0];
}

/**
 * JavaScript's `\b` for Postgres. Postgres's own word boundary (`\y`) takes
 * accented letters as letters and JavaScript's does not ("prévue" has the
 * word "vue" in JavaScript only), so the boundary is spelled out with ASCII
 * word characters, and the list finds the postings `skillsIn` counted.
 */
const WORD = "[a-z0-9_]";
const BOUNDARY = `(?:(?<!${WORD})(?=${WORD})|(?<=${WORD})(?!${WORD}))`;

/**
 * Postings whose title or description mentions the skill, as `skillsIn`
 * finds it: the same pattern, run in Postgres. Undefined when there is no
 * skill of that name.
 */
export function skillFilter(name: string): SQL | undefined {
	const skill = findSkill(name);
	const pattern = SKILLS.find(([s]) => s === skill)?.[1];
	if (pattern === undefined) return undefined;
	const postgres = pattern.source.replaceAll("\\b", BOUNDARY);
	return sql`lower(${postings.title} || E'\n' || ${postings.description}) ~ ${postgres}`;
}
