import type {
	CvBefore,
	CvChange,
	CvItem,
	CvKind,
	CvVersion,
} from "@exporter/contract";
import { diffWords } from "diff";
import {
	createContext,
	type ElementType,
	Fragment,
	type KeyboardEvent,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";

// What the sheet draws --------------------------------------------------------

export type Field = "title" | "text" | "link" | "period" | "weight";
export type FieldPatch = Partial<
	Record<Field | "note", string | number | null>
>;

/** One entry of the CV as the sheet draws it: of a revision, or of the pool. */
export type SheetEntry = {
	/** Stable across revisions and reloads: `k<entryKey>`, or `p<pool id>`. */
	id: string;
	/** The number in its own table: the revision item, or the pool item. */
	ref: number;
	/** The pool item behind it; null for an entry that exists only in a version. */
	poolId: number | null;
	slug: string;
	kind: CvKind;
	/** The `id` of the parent entry on the sheet. */
	parentId: string | null;
	parentSlug: string | null;
	position: number;
	title: string | null;
	text: string | null;
	link: string | null;
	period: string | null;
	weight: number | null;
	/** A pool entry the version does not have, shown in its place. */
	outside: boolean;
	archived: boolean;
	overridden: Field[];
	baseChanged: boolean;
	/** The pool's text under the entry's edits. */
	base: Record<Field, string | number | null> | null;
	pending: boolean;
	/** Claude proposes to remove it. */
	removed: boolean;
	change: CvChange | null;
	before: CvBefore | null;
	reason: string | null;
	usedIn: number;
	note: string | null;
	/** A pool entry whose text Claude wrote and Yuri has not read: marked on the sheet. */
	claudeMark: boolean;
	/** A version entry whose pool item has text Claude wrote, not read yet. */
	poolByClaude: boolean;
};

/** Ids made by the app, `skill-12`: shown in grey until Yuri names them. */
export const isPlaceholderId = (slug: string) =>
	/^(header|summary|highlight|skill|experience|project|bullet)-\d+$/.test(slug);

/** The entries of a revision (with the pool's other entries when asked for). */
export function entriesOfVersion(
	version: Pick<CvVersion, "items" | "pool">,
	notes: ReadonlyMap<number, string | null>,
): SheetEntry[] {
	const byRevisionId = new Map<number, string>();
	const slugOfRevisionId = new Map<number, string>();
	for (const item of version.items) {
		byRevisionId.set(item.id, `k${item.entryKey}`);
		slugOfRevisionId.set(item.id, item.slug);
	}
	const entryOfPoolId = new Map<number, string>();
	for (const item of version.items) {
		if (item.itemId !== null)
			entryOfPoolId.set(item.itemId, `k${item.entryKey}`);
	}
	const inside: SheetEntry[] = version.items.map((item) => ({
		id: `k${item.entryKey}`,
		ref: item.id,
		poolId: item.itemId,
		slug: item.slug,
		kind: item.kind,
		parentId:
			item.parentId === null ? null : (byRevisionId.get(item.parentId) ?? null),
		parentSlug:
			item.parentId === null
				? null
				: (slugOfRevisionId.get(item.parentId) ?? null),
		position: item.position,
		title: item.title,
		text: item.text,
		link: item.link,
		period: item.period,
		weight: item.weight,
		outside: false,
		archived: item.archived,
		overridden: item.overridden,
		baseChanged: item.baseChanged,
		base: item.base,
		pending: item.review === "pending",
		removed: item.removed,
		change: item.change,
		before: item.before,
		reason: item.reason,
		usedIn: item.usedIn,
		note: item.itemId === null ? null : (notes.get(item.itemId) ?? null),
		claudeMark: false,
		poolByClaude: item.poolContentBy === "claude",
	}));
	const outside: SheetEntry[] = (version.pool ?? []).map((entry) => ({
		id: `p${entry.id}`,
		ref: entry.id,
		poolId: entry.id,
		slug: entry.slug,
		kind: entry.kind,
		parentId:
			entry.parent === null
				? null
				: (entryOfPoolId.get(entry.parent.id) ?? `p${entry.parent.id}`),
		parentSlug: entry.parent?.slug ?? null,
		position: entry.position,
		title: entry.title,
		text: entry.text,
		link: entry.link,
		period: entry.period,
		weight: entry.weight,
		outside: true,
		archived: entry.archived,
		overridden: [],
		baseChanged: false,
		base: null,
		pending: false,
		removed: false,
		change: null,
		before: null,
		reason: null,
		usedIn: entry.usedIn,
		note: notes.get(entry.id) ?? null,
		claudeMark: entry.contentBy === "claude",
		poolByClaude: false,
	}));
	return [...inside, ...outside];
}

/** The pool as entries. */
export function entriesOfPool(items: readonly CvItem[]): SheetEntry[] {
	const slugOf = new Map(items.map((item) => [item.id, item.slug]));
	return items.map((item) => ({
		id: `p${item.id}`,
		ref: item.id,
		poolId: item.id,
		slug: item.slug,
		kind: item.kind,
		parentId: item.parentId === null ? null : `p${item.parentId}`,
		parentSlug:
			item.parentId === null ? null : (slugOf.get(item.parentId) ?? null),
		position: item.position,
		title: item.title,
		text: item.text,
		link: item.link,
		period: item.period,
		weight: item.weight,
		outside: false,
		archived: item.archived,
		overridden: [],
		baseChanged: false,
		base: null,
		pending: false,
		removed: false,
		change: null,
		before: null,
		reason: null,
		usedIn: item.usedIn,
		note: item.note,
		claudeMark: item.contentBy === "claude",
		poolByClaude: false,
	}));
}

/** Hover opens a card after this long; a click or focus opens it at once. */
const HOVER_OPEN_MS = 300;
/** The card stays this long after the pointer leaves, to cross the gap to it. */
const HOVER_CLOSE_MS = 450;

// The sheet's own state, shared by its parts --------------------------------

type SheetContext = {
	openId: string | null;
	editingId: string | null;
	flashId: string | null;
	setEditing: (id: string | null) => void;
	hover: (id: string) => void;
	leave: (id: string) => void;
	focusIn: (id: string) => void;
	focusOut: (id: string) => void;
	closeCard: () => void;
	register: (id: string, el: HTMLElement | null) => void;
	readOnly: boolean;
	sections: CvSheetProps["onSections"];
	save: (entry: SheetEntry, patch: FieldPatch) => Promise<string | null>;
	card: (entry: SheetEntry, close: () => void) => ReactNode;
};

const Sheet = createContext<SheetContext | null>(null);

function useSheet(): SheetContext {
	const context = useContext(Sheet);
	if (context === null) throw new Error("outside a CvSheet");
	return context;
}

const cx = (...names: (string | false | null | undefined)[]) =>
	names.filter(Boolean).join(" ");

// The CV page ---------------------------------------------------------------

export type SectionPatch = {
	skillsTitle?: string;
	experienceTitle?: string;
	projectsTitle?: string;
	skillsMinWeight?: number;
};

export type CvSheetProps = {
	entries: readonly SheetEntry[];
	skillsTitle: string;
	experienceTitle: string;
	projectsTitle: string;
	/** Lighter skills are not on the CV; the sheet fades them. */
	skillsMinWeight: number;
	hideArchived: boolean;
	/** Saves one entry's fields in place; resolves to a sentence when it fails. */
	onSave: (entry: SheetEntry, patch: FieldPatch) => Promise<string | null>;
	/** The hover card's content; the sheet places it. */
	renderCard: (entry: SheetEntry, close: () => void) => ReactNode;
	/** For the pool page: what goes under a section or an entry's bullets. */
	addSlot?: (kind: CvKind, parent: SheetEntry | null) => ReactNode;
	/** A comparison or an old revision: nothing can be edited. */
	readOnly?: boolean;
	/**
	 * Saves the section titles and the skills cut-off (a version page only);
	 * resolves to a sentence when it fails.
	 */
	onSections?: (patch: SectionPatch) => Promise<string | null>;
	/** The entry to scroll to and flash; `n` makes the same entry flash again. */
	flash?: { id: string; n: number } | null;
	/** Opens this entry's card as soon as the sheet is drawn (a screenshot aid). */
	pinSlug?: string | null;
};

const ICONS = {
	location:
		"M12 2a7 7 0 0 0-7 7c0 5.25 7 13 7 13s7-7.75 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z",
	email:
		"M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 4-8 5-8-5V6l8 5 8-5v2z",
	linkedin:
		"M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zM8.3 18.3H5.7V9.8h2.6v8.5zM7 8.6a1.5 1.5 0 1 1 0-3.1 1.5 1.5 0 0 1 0 3.1zm11.3 9.7h-2.6v-4.1c0-1 0-2.3-1.4-2.3s-1.6 1.1-1.6 2.2v4.2h-2.6V9.8h2.5v1.2a2.8 2.8 0 0 1 2.5-1.4c2.7 0 3.2 1.8 3.2 4.1v4.6z",
	github:
		"M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.1-1.46-1.1-1.46-.9-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.9 1.52 2.34 1.08 2.91.83.09-.65.35-1.08.63-1.33-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.64 0 0 .84-.27 2.75 1.02a9.56 9.56 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.37.2 2.39.1 2.64.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0 0 12 2z",
} as const;

/** "Role - Company" as the role and the company. */
function splitTitle(title: string): { role: string; company: string | null } {
	const at = title.indexOf(" - ");
	return at < 0
		? { role: title, company: null }
		: { role: title.slice(0, at), company: title.slice(at + 3) };
}

const showPeriod = (period: string) => period.replace(" to ", " – ");

const byPosition = (a: SheetEntry, b: SheetEntry) => a.position - b.position;

/**
 * The CV drawn as a page: the same sections and styles as the site's
 * template, with every entry hoverable and editable in place, and the review
 * marks of a pending or compared entry.
 */
export function CvSheet(props: CvSheetProps) {
	const { entries, hideArchived, flash, pinSlug } = props;
	const [openId, setOpenId] = useState<string | null>(null);
	const [editingId, setEditingId] = useState<string | null>(null);
	const [flashId, setFlashId] = useState<string | null>(null);
	const elements = useRef(new Map<string, HTMLElement>());
	const timer = useRef<number | undefined>(undefined);

	useEffect(() => () => window.clearTimeout(timer.current), []);

	const hover = useCallback((id: string) => {
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => setOpenId(id), HOVER_OPEN_MS);
	}, []);
	const leave = useCallback((id: string) => {
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => {
			const el = elements.current.get(id);
			// The card is inside the entry, so `:hover` covers both.
			if (el?.matches(":hover") || el?.contains(document.activeElement)) return;
			setOpenId((current) => (current === id ? null : current));
		}, HOVER_CLOSE_MS);
	}, []);
	const focusIn = useCallback((id: string) => {
		window.clearTimeout(timer.current);
		setOpenId(id);
	}, []);
	const focusOut = useCallback((id: string) => {
		window.setTimeout(() => {
			const el = elements.current.get(id);
			if (el?.matches(":hover") || el?.contains(document.activeElement)) return;
			setOpenId((current) => (current === id ? null : current));
		}, 0);
	}, []);
	const closeCard = useCallback(() => {
		window.clearTimeout(timer.current);
		setOpenId(null);
	}, []);
	const register = useCallback((id: string, el: HTMLElement | null) => {
		if (el === null) elements.current.delete(id);
		else elements.current.set(id, el);
	}, []);
	const setEditing = useCallback((id: string | null) => {
		setEditingId(id);
		if (id !== null) setOpenId(null);
	}, []);

	// Scroll to an entry and flash it.
	useEffect(() => {
		if (flash === null || flash === undefined) return;
		const el = elements.current.get(flash.id);
		if (el === undefined) return;
		el.scrollIntoView({ block: "center", behavior: "smooth" });
		setFlashId(null);
		const start = window.setTimeout(() => setFlashId(flash.id), 30);
		const stop = window.setTimeout(() => setFlashId(null), 1800);
		return () => {
			window.clearTimeout(start);
			window.clearTimeout(stop);
		};
	}, [flash]);

	// Pinned card for a screenshot: `&demo=<slug>` in the address.
	useEffect(() => {
		if (pinSlug === null || pinSlug === undefined) return;
		const entry = entries.find((candidate) => candidate.slug === pinSlug);
		if (entry === undefined) return;
		const found = window.setTimeout(() => {
			elements.current.get(entry.id)?.scrollIntoView({ block: "nearest" });
			setOpenId(entry.id);
		}, 100);
		return () => window.clearTimeout(found);
	}, [pinSlug, entries]);

	// A card of an entry that is gone closes.
	useEffect(() => {
		if (openId !== null && !entries.some((entry) => entry.id === openId)) {
			setOpenId(null);
		}
	}, [entries, openId]);

	const context = useMemo<SheetContext>(
		() => ({
			openId,
			editingId,
			flashId,
			setEditing,
			hover,
			leave,
			focusIn,
			focusOut,
			closeCard,
			register,
			readOnly: props.readOnly === true,
			sections: props.onSections,
			save: props.onSave,
			card: props.renderCard,
		}),
		[
			openId,
			editingId,
			flashId,
			setEditing,
			hover,
			leave,
			focusIn,
			focusOut,
			closeCard,
			register,
			props.readOnly,
			props.onSections,
			props.onSave,
			props.renderCard,
		],
	);

	const shown = useMemo(() => {
		const visible = hideArchived
			? entries.filter((entry) => !entry.archived)
			: entries;
		// An entry whose parent is hidden is hidden with it.
		const ids = new Set(visible.map((entry) => entry.id));
		return visible.filter(
			(entry) => entry.parentId === null || ids.has(entry.parentId),
		);
	}, [entries, hideArchived]);

	const of = (kind: CvKind) =>
		shown.filter((entry) => entry.kind === kind).sort(byPosition);
	const bulletsOf = (parent: SheetEntry) =>
		shown.filter((entry) => entry.parentId === parent.id).sort(byPosition);
	const headerLine = (line: string) =>
		of("header").filter((entry) => entry.title === line);

	const { addSlot } = props;
	const summaries = of("summary");
	const experiences = of("experience");
	const projects = of("project");
	const highlights = of("highlight");
	const languages = headerLine("languages");

	return (
		<Sheet.Provider value={context}>
			<div className="cvs">
				<div className="cv">
					<header className="cv-header">
						{headerLine("name").map((entry) => (
							<Ent key={entry.id} entry={entry} as="h1" className="name">
								<Editable entry={entry} field="text" />
							</Ent>
						))}
						{headerLine("role").map((entry) => (
							<Ent key={entry.id} entry={entry} as="p" className="role">
								<Editable entry={entry} field="text" />
							</Ent>
						))}
						<ul className="contact">
							{(["location", "email", "linkedin", "github"] as const).flatMap(
								(line) =>
									headerLine(line).map((entry) => (
										<li key={entry.id}>
											<svg viewBox="0 0 24 24" aria-hidden="true">
												<path d={ICONS[line]} />
											</svg>
											<Ent entry={entry} as="span">
												<Editable
													entry={entry}
													field="text"
													display={
														line === "linkedin" || line === "github"
															? (entry.text ?? "")
																	.replaceAll("https://", "")
																	.replaceAll("www.", "")
															: undefined
													}
												/>
											</Ent>
										</li>
									)),
							)}
						</ul>
						{addSlot?.("header", null)}
					</header>

					{(summaries.length > 0 || addSlot) && (
						<section className="cv-section">
							<h2 className="section-title">Summary</h2>
							{summaries.map((entry) => (
								<Ent key={entry.id} entry={entry} as="p">
									<Editable entry={entry} field="text" multiline />
								</Ent>
							))}
							{addSlot?.("summary", null)}
						</section>
					)}

					<Skills
						entries={of("skill")}
						title={props.skillsTitle}
						minWeight={props.skillsMinWeight}
						addSlot={addSlot}
					/>

					{languages.length > 0 && (
						<section className="cv-section">
							<h2 className="section-title">Languages</h2>
							{languages.map((entry) => (
								<Ent key={entry.id} entry={entry} as="p">
									<Editable entry={entry} field="text" />
								</Ent>
							))}
						</section>
					)}

					{(experiences.length > 0 || addSlot) && (
						<section className="cv-section">
							<SectionTitle
								value={props.experienceTitle}
								field="experienceTitle"
							/>
							{experiences.map((entry) => (
								<article key={entry.id} className="entry">
									<Ent entry={entry} as="div" className="head-ent">
										<ExperienceHead entry={entry} />
									</Ent>
									<ul className="bullets">
										{bulletsOf(entry).map((bullet) => (
											<Ent key={bullet.id} entry={bullet} as="li">
												<Editable entry={bullet} field="text" multiline />
											</Ent>
										))}
									</ul>
									{addSlot?.("bullet", entry)}
								</article>
							))}
							{addSlot?.("experience", null)}
						</section>
					)}

					{(projects.length > 0 || addSlot) && (
						<section className="cv-section">
							<SectionTitle value={props.projectsTitle} field="projectsTitle" />
							{projects.map((entry) => (
								<article key={entry.id} className="entry">
									<Ent entry={entry} as="div" className="head-ent">
										<ProjectHead entry={entry} />
									</Ent>
									<ul className="bullets">
										{bulletsOf(entry).map((bullet) => (
											<Ent key={bullet.id} entry={bullet} as="li">
												<Editable entry={bullet} field="text" multiline />
											</Ent>
										))}
									</ul>
									{addSlot?.("bullet", entry)}
								</article>
							))}
							{addSlot?.("project", null)}
						</section>
					)}

					{(highlights.length > 0 || addSlot) && (
						<section className="cv-section">
							<h2 className="section-title">Highlights</h2>
							{highlights.map((entry) => (
								<Ent key={entry.id} entry={entry} as="p">
									<b>
										<Editable entry={entry} field="title" />
									</b>{" "}
									<Editable entry={entry} field="text" multiline />
								</Ent>
							))}
							{addSlot?.("highlight", null)}
						</section>
					)}
				</div>
			</div>
		</Sheet.Provider>
	);
}

// Skills: one paragraph, heaviest first, with a boxed mark for a moved one ----

function Skills({
	entries,
	title,
	minWeight,
	addSlot,
}: {
	entries: SheetEntry[];
	title: string;
	minWeight: number;
	addSlot: CvSheetProps["addSlot"];
}) {
	if (entries.length === 0 && !addSlot) return null;
	// Heaviest first, equal weights in their order, as the CV renders them.
	const order = (list: SheetEntry[], weightOf: (e: SheetEntry) => number) =>
		list
			.map((entry, index) => ({ entry, index }))
			.sort(
				(a, b) =>
					weightOf(b.entry) - weightOf(a.entry) ||
					a.entry.position - b.entry.position ||
					a.index - b.index,
			)
			.map(({ entry }) => entry);
	const now = order(entries, (entry) => entry.weight ?? 0);
	const listed = now.filter((entry) => (entry.weight ?? 0) >= minWeight);
	const light = now.filter((entry) => (entry.weight ?? 0) < minWeight);

	// Where the moved ones were: the order of the entries the base had.
	const existed = (entry: SheetEntry) =>
		!entry.outside && entry.change !== "added";
	const wasSorted = [...entries.filter(existed)]
		.map((entry, index) => ({ entry, index }))
		.sort((a, b) => {
			const wa = a.entry.before?.weight ?? a.entry.weight ?? 0;
			const wb = b.entry.before?.weight ?? b.entry.weight ?? 0;
			const pa = a.entry.before?.position ?? a.entry.position;
			const pb = b.entry.before?.position ?? b.entry.position;
			return wb - wa || pa - pb || a.index - b.index;
		})
		.map(({ entry }) => entry);
	const ghostsAfter = new Map<string, SheetEntry[]>();
	const ghostAtStart: SheetEntry[] = [];
	for (const entry of listed) {
		if (entry.change !== "moved") continue;
		const at = wasSorted.indexOf(entry);
		const previous = at > 0 ? wasSorted[at - 1] : undefined;
		if (previous === undefined || !listed.includes(previous)) {
			ghostAtStart.push(entry);
		} else {
			ghostsAfter.set(previous.id, [
				...(ghostsAfter.get(previous.id) ?? []),
				entry,
			]);
		}
	}
	const nowOrder = listed.filter(existed);
	const movedLabel = (entry: SheetEntry) => {
		const from = wasSorted.indexOf(entry) + 1;
		const to = nowOrder.indexOf(entry) + 1;
		return `${to < from ? "↑" : "↓"} from ${ordinal(from)}`;
	};

	const parts: ReactNode[] = [];
	const push = (node: ReactNode, key: string) => {
		parts.push(
			<Fragment key={key}>
				{parts.length > 0 ? ", " : ""}
				{node}
			</Fragment>,
		);
	};
	const pushGhosts = (ghosts: SheetEntry[]) => {
		for (const ghost of ghosts) {
			push(
				<span className="ghost" title="Where it was">
					{ghost.title}
				</span>,
				`ghost-${ghost.id}`,
			);
		}
	};
	pushGhosts(ghostAtStart);
	for (const entry of listed) {
		push(
			<Ent entry={entry} as="span">
				<Editable entry={entry} field="title" />
				{entry.change === "moved" && (
					<span className="mv"> {movedLabel(entry)}</span>
				)}
			</Ent>,
			entry.id,
		);
		pushGhosts(ghostsAfter.get(entry.id) ?? []);
	}
	for (const entry of light) {
		push(
			<Ent entry={entry} as="span" className="light">
				<Editable entry={entry} field="title" />
			</Ent>,
			entry.id,
		);
	}

	return (
		<section className="cv-section">
			<SectionTitle value={title} field="skillsTitle" />
			<p>{parts}</p>
			<SkillsCutoff minWeight={minWeight} fadedCount={light.length} />
			{addSlot?.("skill", null)}
		</section>
	);
}

/** The note under the skills: how many are cut, and for Yuri a control for the cut-off. */
function SkillsCutoff({
	minWeight,
	fadedCount,
}: {
	minWeight: number;
	fadedCount: number;
}) {
	const sheet = useSheet();
	const [error, setError] = useState<string | null>(null);
	const editable = sheet.sections !== undefined && !sheet.readOnly;
	if (!editable && fadedCount === 0) return null;
	return (
		<p className="cvs-note">
			{editable ? (
				<>
					Skills lighter than{" "}
					<select
						aria-label="Lightest skill weight on the CV"
						value={minWeight}
						onChange={(event) => {
							setError(null);
							void sheet
								.sections?.({ skillsMinWeight: Number(event.target.value) })
								.then((refusal) => setError(refusal));
						}}
					>
						{Array.from({ length: 10 }, (_, index) => index + 1).map((n) => (
							<option key={n} value={n}>
								{n}
							</option>
						))}
					</select>{" "}
					are left out of the CV
					{fadedCount > 0 && ` (${fadedCount} faded below)`}.
				</>
			) : (
				`Faded skills are lighter than the minimum weight of ${minWeight} and are not on the CV.`
			)}
			{error !== null && <span className="ed-error">{error}</span>}
		</p>
	);
}

function ordinal(n: number): string {
	const rest = n % 100;
	if (rest >= 11 && rest <= 13) return `${n}th`;
	return `${n}${["th", "st", "nd", "rd"][n % 10 > 3 ? 0 : n % 10] ?? "th"}`;
}

// Experience and project heads ----------------------------------------------

function ExperienceHead({ entry }: { entry: SheetEntry }) {
	const { role, company } = splitTitle(entry.title ?? "");
	const titleChanged =
		entry.before !== null && entry.before.title !== entry.title;
	return (
		<>
			<div className="entry-head">
				<h3 className="entry-title">
					<Editable
						entry={entry}
						field="title"
						display={
							titleChanged ? <Marked entry={entry} field="title" /> : role
						}
						placeholder="Role - Company"
					/>
				</h3>
				{entry.period !== null && (
					<span className="entry-meta">
						<Editable
							entry={entry}
							field="period"
							display={<Marked entry={entry} field="period" />}
						/>
					</span>
				)}
			</div>
			{company !== null && !titleChanged && (
				<p className="entry-sub">
					<Editable entry={entry} field="title" display={company} />
				</p>
			)}
			{entry.text !== null && (
				<p className="entry-context">
					<Editable
						entry={entry}
						field="text"
						multiline
						display={<Marked entry={entry} field="text" />}
					/>
				</p>
			)}
			<Tag entry={entry} />
		</>
	);
}

function ProjectHead({ entry }: { entry: SheetEntry }) {
	return (
		<>
			<div className="entry-head">
				<h3 className="entry-title">
					<Editable
						entry={entry}
						field="title"
						display={<Marked entry={entry} field="title" />}
						placeholder="Name"
					/>
				</h3>
				{entry.link !== null && (
					<span className="entry-meta">
						<Editable
							entry={entry}
							field="link"
							display={(entry.link ?? "").replaceAll("https://", "")}
							placeholder="Link"
						/>
					</span>
				)}
			</div>
			{entry.text !== null && (
				<p>
					<Editable
						entry={entry}
						field="text"
						multiline
						display={<Marked entry={entry} field="text" />}
					/>
				</p>
			)}
			<Tag entry={entry} />
		</>
	);
}

/** The "archived" tag after an entry that is archived in the pool. */
function Tag({ entry }: { entry: SheetEntry }) {
	return entry.archived ? <span className="ent-tag">archived</span> : null;
}

// One entry: hover, focus, marks ---------------------------------------------

function Ent({
	entry,
	as = "p",
	className,
	children,
}: {
	entry: SheetEntry;
	as?: "p" | "span" | "li" | "div" | "h1";
	className?: string;
	children: ReactNode;
}) {
	const sheet = useSheet();
	const Element: ElementType = as;
	const hot = sheet.openId === entry.id;
	const editing = sheet.editingId === entry.id;
	const change = entry.change;
	return (
		<Element
			ref={(el: HTMLElement | null) => sheet.register(entry.id, el)}
			data-entry={entry.id}
			className={cx(
				"ent",
				className,
				hot && "hot",
				sheet.flashId === entry.id && "flash",
				change !== null && `p-${change}`,
				entry.pending && "pending",
				entry.removed && "p-removed",
				entry.outside && "outside",
				entry.archived && "arch",
				entry.claudeMark && "by-claude",
			)}
			onMouseEnter={() => sheet.hover(entry.id)}
			onMouseLeave={() => sheet.leave(entry.id)}
			onClick={() => sheet.focusIn(entry.id)}
			onFocus={() => sheet.focusIn(entry.id)}
			onBlur={() => sheet.focusOut(entry.id)}
			onKeyDown={(event: KeyboardEvent) => {
				if (event.key === "Escape" && hot && !editing) {
					event.stopPropagation();
					sheet.closeCard();
				}
			}}
		>
			{children}
			{entry.claudeMark && entry.kind !== "skill" && (
				<span className="ent-tag claude">written by Claude, not read yet</span>
			)}
			{hot && !editing && sheet.card(entry, sheet.closeCard)}
		</Element>
	);
}

// Marks: the words that changed ---------------------------------------------

/** A field's text, with the words Claude changed (or the other side had) marked. */
function Marked({ entry, field }: { entry: SheetEntry; field: Field }) {
	const now = entry[field] as string | null;
	const was = entry.before?.[field] as string | null | undefined;
	const text = now ?? "";
	const wordChange =
		entry.change === "reworded" ||
		entry.change === "fromPool" ||
		entry.change === "editKept";
	if (!wordChange || was === undefined || (was ?? "") === text) {
		return <>{field === "period" ? showPeriod(text) : text}</>;
	}
	return (
		<>
			{diffWords(was ?? "", text).map((part, index) => {
				const key = `${index}-${part.value.slice(0, 8)}`;
				if (part.added) return <ins key={key}>{part.value}</ins>;
				if (part.removed) return <del key={key}>{part.value}</del>;
				return <Fragment key={key}>{part.value}</Fragment>;
			})}
		</>
	);
}

// Edit in place --------------------------------------------------------------

/** A field of an entry, edited where it is. */
function Editable({
	entry,
	field,
	multiline = false,
	display,
	placeholder,
}: {
	entry: SheetEntry;
	field: Field;
	multiline?: boolean;
	/** What to show when it is not being edited; the field's text, with its marks, by default. */
	display?: ReactNode;
	placeholder?: string;
}) {
	const sheet = useSheet();
	const raw = entry[field];
	return (
		<InlineEdit
			value={raw === null ? "" : String(raw)}
			label={`${field} of ${entry.slug}`}
			multiline={multiline}
			placeholder={placeholder}
			disabled={sheet.readOnly || entry.outside}
			display={display ?? <Marked entry={entry} field={field} />}
			onStart={() => sheet.setEditing(entry.id)}
			onStop={() => sheet.setEditing(null)}
			onSave={(text) => {
				const blank = text.trim() === "";
				const next: string | number | null = blank
					? null
					: field === "weight"
						? Number(text)
						: text;
				return sheet.save(entry, { [field]: next });
			}}
		/>
	);
}

/**
 * Text that edits where it is: a click or Enter opens it, Enter or leaving the
 * field saves, Esc cancels. A paragraph takes Shift+Enter for a new line. A
 * refusal stays next to the field.
 */
export function InlineEdit({
	value,
	label,
	multiline = false,
	display,
	placeholder,
	disabled = false,
	onStart,
	onStop,
	onSave,
}: {
	value: string;
	label: string;
	multiline?: boolean;
	display?: ReactNode;
	placeholder?: string;
	disabled?: boolean;
	onStart?: () => void;
	onStop?: () => void;
	/** Resolves to a sentence when the save is refused. */
	onSave: (text: string) => Promise<string | null>;
}) {
	const [draft, setDraft] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const done = useRef(false);

	function start() {
		if (disabled) return;
		done.current = false;
		setError(null);
		setDraft(value);
		onStart?.();
	}

	function stop() {
		setDraft(null);
		setError(null);
		onStop?.();
	}

	async function commit() {
		if (done.current || draft === null) return;
		done.current = true;
		if (draft === value) {
			stop();
			return;
		}
		setBusy(true);
		const refusal = await onSave(draft);
		setBusy(false);
		if (refusal === null) {
			stop();
		} else {
			// Keep the field open with what was typed.
			done.current = false;
			setError(refusal);
		}
	}

	if (draft === null) {
		const empty = value === "" && display === undefined;
		const shown = empty ? (placeholder ?? "(empty)") : (display ?? value);
		if (disabled) {
			return (
				<span className={cx("ed", "ed-locked", empty && "ed-empty")}>
					{shown}
				</span>
			);
		}
		return (
			// biome-ignore lint/a11y/useSemanticElements: inline text that edits in place, and a button would not wrap like text
			<span
				className={cx("ed", empty && "ed-empty")}
				role="button"
				tabIndex={0}
				aria-label={`Edit ${label}`}
				onClick={(event) => {
					event.stopPropagation();
					start();
				}}
				onKeyDown={(event) => {
					if (event.key === "Enter" || event.key === " ") {
						event.preventDefault();
						event.stopPropagation();
						start();
					}
				}}
			>
				{shown}
			</span>
		);
	}

	const common = {
		className: "ed-input",
		value: draft,
		disabled: busy,
		"aria-label": label,
		onChange: (event: { target: { value: string } }) =>
			setDraft(event.target.value),
		onFocus: (event: {
			currentTarget: HTMLInputElement | HTMLTextAreaElement;
		}) => {
			const end = event.currentTarget.value.length;
			event.currentTarget.setSelectionRange(end, end);
		},
		onBlur: () => void commit(),
		onKeyDown: (event: KeyboardEvent) => {
			event.stopPropagation();
			if (event.key === "Escape") {
				done.current = true;
				stop();
			} else if (event.key === "Enter" && !(multiline && event.shiftKey)) {
				event.preventDefault();
				void commit();
			}
		},
	};
	return (
		<span className="ed-open">
			{multiline ? (
				<textarea
					// biome-ignore lint/a11y/noAutofocus: the field opens because it was clicked
					autoFocus
					rows={Math.max(2, Math.ceil(draft.length / 90))}
					{...common}
				/>
			) : (
				<input
					// biome-ignore lint/a11y/noAutofocus: the field opens because it was clicked
					autoFocus
					size={Math.max(8, Math.min(draft.length + 2, 80))}
					{...common}
				/>
			)}
			{error !== null && (
				<span className="ed-error" role="alert">
					{error}
				</span>
			)}
		</span>
	);
}

/** A section's title, which Yuri can rename on a version page. */
function SectionTitle({
	value,
	field,
}: {
	value: string;
	field: "skillsTitle" | "experienceTitle" | "projectsTitle";
}) {
	const sheet = useSheet();
	return (
		<h2 className="section-title">
			<InlineEdit
				value={value}
				label={`the ${value} section title`}
				disabled={sheet.readOnly || sheet.sections === undefined}
				onSave={(text) =>
					text.trim() === ""
						? Promise.resolve("A section title cannot be empty.")
						: (sheet.sections?.({ [field]: text.trim() }) ??
							Promise.resolve(null))
				}
			/>
		</h2>
	);
}
