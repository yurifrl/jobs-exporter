/**
 * The YAML parser the manifest checker reads with (`#yaml` in package.json).
 * On the server and in tests this is the `yaml` package itself. The browser
 * build gets `yaml-lib.browser.ts` instead, so the web's main bundle never
 * holds `yaml`: the page loads it with `@exporter/blocks/manifest` when a
 * manifest exercise is shown.
 */
export {
	isAlias,
	isMap,
	isScalar,
	isSeq,
	LineCounter,
	parseAllDocuments,
} from "yaml";

/** Nothing to do here: this build has `yaml` already (see yaml-lib.browser.ts). */
export function installYaml(_yaml: typeof import("yaml")): void {}
