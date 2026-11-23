import { useEffect, useState } from "react";
import { client, failureOf } from "../../client.ts";

/**
 * "Bring in the rest of the pool": a confirm. Every pool entry the version
 * lacks is added to it archived, so the CV it generates does not change.
 */
export function BringInDialog({
	versionId,
	versionName,
	count,
	onClose,
	onDone,
}: {
	versionId: number;
	versionName: string;
	/** How many pool entries the version lacks. */
	count: number;
	onClose: () => void;
	/** Called with how many entries were added. */
	onDone: (added: number) => void;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		const close = (event: KeyboardEvent) => {
			if (event.key === "Escape") onClose();
		};
		document.addEventListener("keydown", close);
		return () => document.removeEventListener("keydown", close);
	}, [onClose]);

	async function bringIn() {
		setBusy(true);
		setError(null);
		try {
			const done = await client.cv.addRestOfPool({ id: versionId });
			onDone(done.added);
		} catch (failure) {
			setError(failureOf(failure).message);
			setBusy(false);
		}
	}

	return (
		<div className="cvv-overlay">
			<div
				className="cvv-dialog"
				role="dialog"
				aria-modal="true"
				aria-label="Bring in the rest of the pool"
			>
				<h2>Bring in the rest of the pool</h2>
				<p>
					{count} pool {count === 1 ? "entry is" : "entries are"} not in{" "}
					<b>{versionName}</b>. They come in archived: they sit in the version,
					faded, and the CV it generates does not change. Show one with its
					card.
				</p>
				{error !== null && (
					<p className="field-error" role="alert">
						{error}
					</p>
				)}
				<div className="cvv-dialog-acts">
					<button type="button" onClick={onClose}>
						Cancel
					</button>
					<button
						type="button"
						className="primary"
						disabled={busy}
						onClick={() => void bringIn()}
					>
						{busy ? "Bringing in…" : "Bring in as archived"}
					</button>
				</div>
			</div>
		</div>
	);
}
