import { useState } from "react";
import { type Failure, failureOf } from "../../client.ts";

/**
 * What a group of controls is doing: which calls are in flight, and the
 * failure each control last had, so an error shows next to the control that
 * caused it. A control is named by a key of the caller's choosing.
 */
export function useActions() {
	const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
	const [failures, setFailures] = useState<Readonly<Record<string, Failure>>>(
		{},
	);

	const setFailure = (key: string, failure: Failure | null) =>
		setFailures((previous) => {
			const { [key]: _gone, ...rest } = previous;
			return failure === null ? rest : { ...rest, [key]: failure };
		});

	/** Runs `call` for `key`; true when it did not throw. */
	async function run(key: string, call: () => Promise<unknown>) {
		setBusy((previous) => new Set(previous).add(key));
		setFailure(key, null);
		try {
			await call();
			return true;
		} catch (error) {
			setFailure(key, failureOf(error));
			return false;
		} finally {
			setBusy((previous) => {
				const next = new Set(previous);
				next.delete(key);
				return next;
			});
		}
	}

	return {
		isBusy: (key: string) => busy.has(key),
		failure: (key: string): Failure | null => failures[key] ?? null,
		setFailure,
		run,
	};
}

export type Actions = ReturnType<typeof useActions>;

/** A failure for a value typed wrong, before any call is made. */
export function inputFailure(error: unknown): Failure {
	return {
		code: "INVALID_INPUT",
		status: null,
		message: error instanceof Error ? error.message : String(error),
		refusal: null,
	};
}
