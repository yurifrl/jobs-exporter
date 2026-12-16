import type { CvVersionItem } from "@exporter/contract";
import { client } from "../../client.ts";
import { type AnyItem, CvError, plural, useCv, useWork } from "./CvState.tsx";

/** Claude's changes to a CV, and its texts the user has not read. */

/** The notice at the top of the CV: what Claude changed, and "Approve all". */
export function ApprovalNotice() {
	const { cv, run } = useCv();
	if (!cv.needsApproval) {
		return null;
	}
	const added = cv.items.filter((item) => item.pending === "added").length;
	const removed = cv.items.filter((item) => item.pending === "removed").length;
	const counts = [
		added > 0 ? `${added} added` : null,
		removed > 0 ? `${removed} removed` : null,
	].filter((part) => part !== null);

	return (
		<div className="cvx-notice" role="status">
			<div className="cvx-notice-text">
				<strong>Claude changed this CV.</strong>{" "}
				{counts.length > 0
					? `${counts.join(", ")}.`
					: "It changed an item's text, the order, the template or the sections."}{" "}
				<span className="muted">
					It can be attached to a submission, but the submission is not sent
					until you approve it.
				</span>
			</div>
			<button
				type="button"
				className="primary"
				onClick={() =>
					void run("review", () =>
						client.cv.review({ id: cv.id, all: "accept" }),
					)
				}
			>
				Approve all
			</button>
			<CvError where="review" />
		</div>
	);
}

/**
 * Under a row: "written by Claude, not read" with "Mark as read", and, for a
 * pick Claude added or removed, the mark, its reason, Accept and Reject.
 */
export function Marks({ item }: { item: CvVersionItem }) {
	const { cv, run } = useCv();
	const where = `item:${item.id}`;
	const decide = (decision: "accept" | "reject") =>
		void run(where, () =>
			client.cv.review({
				id: cv.id,
				decisions: [{ item: item.id, decision }],
			}),
		);

	return (
		<>
			{item.pending !== null && (
				<div className={`cvx-mark ${item.pending}`}>
					<span className="chip warn">
						{item.pending === "added" ? "added by Claude" : "removed by Claude"}
					</span>
					{item.reason !== null && <span>{item.reason}</span>}
					<span className="cvx-mark-acts">
						<button type="button" onClick={() => decide("accept")}>
							Accept
						</button>
						<button type="button" onClick={() => decide("reject")}>
							Reject
						</button>
					</span>
				</div>
			)}
			<NotRead item={item} where={where} />
		</>
	);
}

/** The tag for a text Claude wrote that the user has not read, with "Mark as read". */
export function NotRead({ item, where }: { item: AnyItem; where: string }) {
	const { run } = useWork();
	if (item.contentBy !== "claude") {
		return null;
	}
	return (
		<div className="cvx-mark">
			<span className="chip warn">written by Claude, not read</span>
			<button
				type="button"
				className="cvx-q"
				onClick={() =>
					void run(where, () =>
						client.cv.setItems({ items: [{ id: item.id, reviewed: true }] }),
					)
				}
			>
				Mark as read
			</button>
		</div>
	);
}

/** "Claude's changes" for the skills, which are tags too small to hold a mark. */
export function SkillMarks({ items }: { items: CvVersionItem[] }) {
	const marked = items.filter((item) => item.pending !== null);
	if (marked.length === 0) {
		return null;
	}
	return (
		<div className="cvx-skillmarks">
			<div className="cvx-sublabel">
				Claude's changes · {plural(marked.length, "skill")}
			</div>
			{marked.map((item) => (
				<div key={item.id} className="cvx-skillmark">
					<span className={item.pending === "removed" ? "cvx-struck" : ""}>
						{item.title}
					</span>
					<Marks item={item} />
				</div>
			))}
		</div>
	);
}
