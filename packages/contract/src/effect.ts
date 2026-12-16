/**
 * What an operation does to the system. Every procedure in the contract
 * carries exactly one, as oRPC metadata (see `read`, `write`, `costly` in
 * index.ts).
 *
 * - `read`   returns stored data
 * - `write`  changes stored data; logged with who started it
 * - `costly` starts a run that may bill records; admitted only by the budget check
 */
export const EFFECTS = ["read", "write", "costly"] as const;
export type Effect = (typeof EFFECTS)[number];

/** Who started an operation. */
export const STARTED_BY = [
	"page",
	"cli",
	"chat",
	"mcp",
	"schedule",
	"agent",
] as const;
export type StartedBy = (typeof STARTED_BY)[number];

/**
 * The AI callers: chat, MCP and an agent run (SM6). What they write is marked
 * `ai`, and they may not overwrite what the user typed (S40) or reviewed (S18).
 */
export const AI_CALLERS: readonly StartedBy[] = ["chat", "mcp", "agent"];

/** The request header the page and the CLI use to say who they are. */
export const STARTED_BY_HEADER = "x-exporter-started-by";

/** The oRPC metadata every procedure in the contract carries. */
export type OperationMeta = {
	effect: Effect;
	/**
	 * False for a `costly` operation whose runs no provider bills per record
	 * (a sync of a free public feed): the budget check neither refuses nor
	 * counts it. Left out means it may bill records.
	 */
	billsRecords?: boolean;
	/**
	 * `self`: a `costly` operation that runs the budget check itself, per
	 * run, in the transaction that records the run (`filters.run`), so a
	 * refusal leaves a `refused` run. The gate in front lets it through.
	 */
	admits?: "self";
	/**
	 * True for an operation only a person may call: the page and the CLI.
	 * It is not a chat or MCP tool, and the API refuses it from them.
	 */
	attendedOnly?: boolean;
	/**
	 * With `attendedOnly`: the daily Temporal Schedule, which has its own
	 * built workflow for the operation, may call it too (`schedule`). Chat and
	 * MCP still may not.
	 */
	alsoSchedule?: boolean;
};

export function isEffect(value: unknown): value is Effect {
	return (EFFECTS as readonly unknown[]).includes(value);
}

export function isStartedBy(value: unknown): value is StartedBy {
	return (STARTED_BY as readonly unknown[]).includes(value);
}
