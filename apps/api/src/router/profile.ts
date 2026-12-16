import {
	AI_CALLERS,
	type ProfileEntry,
	type StartedBy,
	type StoryView,
} from "@exporter/contract";
import { cvItems } from "@exporter/cv";
import {
	deleteEntry,
	deleteStory,
	type EntryItem,
	exportYaml,
	FieldInputError,
	getEntry,
	listEntries,
	listStories,
	type Origin,
	parseYaml,
	reviewEntries,
	reviewStories,
	type StoredEntry,
	type StoredStory,
	StoryRefusal,
	setEntries,
	setStory,
	valueText,
	YamlError,
} from "@exporter/profile";
import { dayBounds } from "@exporter/study";
import { submissions } from "@exporter/submissions";
import { ORPCError } from "@orpc/server";
import { inArray } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { os } from "./base.ts";

export type ProfileDeps = {
	db: PostgresJsDatabase;
	now: () => Date;
	/** The app's time zone: an AI caller's daily story cap counts per local day. */
	timeZone: string;
};

/** The most problems a story refusal's `data.problems` carries; `data.more` counts the rest. */
const DATA_PROBLEMS = 100;

/** A story write refused: every problem, in the study gates' shape (ST6). */
function storyRefused(name: string, error: StoryRefusal) {
	const { problems } = error;
	return new ORPCError("BAD_REQUEST", {
		message: `Refused "${name}": ${problems.length} ${problems.length === 1 ? "problem" : "problems"}. Fix these and send the story again:\n${problems
			.slice(0, 20)
			.map((p) => `- ${p.path}: ${p.message}`)
			.join("\n")}`,
		data: {
			reason: "story_refused",
			problems: problems.slice(0, DATA_PROBLEMS),
			more: Math.max(0, problems.length - DATA_PROBLEMS),
		},
	});
}

/** Runs a story call, turning a `StoryRefusal` into its oRPC error. */
async function story<T>(name: string, run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		if (error instanceof StoryRefusal) throw storyRefused(name, error);
		throw error;
	}
}

export function toStoryRow(row: StoredStory): StoryView {
	return {
		id: row.id,
		title: row.title,
		situation: row.situation,
		task: row.task,
		action: row.action,
		result: row.result,
		competencies: row.competencies,
		cvItemId: row.cvItemId,
		origin: row.origin,
		originNote: row.originNote,
		reviewed: row.reviewedAt !== null,
		reviewedAt: row.reviewedAt?.toISOString() ?? null,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

/** Who wrote an entry: everyone but the page and the CLI is AI (an agent too). */
function originOf(startedBy: StartedBy): Origin {
	return startedBy === "page" || startedBy === "cli" ? "user" : "ai";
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

export function profileRouter({ db, now, timeZone }: ProfileDeps) {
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
				// Chat, MCP and agents are held to the review rule.
				protectReviewed: AI_CALLERS.includes(startedBy),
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

		listStories: os.profile.listStories.handler(async ({ input }) => ({
			stories: (
				await listStories(db, {
					reviewed:
						input.reviewed === undefined ? undefined : input.reviewed === "yes",
				})
			).map(toStoryRow),
		})),

		setStory: os.profile.setStory.handler(({ input, context }) =>
			story("profile.setStory", async () => {
				const at = now();
				return {
					story: toStoryRow(
						await setStory(db, input, {
							origin: originOf(context.startedBy),
							now: at,
							dayStart: dayBounds(at, timeZone).start,
							cvItemsFound: async (ids) =>
								(
									await db
										.select({ id: cvItems.id })
										.from(cvItems)
										.where(inArray(cvItems.id, ids))
								).map((r) => r.id),
						}),
					),
				};
			}),
		),

		deleteStory: os.profile.deleteStory.handler(({ input, context }) =>
			story("profile.deleteStory", async () => {
				if (
					!(await deleteStory(db, input.id, {
						origin: originOf(context.startedBy),
					}))
				)
					throw notFound("story", input.id);
				return {};
			}),
		),

		reviewStory: os.profile.reviewStory.handler(({ input }) =>
			story("profile.reviewStory", async () => ({
				stories: (await reviewStories(db, input.ids, now())).map(toStoryRow),
			})),
		),
	};
}
