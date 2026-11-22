import type { PostingSummary } from "@exporter/contract";
import { useCallback } from "react";
import { client } from "../client.ts";
import {
	apiFilters,
	FilterForm,
	type Filters,
	filtersOf,
	hashParams,
	isFiltered,
} from "../components/PostingFilters.tsx";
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

/** The last postings list hash, so the detail's back link returns to it. */
export let lastPostingsHash = "#postings";

export function Postings({ params }: { params: URLSearchParams }) {
	const filters = filtersOf(params);
	const page = intParam(params, "page") ?? 1;
	// The hash parameters as one string: a stable key for reloading.
	const query = JSON.stringify(hashParams(filters));

	// biome-ignore lint/correctness/useExhaustiveDependencies: `query` stands for `filters`.
	const loadPostings = useCallback(
		() =>
			client.postings.list({
				...apiFilters(filters),
				sort: filters.sort ?? "posted",
				page,
				limit: PAGE_SIZE,
			}),
		[query, page],
	);
	const postings = useLoad(loadPostings);
	const loadFilters = useCallback(() => client.filters.list({}), []);
	const savedFilters = useLoad(loadFilters);
	const loadPlugins = useCallback(() => client.plugins.list({}), []);
	const plugins = useLoad(loadPlugins);

	const sources = [
		...new Set((plugins.data?.plugins ?? []).map((plugin) => plugin.source)),
	].sort();
	const go = (next: Filters, nextPage?: number) =>
		navigate(hashOf("postings", { ...hashParams(next), page: nextPage }));
	lastPostingsHash = hashOf("postings", {
		...hashParams(filters),
		page: page === 1 ? undefined : page,
	});
	const filtered = isFiltered(filters);

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>Postings</h2>
				{postings.data !== null && (
					<span className="muted">
						{formatNumber(postings.data.total)} found
						{filters.filterId === undefined && " in my filters"}
						{!filters.anyPlace && ", open to Brazil"} ·{" "}
						<a href={hashOf("insights", hashParams(filters))}>
							pay and skills for these filters
						</a>
					</span>
				)}
			</div>
			<FilterForm
				key={params.toString()}
				filters={filters}
				savedFilters={savedFilters.data?.filters ?? []}
				sources={sources}
				onApply={(next) => go(next)}
			/>
			<LoadGate loaded={postings} what="postings">
				{(data) =>
					data.postings.length === 0 ? (
						<p className="empty">
							{filtered
								? "No postings match these filters. Loosen or clear them."
								: "No posting matches an enabled global filter yet. Add a filter on the Sources tab and fetch it."}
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
						<th>Pay (USD/yr)</th>
						<th>Company</th>
						<th>Location</th>
						<th>Hires</th>
						<th title="From the classifier: role family, seniority, Brazil, skills">
							Role
						</th>
						<th>Posted</th>
						<th>Source</th>
						<th />
					</tr>
				</thead>
				<tbody>
					{postings.map((posting) => {
						const count = posting.jobPostings ?? perJob.get(posting.jobId) ?? 1;
						const href = `#posting/${posting.id}`;
						return (
							<tr key={posting.id} onClick={() => navigate(href)}>
								<td>
									<a href={href} onClick={(e) => e.stopPropagation()}>
										{posting.title}
									</a>
									{posting.keep && (
										<>
											{" "}
											<span
												className="badge"
												title="Kept: never expires, however long since its source listed it"
											>
												kept
											</span>
										</>
									)}
								</td>
								<td className="pay-cell">
									<PayCell posting={posting} />
								</td>
								<td>{posting.company}</td>
								<td>{posting.locationText ?? ""}</td>
								<td className="nowrap">
									<WorkplaceBadge workplace={posting.workplace} />{" "}
									<ScopeBadge scope={posting.remoteScope} />
								</td>
								<td>
									<RoleCell posting={posting} />
								</td>
								<td className="nowrap">{formatPosted(posting)}</td>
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

/** Yearly USD, short: 145000 is "$145k". */
export function formatUsd(value: number): string {
	return value >= 1000 ? `$${Math.round(value / 1000)}k` : `$${value}`;
}

/** The USD figure first and large; the stated pay under it when it differs. */
function PayCell({ posting }: { posting: PostingSummary }) {
	const stated = formatPay(posting);
	if (posting.payYearlyUsd === null) {
		return stated === "" ? (
			<span className="muted">—</span>
		) : (
			<span className="muted small">{stated}</span>
		);
	}
	return (
		<>
			<strong className="pay-usd">{formatUsd(posting.payYearlyUsd)}</strong>
			{posting.payCurrency !== "USD" && stated !== "" && (
				<div className="muted small">{stated}</div>
			)}
		</>
	);
}

/** The classifier's attributes, short (D70, proposed). */
function RoleCell({ posting }: { posting: PostingSummary }) {
	const c = posting.classification;
	if (!c) return <span className="muted small">not classified</span>;
	const seniority = c.seniority === "unknown" ? "" : `${c.seniority} `;
	return (
		<>
			<span className="nowrap">
				{seniority}
				{c.roleFamily}
			</span>{" "}
			<span className={`badge brazil-${c.brazil}`} title={c.brazilReason}>
				{c.brazil === "yes" ? "BR ok" : c.brazil === "no" ? "no BR" : "BR ?"}
			</span>
			{c.degree === "strict" && (
				<>
					{" "}
					<span
						className="badge degree-yes"
						title={c.evidence.degree ?? "A degree is required"}
					>
						degree required
					</span>
				</>
			)}
			{c.hiringModel === "eor" || c.hiringModel === "contractor" ? (
				<>
					{" "}
					<span className="badge" title={c.evidence.hiringModel}>
						{c.hiringModel}
					</span>
				</>
			) : null}
			{c.skills.length > 0 && (
				<div className="muted small" title={c.skills.join(", ")}>
					{c.skills.slice(0, 5).join(", ")}
					{c.skills.length > 5 ? ` +${c.skills.length - 5}` : ""}
				</div>
			)}
		</>
	);
}

const SCOPE_LABELS: Record<PostingSummary["remoteScope"], string> = {
	worldwide: "worldwide",
	americas: "americas",
	latam: "latam",
	"brazil-ok": "brazil",
	"us-only": "US only",
	"eu-only": "Europe only",
	other: "elsewhere",
	unknown: "?",
};

export function ScopeBadge({
	scope,
}: {
	scope: PostingSummary["remoteScope"];
}) {
	return (
		<span
			className={`badge scope-${scope}`}
			title={`Hires: ${scope === "unknown" ? "the posting does not say" : scope}`}
		>
			{SCOPE_LABELS[scope]}
		</span>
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
