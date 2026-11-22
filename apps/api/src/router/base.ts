import { contract, type StartedBy } from "@exporter/contract";
import { ATTENDED } from "@exporter/runs";
import { implement, ORPCError } from "@orpc/server";

/** What every procedure receives from the adapter that called it. */
export type ApiContext = {
	startedBy: StartedBy;
};

/** The contract's implementer. Every handler is built from this. */
export const os = implement(contract).$context<ApiContext>();

export type Admission =
	| { ok: true }
	| {
			ok: false;
			/** Why, in words; the error message carries it. */
			reason: string;
			/** A short code for the reason, e.g. `no_ceiling`; in the error's `data`. */
			code?: string;
	  };

/**
 * Decides whether a `costly` call may run. The API passes the budget check
 * (`budgetGate` in budget.ts, "The spending limit" in the design).
 */
export type Admit = (call: {
	path: readonly string[];
	context: ApiContext;
}) => Admission | Promise<Admission>;

/** Admits no costly call. Tests use it; the router defaults to the budget check. */
export const admitNothing: Admit = () => ({
	ok: false,
	reason: "no spending limit is configured",
});

/**
 * The effect label, enforced: a `costly` procedure runs only when `admit`
 * says so, unless it is marked `billsRecords: false` (a free feed sync) or
 * `admits: "self"` (it runs the budget check per run, `filters.run`). An
 * `attendedOnly` procedure is refused unless the page or the CLI called it (or,
 * with `alsoSchedule`, its own Temporal Schedule).
 * Anything not labelled `read` or `write` counts as costly. Applied to the
 * whole router, so HTTP, MCP and chat all pass through it.
 */
export function effectGate(admit: Admit) {
	return os.middleware(async ({ path, context, procedure, next }) => {
		const { effect, billsRecords, admits, attendedOnly, alsoSchedule } =
			procedure["~orpc"].meta;
		const allowed =
			ATTENDED.includes(context.startedBy) ||
			(alsoSchedule === true && context.startedBy === "schedule");
		if (attendedOnly === true && !allowed) {
			throw new ORPCError("FORBIDDEN", {
				message: `Refused "${path.join(".")}": only the page or the CLI${alsoSchedule === true ? " (or the daily schedule)" : ""} may call it, not ${context.startedBy}`,
				data: { reason: "attended_only" },
			});
		}
		if (
			effect !== "read" &&
			effect !== "write" &&
			billsRecords !== false &&
			admits !== "self"
		) {
			const admission = await admit({ path, context });
			if (!admission.ok) {
				throw new ORPCError("FORBIDDEN", {
					message: `Refused "${path.join(".")}": ${admission.reason}`,
					...(admission.code === undefined
						? {}
						: { data: { reason: admission.code } }),
				});
			}
		}
		return next();
	});
}
