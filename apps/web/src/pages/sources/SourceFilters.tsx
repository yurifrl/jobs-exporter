// Inside a source card: the global filters as that source will use them, and
// the form that overrides a filter's custom fields (and cap) on this source.

import type { Filter, Run, Source, SourceSetInput } from "@exporter/contract";
import { useState } from "react";
import { client } from "../../client.ts";
import { RunBadge } from "../../components/RunStatus.tsx";
import {
	ErrorNote,
	formatDateTime,
	formatNumber,
} from "../../components/ui.tsx";
import type { Refresh } from "./refresh.ts";
import { SchemaForm } from "./SchemaForm.tsx";
import { Switch } from "./Switch.tsx";
import {
	type Draft,
	describeValues,
	draftOf,
	schemaFields,
	valuesOf,
} from "./schemaForm.ts";
import { inputFailure, useActions } from "./useActions.ts";

type Fetch = Source["filters"][number]["fetches"][number];

/** What is being edited: the source-wide set, or one fetch of one filter. */
type Target =
	| { kind: "wide" }
	| { kind: "fetch"; filterId: number; setId: number | null };

type Form = { target: Target; draft: Draft; cap: string; wide: boolean };

const sameTarget = (a: Target, b: Target) =>
	a.kind === "wide"
		? b.kind === "wide"
		: b.kind === "fetch" && a.filterId === b.filterId && a.setId === b.setId;

function lastRunText(run: Run | null) {
	if (run === null) return <span className="muted">never run</span>;
	return (
		<>
			<RunBadge status={run.status} /> {formatDateTime(run.startedAt)}
			{run.status === "ok" && (
				<span className="muted">
					{" "}
					· fetched {formatNumber(run.fetched)}, new{" "}
					{formatNumber(run.newPostings)}
				</span>
			)}
			{run.capHit && <span className="warn"> · cap hit</span>}
		</>
	);
}

export function SourceFilters({
	source,
	globals,
	refresh,
}: {
	source: Source;
	/** The global filters, by ID, for what a fetch will send (workplace, max age). */
	globals: Map<number, Filter>;
	refresh: Refresh;
}) {
	const actions = useActions();
	const [open, setOpen] = useState(false);
	const [form, setForm] = useState<Form | null>(null);

	const fields = schemaFields(source.customFieldsSchema);
	const customizable =
		source.customFieldsSchema !== null || source.billsPerRecord;
	const enabledFilters = source.filters.filter((f) => f.enabled);
	const customized = enabledFilters.filter((f) =>
		f.fetches.some((fetch) => fetch.own !== null),
	).length;

	/** A filter's own sets, as `sources.putSets` takes them. */
	const ownSets = (filterId: number): (SourceSetInput & { setId: number })[] =>
		(
			source.filters.find((f) => f.filterId === filterId)?.fetches ?? []
		).flatMap((fetch) =>
			fetch.own === null || fetch.setId === null
				? []
				: [
						{
							setId: fetch.setId,
							custom: fetch.own.custom,
							...(fetch.own.cap === null ? {} : { cap: fetch.own.cap }),
						},
					],
		);
	const plain = (
		sets: (SourceSetInput & { setId?: number })[],
	): SourceSetInput[] =>
		sets.map(({ custom, cap }) => ({
			custom,
			...(cap === undefined ? {} : { cap }),
		}));

	const note = (key: string, what: string) => {
		const failure = actions.failure(key);
		return failure === null ? null : (
			<ErrorNote failure={failure} what={what} />
		);
	};

	async function putSets(
		key: string,
		filterId: number | null,
		sets: SourceSetInput[],
	) {
		const ok = await actions.run(key, () =>
			client.sources.putSets({ source: source.name, filterId, sets }),
		);
		if (ok) {
			setForm(null);
			refresh("sources");
		}
		return ok;
	}

	function edit(target: Target) {
		actions.setFailure("form", null);
		if (target.kind === "wide") {
			const wide = source.sourceWide;
			setForm({
				target,
				draft: draftOf(fields, wide?.custom ?? {}),
				cap: wide?.cap == null ? "" : String(wide.cap),
				wide: true,
			});
			return;
		}
		const fetch = source.filters
			.find((f) => f.filterId === target.filterId)
			?.fetches.find((x) => x.setId === target.setId);
		setForm({
			target,
			draft: draftOf(fields, fetch?.own?.custom ?? {}),
			cap: fetch?.own?.cap == null ? "" : String(fetch.own.cap),
			wide: false,
		});
	}

	/** The set the form describes; sets the form failure and returns null when a value is wrong. */
	function newSet(current: Form): SourceSetInput | null {
		try {
			const set: SourceSetInput = { custom: valuesOf(fields, current.draft) };
			const text = current.cap.trim();
			if (source.billsPerRecord && text !== "") {
				const cap = Number(text);
				if (!Number.isInteger(cap) || cap < 1) {
					throw new Error("Cap must be a whole number from 1.");
				}
				set.cap = cap;
			}
			return set;
		} catch (error) {
			actions.setFailure("form", inputFailure(error));
			return null;
		}
	}

	async function save(current: Form, how: "override" | "add") {
		const set = newSet(current);
		if (set === null) return;
		if (current.target.kind === "wide" || current.wide) {
			await putSets("form", null, [set]);
			return;
		}
		const { filterId, setId } = current.target;
		const own = ownSets(filterId);
		let sets: SourceSetInput[];
		if (how === "add") {
			// With no set yet, the filter keeps running with the defaults beside the new one.
			sets = own.length === 0 ? [{ custom: {} }, set] : [...plain(own), set];
		} else {
			sets = plain(own.map((s) => (s.setId === setId ? set : s)));
			if (setId === null || !own.some((s) => s.setId === setId)) sets = [set];
		}
		await putSets("form", filterId, sets);
	}

	async function runFilter(filterId: number) {
		await actions.run(`run-${filterId}`, async () => {
			await client.filters.run({ id: filterId, source: source.name });
		});
		refresh("sources", "runs", "budget");
	}

	function describe(filter: Source["filters"][number], fetch: Fetch): string {
		const global = globals.get(filter.filterId);
		const parts = describeValues(fields, fetch.custom);
		if (parts.length === 0 && source.customFieldsSchema !== null) {
			parts.push("default fields");
		}
		if (global !== undefined) {
			parts.push(
				global.workplace === "remote" ? "remote only" : "any workplace",
			);
			if (source.kind === "search")
				parts.push(`max age ${global.maxAgeDays} d`);
		}
		if (source.billsPerRecord) parts.push(`cap ${formatNumber(fetch.cap)}`);
		return parts.join(" · ");
	}

	/** Names one of several searches of a filter, for a button's name. */
	const which = (filter: Source["filters"][number], fetch: Fetch) =>
		filter.fetches.length > 1
			? ` (${describeValues(fields, fetch.custom).join(", ") || "defaults"})`
			: "";

	const heading = `Global filters (${enabledFilters.length})${
		customized > 0 ? ` · ${customized} customized here` : ""
	}${source.sourceWide === null ? "" : " · source-wide set"}`;

	if (enabledFilters.length === 0 && source.sourceWide === null) {
		return (
			<p className="small muted source-line">
				Global filters (0) · none to apply
				{source.kind === "feed" && source.acceptAll
					? ""
					: source.kind === "feed"
						? ": it stores its list, and nothing is let through"
						: ""}
			</p>
		);
	}

	return (
		<div className="source-filters">
			<button
				type="button"
				className="disclosure"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
			>
				{open ? "▾" : "▸"} {heading}
			</button>
			{!open && !customizable && (
				<span className="small muted"> nothing to set on this source</span>
			)}
			{open && (
				<div className="sf-body">
					{source.sourceWide !== null && (
						<div className="fl wide">
							<div className="fl-main">
								<span className="chip accent">all filters on this source</span>
								<span className="small">
									{[
										...describeValues(fields, source.sourceWide.custom),
										...(source.sourceWide.cap === null
											? []
											: [`cap ${formatNumber(source.sourceWide.cap)}`]),
									].join(" · ") || "defaults"}
								</span>
								<span className="end" />
								<button
									type="button"
									aria-label={`Edit the source-wide set on ${source.name}`}
									disabled={actions.isBusy("wide-reset") || form !== null}
									onClick={() => edit({ kind: "wide" })}
								>
									Edit
								</button>
								<button
									type="button"
									aria-label={`Reset the source-wide set on ${source.name}`}
									disabled={actions.isBusy("wide-reset")}
									onClick={() => void putSets("wide-reset", null, [])}
								>
									Reset
								</button>
							</div>
							{form?.target.kind === "wide" && (
								<OverrideForm
									source={source}
									title={null}
									fields={fields}
									form={form}
									busy={actions.isBusy("form")}
									canAdd={false}
									onChange={setForm}
									onSave={(how) => void save(form, how)}
									onCancel={() => {
										actions.setFailure("form", null);
										setForm(null);
									}}
								/>
							)}
							{form?.target.kind === "wide" && note("form", "Could not save")}
							{note("wide-reset", "Could not reset")}
						</div>
					)}
					{enabledFilters.map((filter) => {
						const own = ownSets(filter.filterId);
						return (
							<div className="fl" key={filter.filterId}>
								<div className="fl-main">
									<span className="chip good">{filter.title}</span>
									{own.length > 0 && (
										<span className="chip warn">customized here</span>
									)}
									{own.length === 0 && source.sourceWide !== null && (
										<span className="chip">source-wide values</span>
									)}
									<span className="end" />
									<button
										type="button"
										aria-label={`Run ${filter.title} on ${source.name}`}
										disabled={
											actions.isBusy(`run-${filter.filterId}`) || !source.canRun
										}
										title={
											source.canRun
												? undefined
												: (source.cannotRunReason ?? undefined)
										}
										onClick={() => void runFilter(filter.filterId)}
									>
										{actions.isBusy(`run-${filter.filterId}`)
											? "Starting…"
											: "Run"}
									</button>
									{own.length > 0 && (
										<button
											type="button"
											aria-label={`Reset ${filter.title} on ${source.name}`}
											disabled={actions.isBusy(`reset-${filter.filterId}`)}
											onClick={() =>
												void putSets(
													`reset-${filter.filterId}`,
													filter.filterId,
													[],
												)
											}
										>
											Reset
										</button>
									)}
								</div>
								{filter.fetches.map((fetch) => {
									const target: Target = {
										kind: "fetch",
										filterId: filter.filterId,
										setId: fetch.setId,
									};
									const here = form !== null && sameTarget(form.target, target);
									return (
										<div className="fetch-line" key={fetch.setId ?? "defaults"}>
											<div className="fl-main">
												<span className="small">{describe(filter, fetch)}</span>
												<span className="end small">
													{lastRunText(fetch.lastRun)}
												</span>
												{customizable && (
													<button
														type="button"
														aria-label={`Edit ${filter.title} on ${source.name}${which(filter, fetch)}`}
														disabled={form !== null}
														onClick={() => edit(target)}
													>
														Edit
													</button>
												)}
												{own.length > 1 && fetch.setId !== null && (
													<button
														type="button"
														aria-label={`Remove the search of ${filter.title} on ${source.name}${which(filter, fetch)}`}
														disabled={actions.isBusy(`remove-${fetch.setId}`)}
														onClick={() =>
															void putSets(
																`remove-${fetch.setId}`,
																filter.filterId,
																plain(
																	own.filter((s) => s.setId !== fetch.setId),
																),
															)
														}
													>
														Remove
													</button>
												)}
											</div>
											{here && form !== null && (
												<OverrideForm
													source={source}
													title={filter.title}
													fields={fields}
													form={form}
													busy={actions.isBusy("form")}
													canAdd
													onChange={setForm}
													onSave={(how) => void save(form, how)}
													onCancel={() => {
														actions.setFailure("form", null);
														setForm(null);
													}}
												/>
											)}
											{here && note("form", "Could not save")}
											{fetch.setId !== null &&
												note(`remove-${fetch.setId}`, "Could not remove")}
										</div>
									);
								})}
								{note(
									`run-${filter.filterId}`,
									`Could not run ${filter.title}`,
								)}
								{note(`reset-${filter.filterId}`, "Could not reset")}
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
}

function OverrideForm({
	source,
	title,
	fields,
	form,
	busy,
	canAdd,
	onChange,
	onSave,
	onCancel,
}: {
	source: Source;
	/** The global filter being edited; null for the source-wide set. */
	title: string | null;
	fields: ReturnType<typeof schemaFields>;
	form: Form;
	busy: boolean;
	canAdd: boolean;
	onChange: (form: Form) => void;
	onSave: (how: "override" | "add") => void;
	onCancel: () => void;
}) {
	const wide = form.wide;
	return (
		<form
			className="override-form"
			aria-label={
				title === null
					? `Edit the source-wide set on ${source.name}`
					: `Customize ${title} on ${source.name}`
			}
			onSubmit={(event) => {
				event.preventDefault();
				onSave("override");
			}}
		>
			<div className="override-fields">
				<SchemaForm
					fields={fields}
					draft={form.draft}
					disabled={busy}
					onChange={(draft) => onChange({ ...form, draft })}
				/>
				{source.billsPerRecord && (
					<label className="schema-field">
						Cap
						<input
							className="narrow"
							type="number"
							min={1}
							value={form.cap}
							disabled={busy}
							placeholder="default"
							onChange={(e) => onChange({ ...form, cap: e.target.value })}
						/>
					</label>
				)}
			</div>
			{canAdd && (
				<div className="check wide-switch">
					<Switch
						on={wide}
						label={`Apply to every global filter on ${source.name}`}
						disabled={busy}
						onChange={(on) => onChange({ ...form, wide: on })}
					/>
					apply to every global filter on {source.name}
					<span className="muted small">
						(no title is passed; each filter keeps its own)
					</span>
				</div>
			)}
			<div className="override-actions">
				{wide ? (
					<button type="submit" className="primary" disabled={busy}>
						{busy ? "Saving…" : `Save for every filter on ${source.name}`}
					</button>
				) : (
					<>
						<button type="submit" className="primary" disabled={busy}>
							{busy ? "Saving…" : `Override on ${source.name}`}
						</button>
						{canAdd && (
							<button
								type="button"
								disabled={busy}
								onClick={() => onSave("add")}
							>
								Add as another {source.name} search
							</button>
						)}
					</>
				)}
				<button type="button" disabled={busy} onClick={onCancel}>
					Cancel
				</button>
			</div>
			<p className="small muted">
				Set {source.name}'s own fields
				{source.billsPerRecord ? " and the cap (no 500 limit here)" : ""}. The
				title, max age and schedule come from the global filter.
				{title !== null && (
					<>
						{" "}
						<b>Override</b>: “{title}” runs on {source.name} with these values.{" "}
						<b>Add as another</b>: it runs once for each set, so the filter
						fetches more than once.
					</>
				)}
			</p>
		</form>
	);
}
