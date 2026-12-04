/**
 * The RFC 6902 subset `study.patchPage` takes: add, remove, replace and test,
 * on paths under `/elements/`, applied to a copy. Our own, because the
 * library's `applySpecPatch` changes the object in place, creates a missing
 * path on `replace` and ignores an out-of-range index (ST0). The result still
 * goes through `checkPage` and the study gates in full.
 */
import { type PageProblem, problem } from "./page.ts";
import type { RefusalCode } from "./rules.ts";

export type PatchOp = {
	op: "add" | "remove" | "replace" | "test";
	path: string;
	value?: unknown;
};

export const PATCH_OPS_MAX = 50;

/** Tokens a path may never name: following or setting them reaches an object's prototype. */
const FORBIDDEN_TOKENS = new Set(["__proto__", "constructor", "prototype"]);

type Container = Record<string, unknown> | unknown[];

function isContainer(value: unknown): value is Container {
	return typeof value === "object" && value !== null;
}

/** `/elements/a~1b/0` → `["elements", "a/b", "0"]`. */
function tokens(path: string): string[] {
	return path
		.slice(1)
		.split("/")
		.map((t) => t.replaceAll("~1", "/").replaceAll("~0", "~"));
}

function has(container: Container, token: string): boolean {
	if (Array.isArray(container)) {
		return /^(0|[1-9][0-9]*)$/.test(token) && Number(token) < container.length;
	}
	return Object.hasOwn(container, token);
}

function equal(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (!isContainer(a) || !isContainer(b)) return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const keysA = Object.keys(a);
	const keysB = Object.keys(b);
	if (keysA.length !== keysB.length) return false;
	return keysA.every(
		(key) =>
			Object.hasOwn(b, key) &&
			equal(
				(a as Record<string, unknown>)[key],
				(b as Record<string, unknown>)[key],
			),
	);
}

/** Applies the operations in order to a copy; the first failure refuses all. */
export function applyPagePatch(
	document: unknown,
	ops: PatchOp[],
): { ok: true; document: unknown } | { ok: false; problems: PageProblem[] } {
	const refuse = (code: RefusalCode, path: string, message: string) => ({
		ok: false as const,
		problems: [problem(code, path, message)],
	});
	if (ops.length > PATCH_OPS_MAX) {
		return refuse(
			"patch_invalid",
			"/ops",
			`a patch has at most ${PATCH_OPS_MAX} operations, not ${ops.length}`,
		);
	}
	const copy: unknown = structuredClone(document);
	for (const [index, { op, path, value }] of ops.entries()) {
		const at = `op ${index} (${op} ${path})`;
		if (!path.startsWith("/elements/")) {
			return refuse(
				"patch_invalid",
				path,
				`${at}: a path starts with /elements/`,
			);
		}
		const parts = tokens(path);
		const forbidden = parts.find((t) => FORBIDDEN_TOKENS.has(t));
		if (forbidden !== undefined) {
			return refuse(
				"patch_invalid",
				path,
				`${at}: a path never names "${forbidden}"`,
			);
		}
		const last = parts.pop() as string;
		let parent: unknown = copy;
		for (const token of parts) {
			if (!isContainer(parent) || !has(parent, token)) {
				return refuse(
					"patch_path_missing",
					path,
					`${at}: the path does not exist`,
				);
			}
			parent = (parent as Record<string, unknown>)[token];
		}
		if (!isContainer(parent)) {
			return refuse(
				"patch_path_missing",
				path,
				`${at}: the path does not exist`,
			);
		}
		if (op === "add") {
			if (Array.isArray(parent)) {
				const end = last === "-";
				const i = Number(last);
				if (!end && !(/^(0|[1-9][0-9]*)$/.test(last) && i <= parent.length)) {
					return refuse(
						"patch_path_missing",
						path,
						`${at}: index ${last} is outside the list of ${parent.length}`,
					);
				}
				parent.splice(end ? parent.length : i, 0, structuredClone(value));
			} else {
				parent[last] = structuredClone(value);
			}
			continue;
		}
		if (!has(parent, last)) {
			return refuse(
				"patch_path_missing",
				path,
				`${at}: the path does not exist`,
			);
		}
		if (op === "test") {
			const current = (parent as Record<string, unknown>)[last];
			if (!equal(current, value)) {
				return refuse(
					"patch_test_failed",
					path,
					`${at}: the value there is ${JSON.stringify(current)}`,
				);
			}
		} else if (op === "remove") {
			if (Array.isArray(parent)) parent.splice(Number(last), 1);
			else delete parent[last];
		} else {
			if (Array.isArray(parent)) parent[Number(last)] = structuredClone(value);
			else parent[last] = structuredClone(value);
		}
	}
	return { ok: true, document: copy };
}
