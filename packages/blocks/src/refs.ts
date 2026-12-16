/**
 * The grammar of a study block's `why.ref`: what evidence a block claims
 * (ST2, "why.ref grammar"). Each kind has its own pattern, so the block
 * schemas tie a kind to its ref, and `parseRef` reads one back. Whether the
 * evidence exists is the study package's check, not this one.
 */

const SLUG = "[a-z0-9]+(?:-[a-z0-9]+)*";
const ROW_ID = "[1-9][0-9]{0,9}";

export const DEMAND_REF = new RegExp(`^topic:(${SLUG})/demand$`);
export const SOURCE_REF = new RegExp(`^source:(${ROW_ID})$`);
export const MASTERY_REF = new RegExp(`^topic:(${SLUG})/mastery$`);
export const INTERVIEW_REF = new RegExp(
	`^submission:(${ROW_ID})/stage:(${ROW_ID})$`,
);
/** A question the user was asked in an interview, tagged with the topic (ST6). */
export const DEBRIEF_REF = new RegExp(`^debrief:(${ROW_ID})/topic:(${SLUG})$`);

export type WhyRef =
	| { kind: "demand"; topic: string }
	| { kind: "source"; source: number }
	| { kind: "weakness"; topic: string }
	| { kind: "interview"; submission: number; stage: number }
	| { kind: "debrief"; debrief: number; topic: string };

/** The reference a `why.ref` names, or null when it matches no kind. */
export function parseRef(ref: string): WhyRef | null {
	let match = DEMAND_REF.exec(ref);
	if (match?.[1]) return { kind: "demand", topic: match[1] };
	match = SOURCE_REF.exec(ref);
	if (match?.[1]) return { kind: "source", source: Number(match[1]) };
	match = MASTERY_REF.exec(ref);
	if (match?.[1]) return { kind: "weakness", topic: match[1] };
	match = INTERVIEW_REF.exec(ref);
	if (match?.[1] && match[2]) {
		return {
			kind: "interview",
			submission: Number(match[1]),
			stage: Number(match[2]),
		};
	}
	match = DEBRIEF_REF.exec(ref);
	if (match?.[1] && match[2])
		return { kind: "debrief", debrief: Number(match[1]), topic: match[2] };
	return null;
}
