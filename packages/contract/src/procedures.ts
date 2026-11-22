import {
	type AnyContractProcedure,
	type AnyContractRouter,
	isContractProcedure,
} from "@orpc/contract";
import { type Effect, isEffect } from "./effect.ts";

export type ListedProcedure = {
	/** Position in the contract, e.g. `["searches", "list"]`. */
	path: string[];
	/** The path joined with dots, e.g. `searches.list`. */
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
