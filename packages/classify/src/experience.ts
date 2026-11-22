// The fewest years of experience a posting asks for (D70, proposed).

import { evidence, sentences } from "./text.ts";

const WORDS: Record<string, number> = {
	one: 1,
	two: 2,
	three: 3,
	four: 4,
	five: 5,
	six: 6,
	seven: 7,
	eight: 8,
	nine: 9,
	ten: 10,
	eleven: 11,
	twelve: 12,
	fifteen: 15,
};
const NUMBER = `(\\d{1,2}|${Object.keys(WORDS).join("|")})`;
/** "5+ years", "5-7 years", "at least five years", "minimum of 3 yrs". */
const YEARS = new RegExp(
	`\\b${NUMBER}\\s*\\+?\\s*(?:(?:-|–|to)\\s*${NUMBER}\\s*\\+?\\s*)?(?:years?|yrs?)\\b`,
	"gi",
);
/** The sentence must be about experience, not "founded 10 years ago". */
const ABOUT_EXPERIENCE =
	/\b(experience|experienced|background|track record|working (as|in|with)|hands[- ]on)\b/i;
const NOT_EXPERIENCE =
	/\b(ago|old|founded|history|anniversary|for over|vesting|warranty)\b/i;

function toNumber(text: string): number {
	return WORDS[text.toLowerCase()] ?? Number(text);
}

/**
 * The largest of the lowest numbers in sentences about experience: "5+ years
 * of software experience, 2+ with Kubernetes" asks for 5.
 */
export function readYearsMin(description: string): {
	value: number | null;
	evidence?: string;
} {
	let best: { value: number; sentence: string } | null = null;
	for (const sentence of sentences(description)) {
		if (!ABOUT_EXPERIENCE.test(sentence) || NOT_EXPERIENCE.test(sentence)) {
			continue;
		}
		for (const match of sentence.matchAll(YEARS)) {
			const value = toNumber(match[1] ?? "");
			if (!Number.isInteger(value) || value < 1 || value > 25) continue;
			if (!best || value > best.value) best = { value, sentence };
		}
	}
	return best
		? { value: best.value, evidence: evidence(best.sentence) }
		: { value: null };
}
