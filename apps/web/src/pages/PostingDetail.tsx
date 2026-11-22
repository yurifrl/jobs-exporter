import { useCallback } from "react";
import { client } from "../client.ts";
import {
	ExternalLink,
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

	return (
		<section className="panel">
			<div className="panel-head">
				<a href={lastPostingsHash}>← Back to postings</a>
			</div>
			<LoadGate loaded={loaded} what="the posting">
				{({ posting, matchedSearches, sameJob }) => (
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
						</p>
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
						</dl>

						<h3>Matched searches</h3>
						<p className="muted small">
							The saved searches this posting is linked to. One posting can
							match several searches; it is still stored once.
						</p>
						{matchedSearches.length === 0 ? (
							<p className="empty">
								No saved search matched this posting. It is stored because its
								job board was synced whole; it shows only under Everything.
							</p>
						) : (
							<ul className="matched-searches">
								{matchedSearches.map((match) => (
									<li key={match.id}>
										<a href={hashOf("postings", { search: match.id })}>
											{match.identifier}
										</a>
										{match.identifier !== match.title && (
											<span className="muted"> (title “{match.title}”)</span>
										)}
										{!match.enabled && (
											<span className="muted"> · disabled</span>
										)}{" "}
										·{" "}
										{match.how === "provider"
											? `found by the provider's own search (${match.plugin})`
											: `local title match against the stored feed posting (${match.plugin})`}
										,{" "}
										<a href={hashOf("runs", { search: match.id })}>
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
