import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { FieldType } from "./tables.ts";
import { type ExportEntry, exportYaml, parseYaml, YamlError } from "./yaml.ts";

let nextId = 1;
const entry = (
	key: string,
	type: FieldType,
	over: Partial<ExportEntry> = {},
): ExportEntry => ({
	id: nextId++,
	key,
	label: key,
	type,
	position: 0,
	value: null,
	originNote: null,
	...over,
});

const failure = (text: string) => {
	try {
		parseYaml(text);
	} catch (error) {
		expect(error).toBeInstanceOf(YamlError);
		return (error as YamlError).message;
	}
	throw new Error("parseYaml did not throw");
};

describe("exportYaml", () => {
	it("nests entries by key, in section then position order, with the note", () => {
		const text = exportYaml([
			entry("pay.usd", "money", {
				label: "Expected pay, USD",
				position: 1,
				value: { amount: 9000, currency: "USD", period: "month" },
			}),
			entry("identity.phone", "text", { label: "Phone", position: 1 }),
			entry("identity.full_name", "text", {
				label: "Full name",
				position: 0,
				value: { text: "Example Name" },
			}),
			entry("answers.why_sre", "long_text", {
				label: "Why SRE?",
				value: { text: "Line one\nLine two" },
				originNote: "typed on the Acme form",
			}),
		]);
		expect(text.indexOf("answers:")).toBeLessThan(text.indexOf("identity:"));
		expect(text.indexOf("identity:")).toBeLessThan(text.indexOf("pay:"));
		expect(text.indexOf("full_name")).toBeLessThan(text.indexOf("phone"));
		expect(text).toContain("note: typed on the Acme form");
		expect(text).toContain("|-");
		expect(text).not.toContain("reviewed");
		expect(text).not.toContain("origin");
	});

	it("nests keys of more than two parts", () => {
		const text = exportYaml([entry("a.b.c", "text", { label: "C" })]);
		expect(parseYaml(text)).toEqual([
			{ key: "a.b.c", label: "C", type: "text" },
		]);
	});
});

describe("parseYaml", () => {
	it("reads each type's value", () => {
		const items = parseYaml(`
profile:
  s:
    text: { label: A, type: text, value: hello }
    long: { label: B, type: long_text, value: "x\\ny" }
    choice: { label: C, type: choice, value: Brazil }
    link: { label: D, type: link, value: "https://x.test" }
    date: { label: E, type: date, value: 2026-12-14 }
    yes: { label: F, type: yes_no, value: false }
    many: { label: G, type: multi_choice, value: [AWS, GCP] }
    pay: { label: H, type: money, value: { amount: 7000, currency: EUR, period: month } }
    file: { label: I, type: file, value: { name: cv.pdf, location: /tmp/cv.pdf } }
    none: { label: J, type: text }
    note: { label: K, type: text, value: v, note: typed on the Acme form }
`);
		expect(items.map((i) => i.value)).toEqual([
			{ text: "hello" },
			{ text: "x\ny" },
			{ text: "Brazil" },
			{ text: "https://x.test" },
			{ date: "2026-12-14" },
			{ yesNo: false },
			{ choices: ["AWS", "GCP"] },
			{ amount: 7000, currency: "EUR", period: "month" },
			{ fileName: "cv.pdf", fileLocation: "/tmp/cv.pdf" },
			undefined,
			{ text: "v" },
		]);
		expect(items[10]?.originNote).toBe("typed on the Acme form");
		expect(items[0]).toMatchObject({ key: "s.text", label: "A", type: "text" });
	});

	it("keeps the file's order and reads an empty profile", () => {
		expect(
			parseYaml(
				"profile:\n  b:\n    x: { label: X, type: text }\n  a:\n    y: { label: Y, type: text }\n",
			).map((i) => i.key),
		).toEqual(["b.x", "a.y"]);
		expect(parseYaml("profile:\n")).toEqual([]);
	});

	it("refuses a file that does not parse, naming the line", () => {
		expect(failure("profile:\n  a:\n    b: [unclosed\n")).toMatch(
			/^Line \d+: /,
		);
		expect(failure("profile:\n  a:\n    b: 1\n    b: 2\n")).toMatch(
			/^Line 4: /,
		);
	});

	it("refuses a file without profile", () => {
		expect(failure("")).toContain("profile");
		expect(failure("other: 1\n")).toContain("profile");
		expect(failure("- a\n")).toContain("profile");
	});

	it("refuses an unknown type, naming the key", () => {
		expect(
			failure("profile:\n  s:\n    x: { label: X, type: number }\n"),
		).toContain('Entry "s.x"');
	});

	it("refuses a value of the wrong shape, naming the key", () => {
		const bad = (type: string, value: string) =>
			failure(
				`profile:\n  s:\n    x: { label: X, type: ${type}, value: ${value} }\n`,
			);
		expect(bad("text", "5551234")).toContain('Entry "s.x"');
		expect(bad("yes_no", "maybe")).toContain("true or false");
		expect(bad("multi_choice", "AWS")).toContain("list of text");
		expect(
			bad("money", "{ amount: x, currency: EUR, period: month }"),
		).toContain("amount");
		expect(
			bad("money", "{ amount: 1, currency: EUR, period: week }"),
		).toContain("period");
		expect(bad("file", "{ location: /tmp }")).toContain("name");
		expect(bad("file", "plain")).toContain("a map");
	});

	it("refuses an unknown key in an entry, a bad name and a stray scalar", () => {
		expect(
			failure("profile:\n  s:\n    x: { label: X, type: text, extra: 1 }\n"),
		).toContain('unknown key "extra"');
		expect(
			failure("profile:\n  S:\n    x: { label: X, type: text }\n"),
		).toContain('"S"');
		expect(failure("profile:\n  s:\n    x: 5\n")).toContain('"s.x"');
		expect(failure("profile:\n  x: { label: X, type: text }\n")).toContain(
			"section",
		);
		expect(
			failure(
				"profile:\n  s:\n    x: { label: X, type: text, value: v }\n    y: { value: v }\n",
			),
		).toContain('"s.y.value"');
	});

	it("refuses a value without a type", () => {
		expect(
			failure("profile:\n  s:\n    x: { label: X, value: v }\n"),
		).toContain("needs a type");
	});
});

describe("export then parse", () => {
	it("gives back each entry's key, label, type, value and note", () => {
		const entries: ExportEntry[] = [
			entry("identity.full_name", "text", {
				label: "Full name",
				value: { text: "Example Name" },
			}),
			entry("identity.phone", "text", { label: "Phone", position: 1 }),
			entry("pay.expected_eur_b2b", "money", {
				label: "Expected pay, EUR, B2B",
				value: { amount: 7000, currency: "EUR", period: "month" },
			}),
			entry("answers.why_sre", "long_text", {
				label: "Why do you want to work in SRE?",
				value: { text: "One\n\nTwo: three" },
				originNote: "typed on the Acme form",
			}),
			entry("languages.list", "multi_choice", {
				label: "Languages",
				value: { choices: ["English", "yes", "123"] },
			}),
			entry("documents.resume", "file", {
				label: "Resume",
				value: { fileName: "cv.pdf", fileLocation: "/tmp/cv.pdf" },
			}),
			entry("availability.start", "date", {
				label: "Start",
				value: { date: "2026-12-14" },
			}),
			entry("compliance.consent", "yes_no", {
				label: "Consent",
				value: { yesNo: true },
			}),
			entry("links.home", "link", {
				label: "Home",
				value: { text: "https://example.test/a?b=c" },
			}),
		];
		const items = parseYaml(exportYaml(entries));
		const byKey = new Map(items.map((i) => [i.key, i]));
		expect(items).toHaveLength(entries.length);
		for (const e of entries) {
			expect(byKey.get(e.key)).toMatchObject({
				label: e.label,
				type: e.type,
				...(e.value === null ? {} : { value: e.value }),
				...(e.originNote === null ? {} : { originNote: e.originNote }),
			});
		}
	});
});

describe("docs/profile-starter.yaml", () => {
	const items = parseYaml(
		readFileSync(
			new URL("../../../docs/profile-starter.yaml", import.meta.url),
			"utf8",
		),
	);

	it("parses, with a label and a type on every entry and no value", () => {
		expect(items.length).toBeGreaterThan(50);
		for (const item of items) {
			expect(item.label, item.key).toBeTruthy();
			expect(item.type, item.key).toBeDefined();
			expect(item.value, item.key).toBeUndefined();
		}
		expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
	});

	it("covers the fifteen modules of real forms", () => {
		const sections = [...new Set(items.map((i) => i.key.split(".")[0]))];
		expect(sections).toEqual([
			"identity",
			"location",
			"links",
			"documents",
			"work_authorization",
			"pay",
			"employment_model",
			"availability",
			"languages",
			"experience",
			"education",
			"compliance",
			"diversity",
			"answers",
			"source",
		]);
	});
});
