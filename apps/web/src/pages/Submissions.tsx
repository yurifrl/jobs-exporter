import { STAGES, type Stage, type SubmissionSummary } from "@exporter/contract";
import { type FormEvent, useCallback, useState } from "react";
import { client, type Failure, failureOf } from "../client.ts";
import {
	ErrorNote,
	formatDate,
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
