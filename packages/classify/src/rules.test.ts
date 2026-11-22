import { describe, expect, it } from "vitest";
import type { ClassifyInput } from "./attributes.ts";
import { readDegree } from "./degree.ts";
import { readYearsMin } from "./experience.ts";
import { readHiringModel } from "./hiring.ts";
import { brazilVerdict, classifyByRules } from "./rules.ts";
import { readSkills } from "./skills.ts";
import { readTimezone } from "./timezone.ts";
import { readRoleFamily, readSeniority } from "./title.ts";

const LONG = " We build reliable systems and care about our people.".repeat(10);

describe("readDegree", () => {
	it.each([
		["Bachelor's degree in Computer Science required.", "strict"],
		["BS in Computer Science or a related field is a must.", "strict"],
		["Bachelor's degree in Computer Science or equivalent experience.", "soft"],
		["A degree in engineering is preferred.", "soft"],
		["BS/MS in CS, or 5 years of experience instead.", "soft"],
		[
			"Bachelor's degree required.\nEquivalent practical experience is also accepted: degree or equivalent.",
			"soft",
		],
		["Bachelor's degree in Computer Science.", "unknown"],
	] as const)("%s -> %s", (text, expected) => {
		expect(readDegree(text + LONG).value).toBe(expected);
	});

	it("says none for a long description that never asks", () => {
		expect(readDegree(`5+ years running Kubernetes.${LONG}`).value).toBe(
			"none",
		);
	});

	it("is unknown for a short description that never asks", () => {
		expect(readDegree("Run Kubernetes.").value).toBe("unknown");
	});

	it("ignores degrees that are not academic", () => {
		expect(
			readDegree(`You work with a high degree of autonomy.${LONG}`).value,
		).toBe("none");
		expect(readDegree(`We give 360-degree feedback.${LONG}`).value).toBe(
			"none",
		);
		expect(readDegree(`Scrum Master experience helps.${LONG}`).value).toBe(
			"none",
		);
	});

	it("keeps the sentence as evidence", () => {
		expect(
			readDegree(`About us.\nBachelor's degree required.${LONG}`).evidence,
		).toBe("Bachelor's degree required.");
	});
});

describe("readHiringModel", () => {
	it.each([
		["We hire globally through Deel.", "eor"],
		["You will be employed via our employer of record.", "eor"],
		["This is an independent contractor role.", "contractor"],
		["B2B contract, paid monthly in USD.", "contractor"],
		["Rate: $90/hr.", "contractor"],
		["Full-time employee with stock options.", "employee"],
		["We are a people-first company.", "unknown"],
		["We build force multiplier tools for people.", "unknown"],
	] as const)("%s -> %s", (text, expected) => {
		expect(readHiringModel(text).value).toBe(expected);
	});
});

describe("readSeniority", () => {
	it.each([
		["Senior Site Reliability Engineer", "senior"],
		["Sr. SRE", "senior"],
		["Staff Platform Engineer", "staff"],
		["Senior Staff Software Engineer", "staff"],
		["Principal Engineer, Infrastructure", "principal"],
		["Engineering Manager, Platform", "manager"],
		["Head of Infrastructure", "director"],
		["Junior DevOps Engineer", "junior"],
		["Software Engineer II", "mid"],
		["Software Engineer III", "senior"],
		["DevOps Intern", "intern"],
		["Site Reliability Engineer", "unknown"],
		["International Sales Rep", "unknown"],
	] as const)("%s -> %s", (title, expected) => {
		expect(readSeniority(title)).toBe(expected);
	});
});

describe("readRoleFamily", () => {
	it.each([
		["Senior Site Reliability Engineer", "sre"],
		["Staff SRE", "sre"],
		["Platform Engineer", "platform"],
		["ML Platform Engineer", "ai-infra"],
		["AI Agent Infrastructure Engineer", "ai-infra"],
		["MLOps Engineer", "ai-infra"],
		["DevOps Engineer", "devops"],
		["Cloud Infrastructure Engineer", "infrastructure"],
		["Security Engineer", "security"],
		["Senior Data Engineer", "data"],
		["Machine Learning Engineer", "ml"],
		["Senior Backend Engineer (Go)", "backend"],
		["Full Stack Developer", "fullstack"],
		["Frontend Engineer", "frontend"],
		["iOS Engineer", "mobile"],
		["QA Automation Engineer", "qa"],
		["Account Executive", "other"],
	] as const)("%s -> %s", (title, expected) => {
		expect(readRoleFamily(title)).toBe(expected);
	});
});

describe("readYearsMin", () => {
	it.each([
		["5+ years of experience with Kubernetes.", 5],
		["At least seven years of professional experience.", 7],
		["3-5 years experience in SRE.", 3],
		["8+ years of software experience.\n2+ years hands-on with Terraform.", 8],
		["We were founded 10 years ago and have experience.", null],
		["Kubernetes experience.", null],
	] as const)("%s -> %s", (text, expected) => {
		expect(readYearsMin(text).value).toBe(expected);
	});
});

describe("readTimezone", () => {
	it.each([
		["You must overlap with UTC-3 to UTC+1 working hours.", -3, 1],
		["Working hours: 9am-5pm EST.", -5, -5],
		["Core hours between PST and EST.", -8, -5],
		["We need ±3 hours of CET.", -2, 4],
		["You must work in US time zones.", -8, -5],
		["Candidates in LATAM time zones are welcome.", -6, -3],
		["Must be available GMT+5:30 business hours.", 5.5, 5.5],
	] as const)("%s -> %s..%s", (text, min, max) => {
		const tz = readTimezone(text);
		expect([tz.min, tz.max]).toEqual([min, max]);
	});

	it("does not take ET outside a sentence about time", () => {
		expect(readTimezone("We use ET to mean extra time.").min).toBe(null);
	});

	it("is null when nothing is said", () => {
		expect(readTimezone("Fully remote.").min).toBe(null);
	});
});

describe("readSkills", () => {
	it("finds canonical names", () => {
		expect(
			readSkills(
				"Run EKS with ArgoCD and Helm charts; write Terraform and Python; we use Go, Rust and Prometheus. On-call rotation with SLOs.",
			),
		).toEqual([
			"argocd",
			"go",
			"helm",
			"incident-response",
			"kubernetes",
			"prometheus",
			"python",
			"rust",
			"slo",
			"terraform",
		]);
	});

	it("ignores ordinary words", () => {
		expect(
			readSkills(
				"Take the helm, go further, rust never sleeps. Let's go to the chef's spark.",
			),
		).toEqual([]);
	});

	it("covers the wider market the stats compare (D69: the one skill list)", () => {
		expect(
			readSkills(
				"React and Next.js frontend, Node.js APIs over GraphQL and gRPC, SQL, CI/CD, Agile, fluent English, mentoring.",
			),
		).toEqual([
			"agile",
			"ci-cd",
			"english",
			"graphql",
			"grpc",
			"mentoring",
			"nextjs",
			"nodejs",
			"react",
			"sql",
		]);
		expect(readSkills("Experience with GenAI and ML systems.")).toEqual([
			"llm",
			"machine-learning",
		]);
	});

	it("does not read JavaScript as Java", () => {
		expect(readSkills("JavaScript and TypeScript.")).toEqual([
			"javascript",
			"typescript",
		]);
	});
});

describe("brazilVerdict", () => {
	it.each([
		["remote", "worldwide", "unknown", "yes"],
		["remote", "latam", "unknown", "yes"],
		["remote", "brazil-ok", "unknown", "yes"],
		["onsite", "brazil-ok", "unknown", "yes"],
		["remote", "us-only", "eor", "no"],
		["remote", "eu-only", "unknown", "no"],
		["hybrid", "unknown", "unknown", "no"],
		["onsite", "worldwide", "unknown", "no"],
		["remote", "unknown", "unknown", "unverified"],
		["unknown", "unknown", "unknown", "unverified"],
	] as const)(
		"%s, %s, %s -> %s",
		(workplace, remoteScope, hiringModel, expected) => {
			expect(
				brazilVerdict({ workplace, remoteScope, hiringModel }).verdict,
			).toBe(expected);
		},
	);

	it("mentions employer of record wording when unverified", () => {
		expect(
			brazilVerdict({
				workplace: "remote",
				remoteScope: "unknown",
				hiringModel: "eor",
			}).reason,
		).toContain("employer of record");
	});
});

describe("classifyByRules", () => {
	const input: ClassifyInput = {
		title: "Staff Site Reliability Engineer",
		company: "Example",
		locationText: "Remote - LATAM",
		workplace: "remote",
		remoteScope: "latam",
		description: [
			"We are hiring a Staff SRE.",
			"8+ years of experience running Kubernetes in production.",
			"Bachelor's degree in Computer Science or equivalent experience.",
			"We hire as contractors through Deel.",
			"You should overlap with UTC-3 to UTC+0 working hours.",
			"Tools: Terraform, ArgoCD, Prometheus, Go.",
		].join("\n"),
	};

	it("fills every attribute with its evidence", () => {
		const c = classifyByRules(input);
		expect(c).toMatchObject({
			workplace: "remote",
			remoteScope: "latam",
			degree: "soft",
			hiringModel: "eor",
			seniority: "staff",
			roleFamily: "sre",
			yearsMin: 8,
			tzMin: -3,
			tzMax: 0,
			brazil: "yes",
		});
		expect(c.skills).toEqual([
			"argocd",
			"go",
			"kubernetes",
			"prometheus",
			"sre",
			"terraform",
		]);
		expect(c.evidence.degree).toBe(
			"Bachelor's degree in Computer Science or equivalent experience.",
		);
		expect(c.evidence.remoteScope).toBe("Location: Remote - LATAM");
		expect(c.by.degree).toBe("rules");
		expect(c.confidence).toEqual({});
	});
});
