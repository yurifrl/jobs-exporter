import type { CvItem, CvVersion, CvVersionSummary } from "@exporter/contract";
import {
	CvConflictError,
	CvInputError,
	CvNotFoundError,
	createVersion,
	deleteItem,
	deleteVersion,
	exportYaml,
	getVersion,
	importYaml,
	listItems,
	listVersions,
	type PoolItem,
	refreshVersion,
	removeVersionItem,
	renderHtml,
	renderText,
	revisionIds,
	type StoredVersion,
	setItems,
	setVersionItems,
	toCv,
	updateVersion,
	type VersionSummary,
	YamlError,
} from "@exporter/cv";
import { submissions } from "@exporter/submissions";
import { ORPCError } from "@orpc/server";
import { eq, inArray } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { os } from "./base.ts";

export type CvDeps = {
	db: PostgresJsDatabase;
	now: () => Date;
};

function notFound(what: string, id: number): ORPCError<"NOT_FOUND", unknown> {
	return new ORPCError("NOT_FOUND", { message: `No ${what} with ID ${id}` });
}

function toItem(item: PoolItem): CvItem {
	return {
		id: item.id,
		kind: item.kind,
		parentId: item.parentId,
		title: item.title,
		text: item.text,
		link: item.link,
		period: item.period,
		weight: item.weight,
		position: item.position,
		note: item.note,
		archived: item.archived,
		createdAt: item.createdAt.toISOString(),
		updatedAt: item.updatedAt.toISOString(),
	};
}

export function toVersion(version: StoredVersion): CvVersion {
	const { revision } = version;
	return {
		id: version.id,
		name: version.name,
		submissionId: version.submissionId,
		revision: {
			id: revision.id,
			number: revision.number,
			frozen: revision.frozen,
			frozenAt: revision.frozenAt?.toISOString() ?? null,
			note: revision.note,
			skillsTitle: revision.skillsTitle,
			skillsMinWeight: revision.skillsMinWeight,
			projectsTitle: revision.projectsTitle,
			experienceTitle: revision.experienceTitle,
			createdAt: revision.createdAt.toISOString(),
		},
		revisions: version.revisions.map((r) => ({
			id: r.id,
			number: r.number,
			frozen: r.frozen,
			note: r.note,
			createdAt: r.createdAt.toISOString(),
		})),
		items: version.items,
	};
}

function toSummary(version: VersionSummary): CvVersionSummary {
	return { ...version, updatedAt: version.updatedAt.toISOString() };
}

/** Turns what the package refuses into the API's errors. */
async function mapped<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		if (error instanceof CvNotFoundError) {
			throw new ORPCError("NOT_FOUND", { message: error.message });
		}
		if (error instanceof CvConflictError) {
			throw new ORPCError("CONFLICT", { message: error.message });
		}
		if (error instanceof CvInputError || error instanceof YamlError) {
			throw new ORPCError("BAD_REQUEST", { message: error.message });
		}
		throw error;
	}
}

export function cvRouter({ db, now }: CvDeps) {
	/** The version, or the NOT_FOUND for it (and the revision asked for). */
	async function load(id: number, revision?: number): Promise<StoredVersion> {
		const version = await getVersion(db, id, revision);
		if (!version) {
			throw new ORPCError("NOT_FOUND", {
				message:
					revision === undefined
						? `No CV version with ID ${id}`
						: `No revision ${revision} of CV version ${id}`,
			});
		}
		return version;
	}

	async function checkSubmission(id: number | null | undefined) {
		if (typeof id !== "number") return;
		const [found] = await db
			.select({ id: submissions.id })
			.from(submissions)
			.where(eq(submissions.id, id));
		if (!found) throw notFound("submission", id);
	}

	return {
		listItems: os.cv.listItems.handler(async ({ input }) => ({
			items: (
				await listItems(db, { kind: input.kind, archived: input.archived })
			).map(toItem),
		})),

		setItems: os.cv.setItems.handler(({ input }) =>
			mapped(async () => ({
				items: (await setItems(db, input.items, now())).map(toItem),
			})),
		),

		deleteItem: os.cv.deleteItem.handler(async ({ input }) => {
			if (!(await deleteItem(db, input.id))) {
				throw notFound("CV item", input.id);
			}
			return {};
		}),

		listVersions: os.cv.listVersions.handler(async () => ({
			versions: (await listVersions(db)).map(toSummary),
		})),

		getVersion: os.cv.getVersion.handler(async ({ input }) =>
			toVersion(await load(input.id, input.revision)),
		),

		createVersion: os.cv.createVersion.handler(({ input }) =>
			mapped(async () => {
				await checkSubmission(input.submissionId);
				return toVersion(await createVersion(db, input, now()));
			}),
		),

		updateVersion: os.cv.updateVersion.handler(({ input }) =>
			mapped(async () => {
				const { id, ...changes } = input;
				await checkSubmission(changes.submissionId);
				const updated = await updateVersion(db, id, changes, now());
				if (!updated) throw notFound("CV version", id);
				return toVersion(updated);
			}),
		),

		deleteVersion: os.cv.deleteVersion.handler(async ({ input }) => {
			await load(input.id);
			const revisions = await revisionIds(db, input.id);
			const attached = await db
				.select({
					id: submissions.id,
					title: submissions.title,
					companyName: submissions.companyName,
				})
				.from(submissions)
				.where(inArray(submissions.cvRevisionId, revisions));
			if (attached.length > 0) {
				throw new ORPCError("CONFLICT", {
					message: `CV version ${input.id} is attached to ${attached
						.map((s) => `submission ${s.id} (${s.title}, ${s.companyName})`)
						.join(", ")}; detach it first`,
				});
			}
			await deleteVersion(db, input.id);
			return {};
		}),

		setVersionItems: os.cv.setVersionItems.handler(({ input }) =>
			mapped(async () => {
				const version = await setVersionItems(db, input.id, input.items, now());
				if (!version) throw notFound("CV version", input.id);
				return toVersion(version);
			}),
		),

		removeVersionItem: os.cv.removeVersionItem.handler(async ({ input }) => {
			const version = await removeVersionItem(
				db,
				input.id,
				input.itemId,
				now(),
			);
			if (!version) {
				throw new ORPCError("NOT_FOUND", {
					message: `No CV version ${input.id} with item ${input.itemId} in its newest revision`,
				});
			}
			return toVersion(version);
		}),

		refreshVersion: os.cv.refreshVersion.handler(async ({ input }) => {
			const result = await refreshVersion(db, input.id, now());
			if (!result) throw notFound("CV version", input.id);
			return {
				version: toVersion(result.version),
				refreshed: result.refreshed,
				changedUnderOverride: result.changedUnderOverride,
			};
		}),

		exportYaml: os.cv.exportYaml.handler(async ({ input }) => ({
			text: exportYaml(await load(input.id, input.revision)),
		})),

		importYaml: os.cv.importYaml.handler(({ input }) =>
			mapped(async () => {
				const { itemsAdded, version } = await importYaml(
					db,
					input.text,
					{ name: input.name },
					now(),
				);
				return {
					itemsAdded,
					version: version === null ? null : toVersion(version),
				};
			}),
		),

		html: os.cv.html.handler(async ({ input }) => ({
			text: renderHtml(
				toCv(await load(input.id, input.revision)),
				input.template,
			),
		})),

		text: os.cv.text.handler(async ({ input }) => ({
			text: renderText(toCv(await load(input.id, input.revision))),
		})),
	};
}
