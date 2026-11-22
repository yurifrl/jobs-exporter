import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { ConfigError, openReadOnly, openReadWrite } from "./index.ts";
import { migrate } from "./migrate.ts";

const PASSWORD = "RoSecret";
// The space in the host makes the address unparseable.
const MALFORMED = `postgres://ro:${PASSWORD}@bad host/x`;
const VALID = "postgres://rw:rw@127.0.0.1:1/x";

/** Everything Node or Bun could print about the error. */
function everything(error: unknown): string {
	const own =
		error instanceof Error
			? Object.getOwnPropertyNames(error).map((key) =>
					String((error as unknown as Record<string, unknown>)[key]),
				)
			: [];
	return [inspect(error, { depth: 5, showHidden: true }), ...own].join("\n");
}

function thrownBy(run: () => unknown): unknown {
	try {
		run();
	} catch (error) {
		return error;
	}
	throw new Error("expected a throw");
}

describe("a malformed database address", () => {
	it("is reported by variable name only (openReadOnly)", () => {
		const error = thrownBy(() =>
			openReadOnly({ DATABASE_READONLY_URL: MALFORMED }),
		);
		expect(error).toBeInstanceOf(ConfigError);
		expect((error as Error).message).toBe(
			"Invalid environment variable DATABASE_READONLY_URL: not a valid postgres:// address",
		);
		expect((error as Error).cause).toBeUndefined();
		expect(everything(error)).not.toContain(PASSWORD);
	});

	it("is reported by variable name only (openReadWrite)", () => {
		const error = thrownBy(() => openReadWrite({ DATABASE_URL: MALFORMED }));
		expect(error).toBeInstanceOf(ConfigError);
		expect((error as Error).message).toContain("DATABASE_URL");
		expect(everything(error)).not.toContain(PASSWORD);
	});

	it("is reported by variable name only (migrate), before connecting", async () => {
		const error = await migrate({
			DATABASE_URL: VALID,
			DATABASE_READONLY_URL: MALFORMED,
		}).then(
			() => undefined,
			(e: unknown) => e,
		);
		expect(error).toBeInstanceOf(ConfigError);
		expect((error as Error).message).toContain("DATABASE_READONLY_URL");
		expect(everything(error)).not.toContain(PASSWORD);
	});
});

describe("a missing database address", () => {
	it("uses the API's wording", () => {
		expect(() => openReadWrite({})).toThrow(
			"Missing required environment variable: DATABASE_URL",
		);
		expect(() => openReadOnly({ DATABASE_READONLY_URL: " " })).toThrow(
			"Missing required environment variable: DATABASE_READONLY_URL",
		);
	});
});
