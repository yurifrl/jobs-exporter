// The three readers, in the order the link is matched: the first to match
// wins (`linkedin`, `greenhouse`, then `html`, which matches anything else).

import { greenhouseReader } from "./greenhouse.ts";
import { htmlReader } from "./html.ts";
import { linkedinReader } from "./linkedin.ts";
import type { FormRead, FormReader, ReaderDeps } from "./reader.ts";

export const READERS: readonly FormReader[] = [
	linkedinReader,
	greenhouseReader,
	htmlReader,
];

/** Reads the fields of the form behind `url`, with the first reader that matches. */
export async function readForm(url: URL, deps: ReaderDeps): Promise<FormRead> {
	const reader = READERS.find((candidate) => candidate.matches(url));
	if (reader === undefined) throw new Error("no reader matches the link");
	return reader.read(url, deps);
}
