// The posting classifier (D70, proposed): typed, filterable attributes read
// from a posting, by rules first and Jev for what the rules leave unknown.
// See "Classifier" in docs/designs/exporter-v1.md.

export * from "./attributes.ts";
export {
	createJev,
	JEV_MODEL,
	type Jev,
	MIN_CONFIDENCE,
	MIN_CONFIDENCE_TO_DROP,
	OPENROUTER_BASE_URL,
	type Refined,
	refineWithJev,
	unknownAttributes,
} from "./jev.ts";
export { brazilVerdict, classifyByRules } from "./rules.ts";
export { KNOWN_SKILLS } from "./skills.ts";
export {
	type ClassifyCounts,
	type ClassifyItem,
	type ClassifyOptions,
	classifyAndSave,
	needsClassifying,
} from "./store.ts";
export { postingClassifications } from "./tables.ts";
