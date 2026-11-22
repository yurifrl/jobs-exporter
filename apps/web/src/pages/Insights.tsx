// The Insights tab: pay by normalised title and the most mentioned skills,
// for the same filters as the Postings tab (shared through the hash).

import { useCallback } from "react";
import { client } from "../client.ts";
import {
	apiFilters,
	FilterForm,
	type Filters,
	filtersOf,
	hashParams,
} from "../components/PostingFilters.tsx";
import { formatNumber, LoadGate, useLoad } from "../components/ui.tsx";
import { hashOf, navigate } from "../route.ts";
import { formatUsd } from "./Postings.tsx";

const percent = (share: number) => `${Math.round(share * 100)}%`;
const usd = (value: number | null) => (value === null ? "—" : formatUsd(value));

export function Insights({ params }: { params: URLSearchParams }) {
	const filters = filtersOf(params);
	const query = JSON.stringify(hashParams(filters));

	// biome-ignore lint/correctness/useExhaustiveDependencies: `query` stands for `filters`.
	const loadTitles = useCallback(
		() =>
			client.stats.payByTitle({
				...apiFilters(filters),
				minPostings: 2,
				limit: 40,
			}),
		[query],
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `query` stands for `filters`.
	const loadSkills = useCallback(
		() => client.stats.topSkills({ ...apiFilters(filters), limit: 40 }),
		[query],
	);
	const titles = useLoad(loadTitles);
	const skills = useLoad(loadSkills);
	const loadSearches = useCallback(() => client.searches.list({}), []);
	const searches = useLoad(loadSearches);
	const loadPlugins = useCallback(() => client.plugins.list({}), []);
	const plugins = useLoad(loadPlugins);
	const sources = [
		...new Set((plugins.data?.plugins ?? []).map((plugin) => plugin.source)),
	].sort();

	const go = (next: Filters) => navigate(hashOf("insights", hashParams(next)));
	const postingsFor = (extra: Partial<Filters>) =>
		hashOf("postings", hashParams({ ...filters, ...extra }));

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>Insights</h2>
				<span className="muted">
					{!filters.anyPlace && "Roles open to Brazil. "}
					<a href={postingsFor({})}>See these postings</a>
				</span>
			</div>
			<FilterForm
				key={params.toString()}
				filters={filters}
				searches={searches.data?.searches ?? []}
				sources={sources}
				onApply={go}
				showSort={false}
			/>
			<div className="insights-grid">
				<div>
					<h3>Pay by title</h3>
					<LoadGate loaded={titles} what="pay by title">
						{(data) => (
							<>
								<p className="muted small">
									{formatNumber(data.postings)} postings,{" "}
									{formatNumber(data.withPay)} with pay (
									{percent(
										data.postings === 0 ? 0 : data.withPay / data.postings,
									)}
									). Yearly USD, middle of the stated range, fixed rates. Titles
									with at least 5 postings stating pay, best median first; pay
									far above a title's own range is left out.
								</p>
								{data.titles.length === 0 ? (
									<p className="empty">
										No title has enough postings with pay.
									</p>
								) : (
									<div className="table-wrap">
										<table>
											<thead>
												<tr>
													<th>Title</th>
													<th className="num">Postings</th>
													<th className="num">With pay</th>
													<th className="num">Median</th>
													<th className="num">P75</th>
													<th className="num">Max</th>
												</tr>
											</thead>
											<tbody>
												{data.titles.map((row) => (
													<tr key={row.title}>
														<td>
															<a
																href={postingsFor({
																	text: row.title,
																	sort: "pay",
																})}
															>
																{row.title}
															</a>
														</td>
														<td className="num">{row.postings}</td>
														<td className="num">
															{row.withPay}{" "}
															<span className="muted">
																({percent(row.coverage)})
															</span>
															{row.outliers > 0 && (
																<span
																	className="muted"
																	title="Left out as far above this title's range"
																>
																	{" "}
																	+{row.outliers} left out
																</span>
															)}
														</td>
														<td className="num">
															<strong>{usd(row.medianUsd)}</strong>
														</td>
														<td className="num">{usd(row.p75Usd)}</td>
														<td className="num">{usd(row.maxUsd)}</td>
													</tr>
												))}
											</tbody>
										</table>
									</div>
								)}
							</>
						)}
					</LoadGate>
				</div>
				<div>
					<h3>Top skills</h3>
					<LoadGate loaded={skills} what="top skills">
						{(data) => (
							<>
								<p className="muted small">
									Share of {formatNumber(data.postings)} classified postings
									whose title or description mentions each skill (the
									classifier's skills), and the median yearly USD of those with
									pay. Click a skill to see its postings.
									{data.unclassified > 0 && (
										<>
											{" "}
											{formatNumber(data.unclassified)} matching postings are
											not classified yet and are left out (run
											postings.classify).
										</>
									)}
								</p>
								{data.skills.length === 0 ? (
									<p className="empty">No postings match.</p>
								) : (
									<div className="table-wrap">
										<table>
											<thead>
												<tr>
													<th>Skill</th>
													<th className="num">Postings</th>
													<th>Share</th>
													<th className="num">Median pay</th>
												</tr>
											</thead>
											<tbody>
												{data.skills.map((row) => (
													<tr key={row.skill}>
														<td>
															<a
																href={postingsFor({
																	skills: [
																		...(filters.skills?.split(",") ?? []),
																		row.skill,
																	]
																		.filter((v, i, all) => all.indexOf(v) === i)
																		.join(","),
																})}
															>
																{row.skill}
															</a>
														</td>
														<td className="num">{row.postings}</td>
														<td className="nowrap">
															<span
																className="bar"
																style={{
																	width: `${Math.max(2, row.share * 120)}px`,
																}}
															/>{" "}
															{percent(row.share)}
														</td>
														<td className="num">{usd(row.medianUsd)}</td>
													</tr>
												))}
											</tbody>
										</table>
									</div>
								)}
							</>
						)}
					</LoadGate>
				</div>
			</div>
		</section>
	);
}
