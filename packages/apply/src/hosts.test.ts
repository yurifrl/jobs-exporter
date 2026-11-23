import { describe, expect, it } from "vitest";
import { nonPublicHost } from "./hosts.ts";

describe("nonPublicHost", () => {
	it.each([
		"http://127.0.0.1/x",
		"http://127.0.0.2/",
		"http://0.0.0.0/",
		"http://2130706433/",
		"http://10.0.0.5/",
		"http://169.254.169.254/latest",
		"http://[::1]/",
		"http://[::ffff:7f00:1]/",
		"https://8.8.8.8/",
		"http://localhost/",
		"http://localhost./",
		"http://LocalHost:3000/",
		"http://app.localhost/",
		"http://api:4400/",
		"http://postgres:5432/",
		"http://playwright:3000/",
		"http://printer.local/",
		"http://db.internal/",
	])("names %s as not public", (value) => {
		expect(nonPublicHost(value)).not.toBeNull();
	});

	it.each([
		"https://jobs.example.test/apply",
		"https://Jobs.Example.test./apply",
		"http://example.test:8080/x",
		"https://boards.greenhouse.io/acme/jobs/1",
	])("lets %s be", (value) => {
		expect(nonPublicHost(value)).toBeNull();
	});

	it("says nothing about an address that does not parse (the callers refuse it elsewhere)", () => {
		expect(nonPublicHost("not an address")).toBeNull();
	});
});
