import {
	addPerson,
	companyNameKey,
	createCompany,
	deleteCompany,
	deletePerson,
	EmptyCompanyNameError,
	getCompany,
	getPerson,
	listCompanies,
	listPeople,
	type Company as StoredCompany,
	type Person as StoredPerson,
	updateCompany,
	updatePerson,
} from "@exporter/companies";
import {
	COMPANY_SUBMISSIONS_CAP,
	type Company,
	type Person,
	type SubmissionSummary,
} from "@exporter/contract";
import {
	clearCompany,
	clearPeople,
	listCompanySubmissions,
	type SubmissionSummary as StoredSummary,
} from "@exporter/submissions";
import { ORPCError } from "@orpc/server";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { os } from "./base.ts";

export type CompaniesDeps = {
	db: PostgresJsDatabase;
	now: () => Date;
};

function notFound(what: string, id: number): ORPCError<"NOT_FOUND", unknown> {
	return new ORPCError("NOT_FOUND", { message: `No ${what} with ID ${id}` });
}

/** Another company has the same normalised name; `existingId` says which. */
function nameTaken(
	name: string | undefined,
	existingId: number,
): ORPCError<"CONFLICT", { existingId: number }> {
	return new ORPCError("CONFLICT", {
		message: `A company with the same normalised name${name === undefined ? "" : ` as "${name}"`} already exists, with ID ${existingId}`,
		data: { existingId },
	});
}

/** An empty name key is a bad input; anything else is not ours to translate. */
function badName(error: unknown): unknown {
	return error instanceof EmptyCompanyNameError
		? new ORPCError("BAD_REQUEST", { message: error.message })
		: error;
}

export function toCompany(row: StoredCompany): Company {
	return {
		id: row.id,
		name: row.name,
		website: row.website,
		linkedinUrl: row.linkedinUrl,
		description: row.description,
		notes: row.notes,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

export function toPerson(row: StoredPerson): Person {
	return {
		id: row.id,
		companyId: row.companyId,
		name: row.name,
		role: row.role,
		linkedinUrl: row.linkedinUrl,
		email: row.email,
		message: row.message,
		notes: row.notes,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

function toSummary(row: StoredSummary): SubmissionSummary {
	return {
		id: row.id,
		postingId: row.postingId,
		companyId: row.companyId,
		title: row.title,
		companyName: row.companyName,
		formUrl: row.formUrl,
		currentStage: row.currentStage,
		stageEnteredAt: row.stageEnteredAt.toISOString(),
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

export function companiesRouter({ db, now }: CompaniesDeps) {
	return {
		create: os.companies.create.handler(async ({ input }) => {
			let result: Awaited<ReturnType<typeof createCompany>>;
			try {
				result = await createCompany(db, input, now());
			} catch (error) {
				throw badName(error);
			}
			if ("existingId" in result)
				throw nameTaken(input.name, result.existingId);
			return toCompany(result.company);
		}),

		get: os.companies.get.handler(async ({ input }) => {
			const company = await getCompany(db, input.id);
			if (!company) throw notFound("company", input.id);
			const [people, listed] = await Promise.all([
				listPeople(db, company.id),
				listCompanySubmissions(db, company.id, COMPANY_SUBMISSIONS_CAP),
			]);
			return {
				...toCompany(company),
				people: people.map(toPerson),
				submissions: listed.submissions.map(toSummary),
				submissionsTotal: listed.total,
			};
		}),

		list: os.companies.list.handler(async ({ input }) => {
			let key: string | undefined;
			try {
				key = input.name === undefined ? undefined : companyNameKey(input.name);
			} catch (error) {
				throw badName(error);
			}
			const { companies, total } = await listCompanies(db, {
				key,
				page: input.page,
				limit: input.limit,
			});
			return {
				companies: companies.map(toCompany),
				page: input.page,
				limit: input.limit,
				total,
			};
		}),

		update: os.companies.update.handler(async ({ input }) => {
			const { id, ...changes } = input;
			let result: Awaited<ReturnType<typeof updateCompany>>;
			try {
				result = await updateCompany(db, id, changes, now());
			} catch (error) {
				throw badName(error);
			}
			if (!result) throw notFound("company", id);
			if ("existingId" in result)
				throw nameTaken(changes.name, result.existingId);
			return toCompany(result.company);
		}),

		// The packages do not import each other and the test database has no
		// cross-package keys, so the links are cleared here, in one transaction.
		delete: os.companies.delete.handler(async ({ input }) => {
			const deleted = await db.transaction(async (tx) => {
				const people = await listPeople(tx, input.id);
				await clearPeople(
					tx,
					people.map((person) => person.id),
				);
				await clearCompany(tx, input.id);
				return deleteCompany(tx, input.id);
			});
			if (!deleted) throw notFound("company", input.id);
			return {};
		}),

		addPerson: os.companies.addPerson.handler(async ({ input }) => {
			if (!(await getCompany(db, input.id))) {
				throw notFound("company", input.id);
			}
			const { id, ...person } = input;
			return toPerson(await addPerson(db, id, person, now()));
		}),

		updatePerson: os.companies.updatePerson.handler(async ({ input }) => {
			const { id, personId, ...changes } = input;
			const person = await updatePerson(db, id, personId, changes, now());
			if (!person) throw notFound(`person of company ${id}`, personId);
			return toPerson(person);
		}),

		deletePerson: os.companies.deletePerson.handler(async ({ input }) => {
			const { id, personId } = input;
			const person = await getPerson(db, personId);
			if (!person || person.companyId !== id) {
				throw notFound(`person of company ${id}`, personId);
			}
			await db.transaction(async (tx) => {
				await clearPeople(tx, [personId]);
				await deletePerson(tx, id, personId);
			});
			return {};
		}),
	};
}
