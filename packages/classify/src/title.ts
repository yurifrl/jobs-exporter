// Seniority and role family, read from the title (D61, proposed). Role
// family groups titles the way the skill's "Roles wanted" does: SRE,
// platform, AI agent infrastructure, and the rest.

import type { RoleFamily, Seniority } from "./attributes.ts";

/** Checked in order: the first match wins, so "Senior Staff" is staff. */
const SENIORITY: [Seniority, RegExp][] = [
	["director", /\b(director|head of|vp|vice president|cto|chief)\b/i],
	["manager", /\b(manager|engineering management|em)\b/i],
	["principal", /\b(principal|distinguished|fellow|architect)\b/i],
	["staff", /\b(staff|level ?(6|vi)|l6|e6|iv)\b/i],
	["lead", /\b(lead|tech lead|team lead)\b/i],
	["senior", /\b(senior|sr\.?|snr|level ?(5|v)|l5|e5|iii)\b/i],
	[
		"intern",
		/\b(intern|internship|trainee|apprentice|estagi[aá]rio|est[aá]gio)\b/i,
	],
	[
		"junior",
		/\b(junior|jr\.?|entry[- ]level|graduate|associate|level ?(1|i)|i)\b/i,
	],
	["mid", /\b(mid[- ]?level|mid|intermediate|pleno|level ?(2|3|ii)|ii)\b/i],
];

/** Checked in order: "ML Platform Engineer" is ai-infra before platform. */
const FAMILY: [RoleFamily, RegExp][] = [
	[
		"ai-infra",
		/\b((ai|ml|llm|machine learning|gpu|inference|model|agent|agentic)[- ](infrastructure|infra|platform|ops|systems|serving|reliability)|mlops|llmops|ai ?ops)\b/i,
	],
	[
		"sre",
		/\b(site reliability|sre|reliability engineer|production engineer)\b/i,
	],
	[
		"platform",
		/\b(platform|developer experience|devex|developer productivity)\b/i,
	],
	["devops", /\b(devops|dev ops|devsecops|build|release|ci\/cd)\b/i],
	[
		"infrastructure",
		/\b(infrastructure|infra|cloud|systems engineer|kubernetes|network|linux|operations engineer|observability)\b/i,
	],
	["security", /\b(security|secops|appsec|cyber|iam)\b/i],
	[
		"data",
		/\b(data engineer|data platform|analytics engineer|database|dba|etl|data infrastructure)\b/i,
	],
	[
		"ml",
		/\b(machine learning|ml|ai engineer|ai|data scientist|research scientist|research engineer|nlp|computer vision)\b/i,
	],
	["mobile", /\b(mobile|ios|android|flutter|react native)\b/i],
	["frontend", /\b(front[- ]?end|ui engineer|web developer)\b/i],
	["fullstack", /\b(full[- ]?stack)\b/i],
	["qa", /\b(qa|quality|test|sdet|automation engineer)\b/i],
	[
		"backend",
		/\b(back[- ]?end|server|api|software engineer|software developer|developer|programmer|golang|go engineer|elixir|rust|java|python|node)\b/i,
	],
];

export function readSeniority(title: string): Seniority {
	for (const [value, pattern] of SENIORITY) {
		if (pattern.test(title)) return value;
	}
	return "unknown";
}

export function readRoleFamily(title: string): RoleFamily {
	for (const [value, pattern] of FAMILY) {
		if (pattern.test(title)) return value;
	}
	return "other";
}
