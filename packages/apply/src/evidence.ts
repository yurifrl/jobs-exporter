// The evidence of an attempt on disk (S20): the screenshots are files in a
// folder (`EVIDENCE_DIR`), and the database keeps their names relative to it.
// The worker writes them, the API reads them; both name the same folder, in
// Compose a shared volume. A screenshot shows personal data, so the folder and
// the files are private to the user running the process.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export type Screenshot = "before" | "after";

/** Where a screenshot is, relative to the evidence folder. */
export function evidencePath(
	submissionId: number,
	attemptId: number,
	which: Screenshot,
): string {
	return `${submissionId}/${attemptId}-${which}.png`;
}

/** The file for a relative name, or null when the name leaves the folder. */
function inside(dir: string, relative: string): string | null {
	if (relative === "" || path.isAbsolute(relative)) return null;
	const root = path.resolve(dir);
	const file = path.resolve(root, relative);
	return file.startsWith(`${root}${path.sep}`) ? file : null;
}

/** Writes a screenshot. Throws when the name is not inside the folder. */
export async function writeEvidence(
	dir: string,
	relative: string,
	bytes: Uint8Array,
): Promise<void> {
	const file = inside(dir, relative);
	if (file === null) throw new Error(`"${relative}" is not inside ${dir}`);
	await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
	await writeFile(file, bytes, { mode: 0o600 });
}

/** The screenshot's bytes, or null when the name is not inside the folder or the file is gone. */
export async function readEvidence(
	dir: string,
	relative: string,
): Promise<Uint8Array | null> {
	const file = inside(dir, relative);
	if (file === null) return null;
	try {
		return new Uint8Array(await readFile(file));
	} catch (error) {
		if ((error as { code?: string }).code === "ENOENT") return null;
		throw error;
	}
}
