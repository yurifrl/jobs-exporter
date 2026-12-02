/** Writes the catalog's LLM prompt and JSON Schemas (library and ours) to a folder. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { catalog, storedPageSchema } from "./src/index.ts";

const out = process.argv[2] ?? "spike-out";
mkdirSync(out, { recursive: true });
const files: Record<string, string> = {
	"prompt.txt": catalog.prompt({
		system: "You write study pages for one reader.",
	}),
	"prompt-merge-patch.txt": catalog.prompt({ editModes: ["patch", "merge"] }),
	"schema.library.json": JSON.stringify(catalog.jsonSchema(), null, 2),
	"schema.library.strict.json": JSON.stringify(
		catalog.jsonSchema({ strict: true }),
		null,
		2,
	),
	"schema.ours.json": JSON.stringify(z.toJSONSchema(storedPageSchema), null, 2),
};
for (const [name, text] of Object.entries(files)) {
	writeFileSync(join(out, name), text);
	console.log(`${name}\t${text.length} chars`);
}
