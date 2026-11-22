import { describe, expect, it } from "vitest";
import { companyNameKey, EmptyCompanyNameError } from "./name.ts";

describe("companyNameKey", () => {
	it.each([
		"Acme, Inc.",
		"ACME",
		" acme  ltd ",
		"Acme Co., Ltd.",
		"Acme-Corp",
		"Acme Inc Inc",
		"Acme AG",
	])("%j gives acme", (name) => {
		expect(companyNameKey(name)).toBe("acme");
	});

	it.each([
		["Banco do Brasil S.A.", "banco do brasil"],
		["AT&T", "at and t"],
		["Johnson & Johnson", "johnson and johnson"],
		["O'Reilly Media", "oreilly media"],
		["Zoë Müller GmbH", "zoe muller"],
		["Société Générale", "societe generale"],
		["Яндекс", "яндекс"],
		["字节跳动", "字节跳动"],
	])("%j gives %j", (name, key) => {
		expect(companyNameKey(name)).toBe(key);
	});

	it.each([
		["Co", "co"],
		["L.L.C.", "llc"],
		["Inc Inc", "inc inc"],
	])("keeps %j as %j when dropping would leave nothing", (name, key) => {
		expect(companyNameKey(name)).toBe(key);
	});

	it.each(["...", "   ", "—"])("throws for %j, naming it", (name) => {
		expect(() => companyNameKey(name)).toThrow(EmptyCompanyNameError);
		expect(() => companyNameKey(name)).toThrow(JSON.stringify(name));
	});
});
