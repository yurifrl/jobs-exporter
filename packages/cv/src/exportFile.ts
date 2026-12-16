// "Export to file": a CV's YAML written to a file on the machine the API runs
// on, at a path saved on the CV. See "Export to file" in
// docs/designs/submission-manager-sm8.md.
//
// An existing file is written onto (`exportYaml` with `onto`), so what did not
// change keeps its formatting, and only a CV file is ever overwritten. The
// text goes to a temporary file beside the target, renamed over it, so a
// failure never leaves half a file.

import { randomBytes } from "node:crypto";
import {
	access,
	chmod,
	constants,
	lstat,
	readFile,
	realpath,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { eq } from "drizzle-orm";
import { CvInputError, CvNotFoundError, type Db } from "./library.ts";
import { cvVersions } from "./tables.ts";
import { getVersion } from "./versions.ts";
import { exportYaml, YamlError, type YamlSource } from "./yaml.ts";

/** Whether the file's content changed: false when it already said the same. */
export type WrittenFile = { path: string; changed: boolean };

const errorCode = (error: unknown) =>
	error instanceof Error && "code" in error ? error.code : undefined;

/**
 * Writes the CV's YAML (the site's format, without ids) to `path`. The path
 * must be absolute and end in `.yml` or `.yaml`, and its folder must exist (no
 * folder is made). An existing file must be a CV file, and is written onto;
 * when the text would not change, nothing is written. Throws `CvInputError`
 * for a refused path and `YamlError` for a file that is not a CV file. With
 * `write: false` it runs the same checks (and that the file or its folder is
 * writable) and writes nothing.
 */
export async function writeYamlFile(
	path: string,
	source: YamlSource,
	options: { write?: boolean } = {},
): Promise<WrittenFile> {
	if (!isAbsolute(path)) {
		throw new CvInputError(`The path must be absolute: ${path}`);
	}
	if (!/\.ya?ml$/i.test(path)) {
		throw new CvInputError(`The path must end in .yml or .yaml: ${path}`);
	}
	const folder = await stat(dirname(path)).catch((error: unknown) => {
		if (errorCode(error) === "ENOENT") return null;
		throw new CvInputError(
			`Cannot use the folder ${dirname(path)}: ${error instanceof Error ? error.message : String(error)}`,
		);
	});
	if (!folder?.isDirectory()) {
		throw new CvInputError(`The folder does not exist: ${dirname(path)}`);
	}

	const found = await lstat(path).catch((error: unknown) => {
		if (errorCode(error) === "ENOENT") return null;
		throw error;
	});
	// A link is followed: the file it points to is the one written.
	let target = path;
	let existing = found;
	if (found?.isSymbolicLink()) {
		target = await realpath(path).catch((error: unknown) => {
			if (errorCode(error) !== "ENOENT") throw error;
			throw new CvInputError(`The link points to nothing: ${path}`);
		});
		existing = await stat(target);
	}
	if (existing !== null && !existing.isFile()) {
		throw new CvInputError(`Not a file: ${path}`);
	}
	const before = existing === null ? null : await readFile(target, "utf8");

	let text: string;
	try {
		text = exportYaml(source, before === null ? {} : { onto: before });
	} catch (error) {
		if (!(error instanceof YamlError)) throw error;
		throw new YamlError(
			`${path} is not a CV file, so it was not overwritten. ${error.message}`,
		);
	}
	// With `write` off, only the checks: the path as an export would find it.
	if (options.write === false) {
		const what = existing === null ? dirname(target) : target;
		await access(what, constants.W_OK).catch(() => {
			throw new CvInputError(
				existing === null
					? `The folder is not writable: ${what}`
					: `The file is not writable: ${path}`,
			);
		});
		return { path, changed: false };
	}
	if (text === before) return { path, changed: false };

	const temporary = join(
		dirname(target),
		`.${basename(target)}.${randomBytes(4).toString("hex")}.tmp`,
	);
	// A rename would replace a read-only file all the same: refuse it.
	if (existing !== null) {
		await access(target, constants.W_OK).catch(() => {
			throw new CvInputError(`The file is not writable: ${path}`);
		});
	}
	try {
		await writeFile(temporary, text, { flag: "wx" });
		// The mode the file had, not the one the umask would give.
		if (existing !== null) await chmod(temporary, existing.mode & 0o7777);
		await rename(temporary, target);
	} catch (error) {
		await rm(temporary, { force: true });
		throw error;
	}
	return { path, changed: true };
}

/**
 * "Export to file" for a CV. With a `path`, saves it on the CV and writes
 * there; without, writes to the saved path. `path: null` clears the saved
 * path and writes nothing. With `write: false` and a `path`, the path is
 * checked as an export would check it and saved, and nothing is written. The
 * path is saved only once the write or the checks succeeded.
 */
export async function exportToFile(
	db: Db,
	versionId: number,
	input: { path?: string | null; write?: boolean },
): Promise<{ path: string | null; changed: boolean }> {
	const version = await getVersion(db, versionId);
	if (!version) throw new CvNotFoundError(`No CV with ID ${versionId}.`);
	const save = (exportPath: string | null) =>
		db
			.update(cvVersions)
			.set({ exportPath })
			.where(eq(cvVersions.id, versionId));

	if (input.path === null) {
		if (version.exportPath !== null) await save(null);
		return { path: null, changed: false };
	}
	if (input.write === false && !input.path?.trim()) {
		throw new CvInputError(
			"To save a path without exporting, give the path to save.",
		);
	}
	const path = input.path?.trim() || version.exportPath;
	if (!path) {
		throw new CvInputError(
			"This CV has no export file saved: give a path to save and export to.",
		);
	}
	const written = await writeYamlFile(path, version, { write: input.write });
	if (path !== version.exportPath) await save(path);
	return written;
}
