import {
	type Pipeline as PipelineData,
	STAGES,
	type Stage,
	type SubmissionSummary,
} from "@exporter/contract";
import { type FormEvent, useCallback, useState } from "react";
import { client, type Failure, failureOf } from "../client.ts";
import {
	ErrorNote,
	formatDate,
	formatDateTime,
	formatNumber,
	LoadGate,
	useLoad,
} from "../components/ui.tsx";
import { hashOf, intParam, navigate } from "../route.ts";

const PAGE_SIZE = 50;

/** The last submissions list hash, so the detail's back link returns to it. */
export let lastSubmissionsHash = "#submissions";

function stageOf(value: string | null): Stage | undefined {
	return STAGES.find((stage) => stage === value);
}

export function Submissions({ params }: { params: URLSearchParams }) {
	const stage = stageOf(params.get("stage"));
	const page = intParam(params, "page") ?? 1;
	lastSubmissionsHash = hashOf("submissions", {
		stage,
		page: page === 1 ? undefined : page,
	});

	const load = useCallback(
		() => client.submissions.list({ stage, page, limit: PAGE_SIZE }),
		[stage, page],
	);
	const submissions = useLoad(load);

	return (
		<>
			<PipelinePanel />
			<UpcomingPanel />
			<section className="panel">
				<div className="panel-head">
					<h2>Submissions</h2>
					{submissions.data !== null && (
						<span className="muted">
							{formatNumber(submissions.data.total)} found
						</span>
					)}
				</div>
				<div className="filters filters-form sm-edit">
					<label>
						Stage
						<select
							value={stage ?? ""}
							onChange={(e) =>
								navigate(hashOf("submissions", { stage: e.target.value }))
							}
						>
							<option value="">any stage</option>
							{STAGES.map((name) => (
								<option key={name} value={name}>
									{name}
								</option>
							))}
						</select>
					</label>
				</div>
				<LoadGate loaded={submissions} what="submissions">
					{(data) =>
						data.submissions.length === 0 ? (
							<p className="empty">
								{stage === undefined
									? "No submissions yet. Create one below, or from a posting."
									: `No submissions are in the stage "${stage}".`}
							</p>
						) : (
							<>
								<SubmissionTable submissions={data.submissions} />
								<Pager
									page={data.page}
									limit={data.limit}
									total={data.total}
									shown={data.submissions.length}
									onPage={(next) =>
										navigate(hashOf("submissions", { stage, page: next }))
									}
								/>
							</>
						)
					}
				</LoadGate>
			</section>
			<NewSubmission />
		</>
	);
}

/** Where every submission stands (SM5): counts, conversion, CV versions, waiting. */
function PipelinePanel() {
	const load = useCallback(() => client.submissions.pipeline({}), []);
	const pipeline = useLoad(load);
	return (
		<section className="panel">
			<div className="panel-head">
				<h2>Pipeline</h2>
				<span className="muted">
					Median days is the time in a stage before the next one.
				</span>
			</div>
			<LoadGate loaded={pipeline} what="the pipeline">
				{(data) => <PipelineBody data={data} />}
			</LoadGate>
		</section>
	);
}

/** The next calendar events of submissions in play. Hidden when the calendar is off. */
function UpcomingPanel() {
	const load = useCallback(() => client.calendar.upcoming({}), []);
	const upcoming = useLoad(load);
	if (upcoming.failure?.code === "PRECONDITION_FAILED") return null;
	return (
		<section className="panel">
			<div className="panel-head">
				<h2>Upcoming</h2>
				<span className="muted">Calendar events in the next 30 days.</span>
			</div>
			<LoadGate loaded={upcoming} what="the calendar">
				{(data) =>
					data.events.length === 0 ? (
						<p className="empty">
							No event in the next 30 days belongs to a submission.
						</p>
					) : (
						<ul className="pipeline-stale">
							{data.events.map((event) => (
								<li key={event.id}>
									<span className="nowrap">
										{event.start.includes("T")
											? formatDateTime(event.start)
											: formatDate(event.start)}
									</span>{" "}
									{event.link !== null && /^https?:\/\//i.test(event.link) ? (
										<a href={event.link} target="_blank" rel="noreferrer">
											{event.title || "(no title)"}
										</a>
									) : (
										event.title || "(no title)"
									)}{" "}
									<span className="muted">
										for{" "}
										<a href={`#submission/${event.submissionId}`}>
											{event.company}
										</a>
									</span>
								</li>
							))}
						</ul>
					)
				}
			</LoadGate>
		</section>
	);
}

const percent = (part: number, whole: number) =>
	whole === 0 ? "-" : `${Math.round((part / whole) * 100)}%`;

function PipelineBody({ data }: { data: PipelineData }) {
	const { conversion } = data;
	return (
		<>
			<div className="pipeline-stages">
				{data.stages.map((stage) => (
					<a
						key={stage.stage}
						className="pipeline-stage"
						href={hashOf("submissions", { stage: stage.stage })}
					>
						<span className="pipeline-count">
							{formatNumber(stage.current)}
						</span>
						<span className={`badge stage-${stage.stage}`}>{stage.stage}</span>
						<span className="muted">
							{formatNumber(stage.reached)} reached
							{stage.medianDays !== null && `, median ${stage.medianDays} days`}
						</span>
					</a>
				))}
			</div>
			<p className="pipeline-line">
				Of {formatNumber(conversion.applied)} applied:{" "}
				{formatNumber(conversion.replied)} replied (
				{percent(conversion.replied, conversion.applied)}),{" "}
				{formatNumber(conversion.interviewed)} interviewed (
				{percent(conversion.interviewed, conversion.applied)}),{" "}
				{formatNumber(conversion.offers)} offers,{" "}
				{formatNumber(conversion.rejected)} rejected,{" "}
				{formatNumber(conversion.withdrawn)} withdrawn.
			</p>
			{data.byCv.length > 0 && (
				<div className="table-wrap">
					<table>
						<thead>
							<tr>
								<th>CV version</th>
								<th>Submissions</th>
								<th>Applied</th>
								<th>Replied</th>
								<th>Interviewed</th>
								<th>Offers</th>
							</tr>
						</thead>
						<tbody>
							{data.byCv.map((row) => (
								<tr key={row.versionId ?? "none"}>
									<td>
										{row.versionId === null ? (
											<span className="muted">no version</span>
										) : (
											<a href={`#cvversion/${row.versionId}`}>
												{row.versionName}
											</a>
										)}
									</td>
									<td>{formatNumber(row.submissions)}</td>
									<td>{formatNumber(row.applied)}</td>
									<td>
										{formatNumber(row.replied)}{" "}
										<span className="muted">
											{percent(row.replied, row.applied)}
										</span>
									</td>
									<td>{formatNumber(row.interviewed)}</td>
									<td>{formatNumber(row.offers)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
			{data.stale.length > 0 && (
				<>
					<h3 className="pipeline-stale-title">
						Waiting more than 14 days{" "}
						<span className="muted">({data.stale.length})</span>
					</h3>
					<ul className="pipeline-stale">
						{data.stale.map((row) => (
							<li key={row.id}>
								<a href={`#submission/${row.id}`}>{row.title}</a> at{" "}
								{row.company}{" "}
								<span className={`badge stage-${row.stage}`}>{row.stage}</span>{" "}
								<span className="muted">{row.days} days</span>
							</li>
						))}
					</ul>
				</>
			)}
		</>
	);
}

function SubmissionTable({
	submissions,
}: {
	submissions: SubmissionSummary[];
}) {
	return (
		<div className="table-wrap">
			<table className="clickable">
				<thead>
					<tr>
						<th>Company</th>
						<th>Title</th>
						<th>Stage</th>
						<th>Entered</th>
					</tr>
				</thead>
				<tbody>
					{submissions.map((submission) => {
						const href = `#submission/${submission.id}`;
						return (
							<tr key={submission.id} onClick={() => navigate(href)}>
								<td>{submission.companyName}</td>
								<td>
									<a href={href} onClick={(e) => e.stopPropagation()}>
										{submission.title}
									</a>
								</td>
								<td>
									<span className={`badge stage-${submission.currentStage}`}>
										{submission.currentStage}
									</span>
								</td>
								<td className="nowrap">
									{formatDate(submission.stageEnteredAt)}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}

/** A submission for a job with no stored posting, such as a referral. */
function NewSubmission() {
	const [title, setTitle] = useState("");
	const [companyName, setCompanyName] = useState("");
	const [formUrl, setFormUrl] = useState("");
	const [message, setMessage] = useState<string | null>(null);
	const [failure, setFailure] = useState<Failure | null>(null);
	const [busy, setBusy] = useState(false);

	async function submit(event: FormEvent) {
		event.preventDefault();
		setFailure(null);
		setMessage(null);
		if (title.trim() === "" || companyName.trim() === "") {
			setMessage("Title and company name are required.");
			return;
		}
		setBusy(true);
		try {
			const created = await client.submissions.create({
				title: title.trim(),
				companyName: companyName.trim(),
				...(formUrl.trim() === "" ? {} : { formUrl: formUrl.trim() }),
			});
			navigate(`#submission/${created.id}`);
		} catch (error) {
			setFailure(failureOf(error));
		}
		setBusy(false);
	}

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>New submission</h2>
				<span className="muted">
					For a job with no stored posting. From a posting, use its page.
				</span>
			</div>
			<form className="sm-form sm-edit" onSubmit={submit} noValidate>
				<div className="sm-form-row">
					<label>
						<span>
							Title <span className="required">*</span>
						</span>
						<input
							value={title}
							onChange={(e) => setTitle(e.target.value)}
							placeholder="Staff Site Reliability Engineer"
						/>
					</label>
					<label>
						<span>
							Company name <span className="required">*</span>
						</span>
						<input
							value={companyName}
							onChange={(e) => setCompanyName(e.target.value)}
							placeholder="Acme Inc."
						/>
					</label>
					<label>
						Form link
						<input
							value={formUrl}
							onChange={(e) => setFormUrl(e.target.value)}
							placeholder="https://"
						/>
					</label>
				</div>
				{message !== null && <p className="field-error">{message}</p>}
				{failure !== null && (
					<ErrorNote failure={failure} what="Could not create the submission" />
				)}
				<div className="op-actions">
					<button type="submit" disabled={busy}>
						{busy ? "Creating…" : "Create submission"}
					</button>
				</div>
			</form>
		</section>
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
