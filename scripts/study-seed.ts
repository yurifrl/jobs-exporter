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
//   bun scripts/study-seed.ts --api http://127.0.0.1:4411 --home
//
// --interview also creates the data of the war room (ST6): a CV with two
// experiences and a version that picks them; the company "Example Bank" with
// a recruiter; two applications to it (a "Site Reliability Engineer" one with
// dated stages, a company brief in its note and an interview in three days,
// and one with a very long Portuguese title); topics in demand by them; a
// debrief of the recruiter screen; two reviewed stories and one AI draft;
// four probes, one of them made stale by a later edit of its CV bullet; and
// "Quiet Corp", a company with no linked application and an unlinked
// application of that name, which the empty war room offers to link.
//
// --home also sets up the modular home (docs/designs/study-home.md): after
// the seed it reads the Library (`study.library`), stars its first two
// entries (`study.star`) and saves a layout with `hot` pinned and `history`
// off (`study.setHomeLayout`).
//
// The `jobs` CLI can only speak as itself (`cli`). The one AI draft story is
// the exception: it is sent as a direct request to the API with the header
// `x-exporter-started-by: agent`, because only an AI caller may write a draft.
//
// It refuses to run without --api, and refuses port 4400 (the real local
// app) unless --i-know is given.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { STARTED_BY_HEADER } from "../packages/contract/src/effect.ts";
import { COMPETENCIES } from "../packages/contract/src/study.ts";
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

export type SeedArgs = { api: string; interview: boolean; home: boolean };

/** The arguments, or the reason they are refused. */
export function parseArgs(
	argv: readonly string[],
): SeedArgs | { error: string } {
	let api: string | undefined;
	let interview = false;
	let home = false;
	let iKnow = false;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--api") api = argv[++i];
		else if (arg?.startsWith("--api=")) api = arg.slice("--api=".length);
		else if (arg === "--interview") interview = true;
		else if (arg === "--home") home = true;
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
	return { api: url.origin, interview, home };
}

/**
 * Runs one operation and returns its JSON result. `{ as: "agent" }` sends it
 * as an AI caller does, which the CLI cannot.
 */
type Call = (
	command: [string, string],
	flags: Record<string, string | number | boolean | object>,
	options?: { as: "agent" },
) => Promise<unknown>;

const CLI = fileURLToPath(new URL("../apps/cli/src/main.ts", import.meta.url));

/** "companyName" → "--company-name". */
function flagName(key: string): string {
	return `--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
}

/**
 * The argv of one CLI command. A list of scalars repeats its flag once per
 * element; any other object or list is one JSON flag.
 */
export function cliArgs(
	command: readonly [string, string],
	flags: Record<string, string | number | boolean | object>,
): string[] {
	const args = [CLI, ...command, "--json"];
	for (const [key, value] of Object.entries(flags)) {
		const name = flagName(key);
		if (
			Array.isArray(value) &&
			value.length > 0 &&
			value.every((v) => typeof v !== "object")
		) {
			for (const element of value) args.push(name, String(element));
		} else {
			args.push(
				name,
				typeof value === "object" ? JSON.stringify(value) : String(value),
			);
		}
	}
	return args;
}

/** The route of `profile.setStory` (contract: POST /profile/stories), the one request sent as an agent. */
const AGENT_ROUTES: Record<string, { method: string; path: string }> = {
	"profile setStory": { method: "POST", path: "/profile/stories" },
};

/**
 * The `jobs` CLI against `api`: the script opens no connection itself (only
 * packages/sources/src/http.ts and the CLI's API client may), and the CLI
 * says it is started by `cli`. The one call asked `as: "agent"` is a direct
 * request, since the CLI cannot say anything else.
 */
function cli(api: string): Call {
	return async (command, flags, options) => {
		if (options?.as === "agent") {
			const route = AGENT_ROUTES[command.join(" ")];
			if (!route) throw new Error(`no agent route for ${command.join(" ")}`);
			// biome-ignore lint/style/noRestrictedGlobals: the request goes to the throwaway API given by --api, the one the CLI talks to, not to the outside; the CLI cannot send the agent header.
			const response = await fetch(`${api}/api${route.path}`, {
				method: route.method,
				headers: {
					"content-type": "application/json",
					[STARTED_BY_HEADER]: "agent",
				},
				body: JSON.stringify(flags),
			});
			const text = await response.text();
			if (!response.ok) {
				throw new Error(
					`agent ${command.join(" ")}: ${response.status} ${text}`,
				);
			}
			return JSON.parse(text);
		}
		const result = spawnSync(process.execPath, cliArgs(command, flags), {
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

/** The local day `ago` days back (or ahead, when negative), as YYYY-MM-DD. */
function dayAgo(ago: number): string {
	const d = new Date();
	d.setDate(d.getDate() - ago);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const S1_TITLE = "Site Reliability Engineer";
export const S2_TITLE =
	"Pessoa Especialista Sênior de Engenharia de Plataformas | Observability & Runtime Engineering";

/** The note of the first application: the company-brief section the war room parses (apps/api/src/router/study-company.ts). */
const S1_NOTE = `Recruiter screen done; technical round booked.

== Company brief (agent) ==
Where it stands: screening done, a technical round in three days.
The role: SRE on the payments platform, on call one week in six.
The company: a retail bank moving its card services to Kubernetes.
Questions to expect: Kubernetes networking, SQL indexing, an incident walk-through.
Questions to ask them:
- How is on-call shared across the platform team?
- What does an incident review look like here?
- Which part of the platform is the next to move off the old data centre?
Gaps: no production experience of their service mesh.`;

const idsOf = (result: unknown, key: string): number[] =>
	((result as Record<string, { id: number }[]>)[key] ?? []).map((x) => x.id);

type Source = { id: number; title: string };

/** A submission as `submissions create` answers: its first row is "saved", dated today. */
type Created = { id: number; stages?: { id: number; stage: string }[] };

/**
 * Removes the "saved" row a new submission starts with. Its date is today,
 * so after backdated rows it would stay the current stage.
 */
async function dropSaved(call: Call, created: Created): Promise<void> {
	const saved = created.stages?.find((row) => row.stage === "saved");
	if (saved !== undefined)
		await call(["submissions", "deleteStage"], {
			id: created.id,
			stageId: saved.id,
		});
}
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

	/** What the first half of the interview data made; the second half (after the demand) adds to it. */
	let war: {
		companyId: number;
		emptyCompanyId: number;
		submissionIds: number[];
		cvVersionId: number;
		bullets: [number, number, number, number, number];
	} | null = null;
	if (args.interview) {
		// The CV: two experiences, then their bullets, then a version that picks them.
		const experiences = idsOf(
			await call(["cv", "setItems"], {
				items: [
					{
						slug: "exp-acme-payments",
						kind: "experience",
						title: "Site Reliability Engineer · Acme Payments",
						period: "2022 – 2025",
					},
					{
						slug: "exp-northwind",
						kind: "experience",
						title: "Platform Engineer · Northwind Logistics",
						period: "2019 – 2022",
					},
				],
			}),
			"items",
		);
		const bullets = idsOf(
			await call(["cv", "setItems"], {
				items: [
					{
						kind: "bullet",
						parentId: "exp-acme-payments",
						text: "Cut p99 checkout latency from 900 ms to 310 ms by moving the service mesh to eBPF-based networking.",
					},
					{
						kind: "bullet",
						parentId: "exp-acme-payments",
						text: "Brought the on-call pager load down 60% in two quarters by writing runbooks and removing noisy alerts.",
					},
					{
						kind: "bullet",
						parentId: "exp-acme-payments",
						text: "Led the response to a 40-minute card-authorisation outage and wrote the post-incident review that closed 11 actions.",
					},
					{
						kind: "bullet",
						parentId: "exp-northwind",
						text: "Migrated 35 services from VMs to Kubernetes with no customer-visible downtime.",
					},
					{
						kind: "bullet",
						parentId: "exp-northwind",
						text: "Added Postgres indexes and query reviews that halved the cost of the slowest 20 queries.",
					},
				],
			}),
			"items",
		) as [number, number, number, number, number];
		const version = (await call(["cv", "createVersion"], {
			name: "Platform / SRE",
			itemIds: experiences,
		})) as { id: number };

		// A recruiter at an unlinked company name: Quiet Corp's application is made
		// before its company record, so the API does not link them.
		const quiet = (await call(["submissions", "create"], {
			title: "Backend Engineer",
			companyName: "Quiet Corp",
		})) as { id: number };

		const { id: companyId } = (await call(["companies", "create"], {
			name: "Example Bank",
			description:
				"A retail bank moving its card and payments services to Kubernetes.",
		})) as { id: number };
		await call(["companies", "addPerson"], {
			id: companyId,
			name: "Dana Example",
			role: "Technical recruiter",
			email: "dana.example@example.com",
			linkedinUrl: "https://www.linkedin.com/in/example-recruiter",
			notes: "Ran the screening call; replies within a day.",
		});

		const s1 = (await call(["submissions", "create"], {
			title: S1_TITLE,
			companyName: "Example Bank",
		})) as Created;
		await call(["submissions", "update"], {
			id: s1.id,
			companyId,
			note: S1_NOTE,
		});
		for (const [stage, ago] of [
			["applied", 12],
			["screening", 6],
			["interviewing", 1],
		] as const) {
			await call(["submissions", "addStage"], {
				id: s1.id,
				stage,
				date: dayAgo(ago),
			});
		}
		await dropSaved(call, s1);
		const s2 = (await call(["submissions", "create"], {
			title: S2_TITLE,
			companyName: "Example Bank",
		})) as Created;
		await call(["submissions", "update"], { id: s2.id, companyId });
		await call(["submissions", "addStage"], {
			id: s2.id,
			stage: "applied",
			date: dayAgo(8),
		});
		await dropSaved(call, s2);
		const { id: emptyCompanyId } = (await call(["companies", "create"], {
			name: "Quiet Corp",
			description: "A company with no application linked yet.",
		})) as { id: number };

		war = {
			companyId,
			emptyCompanyId,
			submissionIds: [s1.id, s2.id, quiet.id],
			cvVersionId: version.id,
			bullets,
		};
	}

	// Demand: the war room ranks the topics several applications share.
	const submissionId = war?.submissionIds[0] ?? null;
	const s2Id = war?.submissionIds[1];
	const quotes: Record<string, { submissionId: number; quote: string }[]> =
		submissionId === null || s2Id === undefined
			? {}
			: {
					"k8s-networking": [
						{
							submissionId,
							quote:
								"You know how Services, kube-proxy and CNI plugins route traffic.",
						},
						{
							submissionId: s2Id,
							quote:
								"Hands-on Kubernetes networking: CNI, network policy, service meshes.",
						},
					],
					[FIXTURE_DRILL_TOPIC.slug]: [
						{
							submissionId,
							quote:
								"Lead incidents end to end and write the post-incident review.",
						},
						{
							submissionId: s2Id,
							quote:
								"Comfortable on call and in incident response for a runtime platform.",
						},
					],
					"sql-indexes": [
						{
							submissionId,
							quote: "Reason about SQL query plans and indexing in Postgres.",
						},
					],
				};
	await call(["study", "setDemand"], {
		topics: [...FIXTURE_TOPICS, FIXTURE_DRILL_TOPIC].map((topic) => ({
			slug: topic.slug,
			title: topic.title,
			demand: quotes[topic.slug] ?? [],
		})),
	});

	let ids: {
		companyId: number;
		emptyCompanyId: number;
		submissionIds: number[];
		cvVersionId: number;
		storyIds: number[];
		draftStoryId: number;
		probeIds: number[];
		staleProbeId: number;
		debriefId: number;
	} | null = null;
	if (war !== null && submissionId !== null) {
		const at = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
		at.setMinutes(0, 0, 0);
		await call(["study", "setInterview"], {
			submissionId,
			at: at.toISOString(),
			kind: "technical",
			covers:
				"Kubernetes networking, SQL indexing and an incident walk-through",
		});

		// The debrief of the recruiter screen, on the day it was held.
		const { debrief } = (await call(["study", "debrief"], {
			submissionId,
			heldOn: dayAgo(6),
			kind: "recruiter_screen",
			advanceStage: false,
			note: "Dana asked about Kubernetes networking and indexing, and a general question on incidents. I lost the thread on how a Service reaches a pod.",
			questions: [
				{
					text: "How does a request reach a pod behind a Service?",
					topic: "k8s-networking",
					outcome: "blanked",
				},
				{
					text: "When would an index not help a query?",
					topic: "sql-indexes",
					outcome: "shaky",
				},
				{
					text: "Why do you want to leave your current team?",
					outcome: "nailed",
				},
			],
		})) as { debrief: { id: number } };

		// Two stories as the user (the CLI), reviewed; one AI draft, sent as the agent.
		const [b0, b1, b2, b3] = war.bullets;
		const first = (await call(["profile", "setStory"], {
			title: "Cutting checkout latency at Acme Payments",
			situation:
				"Checkout p99 latency had drifted to 900 ms and card partners were complaining.",
			task: "I owned the platform's latency target and had one quarter to bring it under 400 ms.",
			action:
				"I traced requests across the mesh, found the sidecar hop was the cost, moved the data path to eBPF-based networking, and rolled it out service by service behind a canary.",
			result:
				"p99 fell to 310 ms, the partner escalations stopped, and the rollout needed no rollback.",
			competencies: [COMPETENCIES[0], COMPETENCIES[4]],
			cvItemId: b0,
		})) as { story: { id: number } };
		const second = (await call(["profile", "setStory"], {
			title: "The 40-minute authorisation outage",
			situation:
				"A bad config push took card authorisations down for 40 minutes on a weekday afternoon.",
			task: "I was the incident lead: restore service and then make sure it could not recur.",
			action:
				"I rolled back the push, split the response into comms and fixing, and wrote the blameless review with the owners of each action.",
			result:
				"Service came back in 40 minutes, 11 actions closed within a month, and config pushes now go through a canary stage.",
			competencies: [COMPETENCIES[3], COMPETENCIES[1]],
		})) as { story: { id: number } };
		const draft = (await call(
			["profile", "setStory"],
			{
				title: "Walking the recruiter through a networking blank",
				situation:
					"In the Example Bank recruiter screen I could not explain how a Service reaches a pod.",
				task: "Turn the gap into a clear explanation before the technical round.",
				action:
					"Draft only: reread the Service and kube-proxy docs, then sketch the path from client to pod and rehearse it aloud.",
				result: "Draft: to be filled in by the user after the practice.",
				competencies: [COMPETENCIES[7]],
				originNote:
					"From your debrief note of the Example Bank recruiter screen",
			},
			{ as: "agent" },
		)) as { story: { id: number } };

		// Probes on four bullets; then one bullet is edited, which makes its probe stale.
		const { probes } = (await call(["study", "addProbes"], {
			probes: [
				{
					cvItemId: b0,
					question: "How did you measure the p99 latency drop?",
					points: [
						"Say how you measured it: before and after, over what period",
						"Name the tool or dashboard the number came from",
					],
				},
				{
					cvItemId: b1,
					question: "How did you decide which alerts to remove?",
					points: [
						"State the rule: an alert nobody acted on is removed or turned into a ticket",
						"Give the before and after pager count",
						"Say who agreed to the change",
					],
				},
				{
					cvItemId: b2,
					question: "Walk me through the first ten minutes of that outage.",
					points: [
						"Who was told, and how the roles were split",
						"What you checked first and why",
						"When you chose to roll back rather than fix forward",
					],
				},
				{
					cvItemId: b3,
					question:
						"How did you keep customers unaffected during the migration?",
					points: [
						"Canary or percentage rollout, and the signal that stopped it",
						"How state and traffic moved without downtime",
					],
				},
			],
		})) as { probes: { id: number }[] };
		const probeIds = probes.map((p) => p.id);
		await call(["cv", "setItems"], {
			items: [
				{
					id: b1,
					text: "Cut the on-call pager load by 70% in two quarters by writing runbooks and pruning noisy alerts.",
				},
			],
		});

		ids = {
			companyId: war.companyId,
			emptyCompanyId: war.emptyCompanyId,
			submissionIds: war.submissionIds,
			cvVersionId: war.cvVersionId,
			storyIds: [first.story.id, second.story.id],
			draftStoryId: draft.story.id,
			probeIds,
			staleProbeId: probeIds[1] as number,
			debriefId: debrief.id,
		};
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

	let starredEntries: string[] = [];
	if (args.home) {
		// The home: two starred entries and a layout that is not the default.
		const library = (await call(["study", "library"], { limit: 100 })) as {
			entries: { id: string }[];
		};
		starredEntries = library.entries.slice(0, 2).map((e) => e.id);
		for (const entryId of starredEntries)
			await call(["study", "star"], { entryId, starred: true });
		await call(["study", "setHomeLayout"], {
			components: [
				{ id: "hot", on: true, pinned: true },
				{ id: "history", on: false, pinned: false },
			],
		});
	}

	return {
		starredEntries,
		sources: sources.length,
		cards: cards.length,
		pageVersion: page.version,
		drillPageVersion: drillPage.version,
		exercisePageVersion: exercisePage.version,
		datasetId: dataset.id,
		submissionId,
		...ids,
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
		if (done.starredEntries.length > 0)
			console.log(
				`study-seed: home: starred ${done.starredEntries.join(", ")}, layout with hot pinned and history off.`,
			);
		if (done.companyId !== undefined)
			console.log(
				`study-seed: war room: company ${done.companyId}, empty company ${done.emptyCompanyId}, submissions ${done.submissionIds?.join(",")}, stories ${done.storyIds?.join(",")}, draft story ${done.draftStoryId}, probes ${done.probeIds?.join(",")} (stale ${done.staleProbeId}), debrief ${done.debriefId}, CV version ${done.cvVersionId}.`,
			);
	} catch (error) {
		console.error(
			`study-seed: ${error instanceof Error ? error.message : String(error)}`,
		);
		process.exit(1);
	}
}
