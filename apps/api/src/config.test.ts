import { describe, expect, test } from "bun:test";
import {
	ConfigError,
	isRegionZone,
	readMailSettings,
	readRunSettings,
} from "./config.ts";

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

describe("mail and calendar settings", () => {
	test("both switches are off and the binary is gws unless set", () => {
		expect(readMailSettings({})).toEqual({
			mailEnabled: false,
			calendarEnabled: false,
			gwsPath: "gws",
		});
	});

	test("reads 1, true, 0 and false, and the binary's path", () => {
		expect(
			readMailSettings({
				MAIL_ENABLED: "1",
				CALENDAR_ENABLED: "TRUE",
				GWS_PATH: " /opt/homebrew/bin/gws ",
			}),
		).toEqual({
			mailEnabled: true,
			calendarEnabled: true,
			gwsPath: "/opt/homebrew/bin/gws",
		});
		expect(
			readMailSettings({ MAIL_ENABLED: "0", CALENDAR_ENABLED: "false" }),
		).toMatchObject({ mailEnabled: false, calendarEnabled: false });
	});

	test("refuses a value that is not a switch, naming the variable", () => {
		expect(() => readMailSettings({ MAIL_ENABLED: "yes" })).toThrow(
			/MAIL_ENABLED/,
		);
	});
});

describe("the defaults of a new filter", () => {
	test("are 1 day and a cap of 250, and the cap is at most 500", () => {
		expect(readRunSettings({})).toMatchObject({
			defaultMaxAgeDays: 1,
			defaultCap: 250,
		});
		expect(readRunSettings({ DEFAULT_CAP: "500" }).defaultCap).toBe(500);
		expect(() => readRunSettings({ DEFAULT_CAP: "501" })).toThrow(
			"DEFAULT_CAP",
		);
	});
});
