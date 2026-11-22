// Splitting a description into the sentences the readers look at.

/** The most of a sentence kept as evidence. */
const EVIDENCE_LENGTH = 240;

/**
 * The sentences and list items of a plain-text description, trimmed, in
 * order. A line break ends one, as do `.`, `!` and `?` before a space.
 */
export function sentences(text: string): string[] {
	return text
		.replaceAll(/[’‘`]/g, "'")
		.split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9•*-])/)
		.map((s) => s.replace(/^[\s•*·–-]+/, "").trim())
		.filter((s) => s !== "");
}

/** A sentence cut to evidence length. */
export function evidence(sentence: string): string {
	const flat = sentence.replaceAll(/\s+/g, " ").trim();
	return flat.length <= EVIDENCE_LENGTH
		? flat
		: `${flat.slice(0, EVIDENCE_LENGTH - 1)}…`;
}
