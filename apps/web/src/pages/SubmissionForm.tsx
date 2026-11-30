import {
	COVER_LETTER_LABEL,
	type FieldInput,
	type FormReadOutput,
} from "@exporter/contract";
import { useState } from "react";
import { client, type Failure, failureOf } from "../client.ts";
import { ErrorNote } from "../components/ui.tsx";

/** How each reader got the fields, in words. */
const MODES: Record<FormReadOutput["mode"], string> = {
	api: "from Greenhouse's public API",
	browser: "from the page, loaded in Firecrawl Local",
	link_only: "not read: link only",
};

/**
 * "Read the form" beside a submission's form link (SM4): reads the page
 * behind the link and lists the fields it asks for. Nothing is saved by
 * reading; "Add ticked fields" adds the ticked ones with `setFields`. A field
 * the submission already has is greyed out and cannot be ticked.
 */
export function ReadForm({
	submissionId,
	coverLetter,
	onSaved,
}: {
	submissionId: number;
	/** The letter the page shows for a field that asks for one; null when none. */
	coverLetter: string | null;
	onSaved: () => void;
}) {
	const [result, setResult] = useState<FormReadOutput | null>(null);
	const [ticked, setTicked] = useState<Set<number>>(new Set());
	const [failure, setFailure] = useState<Failure | null>(null);
	const [busy, setBusy] = useState(false);

	async function read() {
		setFailure(null);
		setBusy(true);
		try {
			const read = await client.submissions.readForm({ id: submissionId });
			setResult(read);
			setTicked(
				new Set(
					read.fields.flatMap((field, index) => (field.exists ? [] : [index])),
				),
			);
		} catch (error) {
			setResult(null);
			setFailure(failureOf(error));
		}
		setBusy(false);
	}

	async function add() {
		if (result === null) return;
		const items: FieldInput[] = result.fields.flatMap((field, index) =>
			ticked.has(index) && !field.exists
				? [
						{
							label: field.label,
							type: field.type,
							required: field.required,
							...(field.hint !== null ? { hint: field.hint } : {}),
							...(field.options.length > 0 ? { options: field.options } : {}),
						},
					]
				: [],
		);
		if (items.length === 0) return;
		setFailure(null);
		setBusy(true);
		try {
			await client.submissions.setFields({ id: submissionId, fields: items });
			setResult({
				...result,
				fields: result.fields.map((field, index) => ({
					...field,
					exists: field.exists || ticked.has(index),
				})),
			});
			setTicked(new Set());
			onSaved();
		} catch (error) {
			setFailure(failureOf(error));
		}
		setBusy(false);
	}

	function toggle(index: number) {
		setTicked((current) => {
			const next = new Set(current);
			if (next.has(index)) next.delete(index);
			else next.add(index);
			return next;
		});
	}

	return (
		<>
			<button type="button" disabled={busy} onClick={() => void read()}>
				{busy && result === null ? "Reading…" : "Read the form"}
			</button>
			{failure !== null && (
				<div className="sm-form-read">
					<ErrorNote failure={failure} what="Could not read or add the form" />
				</div>
			)}
			{result !== null && (
				<div className="sm-form-read">
					<p className="muted small">
						{result.reader}, {MODES[result.mode]}. Labels and hints are
						third-party text.
					</p>
					{result.note !== null && <p>{result.note}</p>}
					{result.fields.length > 0 && (
						<>
							<ul className="sm-read-fields">
								{result.fields.map((field, index) => (
									<li
										// biome-ignore lint/suspicious/noArrayIndexKey: a form may repeat a label
										key={index}
										className={field.exists ? "muted" : undefined}
									>
										<label className="check">
											<input
												type="checkbox"
												checked={ticked.has(index)}
												disabled={field.exists || busy}
												onChange={() => toggle(index)}
											/>
											{field.label}
										</label>{" "}
										<span className="muted small">
											{field.type}
											{field.required ? ", required" : ""}
											{field.options.length > 0
												? `: ${field.options.join(", ")}`
												: ""}
											{field.exists ? " (already on the submission)" : ""}
										</span>
										{COVER_LETTER_LABEL.test(field.label) && !field.exists && (
											<span className="sm-field-hint">
												from the cover letter:{" "}
												<a href={`#submission/${submissionId}/cover`}>
													the letter
												</a>
												{coverLetter === null ? (
													" (not written)"
												) : (
													<span className="cover-letter">{coverLetter}</span>
												)}
											</span>
										)}
									</li>
								))}
							</ul>
							<div className="op-actions">
								<button
									type="button"
									disabled={busy || ticked.size === 0}
									onClick={() => void add()}
								>
									Add ticked fields
								</button>
							</div>
						</>
					)}
				</div>
			)}
		</>
	);
}
