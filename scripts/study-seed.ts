// Loads the study fixtures (packages/study/src/fixtures.ts) into a running
// API, for the by-hand checks of the study pages on a throwaway database:
// six sources (a 2025 FOSDEM talk and an InfoQ talk among them), three
// topics, the drill's dataset, 14 cards, the k8s-networking page with its
// FOSDEM clip, a playlist of each mode, an InfoQ reading and its diagram,
// the incident-response page with its drill (ST4), and the sql-indexes page
// with a sql, a manifest and a shell exercise on the incidents table and the
// bastion datasets (ST5), in the order the writing rules give. It runs the
// `jobs` CLI against the given API (started by `cli`) and never touches a
// database itself.
//
//   bun scripts/study-seed.ts --api http://127.0.0.1:4411
//   bun scripts/study-seed.ts --api http://127.0.0.1:4411 --interview
//
// --interview also creates a submission ("Example Bank, Site Reliability
// Engineer", stage interviewing), links both topics to it and sets its
// interview three days from now, so the home shows a countdown and readiness.
//
// It refuses to run without --api, and refuses port 4400 (the real local
// app) unless --i-know is given.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
	FIXTURE_DATASET,
	FIXTURE_DRILL_SOURCE,
	FIXTURE_DRILL_TOPIC,
	FIXTURE_SHELL_DATASET,
	FIXTURE_SOURCES,
	FIXTURE_SQL_DATASET,
	FIXTURE_TOPICS,
	fixtureCards,
	fixtureDiagram,
	fixtureDrillCards,
	fixtureDrillPage,
	fixtureExercisePage,
	fixturePage,
	fixturePlaylists,
	fixtureReading,
} from "../packages/study/src/fixtures.ts";

/** The real local app's port: seeding it needs --i-know. */
export const REAL_PORT = "4400";

export type SeedArgs = { api: string; interview: boolean };

/** The arguments, or the reason they are refused. */
export function parseArgs(
	argv: readonly string[],
): SeedArgs | { error: string } {
	let api: string | undefined;
	let interview = false;
	let iKnow = false;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--api") api = argv[++i];
		else if (arg?.startsWith("--api=")) api = arg.slice("--api=".length);
		else if (arg === "--interview") interview = true;
		else if (arg === "--i-know") iKnow = true;
		else return { error: `unknown argument: ${arg}` };
	}
	if (api === undefined || api === "") {
		return {
			error:
				"--api <url> is required, e.g. --api http://127.0.0.1:4411 (a throwaway API)",
		};
	}
	let url: URL;
	try {
		url = new URL(api);
	} catch {
		return { error: `--api is not a URL: ${api}` };
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		return { error: `--api must be http or https: ${api}` };
	}
	const port = url.port || (url.protocol === "https:" ? "443" : "80");
	if (port === REAL_PORT && !iKnow) {
		return {
			error: `refused: port ${REAL_PORT} is the real local app. Seed a throwaway API, or pass --i-know.`,
		};
	}
	return { api: url.origin, interview };
}

/** Runs one CLI command and returns its JSON result. */
type Call = (
	command: [string, string],
	flags: Record<string, string | number | object>,
) => Promise<unknown>;

const CLI = fileURLToPath(new URL("../apps/cli/src/main.ts", import.meta.url));

/** "companyName" → "--company-name". */
function flagName(key: string): string {
	return `--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
}

/**
 * The `jobs` CLI against `api`: the script opens no connection itself (only
 * packages/sources/src/http.ts and the CLI's API client may), and the CLI
 * says it is started by `cli`.
 */
function cli(api: string): Call {
	return async (command, flags) => {
		const args = [CLI, ...command, "--json"];
		for (const [key, value] of Object.entries(flags)) {
			args.push(
				flagName(key),
				typeof value === "object" ? JSON.stringify(value) : String(value),
			);
		}
		const result = spawnSync(process.execPath, args, {
			env: { ...process.env, EXPORTER_API_URL: api },
			encoding: "utf8",
		});
		if (result.status !== 0) {
			throw new Error(
				`jobs ${command.join(" ")}: ${(result.stderr || result.stdout).trim()}`,
			);
		}
		return JSON.parse(result.stdout);
	};
}

type Source = { id: number; title: string };
type Card = { id: number; topic: string };

export async function seed(args: SeedArgs, call: Call = cli(args.api)) {
	const { sources } = (await call(["study", "putSources"], {
		sources: [...FIXTURE_SOURCES, FIXTURE_DRILL_SOURCE],
	})) as { sources: Source[] };
	const idOf = (title: string | undefined) => {
		const found = sources.find((s) => s.title === title);
		if (!found) throw new Error(`source not created: ${title}`);
		return found.id;
	};
	const primaryK8s = idOf(FIXTURE_SOURCES[0]?.title);
	const primarySql = idOf(FIXTURE_SOURCES[1]?.title);
	const video = idOf(FIXTURE_SOURCES[2]?.title);
	const infoq = idOf(FIXTURE_SOURCES[5]?.title);
	const drillSource = idOf(FIXTURE_DRILL_SOURCE.title);

	let submissionId: number | null = null;
	if (args.interview) {
		const submission = (await call(["submissions", "create"], {
			title: "Site Reliability Engineer",
			companyName: "Example Bank",
		})) as { id: number };
		submissionId = submission.id;
		await call(["submissions", "addStage"], {
			id: submissionId,
			stage: "interviewing",
		});
	}

	await call(["study", "setDemand"], {
		topics: [...FIXTURE_TOPICS, FIXTURE_DRILL_TOPIC].map((topic) => ({
			slug: topic.slug,
			title: topic.title,
			demand:
				submissionId === null
					? []
					: [{ submissionId, quote: `Experience with ${topic.title}.` }],
		})),
	});

	if (submissionId !== null) {
		const at = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
		at.setMinutes(0, 0, 0);
		await call(["study", "setInterview"], {
			submissionId,
			at: at.toISOString(),
		});
	}

	const { dataset } = (await call(["study", "putDataset"], {
		...FIXTURE_DATASET,
	})) as { dataset: { id: number } };
	// ST5: the incidents table and the bastion of the exercises.
	const { dataset: sql } = (await call(["study", "putDataset"], {
		...FIXTURE_SQL_DATASET,
	})) as { dataset: { id: number } };
	const { dataset: shell } = (await call(["study", "putDataset"], {
		...FIXTURE_SHELL_DATASET,
	})) as { dataset: { id: number } };

	const { cards } = (await call(["study", "addCards"], {
		cards: [
			...fixtureCards({ k8s: primaryK8s, sql: primarySql }),
			...fixtureDrillCards(drillSource),
		],
	})) as { cards: Card[] };
	const cardsOf = (topic: string) =>
		cards.filter((c) => c.topic === topic).map((c) => c.id);

	// The k8s-networking page with, before its sources, the diagram, a
	// playlist of each mode and the InfoQ reading (ST4 video). The clip plays
	// 8:10 to 8:50 of the FOSDEM talk, the span the by-hand check plays.
	const document = fixturePage({
		primary: primaryK8s,
		video,
		cards: cardsOf("k8s-networking"),
	});
	const clip = document.elements["kube-proxy"];
	if (clip?.type === "Clip") clip.props.end = 530;
	const playlists = fixturePlaylists({ primary: primaryK8s, video });
	document.elements["pod-to-pod"] = fixtureDiagram(primaryK8s);
	document.elements["otel-stops"] = playlists.stops;
	document.elements["otel-per-clip"] = playlists["per-clip"];
	document.elements["otel-plain"] = playlists.plain;
	document.elements["tracing-reading"] = fixtureReading({ reading: infoq });
	const root = document.elements[document.root];
	if (root?.type === "Page")
		root.children?.splice(
			-1,
			0,
			"pod-to-pod",
			"otel-stops",
			"otel-per-clip",
			"otel-plain",
			"tracing-reading",
		);
	const cited = document.elements.sources;
	if (cited?.type === "Sources") cited.props.items.push(infoq);
	const page = (await call(["study", "putPage"], {
		topic: "k8s-networking",
		document,
	})) as { version: number };

	const drillPage = (await call(["study", "putPage"], {
		topic: FIXTURE_DRILL_TOPIC.slug,
		document: fixtureDrillPage({
			source: drillSource,
			dataset: dataset.id,
			cards: cardsOf(FIXTURE_DRILL_TOPIC.slug),
		}),
	})) as { version: number };

	// ST5: the sql, manifest and shell exercises, on sql-indexes.
	const exercisePage = (await call(["study", "putPage"], {
		topic: "sql-indexes",
		document: fixtureExercisePage({
			primary: primarySql,
			sql: sql.id,
			shell: shell.id,
		}),
	})) as { version: number };

	return {
		sources: sources.length,
		cards: cards.length,
		pageVersion: page.version,
		drillPageVersion: drillPage.version,
		exercisePageVersion: exercisePage.version,
		datasetId: dataset.id,
		submissionId,
	};
}

if (import.meta.main) {
	const args = parseArgs(process.argv.slice(2));
	if ("error" in args) {
		console.error(`study-seed: ${args.error}`);
		process.exit(2);
	}
	try {
		const done = await seed(args);
		console.log(
			`study-seed: ${done.sources} sources, ${done.cards} cards, dataset ${done.datasetId}, k8s-networking page version ${done.pageVersion}, incident-response page version ${done.drillPageVersion}, sql-indexes exercises version ${done.exercisePageVersion}${
				done.submissionId === null
					? ""
					: `, submission ${done.submissionId} with an interview in 3 days`
			}.`,
		);
	} catch (error) {
		console.error(
			`study-seed: ${error instanceof Error ? error.message : String(error)}`,
		);
		process.exit(1);
	}
}
