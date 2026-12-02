/**
 * The document check: unknown JSON in, the typed document or a list of errors
 * out. A plain function, usable from the API, the worker and the browser.
 *
 * Three layers, because json-render's own validation lets things through
 * (see "json-render" in the study plan):
 * 1. our strict schema of the document, built from the same definitions as
 *    the catalog: every object strict, props checked per component type,
 *    `on` only where a component has events and only with catalog actions;
 * 2. `catalog.validate()`, the library's own check of the spec shape;
 * 3. `validateSpec()`, the library's structural check (root, children,
 *    orphans), and our rules that no schema can say.
 * The library layers run only once the strict one passes: before that their
 * errors repeat ours in other words. The document returned is always the
 * input itself, never the library's parsed `data`, which has fields dropped.
 */
import { type Spec, validateSpec } from "@json-render/core";
import { z } from "zod";
import {
	buttonProps,
	cardProps,
	catalog,
	dividerProps,
	headingProps,
	listProps,
	sendParams,
	stackProps,
	tableProps,
	textProps,
} from "./catalog.ts";

const binding = z.strictObject({
	action: z.literal("send"),
	params: sendParams,
});

const parent = z.array(z.string()).min(1);
const leaf = z.array(z.string()).max(0).optional();

function container<T extends string, P extends z.ZodType>(type: T, props: P) {
	return z.strictObject({ type: z.literal(type), props, children: parent });
}
function block<T extends string, P extends z.ZodType>(type: T, props: P) {
	return z.strictObject({ type: z.literal(type), props, children: leaf });
}

export const elementSchema = z.discriminatedUnion("type", [
	container("Stack", stackProps),
	container("Card", cardProps),
	block("Heading", headingProps),
	block("Text", textProps),
	block("List", listProps),
	block("Table", tableProps),
	block("Divider", dividerProps),
	z.strictObject({
		type: z.literal("Button"),
		props: buttonProps,
		children: leaf,
		on: z.strictObject({ press: binding }),
	}),
]);

export const documentShape = z.strictObject({
	root: z.string().min(1),
	elements: z.record(z.string(), elementSchema),
});

export type Element = z.infer<typeof elementSchema>;
export type Document = z.infer<typeof documentShape>;

export type CheckError = {
	layer: "strict" | "library" | "structure" | "rule";
	/** A JSON pointer into the document, such as `/elements/roles/props`. */
	path: string;
	message: string;
};
export type CheckResult =
	| { ok: true; document: Document }
	| { ok: false; errors: CheckError[] };

function pointer(path: readonly PropertyKey[]): string {
	return `/${path.map(String).join("/")}`;
}

export function check(input: unknown): CheckResult {
	const strict = documentShape.safeParse(input);
	if (!strict.success) {
		return {
			ok: false,
			errors: strict.error.issues.map((issue) => ({
				layer: "strict",
				path: pointer(issue.path),
				message: issue.message,
			})),
		};
	}
	const document = input as Document;
	const errors: CheckError[] = [];

	const library = catalog.validate(document);
	for (const issue of library.error?.issues ?? []) {
		errors.push({
			layer: "library",
			path: pointer(issue.path),
			message: issue.message,
		});
	}

	const structure = validateSpec(document as Spec, { checkOrphans: true });
	for (const issue of structure.issues) {
		errors.push({
			layer: "structure",
			path: issue.elementKey ? `/elements/${issue.elementKey}` : "/",
			message: `${issue.code}: ${issue.message}`,
		});
	}

	for (const [key, element] of Object.entries(document.elements)) {
		if (element.type !== "Table") continue;
		const width = element.props.columns.length;
		element.props.rows.forEach((row, index) => {
			if (row.cells.length !== width) {
				errors.push({
					layer: "rule",
					path: `/elements/${key}/props/rows/${index}/cells`,
					message: `a row has ${row.cells.length} cells but the table has ${width} columns`,
				});
			}
		});
	}

	return errors.length === 0 ? { ok: true, document } : { ok: false, errors };
}
