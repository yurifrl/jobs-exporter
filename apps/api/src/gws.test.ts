// `runGws` against small shell scripts written to a temporary folder: no test
// here calls the real `gws`.

import { afterAll, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GwsError } from "@exporter/mail";
import { runGws } from "./gws.ts";

describe("runGws", () => {
	const dir = mkdtempSync(join(tmpdir(), "mail-gws-test-"));
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	function script(name: string, body: string): string {
		const path = join(dir, name);
		writeFileSync(path, `#!/bin/sh\n${body}\n`);
		chmodSync(path, 0o755);
		return path;
	}

	it("starts the binary with the arguments as they are, asks for JSON and parses the answer", async () => {
		const path = script(
			"echo.sh",
			`printf '{"count":%s,"first":"%s","last":"%s","second_last":"%s"}' "$#" "$1" "$(eval echo \\"\\\${$#}\\")" "$(eval echo \\"\\\${$(($# - 1))}\\")"`,
		);
		const answer = (await runGws(["a; echo hi", "b"], {
			timeoutMs: 5000,
			path,
		})) as Record<string, unknown>;
		expect(answer).toEqual({
			count: 4,
			first: "a; echo hi",
			last: "json",
			second_last: "--format",
		});
	});

	it("reports an API error's message from stdout with the exit code", async () => {
		const path = script(
			"api-error.sh",
			`echo 'Using keyring backend' >&2\nprintf '{"error":{"code":403,"message":"No permission","reason":"forbidden"}}'\nexit 1`,
		);
		const error = await runGws([], { timeoutMs: 5000, path }).catch(
			(e: unknown) => e,
		);
		expect(error).toBeInstanceOf(GwsError);
		expect((error as GwsError).message).toBe("No permission");
		expect((error as GwsError).exitCode).toBe(1);
	});

	it("falls back to the first line of stderr", async () => {
		const path = script(
			"stderr.sh",
			"echo 'auth expired' >&2\necho 'more' >&2\nexit 2",
		);
		const error = (await runGws([], { timeoutMs: 5000, path }).catch(
			(e: unknown) => e,
		)) as GwsError;
		expect(error.message).toBe("auth expired");
		expect(error.exitCode).toBe(2);
	});

	it("says whether Gmail may have got the message: a timeout and a bad answer may, a failure and a missing binary may not", async () => {
		const notJson = script("maybe-text.sh", "echo hello");
		const slow = script("maybe-slow.sh", "sleep 5");
		const failing = script("maybe-fail.sh", "echo no >&2; exit 1");
		const maybe = async (path: string, timeoutMs = 5000) =>
			((await runGws([], { timeoutMs, path }).catch((e) => e)) as GwsError)
				.maybeSent;
		expect(await maybe(notJson)).toBe(true);
		expect(await maybe(slow, 100)).toBe(true);
		expect(await maybe(failing)).toBe(false);
		expect(await maybe(join(dir, "missing"))).toBe(false);
	});

	it("rejects output that is not JSON, a missing binary and a timeout", async () => {
		const notJson = script("text.sh", "echo hello");
		await expect(
			runGws([], { timeoutMs: 5000, path: notJson }),
		).rejects.toThrow("not JSON");
		await expect(
			runGws([], { timeoutMs: 5000, path: join(dir, "missing") }),
		).rejects.toThrow("was not found");
		const slow = script("slow.sh", "sleep 5");
		await expect(runGws([], { timeoutMs: 100, path: slow })).rejects.toThrow(
			"did not answer within 100 ms",
		);
	});
});
