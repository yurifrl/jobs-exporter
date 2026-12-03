// The SQL exercise engine's worker thread (ST5, docs/designs/study-st5.md §3).
// Learner- and agent-written SQL runs here, in PGlite: a separate Postgres
// compiled to WASM, in memory, whose file system is Emscripten's own (no host
// directory is mounted) and which has no sockets. This file imports only
// PGlite and `node:worker_threads`, receives only statements and query text
// by message, and never reads the environment; a test reads it to keep it so.
//
// Every query runs in a database of its own: a new PGlite instance restored
// from the dataset's template (a data directory dumped once per dataset), in
// a read-only transaction as the role `learner`, through `DECLARE CURSOR`
// (only a SELECT, VALUES or TABLE) and the extended protocol (one statement).
// The instance is closed afterwards, so nothing a query does survives it.
// `statement_timeout` does not fire inside PGlite (F3), so the host's hard
// deadline, which terminates this thread, bounds CPU time.
import { parentPort } from "node:worker_threads";

// Nothing here may reach the network; PGlite loads its WASM from its own files.
for (const name of ["fetch", "WebSocket", "XMLHttpRequest", "EventSource"]) {
	Reflect.deleteProperty(globalThis, name);
}
const { PGlite } = await import("@electric-sql/pglite");
type Instance = InstanceType<typeof PGlite>;

export type Statement = { text: string; params: (string | null)[] };
export type WorkerJob =
	| { id: number; type: "load"; plan: Statement[] }
	| {
			id: number;
			type: "run";
			/** Names the dataset and its version; a new key builds a new template. */
			dataset: string;
			plan: Statement[];
			queries: string[];
	  };
export type QueryOutcome =
	| {
			ok: true;
			columns: { name: string; oid: number }[];
			rows: (string | null)[][];
			truncated: boolean;
			ms: number;
	  }
	| { ok: false; code: "query_failed"; message: string; position?: number };
export type WorkerMessage =
	| { id: number; type: "started"; index: number }
	| { id: number; type: "outcome"; index: number; outcome: QueryOutcome }
	| { id: number; type: "loaded"; error: string | null; heapBytes: number }
	| { id: number; type: "done"; heapBytes: number }
	| { id: number; type: "failed"; error: string };

/** The most rows a query returns, and the most characters of text in them. */
export const ROWS_MAX = 1_000;
export const TEXT_MAX = 256_000;
/** How many dataset templates this thread keeps (each about 40 MB). */
const TEMPLATES_MAX = 2;

/** Functions no learner may call (they read files, sleep or change settings). */
const REVOKED = [
	"set_config",
	"pg_read_file",
	"pg_read_binary_file",
	"pg_ls_dir",
	"pg_stat_file",
	"lo_import",
	"lo_export",
	"pg_sleep",
	"pg_sleep_for",
	"pg_sleep_until",
	"dblink",
	"dblink_exec",
	"dblink_connect",
	"pg_reload_conf",
	"pg_terminate_backend",
	"pg_cancel_backend",
];

const BASE_SETUP = `
create role learner nologin;
revoke all on schema public from public;
do $$
declare f regprocedure;
begin
	for f in select p.oid::regprocedure from pg_proc p where p.proname = any (array[${REVOKED.map((n) => `'${n}'`).join(",")}]) loop
		execute format('revoke execute on function %s from public', f);
	end loop;
end $$;
`;
const GRANTS = `
grant usage on schema ex to learner;
grant select on all tables in schema ex to learner;
`;
const SESSION =
	"set timezone = 'UTC'; set datestyle = 'ISO'; set intervalstyle = 'postgres'";
const EVALUATION =
	"set transaction read only; set local search_path = ex; set local work_mem = '4MB'; set local temp_file_limit = '16MB'; set local role learner";

/** Every type's parser returns Postgres's text, so the host sees what Postgres printed. */
let parsers: Record<number, (text: string) => string> = {};
let base: Blob | null = null;
const templates = new Map<string, Blob>();
let heapBytes = 0;

function heapOf(db: Instance): number {
	const mod = (db as unknown as { mod?: { wasmMemory?: WebAssembly.Memory } })
		.mod;
	return mod?.wasmMemory?.buffer.byteLength ?? 0;
}

async function open(from?: Blob): Promise<Instance> {
	const db = from ? new PGlite({ loadDataDir: from }) : new PGlite();
	await db.waitReady;
	heapBytes = Math.max(heapBytes, heapOf(db));
	return db;
}

async function baseTemplate(): Promise<Blob> {
	if (base) return base;
	const db = await open();
	try {
		await db.exec(BASE_SETUP);
		const types = await db.query<{ oid: string }>(
			"select oid::int8::text as oid from pg_type",
		);
		parsers = Object.fromEntries(
			types.rows.map((row) => [Number(row.oid), (text: string) => text]),
		);
		base = await db.dumpDataDir("none");
		return base;
	} finally {
		await db.close();
	}
}

/** The template holding `plan` loaded, or Postgres's message when it does not load. */
async function datasetTemplate(
	plan: Statement[],
): Promise<{ template: Blob } | { error: string }> {
	const db = await open(await baseTemplate());
	try {
		for (const statement of plan) {
			await db.query(statement.text, statement.params);
		}
		await db.exec(GRANTS);
		return { template: await db.dumpDataDir("none") };
	} catch (error) {
		return { error: messageOf(error) };
	} finally {
		await db.close();
	}
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** One trailing semicolon and the space around the query are dropped. */
function bare(query: string): string {
	return query.trim().replace(/;\s*$/, "");
}

async function evaluate(template: Blob, query: string): Promise<QueryOutcome> {
	const db = await open(template);
	try {
		await db.exec(SESSION);
		await db.exec("begin");
		await db.exec(EVALUATION);
		const started = performance.now();
		try {
			await db.query(
				`declare learner_cursor no scroll cursor for ${bare(query)}`,
			);
			const fetched = await db.query<Record<string, string | null>>(
				`fetch ${ROWS_MAX + 1} from learner_cursor`,
				[],
				{ parsers, rowMode: "array" },
			);
			const ms = Math.round(performance.now() - started);
			const columns = fetched.fields.map((field) => ({
				name: field.name,
				oid: field.dataTypeID,
			}));
			const all = fetched.rows as unknown as (string | null)[][];
			let truncated = all.length > ROWS_MAX;
			const rows: (string | null)[][] = [];
			let text = 0;
			for (const row of all.slice(0, ROWS_MAX)) {
				text += row.reduce((n, cell) => n + (cell?.length ?? 4), 0);
				if (text > TEXT_MAX) {
					truncated = true;
					break;
				}
				rows.push(row);
			}
			return { ok: true, columns, rows, truncated, ms };
		} catch (error) {
			const position = Number(
				(error as { position?: string | number }).position,
			);
			// The query sits after the cursor's prefix; the position is Yuri's.
			const prefix = "declare learner_cursor no scroll cursor for ".length;
			return {
				ok: false,
				code: "query_failed",
				message: messageOf(error),
				...(Number.isFinite(position) && position > prefix
					? { position: position - prefix }
					: {}),
			};
		}
	} finally {
		// What the query grew the instance to: the host replaces this worker
		// after the job when it passed the cap (WASM memory is outside the
		// worker's heap limits).
		heapBytes = Math.max(heapBytes, heapOf(db));
		await db.close();
	}
}

async function handle(job: WorkerJob): Promise<void> {
	const port = parentPort;
	if (!port) return;
	if (job.type === "load") {
		const loaded = await datasetTemplate(job.plan);
		port.postMessage({
			id: job.id,
			type: "loaded",
			error: "error" in loaded ? loaded.error : null,
			heapBytes,
		} satisfies WorkerMessage);
		return;
	}
	let template = templates.get(job.dataset);
	if (!template) {
		const loaded = await datasetTemplate(job.plan);
		if ("error" in loaded) {
			job.queries.forEach((_, index) => {
				port.postMessage({
					id: job.id,
					type: "outcome",
					index,
					outcome: {
						ok: false,
						code: "query_failed",
						message: `the dataset did not load: ${loaded.error}`,
					},
				} satisfies WorkerMessage);
			});
			port.postMessage({ id: job.id, type: "done", heapBytes });
			return;
		}
		template = loaded.template;
		templates.set(job.dataset, template);
		while (templates.size > TEMPLATES_MAX) {
			const oldest = templates.keys().next().value as string;
			templates.delete(oldest);
		}
	}
	for (const [index, query] of job.queries.entries()) {
		port.postMessage({
			id: job.id,
			type: "started",
			index,
		} satisfies WorkerMessage);
		const outcome = await evaluate(template, query);
		port.postMessage({
			id: job.id,
			type: "outcome",
			index,
			outcome,
		} satisfies WorkerMessage);
	}
	port.postMessage({
		id: job.id,
		type: "done",
		heapBytes,
	} satisfies WorkerMessage);
}

// One job at a time: the host sends the next only after "done" or "loaded".
parentPort?.on("message", (job: WorkerJob) => {
	handle(job).catch((error) => {
		parentPort?.postMessage({
			id: job.id,
			type: "failed",
			error: `the engine failed: ${messageOf(error)}`,
		} satisfies WorkerMessage);
	});
});
