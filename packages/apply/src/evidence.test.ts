import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { evidencePath, readEvidence, writeEvidence } from "./evidence.ts";

describe("evidence files", () => {
	let dir = "";
	beforeAll(async () => {
		dir = await mkdtemp(path.join(tmpdir(), "evidence-test-"));
	});
	afterAll(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it("names a screenshot by its submission and attempt", () => {
		expect(evidencePath(4, 9, "before")).toBe("4/9-before.png");
		expect(evidencePath(4, 9, "after")).toBe("4/9-after.png");
	});

	it("writes a private file and reads it back", async () => {
		const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
		await writeEvidence(dir, "4/9-before.png", bytes);
		expect(await readEvidence(dir, "4/9-before.png")).toEqual(bytes);
		expect((await stat(path.join(dir, "4/9-before.png"))).mode & 0o777).toBe(
			0o600,
		);
	});

	it("answers null for a file that is not there", async () => {
		expect(await readEvidence(dir, "4/nothing.png")).toBeNull();
	});

	it("refuses a name that leaves the folder", async () => {
		for (const name of ["../x.png", "4/../../x.png", "/etc/passwd", ""]) {
			expect(await readEvidence(dir, name), name).toBeNull();
			await expect(
				writeEvidence(dir, name, new Uint8Array([1])),
				name,
			).rejects.toThrow(/not inside/);
		}
	});
});
