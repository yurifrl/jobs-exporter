// How the company hires: as an employee, a contractor, or through an
// employer of record (D69, proposed). Contractor and employer-of-record
// wording usually means Brazil can be hired.

import type { HiringModel } from "./attributes.ts";
import { evidence, sentences } from "./text.ts";

const EOR =
	/\b(employer of record|eor|peo|deel|oyster ?hr|papaya global|velocity global|globalization partners|rippling eor|omnipresent)\b|\bremote\.com\b/i;
const CONTRACTOR =
	/\b(independent contractor|as an? contractor|contractor (role|position|basis|agreement)|(contract|freelance|consulting) (role|position|basis|engagement|opportunity)|b2b( contract)?|1099|freelancer?|contract[- ]to[- ]hire|fixed[- ]term contract|hourly rate|per hour|pj)\b|\/(hr|hour)\b/i;
const EMPLOYEE =
	/\b(full[- ]time employee|full[- ]time,? permanent|permanent (role|position|contract|employment)|w-?2\b|clt\b|employment contract|stock options|equity (package|grant)|401\(?k\)?|paid (time off|parental leave)|pension)\b/i;

export function readHiringModel(description: string): {
	value: HiringModel;
	evidence?: string;
} {
	const all = sentences(description);
	for (const [value, pattern] of [
		["eor", EOR],
		["contractor", CONTRACTOR],
		["employee", EMPLOYEE],
	] as const) {
		const found = all.find((s) => pattern.test(s));
		if (found) return { value, evidence: evidence(found) };
	}
	return { value: "unknown" };
}
