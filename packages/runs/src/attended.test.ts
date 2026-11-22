import { describe, expect, it } from "vitest";
import { unattendedRefusal } from "./attended.ts";

const plugin = (
	enforcesRecordLimit: "yes" | "no" | "unknown",
	capExceededRunId: number | null = null,
) => ({ name: "linkedin.brightdata", enforcesRecordLimit, capExceededRunId });

describe("unattendedRefusal", () => {
	it("lets the page and the CLI run any plugin", () => {
		for (const by of ["page", "cli"] as const) {
			expect(unattendedRefusal(plugin("unknown"), by)).toBeUndefined();
			expect(unattendedRefusal(plugin("no", 3), by)).toBeUndefined();
		}
	});

	it("refuses chat, MCP, an agent and the schedule unless the plugin declares yes", () => {
		for (const by of ["chat", "mcp", "schedule", "agent"] as const) {
			expect(unattendedRefusal(plugin("unknown"), by)).toContain(
				'enforcesRecordLimit "unknown"',
			);
			expect(unattendedRefusal(plugin("no"), by)).toContain('"no"');
			expect(unattendedRefusal(plugin("yes"), by)).toBeUndefined();
		}
	});

	it("refuses unattended runs of a plugin that fetched past its cap", () => {
		expect(unattendedRefusal(plugin("yes", 7), "chat")).toContain("run 7");
	});
});
