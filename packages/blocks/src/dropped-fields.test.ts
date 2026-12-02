/**
 * json-render issue 222, against the pinned 0.23.2 and the official React
 * schema: `catalog.validate()` succeeds and silently drops element-level
 * `on` and `watch` and the spec-level `state`. `repeat` and `visible` are
 * declared in 0.23.2's schema and survive. Props are not checked per type at
 * all once a catalog has more than one component (`propsOf` falls back to
 * `z.record(z.string(), z.unknown())`).
 */
import { defineCatalog } from "@json-render/core";
import { schema as reactSchema } from "@json-render/react/schema";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { checkPage } from "./check.ts";

const official = defineCatalog(reactSchema, {
	components: {
		Button: {
			props: z.object({ label: z.string() }),
			slots: [],
			description: "A button",
		},
		Text: {
			props: z.object({ text: z.string() }),
			slots: [],
			description: "Text",
		},
	},
	actions: {},
});

const spec = {
	root: "main",
	elements: {
		main: {
			type: "Button",
			props: { label: "Click me" },
			children: [],
			on: {
				press: {
					action: "setState",
					params: { statePath: "/count", value: 1 },
				},
			},
			watch: {
				"/count": {
					action: "setState",
					params: { statePath: "/seen", value: true },
				},
			},
			visible: { $state: "/show" },
			repeat: { statePath: "/items" },
		},
	},
	state: { count: 0 },
};

describe("issue 222 on @json-render 0.23.2", () => {
	test("validate() succeeds and drops on, watch and state", () => {
		const result = official.validate(spec);
		expect(result.success).toBe(true);
		// biome-ignore lint/suspicious/noExplicitAny: inspecting library output
		const data = result.data as any;
		expect(data.elements.main.on).toBeUndefined();
		expect(data.elements.main.watch).toBeUndefined();
		expect(data.state).toBeUndefined();
		expect(data.elements.main.visible).toEqual({ $state: "/show" });
		expect(data.elements.main.repeat).toEqual({ statePath: "/items" });
	});

	test("validate() does not check props per component in a multi-component catalog", () => {
		const bad = structuredClone(spec);
		// biome-ignore lint/suspicious/noExplicitAny: wrong on purpose
		(bad.elements.main.props as any).label = 42;
		expect(official.validate(bad).success).toBe(true);
	});

	test("a one-component catalog does check props, and strips unknown props", () => {
		const one = defineCatalog(reactSchema, {
			components: {
				Button: {
					props: z.object({ label: z.string() }),
					slots: [],
					description: "A button",
				},
			},
			actions: {},
		});
		const bad = structuredClone(spec);
		// biome-ignore lint/suspicious/noExplicitAny: wrong on purpose
		(bad.elements.main.props as any).label = 42;
		expect(one.validate(bad).success).toBe(false);
		const extra = structuredClone(spec);
		// biome-ignore lint/suspicious/noExplicitAny: extra on purpose
		(extra.elements.main.props as any).colour = "red";
		// biome-ignore lint/suspicious/noExplicitAny: inspecting library output
		const data = one.validate(extra).data as any;
		expect(data.elements.main.props.colour).toBeUndefined();
	});

	test("our check refuses what the library drops instead of losing it", () => {
		const result = checkPage(spec);
		expect(result.ok).toBe(false);
	});
});
