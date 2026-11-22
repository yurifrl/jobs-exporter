// The UTC offsets a posting asks candidates to work in (D69, proposed). The
// skill uses time zone only to rank roles (about ±3 hours of GMT-3), never
// to drop one, so a missed mention costs little.

import { evidence, sentences } from "./text.ts";

/** Offsets in hours, standard time. Upper case in the text only. */
const ABBREVIATIONS: Record<string, number> = {
	HST: -10,
	AKST: -9,
	PST: -8,
	PDT: -8,
	PT: -8,
	MST: -7,
	MDT: -7,
	MT: -7,
	CST: -6,
	CDT: -6,
	CT: -6,
	EST: -5,
	EDT: -5,
	ET: -5,
	BRT: -3,
	ART: -3,
	GMT: 0,
	UTC: 0,
	WET: 0,
	BST: 0,
	CET: 1,
	CEST: 1,
	EET: 2,
	EEST: 2,
	MSK: 3,
	GST: 4,
	IST: 5.5,
	SGT: 8,
	JST: 9,
	AEST: 10,
	NZST: 12,
};

/** Named regions, as the offsets they span. */
const REGIONS: [RegExp, number, number][] = [
	[/\b(brazil|brasil|brazilian) (time|hours)\b/i, -3, -3],
	[/\b(latam|latin america|south america)n? (time ?zones?|hours)\b/i, -6, -3],
	[/\b(americas|north and south america)n? (time ?zones?|hours)\b/i, -8, -3],
	[
		/\b(us|u\.s\.|united states|american|north american?) (time ?zones?|hours|business hours|working hours)\b/i,
		-8,
		-5,
	],
	[/\b(pacific|mountain|central|eastern) (standard )?time\b/i, -8, -5],
	[
		/\b(europe|european|emea|cet|central european) (time ?zones?|hours|business hours|working hours)\b/i,
		0,
		2,
	],
	[/\b(apac|asia[- ]pacific|asian) (time ?zones?|hours)\b/i, 5.5, 12],
];

/** A sentence about when to work, so "ET" means a time zone there. */
const ABOUT_TIME =
	/\b(time ?zones?|timezone|hours|overlap|working|business|between|available|am|pm|core|schedule|based in|±|\+\/-|plus or minus)\b|±/i;

const OFFSET = /\b(?:UTC|GMT)\s*([+\-−–]\s*\d{1,2}(?:[:.]\d{2})?)/gi;
const ABBREVIATION = new RegExp(
	`\\b(${Object.keys(ABBREVIATIONS).join("|")})\\b`,
	"g",
);
/** "±3 hours of EST", "+/- 2 hours", "within 3 hours of". */
const WINDOW =
	/(?:±|\+\/-|plus or minus|within)\s*(\d{1,2})\s*(?:hours?|hrs?)/i;

function parseOffset(text: string): number {
	const clean = text.replaceAll(/\s/g, "").replace(/[−–]/, "-");
	const [hours, minutes] = clean.split(/[:.]/);
	const h = Number(hours);
	const m = Number(minutes ?? 0) / 60;
	return h < 0 || clean.startsWith("-") ? h - m : h + m;
}

export function readTimezone(description: string): {
	min: number | null;
	max: number | null;
	evidence?: string;
} {
	for (const sentence of sentences(description)) {
		const offsets: number[] = [];
		for (const [pattern, from, to] of REGIONS) {
			if (pattern.test(sentence)) offsets.push(from, to);
		}
		if (ABOUT_TIME.test(sentence)) {
			for (const match of sentence.matchAll(OFFSET)) {
				offsets.push(parseOffset(match[1] ?? "0"));
			}
			const withoutOffsets = sentence.replaceAll(OFFSET, " ");
			for (const match of withoutOffsets.matchAll(ABBREVIATION)) {
				const offset = ABBREVIATIONS[match[1] ?? ""];
				if (offset !== undefined) offsets.push(offset);
			}
		}
		const valid = offsets.filter((o) => o >= -12 && o <= 14);
		if (valid.length === 0) continue;
		let min = Math.min(...valid);
		let max = Math.max(...valid);
		const window = WINDOW.exec(sentence);
		if (window) {
			const hours = Number(window[1]);
			if (hours > 0 && hours <= 8) {
				min -= hours;
				max += hours;
			}
		}
		return { min, max, evidence: evidence(sentence) };
	}
	return { min: null, max: null };
}
