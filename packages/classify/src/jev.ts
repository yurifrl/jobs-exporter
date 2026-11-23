// The second tier of the classifier (D70, proposed): Jev, TypeSafe AI's
// classification model, reached through OpenRouter (`OPENROUTER_API_KEY`;
// OpenRouter serves TypeSafe's System One API, so the TypeSafe SDK is used
// with OpenRouter's base URL). Jev answers typed choice questions about a posting with
// a probability for each choice. It is asked only about the attributes the
// rules left unknown, in one request per posting, and its answer is taken
// only when it is confident. An answer that would drop a role (a region that
// leaves Brazil out, a strict degree) needs more confidence than one that
// keeps it, following the skill's lenient rule.
//
// The posting text is written by a third party. Jev returns one of the
// listed choices and nothing else, so text aimed at a model can at worst
// pick a wrong choice.

import {
	type ChoiceQuestion,
	choice,
	type Fetch,
	type Questions,
	TypeSafeClient,
} from "@typesafe-ai/sdk";
import type {
	Attribute,
	Classification,
	ClassifyInput,
	DegreeLevel,
	HiringModel,
	RemoteScope,
	RoleFamily,
	Seniority,
	Workplace,
} from "./attributes.ts";
import { withBrazilVerdict } from "./rules.ts";

/** OpenRouter's model ID, pinned, so a model change is a code change that bumps `CLASSIFIER_VERSION`. */
export const JEV_MODEL = "typesafe/jev-1.14";

/** OpenRouter's root for the TypeSafe SDK, which adds `/v1/systemone`. */
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api";

/** Below this, an answer is ignored and the attribute stays unknown. */
export const MIN_CONFIDENCE = 0.6;
/** For answers that would drop a role. */
export const MIN_CONFIDENCE_TO_DROP = 0.85;

/** The most description sent, well under Jev's 32,000-token limit per question. */
const MAX_DESCRIPTION = 24_000;

/** What the classifier needs from a TypeSafe client; tests pass a fake. */
export type Jev = {
	systemOne(request: {
		state: Record<string, string>;
		questions: Questions;
		model?: string;
	}): PromiseLike<{
		model: string;
		answers: Readonly<Record<string, unknown>>;
		usage: { input_tokens: number | null };
	}>;
};

/**
 * A TypeSafe SDK client pointed at OpenRouter, with an OpenRouter key
 * (`OPENROUTER_API_KEY`). Everything is passed explicitly, so the SDK's own
 * `TYPESAFE_*` variables are never read.
 */
export function createJev(options: {
	apiKey: string;
	/** Replaces the network in tests. */
	fetch?: Fetch;
}): Jev {
	return new TypeSafeClient({
		apiKey: options.apiKey,
		baseURL: OPENROUTER_BASE_URL,
		defaultModel: JEV_MODEL,
		timeout: 20_000,
		// OpenRouter documents plain JSON bodies; the SDK would send zstd.
		compression: false,
		// A few retries with the SDK's backoff (it honours `retry-after`).
		retry: { maxRetries: 3 },
		// biome-ignore lint/style/noRestrictedGlobals: the SDK's HTTP client for OpenRouter; the access rule covers job sites, not this provider call.
		fetch: rereadable(options.fetch ?? fetch),
	});
}

/**
 * Works around the TypeSafe SDK (0.7.0) on Bun, where the worker runs (D58).
 * For every response the SDK takes a reader on a clone's body and on the
 * body itself, releases them, then reads the text; Bun counts a body as used
 * once a reader was taken, so the SDK throws "Body already used" (found in
 * the first real run, 2026-11-22: 8 of 10 requests failed so). This reads
 * each response once and gives the SDK one it can read as often as it
 * likes. Node does not need it; it does no harm there.
 */
export function rereadable(inner: Fetch): Fetch {
	return async (input, init) => {
		const response = await inner(input, init);
		return bufferedResponse(await response.text(), response);
	};
}

/**
 * A response whose body is a string read already: no stream, readable as
 * often as asked. The members are defined on the instance (not a subclass),
 * because Bun's and the DOM's typings disagree on whether they are methods.
 */
function bufferedResponse(text: string, from: Response): Response {
	const response = new Response(null, {
		status: from.status,
		statusText: from.statusText,
		headers: from.headers,
	});
	Object.defineProperties(response, {
		body: { get: () => null },
		bodyUsed: { get: () => false },
		text: { value: async () => text },
		json: { value: async () => JSON.parse(text) },
		clone: { value: () => response },
	});
	return response;
}

/** One question, and how a confident answer changes the classification. */
type Ask = {
	question: ChoiceQuestion;
	/** Turns an answer (one of the question's labels) into values; null keeps it unknown. */
	apply: (label: string) => Partial<Classification> | null;
	/** The labels that would drop a role, which need more confidence. */
	drops: readonly string[];
};

const NOT_STATED = "The posting does not say";

/** A choice question with a "not stated" way out added to its labels. */
function ask<T extends string>(
	instructions: string,
	criteria: Record<T, string>,
	apply: (label: T) => Partial<Classification> | null,
	drops: readonly NoInfer<T>[] = [],
): Ask {
	const labels = new Set<string>(Object.keys(criteria));
	return {
		question: choice(instructions, { ...criteria, not_stated: NOT_STATED }),
		apply: (label) => (labels.has(label) ? apply(label as T) : null),
		drops,
	};
}

const SCOPES: Record<string, RemoteScope> = {
	worldwide: "worldwide",
	americas: "americas",
	latam: "latam",
	brazil: "brazil-ok",
	us: "us-only",
	europe: "eu-only",
	other: "other",
};

const ZONES: Record<string, [number, number]> = {
	americas: [-8, -3],
	us: [-8, -5],
	europe: [0, 2],
	asia_pacific: [5.5, 12],
	any: [-12, 14],
};

/** The questions for the attributes a classification leaves unknown. */
function questionsFor(c: Classification): Partial<Record<Attribute, Ask>> {
	const questions: Partial<Record<Attribute, Ask>> = {};
	if (c.workplace === "unknown") {
		questions.workplace = ask(
			"Where is the work of this job done?",
			{
				remote: "Fully remote: from home, wherever the company allows",
				hybrid: "Some days a week in an office",
				onsite: "At an office or site every day",
			},
			(label) => ({ workplace: label as Workplace }),
		);
	}
	if (
		c.remoteScope === "unknown" &&
		c.workplace !== "onsite" &&
		c.workplace !== "hybrid"
	) {
		questions.remoteScope = ask(
			"From which countries can the company hire for this job, going only by what the posting says plainly?",
			{
				worldwide: "Anywhere in the world",
				americas: "Anywhere in North, Central and South America",
				latam: "Latin America",
				brazil: "Brazil is named as a place it hires from",
				us: "Only people who live in, or are authorized to work in, the United States",
				europe: "Only people in Europe or the United Kingdom",
				other: "Only certain other countries, and Brazil is not one of them",
			},
			(label) => {
				const scope = SCOPES[label];
				return scope ? { remoteScope: scope } : null;
			},
			["us", "europe", "other"],
		);
	}
	if (c.degree === "unknown") {
		questions.degree = ask(
			"Does the job require a university degree?",
			{
				strict: "A degree is required, and experience cannot replace it",
				soft: "A degree is asked for, but equivalent experience is accepted, or a degree is only preferred",
				none: "No degree is asked for",
			},
			(label) => ({ degree: label as DegreeLevel }),
			["strict"],
		);
	}
	if (c.hiringModel === "unknown") {
		questions.hiringModel = ask(
			"How will the person be hired?",
			{
				employee: "As the company's own employee",
				contractor: "As an independent contractor or freelancer",
				eor: "Through an employer of record, such as Deel, Remote.com or Oyster",
			},
			(label) => ({ hiringModel: label as HiringModel }),
		);
	}
	if (c.seniority === "unknown") {
		questions.seniority = ask(
			"What seniority level is this job?",
			{
				intern: "Intern or trainee",
				junior: "Junior or entry level, up to about 2 years of experience",
				mid: "Mid level, about 2 to 5 years of experience",
				senior: "Senior, about 5 to 8 years of experience",
				staff: "Staff, beyond senior, leading across teams",
				principal: "Principal or architect",
				lead: "Tech lead or team lead",
				manager: "People manager",
				director: "Director, head of a department, or executive",
			},
			(label) => ({ seniority: label as Seniority }),
		);
	}
	if (c.roleFamily === "other") {
		questions.roleFamily = ask(
			"Which kind of job is this?",
			{
				sre: "Site reliability engineering",
				platform: "Platform engineering or developer experience",
				devops: "DevOps, build and release",
				infrastructure: "Cloud or infrastructure engineering",
				"ai-infra":
					"Infrastructure for AI, machine learning models or AI agents",
				security: "Security engineering",
				data: "Data engineering or databases",
				ml: "Machine learning or AI engineering",
				backend: "Backend or general software engineering",
				fullstack: "Full-stack engineering",
				frontend: "Frontend engineering",
				mobile: "Mobile engineering",
				qa: "Quality assurance or test engineering",
				other: "Not an engineering job, or none of these",
			},
			(label) => ({ roleFamily: label as RoleFamily }),
		);
	}
	if (c.tzMin === null) {
		questions.timezone = ask(
			"Which working time zones does the job ask for?",
			{
				americas: "Time zones of the Americas",
				us: "United States time zones",
				europe: "European or African time zones",
				asia_pacific: "Asian or Pacific time zones",
				any: "Any time zone",
			},
			(label) => {
				const zone = ZONES[label];
				return zone ? { tzMin: zone[0], tzMax: zone[1] } : null;
			},
		);
	}
	return questions;
}

/** The attributes Jev would be asked about. Empty means Jev has nothing to add. */
export function unknownAttributes(c: Classification): Attribute[] {
	return Object.keys(questionsFor(c)) as Attribute[];
}

type ChoiceAnswer = { choice: string; confidence: number };

function isChoiceAnswer(value: unknown): value is ChoiceAnswer {
	if (typeof value !== "object" || value === null) return false;
	const answer = value as Record<string, unknown>;
	return (
		typeof answer.choice === "string" && typeof answer.confidence === "number"
	);
}

export type Refined = {
	classification: Classification;
	/** The attributes Jev was asked about. */
	asked: Attribute[];
	/** The attributes whose value came from Jev. */
	answered: Attribute[];
	/** The model that answered, or null when nothing was asked. */
	model: string | null;
	inputTokens: number;
};

/**
 * Asks Jev about what the rules left unknown and merges its confident
 * answers. Throws when the request fails; the caller keeps the rules'
 * answer and tries again later.
 */
export async function refineWithJev(
	input: ClassifyInput,
	classification: Classification,
	jev: Jev,
): Promise<Refined> {
	const asks = questionsFor(classification);
	const asked = Object.keys(asks) as Attribute[];
	if (asked.length === 0) {
		return { classification, asked, answered: [], model: null, inputTokens: 0 };
	}
	const questions: Questions = {};
	for (const attribute of asked) {
		const a = asks[attribute];
		if (a) questions[attribute] = a.question;
	}
	const response = await jev.systemOne({
		model: JEV_MODEL,
		state: {
			title: input.title,
			company: input.company,
			location: input.locationText ?? "",
			description: input.description.slice(0, MAX_DESCRIPTION),
		},
		questions,
	});

	let next: Classification = {
		...classification,
		evidence: { ...classification.evidence },
		by: { ...classification.by },
		confidence: { ...classification.confidence },
	};
	const answered: Attribute[] = [];
	for (const attribute of asked) {
		const a = asks[attribute];
		const answer = response.answers[attribute];
		if (!a || !isChoiceAnswer(answer) || answer.choice === "not_stated") {
			continue;
		}
		const needed = a.drops.includes(answer.choice)
			? MIN_CONFIDENCE_TO_DROP
			: MIN_CONFIDENCE;
		if (answer.confidence < needed) continue;
		const change = a.apply(answer.choice);
		if (!change) continue;
		next = { ...next, ...change };
		next.by[attribute] = "jev";
		next.confidence[attribute] = Math.round(answer.confidence * 1000) / 1000;
		next.evidence[attribute] =
			`Jev (${response.model}) chose "${answer.choice}" with confidence ${answer.confidence.toFixed(2)}`;
		answered.push(attribute);
	}
	return {
		classification: withBrazilVerdict(next),
		asked,
		answered,
		model: response.model,
		inputTokens: response.usage.input_tokens ?? 0,
	};
}
