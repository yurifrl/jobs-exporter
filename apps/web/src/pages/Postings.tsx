import {
	type PostingSummary,
	WORKPLACES,
	type Workplace,
} from "@exporter/contract";
import { type FormEvent, useCallback, useState } from "react";
import { client } from "../client.ts";
import {
	formatNumber,
	formatPay,
	formatPosted,
	LoadGate,
	useLoad,
	WorkplaceBadge,
} from "../components/ui.tsx";
import { hashOf, intParam, navigate } from "../route.ts";

const PAGE_SIZE = 50;

function isWorkplace(value: string | null): value is Workplace {
	return (WORKPLACES as readonly (string | null)[]).includes(value);
}

/** The postings filters, read from the hash. */
type Filters = {
	search?: number;
	source?: string;
	text?: string;
	workplace?: Workplace;
	since?: string;
};

function filtersOf(params: URLSearchParams): Filters {
	const workplace = params.get("workplace");
	const since = params.get("since");
	return {
		search: intParam(params, "search"),
		source: params.get("source")?.trim() || undefined,
		text: params.get("text")?.trim() || undefined,
		workplace: isWorkplace(workplace) ? workplace : undefined,
		since:
			since !== null && /^\d{4}-\d{2}-\d{2}$/.test(since) ? since : undefined,
	};
}

/** The last postings list hash, so the detail's back link returns to it. */
export let lastPostingsHash = "#postings";

export function Postings({ params }: { params: URLSearchParams }) {
	const filters = filtersOf(params);
	const page = intParam(params, "page") ?? 1;
	const { search, source, text, workplace, since } = filters;

	const loadPostings = useCallback(
		() =>
			client.postings.list({
				searchId: search,
				source,
				text,
				workplace,
				postedSince: since,
				page,
				limit: PAGE_SIZE,
			}),
		[search, source, text, workplace, since, page],
	);
	const postings = useLoad(loadPostings);
	const loadSearches = useCallback(() => client.searches.list({}), []);
	const searches = useLoad(loadSearches);
	const loadPlugins = useCallback(() => client.plugins.list({}), []);
	const plugins = useLoad(loadPlugins);

	const sources = [
		...new Set((plugins.data?.plugins ?? []).map((plugin) => plugin.source)),
	].sort();
	const go = (next: Filters, nextPage?: number) =>
		navigate(hashOf("postings", { ...next, page: nextPage }));
	lastPostingsHash = hashOf("postings", {
		...filters,
		page: page === 1 ? undefined : page,
	});
	const filtered = Object.values(filters).some((value) => value !== undefined);

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>Postings</h2>
				{postings.data !== null && (
					<span className="muted">
						{formatNumber(postings.data.total)} found
					</span>
				)}
			</div>
			<FilterForm
				key={params.toString()}
				filters={filters}
				searches={searches.data?.searches ?? []}
				sources={sources}
				onApply={(next) => go(next)}
			/>
			<LoadGate loaded={postings} what="postings">
				{(data) =>
					data.postings.length === 0 ? (
						<p className="empty">
							{filtered
								? "No postings match these filters. Loosen or clear them."
								: "No postings stored yet. Run a saved search from the Searches tab."}
						</p>
					) : (
						<>
							<PostingTable postings={data.postings} />
							<Pager
								page={data.page}
								limit={data.limit}
								total={data.total}
								shown={data.postings.length}
								onPage={(next) => go(filters, next)}
							/>
						</>
					)
				}
			</LoadGate>
		</section>
	);
}

function FilterForm({
	filters,
	searches,
	sources,
	onApply,
}: {
	filters: Filters;
	searches: { id: number; identifier: string }[];
	sources: string[];
	onApply: (filters: Filters) => void;
}) {
	const [draft, setDraft] = useState({
		search: filters.search === undefined ? "" : String(filters.search),
		source: filters.source ?? "",
		text: filters.text ?? "",
		workplace: filters.workplace ?? "",
		since: filters.since ?? "",
	});
	const set = (change: Partial<typeof draft>) =>
		setDraft((previous) => ({ ...previous, ...change }));

	function submit(event: FormEvent) {
		event.preventDefault();
		onApply({
			search: draft.search === "" ? undefined : Number(draft.search),
			source: draft.source.trim() || undefined,
			text: draft.text.trim() || undefined,
			workplace: isWorkplace(draft.workplace) ? draft.workplace : undefined,
			since: draft.since || undefined,
		});
	}

	return (
		<form className="inline-form filters-form" onSubmit={submit}>
			<label>
				Text
				<input
					type="search"
					value={draft.text}
					onChange={(e) => set({ text: e.target.value })}
					placeholder="title or company"
				/>
			</label>
			<label>
				Search
				<select
					value={draft.search}
					onChange={(e) => set({ search: e.target.value })}
				>
					<option value="">all</option>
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
			<button type="submit">Filter</button>
			<button type="button" onClick={() => onApply({})}>
				Clear
			</button>
		</form>
	);
}

function PostingTable({ postings }: { postings: PostingSummary[] }) {
	// `jobPostings` counts every stored posting of the job (other sources and
	// providers included). Older answers lack it; then this page's postings
	// of the job are counted.
	const perJob = new Map<number, number>();
	for (const posting of postings) {
		perJob.set(posting.jobId, (perJob.get(posting.jobId) ?? 0) + 1);
	}
	return (
		<div className="table-wrap">
			<table className="clickable">
				<thead>
					<tr>
						<th>Title</th>
						<th>Company</th>
						<th>Location</th>
						<th>Workplace</th>
						<th>Posted</th>
						<th>Pay (yearly)</th>
						<th>Source</th>
						<th />
					</tr>
				</thead>
				<tbody>
					{postings.map((posting) => {
						const count =
							posting.jobPostings ?? perJob.get(posting.jobId) ?? 1;
						const href = `#posting/${posting.id}`;
						return (
							<tr key={posting.id} onClick={() => navigate(href)}>
								<td>
									<a href={href} onClick={(e) => e.stopPropagation()}>
										{posting.title}
									</a>
								</td>
								<td>{posting.company}</td>
								<td>{posting.locationText ?? ""}</td>
								<td>
									<WorkplaceBadge workplace={posting.workplace} />
								</td>
								<td className="nowrap">{formatPosted(posting)}</td>
								<td>{formatPay(posting)}</td>
								<td>{posting.source}</td>
								<td className="nowrap">
									{count > 1 && (
										<span
											className="badge job-count"
											title="Postings of the same job, on every source"
										>
											{count} postings
										</span>
									)}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}

function Pager({
	page,
	limit,
	total,
	shown,
	onPage,
}: {
	page: number;
	limit: number;
	total: number;
	shown: number;
	onPage: (page: number) => void;
}) {
	const pages = Math.max(1, Math.ceil(total / limit));
	const first = (page - 1) * limit + 1;
	return (
		<div className="pager">
			<button
				type="button"
				disabled={page <= 1}
				onClick={() => onPage(page - 1)}
			>
				Previous
			</button>
			<span>
				{formatNumber(first)}–{formatNumber(first + shown - 1)} of{" "}
				{formatNumber(total)}{" "}
				<span className="muted">
					(page {page} of {pages})
				</span>
			</span>
			<button
				type="button"
				disabled={page >= pages}
				onClick={() => onPage(page + 1)}
			>
				Next
			</button>
		</div>
	);
}
