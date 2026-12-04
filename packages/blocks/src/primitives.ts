/**
 * The small schemas and the problem shape every block module builds on. A
 * leaf: it imports nothing from the other modules (types only), so `page.ts`
 * and the kind modules (`sql.ts`, `manifest.ts`, `shell.ts`) can all use it
 * without an import cycle at load time.
 */
import { z } from "zod";
import type { RefusalCode } from "./rules.ts";

/**
 * A block's key, which is its ID: stable across revisions. Never
 * `constructor` or `prototype`, which name an object's own machinery.
 */
export const blockKey = z
	.string()
	.min(1)
	.max(64)
	.regex(/^(?!(?:constructor|prototype)$)[a-z0-9]+(-[a-z0-9]+)*$/);
/**
 * An item's key inside a block (a drill's step or rubric rule, a diagram's
 * node or zone): the block key's pattern, at most 32 characters. Stable
 * across revisions; `attemptKey` joins it to its block with `#`, which is
 * outside the pattern.
 */
export const itemKey = blockKey.max(32);
/** A row ID: a source, a card or a dataset. */
export const id = z.number().int().positive();
export const line = (max: number) => z.string().min(1).max(max);
/** Multi-line text (a query, a manifest): no trim, at least one character. */
export const code = (max: number) => z.string().min(1).max(max);
/** A plausible wrong query and the one-line reason it is wrong. */
export const pitfall = (max: number) =>
	z.strictObject({ query: code(max), hint: line(300) });

export type PageProblem = { code: string; path: string; message: string };

/** A problem whose message starts with its code, one of `PAGE_REFUSALS`. */
export function problem(
	code: RefusalCode,
	path: string,
	message: string,
): PageProblem {
	return { code, path, message: `${code}: ${message}` };
}
