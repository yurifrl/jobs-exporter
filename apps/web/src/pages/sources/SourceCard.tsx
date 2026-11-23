// One card per source: switch, what it accepts, counts, why it cannot run,
// the feed's fetch and settings, and its global filters.

import type { Budget, Filter, Run, Schedule, Source } from "@exporter/contract";
import { useState } from "react";
import { client } from "../../client.ts";
import { RunBadge } from "../../components/RunStatus.tsx";
import {
	ErrorNote,
	formatDateTime,
	formatNumber,
} from "../../components/ui.tsx";
import { hashOf } from "../../route.ts";
import type { Refresh } from "./refresh.ts";
import { SchemaForm } from "./SchemaForm.tsx";
import { SourceFilters } from "./SourceFilters.tsx";
import { Switch } from "./Switch.tsx";
import { draftOf, schemaFields, valuesOf } from "./schemaForm.ts";
import { inputFailure, useActions } from "./useActions.ts";

/** What a source takes, as short chips: its custom fields and settings. */
export function acceptsOf(source: Source): string[] {
	const keys = (schema: Source["customFieldsSchema"]) =>
		schemaFields(schema)
			.map((field) => field.label.toLowerCase())
			.join(", ");
	const chips: string[] = [];
	const custom = keys(source.customFieldsSchema);
	if (custom !== "") chips.push(`custom fields: ${custom}`);
	const settings = keys(source.settingsFieldsSchema);
	if (settings !== "") chips.push(`settings: ${settings}`);
	return chips.length === 0 ? ["no custom fields"] : chips;
}

/** `cannotRunReason` in plain words, as an alert. */
export function explainCannotRun(source: Source): string {
	const reason = source.cannotRunReason ?? "";
	const name = source.name;
	if (reason.includes("no enabled filter with a title")) {
		return `${name} will not run: it searches by title, and there is no enabled global filter to take one from. Add or switch on a global filter above.`;
	}
	if (reason.includes("monthly ceiling")) {
		return `${name} will not run: it bills provider records, and no monthly ceiling is set. Set a monthly record limit under Config in the Global filters box above.`;
	}
	if (reason.includes("no plugin")) {
		return `${name} will not run: none of its plugins loaded.`;
	}
	return `${name} will not run: ${reason}.`;
}

export function SourceCard({
	source,
	globals,
	budget,
	feedRun,
	feedSchedule,
	refresh,
}: {
	source: Source;
	globals: Map<number, Filter>;
	budget: Budget | null;
	/** The latest sync of a feed source's plugin. */
	feedRun: Run | null;
	feedSchedule: Schedule | null;
	refresh: Refresh;
}) {
	const actions = useActions();
	const failedPlugins = source.plugins.filter((p) => p.loadError !== null);
	const settingsFields = schemaFields(source.settingsFieldsSchema);
	const [settings, setSettings] = useState(() =>
		draftOf(settingsFields, source.settings),
	);
	const isFeed = source.kind === "feed";

	async function update(
		key: string,
		input: {
			enabled?: boolean;
			settings?: Record<string, unknown>;
			acceptAll?: boolean;
		},
	) {
		let saved: Source | null = null;
		const ok = await actions.run(key, async () => {
			saved = await client.sources.update({ name: source.name, ...input });
		});
		if (ok) {
			if (saved !== null && input.settings !== undefined) {
				setSettings(draftOf(settingsFields, (saved as Source).settings));
			}
			refresh("sources", "schedules", "budget", "stats", "runs");
		}
	}

	async function saveSettings() {
		try {
			await update("settings", {
				settings: valuesOf(settingsFields, settings),
			});
		} catch (error) {
			actions.setFailure("settings", inputFailure(error));
		}
	}

	async function fetchNow() {
		if (source.primaryPlugin === null) return;
		const plugin = source.primaryPlugin;
		if (await actions.run("fetch", () => client.feeds.sync({ plugin }))) {
			refresh("sources", "runs");
		}
	}

	const note = (key: string, what: string) => {
		const failure = actions.failure(key);
		return failure === null ? null : (
			<ErrorNote failure={failure} what={what} />
		);
	};

	const bills = source.billsPerRecord;
	return (
		<article
			className={source.enabled ? "source-card" : "source-card dimmed"}
			aria-label={`Source ${source.name}`}
		>
			<header className="source-head">
				<Switch
					on={source.enabled}
					label={`${source.enabled ? "Switch off" : "Switch on"} ${source.name}`}
					disabled={actions.isBusy("toggle")}
					onChange={(enabled) => void update("toggle", { enabled })}
				/>
				<h3>{source.name}</h3>
				{acceptsOf(source).map((chip) => (
					<span key={chip} className="chip accent">
						{chip}
					</span>
				))}
				{bills && <span className="chip warn">bills per record</span>}
				<span className="end small muted counts">
					<a href={hashOf("postings", { source: source.name })}>
						{formatNumber(source.counts.postings)} postings
					</a>
					{" · "}
					{formatNumber(source.counts.raw)} raw ·{" "}
					{formatNumber(source.counts.expiring)} expiring
					{bills && (
						<>
							{" · "}billed this month:{" "}
							{budget === null
								? "…"
								: budget.ceiling === null
									? `${formatNumber(budget.recordsUsed)}, no monthly limit set`
									: `${formatNumber(budget.recordsUsed)} / ${formatNumber(budget.ceiling)}`}
						</>
					)}
				</span>
			</header>
			{note(
				"toggle",
				`Could not switch ${source.enabled ? "off" : "on"} ${source.name}`,
			)}
			{failedPlugins.map((plugin) => (
				<p key={plugin.name} className="small bad">
					{plugin.name} did not load: {plugin.loadError}
				</p>
			))}

			{!source.enabled && (
				<p className="small muted source-line">Off. Turn it on to fetch.</p>
			)}

			{source.enabled && !source.canRun && (
				<div className="alert-row" role="alert">
					<b>{source.name} will not run</b>
					<span>
						{explainCannotRun(source).replace(
							`${source.name} will not run: `,
							"",
						)}
					</span>
				</div>
			)}

			{source.enabled && isFeed && (
				<>
					<div className="source-line fetch-row">
						<h4>Fetch</h4>
						<span className="small">
							{feedRun === null ? (
								<span className="muted">
									{source.plugins.find((p) => p.name === source.primaryPlugin)
										?.lastSuccessAt != null
										? `last ok ${formatDateTime(source.plugins.find((p) => p.name === source.primaryPlugin)?.lastSuccessAt ?? null)}`
										: "never fetched"}
								</span>
							) : (
								<>
									<RunBadge status={feedRun.status} />{" "}
									{formatDateTime(feedRun.startedAt)}
									{feedRun.status === "ok" && (
										<span className="muted">
											{" "}
											· read {formatNumber(feedRun.fetched)}, new{" "}
											{formatNumber(feedRun.newPostings)}
										</span>
									)}
									{feedRun.error !== null && (
										<span className="bad"> · {feedRun.error}</span>
									)}
								</>
							)}
							{feedSchedule !== null && (
								<span className="muted">
									{" "}
									· {feedSchedule.spec}
									{feedSchedule.nextRunAt !== null &&
										`, next ${formatDateTime(feedSchedule.nextRunAt)}`}
								</span>
							)}
						</span>
						<span className="end" />
						<button
							type="button"
							aria-label={`Fetch ${source.name} now`}
							disabled={
								actions.isBusy("fetch") ||
								source.primaryPlugin === null ||
								feedRun?.status === "running"
							}
							onClick={() => void fetchNow()}
						>
							{actions.isBusy("fetch") || feedRun?.status === "running"
								? "Fetching…"
								: "Fetch now"}
						</button>
					</div>
					{note("fetch", `Could not fetch ${source.name}`)}

					{settingsFields.length > 0 && (
						<form
							className="source-line settings-form"
							aria-label={`Settings of ${source.name}`}
							onSubmit={(event) => {
								event.preventDefault();
								void saveSettings();
							}}
						>
							<h4>Settings</h4>
							<div className="override-fields">
								<SchemaForm
									fields={settingsFields}
									draft={settings}
									disabled={actions.isBusy("settings")}
									onChange={setSettings}
								/>
							</div>
							<button type="submit" disabled={actions.isBusy("settings")}>
								{actions.isBusy("settings") ? "Saving…" : "Save settings"}
							</button>
						</form>
					)}
					{note("settings", `Could not save the settings of ${source.name}`)}

					<label className="check source-line">
						<input
							type="checkbox"
							checked={source.acceptAll}
							disabled={actions.isBusy("acceptAll")}
							onChange={(e) =>
								void update("acceptAll", { acceptAll: e.target.checked })
							}
						/>
						accept everything from this source
						<span className="muted small">
							(every row it stores becomes a posting)
						</span>
					</label>
					{note("acceptAll", "Could not change accept everything")}
				</>
			)}

			{source.enabled && (
				<SourceFilters source={source} globals={globals} refresh={refresh} />
			)}
		</article>
	);
}
