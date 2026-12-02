/**
 * The server-side page check: unknown JSON in, the typed page or a list of
 * errors out. A plain function, usable from the API and the worker.
 *
 * Three layers, because json-render's own validation lets things through:
 * 1. `catalog.validate()` (the library's Zod check of the spec shape),
 * 2. `validateSpec()` (the library's structural check: root, children),
 * 3. our strict schema of the saved shape, built from the same catalog
 *    entries: every object strict, props checked per block type, `on` checked.
 * The page returned is always the input itself, never the library's parsed
 * `data`, which has fields stripped.
 */
import { type Spec, validateSpec } from "@json-render/core";
import { z } from "zod";
import {
	catalog,
	checkProps,
	deckProps,
	pageProps,
	summaryProps,
} from "./catalog.ts";

const actionNames = catalog.actionNames as [string, ...string[]];

const paramValue = z.union([
	z.string(),
	z.number(),
	z.boolean(),
	z.null(),
	z.strictObject({ $state: z.string().startsWith("/") }),
]);
const binding = z.strictObject({
	action: z.enum(actionNames),
	params: z.record(z.string(), paramValue).optional(),
});
const onField = z
	.record(z.string(), z.union([binding, z.array(binding).min(1)]))
	.optional();

const leaf = z.array(z.string()).max(0, "a block has no children");

export const elementSchema = z.discriminatedUnion("type", [
	z.strictObject({
		type: z.literal("page"),
		props: pageProps,
		children: z.array(z.string()).min(1),
		on: onField,
	}),
	z.strictObject({
		type: z.literal("summary"),
		props: summaryProps,
		children: leaf,
		on: onField,
	}),
	z.strictObject({
		type: z.literal("check"),
		props: checkProps,
		children: leaf,
		on: onField,
	}),
	z.strictObject({
		type: z.literal("deck"),
		props: deckProps,
		children: leaf,
		on: onField,
	}),
]);

export const storedPageSchema = z.strictObject({
	root: z.string().min(1),
	elements: z.record(z.string(), elementSchema),
});

export type PageElement = z.infer<typeof elementSchema>;
export type StoredPage = z.infer<typeof storedPageSchema>;

export type CheckError = {
	layer: "library" | "structure" | "strict" | "rule";
	path: string;
	message: string;
};
export type CheckResult =
	| { ok: true; page: StoredPage }
	| { ok: false; errors: CheckError[] };

function pathOf(path: readonly PropertyKey[]): string {
	return `/${path.map(String).join("/")}`;
}

export function checkPage(input: unknown): CheckResult {
	const errors: CheckError[] = [];

	const library = catalog.validate(input);
	if (!library.success && library.error) {
		for (const issue of library.error.issues) {
			errors.push({
				layer: "library",
				path: pathOf(issue.path),
				message: issue.message,
			});
		}
	}

	const strict = storedPageSchema.safeParse(input);
	if (!strict.success) {
		for (const issue of strict.error.issues) {
			errors.push({
				layer: "strict",
				path: pathOf(issue.path),
				message: issue.message,
			});
		}
		return { ok: false, errors };
	}
	const page = input as StoredPage;

	const structure = validateSpec(page as Spec, { checkOrphans: true });
	for (const issue of structure.issues) {
		errors.push({
			layer: "structure",
			path: issue.elementKey ? `/elements/${issue.elementKey}` : "/",
			message: `${issue.code}: ${issue.message}`,
		});
	}

	const root = page.elements[page.root];
	if (root !== undefined && root.type !== "page") {
		errors.push({
			layer: "rule",
			path: `/elements/${page.root}`,
			message: "the root must be a page",
		});
	}
	for (const [key, element] of Object.entries(page.elements)) {
		if (element.type === "page") {
			if (key !== page.root) {
				errors.push({
					layer: "rule",
					path: `/elements/${key}`,
					message: "only the root may be a page",
				});
			}
			continue;
		}
		if (element.props.id !== key) {
			errors.push({
				layer: "rule",
				path: `/elements/${key}/props/id`,
				message: `id must equal the element key "${key}"`,
			});
		}
	}

	return errors.length === 0 ? { ok: true, page } : { ok: false, errors };
}
