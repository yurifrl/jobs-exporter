import { describe, expect, it } from "vitest";
import { isLinkedIn, linkedinReader } from "./linkedin.ts";
import { readForm } from "./readers.ts";

describe("linkedinReader", () => {
	it.each([
		"https://www.linkedin.com/jobs/view/123",
		"https://linkedin.com/jobs/view/123",
		"https://de.linkedin.com/jobs/view/123",
		"https://lnkd.in/abc",
	])("matches %s", (link) => {
		expect(isLinkedIn(new URL(link))).toBe(true);
		expect(linkedinReader.matches(new URL(link))).toBe(true);
	});

	it.each([
		"https://notlinkedin.com/jobs",
		"https://linkedin.com.example.test/jobs",
		"https://example.test/linkedin.com",
	])("does not match %s", (link) => {
		expect(isLinkedIn(new URL(link))).toBe(false);
	});

	it("answers link only and never calls http", async () => {
		let calls = 0;
		const http = async () => {
			calls += 1;
			return new Response("");
		};
		const read = await readForm(
			new URL("https://www.linkedin.com/jobs/view/123"),
			{ http, firecrawl: { url: "http://127.0.0.1:3002", token: null } },
		);
		expect(read.reader).toBe("linkedin");
		expect(read.mode).toBe("link_only");
		expect(read.fields).toEqual([]);
		expect(read.note).toContain("Open the page yourself");
		expect(calls).toBe(0);
	});
});
