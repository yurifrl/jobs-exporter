import {
	type AnyContractProcedure,
	type AnyContractRouter,
	isContractProcedure,
} from "@orpc/contract";
import * as z from "zod";
import { type Effect, isEffect } from "./effect.ts";

export type ListedProcedure = {
	/** Position in the contract, e.g. `["filters", "list"]`. */
	path: string[];
	/** The path joined with dots, e.g. `filters.list`. */
	name: string;
	procedure: AnyContractProcedure;
};

/** Every procedure in a contract router, depth first, in declaration order. */
export function listProcedures(
	router: AnyContractRouter,
	path: string[] = [],
): ListedProcedure[] {
	if (isContractProcedure(router)) {
		return [{ path, name: path.join("."), procedure: router }];
	}
	return Object.entries(router).flatMap(([key, child]) =>
		listProcedures(child as AnyContractRouter, [...path, key]),
	);
}

/** The effect label of a procedure, or `undefined` when it has none. */
export function effectOf(procedure: AnyContractProcedure): Effect | undefined {
	const effect: unknown = procedure["~orpc"].meta.effect;
	return isEffect(effect) ? effect : undefined;
}

/**
 * Every operation by name, and whether only a person may call it
 * (`attendedOnly`). What an agent file's tools are checked against.
 */
export function operationsByName(
	router: AnyContractRouter,
): Map<string, { attendedOnly: boolean }> {
	return new Map(
		listProcedures(router).map(({ name, procedure }) => {
			const meta: { attendedOnly?: boolean } = procedure["~orpc"].meta;
			return [name, { attendedOnly: meta.attendedOnly === true }];
		}),
	);
}

/**
 * An operation as a model's tool sees it: its summary and the JSON Schema of
 * its input. What an agent's tool list is made of, on the local runtime
 * (apps/worker) and in a sandbox (apps/substrate). Undefined for a name that
 * is not an operation.
 */
export function operationTool(
	router: AnyContractRouter,
	name: string,
): { description: string; inputSchema: Record<string, unknown> } | undefined {
	const listed = listProcedures(router).find((each) => each.name === name);
	if (listed === undefined) return undefined;
	const orpc = listed.procedure["~orpc"];
	const schema = z.toJSONSchema(orpc.inputSchema as z.ZodType, {
		io: "input",
		unrepresentable: "any",
	});
	const { $schema: _draft, ...inputSchema } = schema;
	return {
		description: orpc.route.summary ?? name,
		inputSchema: inputSchema as Record<string, unknown>,
	};
}
