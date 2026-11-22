// Every activity the worker registers. Activities run in the worker's
// process (not in the workflow sandbox), so I/O belongs here.

/**
 * Describes the runtime the worker runs on: `bun 1.4.4` on Bun, or
 * `node 26.13.1` on Node (the fallback). The ping workflow returns it, which
 * shows activities run on the worker.
 */
export async function describeWorker(): Promise<string> {
	const bun = process.versions.bun;
	return bun ? `bun ${bun}` : `node ${process.versions.node}`;
}
