import { useCallback, useState } from "react";
import { client } from "../../client.ts";
import { ExternalLink, useLoad } from "../../components/ui.tsx";
import { CvInPlace } from "./CvInPlace.tsx";
import { CvError, useCv } from "./CvState.tsx";

/** The job this CV is for (when linked to a submission) and the brief, collapsed by default. */
export function CvJob() {
	const { cv, run, reload } = useCv();
	// Not remembered: it opens collapsed on every CV.
	const [closed, setClosed] = useState(true);
	const toggle = () => setClosed((was) => !was);
	const submissionId = cv.submissionId;
	const load = useCallback(
		() =>
			submissionId === null
				? Promise.resolve(null)
				: client.submissions.get({ id: submissionId }),
		[submissionId],
	);
	const submission = useLoad(load);
	const job = submission.data;
	const attached = job?.cvVersionId === cv.id;
	const postingId = job?.postingId ?? null;
	const loadPosting = useCallback(
		() =>
			postingId === null
				? Promise.resolve(null)
				: client.postings.get({ id: postingId }),
		[postingId],
	);
	const posting = useLoad(loadPosting).data?.posting;

	return (
		<section className={`panel cvx-block ${closed ? "closed" : ""}`}>
			<div className="cvx-block-head">
				<button
					type="button"
					className="cvx-chev"
					aria-expanded={!closed}
					aria-label={`${closed ? "Expand" : "Collapse"} the job and the brief`}
					onClick={toggle}
				/>
				<h2>Job and brief</h2>
				<span className="muted small">
					{job
						? `· ${attached ? "attached to" : "for"} ${job.title}, ${job.companyName}${attached ? "" : job.cvVersionId === null ? " · not attached" : " · another CV is attached"}`
						: submissionId === null
							? "· not linked to a submission"
							: "· linked to a submission"}
					{cv.brief !== null && cv.brief !== "" ? " · has a brief" : ""}
				</span>
			</div>
			{!closed && (
				<div className="cvx-block-body">
					{submissionId !== null && (
						<div className="cvx-job">
							{job ? (
								<>
									<div>
										<strong>{job.title}</strong>
										<span className="muted"> · {job.companyName}</span>
										<span className="chip">{job.currentStage}</span>
									</div>
									<div className="cvx-job-links small">
										<a href={`#submission/${job.id}`}>Open the submission</a>
										<button
											type="button"
											onClick={() =>
												void run(
													"attach",
													() =>
														client.submissions.attachCv({
															id: job.id,
															versionId: cv.id,
														}),
													{ reload: false },
												).then((done) => {
													if (done.ok) {
														reload();
														submission.reload({ quiet: true });
													}
												})
											}
										>
											{attached
												? "Update the snapshot"
												: "Attach to this submission"}
										</button>
										{job.formUrl !== null && (
											<ExternalLink href={job.formUrl}>
												The job's form
											</ExternalLink>
										)}
									</div>
									<p className="muted small">
										{attached
											? "This CV is attached to the submission. Edits since then reach it only with Update the snapshot."
											: job.cvVersionId === null
												? "No CV is attached to the submission."
												: "Another CV is attached to the submission; attaching this one replaces it."}
									</p>
									<CvError where="attach" />
									{posting !== undefined && (
										<details className="cvx-posting">
											<summary>The posting's description</summary>
											<p className="small">{posting.description}</p>
										</details>
									)}
								</>
							) : submission.failure !== null ? (
								<p className="cvx-error">{submission.failure.message}</p>
							) : (
								<p className="muted">Loading the job…</p>
							)}
						</div>
					)}
					<div className="cvx-sublabel">Brief</div>
					<CvInPlace
						className="boxed cvx-brief"
						mode="text"
						multiline
						value={cv.brief ?? ""}
						label="Brief"
						placeholder="What the posting asks for and the gaps. Claude writes it when it tailors a CV."
						onSave={(next) =>
							void run("brief", () =>
								client.cv.updateVersion({
									id: cv.id,
									brief: next === "" ? null : next,
								}),
							)
						}
					/>
					<p className="muted small">
						Saves when you leave the box. Press Ctrl or Cmd and Enter to save
						now, Esc to put the saved text back.
					</p>
					<CvError where="brief" />
				</div>
			)}
		</section>
	);
}
