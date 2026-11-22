import { describe, expect, it } from "vitest";
import { derive } from "../derive.ts";
import { locationScope, readDegree, readRemoteScope } from "./eligibility.ts";
import { yearlyUsd } from "./usd.ts";

const remote = (locationText: string | null, description = "") =>
	readRemoteScope({ locationText, workplace: "remote", description });

describe("locationScope", () => {
	it.each([
		["Anywhere in the World", "worldwide"],
		["Anywhere in the World, 🇺🇸 United States of America", "worldwide"],
		["Worldwide", "worldwide"],
		["USA", "us-only"],
		["US Only", "us-only"],
		["Remote - US", "us-only"],
		["Remote, EST United States", "us-only"],
		["Salt Lake City, UT", "us-only"],
		["Europe Only", "eu-only"],
		["Glasgow, Scotland, United Kingdom", "eu-only"],
		["Germany,  Hungary,  Poland,  Romania,  UK", "eu-only"],
		["Canada,  USA", "other"],
		["EMEA,  USA", "other"],
		["Toronto, Ontario, Canada", "other"],
		["Brazil", "brazil-ok"],
		["Campinas, São Paulo, Brazil", "brazil-ok"],
		["LATAM,  Canada,  USA", "latam"],
		["Latin America Only", "latam"],
		["Americas Only", "americas"],
		["San Francisco", "us-only"],
		["Western US", "us-only"],
		["Atlanta; Charlotte", "us-only"],
		["US CA - Remote", "us-only"],
		["CN - Shenzhen; CN - Guangzhou", "other"],
		["HK - Hong Kong SAR", "other"],
		["Remote-NAMER", "other"],
		["Remote-Germany", "eu-only"],
		["London-UK", "eu-only"],
		["Zürich, CH", "eu-only"],
		["Sao Jose dos Campos", "brazil-ok"],
	])("%s is %s", (location, scope) => {
		expect(locationScope(location)).toBe(scope);
	});

	it("names nothing for an empty, bare remote or unknown place", () => {
		expect(locationScope(null)).toBeNull();
		expect(locationScope("Remote")).toBeNull();
		expect(locationScope("Atlantis")).toBeNull();
	});
});

describe("readRemoteScope", () => {
	it("lets a location that names a region decide", () => {
		expect(
			remote("USA", "Our team spans the globe, with teammates across Brazil."),
		).toBe("us-only");
	});

	it("reads the text when the location says nothing or worldwide", () => {
		expect(remote(null, "We are open to candidates in Brazil.")).toBe(
			"brazil-ok",
		);
		expect(remote(null, "Hiring across LATAM.")).toBe("latam");
		expect(remote("Remote", "This role is US-only.")).toBe("us-only");
		expect(
			remote(
				"Anywhere in the World",
				"You must reside in the United States to apply.",
			),
		).toBe("us-only");
		expect(remote(null, "You must be authorized to work in the US.")).toBe(
			"us-only",
		);
		expect(remote(null, "Applicants must be based in the UK.")).toBe("eu-only");
		expect(remote(null, "Work from anywhere.")).toBe("worldwide");
	});

	it("keeps a role open when nothing says otherwise", () => {
		expect(remote(null, "A great remote job.")).toBe("unknown");
	});

	it("treats an on-site role outside Brazil as other", () => {
		expect(
			readRemoteScope({ locationText: "Toronto", workplace: "onsite" }),
		).toBe("other");
		expect(
			readRemoteScope({
				locationText: "São Paulo, Brazil",
				workplace: "hybrid",
			}),
		).toBe("brazil-ok");
	});
});

describe("readDegree", () => {
	it.each([
		["Bachelor’s degree in Computer Science required.", "yes"],
		["BS in Computer Science.", "yes"],
		["Bachelor's degree in CS or equivalent practical experience.", "no"],
		["A degree is not required.", "no"],
		["Master's degree preferred.", "no"],
		["5+ years with Kubernetes.", "unknown"],
	])("%s is %s", (text, expected) => {
		expect(readDegree(text)).toBe(expected);
	});
});

describe("yearlyUsd", () => {
	it("takes the middle of the range in USD", () => {
		expect(
			yearlyUsd({ payMin: 100_000, payMax: 140_000, payCurrency: "USD" }),
		).toBe(120_000);
		expect(
			yearlyUsd({ payMin: 100_000, payMax: null, payCurrency: "EUR" }),
		).toBe(108_000);
	});

	it("gives null for an unknown currency or an implausible amount", () => {
		expect(yearlyUsd({ payMin: 1, payMax: 2, payCurrency: "USD" })).toBeNull();
		expect(
			yearlyUsd({ payMin: 100_000, payMax: null, payCurrency: "XYZ" }),
		).toBeNull();
		expect(
			yearlyUsd({ payMin: 260_000_000, payMax: null, payCurrency: "USD" }),
		).toBeNull();
		expect(
			yearlyUsd({ payMin: null, payMax: null, payCurrency: null }),
		).toBeNull();
	});

	// Real records from the live database, 2026-11-22.
	it("gives null for a million or more, and keeps a real $850,000 top", () => {
		// Himalayas, "Member of Technical Staff, Realm Lab": stated so, annual USD.
		expect(
			yearlyUsd({ payMin: 600_000, payMax: 2_000_000, payCurrency: "USD" }),
		).toBeNull();
		// Ashby, a Mexico City tier marked USD.
		expect(
			yearlyUsd({ payMin: 1_167_000, payMax: 1_400_000, payCurrency: "USD" }),
		).toBeNull();
		// Greenhouse, Anthropic, "$500,000—$850,000 USD".
		expect(
			yearlyUsd({ payMin: 500_000, payMax: 850_000, payCurrency: "USD" }),
		).toBe(675_000);
	});

	it("gives null for a range too wide to rank by", () => {
		// Greenhouse "$50-$500K"; Jobicy 600 to 12,000 USD.
		expect(
			yearlyUsd({ payMin: 50_000, payMax: 500_000, payCurrency: "USD" }),
		).toBeNull();
		expect(
			yearlyUsd({ payMin: 600, payMax: 12_000, payCurrency: "USD" }),
		).toBeNull();
		// A wide but real range is kept: "$122,800—$405,600 USD".
		expect(
			yearlyUsd({ payMin: 122_800, payMax: 405_600, payCurrency: "USD" }),
		).toBe(264_200);
	});
});

describe("derive", () => {
	it("works out all three fields", () => {
		expect(
			derive({
				title: "Senior SRE",
				locationText: "LATAM",
				workplace: "remote",
				description: "No degree required.",
				payMin: 60_000,
				payMax: 80_000,
				payCurrency: "USD",
			}),
		).toEqual({
			remoteScope: "latam",
			requiresDegree: "no",
			payYearlyUsd: 70_000,
		});
	});
});
