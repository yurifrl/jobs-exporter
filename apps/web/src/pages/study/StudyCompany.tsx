// The company war room (`#study/company/<id>`, ST6 section 2): everything
// on it comes from `study.company`, and every section has its empty state.
// No predicted stage, no reported question, nothing labelled as an example:
// the stage rows are the tracker's, the questions are the user's own debriefs.

import {
	type CvItem,
	ROUND_KINDS,
	type RoundKind,
	type StageRow,
	type StudyCompany as WarRoomData,
} from "@exporter/contract";
import { useCallback, useState } from "react";
import { client, describeError } from "../../client.ts";
import { ExternalLink, LoadGate, useLoad } from "../../components/ui.tsx";
import { hashOf, navigate } from "../../route.ts";
import {
	InterviewForm,
	ROUND_LABEL,
	relDays,
	roundWords,
	whenText,
} from "./interview.tsx";
import { OUTCOME_LABEL, StoryCard } from "./practice.tsx";
import { clearSession, pct } from "./session.ts";
import "./study.css";

type Application = WarRoomData["applications"][number];

const STAGE_LABEL: Record<StageRow["stage"], string> = {
	saved: "Saved",
	applied: "Applied",
	screening: "Screening",
	interviewing: "Interviewing",
	offer: "Offer",
	rejected: "Rejected",
	withdrawn: "Withdrawn",
};

/** "24 Nov" from a timestamp or a `YYYY-MM-DD` day. */
export function dayText(value: string): string {
	const date = /^\d{4}-\d{2}-\d{2}$/.test(value)
		? new Date(`${value}T12:00:00`)
		: new Date(value);
	return date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function plural(n: number, one: string, many = `${one}s`): string {
	return `${n} ${n === 1 ? one : many}`;
}

/** A CV item as a short label: "Site Reliability Engineer · Acme (2022 – 2025)". */
export function cvLabel(item: CvItem | undefined): string | null {
	if (item === undefined) return null;
	const name = item.title ?? item.text ?? item.slug;
	return item.period ? `${name} (${item.period})` : name;
}

export function StudyCompany({ id }: { id: number }) {
	const load = useCallback(() => client.study.company({ companyId: id }), [id]);
	const loaded = useLoad(load);
	const loadCv = useCallback(() => client.cv.listItems({}), []);
	const cv = useLoad(loadCv);
	const loadAgents = useCallback(() => client.agents.list({}), []);
	const agents = useLoad(loadAgents);
	const { reload } = loaded;
	return (
		<div className="st-root">
			<div className="st-page st-war">
				<p className="st-back">
					<a href="#study">← Study</a>
				</p>
				<LoadGate loaded={loaded} what="the war room">
					{(data) => (
						<WarRoom
							data={data}
							cvItems={cv.data?.items ?? []}
							agentsEnabled={agents.data?.enabled ?? false}
							substrate={agents.data?.runtime === "substrate"}
							reload={() => reload({ quiet: true })}
						/>
					)}
				</LoadGate>
			</div>
		</div>
	);
}

/** The war room drawn from `study.company`; exported for the tests. */
export function WarRoom({
	data,
	cvItems = [],
	agentsEnabled = false,
	substrate = false,
	reload = () => {},
}: {
	data: WarRoomData;
	cvItems?: CvItem[];
	agentsEnabled?: boolean;
	/** Agents run as sandbox chats (`agents.list` runtime). */
	substrate?: boolean;
	reload?: () => void;
}) {
	const apps = data.applications;
	const [selected, setSelected] = useState<number | null>(
		data.focus ?? apps[0]?.submissionId ?? null,
	);
	const app = apps.find((a) => a.submissionId === selected) ?? apps[0];
	const cvById = new Map(cvItems.map((item) => [item.id, item]));
	const titles = apps.map((a) => a.title);

	return (
		<>
			<header className="st-war-head">
				<div className="st-eyebrow">Company · war room</div>
				<h1>{data.company.name}</h1>
				{data.company.description && <p>{data.company.description}</p>}
				<p className="st-war-apps">
					{data.totalApplications === 0
						? "No application is linked to this company yet."
						: `${plural(data.totalApplications, "application")}: ${titles.join("; ")}${data.totalApplications > apps.length ? "; …" : ""}.`}
				</p>
				<p className="st-war-links st-small">
					<a href={`#company/${data.company.id}`}>Company record</a>
					<span className="st-faint"> · </span>
					<a href="#study/stories">Story bank</a>
					<span className="st-faint"> · </span>
					<a href="#study/probes">CV probes</a>
				</p>
			</header>

			{app === undefined ? (
				<Unlinked data={data} reload={reload} />
			) : (
				<>
					<WhereYouAre
						apps={apps}
						app={app}
						people={data.people}
						onSelect={setSelected}
						reload={reload}
					/>
					<div className="st-two st-war-gap">
						<Shared data={data} />
						<Asked data={data} />
					</div>
					<Readiness data={data} />
					<Stories data={data} cvById={cvById} />
					<div className="st-two st-war-gap">
						<Brief
							apps={apps}
							agentsEnabled={agentsEnabled}
							substrate={substrate}
							focus={app.submissionId}
						/>
						<People data={data} />
					</div>
					<StudyNext key={app.submissionId} data={data} app={app} />
				</>
			)}
		</>
	);
}

// Header and empty state ---------------------------------------------------

function Unlinked({ data, reload }: { data: WarRoomData; reload: () => void }) {
	const [busy, setBusy] = useState<number | null>(null);
	const [error, setError] = useState<string | null>(null);
	async function link(submissionId: number) {
		setBusy(submissionId);
		setError(null);
		try {
			await client.submissions.update({
				id: submissionId,
				companyId: data.company.id,
			});
			reload();
		} catch (e) {
			setError(describeError(e));
		}
		setBusy(null);
	}
	return (
		<section className="st-section st-war-gap">
			<div className="st-section-title">
				<h2>Link an application</h2>
			</div>
			{data.candidates.length === 0 ? (
				<p className="st-empty">
					No unlinked application has this company's name. Link one from its
					submission page.
				</p>
			) : (
				<>
					<p className="st-muted st-small st-war-hint">
						Applications with the same company name that are not linked to any
						company record:
					</p>
					<ul className="st-war-list">
						{data.candidates.map((c) => (
							<li key={c.submissionId}>
								<span className="st-role">
									<a href={`#submission/${c.submissionId}`}>{c.title}</a>
									<small>{c.companyName}</small>
								</span>
								<button
									type="button"
									className="st-btn"
									disabled={busy !== null}
									onClick={() => void link(c.submissionId)}
								>
									{busy === c.submissionId ? "Linking…" : "Link"}
								</button>
							</li>
						))}
					</ul>
					<p className="st-muted st-small st-war-hint">
						or link one from its submission page.
					</p>
				</>
			)}
			{error !== null && (
				<p className="st-error" role="alert">
					{error}
				</p>
			)}
			<div className="st-war-gap">
				<People data={data} />
			</div>
		</section>
	);
}

// Where you are ------------------------------------------------------------

type Column =
	| { kind: "stage"; at: string; row: StageRow }
	| {
			kind: "debrief";
			at: string;
			debrief: Application["debriefs"][number];
	  };

function WhereYouAre({
	apps,
	app,
	people,
	onSelect,
	reload,
}: {
	apps: Application[];
	app: Application;
	people: WarRoomData["people"];
	onSelect: (id: number) => void;
	reload: () => void;
}) {
	const [now] = useState(() => new Date());
	const [editing, setEditing] = useState(false);
	const past: Column[] = [
		...app.stages.map((row) => ({
			kind: "stage" as const,
			at: row.enteredAt,
			row,
		})),
		...app.debriefs.map((debrief) => ({
			kind: "debrief" as const,
			at: `${debrief.heldOn}T23:59:59`,
			debrief,
		})),
	].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
	const interview = app.interview;
	const upcoming =
		interview !== null && Date.parse(interview.at) >= now.getTime();
	const personName = (id: number | null) =>
		id === null ? null : (people.find((p) => p.id === id)?.name ?? null);
	const debriefHref = `#study/debrief/${app.submissionId}`;

	return (
		<section className="st-section st-war-where">
			<div className="st-section-title">
				<h2>Where you are</h2>
				<span className="st-muted">real stages, then your rounds</span>
			</div>
			{apps.length > 1 && (
				<label className="st-war-select">
					<span className="st-sr">Application</span>
					<select
						value={app.submissionId}
						onChange={(e) => onSelect(Number(e.target.value))}
					>
						{apps.map((a) => (
							<option key={a.submissionId} value={a.submissionId}>
								{a.title} ·{" "}
								{a.stage === null ? "No stage recorded" : STAGE_LABEL[a.stage]}
							</option>
						))}
					</select>
				</label>
			)}
			<p className="st-war-role">
				<a href={`#submission/${app.submissionId}`}>{app.title}</a>
				<span className={`st-stage-badge ${app.stage ?? "none"}`}>
					{app.stage === null ? "No stage recorded" : STAGE_LABEL[app.stage]}
				</span>
			</p>
			<ol
				className="st-tl-cols"
				style={{ "--cols": past.length + 1 } as React.CSSProperties}
			>
				{past.map((col) =>
					col.kind === "stage" ? (
						<li key={`s${col.row.id}`} className="st-col done">
							<span className="st-col-node" aria-hidden="true" />
							<h3>{STAGE_LABEL[col.row.stage]}</h3>
							<div className="st-col-when">{dayText(col.row.enteredAt)}</div>
							{(col.row.note || col.row.outcome || col.row.personId) && (
								<div className="st-col-prep">
									{col.row.note && <p>{col.row.note}</p>}
									{col.row.outcome && <p>Outcome: {col.row.outcome}</p>}
									{personName(col.row.personId) && (
										<p>With {personName(col.row.personId)}</p>
									)}
								</div>
							)}
						</li>
					) : (
						<li key={`d${col.debrief.id}`} className="st-col done debrief">
							<span className="st-col-node" aria-hidden="true" />
							<h3>{ROUND_LABEL[col.debrief.kind]} · debrief</h3>
							<div className="st-col-when">{dayText(col.debrief.heldOn)}</div>
							<div className="st-col-prep">
								<p className="st-counts">
									<span className="nailed">
										{col.debrief.counts.nailed} nailed
									</span>
									<span className="shaky">
										{col.debrief.counts.shaky} shaky
									</span>
									<span className="blanked">
										{col.debrief.counts.blanked} blanked
									</span>
								</p>
								<a
									className="st-debrief-edit"
									href={`${debriefHref}?edit=${col.debrief.id}`}
								>
									Edit
								</a>
							</div>
						</li>
					),
				)}
				{interview !== null && !editing ? (
					<li className={upcoming ? "st-col now" : "st-col done"}>
						<span className="st-col-node" aria-hidden="true" />
						<h3>
							{interview.kind ? ROUND_LABEL[interview.kind] : "Interview"}
							{interview.kind === "recruiter_screen" ? "" : " round"}
						</h3>
						<div className="st-col-when">
							{whenText(interview.at)} · {relDays(interview.at, now)}
						</div>
						<div className="st-col-prep">
							{interview.covers ? (
								<p>
									<span className="st-muted">They said it covers: </span>
									{interview.covers}
								</p>
							) : (
								<p className="st-muted">What it covers is not recorded.</p>
							)}
							{interview.setBy !== "page" && interview.setBy !== "cli" && (
								<p className="st-faint st-small">set by the study update</p>
							)}
							<p className="st-col-actions">
								{upcoming ? (
									<a href={`#study/sheet/${app.submissionId}`}>
										Night-before sheet
									</a>
								) : (
									<a href={debriefHref}>What did they ask?</a>
								)}
								<button
									type="button"
									className="st-linkish"
									onClick={() => setEditing(true)}
								>
									Change
								</button>
							</p>
						</div>
					</li>
				) : (
					<li className="st-col next">
						<span className="st-col-node" aria-hidden="true" />
						<h3>
							{interview === null ? "No interview scheduled" : "Change round"}
						</h3>
						<div className="st-col-when">next round</div>
						<div className="st-col-prep">
							<InterviewForm
								submissionId={app.submissionId}
								interview={interview}
								onSaved={() => {
									setEditing(false);
									reload();
								}}
							/>
						</div>
					</li>
				)}
			</ol>
			<p className="st-war-actions">
				<a className="st-btn" href={debriefHref}>
					What did they ask?
				</a>
				{upcoming && (
					<a className="st-btn" href={`#study/sheet/${app.submissionId}`}>
						Night-before sheet
					</a>
				)}
			</p>
		</section>
	);
}

// Shared topics and the questions asked -----------------------------------

function Shared({ data }: { data: WarRoomData }) {
	const titleOf = (id: number) =>
		data.applications.find((a) => a.submissionId === id)?.title ??
		`application ${id}`;
	return (
		<section className="st-section">
			<div className="st-section-title">
				<h2>Shared across these roles</h2>
				<span className="st-muted">open roles that ask for it</span>
			</div>
			{data.shared.length === 0 ? (
				<div className="st-empty">
					No topic recorded for these roles yet. The study update reads their
					postings.
					{data.noPosting.length > 0 && (
						<>
							{" "}
							No stored posting:{" "}
							{data.noPosting.map((n, i) => (
								<span key={n.submissionId}>
									{i > 0 ? ", " : ""}
									<a href={`#submission/${n.submissionId}`}>{n.title}</a>
								</span>
							))}
							.
						</>
					)}
				</div>
			) : (
				<ul className="st-rank">
					{data.shared.map((t) => (
						<li key={t.slug}>
							<details>
								<summary>
									<span className="st-rank-name">
										{t.title}
										{t.asked && (
											<span className={`st-asked ${t.asked}`}>
												asked · {t.asked}
											</span>
										)}
									</span>
									<span className="st-dots" aria-hidden="true">
										{Array.from({ length: Math.min(t.of, 12) }, (_, k) => (
											<i
												// biome-ignore lint/suspicious/noArrayIndexKey: one dot per role
												key={k}
												className={k < t.count ? "on" : undefined}
											/>
										))}
									</span>
									<span className="st-rank-c st-num">
										{t.count} / {t.of}
									</span>
								</summary>
								<div className="st-rank-more">
									<p className="st-small">
										<a href={`#study/topic/${t.slug}`}>Open the topic</a>
										<span className="st-muted">
											{" "}
											· mastery {pct(t.mastery)}
										</span>
									</p>
									{t.quotes.map((q) => (
										<blockquote key={`${q.submissionId}:${q.quote}`}>
											“{q.quote}”<cite>{titleOf(q.submissionId)}</cite>
										</blockquote>
									))}
								</div>
							</details>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

function Asked({ data }: { data: WarRoomData }) {
	const titleOf = (slug: string) =>
		data.shared.find((t) => t.slug === slug)?.title ?? slug;
	const focus = data.focus ?? data.applications[0]?.submissionId;
	return (
		<section className="st-section">
			<div className="st-section-title">
				<h2>Asked in your interviews</h2>
				<span className="st-muted">from your debriefs</span>
			</div>
			{data.asked.length === 0 ? (
				<div className="st-empty">
					Nothing recorded yet. After an interview, record what they asked.{" "}
					{focus !== undefined && (
						<a href={`#study/debrief/${focus}`}>What did they ask?</a>
					)}
				</div>
			) : (
				<ul className="st-asked-list">
					{data.asked.map((q) => (
						<li key={q.questionId}>
							<p>{q.text}</p>
							<p className="st-asked-meta st-small">
								<span className={`st-outcome ${q.outcome}`}>
									{OUTCOME_LABEL[q.outcome]}
								</span>
								<span className="st-muted">
									{ROUND_LABEL[q.kind]} · {dayText(q.heldOn)}
								</span>
								{q.topic === null ? (
									<span className="st-faint">untagged</span>
								) : (
									<a className="st-tag" href={`#study/topic/${q.topic}`}>
										{titleOf(q.topic)}
									</a>
								)}
							</p>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

// Readiness ----------------------------------------------------------------

function Readiness({ data }: { data: WarRoomData }) {
	const titleOf = (slug: string) =>
		data.shared.find((t) => t.slug === slug)?.title ?? slug;
	return (
		<section className="st-section st-war-gap">
			<div className="st-section-title">
				<h2>Readiness per role</h2>
				<span className="st-muted">
					mean mastery of what each role asks for
				</span>
			</div>
			<ul className="st-ready-list">
				{data.applications.map((a) => {
					const value = a.readiness;
					return (
						<li key={a.submissionId}>
							<div className="st-role">
								<a href={`#submission/${a.submissionId}`}>{a.title}</a>
								<small>
									{a.weakest === null
										? "no topic recorded yet"
										: `weakest: ${titleOf(a.weakest)}`}
									{a.blankedTopics > 0
										? ` · ${plural(a.blankedTopics, "topic")} blanked in a debrief`
										: ""}
								</small>
							</div>
							<div
								className={
									value === null || value < 0.5 ? "st-bar warn" : "st-bar"
								}
								aria-hidden="true"
							>
								<i
									className="st-fill"
									style={{ width: `${Math.round((value ?? 0) * 100)}%` }}
								/>
							</div>
							<div className={value === null ? "st-pct none" : "st-pct"}>
								{value === null ? "Not started" : `${Math.round(value * 100)}%`}
							</div>
						</li>
					);
				})}
			</ul>
		</section>
	);
}

// Stories ------------------------------------------------------------------

function Stories({
	data,
	cvById,
}: {
	data: WarRoomData;
	cvById: Map<number, CvItem>;
}) {
	return (
		<section className="st-section st-war-gap">
			<div className="st-section-title">
				<h2>Your stories for the next round</h2>
				<span className="st-muted">
					{data.stories.some((s) => s.picked)
						? "picked for the round"
						: "the app's ranking: what the round covers, then what is not yet covered"}
				</span>
				<a className="st-title-link" href="#study/stories">
					Story bank
				</a>
			</div>
			{data.stories.length === 0 ? (
				<p className="st-empty">
					No reviewed story yet.{" "}
					<a href="#study/stories">Write one in the story bank.</a>
				</p>
			) : (
				<div className="st-story-grid">
					{data.stories.map(({ picked, story }) => (
						<StoryCard
							key={story.id}
							story={story}
							picked={picked}
							compact
							cvLabel={
								story.cvItemId === null
									? null
									: cvLabel(cvById.get(story.cvItemId))
							}
						/>
					))}
				</div>
			)}
		</section>
	);
}

// Brief and people ---------------------------------------------------------

function Brief({
	apps,
	agentsEnabled,
	substrate,
	focus,
}: {
	apps: Application[];
	agentsEnabled: boolean;
	substrate: boolean;
	focus: number;
}) {
	const briefs = apps.filter((a) => a.brief !== null);
	const [run, setRun] = useState<{ id: number; href: string } | string | null>(
		null,
	);
	async function write() {
		const inputs = [{ name: "submissionId", value: String(focus) }];
		try {
			if (substrate) {
				const chat = await client.agents.chats.create({
					agent: "company-brief",
					inputs,
				});
				setRun({ id: chat.id, href: `#agents/${chat.id}` });
			} else {
				const started = await client.agents.run({
					name: "company-brief",
					inputs,
				});
				setRun({ id: started.id, href: `#agentrun/${started.id}` });
			}
		} catch (e) {
			setRun(describeError(e));
		}
	}
	return (
		<section className="st-section">
			<div className="st-section-title">
				<h2>Company brief</h2>
			</div>
			{briefs.length === 0 ? (
				<div className="st-empty">
					<p>No brief yet.</p>
					<p className="st-war-brief-run">
						<button
							type="button"
							className="st-btn"
							disabled={!agentsEnabled || run !== null}
							onClick={() => void write()}
						>
							Write the brief
						</button>
						{!agentsEnabled && <span className="st-small">Agents are off</span>}
						{typeof run === "object" && run !== null && (
							<a className="st-small" href={run.href}>
								{substrate ? "Chat" : "Run"} {run.id} started
							</a>
						)}
						{typeof run === "string" && (
							<span className="st-error st-small">{run}</span>
						)}
					</p>
				</div>
			) : (
				briefs.map((a) => (
					<div key={a.submissionId} className="st-brief">
						<p className="st-faint st-small">
							Written by the company-brief agent, saved in the note of{" "}
							<a href={`#submission/${a.submissionId}`}>{a.title}</a>
						</p>
						<div className="st-brief-text">{a.brief?.text}</div>
					</div>
				))
			)}
		</section>
	);
}

function People({ data }: { data: WarRoomData }) {
	return (
		<section className="st-section">
			<div className="st-section-title">
				<h2>People</h2>
			</div>
			{data.people.length === 0 ? (
				<p className="st-empty">
					No people recorded.{" "}
					<a href={`#company/${data.company.id}`}>Add them on the company</a>
				</p>
			) : (
				<ul className="st-people">
					{data.people.map((p) => (
						<li key={p.id}>
							<p className="st-role">
								{p.name}
								{p.role && <small>{p.role}</small>}
							</p>
							<p className="st-small st-people-links">
								{p.email && <a href={`mailto:${p.email}`}>{p.email}</a>}
								{p.linkedinUrl && (
									// A plain link: the app never opens or fetches it.
									<ExternalLink href={p.linkedinUrl}>LinkedIn</ExternalLink>
								)}
							</p>
							{p.notes && <p className="st-small st-muted">{p.notes}</p>}
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

// What to study next ---------------------------------------------------------

function previewText(preview: WarRoomData["preview"]): string {
	const parts = [
		preview.cards > 0 ? plural(preview.cards, "card") : null,
		preview.checks > 0 ? plural(preview.checks, "check") : null,
		preview.handsOn > 0 ? plural(preview.handsOn, "hands-on exercise") : null,
		preview.drills > 0 ? plural(preview.drills, "drill") : null,
		preview.clips > 0 ? plural(preview.clips, "video") : null,
		preview.readings > 0 ? plural(preview.readings, "reading") : null,
		preview.stories > 0 ? plural(preview.stories, "story", "stories") : null,
		preview.probes > 0 ? plural(preview.probes, "probe") : null,
	].filter((p): p is string => p !== null);
	if (parts.length === 0) return "";
	const list =
		parts.length === 1
			? parts[0]
			: `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
	return `${list}, about ${Math.round(preview.minutes)} min`;
}

function StudyNext({ data, app }: { data: WarRoomData; app: Application }) {
	const preview = previewText(data.preview);
	// No kind on the interview means no round: the mock then sends "other".
	const [round, setRound] = useState<RoundKind | null>(
		app.interview?.kind ?? null,
	);
	function start(hash: string) {
		clearSession(localStorage);
		navigate(hash);
	}
	return (
		<section className="st-war-cta" aria-label="What to study next">
			<div className="st-section-title">
				<h2>What to study next</h2>
			</div>
			<p className="st-muted st-war-preview">
				{preview === ""
					? "Nothing to study for these roles yet."
					: `A 12-minute session for ${data.company.name}: ${preview}.`}
			</p>
			<div className="st-dock st-war-dock">
				<button
					type="button"
					className="st-btn primary"
					disabled={preview === ""}
					onClick={() =>
						start(
							hashOf("study/session", {
								minutes: 12,
								companyId: data.company.id,
							}),
						)
					}
				>
					Study for {data.company.name}, 12 minutes
				</button>
				<span className="st-war-mock">
					<button
						type="button"
						className="st-btn"
						onClick={() =>
							start(
								hashOf("study/session", {
									minutes: 20,
									companyId: data.company.id,
									submissionId: app.submissionId,
									preset: "mock",
									round: round ?? "other",
								}),
							)
						}
					>
						Mock interview, 20 minutes
					</button>
					<label>
						<span className="st-sr">Kind of round</span>
						<select
							value={round ?? ""}
							onChange={(e) =>
								setRound(
									e.target.value === "" ? null : (e.target.value as RoundKind),
								)
							}
						>
							<option value="">No round set</option>
							{ROUND_KINDS.map((k) => (
								<option key={k} value={k}>
									{ROUND_LABEL[k]}
								</option>
							))}
						</select>
					</label>
				</span>
			</div>
			<p className="st-faint st-small st-war-note">
				The mock is self-graded: you answer aloud, then tick what you said and
				grade it; nothing is scored by a model. Set for the {roundWords(round)}{" "}
				of {app.title}.
			</p>
		</section>
	);
}
