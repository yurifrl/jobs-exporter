// The Classifier tab (D70, proposed): how far classification has got, the
// sweep's live progress, what the classifier produced, where it is stuck,
// and how many postings fit per role. Every count links to its postings.

import type { ClassifierStatus } from "@exporter/contract";
import { useCallback, useState } from "react";
import { client, describeError } from "../client.ts";
import { type Filters, hashParams } from "../components/PostingFilters.tsx";
import { useRefreshWhile } from "../components/RunStatus.tsx";
import {
	formatDateTime,
	formatNumber,
	LoadGate,
	useLoad,
} from "../components/ui.tsx";
import { hashOf } from "../route.ts";
import { formatUsd } from "./Postings.tsx";

/** Postings filtered by the classifier; every scope, so nothing hides. */
function postingsHref(filters: Filters): string {
	return hashOf("postings", hashParams({ anyPlace: true, ...filters }));
}

const percent = (part: number, whole: number) =>
	whole === 0 ? "—" : `${Math.round((part / whole) * 100)}%`;

/** The Postings filter each attribute's values map to. */
const ATTRIBUTE_FILTER: Record<string, (value: string) => Filters | null> = {
	brazil: (v) =>
		v === "yes" || v === "no" || v === "unverified"
			? { brazilVerdict: v }
			: null,
	degree: (v) =>
		v === "strict" || v === "soft" || v === "none" || v === "unknown"
			? { degree: v }
			: null,
	hiringModel: (v) =>
		v === "employee" || v === "contractor" || v === "eor" || v === "unknown"
			? { hiring: v }
			: null,
	seniority: (v) => ({ seniority: v as Filters["seniority"] }),
	roleFamily: (v) => ({ role: v as Filters["role"] }),
	workplace: (v) => ({ workplace: v as Filters["workplace"] }),
	remoteScope: (v) => ({ scope: v as Filters["scope"] }),
};

const ATTRIBUTE_LABEL: Record<string, string> = {
	brazil: "Brazil",
	degree: "Degree",
	hiringModel: "Hiring",
	seniority: "Seniority",
	roleFamily: "Role family",
	workplace: "Workplace",
	remoteScope: "Hires from",
	yearsMin: "Years asked",
	timezone: "Time zones",
};

/** Values that mean the classifier could not tell. */
const UNKNOWN = new Set(["unknown", "unverified", "other"]);

export function Classifier() {
	const load = useCallback(() => client.classifier.status({}), []);
	const status = useLoad(load);
	const running = status.data?.sweep.state === "running";
	const reload = status.reload;
	const refresh = useCallback(() => reload({ quiet: true }), [reload]);
	useRefreshWhile(running, refresh);

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>Classifier</h2>
				<span className="muted">
					{status.data &&
						`Version ${status.data.version} · Jev ${status.data.jevModel} on OpenRouter · `}
					<button type="button" onClick={() => reload()}>
						Refresh
					</button>
				</span>
			</div>
			<LoadGate loaded={status} what="the classifier's state">
				{(data) => (
					<div className="classifier">
						<SweepPanel data={data} onStarted={refresh} />
						<Coverage data={data} />
						<h3>What it produced</h3>
						<p className="muted small">
							Only postings a saved search matched are classified; the rest of
							the {formatNumber(data.coverage.stored)} stored postings are whole
							job boards. Every value of every attribute, over{" "}
							{formatNumber(data.coverage.classified)} classified postings. Grey
							rows are where the classifier could not tell; the Jev column
							counts values Jev gave. Click a value to see its postings.
						</p>
						<div className="attribute-grid">
							{data.attributes.map((a) => (
								<AttributeTable
									key={a.attribute}
									attribute={a.attribute}
									values={a.values}
									total={data.coverage.classified}
								/>
							))}
							<Stated data={data} />
						</div>
						<FitByRole data={data} />
						<JevPanel data={data} />
					</div>
				)}
			</LoadGate>
		</section>
	);
}

function SweepPanel({
	data,
	onStarted,
}: {
	data: ClassifierStatus;
	onStarted: () => void;
}) {
	const [message, setMessage] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const { sweep, coverage } = data;
	const pending = coverage.unclassified + coverage.stale;

	async function start(all: boolean) {
		if (
			all &&
			!window.confirm(
				`Classify all ${formatNumber(coverage.postings)} postings matched by a saved search again? With Jev on, this asks Jev about every gap again.`,
			)
		) {
			return;
		}
		setBusy(true);
		try {
			const result = await client.postings.classify({ all });
			setMessage(
				result.alreadyRunning
					? "A sweep is already running; showing its progress."
					: "Sweep started.",
			);
			onStarted();
		} catch (error) {
			setMessage(describeError(error));
		} finally {
			setBusy(false);
		}
	}

	const t = sweep.totals;
	// A sweep asks Jev about waiting postings only when the worker has a key;
	// the last sweep says whether it had.
	const jevOn = t?.jevEnabled === true;
	const toDo = pending + (jevOn ? coverage.waitingJev : 0);
	return (
		<div className="sweep">
			<div className="sweep-head">
				<strong>Sweep</strong>{" "}
				<span className={`badge sweep-${sweep.state}`}>{sweep.state}</span>{" "}
				{sweep.startedAt && (
					<span className="muted small">
						started {formatDateTime(sweep.startedAt)}
						{sweep.closedAt && `, ended ${formatDateTime(sweep.closedAt)}`}
						{t?.all && " · all postings"}
					</span>
				)}
				<span className="sweep-actions">
					<button
						type="button"
						disabled={busy || sweep.state === "running"}
						onClick={() => void start(false)}
						title={
							jevOn
								? "Classify postings never classified, classified by an older version, or waiting for Jev"
								: "Classify postings never classified or classified by an older version (postings waiting for Jev are included once the worker has OPENROUTER_API_KEY)"
						}
					>
						Classify pending ({formatNumber(toDo)})
					</button>
					<button
						type="button"
						disabled={busy || sweep.state === "running"}
						onClick={() => void start(true)}
					>
						Reclassify all
					</button>
				</span>
			</div>
			{message && <p className="small">{message}</p>}
			{sweep.state === "none" && (
				<p className="muted small">
					No sweep has run yet. Postings are classified once a saved search
					matches them: after a feed sync or search run, and when a search is
					saved. A sweep classifies matched postings that were missed.
				</p>
			)}
			{sweep.state === "unavailable" && (
				<p className="bad small">
					Temporal did not answer, so the sweep's state is unknown:{" "}
					{sweep.error}
				</p>
			)}
			{sweep.error && sweep.state !== "unavailable" && (
				<p className="bad small">Failed: {sweep.error}</p>
			)}
			{t && (
				<dl className="facts sweep-facts">
					<dt>Classified</dt>
					<dd>
						{formatNumber(t.classified)}
						{sweep.state === "running" && (
							<span className="muted">
								{" "}
								(up to posting {t.lastId}; {formatNumber(pending)} still
								pending)
							</span>
						)}
					</dd>
					<dt>Jev</dt>
					<dd>
						{t.jevEnabled ? (
							<>
								asked about {formatNumber(t.jevAsked)} postings,{" "}
								{formatNumber(t.jevAnswered)} values taken,{" "}
								{formatNumber(t.inputTokens)} input tokens
								{t.jevFailed > 0 && (
									<span className="bad">
										, {formatNumber(t.jevFailed)} requests failed
									</span>
								)}
							</>
						) : (
							<span className="warn">
								off: the worker has no OPENROUTER_API_KEY, so only the rules ran
							</span>
						)}
					</dd>
					{t.jevError && (
						<>
							<dt>Jev error</dt>
							<dd className="bad">{t.jevError}</dd>
						</>
					)}
				</dl>
			)}
		</div>
	);
}

function Coverage({ data }: { data: ClassifierStatus }) {
	const c = data.coverage;
	const tiles: {
		label: string;
		value: number;
		note: string;
		filters?: Filters;
		tone?: "warn" | "bad";
	}[] = [
		{
			label: "Classified",
			value: c.classified,
			note: `${percent(c.classified, c.postings)} of ${formatNumber(c.postings)} matched by a search (${formatNumber(c.stored)} stored)`,
		},
		{
			label: "Not classified",
			value: c.unclassified,
			note: "never classified",
			filters: { classifierState: "unclassified" },
			tone: c.unclassified > 0 ? "warn" : undefined,
		},
		{
			label: "Stale",
			value: c.stale,
			note: `by a version before ${data.version}`,
			filters: { classifierState: "stale" },
			tone: c.stale > 0 ? "warn" : undefined,
		},
		{
			label: "Waiting for Jev",
			value: c.waitingJev,
			note: "rules left gaps; Jev not asked",
			filters: { classifierState: "waiting-jev" },
		},
		{
			label: "With Jev",
			value: c.withJev,
			note: "at least one value from Jev",
			filters: { classifierState: "jev" },
		},
		{
			label: "Last 24 hours",
			value: c.lastDay,
			note: c.lastClassifiedAt
				? `latest ${formatDateTime(c.lastClassifiedAt)}`
				: "none yet",
		},
	];
	return (
		<div className="tiles">
			{tiles.map((tile) => {
				const body = (
					<>
						<div className="tile-label">{tile.label}</div>
						<div className={`tile-value ${tile.tone ?? ""}`}>
							{formatNumber(tile.value)}
						</div>
						<div className="muted small">{tile.note}</div>
					</>
				);
				return tile.filters && tile.value > 0 ? (
					<a
						key={tile.label}
						className="tile"
						href={postingsHref(tile.filters)}
					>
						{body}
					</a>
				) : (
					<div key={tile.label} className="tile">
						{body}
					</div>
				);
			})}
		</div>
	);
}

function AttributeTable({
	attribute,
	values,
	total,
}: {
	attribute: string;
	values: ClassifierStatus["attributes"][number]["values"];
	total: number;
}) {
	const toFilter = ATTRIBUTE_FILTER[attribute];
	return (
		<div className="attribute">
			<h4>{ATTRIBUTE_LABEL[attribute] ?? attribute}</h4>
			<table>
				<tbody>
					{values.map((v) => {
						const filters = toFilter?.(v.value) ?? null;
						return (
							<tr key={v.value} className={UNKNOWN.has(v.value) ? "muted" : ""}>
								<td>
									{filters ? (
										<a href={postingsHref(filters)}>{v.value}</a>
									) : (
										v.value
									)}
								</td>
								<td className="num">{formatNumber(v.postings)}</td>
								<td className="nowrap">
									<span
										className="bar"
										style={{
											width: `${Math.max(2, (v.postings / Math.max(total, 1)) * 100)}px`,
										}}
									/>{" "}
									{percent(v.postings, total)}
								</td>
								<td className="num muted small" title="Values from Jev">
									{v.byJev > 0 ? `${formatNumber(v.byJev)} Jev` : ""}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}

function Stated({ data }: { data: ClassifierStatus }) {
	const total = data.coverage.classified;
	const rows: [string, number, Filters | null][] = [
		["Years of experience", data.stated.yearsMin, null],
		["Time zones", data.stated.timezone, null],
		["At least one skill", data.stated.skills, null],
	];
	return (
		<div className="attribute">
			<h4>Stated in the posting</h4>
			<table>
				<tbody>
					{rows.map(([label, count]) => (
						<tr key={label}>
							<td>{label}</td>
							<td className="num">{formatNumber(count)}</td>
							<td className="nowrap">{percent(count, total)}</td>
						</tr>
					))}
				</tbody>
			</table>
			<p className="muted small">
				Skills by count are on <a href="#insights">Insights</a>.
			</p>
		</div>
	);
}

function FitByRole({ data }: { data: ClassifierStatus }) {
	return (
		<>
			<h3>Fit by role family</h3>
			<p className="muted small">
				Fit: Brazil not ruled out and no strict degree requirement. Median pay
				is over the fitting postings that state pay.
			</p>
			<div className="table-wrap">
				<table>
					<thead>
						<tr>
							<th>Role family</th>
							<th className="num">Postings</th>
							<th className="num">Brazil open</th>
							<th className="num">Strict degree</th>
							<th className="num">Fit</th>
							<th className="num">With pay</th>
							<th className="num">Fit median pay</th>
						</tr>
					</thead>
					<tbody>
						{data.byRole.map((r) => (
							<tr key={r.roleFamily}>
								<td>
									<a
										href={postingsHref({
											role: r.roleFamily as Filters["role"],
										})}
									>
										{r.roleFamily}
									</a>
								</td>
								<td className="num">{formatNumber(r.postings)}</td>
								<td className="num">
									{formatNumber(r.brazilOpen)}{" "}
									<span className="muted small">
										{percent(r.brazilOpen, r.postings)}
									</span>
								</td>
								<td className="num">{formatNumber(r.strictDegree)}</td>
								<td className="num">
									<a
										href={postingsHref({
											role: r.roleFamily as Filters["role"],
											brazilVerdict: "open",
											degree: "not-strict",
										})}
									>
										<strong>{formatNumber(r.fit)}</strong>
									</a>
								</td>
								<td className="num">{formatNumber(r.withPay)}</td>
								<td className="num">
									{r.fitMedianUsd === null ? "—" : formatUsd(r.fitMedianUsd)}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</>
	);
}

function JevPanel({ data }: { data: ClassifierStatus }) {
	const answered = data.jev.filter((j) => j.answers > 0);
	return (
		<>
			<h3>Jev</h3>
			{answered.length === 0 ? (
				<p className="empty">
					Jev has given no values yet.{" "}
					{data.coverage.waitingJev > 0 &&
						`${formatNumber(data.coverage.waitingJev)} postings wait for it: set OPENROUTER_API_KEY for the worker, then classify pending.`}
				</p>
			) : (
				<div className="table-wrap">
					<table>
						<thead>
							<tr>
								<th>Attribute</th>
								<th className="num">Values taken</th>
								<th className="num">Mean confidence</th>
							</tr>
						</thead>
						<tbody>
							{answered.map((j) => (
								<tr key={j.attribute}>
									<td>{ATTRIBUTE_LABEL[j.attribute] ?? j.attribute}</td>
									<td className="num">{formatNumber(j.answers)}</td>
									<td className="num">
										{j.meanConfidence === null
											? "—"
											: j.meanConfidence.toFixed(2)}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
			{data.jevModels.length > 0 && (
				<p className="muted small">
					Models:{" "}
					{data.jevModels
						.map((m) => `${m.model} (${formatNumber(m.postings)})`)
						.join(", ")}
					. A value is taken at confidence 0.6, or 0.85 when it would drop a
					role.
				</p>
			)}
		</>
	);
}
