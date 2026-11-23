// The global filters box: one row per filter, an inline edit, and the form
// that adds one. A global filter applies to every source that is on.

import {
	type Budget,
	cronProblem,
	FILTER_WORKPLACES,
	type Filter,
	type FilterCreateInput,
	type FilterUpdateInput,
	type FilterWorkplace,
	MAX_FILTER_CAP,
	type Retention as RetentionData,
} from "@exporter/contract";
import { type FormEvent, useEffect, useId, useState } from "react";
import { client } from "../../client.ts";
import {
	ErrorNote,
	formatDateTime,
	formatNumber,
} from "../../components/ui.tsx";
import { hashOf } from "../../route.ts";
import { Retention } from "./Retention.tsx";
import type { Refresh } from "./refresh.ts";
import { Switch } from "./Switch.tsx";
import { inputFailure, useActions } from "./useActions.ts";

/** A whole number from 1 typed in a field; null when empty; throws when wrong. */
function wholeNumber(label: string, text: string, max?: number): number | null {
	const trimmed = text.trim();
	if (trimmed === "") return null;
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

/** The schedules the form offers, in the app's time zone; anything else is a cron expression. */
const SCHEDULE_PRESETS = [
	{ label: "none", cron: "" },
	{ label: "daily (08:00)", cron: "0 8 * * *" },
	{ label: "every 12 hours", cron: "0 */12 * * *" },
	{ label: "weekly (Monday 08:00)", cron: "0 8 * * 1" },
] as const;

/** A typed schedule: null when empty; throws with what is wrong. */
function scheduleOrNull(text: string): string | null {
	const cron = text.trim();
	if (cron === "") return null;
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

type Draft = {
	title: string;
	workplace: FilterWorkplace;
	schedule: string;
	maxAgeDays: string;
	cap: string;
};

const EMPTY_DRAFT: Draft = {
	title: "",
	workplace: "remote",
	schedule: "",
	maxAgeDays: "",
	cap: "",
};

function draftOf(filter: Filter): Draft {
	return {
		title: filter.title,
		workplace: filter.workplace,
		schedule: filter.schedule ?? "",
		maxAgeDays: String(filter.maxAgeDays),
		cap: String(filter.cap),
	};
}

const WORKPLACE_TEXT: Record<FilterWorkplace, string> = {
	remote: "remote only",
	any: "any workplace",
};

/** The fields the draft changed, as `filters.update` takes them. Throws on a wrong value. */
function changesOf(filter: Filter, draft: Draft): FilterUpdateInput {
	const update: FilterUpdateInput = { id: filter.id };
	const title = draft.title.trim();
	if (title === "") throw new Error("Title is required.");
	if (title !== filter.title) update.title = title;
	if (draft.workplace !== filter.workplace) update.workplace = draft.workplace;
	const schedule = scheduleOrNull(draft.schedule);
	if (schedule !== filter.schedule) update.schedule = schedule;
	const maxAgeDays = wholeNumber("Max age", draft.maxAgeDays, 365);
	if (maxAgeDays === null) throw new Error("Max age is required.");
	if (maxAgeDays !== filter.maxAgeDays) update.maxAgeDays = maxAgeDays;
	const cap = wholeNumber("Cap", draft.cap, MAX_FILTER_CAP);
	if (cap === null) throw new Error("Cap is required.");
	if (cap !== filter.cap) update.cap = cap;
	return update;
}

const CAP_HELP =
	"The most results one fetch may bring from a source that bills per result, such as LinkedIn. Default 250, at most 500.";

const FAILED = {
	fetch: "fetch",
	toggle: "switch",
	save: "save",
	remove: "remove the postings of",
	delete: "delete",
} as const;

type Row = { kind: "edit"; draft: Draft } | { kind: "remove" | "delete" };

export function GlobalFilters({
	filters,
	postingCounts,
	nextRuns,
	schedulesKnown,
	retention,
	budget,
	refresh,
}: {
	/** The global filters (`source` null). */
	filters: Filter[];
	/** Postings per filter ID; null while the counts load. */
	postingCounts: Map<number, number> | null;
	/** When each filter's schedule fires next, by filter ID. */
	nextRuns: Map<number, string | null>;
	/** False when Temporal could not be asked, so "not scheduled yet" would be a guess. */
	schedulesKnown: boolean;
	retention: RetentionData | null;
	/** The monthly record limit and this month's usage; null while they load. */
	budget: Budget | null;
	refresh: Refresh;
}) {
	const actions = useActions();
	const [open, setOpen] = useState<{ id: number; row: Row } | null>(null);
	/** What a finished action said, by filter ID. */
	const [notes, setNotes] = useState<Record<number, Note>>({});
	const note = (id: number, value: Note | null) =>
		setNotes((previous) => {
			const { [id]: _gone, ...rest } = previous;
			return value === null ? rest : { ...rest, [id]: value };
		});

	function close(id: number) {
		setOpen((current) => (current?.id === id ? null : current));
	}

	async function save(filter: Filter, draft: Draft) {
		let update: FilterUpdateInput;
		try {
			update = changesOf(filter, draft);
		} catch (error) {
			actions.setFailure(`save-${filter.id}`, inputFailure(error));
			return;
		}
		if (Object.keys(update).length === 1) {
			close(filter.id);
			return;
		}
		if (
			await actions.run(`save-${filter.id}`, () =>
				client.filters.update(update),
			)
		) {
			close(filter.id);
			refresh("filters", "sources", "schedules", "stats");
		}
	}

	async function toggle(filter: Filter, enabled: boolean) {
		if (
			await actions.run(`toggle-${filter.id}`, () =>
				client.filters.update({ id: filter.id, enabled }),
			)
		) {
			refresh("filters", "sources", "schedules", "stats");
		}
	}

	async function fetchNow(filter: Filter) {
		note(filter.id, null);
		let count = 0;
		const ok = await actions.run(`fetch-${filter.id}`, async () => {
			count = (await client.filters.run({ id: filter.id })).runIds.length;
		});
		if (ok) {
			note(filter.id, {
				text: `Started ${count} fetch${count === 1 ? "" : "es"}.`,
				runs: true,
			});
			refresh("sources", "runs", "budget");
		}
	}

	async function removePostings(filter: Filter) {
		let removed = 0;
		const ok = await actions.run(`remove-${filter.id}`, async () => {
			removed = (await client.filters.removePostings({ id: filter.id }))
				.removed;
		});
		if (ok) {
			close(filter.id);
			note(filter.id, { text: `Removed ${formatNumber(removed)} postings.` });
			refresh("sources", "stats");
		}
	}

	async function remove(filter: Filter) {
		if (
			await actions.run(`delete-${filter.id}`, () =>
				client.filters.delete({ id: filter.id }),
			)
		) {
			close(filter.id);
			refresh("filters", "sources", "schedules", "stats");
		}
	}

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>Global filters</h2>
				<span className="muted">
					Each one applies to every source that is on. Adding one does not
					fetch.
				</span>
			</div>
			<Config retention={retention} budget={budget} refresh={refresh} />
			{filters.length === 0 ? (
				<p className="empty">
					{
						'No global filters yet. Nothing becomes a posting until you add one, or tick "accept everything" on a source.'
					}
				</p>
			) : (
				<ul className="fl-list">
					{filters.map((filter) => {
						const here = open?.id === filter.id ? open.row : null;
						const count = postingCounts?.get(filter.id);
						const name = filter.title;
						const busy = (key: string) => actions.isBusy(`${key}-${filter.id}`);
						const anyBusy = [
							"save",
							"toggle",
							"fetch",
							"remove",
							"delete",
						].some(busy);
						const nextRun = nextRuns.get(filter.id);
						return (
							<li key={filter.id} className={filter.enabled ? "fl" : "fl off"}>
								{here?.kind === "edit" ? (
									<EditRow
										filter={filter}
										draft={here.draft}
										busy={busy("save")}
										onChange={(draft) =>
											setOpen({ id: filter.id, row: { kind: "edit", draft } })
										}
										onSave={() => void save(filter, here.draft)}
										onCancel={() => {
											actions.setFailure(`save-${filter.id}`, null);
											close(filter.id);
										}}
									/>
								) : (
									<div className="fl-main">
										<Switch
											on={filter.enabled}
											label={`${filter.enabled ? "Switch off" : "Switch on"} ${name}`}
											disabled={busy("toggle")}
											onChange={(on) => void toggle(filter, on)}
										/>
										<strong>{name}</strong>
										<span className="small">
											{WORKPLACE_TEXT[filter.workplace]} · max age{" "}
											{filter.maxAgeDays} d · cap {formatNumber(filter.cap)}
											{" · "}
											{filter.schedule === null ? (
												<span className="muted">no schedule</span>
											) : (
												<>
													<code>{filter.schedule}</code>
													{nextRun != null && (
														<span className="muted">
															{" "}
															next {formatDateTime(nextRun)}
														</span>
													)}
													{nextRun === undefined &&
														filter.enabled &&
														schedulesKnown && (
															<span className="muted"> not scheduled yet</span>
														)}
												</>
											)}
										</span>
										<span className="end small muted">
											<a
												href={hashOf("postings", { filter: filter.id })}
												aria-label={`Postings of ${name}`}
											>
												{count === undefined
													? "postings"
													: `${formatNumber(count)} postings`}
											</a>
											{" · "}
											<a
												href={hashOf("runs", { filter: filter.id })}
												aria-label={`Runs of ${name}`}
											>
												runs
											</a>
										</span>
										<button
											type="button"
											aria-label={`Fetch now ${name}`}
											disabled={anyBusy}
											onClick={() => void fetchNow(filter)}
										>
											{busy("fetch") ? "Starting…" : "Fetch now"}
										</button>
										<button
											type="button"
											aria-label={`Edit ${name}`}
											disabled={anyBusy}
											onClick={() =>
												setOpen({
													id: filter.id,
													row: { kind: "edit", draft: draftOf(filter) },
												})
											}
										>
											Edit
										</button>
										<button
											type="button"
											aria-label={`Remove postings of ${name}`}
											disabled={anyBusy}
											onClick={() =>
												setOpen({ id: filter.id, row: { kind: "remove" } })
											}
										>
											Remove postings
										</button>
										<button
											type="button"
											aria-label={`Delete ${name}`}
											disabled={anyBusy}
											onClick={() =>
												setOpen({ id: filter.id, row: { kind: "delete" } })
											}
										>
											Delete
										</button>
									</div>
								)}
								{here?.kind === "remove" && (
									<div className="confirm" role="alert">
										<span>
											Remove{" "}
											{count === undefined
												? "every posting"
												: `the ${formatNumber(count)} postings`}{" "}
											of “{name}”? They stay removed: later fetches do not bring
											them back to this filter.
										</span>
										<button
											type="button"
											disabled={busy("remove")}
											onClick={() => void removePostings(filter)}
										>
											{busy("remove") ? "Removing…" : "Remove postings"}
										</button>
										<button
											type="button"
											disabled={busy("remove")}
											onClick={() => close(filter.id)}
										>
											Cancel
										</button>
									</div>
								)}
								{here?.kind === "delete" && (
									<div className="confirm" role="alert">
										<span>
											Delete “{name}”? Its schedule and its links go
											{count === undefined
												? ""
												: `, and its ${formatNumber(count)} postings are hidden unless another filter matches them`}
											. The stored rows stay until they expire.
										</span>
										<button
											type="button"
											disabled={busy("delete")}
											onClick={() => void remove(filter)}
										>
											{busy("delete") ? "Deleting…" : "Delete"}
										</button>
										<button
											type="button"
											disabled={busy("delete")}
											onClick={() => close(filter.id)}
										>
											Cancel
										</button>
									</div>
								)}
								{notes[filter.id] !== undefined && (
									<p className="good small fl-note">
										{notes[filter.id]?.text}{" "}
										{notes[filter.id]?.runs === true && (
											<a href={hashOf("runs", { filter: filter.id })}>
												See the runs.
											</a>
										)}
									</p>
								)}
								{(["fetch", "toggle", "save", "remove", "delete"] as const).map(
									(key) => {
										const failure = actions.failure(`${key}-${filter.id}`);
										return failure === null ? null : (
											<ErrorNote
												key={key}
												failure={failure}
												what={`Could not ${FAILED[key]} “${name}”`}
											/>
										);
									},
								)}
							</li>
						);
					})}
				</ul>
			)}
			<NewFilter
				onCreated={() => refresh("filters", "sources", "schedules", "stats")}
			/>
		</section>
	);
}

type Note = { text: string; runs?: boolean };

/**
 * The box's Config section, closed until opened: the monthly record limit and
 * the retention setting. It stays open (and keeps what is typed) while the
 * data behind it is read again.
 */
function Config({
	retention,
	budget,
	refresh,
}: {
	retention: RetentionData | null;
	budget: Budget | null;
	refresh: Refresh;
}) {
	const [open, setOpen] = useState(false);
	const parts: string[] = [];
	if (budget !== null) {
		parts.push(
			budget.ceiling === null
				? "no monthly limit"
				: `monthly limit ${formatNumber(budget.ceiling)}`,
		);
	}
	if (retention !== null) {
		parts.push(
			`rows expire after ${retention.ttlDays} ${retention.ttlDays === 1 ? "day" : "days"}`,
		);
	}
	return (
		<div className="source-filters config">
			<button
				type="button"
				className="disclosure"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
			>
				{open ? "▾" : "▸"} Config
				{parts.length === 0 ? "" : ` · ${parts.join(" · ")}`}
			</button>
			{open && (
				<div className="sf-body">
					<MonthlyLimit budget={budget} refresh={refresh} />
					<Retention
						retention={retention}
						onChanged={() => refresh("retention", "sources", "stats")}
					/>
				</div>
			)}
		</div>
	);
}

/** The monthly record limit: a whole number of 0 or more, empty for no limit. */
function MonthlyLimit({
	budget,
	refresh,
}: {
	budget: Budget | null;
	refresh: Refresh;
}) {
	const actions = useActions();
	/** What is stored, as typed in the field; undefined while it loads. */
	const stored =
		budget === null
			? undefined
			: budget.ceiling === null
				? ""
				: String(budget.ceiling);
	const [limit, setLimit] = useState("");
	useEffect(() => {
		if (stored !== undefined) setLimit(stored);
	}, [stored]);

	async function save() {
		const text = limit.trim();
		if (text !== "" && !/^\d+$/.test(text)) {
			actions.setFailure(
				"limit",
				inputFailure(
					new Error(
						"The limit must be a whole number of 0 or more, or empty for no limit.",
					),
				),
			);
			return;
		}
		const ceiling = text === "" ? null : Number(text);
		if (await actions.run("limit", () => client.budget.update({ ceiling }))) {
			refresh("budget", "sources");
		}
	}

	const failure = actions.failure("limit");
	return (
		<div className="retention">
			<form
				className="inline-form"
				onSubmit={(event) => {
					event.preventDefault();
					void save();
				}}
			>
				<label className="inline-label">
					Monthly record limit
					<input
						className="narrow"
						type="number"
						min={0}
						step={1}
						placeholder="no limit"
						value={limit}
						disabled={stored === undefined}
						onChange={(e) => setLimit(e.target.value)}
					/>
				</label>
				<button
					type="submit"
					aria-label="Save monthly record limit"
					disabled={
						stored === undefined ||
						actions.isBusy("limit") ||
						limit.trim() === stored
					}
				>
					{actions.isBusy("limit") ? "Saving…" : "Save"}
				</button>
				<span className="small muted">
					billed this month:{" "}
					{budget === null
						? "…"
						: budget.ceiling === null
							? `${formatNumber(budget.recordsUsed)}, no monthly limit set`
							: `${formatNumber(budget.recordsUsed)} / ${formatNumber(budget.ceiling)}`}
				</span>
			</form>
			<p className="muted small">
				The most results paid sources (LinkedIn, Wellfound) may bill in a
				calendar month. Empty means no limit.
			</p>
			{failure !== null && (
				<ErrorNote failure={failure} what="Could not save the limit" />
			)}
		</div>
	);
}

function EditRow({
	filter,
	draft,
	busy,
	onChange,
	onSave,
	onCancel,
}: {
	filter: Filter;
	draft: Draft;
	busy: boolean;
	onChange: (draft: Draft) => void;
	onSave: () => void;
	onCancel: () => void;
}) {
	const set = (change: Partial<Draft>) => onChange({ ...draft, ...change });
	const label = (field: string) => `${field} of ${filter.title}`;
	return (
		<form
			className="fl-main edit"
			onSubmit={(event) => {
				event.preventDefault();
				onSave();
			}}
		>
			<label className="inline-label">
				Title
				<input
					aria-label={label("Title")}
					value={draft.title}
					onChange={(e) => set({ title: e.target.value })}
				/>
			</label>
			<label className="inline-label">
				Workplace
				<select
					aria-label={label("Workplace")}
					value={draft.workplace}
					onChange={(e) =>
						set({ workplace: e.target.value as FilterWorkplace })
					}
				>
					{FILTER_WORKPLACES.map((value) => (
						<option key={value} value={value}>
							{WORKPLACE_TEXT[value]}
						</option>
					))}
				</select>
			</label>
			<label className="inline-label">
				Max age
				<input
					className="narrow"
					aria-label={label("Max age in days")}
					type="number"
					min={1}
					max={365}
					value={draft.maxAgeDays}
					onChange={(e) => set({ maxAgeDays: e.target.value })}
				/>
				d
			</label>
			<label className="inline-label">
				Cap
				<input
					className="narrow"
					aria-label={label("Cap")}
					type="number"
					min={1}
					max={MAX_FILTER_CAP}
					value={draft.cap}
					onChange={(e) => set({ cap: e.target.value })}
				/>
			</label>
			<ScheduleField
				label={label("Schedule")}
				value={draft.schedule}
				onChange={(schedule) => set({ schedule })}
			/>
			<span className="end" />
			<button type="submit" disabled={busy}>
				{busy ? "Saving…" : "Save"}
			</button>
			<button type="button" disabled={busy} onClick={onCancel}>
				Cancel
			</button>
		</form>
	);
}

function NewFilter({ onCreated }: { onCreated: () => void }) {
	const capId = useId();
	const actions = useActions();
	const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
	const [created, setCreated] = useState<string | null>(null);
	const set = (change: Partial<Draft>) =>
		setDraft((previous) => ({ ...previous, ...change }));

	async function submit(event: FormEvent) {
		event.preventDefault();
		setCreated(null);
		let input: FilterCreateInput;
		try {
			const title = draft.title.trim();
			if (title === "") throw new Error("Title is required.");
			input = { title, workplace: draft.workplace };
			const cap = wholeNumber("Cap", draft.cap, MAX_FILTER_CAP);
			if (cap !== null) input.cap = cap;
			const maxAgeDays = wholeNumber("Max age", draft.maxAgeDays, 365);
			if (maxAgeDays !== null) input.maxAgeDays = maxAgeDays;
			const schedule = scheduleOrNull(draft.schedule);
			if (schedule !== null) input.schedule = schedule;
		} catch (error) {
			actions.setFailure("add", inputFailure(error));
			return;
		}
		if (
			await actions.run("add", async () => {
				const filter = await client.filters.create(input);
				setCreated(filter.title);
				setDraft(EMPTY_DRAFT);
			})
		) {
			onCreated();
		}
	}

	const failure = actions.failure("add");
	return (
		<form
			className="fl add"
			onSubmit={submit}
			noValidate
			aria-label="Add a global filter"
		>
			<div className="fl-main">
				<label className="inline-label">
					<span>
						Title <span className="required">*</span>
					</span>
					<input
						value={draft.title}
						onChange={(e) => set({ title: e.target.value })}
						placeholder="e.g. Site Reliability Engineer"
						required
					/>
				</label>
				<label className="inline-label">
					Workplace
					<select
						value={draft.workplace}
						onChange={(e) =>
							set({ workplace: e.target.value as FilterWorkplace })
						}
					>
						<option value="remote">remote only</option>
						<option value="any">any</option>
					</select>
				</label>
				<label className="inline-label">
					Max age
					<input
						className="narrow"
						type="number"
						min={1}
						max={365}
						value={draft.maxAgeDays}
						onChange={(e) => set({ maxAgeDays: e.target.value })}
						placeholder="1"
					/>
					d
				</label>
				<span className="inline-label">
					<label htmlFor={capId}>Cap</label>
					<button
						type="button"
						className="help"
						aria-label={CAP_HELP}
						title={CAP_HELP}
					>
						?
					</button>
					<input
						id={capId}
						className="narrow"
						type="number"
						min={1}
						max={MAX_FILTER_CAP}
						value={draft.cap}
						onChange={(e) => set({ cap: e.target.value })}
						placeholder="250"
					/>
					<span className="muted small">max {MAX_FILTER_CAP}</span>
				</span>
				<fieldset className="schedule-picker">
					<legend>Schedule (optional)</legend>
					<ScheduleField
						label="New filter schedule"
						value={draft.schedule}
						onChange={(schedule) => set({ schedule })}
					/>
				</fieldset>
				<button
					type="submit"
					className="primary end"
					disabled={actions.isBusy("add")}
				>
					{actions.isBusy("add") ? "Adding…" : "Add global filter"}
				</button>
			</div>
			{created !== null && (
				<p className="good small">
					Added “{created}”. Fetching starts on its schedule or with Fetch now.
				</p>
			)}
			{failure !== null && (
				<ErrorNote failure={failure} what="Could not add the filter" />
			)}
		</form>
	);
}
