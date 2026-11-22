import {
	cronProblem,
	REMOTE,
	type Remote,
	type Schedule,
	type Search,
	type SearchCreateInput,
	type SearchUpdateInput,
} from "@exporter/contract";
import { type FormEvent, useCallback, useState } from "react";
import { client, type Failure, failureOf } from "../client.ts";
import {
	ErrorNote,
	formatDateTime,
	formatNumber,
	LoadGate,
	useLoad,
} from "../components/ui.tsx";
import { hashOf, navigate } from "../route.ts";

/** A whole number above zero typed in a field; null when empty; throws when wrong. */
function wholeNumber(label: string, text: string, max?: number): number | null {
	const trimmed = text.trim();
	if (trimmed === "") {
		return null;
	}
	const value = Number(trimmed);
	if (
		!Number.isInteger(value) ||
		value < 1 ||
		(max !== undefined && value > max)
	) {
		throw new Error(
			`${label} must be a whole number from 1${max === undefined ? "" : ` to ${max}`}.`,
		);
	}
	return value;
}

/**
 * The schedules the form offers, in the app's time zone. Anything else is
 * typed as a cron expression.
 */
const SCHEDULE_PRESETS = [
	{ label: "none", cron: "" },
	{ label: "daily (08:00)", cron: "0 8 * * *" },
	{ label: "every 12 hours", cron: "0 */12 * * *" },
	{ label: "weekly (Monday 08:00)", cron: "0 8 * * 1" },
] as const;

/** A typed schedule: null when empty; throws with what is wrong. */
function scheduleOrNull(text: string): string | null {
	const cron = textOrNull(text);
	if (cron === null) return null;
	const problem = cronProblem(cron);
	if (problem !== undefined) throw new Error(`Schedule: ${problem}.`);
	return cron;
}

/** A preset picker plus the cron expression it fills, editable by hand. */
function ScheduleField({
	value,
	onChange,
	label,
}: {
	value: string;
	onChange: (cron: string) => void;
	label: string;
}) {
	const preset = SCHEDULE_PRESETS.find((p) => p.cron === value.trim());
	return (
		<span className="schedule-field">
			<select
				aria-label={`${label} preset`}
				value={preset?.cron ?? "custom"}
				onChange={(e) => {
					if (e.target.value !== "custom") onChange(e.target.value);
				}}
			>
				{SCHEDULE_PRESETS.map((p) => (
					<option key={p.label} value={p.cron}>
						{p.label}
					</option>
				))}
				<option value="custom">custom cron</option>
			</select>
			<input
				className="cron"
				aria-label={`${label} cron expression`}
				value={value}
				placeholder="cron, e.g. 0 8 * * *"
				onChange={(e) => onChange(e.target.value)}
			/>
		</span>
	);
}

function textOrNull(text: string): string | null {
	const trimmed = text.trim();
	return trimmed === "" ? null : trimmed;
}

function inputError(error: unknown): Failure {
	return {
		code: "INVALID_INPUT",
		status: null,
		message: error instanceof Error ? error.message : String(error),
		refusal: null,
	};
}

type Draft = {
	identifier: string;
	title: string;
	location: string;
	remote: Remote;
	sources: string;
	schedule: string;
	maxAgeDays: string;
	recordCap: string;
	enabled: boolean;
};

const EMPTY_DRAFT: Draft = {
	identifier: "",
	title: "",
	location: "",
	remote: "any",
	sources: "",
	schedule: "",
	maxAgeDays: "",
	recordCap: "",
	enabled: true,
};

function draftOf(search: Search): Draft {
	return {
		identifier: search.identifier,
		title: search.title,
		location: search.location ?? "",
		remote: search.remote,
		sources: search.sources.join(", "),
		schedule: search.schedule ?? "",
		maxAgeDays: String(search.maxAgeDays),
		recordCap: String(search.recordCap),
		enabled: search.enabled,
	};
}

/** What a run of the search covers: its sources, or every loaded source. */
function sourcesLabel(search: Search): string {
	return search.sources.length === 0
		? "all sources"
		: `${search.sources.length === 1 ? "the source" : "the sources"} ${search.sources.join(", ")}`;
}

function sourcesOf(text: string): string[] {
	return text
		.split(",")
		.map((part) => part.trim())
		.filter((part) => part !== "");
}

/** The fields the draft changed, as `searches.update` takes them. */
function changesOf(search: Search, draft: Draft): SearchUpdateInput {
	const update: SearchUpdateInput = { id: search.id };
	const identifier = draft.identifier.trim();
	const title = draft.title.trim();
	if (identifier === "" || title === "") {
		throw new Error("Identifier and title are required.");
	}
	if (identifier !== search.identifier) update.identifier = identifier;
	if (title !== search.title) update.title = title;
	const location = textOrNull(draft.location);
	if (location !== search.location) update.location = location;
	if (draft.remote !== search.remote) update.remote = draft.remote;
	const sources = sourcesOf(draft.sources);
	if (sources.join(",") !== search.sources.join(",")) update.sources = sources;
	const schedule = scheduleOrNull(draft.schedule);
	if (schedule !== search.schedule) update.schedule = schedule;
	const maxAgeDays = wholeNumber("Max age", draft.maxAgeDays, 365);
	if (maxAgeDays === null) throw new Error("Max age is required.");
	if (maxAgeDays !== search.maxAgeDays) update.maxAgeDays = maxAgeDays;
	const recordCap = wholeNumber("Record cap", draft.recordCap);
	if (recordCap === null) throw new Error("Record cap is required.");
	if (recordCap !== search.recordCap) update.recordCap = recordCap;
	if (draft.enabled !== search.enabled) update.enabled = draft.enabled;
	return update;
}

/** What one row is doing; one row at a time. */
type Pending =
	| { id: number; action: "edit"; draft: Draft }
	| { id: number; action: "delete" | "run" };

export function Searches() {
	const load = useCallback(() => client.searches.list({}), []);
	const searches = useLoad(load);
	const loadSchedules = useCallback(() => client.schedules.list({}), []);
	const schedules = useLoad(loadSchedules);
	/** When each search's schedule fires next, by search ID. */
	const nextRuns = new Map<number, string | null>();
	for (const s of schedules.data?.schedules ?? []) {
		if (s.searchId !== null) nextRuns.set(s.searchId, s.nextRunAt);
	}
	const feedSchedules = (schedules.data?.schedules ?? []).filter(
		(s) => s.kind === "feed",
	);
	const [pending, setPending] = useState<Pending | null>(null);
	const [busy, setBusy] = useState(false);
	const [rowFailure, setRowFailure] = useState<{
		id: number;
		failure: Failure;
	} | null>(null);

	function start(next: Pending | null) {
		setRowFailure(null);
		setPending(next);
	}

	async function act(id: number, call: () => Promise<void>) {
		setBusy(true);
		setRowFailure(null);
		try {
			await call();
		} catch (error) {
			setRowFailure({ id, failure: failureOf(error) });
			// A failed run or delete closes its confirmation; a failed edit stays open.
			setPending((current) => (current?.action === "edit" ? current : null));
		}
		setBusy(false);
	}

	function save(search: Search, draft: Draft) {
		let update: SearchUpdateInput;
		try {
			update = changesOf(search, draft);
		} catch (error) {
			setRowFailure({ id: search.id, failure: inputError(error) });
			return;
		}
		void act(search.id, async () => {
			if (Object.keys(update).length > 1) {
				await client.searches.update(update);
				searches.reload({ quiet: true });
				// The API rewrites the Schedule in the background.
				if ("schedule" in update || "enabled" in update) {
					setTimeout(() => schedules.reload({ quiet: true }), 1500);
				}
			}
			setPending(null);
		});
	}

	function remove(search: Search) {
		void act(search.id, async () => {
			await client.searches.delete({ id: search.id });
			setPending(null);
			searches.reload({ quiet: true });
		});
	}

	function run(search: Search) {
		void act(search.id, async () => {
			await client.searches.run({ id: search.id });
			setPending(null);
			navigate(hashOf("runs", { search: search.id }));
		});
	}

	return (
		<>
			<NewSearch
				onCreated={() => {
					searches.reload({ quiet: true });
					setTimeout(() => schedules.reload({ quiet: true }), 1500);
				}}
			/>
			<section className="panel">
				<div className="panel-head">
					<h2>Saved searches</h2>
					<button
						type="button"
						onClick={() => searches.reload()}
						disabled={searches.loading}
					>
						Refresh
					</button>
				</div>
				<LoadGate loaded={searches} what="searches">
					{({ searches: rows }) =>
						rows.length === 0 ? (
							<p className="empty">No searches yet. Create one above.</p>
						) : (
							<div className="table-wrap">
								<table>
									<thead>
										<tr>
											<th>Identifier</th>
											<th>Title</th>
											<th>Location</th>
											<th>Remote</th>
											<th>Sources</th>
											<th>Schedule</th>
											<th className="num">Max age</th>
											<th className="num">Record cap</th>
											<th>Enabled</th>
											<th />
										</tr>
									</thead>
									<tbody>
										{rows.map((search) => (
											<SearchRow
												key={search.id}
												search={search}
												pending={pending?.id === search.id ? pending : null}
												locked={
													busy || (pending !== null && pending.id !== search.id)
												}
												busy={busy}
												failure={
													rowFailure?.id === search.id
														? rowFailure.failure
														: null
												}
												onStart={start}
												onSave={save}
												onDelete={remove}
												onRun={run}
												nextRun={nextRuns.get(search.id)}
											/>
										))}
									</tbody>
								</table>
							</div>
						)
					}
				</LoadGate>
				<FeedSchedules
					schedules={feedSchedules}
					error={schedules.data?.error ?? null}
				/>
			</section>
		</>
	);
}

/** One line on the feed syncs the schedule runs, and when the next is. */
function FeedSchedules({
	schedules,
	error,
}: {
	schedules: Schedule[];
	error: string | null;
}) {
	if (error !== null) {
		return <p className="muted">Schedules unavailable: {error}</p>;
	}
	if (schedules.length === 0) return null;
	const next = schedules
		.map((s) => s.nextRunAt)
		.filter((t) => t !== null)
		.sort()[0];
	const specs = [...new Set(schedules.map((s) => s.spec))].join(", ");
	return (
		<p className="muted">
			Feed syncs: {schedules.length} feeds, {specs}
			{next === undefined ? "" : `; next ${formatDateTime(next)}`}. Scheduled
			runs show as “schedule” on the Runs page.
		</p>
	);
}

function SearchRow({
	search,
	pending,
	locked,
	busy,
	failure,
	onStart,
	onSave,
	onDelete,
	onRun,
	nextRun,
}: {
	search: Search;
	pending: Pending | null;
	locked: boolean;
	busy: boolean;
	failure: Failure | null;
	onStart: (pending: Pending | null) => void;
	onSave: (search: Search, draft: Draft) => void;
	onDelete: (search: Search) => void;
	onRun: (search: Search) => void;
	/** When the schedule fires next; undefined when Temporal holds none. */
	nextRun?: string | null;
}) {
	const columns = 10;
	if (pending?.action === "edit") {
		const draft = pending.draft;
		const set = (change: Partial<Draft>) =>
			onStart({ ...pending, draft: { ...draft, ...change } });
		const label = (field: string) => `${field} of ${search.identifier}`;
		return (
			<>
				<tr className="editing">
					<td>
						<input
							aria-label={label("Identifier")}
							value={draft.identifier}
							onChange={(e) => set({ identifier: e.target.value })}
						/>
					</td>
					<td>
						<input
							aria-label={label("Title")}
							value={draft.title}
							onChange={(e) => set({ title: e.target.value })}
						/>
					</td>
					<td>
						<input
							aria-label={label("Location")}
							value={draft.location}
							placeholder="any"
							onChange={(e) => set({ location: e.target.value })}
						/>
					</td>
					<td>
						<select
							aria-label={label("Remote")}
							value={draft.remote}
							onChange={(e) => set({ remote: e.target.value as Remote })}
						>
							{REMOTE.map((value) => (
								<option key={value} value={value}>
									{value}
								</option>
							))}
						</select>
					</td>
					<td>
						<input
							aria-label={label("Sources")}
							value={draft.sources}
							placeholder="all"
							onChange={(e) => set({ sources: e.target.value })}
						/>
					</td>
					<td>
						<ScheduleField
							label={label("Schedule")}
							value={draft.schedule}
							onChange={(schedule) => set({ schedule })}
						/>
					</td>
					<td>
						<input
							className="narrow"
							aria-label={label("Max age in days")}
							type="number"
							min={1}
							max={365}
							value={draft.maxAgeDays}
							onChange={(e) => set({ maxAgeDays: e.target.value })}
						/>
					</td>
					<td>
						<input
							className="narrow"
							aria-label={label("Record cap")}
							type="number"
							min={1}
							value={draft.recordCap}
							onChange={(e) => set({ recordCap: e.target.value })}
						/>
					</td>
					<td>
						<input
							type="checkbox"
							aria-label={label("Enabled")}
							checked={draft.enabled}
							onChange={(e) => set({ enabled: e.target.checked })}
						/>
					</td>
					<td className="actions">
						<button
							type="button"
							disabled={busy}
							onClick={() => onSave(search, draft)}
						>
							{busy ? "Saving…" : "Save"}
						</button>
						<button type="button" disabled={busy} onClick={() => onStart(null)}>
							Cancel
						</button>
					</td>
				</tr>
				{failure !== null && (
					<tr className="row-note">
						<td colSpan={columns}>
							<ErrorNote failure={failure} what="Could not save the search" />
						</td>
					</tr>
				)}
			</>
		);
	}

	return (
		<>
			<tr>
				<td>
					<strong>{search.identifier}</strong>
				</td>
				<td>{search.title}</td>
				<td>{search.location ?? <span className="muted">any</span>}</td>
				<td>{search.remote === "only" ? "remote only" : "any"}</td>
				<td>
					{search.sources.length === 0 ? (
						<span className="muted">all</span>
					) : (
						search.sources.join(", ")
					)}
				</td>
				<td>
					{search.schedule === null ? (
						<span className="muted">none</span>
					) : (
						<>
							<code>{search.schedule}</code>
							{nextRun != null && (
								<small className="muted next-run">
									next {formatDateTime(nextRun)}
								</small>
							)}
							{nextRun === undefined && search.enabled && (
								<small className="muted next-run">not scheduled yet</small>
							)}
						</>
					)}
				</td>
				<td className="num">{search.maxAgeDays} d</td>
				<td className="num">{formatNumber(search.recordCap)}</td>
				<td>{search.enabled ? "yes" : <span className="muted">no</span>}</td>
				<td className="actions">
					<button
						type="button"
						aria-label={`Run ${search.identifier} for ${sourcesLabel(search)}`}
						disabled={locked || pending !== null}
						onClick={() => onRun(search)}
					>
						Run
					</button>
					<button
						type="button"
						aria-label={`Edit ${search.identifier}`}
						disabled={locked || pending !== null}
						onClick={() =>
							onStart({ id: search.id, action: "edit", draft: draftOf(search) })
						}
					>
						Edit
					</button>
					<button
						type="button"
						aria-label={`Delete ${search.identifier}`}
						disabled={locked || pending !== null}
						onClick={() => onStart({ id: search.id, action: "delete" })}
					>
						Delete
					</button>
					<a
						href={hashOf("postings", { search: search.id })}
						aria-label={`Postings of ${search.identifier}`}
					>
						Postings
					</a>
					<a
						href={hashOf("runs", { search: search.id })}
						aria-label={`Runs of ${search.identifier}`}
					>
						Runs
					</a>
				</td>
			</tr>
			{pending?.action === "delete" && (
				<tr className="row-note">
					<td colSpan={columns}>
						<div className="confirm" role="alert">
							<span>
								Delete “{search.identifier}”? Its stored postings are kept.
							</span>
							<button
								type="button"
								disabled={busy}
								onClick={() => onDelete(search)}
							>
								{busy ? "Deleting…" : "Delete"}
							</button>
							<button
								type="button"
								disabled={busy}
								onClick={() => onStart(null)}
							>
								Cancel
							</button>
						</div>
					</td>
				</tr>
			)}
			{failure !== null && (
				<tr className="row-note">
					<td colSpan={columns}>
						<ErrorNote failure={failure} />
					</td>
				</tr>
			)}
		</>
	);
}

function NewSearch({ onCreated }: { onCreated: () => void }) {
	const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<Failure | null>(null);
	const [created, setCreated] = useState<string | null>(null);
	/** The sources picked; none picked means all. */
	const [picked, setPicked] = useState<readonly string[]>([]);
	const loadPlugins = useCallback(() => client.plugins.list({}), []);
	const plugins = useLoad(loadPlugins);
	const set = (change: Partial<Draft>) =>
		setDraft((previous) => ({ ...previous, ...change }));

	/** Each source with the plugins that serve it, by source name. */
	const bySource = new Map<string, string[]>();
	for (const plugin of plugins.data?.plugins ?? []) {
		bySource.set(plugin.source, [
			...(bySource.get(plugin.source) ?? []),
			plugin.name,
		]);
	}
	const sources = [...bySource.keys()].sort();
	const toggle = (source: string, on: boolean) =>
		setPicked((previous) =>
			on
				? [...previous.filter((s) => s !== source), source]
				: previous.filter((s) => s !== source),
		);

	async function submit(event: FormEvent) {
		event.preventDefault();
		setFailure(null);
		setCreated(null);
		let input: SearchCreateInput;
		try {
			const title = draft.title.trim();
			if (title === "") {
				throw new Error("Title is required.");
			}
			input = { title, remote: draft.remote };
			const identifier = textOrNull(draft.identifier);
			if (identifier !== null) input.identifier = identifier;
			if (picked.length > 0) input.sources = [...picked].sort();
			const location = textOrNull(draft.location);
			if (location !== null) input.location = location;
			const recordCap = wholeNumber("Record cap", draft.recordCap);
			if (recordCap !== null) input.recordCap = recordCap;
			const maxAgeDays = wholeNumber("Max age", draft.maxAgeDays, 365);
			if (maxAgeDays !== null) input.maxAgeDays = maxAgeDays;
			const schedule = scheduleOrNull(draft.schedule);
			if (schedule !== null) input.schedule = schedule;
		} catch (error) {
			setFailure(inputError(error));
			return;
		}
		setBusy(true);
		try {
			const search = await client.searches.create(input);
			setCreated(search.identifier);
			setDraft(EMPTY_DRAFT);
			onCreated();
		} catch (error) {
			setFailure(failureOf(error));
		}
		setBusy(false);
	}

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>New search</h2>
				<span className="muted">Saving does not run it.</span>
			</div>
			<form className="inline-form" onSubmit={submit} noValidate>
				<label>
					<span>
						Title <span className="required">*</span>
					</span>
					<input
						value={draft.title}
						onChange={(e) => set({ title: e.target.value })}
						placeholder="Site Reliability Engineer"
						required
					/>
				</label>
				<label>
					Identifier (optional)
					<input
						value={draft.identifier}
						onChange={(e) => set({ identifier: e.target.value })}
						placeholder={
							draft.title.trim() === ""
								? "Site Reliability Engineer · Brazil"
								: [draft.title.trim(), draft.location.trim()]
										.filter((part) => part !== "")
										.join(" · ")
						}
						aria-describedby="identifier-hint"
					/>
					<small id="identifier-hint" className="muted">
						Left empty: title · location, e.g. “Site Reliability Engineer ·
						Brazil”
					</small>
				</label>
				<label>
					Location
					<input
						value={draft.location}
						onChange={(e) => set({ location: e.target.value })}
						placeholder="Brazil"
					/>
				</label>
				<label>
					Remote
					<select
						value={draft.remote}
						onChange={(e) => set({ remote: e.target.value as Remote })}
					>
						<option value="only">remote only</option>
						<option value="any">any</option>
					</select>
				</label>
				<label>
					Record cap
					<input
						className="narrow"
						type="number"
						min={1}
						value={draft.recordCap}
						onChange={(e) => set({ recordCap: e.target.value })}
						placeholder="default"
					/>
				</label>
				<label>
					Max age (days)
					<input
						className="narrow"
						type="number"
						min={1}
						max={365}
						value={draft.maxAgeDays}
						onChange={(e) => set({ maxAgeDays: e.target.value })}
						placeholder="default"
					/>
				</label>
				<fieldset className="schedule-picker">
					<legend>Schedule</legend>
					<ScheduleField
						label="Schedule"
						value={draft.schedule}
						onChange={(schedule) => set({ schedule })}
					/>
				</fieldset>
				<fieldset className="source-picker" aria-describedby="sources-hint">
					<legend>Sources</legend>
					{plugins.failure !== null ? (
						<span className="muted">Could not load the plugins</span>
					) : sources.length === 0 ? (
						<span className="muted">
							{plugins.loading ? "Loading…" : "No plugins"}
						</span>
					) : (
						sources.map((source) => (
							<label key={source} className="check">
								<input
									type="checkbox"
									checked={picked.includes(source)}
									onChange={(e) => toggle(source, e.target.checked)}
								/>
								{source}
								<span className="muted">
									({(bySource.get(source) ?? []).join(", ")})
								</span>
							</label>
						))
					)}
					<small id="sources-hint" className="muted">
						None checked: all sources.
					</small>
				</fieldset>
				<button type="submit" disabled={busy}>
					{busy ? "Saving…" : "Save search"}
				</button>
			</form>
			{created !== null && (
				<p className="good">Saved “{created}”. Run it from the list below.</p>
			)}
			{failure !== null && (
				<ErrorNote failure={failure} what="Could not save the search" />
			)}
		</section>
	);
}
