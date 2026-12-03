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
 * 3. our own walk of the tree from the root (the library's `validateSpec`
 *    does not see cycles, and its renderer has no guard against them): every
 *    element is reached once, so a document is a tree, at most `limits.depth`
 *    deep, with no missing child and no orphan; and our rules that no schema
 *    can say (a table's row width).
 * The library layers run only once the strict one passes: before that their
 * errors repeat ours in other words. The document returned is always the
 * input itself, never the library's parsed `data`, which has fields dropped.
 */
import { z } from "zod";
import {
	buttonProps,
	cardProps,
	catalog,
	dividerProps,
	headingProps,
	limits,
	listProps,
	sendParams,
	stackProps,
	studyRefProps,
	tableProps,
	textProps,
} from "./catalog.ts";

const binding = z.strictObject({
	action: z.literal("send"),
	params: sendParams,
});

const key = z.string().min(1).max(limits.name);
const parent = z.array(key).min(1).max(limits.children);
const leaf = z.array(key).max(0).optional();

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
	block("StudyRef", studyRefProps),
	z.strictObject({
		type: z.literal("Button"),
		props: buttonProps,
		children: leaf,
		on: z.strictObject({ press: binding }),
	}),
]);

export const documentShape = z.strictObject({
	root: key,
	elements: z
		.record(key, elementSchema)
		.refine((elements) => Object.keys(elements).length <= limits.elements, {
			message: `Too big: expected at most ${limits.elements} elements`,
		})
		.meta({ maxProperties: limits.elements }),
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

/**
 * Walks the tree from the root without recursion (a deep document must not
 * overflow the stack). Own keys only: `children: ["toString"]` is a missing
 * child, not the object prototype's method.
 */
export function walk(document: {
	root: string;
	elements: Record<string, { children?: string[] }>;
}): CheckError[] {
	const { root, elements } = document;
	const errors: CheckError[] = [];
	const problem = (path: string, message: string) =>
		errors.push({ layer: "structure", path, message });
	if (!Object.hasOwn(elements, root)) {
		problem("/root", `root_not_found: root "${root}" is not an element`);
		return errors;
	}
	const reached = new Set<string>();
	const pending: [key: string, depth: number][] = [[root, 0]];
	let tooDeep = false;
	while (pending.length > 0) {
		const [key, depth] = pending.pop() as [string, number];
		if (reached.has(key)) {
			problem(
				`/elements/${key}`,
				`shared_element: "${key}" is reached twice; every element has one place in the tree`,
			);
			continue;
		}
		reached.add(key);
		const element = elements[key] as { children?: string[] };
		if (!element.children || element.children.length === 0) continue;
		if (depth >= limits.depth) {
			if (!tooDeep) {
				problem(
					`/elements/${key}`,
					`too_deep: the tree is more than ${limits.depth} levels deep`,
				);
			}
			tooDeep = true;
			continue;
		}
		for (const child of element.children) {
			if (Object.hasOwn(elements, child)) {
				pending.push([child, depth + 1]);
			} else {
				problem(
					`/elements/${key}/children`,
					`missing_child: "${child}" is not an element`,
				);
			}
		}
	}
	if (!tooDeep) {
		for (const key of Object.keys(elements)) {
			if (!reached.has(key)) {
				problem(
					`/elements/${key}`,
					`orphaned_element: "${key}" is not reached from the root`,
				);
			}
		}
	}
	return errors;
}

export function check(input: unknown): CheckResult {
	try {
		return checkDocument(input);
	} catch {
		// Anything the layers above did not foresee (a stack overflow in a
		// parser, say) is a refusal, never a throw into the API or the page.
		return {
			ok: false,
			errors: [
				{
					layer: "rule",
					path: "/",
					message:
						"the document could not be checked; it is too large or too deeply nested",
				},
			],
		};
	}
}

function checkDocument(input: unknown): CheckResult {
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
	const errors: CheckError[] = walk(document);
	if (errors.length > 0) return { ok: false, errors };

	const library = catalog.validate(document);
	for (const issue of library.error?.issues ?? []) {
		errors.push({
			layer: "library",
			path: pointer(issue.path),
			message: issue.message,
		});
	}

	for (const [key, element] of Object.entries(document.elements)) {
		if (
			element.type === "StudyRef" &&
			element.props.block !== undefined &&
			element.props.card !== undefined
		) {
			errors.push({
				layer: "rule",
				path: `/elements/${key}/props`,
				message:
					"study_ref_both: a StudyRef names a block or a card, never both",
			});
		}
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
