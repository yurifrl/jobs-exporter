// The first tier of the classifier (D70, proposed): pattern readers over the
// title and description. Free, repeatable, and run on every posting. What
// they leave `unknown` is what Jev is asked about (jev.ts).

import type {
	BrazilVerdict,
	Classification,
	ClassifyInput,
	HiringModel,
	RemoteScope,
	Workplace,
} from "./attributes.ts";
import { readDegree } from "./degree.ts";
import { readYearsMin } from "./experience.ts";
import { readHiringModel } from "./hiring.ts";
import { readSkills } from "./skills.ts";
import { evidence } from "./text.ts";
import { readTimezone } from "./timezone.ts";
import { readRoleFamily, readSeniority } from "./title.ts";

export function classifyByRules(input: ClassifyInput): Classification {
	const degree = readDegree(input.description);
	const hiring = readHiringModel(input.description);
	const years = readYearsMin(input.description);
	const timezone = readTimezone(input.description);
	const location = input.locationText
		? evidence(`Location: ${input.locationText}`)
		: undefined;

	const classification: Classification = {
		workplace: input.workplace,
		remoteScope: input.remoteScope,
		degree: degree.value,
		hiringModel: hiring.value,
		seniority: readSeniority(input.title),
		roleFamily: readRoleFamily(input.title),
		yearsMin: years.value,
		tzMin: timezone.min,
		tzMax: timezone.max,
		skills: readSkills(`${input.title}\n${input.description}`),
		brazil: "unverified",
		brazilReason: "",
		evidence: {
			...(location && { workplace: location, remoteScope: location }),
			...(degree.evidence && { degree: degree.evidence }),
			...(hiring.evidence && { hiringModel: hiring.evidence }),
			...(years.evidence && { yearsMin: years.evidence }),
			...(timezone.evidence && { timezone: timezone.evidence }),
			seniority: evidence(`Title: ${input.title}`),
			roleFamily: evidence(`Title: ${input.title}`),
		},
		by: {
			workplace: "rules",
			remoteScope: "rules",
			degree: "rules",
			hiringModel: "rules",
			seniority: "rules",
			roleFamily: "rules",
			yearsMin: "rules",
			timezone: "rules",
		},
		confidence: {},
	};
	return withBrazilVerdict(classification);
}

const OPEN_SCOPES: Partial<Record<RemoteScope, string>> = {
	"brazil-ok": "the posting names Brazil or Latin America",
	latam: "it hires across Latin America",
	americas: "it hires across the Americas",
	worldwide: "it hires worldwide",
};
const CLOSED_SCOPES: Partial<Record<RemoteScope, string>> = {
	"us-only": "it hires only in the US",
	"eu-only": "it hires only in Europe or the UK",
	other: "it hires only in places that leave Brazil out",
};

/**
 * Whether the user, who lives in Brazil, can be hired, by the skill's lenient
 * rule: `no` only when the posting says so plainly; `unverified` when it
 * does not say. Brazil is fixed here until the profile (v2) holds it.
 */
export function brazilVerdict(facts: {
	workplace: Workplace;
	remoteScope: RemoteScope;
	hiringModel: HiringModel;
}): { verdict: BrazilVerdict; reason: string } {
	const open = OPEN_SCOPES[facts.remoteScope];
	if (facts.remoteScope === "brazil-ok" && open) {
		return { verdict: "yes", reason: open };
	}
	if (facts.workplace === "onsite" || facts.workplace === "hybrid") {
		return {
			verdict: "no",
			reason: `${facts.workplace === "onsite" ? "on-site" : "hybrid"} outside Brazil`,
		};
	}
	if (open) return { verdict: "yes", reason: open };
	const closed = CLOSED_SCOPES[facts.remoteScope];
	if (closed) return { verdict: "no", reason: closed };
	const hint =
		facts.hiringModel === "eor" || facts.hiringModel === "contractor"
			? `; it hires through ${facts.hiringModel === "eor" ? "an employer of record" : "contracts"}, which usually allows Brazil`
			: "";
	return {
		verdict: "unverified",
		reason: `the posting does not say where it hires${hint}; check the description`,
	};
}

/** The classification with `brazil` and `brazilReason` worked out again. */
export function withBrazilVerdict(c: Classification): Classification {
	const { verdict, reason } = brazilVerdict(c);
	return { ...c, brazil: verdict, brazilReason: reason };
}
