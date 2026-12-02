/**
 * Store and patch, with a JSON file standing in for a Postgres jsonb column.
 * Edits use json-render's own tools: `applySpecPatch` (RFC 6902) and
 * `deepMergeSpec` (RFC 7396). Both are permissive (see the tests), so every
 * edit is applied to a copy and the result goes through `checkPage` again.
 */
import { readFile, writeFile } from "node:fs/promises";
import {
	applySpecPatch,
	deepMergeSpec,
	type JsonPatch,
	type Spec,
} from "@json-render/core";
import { type CheckResult, checkPage, type StoredPage } from "./check.ts";

export async function savePage(file: string, page: StoredPage): Promise<void> {
	await writeFile(file, `${JSON.stringify(page, null, "\t")}\n`);
}

export async function loadPage(file: string): Promise<CheckResult> {
	return checkPage(JSON.parse(await readFile(file, "utf8")));
}

/** Apply RFC 6902 operations to a copy of the page, then check the result. */
export function patchPage(page: StoredPage, ops: JsonPatch[]): CheckResult {
	const copy = structuredClone(page) as Spec;
	try {
		for (const op of ops) applySpecPatch(copy, op);
	} catch (error) {
		return {
			ok: false,
			errors: [{ layer: "rule", path: "/", message: String(error) }],
		};
	}
	return checkPage(copy);
}

/** Apply an RFC 7396 merge patch (null deletes, arrays replace), then check. */
export function mergePage(
	page: StoredPage,
	patch: Record<string, unknown>,
): CheckResult {
	return checkPage(deepMergeSpec(structuredClone(page), patch));
}
