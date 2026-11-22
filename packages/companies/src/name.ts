// The company name key. See "The company name key (S35)" in
// docs/designs/submission-manager-sm1.md.

const LEGAL_SUFFIXES: ReadonlySet<string> = new Set([
	"inc",
	"incorporated",
	"llc",
	"ltd",
	"limited",
	"corp",
	"corporation",
	"co",
	"gmbh",
	"ag",
	"bv",
	"plc",
	"sa",
	"ltda",
]);

/** The name has no letter or digit, so it has no key. */
export class EmptyCompanyNameError extends Error {
	constructor(name: string) {
		super(`The company name ${JSON.stringify(name)} has no letter or digit.`);
		this.name = "EmptyCompanyNameError";
	}
}

/**
 * Turns a company name into the key two spellings of one company share:
 * "Acme, Inc.", "ACME" and "Acme Co., Ltd." all give `acme`. Throws
 * `EmptyCompanyNameError` when nothing is left.
 */
export function companyNameKey(name: string): string {
	const spaced = name
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.replaceAll("&", " and ")
		.replace(/[.'’]/g, "")
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
	if (spaced === "") throw new EmptyCompanyNameError(name);

	const words = spaced.split(" ");
	while (
		words.length > 0 &&
		LEGAL_SUFFIXES.has(words[words.length - 1] ?? "")
	) {
		words.pop();
	}
	// A name made only of suffix words keeps them.
	return words.length === 0 ? spaced : words.join(" ");
}
