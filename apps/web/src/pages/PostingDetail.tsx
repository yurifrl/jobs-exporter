import type { PostingClassification } from "@exporter/contract";
import { useCallback, useState } from "react";
import { client, type Failure, failureOf } from "../client.ts";
import {
	ErrorNote,
	ExternalLink,
	filterName,
	formatDateTime,
	formatPay,
	formatPosted,
	LoadGate,
	useLoad,
	WorkplaceBadge,
} from "../components/ui.tsx";
import { hashOf } from "../route.ts";
import { lastPostingsHash } from "./Postings.tsx";

export function PostingDetail({ id }: { id: number | null }) {
	const load = useCallback(() => {
		if (id === null) {
			return Promise.reject(new Error("No posting ID in the address."));
		}
		return client.postings.get({ id });
	}, [id]);
	const loaded = useLoad(load);
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<Failure | null>(null);

	async function setKeep(postingId: number, keep: boolean) {
		setBusy(true);
		setFailure(null);
		try {
			await client.postings.keep({ id: postingId, keep });
			loaded.reload({ quiet: true });
		} catch (error) {
			setFailure(failureOf(error));
		}
		setBusy(false);
	}

	return (
		<section className="panel">
			<div className="panel-head">
				<a href={lastPostingsHash}>← Back to postings</a>
			</div>
			<LoadGate loaded={loaded} what="the posting">
				{({ posting, matchedFilters, sameJob }) => (
					<article className="posting">
						<h2>{posting.title}</h2>
						<p className="posting-company">
							{posting.company}
							{posting.locationText !== null && (
								<span className="muted"> · {posting.locationText}</span>
							)}{" "}
							<WorkplaceBadge workplace={posting.workplace} />
						</p>
						<p className="links">
							<ExternalLink href={posting.url}>Open the posting</ExternalLink>
							{posting.applyUrl !== null && (
								<ExternalLink href={posting.applyUrl}>Apply link</ExternalLink>
							)}
							<button
								type="button"
								onClick={() => void setKeep(posting.id, !posting.keep)}
								disabled={busy}
								title={
									posting.keep
										? "Let this posting expire like the others"
										: "Never expire this posting, however long since its source listed it"
								}
							>
								{posting.keep ? "Unkeep" : "Keep"}
							</button>
						</p>
						{failure !== null && (
							<ErrorNote failure={failure} what="Could not change keep" />
						)}
						<dl className="facts">
							<dt>Posted</dt>
							<dd>
								{formatPosted(posting) || (
									<span className="muted">no date</span>
								)}
								{posting.postedPrecision !== null && (
									<span className="muted"> ({posting.postedPrecision})</span>
								)}
							</dd>
							<dt>Pay (yearly)</dt>
							<dd>
								{formatPay(posting) || <span className="muted">not given</span>}
								{posting.payText !== null &&
									formatPay(posting) !== posting.payText && (
										<span className="muted"> (source: {posting.payText})</span>
									)}
							</dd>
							<dt>Source</dt>
							<dd>
								{posting.source}{" "}
								<span className="muted">({posting.sourcePostingId})</span>
							</dd>
							<dt>Job</dt>
							<dd>
								{posting.jobId}{" "}
								<span className="muted">
									({sameJob.length + 1}{" "}
									{sameJob.length === 0 ? "posting" : "postings"})
								</span>
								{sameJob.length > 0 && (
									<span className="same-job">
										{" "}
										Same job on:{" "}
										{sameJob.map((other, index) => (
											<span key={other.id}>
												{index > 0 && ", "}
												<a href={`#posting/${other.id}`}>{other.source}</a>
											</span>
										))}
									</span>
								)}
							</dd>
							<dt>First seen</dt>
							<dd>{formatDateTime(posting.firstSeenAt)}</dd>
							<dt>Last seen</dt>
							<dd>{formatDateTime(posting.lastSeenAt)}</dd>
							{posting.keep && (
								<>
									<dt>Kept</dt>
									<dd>Never expires</dd>
								</>
							)}
						</dl>

						<h3>Classifier</h3>
						{posting.classification ? (
							<ClassificationTable classification={posting.classification} />
						) : (
							<p className="empty">
								Not classified yet. Run "postings.classify" in Operations.
							</p>
						)}

						<h3>Matched filters</h3>
						<p className="muted small">
							The global filters (and accept-everything sources) this posting is
							linked to. One posting can match several filters; it is still
							stored once.
						</p>
						{matchedFilters.length === 0 ? (
							<p className="empty">
								No enabled filter is linked to this posting. Add one on the
								Sources tab.
							</p>
						) : (
							<ul className="matched-filters">
								{matchedFilters.map((match) => (
									<li key={match.id}>
										<a href={hashOf("postings", { filter: match.id })}>
											{filterName(match)}
										</a>
										{match.loose && (
											<span className="muted">
												{" "}
												· loose match: the title does not match
											</span>
										)}
										{!match.enabled && (
											<span className="muted"> · disabled</span>
										)}{" "}
										·{" "}
										{match.how === "provider"
											? `found by the provider's own search (${match.plugin})`
											: `local title match against the stored feed posting (${match.plugin})`}
										,{" "}
										<a href={hashOf("runs", { filter: match.id })}>
											run {match.runId}
										</a>
										<span className="muted">
											{" "}
											· {formatDateTime(match.linkedAt)}
										</span>
									</li>
								))}
							</ul>
						)}

						<h3>Description</h3>
						<p className="muted small">
							Third-party text, shown as plain text.
						</p>
						{posting.description.trim() === "" ? (
							<p className="empty">The source gave no description.</p>
						) : (
							<div className="description">{posting.description}</div>
						)}

						<h3>Other postings of this job</h3>
						{sameJob.length === 0 ? (
							<p className="empty">This job has no other postings.</p>
						) : (
							<div className="table-wrap">
								<table>
									<thead>
										<tr>
											<th>Source</th>
											<th>Title</th>
											<th>Company</th>
											<th>Posted</th>
											<th>Links</th>
										</tr>
									</thead>
									<tbody>
										{sameJob.map((other) => (
											<tr key={other.id}>
												<td>{other.source}</td>
												<td>
													<a href={`#posting/${other.id}`}>{other.title}</a>
												</td>
												<td>{other.company}</td>
												<td className="nowrap">{formatPosted(other)}</td>
												<td className="links">
													<ExternalLink href={other.url}>Posting</ExternalLink>
													{other.applyUrl !== null && (
														<ExternalLink href={other.applyUrl}>
															Apply
														</ExternalLink>
													)}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
					</article>
				)}
			</LoadGate>
		</section>
	);
}

/** Offsets as "UTC-3 to UTC+0". */
function formatZone(min: number | null, max: number | null): string {
	if (min === null || max === null) return "not stated";
	const one = (o: number) => `UTC${o < 0 ? "" : "+"}${o}`;
	return min === max ? one(min) : `${one(min)} to ${one(max)}`;
}

/** What the classifier read, each value with its evidence (D70, proposed). */
function ClassificationTable({
	classification: c,
}: {
	classification: PostingClassification;
}) {
	const rows: [string, string, string | undefined][] = [
		["Brazil", `${c.brazil}: ${c.brazilReason}`, undefined],
		["Workplace", c.workplace, "workplace"],
		["Hires from", c.remoteScope, "remoteScope"],
		["Degree", c.degree, "degree"],
		["Hiring", c.hiringModel, "hiringModel"],
		["Seniority", c.seniority, "seniority"],
		["Role", c.roleFamily, "roleFamily"],
		[
			"Years asked",
			c.yearsMin === null ? "not stated" : `${c.yearsMin}+`,
			"yearsMin",
		],
		["Time zones", formatZone(c.tzMin, c.tzMax), "timezone"],
		["Skills", c.skills.join(", ") || "none found", undefined],
	];
	return (
		<>
			<div className="table-wrap">
				<table>
					<thead>
						<tr>
							<th>Attribute</th>
							<th>Value</th>
							<th>By</th>
							<th>Evidence</th>
						</tr>
					</thead>
					<tbody>
						{rows.map(([label, value, key]) => (
							<tr key={label}>
								<td className="nowrap">{label}</td>
								<td>{value}</td>
								<td className="muted small">
									{key ? (c.classifiedBy[key] ?? "") : ""}
								</td>
								<td className="muted small">
									{key ? (c.evidence[key] ?? "") : ""}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			<p className="muted small">
				Classified {formatDateTime(c.classifiedAt)}
				{c.jevModel !== null ? ` with ${c.jevModel}` : " by rules only"}.
			</p>
		</>
	);
}
