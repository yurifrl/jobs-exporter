import { afterEach, describe, expect, test } from "bun:test";
import { saveAs } from "./download.ts";

const YAML = {
	mime: "text/yaml",
	description: "YAML file",
	extensions: [".yml"],
};

const host = globalThis as { window?: unknown };
afterEach(() => {
	delete host.window;
});

describe("saveAs with the system's save window", () => {
	test("opens the window before it asks for the text, then writes the text to the chosen file", async () => {
		const steps: string[] = [];
		host.window = {
			showSaveFilePicker: async (options: { suggestedName: string }) => {
				steps.push(`pick ${options.suggestedName}`);
				return {
					createWritable: async () => ({
						write: async (text: string) => {
							steps.push(`write ${text}`);
						},
						close: async () => {
							steps.push("close");
						},
					}),
				};
			},
		};
		const saved = await saveAs("sam.yml", YAML, async () => {
			steps.push("make");
			return "title: T\n";
		});
		expect(saved).toBe(true);
		expect(steps).toEqual([
			"pick sam.yml",
			"make",
			"write title: T\n",
			"close",
		]);
	});

	test("closing the window is not an error: nothing is made or written", async () => {
		let made = false;
		host.window = {
			showSaveFilePicker: async () => {
				throw new DOMException("closed", "AbortError");
			},
		};
		const saved = await saveAs("sam.yml", YAML, async () => {
			made = true;
			return "";
		});
		expect(saved).toBe(false);
		expect(made).toBe(false);
	});

	test("another failure of the window is reported", async () => {
		host.window = {
			showSaveFilePicker: async () => {
				throw new DOMException("no", "SecurityError");
			},
		};
		await expect(saveAs("sam.yml", YAML, async () => "")).rejects.toThrow("no");
	});
});
