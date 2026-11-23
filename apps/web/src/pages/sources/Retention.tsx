import type { Retention as RetentionData } from "@exporter/contract";
import { useEffect, useState } from "react";
import { client } from "../../client.ts";
import { ErrorNote, formatNumber } from "../../components/ui.tsx";
import { inputFailure, useActions } from "./useActions.ts";

/**
 * The page's one retention setting (days a raw row may go unseen) and a
 * button that expires what is already past it.
 */
export function Retention({
	retention,
	onChanged,
}: {
	retention: RetentionData | null;
	/** Called after a write, so the source counts are read again. */
	onChanged: () => void;
}) {
	const actions = useActions();
	const [days, setDays] = useState("");
	const [swept, setSwept] = useState<string | null>(null);
	useEffect(() => {
		if (retention !== null) setDays(String(retention.ttlDays));
	}, [retention]);

	async function save() {
		const value = Number(days);
		if (!Number.isInteger(value) || value < 1 || value > 365) {
			actions.setFailure(
				"ttl",
				inputFailure(new Error("Days must be a whole number from 1 to 365.")),
			);
			return;
		}
		if (
			await actions.run("ttl", () =>
				client.retention.update({ ttlDays: value }),
			)
		) {
			onChanged();
		}
	}

	async function sweep() {
		setSwept(null);
		let message = "";
		const ok = await actions.run("sweep", async () => {
			const result = await client.retention.sweep({});
			message =
				result.total === 0
					? "Nothing expired."
					: `Expired ${formatNumber(result.total)} raw rows (${result.bySource
							.map((row) => `${row.source} ${formatNumber(row.expired)}`)
							.join(", ")}).`;
		});
		if (ok) {
			setSwept(message);
			onChanged();
		}
	}

	return (
		<div className="retention">
			<form
				className="inline-form"
				onSubmit={(event) => {
					event.preventDefault();
					void save();
				}}
			>
				<label className="inline-label">
					Raw rows expire after
					<input
						className="narrow"
						type="number"
						min={1}
						max={365}
						value={days}
						disabled={retention === null}
						onChange={(e) => setDays(e.target.value)}
					/>
					days unseen
				</label>
				<button
					type="submit"
					aria-label="Save retention days"
					disabled={
						retention === null ||
						actions.isBusy("ttl") ||
						days === String(retention.ttlDays)
					}
				>
					{actions.isBusy("ttl") ? "Saving…" : "Save"}
				</button>
				<button
					type="button"
					disabled={actions.isBusy("sweep")}
					onClick={() => void sweep()}
				>
					{actions.isBusy("sweep") ? "Sweeping…" : "Sweep now"}
				</button>
				<span className="muted small">
					Kept rows and rows with a submission never expire.
				</span>
			</form>
			{swept !== null && <p className="good small">{swept}</p>}
			{(["ttl", "sweep"] as const).map((key) => {
				const failure = actions.failure(key);
				return failure === null ? null : (
					<ErrorNote
						key={key}
						failure={failure}
						what={
							key === "ttl" ? "Could not save the setting" : "Could not sweep"
						}
					/>
				);
			})}
		</div>
	);
}
