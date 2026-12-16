// What the classifier says about a posting (D70, proposed): the filterable
// facts the job-searching skill reads from every posting, one typed value
// each, with the sentence it came from and what produced it.
//
// The job stores facts; fit is a filter over them. The one exception is the
// `brazil` verdict, which compares the facts with the user's location until the
// profile (v2) holds it. See `brazilVerdict` in rules.ts.

/** Bump when a rule or a question changes, so `classifyPending` redoes old rows. */
export const CLASSIFIER_VERSION = 2;

/**
 * The format the classifier ingests: a stored posting's text and the facts
 * the store already worked out. Any package that has postings fills it; the
 * classifier never reads the postings table itself.
 */
export type ClassifyInput = {
	title: string;
	company: string;
	locationText: string | null;
	workplace: Workplace;
	/** Where it hires, as the postings store read it (D60). */
	remoteScope: RemoteScope;
	/** Plain text. Written by a third party. */
	description: string;
};

export const WORKPLACES = ["remote", "hybrid", "onsite", "unknown"] as const;
export type Workplace = (typeof WORKPLACES)[number];

/** The same list as `REMOTE_SCOPES` in `@exporter/postings`. */
export const REMOTE_SCOPES = [
	"worldwide",
	"americas",
	"latam",
	"brazil-ok",
	"us-only",
	"eu-only",
	"other",
	"unknown",
] as const;
export type RemoteScope = (typeof REMOTE_SCOPES)[number];

/**
 * `yes`: open to Brazil. `no`: the posting says plainly it is not (an
 * explicit region that leaves Brazil out, or on-site or hybrid elsewhere).
 * `unverified`: nothing says either way; the lenient filter keeps it.
 */
export const BRAZIL_VERDICTS = ["yes", "no", "unverified"] as const;
export type BrazilVerdict = (typeof BRAZIL_VERDICTS)[number];

/**
 * `strict`: a degree is required with no "or equivalent experience" way in.
 * `soft`: asked for, but experience counts, or only preferred. `none`: the
 * description does not ask for one.
 */
export const DEGREE_LEVELS = ["strict", "soft", "none", "unknown"] as const;
export type DegreeLevel = (typeof DEGREE_LEVELS)[number];

/** `eor`: hired through an employer of record (Deel, Remote.com, ...), which usually allows Brazil. */
export const HIRING_MODELS = [
	"employee",
	"contractor",
	"eor",
	"unknown",
] as const;
export type HiringModel = (typeof HIRING_MODELS)[number];

export const SENIORITIES = [
	"intern",
	"junior",
	"mid",
	"senior",
	"staff",
	"principal",
	"lead",
	"manager",
	"director",
	"unknown",
] as const;
export type Seniority = (typeof SENIORITIES)[number];

export const ROLE_FAMILIES = [
	"sre",
	"platform",
	"devops",
	"infrastructure",
	"ai-infra",
	"security",
	"data",
	"ml",
	"backend",
	"fullstack",
	"frontend",
	"mobile",
	"qa",
	"other",
] as const;
export type RoleFamily = (typeof ROLE_FAMILIES)[number];

/** What produced an attribute's value. */
export type ClassifiedBy = "rules" | "jev";

/** The attributes that carry evidence and a producer. */
export const ATTRIBUTES = [
	"workplace",
	"remoteScope",
	"degree",
	"hiringModel",
	"seniority",
	"roleFamily",
	"yearsMin",
	"timezone",
] as const;
export type Attribute = (typeof ATTRIBUTES)[number];

export type Classification = {
	workplace: Workplace;
	remoteScope: RemoteScope;
	degree: DegreeLevel;
	hiringModel: HiringModel;
	seniority: Seniority;
	roleFamily: RoleFamily;
	/** The fewest years of experience asked for; null when none is stated. */
	yearsMin: number | null;
	/** UTC offsets in hours the role accepts; both null when none is stated. */
	tzMin: number | null;
	tzMax: number | null;
	/** Canonical skill and tool names the description mentions, sorted. */
	skills: string[];
	brazil: BrazilVerdict;
	/** One line on why `brazil` is what it is. */
	brazilReason: string;
	/** The sentence each attribute came from, when there is one. */
	evidence: Partial<Record<Attribute, string>>;
	by: Partial<Record<Attribute, ClassifiedBy>>;
	/** Jev's confidence in each value it gave. */
	confidence: Partial<Record<Attribute, number>>;
};
