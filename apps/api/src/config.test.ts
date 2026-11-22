import { describe, expect, test } from "bun:test";
import { ConfigError, isRegionZone, readRunSettings } from "./config.ts";

describe("APP_TIMEZONE", () => {
	test("accepts IANA region names and UTC", () => {
		for (const zone of [
			"America/Sao_Paulo",
			"America/Argentina/Buenos_Aires",
			"Europe/London",
			"UTC",
		]) {
			expect(isRegionZone(zone)).toBe(true);
			expect(readRunSettings({ APP_TIMEZONE: zone }).timeZone).toBe(zone);
		}
		expect(readRunSettings({}).timeZone).toBe("America/Sao_Paulo");
	});

	test("refuses offsets and Etc zones, which Postgres may read differently", () => {
		for (const zone of [
			"-03:00",
			"+03:00",
			"Etc/GMT+3",
			"Etc/GMT-3",
			"UTC-3",
		]) {
			expect(isRegionZone(zone)).toBe(false);
			expect(() => readRunSettings({ APP_TIMEZONE: zone })).toThrow(
				ConfigError,
			);
		}
	});

	test("refuses a name no time zone database knows", () => {
		expect(() => readRunSettings({ APP_TIMEZONE: "Not/A_Zone" })).toThrow(
			ConfigError,
		);
	});
});
