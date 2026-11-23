import { describe, expect, test } from "bun:test";
import {
	ConfigError,
	DEFAULT_AGENTS_DIR,
	DEFAULT_EVIDENCE_DIR,
	isRegionZone,
	readAgentSettings,
	readApplySettings,
	readFormSettings,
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

describe("agent settings", () => {
	test("are off, and read the agents folder at the repository root, unless set", () => {
		expect(readAgentSettings({})).toEqual({
			agentsEnabled: false,
			agentsDir: DEFAULT_AGENTS_DIR,
		});
		expect(DEFAULT_AGENTS_DIR.endsWith("/agents")).toBe(true);
	});

	test("read AGENTS_ENABLED and AGENTS_DIR", () => {
		expect(
			readAgentSettings({ AGENTS_ENABLED: "1", AGENTS_DIR: " /srv/agents " }),
		).toEqual({ agentsEnabled: true, agentsDir: "/srv/agents" });
		expect(readAgentSettings({ AGENTS_ENABLED: "false" }).agentsEnabled).toBe(
			false,
		);
	});

	test("name the variable when the switch is not 1, 0, true or false", () => {
		expect(() => readAgentSettings({ AGENTS_ENABLED: "yes" })).toThrow(
			ConfigError,
		);
		expect(() => readAgentSettings({ AGENTS_ENABLED: "yes" })).toThrow(
			"AGENTS_ENABLED",
		);
	});
});

describe("form settings", () => {
	test("are unset unless FIRECRAWL_URL and FIRECRAWL_TOKEN are", () => {
		expect(readFormSettings({})).toEqual({
			firecrawlUrl: null,
			firecrawlToken: null,
		});
		expect(
			readFormSettings({
				FIRECRAWL_URL: " http://127.0.0.1:3002/ ",
				FIRECRAWL_TOKEN: " secret ",
			}),
		).toEqual({
			firecrawlUrl: "http://127.0.0.1:3002",
			firecrawlToken: "secret",
		});
	});

	test("name the variable when the address is not http or https", () => {
		for (const bad of ["firecrawl", "ftp://x.test", "not a url"]) {
			expect(() => readFormSettings({ FIRECRAWL_URL: bad })).toThrow(
				"FIRECRAWL_URL",
			);
		}
	});
});

describe("readApplySettings", () => {
	test("is off by default, with the evidence in .tmp/evidence and the page at the API's port", () => {
		expect(readApplySettings({})).toEqual({
			submitDriver: "off",
			evidenceDir: DEFAULT_EVIDENCE_DIR,
			appUrl: "http://127.0.0.1:4400",
		});
		expect(DEFAULT_EVIDENCE_DIR.endsWith("/.tmp/evidence")).toBe(true);
		expect(readApplySettings({ API_PORT: "4500" }).appUrl).toBe(
			"http://127.0.0.1:4500",
		);
	});

	test("takes the driver, the evidence folder and the page's address", () => {
		expect(
			readApplySettings({
				SUBMIT_DRIVER: "Playwright",
				PLAYWRIGHT_WS_URL: "ws://127.0.0.1:3000/",
				EVIDENCE_DIR: "/data/evidence",
				APP_URL: "https://exporter.example.test/",
			}),
		).toEqual({
			submitDriver: "playwright",
			evidenceDir: "/data/evidence",
			appUrl: "https://exporter.example.test",
		});
		expect(
			readApplySettings({
				SUBMIT_DRIVER: "firecrawl",
				FIRECRAWL_URL: "http://127.0.0.1:3002",
			}).submitDriver,
		).toBe("firecrawl");
	});

	test("name the variable when the driver is unknown or what it needs is missing", () => {
		expect(() => readApplySettings({ SUBMIT_DRIVER: "selenium" })).toThrow(
			"SUBMIT_DRIVER",
		);
		expect(() => readApplySettings({ SUBMIT_DRIVER: "playwright" })).toThrow(
			"PLAYWRIGHT_WS_URL",
		);
		expect(() => readApplySettings({ SUBMIT_DRIVER: "firecrawl" })).toThrow(
			"FIRECRAWL_URL",
		);
		expect(() => readApplySettings({ APP_URL: "app.test" })).toThrow("APP_URL");
		expect(() => readApplySettings({ SUBMIT_DRIVER: "selenium" })).toThrow(
			ConfigError,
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
