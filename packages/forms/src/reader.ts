// What every reader takes and gives (docs/designs/submission-manager-sm4.md).
// The package makes no HTTP connection itself: each reader receives `http`,
// which the API passes in from the one place the repository allows
// connections (`packages/sources/src/http.ts`, the access rule).

/** What a form field asks for: the nine types of a submission's fields. */
export type FieldType =
	| "text"
	| "long_text"
	| "choice"
	| "multi_choice"
	| "yes_no"
	| "date"
	| "link"
	| "file"
	| "money";

/** A field the form asks for, proposed and not yet on the submission. */
export type ProposedField = {
	label: string;
	type: FieldType;
	required: boolean;
	hint: string | null;
	/** For `choice` and `multi_choice`; empty otherwise. */
	options: string[];
};

export type FormRead = {
	reader: "greenhouse" | "html" | "linkedin";
	mode: "api" | "browser" | "link_only";
	fields: ProposedField[];
	/** Why there are no fields, or what was skipped. */
	note: string | null;
};

/** Sends one request. The API gives the readers its checked `fetch`. */
export type Http = (
	input: string | URL,
	init?: RequestInit,
) => Promise<Response>;

export type ReaderDeps = {
	http: Http;
	/** Where Firecrawl Local is; null when it is not configured. */
	firecrawl: { url: string; token: string | null } | null;
};

export type FormReader = {
	name: FormRead["reader"];
	matches(url: URL): boolean;
	read(url: URL, deps: ReaderDeps): Promise<FormRead>;
};

/**
 * A read that could not be done. `not_configured`: Firecrawl has no address.
 * `refused`: the address is never read (LinkedIn, not http or https, not a
 * public host, or a redirect to one); nothing was read. `page_status`: the
 * page itself answered an error status. `failed`: the service did not
 * answer, or not in the expected shape.
 */
export class FormReadError extends Error {
	override name = "FormReadError";
	kind: "not_configured" | "refused" | "page_status" | "failed";
	constructor(
		kind: "not_configured" | "refused" | "page_status" | "failed",
		message: string,
	) {
		super(message);
		this.kind = kind;
	}
}

/** A label as the submission compares it: trimmed, lower case. */
export function labelKey(label: string): string {
	return label.trim().toLowerCase();
}

/** Whether two option lists are exactly Yes and No, in either order. */
export function isYesNo(options: readonly string[]): boolean {
	const keys = options.map((option) => option.trim().toLowerCase()).sort();
	return keys.length === 2 && keys[0] === "no" && keys[1] === "yes";
}
