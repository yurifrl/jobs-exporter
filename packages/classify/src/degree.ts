// Whether a posting asks for a degree, and how firmly (D61, proposed).
//
// The skill's rule: drop a role only for a strict requirement, a degree
// "required" with no "or equivalent experience" clause. A degree mentioned
// without saying how firmly is `unknown`, for Jev to decide.

import type { DegreeLevel } from "./attributes.ts";
import { evidence, sentences } from "./text.ts";

/** A sentence about an academic degree, not "a high degree of" or "360-degree". */
const DEGREE =
	/\b(bachelor'?s?|master'?s? degree|masters? in|ph\.? ?d|doctorate|b\.?sc|m\.?sc|b\.?eng|m\.?eng|(b\.?s|m\.?s|b\.?a)\.?( or |\/| in | degree)|(college|university|academic|undergraduate|graduate|4[- ]year|four[- ]year|technical|engineering|cs|computer science|stem) degree|degree (in|from)|degrees? (is |are )?(required|preferred|or)|diploma)\b/i;
/** Words in a degree sentence that let experience count, or make it optional. */
const SOFT =
	/\b(or equivalent|or an equivalent|equivalent (practical |work |professional |industry |relevant )?experience|or related (practical )?experience|or relevant experience|or comparable|or similar|in lieu|preferred|nice to have|a plus|is a bonus|bonus points|not required|not necessary|no degree|degrees? (is |are )?not|optional|or (\d+|several|many) years|or experience|alternatively|self[- ]taught|bootcamp)\b/i;
/** Words that make a degree sentence a firm requirement. */
const STRICT =
	/\b(required|requires|must have|must hold|must possess|is a must|mandatory|minimum (of )?(a )?(bachelor|master|degree)|at minimum|requirement)\b/i;

/** Shorter descriptions may simply leave the requirements out. */
const SHORT_DESCRIPTION = 400;

export function readDegree(description: string): {
	value: DegreeLevel;
	evidence?: string;
} {
	let strict: string | undefined;
	let soft: string | undefined;
	let unclear: string | undefined;
	for (const sentence of sentences(description)) {
		if (!DEGREE.test(sentence)) continue;
		if (SOFT.test(sentence)) soft ??= sentence;
		else if (STRICT.test(sentence)) strict ??= sentence;
		else unclear ??= sentence;
	}
	// An "or equivalent" anywhere softens a requirement stated elsewhere.
	if (soft) return { value: "soft", evidence: evidence(soft) };
	if (strict) return { value: "strict", evidence: evidence(strict) };
	if (unclear) return { value: "unknown", evidence: evidence(unclear) };
	if (description.length < SHORT_DESCRIPTION) return { value: "unknown" };
	return { value: "none" };
}
