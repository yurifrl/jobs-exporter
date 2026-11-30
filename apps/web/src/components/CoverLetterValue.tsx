/**
 * The cover letter a form field asks for, shown as the field's value: read-only
 * in the box a long text sits in, with the way to change it. The letter is
 * written once, in the Cover letter tab, so a field that asks for one shows it
 * rather than an empty box; `onOwn` gives the field its own editor instead, for
 * a value the field carries over the letter (S64).
 */
export function CoverLetterValue({
	submissionId,
	letter,
	onOwn,
}: {
	submissionId: number;
	/** The letter, or null when none is written. */
	letter: string | null;
	/** Asks the row for the field's own editor. */
	onOwn: () => void;
}) {
	const tab = `#submission/${submissionId}/cover`;

	return (
		<>
			{letter !== null && <div className="cover-letter">{letter}</div>}
			<div className="cover-note">
				{letter === null ? (
					<>
						Not written — <a href={tab}>write it</a>
					</>
				) : (
					<a href={tab}>Edit in the Cover letter tab</a>
				)}
				<button type="button" className="sm-small-button" onClick={onOwn}>
					Type your own instead
				</button>
			</div>
		</>
	);
}
