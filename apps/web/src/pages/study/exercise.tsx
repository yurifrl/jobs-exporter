// The hands-on checks (ST5, design §7): `sql`, `manifest` and `shell`, on a
// topic page and in the session player. Run is ungraded and unlimited; only
// Check is recorded (L38). SQL runs on the server (`study.runExercise` for
// Run, `study.answer` for Check); a manifest's tests run here with the
// grader loaded only with this item (`@exporter/blocks/manifest`, so `yaml`
// stays out of the main bundle); the terminal is pure and local. What is
// typed survives a reload: in the stored session in the player, in
// localStorage (`exporter.study.draft.<topic>.<block>`) on a topic page.

import {
	type Answer,
	type Cell,
	type CheckBlockContent,
	gradeShell,
	type ManifestResult,
	type ShellDataset,
	type SqlDataset,
	type SqlVerdict,
	type Verdict,
} from "@exporter/blocks";
import type { Chip } from "@exporter/contract";
import { ORPCError } from "@orpc/client";
import {
	type ReactNode,
	type Ref,
	useEffect,
	useId,
	useImperativeHandle,
	useRef,
	useState,
} from "react";
import { describeError } from "../../client.ts";
import { CodeEditor, type LineMark } from "./code.tsx";
import {
	FlagButton,
	type ItemHandle,
	keepTokens,
	type Mode,
	type Submit,
	WhyChips,
} from "./items.tsx";
import type { Draft } from "./session.ts";
import { Terminal } from "./terminal.tsx";

export type HandsOn = Extract<
	CheckBlockContent,
	{ kind: "sql" | "manifest" | "shell" }
>;
type SqlProps = Extract<HandsOn, { kind: "sql" }>;
type ManifestProps = Extract<HandsOn, { kind: "manifest" }>;
type ShellProps = Extract<HandsOn, { kind: "shell" }>;

/** What `study.runExercise` answers. */
export type RunOutput = {
	result: {
		columns: string[];
		rows: Cell[][];
		rowCount: number;
		truncated: boolean;
	} | null;
	error: {
		code: "query_failed" | "query_timeout";
		message: string;
		position?: number | undefined;
	} | null;
	ms: number;
};
export type Run = (query: string) => Promise<RunOutput>;

/** Where a topic page keeps an exercise's typed text. */
export function draftKey(topic: string, block: string): string {
	return `exporter.study.draft.${topic}.${block}`;
}

type DraftStore = Pick<Storage, "getItem" | "setItem">;

export function loadDraft(
	storage: DraftStore,
	topic: string,
	block: string,
): Draft | null {
	try {
		const value: unknown = JSON.parse(
			storage.getItem(draftKey(topic, block)) ?? "null",
		);
		if (typeof value !== "object" || value === null) return null;
		const { text, lines } = value as Partial<Draft>;
		if (typeof text !== "string") return null;
		return Array.isArray(lines) && lines.every((l) => typeof l === "string")
			? { text, lines }
			: { text };
	} catch {
		return null;
	}
}

export function saveDraft(
	storage: DraftStore,
	topic: string,
	block: string,
	draft: Draft,
): void {
	try {
		storage.setItem(draftKey(topic, block), JSON.stringify(draft));
	} catch {
		// A full or blocked storage loses only the draft.
	}
}

// Sending an answer ----------------------------------------------------------

/** Why an answer did not reach a verdict. */
type Failure =
	| { kind: "busy" }
	| { kind: "unavailable" }
	/** The engine did not start in time: worth trying again. */
	| { kind: "not_started" }
	/** The query failed or ran out of time on the server: not recorded. */
	| {
			kind: "query";
			code: "query_failed" | "query_timeout";
			message: string;
			position?: number;
	  }
	| { kind: "other"; message: string };

function failureOf(error: unknown): Failure {
	if (error instanceof ORPCError) {
		const data = error.data as
			| {
					reason?: string;
					/** engine_unavailable only: the engine did not start, and may next time. */
					retry?: boolean;
					problems?: { code?: string; message?: string }[];
			  }
			| undefined;
		if (data?.reason === "engine_busy") return { kind: "busy" };
		if (data?.reason === "engine_unavailable")
			return data.retry ? { kind: "not_started" } : { kind: "unavailable" };
		const problem = data?.problems?.[0];
		if (
			(problem?.code === "query_failed" || problem?.code === "query_timeout") &&
			typeof problem.message === "string"
		) {
			const at = /\s*\(at character (\d+)\)$/.exec(problem.message);
			return {
				kind: "query",
				code: problem.code,
				message: at ? problem.message.slice(0, at.index) : problem.message,
				...(at ? { position: Number(at[1]) } : {}),
			};
		}
	}
	return { kind: "other", message: describeError(error) };
}

const BUSY =
	"The SQL engine is busy with other queries. Your query is kept: try again in a moment.";
const NOT_STARTED =
	"The SQL engine did not start in time (the server may be busy). Your query is kept: try again in a moment.";
const UNAVAILABLE =
	"SQL exercises are switched off on this server, so this one cannot run here. Your query is kept.";

type Sent =
	| { state: "idle" }
	/** `local`: the page's own verdict, shown until the server's arrives (manifest, shell). */
	| { state: "sending"; local: Verdict | null }
	| { state: "done"; verdict: Verdict }
	| { state: "failed"; failure: Failure; local: Verdict | null };

function useAnswer(
	submit: Submit,
	onSaved: ((verdict: Verdict) => void) | undefined,
) {
	const [sent, setSent] = useState<Sent>({ state: "idle" });
	async function send(answer: Answer, local: Verdict | null = null) {
		if (sent.state === "sending" || sent.state === "done") return;
		setSent({ state: "sending", local });
		try {
			const verdict = (await submit(answer)) ?? local;
			if (verdict === null) throw new Error("the server sent no verdict");
			setSent({ state: "done", verdict });
			onSaved?.(verdict);
		} catch (error) {
			setSent({ state: "failed", failure: failureOf(error), local });
		}
	}
	return { sent, send };
}

function Kbd({ children }: { children: ReactNode }) {
	return <kbd className="st-kbd">{children}</kbd>;
}

const MOD =
	typeof navigator !== "undefined" && /Mac|iP(hone|ad)/.test(navigator.platform)
		? "⌘"
		: "Ctrl";

/** "1 row", "3 rows". */
function count(n: number, one: string, many = `${one}s`): string {
	return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

// The item -------------------------------------------------------------------

export type ExerciseItemProps = {
	blockKey: string;
	topic: string;
	props: HandsOn;
	/** A sql or shell check's dataset data; null when it is missing. */
	dataset: Record<string, unknown> | null;
	/** The server runs no engine for this kind (SQL_EXERCISES off): shown, not done. */
	switchedOff?: boolean;
	why: readonly Chip[];
	mode: Mode;
	/** What was typed before a reload, or null. */
	draft: Draft | null;
	onDraft: (draft: Draft) => void;
	submit: Submit;
	/** `study.runExercise` for this block (sql). */
	run: Run;
	/** The player's: the answer was recorded. */
	onAnswered?: () => void;
	onSaved?: (verdict: Verdict) => void;
	onContinue?: () => void;
	ref?: Ref<ItemHandle>;
};

/** A hands-on check of any kind, in the player (`session`) or on a topic page. */
export function ExerciseItem(p: ExerciseItemProps) {
	const { sent, send } = useAnswer(p.submit, p.onSaved);
	const flag = useRef<{ open: () => void }>(null);
	const done = sent.state === "done";
	const answered = useRef(p.onAnswered);
	answered.current = p.onAnswered;
	useEffect(() => {
		if (done) answered.current?.();
	}, [done]);
	useImperativeHandle(p.ref, () => ({
		act: (action) => {
			if (action.type === "flag") flag.current?.open();
			if (action.type === "continue" && done) p.onContinue?.();
		},
	}));

	const session = p.mode === "session";
	const Prompt = session ? "h2" : "p";
	const shared = {
		mode: p.mode,
		draft: p.draft,
		onDraft: p.onDraft,
		sent,
		send,
		onContinue: () => p.onContinue?.(),
	};
	let body: ReactNode;
	if (p.props.kind === "sql")
		body = p.switchedOff ? (
			<p className="st-muted">SQL exercises are switched off on this server.</p>
		) : p.dataset === null ? (
			<Missing />
		) : (
			<SqlExercise
				{...shared}
				props={p.props}
				data={p.dataset as SqlDataset}
				run={p.run}
			/>
		);
	else if (p.props.kind === "manifest")
		body = <ManifestExercise {...shared} props={p.props} />;
	else
		body =
			p.dataset === null ? (
				<Missing />
			) : (
				<ShellExercise
					{...shared}
					props={p.props}
					data={p.dataset as ShellDataset}
				/>
			);

	return (
		<section
			className={`${session ? "st-item st-exercise" : "st-check st-exercise"}${done ? " answered" : ""}`}
		>
			<div className="st-item-kind">
				{session ? (
					<span className="st-kind-label">
						Exercise <span className="st-faint">·</span> {p.props.kind}
					</span>
				) : (
					<span className="st-kind-label">
						<WhyChips chips={p.why} />
					</span>
				)}
				<FlagButton
					ref={flag}
					target={{ topic: p.topic, block: p.blockKey }}
					label="exercise"
				/>
			</div>
			<Prompt className={session ? undefined : "st-check-q"}>
				{keepTokens(p.props.prompt)}
			</Prompt>
			{session && <WhyChips chips={p.why} />}
			{body}
		</section>
	);
}

function Missing() {
	return (
		<p className="st-error" role="alert">
			This exercise's dataset is missing, so it cannot be done here.
		</p>
	);
}

type KindProps = {
	mode: Mode;
	draft: Draft | null;
	onDraft: (draft: Draft) => void;
	sent: Sent;
	send: (answer: Answer, local?: Verdict | null) => Promise<void>;
	onContinue: () => void;
};

/**
 * Run and Check: in the player, pinned in the dock (Check and Continue share
 * one slot, so the swap moves nothing); on a page, a row under the editor.
 */
function Actions({
	mode,
	sent,
	run,
	onCheck,
	onContinue,
	hint,
}: {
	mode: Mode;
	sent: Sent;
	run: { label: string; onClick: () => void; busy: boolean } | null;
	onCheck: () => void;
	onContinue: () => void;
	hint: ReactNode;
}) {
	const done = sent.state === "done";
	const sending = sent.state === "sending";
	const check = (
		<button
			type="button"
			className="st-btn primary"
			hidden={mode === "session" && done}
			disabled={sending || done}
			aria-busy={sending}
			onClick={onCheck}
		>
			{sending ? "Checking…" : "Check"}
			{run !== null && <Kbd>{MOD}⇧⏎</Kbd>}
		</button>
	);
	return (
		<div
			className={
				mode === "session"
					? "st-actions st-dock st-ex-actions"
					: "st-actions st-ex-actions"
			}
		>
			{mode === "session" && <span className="st-keyhint">{hint}</span>}
			{mode === "session" && <span className="st-spacer" />}
			{run !== null && (
				<button
					type="button"
					className="st-btn"
					disabled={run.busy}
					aria-busy={run.busy}
					onClick={run.onClick}
				>
					{run.label} <Kbd>{MOD}⏎</Kbd>
				</button>
			)}
			{mode === "session" ? (
				<span className="st-slot">
					{check}
					<button
						type="button"
						className="st-btn primary"
						hidden={!done}
						onClick={onContinue}
					>
						Continue <Kbd>⏎</Kbd>
					</button>
				</span>
			) : (
				check
			)}
		</div>
	);
}

/** A failed answer, as one line. */
function failureText(failure: Failure): string {
	switch (failure.kind) {
		case "busy":
			return BUSY;
		case "unavailable":
			return UNAVAILABLE;
		case "not_started":
			return NOT_STARTED;
		case "query":
			return failure.message;
		case "other":
			return `The answer was not recorded: ${failure.message}. Check again to retry.`;
	}
}

/** The explanation after the answer is recorded. */
function Explain({ text }: { text: string }) {
	return (
		<p className="st-ex-explain">
			<b>Why:</b> {text}
		</p>
	);
}

// SQL --------------------------------------------------------------------------

type Ran =
	| { state: "idle" }
	| { state: "running" }
	| { state: "done"; output: RunOutput; query: string }
	| { state: "failed"; message: string };

function SqlExercise({
	props,
	data,
	run,
	mode,
	draft,
	onDraft,
	sent,
	send,
	onContinue,
}: KindProps & { props: SqlProps; data: SqlDataset; run: Run }) {
	const [query, setQuery] = useState(() => draft?.text ?? props.starter ?? "");
	const [ran, setRan] = useState<Ran>({ state: "idle" });
	const [view, setView] = useState<"rows" | "verdict">("rows");
	const resultBox = useRef<HTMLDivElement>(null);
	/** Brings the result area into view (a phone shows the editor first); the page scrolls, nothing moves. */
	const reveal = () =>
		resultBox.current?.scrollIntoView?.({
			block: "nearest",
			behavior:
				typeof matchMedia === "function" &&
				matchMedia("(prefers-reduced-motion: reduce)").matches
					? "auto"
					: "smooth",
		});
	/** The query as checked, for the caret under a failed Check. */
	const checked = useRef("");

	function edit(text: string) {
		setQuery(text);
		onDraft({ text });
	}
	async function doRun() {
		if (ran.state === "running" || query.trim() === "") return;
		setRan({ state: "running" });
		setView("rows");
		reveal();
		const text = query;
		try {
			setRan({ state: "done", output: await run(text), query: text });
		} catch (error) {
			const failure = failureOf(error);
			setRan({ state: "failed", message: failureText(failure) });
		}
	}
	function doCheck() {
		if (sent.state === "sending" || sent.state === "done") return;
		if (query.trim() === "") return;
		checked.current = query;
		setView("verdict");
		reveal();
		void send({ kind: "sql", query });
	}

	const both = ran.state !== "idle" && sent.state !== "idle";
	return (
		<>
			<div className="st-ex-body">
				<div className="st-ex-side">
					<SqlTables data={data} />
					<div className="st-ex-label">
						<span>Your query</span>
						<span className="st-faint">
							Run is not graded; only Check counts.
						</span>
					</div>
					<CodeEditor
						value={query}
						onChange={edit}
						label="Your query"
						onRun={() => void doRun()}
						onCheck={doCheck}
					/>
					{mode === "page" && (
						<Actions
							mode={mode}
							sent={sent}
							run={{
								label: "Run",
								onClick: () => void doRun(),
								busy: ran.state === "running",
							}}
							onCheck={doCheck}
							onContinue={onContinue}
							hint={null}
						/>
					)}
				</div>
				<div
					ref={resultBox}
					className="st-result"
					aria-live="polite"
					aria-busy={ran.state === "running" || sent.state === "sending"}
				>
					<div className="st-result-head">
						{both ? (
							<fieldset className="st-seg small">
								<legend className="st-sr">Show</legend>
								<button
									type="button"
									aria-pressed={view === "rows"}
									onClick={() => setView("rows")}
								>
									Your rows
								</button>
								<button
									type="button"
									aria-pressed={view === "verdict"}
									onClick={() => setView("verdict")}
								>
									Check
								</button>
							</fieldset>
						) : (
							<span className="st-ex-label-text">
								{view === "verdict" ? "Check" : "Result"}
							</span>
						)}
					</div>
					<div className="st-result-body">
						{view === "rows" ? (
							<RunView ran={ran} />
						) : (
							<SqlVerdictView
								props={props}
								sent={sent}
								query={checked.current}
							/>
						)}
					</div>
				</div>
			</div>
			{mode === "session" && (
				<Actions
					mode={mode}
					sent={sent}
					run={{
						label: "Run",
						onClick: () => void doRun(),
						busy: ran.state === "running",
					}}
					onCheck={doCheck}
					onContinue={onContinue}
					hint={
						<>
							<Kbd>{MOD}⏎</Kbd> run, <Kbd>{MOD}⇧⏎</Kbd> check
						</>
					}
				/>
			)}
		</>
	);
}

/** The dataset's tables, compactly: name, columns with types, sample rows. */
function SqlTables({ data }: { data: SqlDataset }) {
	const [open] = useState(
		() =>
			typeof matchMedia !== "function" ||
			matchMedia("(min-width: 640px)").matches,
	);
	const rows = data.tables.reduce((n, t) => n + t.rows.length, 0);
	const summary =
		data.tables.length === 1
			? `Table ${data.tables[0]?.name} · ${count(rows, "row")}`
			: `${data.tables.length} tables · ${count(rows, "row")}`;
	return (
		<details className="st-dataset" open={open}>
			<summary>
				<span>Dataset</span> <span className="st-faint">·</span> {summary}
			</summary>
			<div className="st-dataset-body">
				{data.tables.map((table) => (
					<SqlTable
						key={table.name}
						table={table}
						many={data.tables.length > 1}
					/>
				))}
			</div>
			{data.note && <p className="st-dataset-note">{data.note}</p>}
		</details>
	);
}

const SAMPLE_ROWS = 6;

function SqlTable({
	table,
	many,
}: {
	table: SqlDataset["tables"][number];
	many: boolean;
}) {
	const [all, setAll] = useState(false);
	const shown = all ? table.rows : table.rows.slice(0, SAMPLE_ROWS);
	return (
		<div className="st-dataset-table">
			{many && (
				<p className="st-dataset-name">
					<code>{table.name}</code> · {count(table.rows.length, "row")}
				</p>
			)}
			<section
				className="st-table-wrap"
				// biome-ignore lint/a11y/noNoninteractiveTabindex: a wide table scrolls sideways; the keyboard must reach it
				tabIndex={0}
				aria-label={`Table ${table.name}`}
			>
				<table className="st-rows mono">
					<thead>
						<tr>
							{table.columns.map((c) => (
								<th key={c.name}>
									{c.name}
									<small className="st-th-type">{c.type}</small>
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{shown.map((row, i) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: a dataset's rows in their fixed order
							<tr key={i}>
								{row.map((value, c) => (
									<td
										// biome-ignore lint/suspicious/noArrayIndexKey: a row's cells by position
										key={c}
										data-label={table.columns[c]?.name}
									>
										<CellText value={value as Cell} />
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			</section>
			{table.rows.length > SAMPLE_ROWS && (
				<button
					type="button"
					className="st-btn ghost small"
					aria-expanded={all}
					onClick={() => setAll((v) => !v)}
				>
					{all
						? "Show fewer rows"
						: `Show all ${table.rows.length.toLocaleString()} rows`}
				</button>
			)}
		</div>
	);
}

function CellText({ value }: { value: Cell | object }) {
	if (value === null) return <span className="st-null">NULL</span>;
	if (typeof value === "object") return <>{JSON.stringify(value)}</>;
	return <>{String(value)}</>;
}

/** The rows shown at most; the rest are counted. */
const ROWS_SHOWN = 50;

function RunView({ ran }: { ran: Ran }) {
	if (ran.state === "idle")
		return (
			<p className="st-result-empty">
				Run your query to see its rows. Run is not graded and can be used as
				often as you like.
			</p>
		);
	if (ran.state === "running")
		return <p className="st-result-empty">Running…</p>;
	if (ran.state === "failed")
		return (
			<p className="st-ex-error" role="alert">
				{ran.message}
			</p>
		);
	const { output, query } = ran;
	if (output.error)
		return (
			<QueryError
				code={output.error.code}
				message={output.error.message}
				position={output.error.position}
				query={query}
			/>
		);
	const result = output.result;
	if (result === null) return null;
	return (
		<>
			<p className="st-result-meta">
				{count(result.rowCount, "row")}
				{result.truncated ? " (cut at 1,000)" : ""} · {output.ms} ms · not
				checked
			</p>
			<RowsTable
				columns={result.columns}
				rows={result.rows}
				more={result.rowCount - result.rows.length}
				label="Your rows"
			/>
		</>
	);
}

/** A Postgres error with a caret under its position in the query. */
function QueryError({
	code,
	message,
	position,
	query,
}: {
	code: "query_failed" | "query_timeout";
	message: string;
	position?: number | undefined;
	query: string;
}) {
	if (code === "query_timeout")
		return (
			<div className="st-ex-error" role="alert">
				<p>
					<b className="st-bad-text">Stopped:</b> {message}. Nothing is broken:
					the next query starts on a fresh database.
				</p>
			</div>
		);
	const at = position === undefined ? null : caretAt(query, position);
	return (
		<div className="st-ex-error" role="alert">
			<p>
				<b className="st-bad-text">Postgres:</b> {message}
				{at && (
					<span className="st-faint">
						{" "}
						(line {at.line}, column {at.column})
					</span>
				)}
			</p>
			{at && (
				<pre className="st-caret" aria-hidden="true">
					{at.text}
					{"\n"}
					<span className="st-caret-mark">{`${" ".repeat(at.column - 1)}^`}</span>
				</pre>
			)}
		</div>
	);
}

/**
 * The line holding Postgres's 1-based `position`, and its column. Postgres
 * counts characters (code points), so an emoji is one, where a JS string
 * holds two UTF-16 units; the column is in characters too.
 */
export function caretAt(
	query: string,
	position: number,
): { line: number; column: number; text: string } | null {
	const chars = Array.from(query);
	if (!(position >= 1) || position > chars.length + 1) return null;
	const before = chars.slice(0, position - 1);
	const newline = before.lastIndexOf("\n");
	const line = before.filter((c) => c === "\n").length + 1;
	const start = before.slice(0, newline + 1).join("").length;
	const end = query.indexOf("\n", start);
	return {
		line,
		column: position - (newline + 1),
		text: query.slice(start, end === -1 ? undefined : end),
	};
}

const MARK_TEXT = { ok: "✓", unexpected: "unexpected", differs: "differs" };

/** A result table in its own sideways-scrolling box; marks and struck expected cells after a Check. */
function RowsTable({
	columns,
	rows,
	more = 0,
	marks,
	cells = [],
	label,
}: {
	columns: string[];
	rows: Cell[][];
	more?: number;
	marks?: SqlVerdict["marks"];
	cells?: SqlVerdict["cells"];
	label: string;
}) {
	const shown = rows.slice(0, ROWS_SHOWN);
	const hidden = more + rows.length - shown.length;
	const struck = new Map<string, Cell>(
		cells.map((c) => [`${c.row}:${c.column}`, c.expected]),
	);
	return (
		<>
			<section
				className="st-table-wrap"
				// biome-ignore lint/a11y/noNoninteractiveTabindex: a wide table scrolls sideways; the keyboard must reach it
				tabIndex={0}
				aria-label={label}
			>
				<table className={marks ? "st-rows marked" : "st-rows"}>
					<thead>
						<tr>
							{marks && <th className="st-mark-col">mark</th>}
							{columns.map((c, i) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: two columns may share a name
								<th key={i}>{c}</th>
							))}
						</tr>
					</thead>
					<tbody>
						{shown.map((row, r) => {
							const mark = marks?.[r];
							return (
								// biome-ignore lint/suspicious/noArrayIndexKey: result rows in their returned order
								<tr key={r} className={mark}>
									{marks && (
										<td className="st-mark-col">
											{mark ? MARK_TEXT[mark] : ""}
										</td>
									)}
									{row.map((value, c) => {
										const column = columns[c] ?? "";
										const key = `${r}:${column}`;
										return (
											<td
												// biome-ignore lint/suspicious/noArrayIndexKey: a row's cells by position
												key={c}
												data-label={column}
												className={struck.has(key) ? "cell-bad" : undefined}
											>
												{struck.has(key) && (
													<s>
														<span className="st-sr">expected </span>
														<CellText value={struck.get(key) ?? null} />
													</s>
												)}
												{struck.has(key) ? (
													<b>
														<span className="st-sr">, yours </span>
														<CellText value={value} />
													</b>
												) : (
													<CellText value={value} />
												)}
											</td>
										);
									})}
								</tr>
							);
						})}
					</tbody>
				</table>
			</section>
			{hidden > 0 && (
				<p className="st-result-meta">and {hidden.toLocaleString()} more</p>
			)}
		</>
	);
}

function SqlVerdictView({
	props,
	sent,
	query,
}: {
	props: SqlProps;
	sent: Sent;
	query: string;
}) {
	const [expected, setExpected] = useState(false);
	if (sent.state === "idle") return null;
	if (sent.state === "sending")
		return <p className="st-result-empty">Running…</p>;
	if (sent.state === "failed") {
		const f = sent.failure;
		return f.kind === "query" ? (
			<>
				<QueryError
					code={f.code}
					message={f.message}
					position={f.position}
					query={query}
				/>
				<p className="st-result-meta">
					Not recorded: fix the query and Check again.
				</p>
			</>
		) : (
			<p className="st-ex-error" role="alert">
				{failureText(f)}
			</p>
		);
	}
	const v = sent.verdict;
	if (v.kind !== "sql") return null;
	const unexpected = v.marks.filter((m) => m === "unexpected").length;
	const differs = v.marks.filter((m) => m === "differs").length;
	const lines: string[] = [];
	if (!v.columns.ok) {
		const parts = [
			v.columns.extra.length > 0
				? `${v.columns.extra.map((c) => `"${c}"`).join(", ")} ${v.columns.extra.length === 1 ? "was" : "were"} not expected`
				: null,
			v.columns.missing.length > 0
				? `${v.columns.missing.map((c) => `"${c}"`).join(", ")} ${v.columns.missing.length === 1 ? "is" : "are"} missing`
				: null,
		].filter(Boolean);
		if (parts.length > 0) lines.push(`Columns: ${parts.join("; ")}.`);
	}
	for (const name of v.duplicateColumns)
		lines.push(`Two columns are named "${name}": name them with AS.`);
	if (v.columns.ok) {
		if (v.rowCount.got !== v.rowCount.expected)
			lines.push(
				`Row count differs: ${v.rowCount.got} returned, ${v.rowCount.expected} expected.`,
			);
		if (differs > 0)
			lines.push(
				`${count(differs, "row")} ${differs === 1 ? "differs" : "differ"}: the struck value is the expected one, the bold one yours.`,
			);
		if (unexpected > 0)
			lines.push(`${count(unexpected, "unexpected row")} (marked).`);
		if (v.missing > 0)
			lines.push(
				`${count(v.missing, "expected row")} ${v.missing === 1 ? "is" : "are"} missing.`,
			);
		if (v.orderWrong) lines.push("Same rows, wrong order.");
	}
	if (v.result.truncated)
		lines.push("Your result was cut, so it cannot be graded right.");
	const head = v.correct
		? "Correct: your rows equal the expected ones."
		: !v.columns.ok
			? "Not quite: the columns differ."
			: differs > 0
				? `Not quite: ${count(differs, "row")} ${differs === 1 ? "differs" : "differ"}.`
				: v.orderWrong
					? "Not quite: the order is wrong."
					: "Not quite: the rows differ.";
	return (
		<div className={v.correct ? "st-ex-verdict pass" : "st-ex-verdict fail"}>
			<p className="st-ex-verdict-head">{head}</p>
			{lines.length > 0 && (
				<ul className="st-ex-lines">
					{lines.map((line) => (
						<li key={line}>{line}</li>
					))}
				</ul>
			)}
			{v.hint && <p className="st-ex-hint">{v.hint}</p>}
			<RowsTable
				columns={v.result.columns}
				rows={v.result.rows}
				marks={v.columns.ok ? v.marks : undefined}
				cells={v.cells}
				label="Your checked rows"
			/>
			<Explain text={props.explain} />
			{!v.correct &&
				(expected ? (
					<div className="st-expected">
						<p className="st-result-meta">Expected result</p>
						<RowsTable
							columns={props.expected.columns}
							rows={props.expected.rows}
							label="Expected result"
						/>
					</div>
				) : (
					<button
						type="button"
						className="st-btn small"
						onClick={() => setExpected(true)}
					>
						Show expected result
					</button>
				))}
		</div>
	);
}

// Manifest -----------------------------------------------------------------------

type Manifest = typeof import("@exporter/blocks/manifest");
let manifestGrader: Promise<Manifest> | null = null;

/** The manifest grader (and `yaml`), loaded the first time a manifest exercise needs it. */
export function loadManifestGrader(): Promise<Manifest> {
	manifestGrader ??= import("@exporter/blocks/manifest");
	return manifestGrader;
}

type Tests =
	| { state: "idle" }
	| { state: "done"; results: ManifestResult[]; passed: number; of: number }
	| { state: "invalid"; message: string; line: number };

function ManifestExercise({
	props,
	mode,
	draft,
	onDraft,
	sent,
	send,
	onContinue,
}: KindProps & { props: ManifestProps }) {
	const [yaml, setYaml] = useState(() => draft?.text ?? props.starter);
	const [tests, setTests] = useState<Tests>({ state: "idle" });
	const [running, setRunning] = useState(false);
	// The grader starts loading when the exercise is shown, so the first Run
	// tests is instant.
	useEffect(() => {
		void loadManifestGrader();
	}, []);

	function edit(text: string) {
		setYaml(text);
		onDraft({ text });
	}
	async function runTests(): Promise<Verdict | null> {
		setRunning(true);
		try {
			const { gradeManifest } = await loadManifestGrader();
			const v = gradeManifest(props, yaml);
			if ("invalid" in v) {
				setTests({ state: "invalid", message: v.message, line: v.line });
				return null;
			}
			setTests({
				state: "done",
				results: v.results,
				passed: v.passed,
				of: v.of,
			});
			return v;
		} finally {
			setRunning(false);
		}
	}
	async function check() {
		if (sent.state === "sending" || sent.state === "done") return;
		const local = await runTests();
		if (local !== null) await send({ kind: "manifest", yaml }, local);
	}

	// The recorded verdict is the one shown once it arrives.
	const shown: Tests =
		sent.state === "done" && sent.verdict.kind === "manifest"
			? {
					state: "done",
					results: sent.verdict.results,
					passed: sent.verdict.passed,
					of: sent.verdict.of,
				}
			: tests;
	const byKey = new Map(
		shown.state === "done" ? shown.results.map((r) => [r.key, r]) : [],
	);
	const marks: Record<number, LineMark> = {};
	if (shown.state === "invalid") marks[shown.line] = "bad";
	if (shown.state === "done")
		for (const r of shown.results)
			if (!r.pass && r.line !== undefined) marks[r.line] = "bad";

	const run = {
		label: "Run tests",
		onClick: () => void runTests(),
		busy: running,
	};
	return (
		<>
			<div className="st-ex-body">
				<div className="st-ex-side">
					<div className="st-ex-label">
						<span>Your manifest</span>
						<span className="st-faint">
							Run tests as often as you like; only Check counts.
						</span>
					</div>
					<CodeEditor
						value={yaml}
						onChange={edit}
						label="Your manifest"
						gutter
						marks={marks}
						onRun={() => void runTests()}
						onCheck={() => void check()}
					/>
					<p
						className="st-invalid"
						role={shown.state === "invalid" ? "alert" : undefined}
					>
						{shown.state === "invalid"
							? `YAML error on line ${shown.line}: ${shown.message}`
							: " "}
					</p>
					{mode === "page" && (
						<Actions
							mode={mode}
							sent={sent}
							run={run}
							onCheck={() => void check()}
							onContinue={onContinue}
							hint={null}
						/>
					)}
				</div>
				<div className="st-ex-tests">
					<div className="st-ex-label">
						<span>Tests</span>
						<span>
							{shown.state === "done"
								? `${shown.passed} of ${shown.of} pass`
								: "not run yet"}
						</span>
					</div>
					<ul className="st-tests" aria-live="polite">
						{props.assertions.map((a) => {
							const r = byKey.get(a.key);
							const state = r === undefined ? "pending" : r.pass ? "ok" : "no";
							return (
								<li key={a.key} className={state}>
									<span className="st-test-mark" aria-hidden="true" />
									<span>
										{a.label}
										<span className="st-sr">
											{state === "pending"
												? ", not run"
												: state === "ok"
													? ", passes"
													: ", fails"}
										</span>
									</span>
									<small
										className="st-test-detail"
										title={r && !r.pass ? r.detail : undefined}
									>
										{r === undefined
											? " "
											: r.pass
												? "passes"
												: `${r.detail}${r.line !== undefined ? ` (line ${r.line})` : ""}`}
									</small>
								</li>
							);
						})}
					</ul>
					<SentBox
						sent={sent}
						placeholder="Check to record your answer"
						right="Correct: every test passes."
						wrong={(v) =>
							v.kind === "manifest"
								? `Not quite: ${v.passed} of ${v.of} tests pass.`
								: "Not quite."
						}
						explain={props.explain}
						longest={`Not quite: ${props.assertions.length} of ${props.assertions.length} tests pass.`}
					/>
				</div>
			</div>
			{mode === "session" && (
				<Actions
					mode={mode}
					sent={sent}
					run={run}
					onCheck={() => void check()}
					onContinue={onContinue}
					hint={
						<>
							<Kbd>{MOD}⏎</Kbd> run tests, <Kbd>{MOD}⇧⏎</Kbd> check
						</>
					}
				/>
			)}
		</>
	);
}

/**
 * The recorded verdict of a manifest or shell answer with the explanation,
 * in a box whose space is held (a dashed placeholder) before the answer.
 */
function SentBox({
	sent,
	placeholder,
	right,
	wrong,
	explain,
	longest,
}: {
	sent: Sent;
	placeholder: string;
	right: string;
	wrong: (verdict: Verdict) => string;
	explain: string;
	/** The longest verdict line: drawn hidden with the explanation, so the box is as tall before the answer as after it. */
	longest: string;
}) {
	const verdict =
		sent.state === "done"
			? sent.verdict
			: sent.state === "idle"
				? null
				: sent.local;
	const shown = sent.state !== "idle";
	return (
		<div
			className={
				shown ? "st-explain shown st-ex-sent" : "st-explain st-ex-sent"
			}
			data-placeholder={placeholder}
			aria-live="polite"
		>
			<p aria-hidden="true">
				<b>{longest}</b> {explain}
			</p>
			<p className="shown">
				{verdict !== null && (
					<b className={verdict.correct ? "st-good-text" : "st-bad-text"}>
						{verdict.correct ? right : wrong(verdict)}
					</b>
				)}{" "}
				{sent.state === "sending" && (
					<span className="st-faint">Recording…</span>
				)}
				{sent.state === "failed" && (
					<span className="st-bad-text">{failureText(sent.failure)}</span>
				)}
				{sent.state === "done" && explain}
			</p>
		</div>
	);
}

// Shell ------------------------------------------------------------------------

/** The most typed lines an answer carries (`commands` in study.answer). */
const COMMANDS_MAX = 50;

function ShellExercise({
	props,
	data,
	mode,
	draft,
	onDraft,
	sent,
	send,
	onContinue,
}: KindProps & { props: ShellProps; data: ShellDataset }) {
	const [lines, setLines] = useState<string[]>(() => draft?.lines ?? []);
	const [answer, setAnswer] = useState(() => draft?.text ?? "");
	const id = useId();
	const field = useRef<HTMLInputElement>(null);
	const done = sent.state === "done";
	// Recorded: leave the field, so Enter reaches the player and continues.
	useEffect(() => {
		if (done && document.activeElement === field.current) field.current?.blur();
	}, [done]);

	function check() {
		if (sent.state === "sending" || sent.state === "done") return;
		if (answer.trim() === "") return;
		const given = { kind: "shell" as const, text: answer };
		void send(
			{ ...given, commands: lines.slice(-COMMANDS_MAX) },
			gradeShell(props, given),
		);
	}
	const verdict =
		sent.state === "done"
			? sent.verdict
			: sent.state === "sending"
				? sent.local
				: null;
	const badge =
		verdict === null ? null : verdict.correct ? "matches" : "does not match";

	return (
		<>
			<div className="st-ex-body shell">
				<div className="st-ex-side">
					<Terminal
						dataset={data}
						start={props.start ?? []}
						lines={lines}
						onLine={(line) => {
							const next = [...lines, line];
							setLines(next);
							onDraft({ text: answer, lines: next });
						}}
					/>
					<p className="st-faint st-small st-shell-note">
						Simulated terminal; nothing runs. Type <code>help</code> to list the
						programs.
					</p>
				</div>
				<div>
					<label className="st-ex-label" htmlFor={id}>
						<span>Your answer</span>
					</label>
					<div className="st-answer-line">
						<input
							ref={field}
							id={id}
							className={`st-val st-answer${verdict === null ? "" : verdict.correct ? " right" : " wrong"}`}
							value={answer}
							maxLength={200}
							spellCheck={false}
							autoCapitalize="off"
							autoCorrect="off"
							autoComplete="off"
							readOnly={sent.state === "done"}
							onChange={(event) => {
								setAnswer(event.target.value);
								onDraft({ text: event.target.value, lines });
							}}
							onKeyDown={(event) => {
								if (event.key === "Enter") {
									event.preventDefault();
									check();
								}
							}}
						/>
						<span
							className={
								badge === null
									? "st-badge"
									: verdict?.correct
										? "st-badge pass"
										: "st-badge fail"
							}
							aria-live="polite"
						>
							{badge ?? " "}
						</span>
					</div>
					{mode === "page" && (
						<Actions
							mode={mode}
							sent={sent}
							run={null}
							onCheck={check}
							onContinue={onContinue}
							hint={null}
						/>
					)}
					<SentBox
						sent={sent}
						placeholder="Only the final answer is checked; the commands are yours to choose"
						right="Your answer matches."
						wrong={() => "Your answer does not match."}
						explain={props.explain}
						longest="Your answer does not match."
					/>
				</div>
			</div>
			{mode === "session" && (
				<Actions
					mode={mode}
					sent={sent}
					run={null}
					onCheck={check}
					onContinue={onContinue}
					hint={
						<>
							<Kbd>↑</Kbd>
							<Kbd>↓</Kbd> history, <Kbd>⏎</Kbd> in the answer checks
						</>
					}
				/>
			)}
		</>
	);
}
