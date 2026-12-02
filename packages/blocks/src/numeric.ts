import type { CheckProps } from "./catalog.ts";

/** The numeric checker (L11): pure, shared by the browser and the API. */
export function checkNumeric(
	answer: CheckProps["answer"],
	typed: string,
): boolean | null {
	const text = typed.trim().replace(",", ".");
	if (text === "") return null;
	const value = Number(text);
	if (!Number.isFinite(value)) return false;
	return Math.abs(value - answer.value) <= answer.tolerance;
}
