// The workplace reader. See "Readers" in docs/designs/exporter-v1.md.

import type { Workplace } from "../shape.ts";

export type WorkplaceHints = {
	/** A structured label from the source, such as LinkedIn's "Remote" or "On-site". */
	label?: string | null;
	/** A structured remote flag from the source. */
	remote?: boolean | null;
	/** The location as the source wrote it. */
	locationText?: string | null;
};

// Hybrid first: "Hybrid remote" is hybrid. Portuguese forms included.
const PATTERNS: readonly [Workplace, RegExp][] = [
	["hybrid", /\b(hybrid|h[ií]brid[oa])\b/i],
	["remote", /\b(remote|remot[oa]|work from home|wfh|home office)\b/i],
	["onsite", /\b(on[- ]?site|in[- ]office|presencial)\b/i],
];

/**
 * Structured fields first (the label, then the remote flag), then the
 * location text. `unknown` when nothing says.
 */
export function readWorkplace(hints: WorkplaceHints): Workplace {
	const fromLabel = matchText(hints.label);
	if (fromLabel) return fromLabel;
	if (hints.remote === true) return "remote";
	return matchText(hints.locationText) ?? "unknown";
}

function matchText(text: string | null | undefined): Workplace | null {
	if (!text) return null;
	for (const [workplace, pattern] of PATTERNS) {
		if (pattern.test(text)) return workplace;
	}
	return null;
}
