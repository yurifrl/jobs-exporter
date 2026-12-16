import {
	chmod,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { exportToFile, writeYamlFile } from "./exportFile.ts";
import { CvInputError, CvNotFoundError, setItems } from "./library.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";
import { createVersion, getVersion } from "./versions.ts";
import { YamlError, type YamlSource } from "./yaml.ts";

/** An invented CV: a role and one skill. */
const source = (role = "Platform Engineer"): YamlSource => ({
	skillsTitle: "Skills",
	skillsMinWeight: 1,
	projectsTitle: "Projects",
	experienceTitle: "Experience",
	items: [
		{
			id: 1,
			slug: "role",
			kind: "header",
			parentId: null,
			title: "role",
			text: role,
			link: null,
			period: null,
			weight: null,
		},
		{
			id: 2,
			slug: "go",
			kind: "skill",
			parentId: null,
			title: "Go",
			text: null,
			link: null,
			period: null,
			weight: 9,
		},
	],
});

/** The same CV, formatted by hand: quotes and a blank line. */
const FORMATTED = `title: "Platform Engineer"

proficiencies:
  title: Skills
  min_weight: 1
  items:
    - title: "Go"
      weight: 9
`;

let folder: string;
beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), "cv-export-"));
});
afterEach(async () => {
	await rm(folder, { recursive: true, force: true });
});

/** What a call failed with. */
async function failure(promise: Promise<unknown>) {
	return promise.then(
		() => {
			throw new Error("expected a failure");
		},
		(error: unknown) => error as Error,
	);
}

describe("writing a CV to a file", () => {
	it("writes the plain export to a new file", async () => {
		const path = join(folder, "cv.yml");
		expect(await writeYamlFile(path, source())).toEqual({
			path,
			changed: true,
		});
		expect(await readFile(path, "utf8")).toBe(`title: Platform Engineer
proficiencies:
  title: Skills
  min_weight: 1
  items:
    - title: Go
      weight: 9
`);
	});

	it("writes onto an existing CV file, keeping its formatting", async () => {
		const path = join(folder, "cv.yaml");
		await writeFile(path, FORMATTED);
		expect(await writeYamlFile(path, source("Staff Engineer"))).toEqual({
			path,
			changed: true,
		});
		expect(await readFile(path, "utf8")).toBe(
			FORMATTED.replace('"Platform Engineer"', '"Staff Engineer"'),
		);
		expect(await readdir(folder)).toEqual(["cv.yaml"]);
	});

	it("writes nothing when the file already says the same", async () => {
		const path = join(folder, "cv.yml");
		await writeFile(path, FORMATTED);
		// A write would be a new file renamed over this one: a new inode.
		const before = await stat(path);
		expect(await writeYamlFile(path, source())).toEqual({
			path,
			changed: false,
		});
		const after = await stat(path);
		expect(after.ino).toBe(before.ino);
		expect(after.mtimeMs).toBe(before.mtimeMs);
	});

	it("keeps the mode of the file it replaces, whatever the umask", async () => {
		const path = join(folder, "cv.yml");
		for (const mode of [0o600, 0o666]) {
			await writeFile(path, FORMATTED);
			await chmod(path, mode);
			await writeYamlFile(path, source("Staff Engineer"));
			expect((await stat(path)).mode & 0o777).toBe(mode);
		}
	});

	it("refuses a file that is not writable, and leaves it", async () => {
		const path = join(folder, "cv.yml");
		await writeFile(path, FORMATTED);
		await chmod(path, 0o444);
		const error = await failure(writeYamlFile(path, source("Staff")));
		expect(error).toBeInstanceOf(CvInputError);
		expect(error.message).toMatch(/not writable/);
		expect(await readFile(path, "utf8")).toBe(FORMATTED);
	});

	it("refuses a link that points to nothing", async () => {
		const link = join(folder, "cv.yml");
		await symlink(join(folder, "gone.yml"), link);
		const error = await failure(writeYamlFile(link, source()));
		expect(error).toBeInstanceOf(CvInputError);
		expect(error.message).toMatch(/points to nothing/);
		expect(await readdir(folder)).toEqual(["cv.yml"]);
	});

	it("reports a folder it may not read as such, not as missing", async () => {
		const locked = join(folder, "locked");
		await mkdir(join(locked, "inner"), { recursive: true });
		await chmod(locked, 0o000);
		try {
			const error = await failure(
				writeYamlFile(join(locked, "inner", "cv.yml"), source()),
			);
			expect(error).toBeInstanceOf(CvInputError);
			expect(error.message).toMatch(/EACCES/);
			expect(error.message).not.toMatch(/does not exist/);
		} finally {
			await chmod(locked, 0o700);
		}
	});

	it("takes the extension in any case", async () => {
		const path = join(folder, "CV.YML");
		expect((await writeYamlFile(path, source())).changed).toBe(true);
	});

	it("writes through a link to the file it points to", async () => {
		const real = join(folder, "real.yml");
		const link = join(folder, "link.yml");
		await writeFile(real, FORMATTED);
		await symlink(real, link);
		await writeYamlFile(link, source("Staff Engineer"));
		expect(await readFile(real, "utf8")).toContain('"Staff Engineer"');
		expect((await stat(link)).isFile()).toBe(true);
		expect((await readdir(folder)).sort()).toEqual(["link.yml", "real.yml"]);
	});

	it("refuses a path that is not absolute", async () => {
		const error = await failure(writeYamlFile("cv.yml", source()));
		expect(error).toBeInstanceOf(CvInputError);
		expect(error.message).toMatch(/absolute/);
	});

	it("refuses a path that does not end in .yml or .yaml", async () => {
		for (const name of ["cv.txt", "cv.yml.bak", "cv"]) {
			const error = await failure(writeYamlFile(join(folder, name), source()));
			expect(error, name).toBeInstanceOf(CvInputError);
			expect(error.message).toMatch(/\.yml or \.yaml/);
		}
		expect(await readdir(folder)).toEqual([]);
	});

	it("refuses a folder that does not exist, and makes none", async () => {
		const path = join(folder, "missing", "cv.yml");
		const error = await failure(writeYamlFile(path, source()));
		expect(error).toBeInstanceOf(CvInputError);
		expect(error.message).toMatch(/folder does not exist/);
		expect(await readdir(folder)).toEqual([]);
	});

	it("refuses a path that is a folder", async () => {
		const path = join(folder, "cv.yml");
		await mkdir(path);
		const error = await failure(writeYamlFile(path, source()));
		expect(error).toBeInstanceOf(CvInputError);
		expect(error.message).toMatch(/Not a file/);
	});

	it("never overwrites a file that is not a CV file", async () => {
		const path = join(folder, "config.yml");
		for (const text of ["shopping:\n  - milk\n", "a: [\n"]) {
			await writeFile(path, text);
			const error = await failure(writeYamlFile(path, source()));
			expect(error).toBeInstanceOf(YamlError);
			expect(error.message).toMatch(/not a CV file/);
			expect(await readFile(path, "utf8")).toBe(text);
		}
		expect(await readdir(folder)).toEqual(["config.yml"]);
	});

	it("with write off, checks the path and writes nothing", async () => {
		const path = join(folder, "cv.yml");
		expect(await writeYamlFile(path, source(), { write: false })).toEqual({
			path,
			changed: false,
		});
		expect(await readdir(folder)).toEqual([]);
		await writeFile(path, FORMATTED);
		await writeYamlFile(path, source("Staff Engineer"), { write: false });
		expect(await readFile(path, "utf8")).toBe(FORMATTED);
	});

	it("with write off, refuses what an export would refuse", async () => {
		const refused: [string, (path: string) => Promise<void>, RegExp][] = [
			["cv.txt", async () => {}, /\.yml or \.yaml/],
			["missing/cv.yml", async () => {}, /folder does not exist/],
			[
				"other.yml",
				(path) => writeFile(path, "shopping:\n  - milk\n"),
				/not a CV file/,
			],
			["crlf.yml", (path) => writeFile(path, "title: T\r\n"), /formatting/],
			[
				"ids.yml",
				(path) => writeFile(path, "title: T\nids:\n  title: t-role\n"),
				/holds ids/,
			],
			[
				"locked.yml",
				async (path) => {
					await writeFile(path, FORMATTED);
					await chmod(path, 0o444);
				},
				/not writable/,
			],
		];
		for (const [name, prepare, message] of refused) {
			const path = join(folder, name);
			await prepare(path);
			const error = await failure(
				writeYamlFile(path, source(), { write: false }),
			);
			expect(error.message, name).toMatch(message);
		}
	});

	it("leaves no temporary file when the write fails", async () => {
		const path = join(folder, "cv.yml");
		await writeFile(path, FORMATTED);
		await chmod(folder, 0o500);
		try {
			const error = await failure(writeYamlFile(path, source("Staff")));
			expect((error as { code?: string }).code).toBe("EACCES");
		} finally {
			await chmod(folder, 0o700);
		}
		expect(await readdir(folder)).toEqual(["cv.yml"]);
		expect(await readFile(path, "utf8")).toBe(FORMATTED);
	});
});

describe.skipIf(!databaseUrl)("export to file against Postgres", () => {
	const state = useDatabase();
	const NOW = new Date("2026-12-01T10:00:00Z");

	async function cv(name = "Site") {
		const [role] = await setItems(
			state.db,
			[{ kind: "header", title: "role", text: "Platform Engineer" }],
			NOW,
			"user",
		);
		return createVersion(
			state.db,
			{ name, itemIds: role ? [role.id] : [] },
			NOW,
			"user",
		);
	}

	it("saves the path given, then exports to it without one", async () => {
		const { id } = await cv();
		const path = join(folder, "cv.yml");
		expect(await exportToFile(state.db, id, { path })).toEqual({
			path,
			changed: true,
		});
		expect((await getVersion(state.db, id))?.exportPath).toBe(path);
		expect(await exportToFile(state.db, id, {})).toEqual({
			path,
			changed: false,
		});
		expect(await readFile(path, "utf8")).toBe("title: Platform Engineer\n");
	});

	it("fails clearly with no path saved, and clears the saved path with null", async () => {
		const { id } = await cv();
		const error = await failure(exportToFile(state.db, id, {}));
		expect(error).toBeInstanceOf(CvInputError);
		expect(error.message).toMatch(/no export file saved/);
		await exportToFile(state.db, id, { path: join(folder, "cv.yml") });
		expect(await exportToFile(state.db, id, { path: null })).toEqual({
			path: null,
			changed: false,
		});
		expect((await getVersion(state.db, id))?.exportPath).toBeNull();
	});

	it("does not save a path the export refused", async () => {
		const { id } = await cv();
		await failure(exportToFile(state.db, id, { path: "relative.yml" }));
		expect((await getVersion(state.db, id))?.exportPath).toBeNull();
	});

	it("with write no, saves a good path and writes nothing; a bad one is not saved", async () => {
		const { id } = await cv();
		const path = join(folder, "cv.yml");
		expect(await exportToFile(state.db, id, { path, write: false })).toEqual({
			path,
			changed: false,
		});
		expect((await getVersion(state.db, id))?.exportPath).toBe(path);
		expect(await readdir(folder)).toEqual([]);
		await failure(
			exportToFile(state.db, id, {
				path: join(folder, "cv.txt"),
				write: false,
			}),
		);
		expect((await getVersion(state.db, id))?.exportPath).toBe(path);
		const none = await failure(
			exportToFile(state.db, id, { write: false, path: undefined }),
		);
		expect(none.message).toMatch(/give the path to save/);
	});

	it("is not copied by a fork", async () => {
		const site = await cv();
		await exportToFile(state.db, site.id, { path: join(folder, "cv.yml") });
		const fork = await createVersion(
			state.db,
			{ name: "For a job", fromVersionId: site.id },
			NOW,
			"user",
		);
		expect(fork.exportPath).toBeNull();
		expect((await getVersion(state.db, site.id))?.exportPath).toBe(
			join(folder, "cv.yml"),
		);
	});

	it("fails for a CV that does not exist", async () => {
		const error = await failure(
			exportToFile(state.db, 999, { path: join(folder, "cv.yml") }),
		);
		expect(error).toBeInstanceOf(CvNotFoundError);
	});
});
