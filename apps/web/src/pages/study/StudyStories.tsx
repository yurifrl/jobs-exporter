// The story bank (`#study/stories`, ST6 section 5): the user's STAR stories with
// a competency filter, the editor, and Claude's drafts in their own section,
// "Drafts from Claude · not yours until you review them". A draft is never
// listed with their stories, never practised and never used until reviewed;
// editing one makes it theirs.

import {
	COMPETENCIES,
	type Competency,
	type CvItem,
	type StoryView,
} from "@exporter/contract";
import { type FormEvent, useCallback, useState } from "react";
import { client, describeError } from "../../client.ts";
import { LoadGate, useLoad } from "../../components/ui.tsx";
import {
	competencyLabel,
	type Practised,
	StoryCard,
	StoryItem,
} from "./practice.tsx";
import { cvLabel } from "./StudyCompany.tsx";
import "./study.css";

const LIMITS = {
	title: 120,
	situation: 800,
	task: 500,
	action: 1500,
	result: 800,
} as const;

export type StoryActions = {
	save: (
		input: Parameters<typeof client.profile.setStory>[0],
	) => Promise<unknown>;
	review: (id: number) => Promise<unknown>;
	remove: (id: number) => Promise<unknown>;
	practise: (storyId: number, p: Practised) => Promise<unknown>;
};

export function StudyStories() {
	const load = useCallback(() => client.profile.listStories({}), []);
	const loaded = useLoad(load);
	const loadCv = useCallback(() => client.cv.listItems({}), []);
	const cv = useLoad(loadCv);
	const { reload } = loaded;
	const after = <T,>(call: Promise<T>) =>
		call.then((value) => {
			reload({ quiet: true });
			return value;
		});
	const actions: StoryActions = {
		save: (input) => after(client.profile.setStory(input)),
		review: (id) => after(client.profile.reviewStory({ ids: [id] })),
		remove: (id) => after(client.profile.deleteStory({ id })),
		practise: (storyId, p) =>
			client.study.practice({
				storyId,
				outcome: p.outcome,
				covered: p.covered,
				durationMs: p.durationMs,
			}),
	};
	return (
		<div className="st-root">
			<div className="st-page st-bank">
				<p className="st-back">
					<a href="#study">← Study</a>
				</p>
				<LoadGate loaded={loaded} what="the story bank">
					{(data) => (
						<StoryBank
							stories={data.stories}
							cvItems={cv.data?.items ?? []}
							actions={actions}
						/>
					)}
				</LoadGate>
			</div>
		</div>
	);
}

/** The story bank drawn from `profile.listStories`; exported for the tests. */
export function StoryBank({
	stories,
	cvItems,
	actions,
}: {
	stories: StoryView[];
	cvItems: CvItem[];
	actions: StoryActions;
}) {
	const [filter, setFilter] = useState<Competency | null>(null);
	const [editing, setEditing] = useState<StoryView | "new" | null>(null);
	const [practising, setPractising] = useState<number | null>(null);
	const [lastSaved, setLastSaved] = useState<string | null>(null);
	const mine = stories.filter((s) => s.reviewed);
	const drafts = stories.filter((s) => !s.reviewed);
	const shown =
		filter === null
			? mine
			: mine.filter((s) => s.competencies.includes(filter));
	const cvById = new Map(cvItems.map((i) => [i.id, i]));
	const labelOf = (s: StoryView) =>
		s.cvItemId === null ? null : cvLabel(cvById.get(s.cvItemId));
	const used = new Set(mine.flatMap((s) => s.competencies));

	return (
		<>
			<header className="st-war-head">
				<div className="st-eyebrow">Study · story bank</div>
				<h1>Your stories</h1>
				<p>
					STAR stories in your own words, for behavioural rounds. Practise one
					by telling it in two minutes, then ticking what you said.
				</p>
				<p className="st-bank-actions">
					<button
						type="button"
						className="st-btn primary"
						onClick={() => setEditing("new")}
					>
						Write a story
					</button>
					{drafts.length > 0 && (
						<button
							type="button"
							className="st-linkish st-small"
							onClick={() =>
								document.getElementById("st-drafts")?.scrollIntoView()
							}
						>
							{drafts.length === 1
								? "1 draft from Claude waits for review"
								: `${drafts.length} drafts from Claude wait for review`}
						</button>
					)}
				</p>
			</header>

			{editing !== null && (
				<StoryEditor
					// A new key resets the form, so it never keeps another story's text.
					key={editing === "new" ? "new" : editing.id}
					story={editing === "new" ? null : editing}
					cvItems={cvItems}
					save={actions.save}
					onClose={() => setEditing(null)}
				/>
			)}

			<section className="st-section st-war-gap" aria-label="Your stories">
				<div className="st-section-title">
					<h2>Yours</h2>
					<span className="st-muted">
						{mine.length === 1 ? "1 story" : `${mine.length} stories`}
					</span>
				</div>
				{mine.length > 0 && (
					<fieldset className="st-chips">
						<legend className="st-sr">Filter by competency</legend>
						<button
							type="button"
							aria-pressed={filter === null}
							onClick={() => setFilter(null)}
						>
							All
						</button>
						{COMPETENCIES.map((c) => (
							<button
								key={c}
								type="button"
								aria-pressed={filter === c}
								className={used.has(c) ? undefined : "unused"}
								onClick={() => setFilter(filter === c ? null : c)}
							>
								{competencyLabel(c)}
							</button>
						))}
					</fieldset>
				)}
				{lastSaved !== null && (
					<p className="st-small st-muted" role="status">
						{lastSaved}
					</p>
				)}
				{mine.length === 0 ? (
					<p className="st-empty">
						No reviewed story yet. Write one, or review a draft below.
					</p>
				) : shown.length === 0 ? (
					<p className="st-empty">
						No story shows {filter === null ? "" : competencyLabel(filter)} yet.
					</p>
				) : (
					<div className="st-story-grid">
						{shown.map((story) =>
							practising === story.id ? (
								<div key={story.id} className="st-bank-practice">
									<StoryItem
										mode="page"
										story={story}
										picked={false}
										last={null}
										why={[]}
										submit={(p) => actions.practise(story.id, p).then(() => {})}
										onDone={(p) => {
											setPractising(null);
											setLastSaved(
												`Practice saved: “${story.title}”, ${p.outcome}.`,
											);
										}}
									/>
									<button
										type="button"
										className="st-btn ghost"
										onClick={() => setPractising(null)}
									>
										Stop
									</button>
								</div>
							) : (
								<StoryCard
									key={story.id}
									story={story}
									cvLabel={labelOf(story)}
								>
									<p className="st-story-actions">
										<button
											type="button"
											className="st-btn small"
											onClick={() => setPractising(story.id)}
										>
											Practise
										</button>
										<button
											type="button"
											className="st-btn small ghost"
											onClick={() => setEditing(story)}
										>
											Edit
										</button>
										<DeleteButton
											title={story.title}
											remove={() => actions.remove(story.id)}
										/>
									</p>
								</StoryCard>
							),
						)}
					</div>
				)}
			</section>

			<section
				id="st-drafts"
				className="st-section st-war-gap st-drafts"
				aria-label="Drafts from Claude"
			>
				<div className="st-section-title">
					<h2>Drafts from Claude · not yours until you review them</h2>
				</div>
				{drafts.length === 0 ? (
					<p className="st-empty">No draft waiting.</p>
				) : (
					<div className="st-story-grid">
						{drafts.map((story) => (
							<StoryCard key={story.id} story={story} cvLabel={labelOf(story)}>
								<p className="st-draft-note st-small">
									Draft. Where the words came from:{" "}
									{story.originNote ?? "not said"}
								</p>
								<p className="st-story-actions">
									<ReviewButton review={() => actions.review(story.id)} />
									<button
										type="button"
										className="st-btn small ghost"
										onClick={() => setEditing(story)}
									>
										Edit (makes it yours)
									</button>
									<DeleteButton
										title={story.title}
										remove={() => actions.remove(story.id)}
									/>
								</p>
							</StoryCard>
						))}
					</div>
				)}
			</section>
		</>
	);
}

function ReviewButton({ review }: { review: () => Promise<unknown> }) {
	const [state, setState] = useState<"idle" | "busy" | string>("idle");
	return (
		<>
			<button
				type="button"
				className="st-btn small primary"
				disabled={state === "busy"}
				onClick={() => {
					setState("busy");
					review().then(
						() => setState("idle"),
						(e: unknown) => setState(describeError(e)),
					);
				}}
			>
				I've read it: it's mine
			</button>
			{state !== "idle" && state !== "busy" && (
				<span className="st-error st-small">{state}</span>
			)}
		</>
	);
}

function DeleteButton({
	title,
	remove,
}: {
	title: string;
	remove: () => Promise<unknown>;
}) {
	const [error, setError] = useState<string | null>(null);
	return (
		<>
			<button
				type="button"
				className="st-btn small ghost"
				onClick={() => {
					if (
						!window.confirm(
							`Delete the story "${title}"? Its practice goes with it.`,
						)
					)
						return;
					remove().catch((e: unknown) => setError(describeError(e)));
				}}
			>
				Delete
			</button>
			{error !== null && <span className="st-error st-small">{error}</span>}
		</>
	);
}

function StoryEditor({
	story,
	cvItems,
	save,
	onClose,
}: {
	story: StoryView | null;
	cvItems: CvItem[];
	save: StoryActions["save"];
	onClose: () => void;
}) {
	const [fields, setFields] = useState({
		title: story?.title ?? "",
		situation: story?.situation ?? "",
		task: story?.task ?? "",
		action: story?.action ?? "",
		result: story?.result ?? "",
	});
	const [competencies, setCompetencies] = useState<Competency[]>(
		story?.competencies ?? [],
	);
	const [cvItemId, setCvItemId] = useState<number | null>(
		story?.cvItemId ?? null,
	);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const usable = cvItems.filter((i) =>
		["experience", "project", "bullet", "highlight"].includes(i.kind),
	);
	const missing = (Object.keys(LIMITS) as (keyof typeof LIMITS)[]).filter(
		(k) => fields[k].trim() === "",
	);

	function toggle(c: Competency) {
		setCompetencies((list) =>
			list.includes(c)
				? list.filter((x) => x !== c)
				: list.length >= 4
					? list
					: [...list, c],
		);
	}

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (missing.length > 0 || competencies.length === 0) {
			setError(
				`${[
					missing.length > 0 ? `Fill in: ${missing.join(", ")}` : null,
					competencies.length === 0 ? "Pick at least one competency" : null,
				]
					.filter(Boolean)
					.join(". ")}.`,
			);
			return;
		}
		setBusy(true);
		setError(null);
		try {
			await save({
				...(story === null ? {} : { id: story.id }),
				title: fields.title.trim(),
				situation: fields.situation.trim(),
				task: fields.task.trim(),
				action: fields.action.trim(),
				result: fields.result.trim(),
				competencies,
				cvItemId,
			});
			onClose();
		} catch (e) {
			setError(describeError(e));
			setBusy(false);
		}
	}

	return (
		<form
			className="st-section st-editor-form st-war-gap"
			onSubmit={submit}
			noValidate
		>
			<div className="st-section-title">
				<h2>{story === null ? "A new story" : `Edit “${story.title}”`}</h2>
				{story !== null && !story.reviewed && (
					<span className="st-muted">Saving makes this draft yours.</span>
				)}
			</div>
			{(Object.keys(LIMITS) as (keyof typeof LIMITS)[]).map((key) => (
				<div key={key} className="st-field">
					<label htmlFor={`st-story-${key}`}>
						{key[0]?.toUpperCase()}
						{key.slice(1)}
						<span className="st-faint st-num">
							{" "}
							{fields[key].length} / {LIMITS[key]}
						</span>
					</label>
					{key === "title" ? (
						<input
							id={`st-story-${key}`}
							value={fields[key]}
							maxLength={LIMITS[key]}
							onChange={(e) => setFields({ ...fields, [key]: e.target.value })}
						/>
					) : (
						<textarea
							id={`st-story-${key}`}
							rows={key === "action" ? 4 : 2}
							value={fields[key]}
							maxLength={LIMITS[key]}
							onChange={(e) => setFields({ ...fields, [key]: e.target.value })}
						/>
					)}
				</div>
			))}
			<fieldset className="st-field">
				<legend>What it shows (1 to 4)</legend>
				<div className="st-chips">
					{COMPETENCIES.map((c) => (
						<button
							key={c}
							type="button"
							aria-pressed={competencies.includes(c)}
							onClick={() => toggle(c)}
						>
							{competencyLabel(c)}
						</button>
					))}
				</div>
			</fieldset>
			<label className="st-field">
				<span>The CV item it stands on (optional)</span>
				<select
					value={cvItemId ?? ""}
					onChange={(e) =>
						setCvItemId(e.target.value === "" ? null : Number(e.target.value))
					}
				>
					<option value="">None</option>
					{usable.map((i) => (
						<option key={i.id} value={i.id}>
							{(cvLabel(i) ?? i.slug).slice(0, 90)}
						</option>
					))}
				</select>
			</label>
			{error !== null && (
				<p className="st-error" role="alert">
					{error}
				</p>
			)}
			<div className="st-actions">
				<button type="submit" className="st-btn primary" disabled={busy}>
					{busy ? "Saving…" : "Save story"}
				</button>
				<button type="button" className="st-btn ghost" onClick={onClose}>
					Cancel
				</button>
			</div>
		</form>
	);
}
