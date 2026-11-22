// The posting filters the Postings and Insights tabs share: read from and
// written to the URL hash, turned into the API's filter input, and the form.
// "Open to Brazil" is on unless the hash says `brazil=any` (D64, proposed).
// The scope is "My searches" (postings an enabled search matched) unless the
// hash says `scope=all` ("Everything": whole job boards included).

import {
	BRAZIL_VERDICTS,
	DEGREE_LEVELS,
	HIRING_MODELS,
	type HiringModel,
	type PostingsFilter,
	REMOTE_SCOPES,
	type RemoteScope,
	ROLE_FAMILIES,
	type RoleFamily,
	SENIORITIES,
	type Seniority,
	WORKPLACES,
	type Workplace,
} from "@exporter/contract";
import { type FormEvent, useState } from "react";
import { intParam } from "../route.ts";

function isWorkplace(value: string | null): value is Workplace {
	return (WORKPLACES as readonly (string | null)[]).includes(value);
}

/** The classifier's filters that the Classifier page links to (D70, proposed). */
const BRAZIL_FILTERS = [...BRAZIL_VERDICTS, "open"] as const;
const DEGREE_FILTERS = [...DEGREE_LEVELS, "not-strict"] as const;
export const CLASSIFIER_STATES = [
	"unclassified",
	"stale",
	"waiting-jev",
	"jev",
	"rules-only",
] as const;

/** `value` when it is one of `list`, else undefined. */
function oneOf<T extends string>(
	list: readonly T[],
	value: string | null,
): T | undefined {
	return (list as readonly (string | null)[]).includes(value)
		? (value as T)
		: undefined;
}

export type Filters = {
	/** Every stored posting, not only those an enabled search matched. */
	everything?: boolean;
	search?: number;
	source?: string;
	text?: string;
	/** A skill's name, as Insights lists them: the title or description mentions it. */
	skill?: string;
	workplace?: Workplace;
	since?: string;
	/** "Open to Brazil" is off: show every scope. */
	anyPlace?: boolean;
	/** Leave out postings that require a degree with no experience instead (the classifier's `not-strict`). */
	noDegree?: boolean;
	/** Only postings that state pay. */
	hasPay?: boolean;
	/** Yearly USD. */
	minPay?: number;
	sort?: "pay";
	// The classifier's attributes (D70, proposed).
	role?: RoleFamily;
	seniority?: Seniority;
	hiring?: HiringModel;
	/** Comma-separated canonical names, all required. */
	skills?: string;
	maxYears?: number;
	/** Time zones within 3 hours of Brazil, or not stated. */
	nearTime?: boolean;
	/** The classifier's Brazil verdict; set with `anyPlace` to see every scope. */
	brazilVerdict?: (typeof BRAZIL_FILTERS)[number];
	/** One degree level; wins over `noDegree`. */
	degree?: (typeof DEGREE_FILTERS)[number];
	scope?: RemoteScope;
	/** Where postings are in the classifier, for troubleshooting. */
	classifierState?: (typeof CLASSIFIER_STATES)[number];
};

/** Lower case, commas, no spaces: "Kubernetes, Terraform" is "kubernetes,terraform". */
function cleanSkills(text: string | null | undefined): string | undefined {
	const skills = (text ?? "")
		.toLowerCase()
		.split(/[,\s]+/)
		.filter((s) => /^[a-z0-9+.-]+$/.test(s));
	return skills.length > 0 ? skills.join(",") : undefined;
}

export function filtersOf(params: URLSearchParams): Filters {
	const workplace = params.get("workplace");
	const since = params.get("since");
	return {
		everything: params.get("scope") === "all" || undefined,
		search: intParam(params, "search"),
		source: params.get("source")?.trim() || undefined,
		text: params.get("text")?.trim() || undefined,
		skill: params.get("skill")?.trim() || undefined,
		workplace: isWorkplace(workplace) ? workplace : undefined,
		since:
			since !== null && /^\d{4}-\d{2}-\d{2}$/.test(since) ? since : undefined,
		anyPlace: params.get("brazil") === "any" || undefined,
		noDegree: params.get("nodegree") === "1" || undefined,
		hasPay: params.get("haspay") === "1" || undefined,
		minPay: intParam(params, "minpay"),
		sort: params.get("sort") === "pay" ? "pay" : undefined,
		role: oneOf(ROLE_FAMILIES, params.get("role")),
		seniority: oneOf(SENIORITIES, params.get("seniority")),
		hiring: oneOf(HIRING_MODELS, params.get("hiring")),
		skills: cleanSkills(params.get("skills")),
		maxYears: intParam(params, "maxyears"),
		nearTime: params.get("neartime") === "1" || undefined,
		brazilVerdict: oneOf(BRAZIL_FILTERS, params.get("bv")),
		degree: oneOf(DEGREE_FILTERS, params.get("degree")),
		scope: oneOf(REMOTE_SCOPES, params.get("hires")),
		classifierState: oneOf(CLASSIFIER_STATES, params.get("cstate")),
	};
}

/** The filters as hash parameters; left-out values are left out. */
export function hashParams(
	filters: Filters,
): Record<string, string | number | undefined> {
	return {
		scope: filters.everything ? "all" : undefined,
		search: filters.search,
		source: filters.source,
		text: filters.text,
		skill: filters.skill,
		workplace: filters.workplace,
		since: filters.since,
		brazil: filters.anyPlace ? "any" : undefined,
		nodegree: filters.noDegree ? "1" : undefined,
		haspay: filters.hasPay ? "1" : undefined,
		minpay: filters.minPay,
		sort: filters.sort,
		role: filters.role,
		seniority: filters.seniority,
		hiring: filters.hiring,
		skills: filters.skills,
		maxyears: filters.maxYears,
		neartime: filters.nearTime ? "1" : undefined,
		bv: filters.brazilVerdict,
		degree: filters.degree,
		hires: filters.scope,
		cstate: filters.classifierState,
	};
}

/** The filters as the API's input (postings.list, stats.payByTitle, stats.topSkills). */
export function apiFilters(filters: Filters): PostingsFilter {
	return {
		scope: filters.everything ? "all" : "searches",
		searchId: filters.search,
		source: filters.source,
		text: filters.text,
		skill: filters.skill,
		workplace: filters.workplace,
		postedSince: filters.since,
		openToBrazil: filters.anyPlace ? undefined : "yes",
		degree: filters.degree ?? (filters.noDegree ? "not-strict" : undefined),
		hasPay: filters.hasPay ? "yes" : undefined,
		minPayUsd: filters.minPay,
		roleFamily: filters.role,
		seniority: filters.seniority,
		hiringModel: filters.hiring,
		skills: filters.skills,
		maxYears: filters.maxYears,
		nearBrazilTime: filters.nearTime ? "yes" : undefined,
		brazil: filters.brazilVerdict,
		remoteScope: filters.scope,
		classifierState: filters.classifierState,
	};
}

/** Whether anything beyond the defaults narrows the list. */
export function isFiltered(filters: Filters): boolean {
	const {
		anyPlace: _anyPlace,
		sort: _sort,
		everything: _everything,
		...rest
	} = filters;
	return Object.values(rest).some((value) => value !== undefined);
}

export function FilterForm({
	filters,
	searches,
	sources,
	onApply,
	showSort = true,
}: {
	filters: Filters;
	searches: { id: number; identifier: string }[];
	sources: string[];
	onApply: (filters: Filters) => void;
	showSort?: boolean;
}) {
	const [draft, setDraft] = useState({
		search: filters.search === undefined ? "" : String(filters.search),
		source: filters.source ?? "",
		text: filters.text ?? "",
		workplace: filters.workplace ?? "",
		since: filters.since ?? "",
		openToBrazil: !filters.anyPlace,
		noDegree: filters.noDegree ?? false,
		hasPay: filters.hasPay ?? false,
		minPay: filters.minPay === undefined ? "" : String(filters.minPay),
		sort: filters.sort ?? "posted",
		role: filters.role ?? "",
		seniority: filters.seniority ?? "",
		hiring: filters.hiring ?? "",
		skills: filters.skills?.replaceAll(",", ", ") ?? "",
		maxYears: filters.maxYears === undefined ? "" : String(filters.maxYears),
		nearTime: filters.nearTime ?? false,
		brazilVerdict: filters.brazilVerdict ?? "",
		degree: filters.degree ?? "",
		scope: filters.scope ?? "",
		classifierState: filters.classifierState ?? "",
	});
	const set = (change: Partial<typeof draft>) =>
		setDraft((previous) => ({ ...previous, ...change }));

	function submit(event: FormEvent) {
		event.preventDefault();
		const minPay = Number(draft.minPay.replaceAll(/[,_\s]/g, ""));
		onApply({
			everything: filters.everything,
			search: draft.search === "" ? undefined : Number(draft.search),
			source: draft.source.trim() || undefined,
			text: draft.text.trim() || undefined,
			skill: filters.skill,
			workplace: isWorkplace(draft.workplace) ? draft.workplace : undefined,
			since: draft.since || undefined,
			anyPlace: draft.openToBrazil ? undefined : true,
			noDegree: draft.noDegree || undefined,
			hasPay: draft.hasPay || undefined,
			minPay: Number.isInteger(minPay) && minPay > 0 ? minPay : undefined,
			sort: draft.sort === "pay" ? "pay" : undefined,
			role: oneOf(ROLE_FAMILIES, draft.role),
			seniority: oneOf(SENIORITIES, draft.seniority),
			hiring: oneOf(HIRING_MODELS, draft.hiring),
			skills: cleanSkills(draft.skills),
			maxYears: /^\d+$/.test(draft.maxYears.trim())
				? Number(draft.maxYears.trim())
				: undefined,
			nearTime: draft.nearTime || undefined,
			brazilVerdict: oneOf(BRAZIL_FILTERS, draft.brazilVerdict),
			degree: oneOf(DEGREE_FILTERS, draft.degree),
			scope: oneOf(REMOTE_SCOPES, draft.scope),
			classifierState: oneOf(CLASSIFIER_STATES, draft.classifierState),
		});
	}

	return (
		<form className="inline-form filters-form" onSubmit={submit}>
			<fieldset
				className="scope-toggle"
				aria-label="Show"
				title="My searches: postings your enabled saved searches matched. Everything: every stored posting, whole job boards included."
			>
				<span>Show</span>
				<div>
					{(
						[
							[false, "My searches"],
							[true, "Everything"],
						] as const
					).map(([everything, label]) => (
						<button
							key={label}
							type="button"
							aria-pressed={(filters.everything ?? false) === everything}
							onClick={() =>
								onApply({ ...filters, everything: everything || undefined })
							}
						>
							{label}
						</button>
					))}
				</div>
			</fieldset>
			<label>
				Text
				<input
					type="search"
					value={draft.text}
					onChange={(e) => set({ text: e.target.value })}
					placeholder="title or company"
				/>
			</label>
			{filters.skill !== undefined && (
				<button
					type="button"
					className="filter-chip"
					title="Postings whose title or description mentions this skill. Click to remove."
					onClick={() => onApply({ ...filters, skill: undefined })}
				>
					Skill: {filters.skill} ×
				</button>
			)}
			<label>
				Search
				<select
					value={draft.search}
					onChange={(e) => set({ search: e.target.value })}
				>
					<option value="">
						{filters.everything ? "any or none" : "any of mine"}
					</option>
					{filters.search !== undefined &&
						!searches.some((s) => s.id === filters.search) && (
							<option value={filters.search}>search {filters.search}</option>
						)}
					{searches.map((search) => (
						<option key={search.id} value={search.id}>
							{search.identifier}
						</option>
					))}
				</select>
			</label>
			<label>
				Source
				<input
					className="medium"
					list="posting-sources"
					value={draft.source}
					onChange={(e) => set({ source: e.target.value })}
					placeholder="all"
				/>
				<datalist id="posting-sources">
					{sources.map((source) => (
						<option key={source} value={source} />
					))}
				</datalist>
			</label>
			<label>
				Workplace
				<select
					value={draft.workplace}
					onChange={(e) => set({ workplace: e.target.value })}
				>
					<option value="">any</option>
					{WORKPLACES.map((value) => (
						<option key={value} value={value}>
							{value}
						</option>
					))}
				</select>
			</label>
			<label>
				Posted since
				<input
					type="date"
					value={draft.since}
					onChange={(e) => set({ since: e.target.value })}
				/>
			</label>
			<label>
				Min pay (USD/yr)
				<input
					className="medium"
					inputMode="numeric"
					value={draft.minPay}
					onChange={(e) => set({ minPay: e.target.value })}
					placeholder="e.g. 100000"
				/>
			</label>
			{showSort && (
				<label>
					Sort
					<select
						value={draft.sort}
						onChange={(e) => set({ sort: e.target.value as "posted" | "pay" })}
					>
						<option value="posted">newest</option>
						<option value="pay">best pay</option>
					</select>
				</label>
			)}
			<label
				className="check"
				title="Leaves out roles that plainly hire only outside Brazil (US-only, Europe-only, other countries, or on-site elsewhere)"
			>
				<input
					type="checkbox"
					checked={draft.openToBrazil}
					onChange={(e) => set({ openToBrazil: e.target.checked })}
				/>
				Open to Brazil
			</label>
			<label
				className="check"
				title="From the classifier: leaves out postings that require a degree with no experience instead; postings not classified yet stay"
			>
				<input
					type="checkbox"
					checked={draft.noDegree}
					onChange={(e) => set({ noDegree: e.target.checked })}
				/>
				No degree required
			</label>
			<Choice
				label="Role"
				value={draft.role}
				values={ROLE_FAMILIES}
				onChange={(role) => set({ role })}
			/>
			<Choice
				label="Seniority"
				value={draft.seniority}
				values={SENIORITIES}
				onChange={(seniority) => set({ seniority })}
			/>
			<Choice
				label="Hiring"
				value={draft.hiring}
				values={HIRING_MODELS}
				onChange={(hiring) => set({ hiring })}
				title="eor: through an employer of record such as Deel, which usually allows Brazil"
			/>
			<Choice
				label="Brazil"
				value={draft.brazilVerdict}
				values={BRAZIL_FILTERS}
				onChange={(brazilVerdict) => set({ brazilVerdict })}
				title="The classifier's verdict: open is yes or unverified (keeps unclassified postings)"
			/>
			<Choice
				label="Degree"
				value={draft.degree}
				values={DEGREE_FILTERS}
				onChange={(degree) => set({ degree })}
				title="The classifier's degree level; not-strict is the same as No degree required"
			/>
			<Choice
				label="Hires from"
				value={draft.scope}
				values={REMOTE_SCOPES}
				onChange={(scope) => set({ scope })}
			/>
			<Choice
				label="Classifier"
				value={draft.classifierState}
				values={CLASSIFIER_STATES}
				onChange={(classifierState) => set({ classifierState })}
				title="Where postings are in the classifier: never classified, stale, waiting for Jev, with a value from Jev, or rules only"
			/>
			<label>
				Skills
				<input
					className="medium"
					value={draft.skills}
					onChange={(e) => set({ skills: e.target.value })}
					placeholder="kubernetes, terraform"
				/>
			</label>
			<label>
				Max years asked
				<input
					className="short"
					inputMode="numeric"
					value={draft.maxYears}
					onChange={(e) => set({ maxYears: e.target.value })}
				/>
			</label>
			<label
				className="check"
				title="Time zones within 3 hours of Brazil (GMT-3), or not stated"
			>
				<input
					type="checkbox"
					checked={draft.nearTime}
					onChange={(e) => set({ nearTime: e.target.checked })}
				/>
				Near Brazil time
			</label>
			<label className="check">
				<input
					type="checkbox"
					checked={draft.hasPay}
					onChange={(e) => set({ hasPay: e.target.checked })}
				/>
				Has pay
			</label>
			<button type="submit">Filter</button>
			<button
				type="button"
				onClick={() => onApply({ everything: filters.everything })}
			>
				Clear
			</button>
		</form>
	);
}

/** A select over a list of values, with "any" first. */
function Choice({
	label,
	value,
	values,
	onChange,
	title,
}: {
	label: string;
	value: string;
	values: readonly string[];
	onChange: (value: string) => void;
	title?: string;
}) {
	return (
		<label title={title}>
			{label}
			<select value={value} onChange={(e) => onChange(e.target.value)}>
				<option value="">any</option>
				{values.map((v) => (
					<option key={v} value={v}>
						{v}
					</option>
				))}
			</select>
		</label>
	);
}
