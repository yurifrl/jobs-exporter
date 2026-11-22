import type { ProfileEntry, StartedBy } from "@exporter/contract";
import {
	deleteEntry,
	type EntryItem,
	exportYaml,
	FieldInputError,
	getEntry,
	listEntries,
	type Origin,
	parseYaml,
	reviewEntries,
	type StoredEntry,
	setEntries,
	valueText,
	YamlError,
} from "@exporter/profile";
import { submissions } from "@exporter/submissions";
import { ORPCError } from "@orpc/server";
import { inArray } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { os } from "./base.ts";

export type ProfileDeps = {
	db: PostgresJsDatabase;
	now: () => Date;
};

/** Who wrote an entry: the callers the API sets itself, and a schedule, are AI. */
function originOf(startedBy: StartedBy): Origin {
	return startedBy === "page" || startedBy === "cli" ? "yuri" : "ai";
}

function notFound(what: string, id: number): ORPCError<"NOT_FOUND", unknown> {
	return new ORPCError("NOT_FOUND", { message: `No ${what} with ID ${id}` });
}

function toEntry(entry: StoredEntry): ProfileEntry {
	return {
		id: entry.id,
		key: entry.key,
		section: entry.section,
		label: entry.label,
		type: entry.type,
		position: entry.position,
		value: entry.value,
		valueText: valueText(entry.type, entry.value),
		origin: entry.origin,
		originNote: entry.originNote,
		sourceSubmissionId: entry.sourceSubmissionId,
		reviewed: entry.reviewedAt !== null,
		reviewedAt: entry.reviewedAt?.toISOString() ?? null,
		createdAt: entry.createdAt.toISOString(),
		updatedAt: entry.updatedAt.toISOString(),
	};
}

export function profileRouter({ db, now }: ProfileDeps) {
	/** `profile.set` and `profile.importYaml` apply items the same way. */
	async function apply(items: readonly EntryItem[], startedBy: StartedBy) {
		const sources = [
			...new Set(
				items.flatMap((item) =>
					typeof item.sourceSubmissionId === "number"
						? [item.sourceSubmissionId]
						: [],
				),
			),
		];
		if (sources.length > 0) {
			const found = await db
				.select({ id: submissions.id })
				.from(submissions)
				.where(inArray(submissions.id, sources));
			const missing = sources.find((id) => !found.some((row) => row.id === id));
			if (missing !== undefined) throw notFound("submission", missing);
		}
		try {
			const { entries, skipped } = await setEntries(db, items, {
				origin: originOf(startedBy),
				// Only callers the API sets itself are held to the review rule.
				protectReviewed: startedBy === "mcp" || startedBy === "chat",
				now: now(),
			});
			return {
				entries: entries.map(toEntry),
				skipped,
			};
		} catch (error) {
			if (error instanceof FieldInputError) {
				throw new ORPCError("BAD_REQUEST", { message: error.message });
			}
			throw error;
		}
	}

	return {
		list: os.profile.list.handler(async ({ input }) => {
			const entries = await listEntries(db, {
				section: input.section,
				reviewed:
					input.reviewed === undefined ? undefined : input.reviewed === "yes",
			});
			return { entries: entries.map(toEntry) };
		}),

		get: os.profile.get.handler(async ({ input }) => {
			const entry = await getEntry(db, input.id);
			if (!entry) throw notFound("profile entry", input.id);
			return toEntry(entry);
		}),

		set: os.profile.set.handler(({ input, context }) =>
			apply(input.entries, context.startedBy),
		),

		delete: os.profile.delete.handler(async ({ input }) => {
			if (!(await deleteEntry(db, input.id))) {
				throw notFound("profile entry", input.id);
			}
			return {};
		}),

		review: os.profile.review.handler(async ({ input }) => {
			const { entries, missing } = await reviewEntries(db, input.ids, now());
			if (missing[0] !== undefined) throw notFound("profile entry", missing[0]);
			return { entries: entries.map(toEntry) };
		}),

		exportYaml: os.profile.exportYaml.handler(async () => ({
			text: exportYaml(await listEntries(db)),
		})),

		importYaml: os.profile.importYaml.handler(async ({ input, context }) => {
			let items: EntryItem[];
			try {
				items = parseYaml(input.text);
			} catch (error) {
				if (error instanceof YamlError) {
					throw new ORPCError("BAD_REQUEST", { message: error.message });
				}
				throw error;
			}
			return apply(items, context.startedBy);
		}),
	};
}
