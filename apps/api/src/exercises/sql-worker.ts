// The SQL exercise engine's process (ST5, docs/designs/study-st5.md §3).
// Learner- and agent-written SQL runs here, in PGlite: a separate Postgres
// compiled to WASM, in memory, whose file system is Emscripten's own (no host
// directory is mounted) and which has no sockets. The host forks it with an
// empty environment. This file imports only PGlite, receives only statements
// and query text by message, and never reads the environment; a test reads
// it to keep it so.
//
// Every query runs in a database of its own: a new PGlite instance restored
// from the dataset's template (a data directory dumped once per dataset), in
// a read-only transaction as the role `learner`, through `DECLARE CURSOR`
// (only a SELECT, VALUES or TABLE) and the extended protocol (one statement).
// The instance is closed afterwards, so nothing a query does survives it.
// `statement_timeout` does not fire inside PGlite (F3), so the host's hard
// deadline, which kills this process, bounds CPU time.

// Nothing here may reach the network; PGlite loads its WASM from its own files.
for (const name of ["fetch", "WebSocket", "XMLHttpRequest", "EventSource"]) {
	Reflect.deleteProperty(globalThis, name);
}
const { PGlite, protocol } = await import("@electric-sql/pglite");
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
	| {
			id: number;
			type: "loaded";
			error: string | null;
			heapBytes: number;
			rssBytes: number;
	  }
	| { id: number; type: "done"; heapBytes: number; rssBytes: number }
	| { id: number; type: "failed"; error: string };
/** Sent once, when PGlite is loaded and the base template built: jobs may come. */
export type WorkerReady = { type: "ready" };

/** The most rows a query returns, and the most characters of text in them. */
export const ROWS_MAX = 1_000;
export const TEXT_MAX = 256_000;
/** The most characters of any message text (an error, a load failure) sent to the host. */
export const MESSAGE_MAX = 2_000;
/** The most bytes of one error field read (MESSAGE_MAX characters of UTF-8). */
const FIELD_BYTES = MESSAGE_MAX * 4 + 4;
/** The largest row description read (1,664 columns of 63-byte names fit). */
const DESCRIPTION_BYTES = 1_000_000;
/** The most a message to the host may weigh as JSON; a bigger outcome is replaced by a refusal. */
export const POST_MAX = 1_000_000;
/** How many dataset templates this process keeps (each about 40 MB). */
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
/**
 * Nothing goes to the server log: Postgres logs every error with its whole
 * message, and PGlite's stderr turns it into JS strings several times its
 * size (a 100 MB message took the process past 4.5 GB). Only a superuser may
 * set these, so they come before `SET LOCAL ROLE`.
 */
const QUIET =
	"set log_min_messages = 'panic'; set log_min_error_statement = 'panic'";
const SESSION = `${QUIET}; set timezone = 'UTC'; set datestyle = 'ISO'; set intervalstyle = 'postgres'`;
const EVALUATION =
	"set transaction read only; set local search_path = ex; set local work_mem = '4MB'; set local temp_file_limit = '16MB'; set local role learner";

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
		await db.exec(QUIET);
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

/** A text of at most MESSAGE_MAX characters, marked with "…" when cut. */
function capped(text: string): string {
	return text.length > MESSAGE_MAX ? `${text.slice(0, MESSAGE_MAX)}…` : text;
}

function messageOf(error: unknown): string {
	return capped(error instanceof Error ? error.message : String(error));
}

/** One trailing semicolon and the space after the query are dropped; the space before it stays, so Postgres's position counts from the user's first character. */
function bare(query: string): string {
	return query.replace(/\s+$/, "").replace(/;$/, "");
}

/**
 * What Postgres answered to one exchange, read from its wire protocol as it
 * streams out of the instance, so nothing past the caps is ever turned into
 * a JS value: an error field keeps its first MESSAGE_MAX characters (Postgres
 * repeats a bad input in its message, which can be 1 GB), and rows stop at
 * ROWS_MAX or TEXT_MAX (a row too big for what is left is skipped unread).
 * PGlite's own reader would hold the whole message, several times over.
 */
class Reply {
	columns: { name: string; oid: number }[] = [];
	rows: (string | null)[][] = [];
	truncated = false;
	error: { message: string; position?: number } | null = null;
	private text = 0;
	private full = false;
	private readonly header = new Uint8Array(5);
	private headerAt = 0;
	private type = 0;
	private left = 0;
	/** A kept body (row description, data row), or null when skipped. */
	private body: Uint8Array | null = null;
	private bodyAt = 0;
	/** The error response being read field by field. */
	private fields: Map<number, string> | null = null;
	private field = 0;
	private value: Uint8Array = new Uint8Array(FIELD_BYTES);
	private valueAt = 0;
	private valueCut = false;

	push(chunk: Uint8Array): void {
		let i = 0;
		while (i < chunk.length) {
			if (this.headerAt < 5) {
				this.header[this.headerAt++] = chunk[i++] as number;
				if (this.headerAt === 5) this.begin();
				continue;
			}
			const n = Math.min(this.left, chunk.length - i);
			this.consume(chunk.subarray(i, i + n));
			i += n;
			this.left -= n;
			if (this.left === 0) this.end();
		}
	}

	private begin(): void {
		const view = new DataView(this.header.buffer);
		this.type = this.header[0] as number;
		this.left = view.getInt32(1) - 4;
		this.body = null;
		this.bodyAt = 0;
		if (this.type === 0x54 /* T */ && this.left <= DESCRIPTION_BYTES)
			this.body = new Uint8Array(this.left);
		if (this.type === 0x44 /* D */) {
			if (this.full || this.rows.length >= ROWS_MAX) {
				this.truncated = true;
				this.full = true;
			} else if (this.left > (TEXT_MAX - this.text) * 4 + 65_536) {
				this.truncated = true;
				this.full = true;
			} else this.body = new Uint8Array(this.left);
		}
		if (this.type === 0x45 /* E */ && !this.error) {
			this.fields = new Map();
			this.field = 0;
		}
		if (this.left === 0) this.end();
	}

	private consume(bytes: Uint8Array): void {
		if (this.body) {
			this.body.set(bytes, this.bodyAt);
			this.bodyAt += bytes.length;
			return;
		}
		if (!this.fields) return;
		let i = 0;
		while (i < bytes.length) {
			if (this.field === 0) {
				const code = bytes[i++] as number;
				if (code === 0) {
					this.fields = this.finishError(this.fields);
					return;
				}
				this.field = code;
				this.valueAt = 0;
				this.valueCut = false;
				continue;
			}
			const nul = bytes.indexOf(0, i);
			const stop = nul < 0 ? bytes.length : nul;
			const room = FIELD_BYTES - this.valueAt;
			const take = Math.min(room, stop - i);
			this.value.set(bytes.subarray(i, i + take), this.valueAt);
			this.valueAt += take;
			if (stop - i > take) this.valueCut = true;
			i = stop;
			if (nul >= 0) {
				const text = decoder.decode(this.value.subarray(0, this.valueAt));
				this.fields.set(
					this.field,
					this.valueCut || text.length > MESSAGE_MAX
						? `${text.slice(0, MESSAGE_MAX)}…`
						: text,
				);
				this.field = 0;
				i = nul + 1;
			}
		}
	}

	private finishError(fields: Map<number, string>): null {
		const position = Number(fields.get(0x50 /* P */));
		this.error = {
			message: fields.get(0x4d /* M */) ?? "the query failed",
			...(Number.isFinite(position) ? { position } : {}),
		};
		return null;
	}

	private end(): void {
		const body = this.body;
		this.body = null;
		this.headerAt = 0;
		if (!body) return;
		const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
		if (this.type === 0x54) {
			const count = view.getInt16(0);
			const columns: { name: string; oid: number }[] = [];
			let at = 2;
			for (let c = 0; c < count; c++) {
				const nul = body.indexOf(0, at);
				const name = decoder.decode(body.subarray(at, nul));
				at = nul + 1;
				columns.push({ name, oid: view.getUint32(at + 6) });
				at += 18;
			}
			this.columns = columns;
			return;
		}
		// A data row: values in text, -1 for NULL.
		const count = view.getInt16(0);
		const row: (string | null)[] = [];
		let at = 2;
		let text = 0;
		for (let c = 0; c < count; c++) {
			const length = view.getInt32(at);
			at += 4;
			if (length < 0) {
				row.push(null);
				text += 4;
				continue;
			}
			const cell = decoder.decode(body.subarray(at, at + length));
			at += length;
			row.push(cell);
			text += cell.length;
		}
		if (this.text + text > TEXT_MAX) {
			this.truncated = true;
			this.full = true;
			return;
		}
		this.text += text;
		this.rows.push(row);
	}
}

const decoder = new TextDecoder();

/** Sends `messages` to the instance and reads its answer through a Reply. */
async function exchange(db: Instance, messages: Uint8Array[]): Promise<Reply> {
	const reply = new Reply();
	const length = messages.reduce((n, m) => n + m.length, 0);
	const bytes = new Uint8Array(length);
	let at = 0;
	for (const message of messages) {
		bytes.set(message, at);
		at += message.length;
	}
	await db.execProtocolRawStream(bytes, {
		syncToFs: false,
		onRawData: (chunk) => reply.push(chunk),
	});
	return reply;
}

const CURSOR = "declare learner_cursor no scroll cursor for ";

async function evaluate(template: Blob, query: string): Promise<QueryOutcome> {
	const db = await open(template);
	try {
		await db.exec(SESSION);
		await db.exec("begin");
		await db.exec(EVALUATION);
		const started = performance.now();
		// The extended protocol, so the text is one statement only.
		const { serialize } = protocol;
		const declared = await exchange(db, [
			serialize.parse({ text: `${CURSOR}${bare(query)}` }),
			serialize.bind(),
			serialize.execute(),
			serialize.sync(),
		]);
		const fetched = declared.error
			? declared
			: await exchange(db, [
					serialize.query(`fetch ${ROWS_MAX + 1} from learner_cursor`),
				]);
		if (fetched.error) {
			const { message, position } = fetched.error;
			// The query sits after the cursor's prefix; the position is the user's.
			return {
				ok: false,
				code: "query_failed",
				message,
				...(position !== undefined && position > CURSOR.length
					? { position: position - CURSOR.length }
					: {}),
			};
		}
		const ms = Math.round(performance.now() - started);
		const rows = fetched.rows.slice(0, ROWS_MAX);
		const truncated = fetched.truncated || fetched.rows.length > ROWS_MAX;
		return { ok: true, columns: fetched.columns, rows, truncated, ms };
	} finally {
		// What the query grew the instance to: the host replaces this worker
		// after the job when it passed the cap (WASM memory is outside the
		// worker's heap limits).
		heapBytes = Math.max(heapBytes, heapOf(db));
		await db.close();
	}
}

/**
 * Every message to the host goes through here. Each text in it is already
 * capped (MESSAGE_MAX, TEXT_MAX); an outcome that still weighs more than
 * POST_MAX as JSON is replaced by a refusal, so no message can be large.
 */
function post(message: WorkerMessage): void {
	const sent =
		message.type === "outcome" && JSON.stringify(message).length > POST_MAX
			? {
					...message,
					outcome: {
						ok: false as const,
						code: "query_failed" as const,
						message: `the result is larger than ${POST_MAX} bytes`,
					},
				}
			: message;
	process.send?.(sent);
}

async function handle(job: WorkerJob): Promise<void> {
	if (job.type === "load") {
		const loaded = await datasetTemplate(job.plan);
		post({
			id: job.id,
			type: "loaded",
			error: "error" in loaded ? loaded.error : null,
			heapBytes,
			rssBytes: process.memoryUsage.rss(),
		} satisfies WorkerMessage);
		return;
	}
	let template = templates.get(job.dataset);
	if (!template) {
		const loaded = await datasetTemplate(job.plan);
		if ("error" in loaded) {
			job.queries.forEach((_, index) => {
				post({
					id: job.id,
					type: "outcome",
					index,
					outcome: {
						ok: false,
						code: "query_failed",
						message: capped(`the dataset did not load: ${loaded.error}`),
					},
				} satisfies WorkerMessage);
			});
			post({
				id: job.id,
				type: "done",
				heapBytes,
				rssBytes: process.memoryUsage.rss(),
			});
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
		post({
			id: job.id,
			type: "started",
			index,
		} satisfies WorkerMessage);
		const outcome = await evaluate(template, query);
		post({
			id: job.id,
			type: "outcome",
			index,
			outcome,
		} satisfies WorkerMessage);
	}
	post({
		id: job.id,
		type: "done",
		heapBytes,
		rssBytes: process.memoryUsage.rss(),
	} satisfies WorkerMessage);
}

// One job at a time: the host sends the next only after "done" or "loaded".
// The host gone, nothing here outlives it.
process.on("disconnect", () => process.exit(0));
process.on("message", (job: WorkerJob) => {
	handle(job).catch((error) => {
		post({
			id: job.id,
			type: "failed",
			error: `the engine failed: ${messageOf(error)}`,
		} satisfies WorkerMessage);
	});
});

// Starting: PGlite's WASM loads and Postgres initialises on the first
// instance, and the base template is built. The host's start deadline covers
// this; it sends the first job only after "ready", so no job's deadline pays
// for it. A start that fails ends the process, which the host reports.
baseTemplate().then(
	() => process.send?.({ type: "ready" } satisfies WorkerReady),
	() => process.exit(1),
);
