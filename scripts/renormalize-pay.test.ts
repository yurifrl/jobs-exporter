import { describe, expect, it } from "bun:test";
import { payChange } from "./renormalize-pay.ts";

describe("payChange", () => {
	const stored = {
		payMin: 826_000,
		payMax: 1_000_000,
		payCurrency: "USD",
		payText: "MX$826K - MX$1M",
	};

	it("gives the new pay when any field differs", () => {
		expect(payChange(stored, { ...stored, payCurrency: "MXN" })).toEqual({
			...stored,
			payCurrency: "MXN",
		});
	});

	it("gives null when nothing differs", () => {
		expect(payChange(stored, { ...stored })).toBeNull();
	});
});
