import type { EntryStart } from "@exporter/contract";
import { hashOf } from "../../../route.ts";

/** Where an entry's Start goes: the one place that turns an `EntryStart` into a hash. */
export function startHash(start: EntryStart): string {
	switch (start.to) {
		case "topic":
			return hashOf(`study/topic/${start.topic}`);
		case "block":
			return hashOf(`study/topic/${start.topic}`, { block: start.block });
		case "drill":
			return hashOf(`study/drill/${start.topic}`, { block: start.block });
		case "company":
			return `#study/company/${start.companyId}`;
		case "sheet":
			return `#study/sheet/${start.submissionId}`;
	}
}
