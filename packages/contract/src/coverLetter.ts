// The cover letter as a form field (SM9, S66). One label test and one length
// limit for the plan, the text render, the page and the API, so all four
// agree on what a letter field is and how long a letter may be.

/**
 * The most characters a cover letter may have: the same ceiling the driver
 * keeps for page text (`PAGE_TEXT_LIMIT` in `@exporter/submissions`).
 */
export const COVER_LETTER_LIMIT = 20_000;

/**
 * The label names, each whole: `cover letter`, `carta de apresentação` or
 * `carta de motivação`, `lettre de motivation`, `anschreiben`,
 * `motivation letter`. Case- and space-insensitive, and the accented forms are
 * optional so a form that lost them still matches.
 */
const THE_LETTER =
	/\bcover[\s-]*letter\b|\bcarta\s+de\s+(apresenta[çc][ãa]o|motiva[çc][ãa]o)\b|\blettre\s+de\s+motivation\b|\banschreiben\b|\bmotivation\s+letter\b/i;

/** A label that names a link to the letter rather than the letter itself. */
const A_LINK = /\burl\b|\blink\b|https?:|www\./i;

/**
 * Whether a field label names the cover letter itself. A label that also says
 * url or link names where the letter is kept, which is not the letter: filling
 * it with the text would put a letter in a link field.
 *
 * Neither regex is global: `test` keeps no state between calls.
 */
export function isCoverLetterLabel(label: string): boolean {
	return THE_LETTER.test(label) && !A_LINK.test(label);
}
