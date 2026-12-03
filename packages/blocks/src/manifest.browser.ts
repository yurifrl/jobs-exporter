/**
 * `@exporter/blocks/manifest` in the browser: loads the `yaml` package,
 * hands it to `#yaml`, then gives the manifest checker. The web imports this
 * with `import()` when a manifest exercise is shown, so `yaml` lives in that
 * lazy chunk and never in the main bundle.
 */
import * as yaml from "yaml";
import { installYaml } from "#yaml";

installYaml(yaml);

export * from "./manifest.ts";
