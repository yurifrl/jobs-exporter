/**
 * The browser's `#yaml`: the same functions, handed to the `yaml` package
 * once `@exporter/blocks/manifest` (manifest.browser.ts) has loaded it and
 * called `installYaml`. Until then every call throws, so nothing in the web
 * can read a manifest by accident without the grader being loaded.
 */
import type * as Yaml from "yaml";

let lib: typeof Yaml | null = null;

export function installYaml(yaml: typeof Yaml): void {
	lib = yaml;
}

function yaml(): typeof Yaml {
	if (lib === null)
		throw new Error(
			"the manifest grader is not loaded: import @exporter/blocks/manifest first",
		);
	return lib;
}

export const isAlias = ((node: unknown) =>
	yaml().isAlias(node)) as typeof Yaml.isAlias;
export const isMap = ((node: unknown) =>
	yaml().isMap(node)) as typeof Yaml.isMap;
export const isScalar = ((node: unknown) =>
	yaml().isScalar(node)) as typeof Yaml.isScalar;
export const isSeq = ((node: unknown) =>
	yaml().isSeq(node)) as typeof Yaml.isSeq;
export const parseAllDocuments = ((source: string, options?: object) =>
	yaml().parseAllDocuments(source, options)) as typeof Yaml.parseAllDocuments;
export const LineCounter = function LineCounter() {
	return new (yaml().LineCounter)();
} as unknown as typeof Yaml.LineCounter;
