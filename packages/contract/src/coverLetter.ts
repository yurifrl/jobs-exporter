// The cover letter as a form field (SM9, S66). One label test and one length
// limit for the plan, the text render, the page and the API, so all four
// agree on what a letter field is and how long a letter may be.

/**
 * The most characters a cover letter may have: the same ceiling the driver
 * keeps for page text (`PAGE_TEXT_LIMIT` in `@exporter/submissions`).
 */
export const COVER_LETTER_LIMIT = 20_000;

/**
 * A field label that names a cover letter: `cover letter`, `carta de
 * apresentação` or `carta de motivação`, `lettre de motivation`,
 * `anschreiben`, `motivation letter`. Case- and space-insensitive, and the
 * accented forms are optional so a form that lost them still matches.
 *
 * Not a global regex: `test` keeps no state between calls.
 */
export const COVER_LETTER_LABEL =
	/cover[\s-]*letter|carta\s+de\s+(apresenta[çc][ãa]o|motiva[çc][ãa]o)|lettre\s+de\s+motivation|\banschreiben\b|motivation\s+letter/i;
