import { describe, expect, it } from "bun:test";
import { checkPage, type PageDocument } from "../packages/blocks/src/index.ts";
import { cliArgs, parseArgs, seed } from "./study-seed.ts";

describe("parseArgs", () => {
	it("refuses to run without --api", () => {
		expect(parseArgs([])).toEqual({
			error: expect.stringContaining("--api <url> is required"),
		});
	});

	it("refuses the real app's port 4400 unless --i-know", () => {
		expect(parseArgs(["--api", "http://127.0.0.1:4400"])).toEqual({
			error: expect.stringContaining("refused: port 4400"),
		});
		expect(parseArgs(["--api", "http://127.0.0.1:4400", "--i-know"])).toEqual({
			api: "http://127.0.0.1:4400",
			interview: false,
			home: false,
		});
	});

	it("takes --home", () => {
		expect(parseArgs(["--api=http://127.0.0.1:4411", "--home"])).toEqual({
			api: "http://127.0.0.1:4411",
			interview: false,
			home: true,
		});
	});

	it("takes a throwaway API and --interview", () => {
		expect(parseArgs(["--api=http://127.0.0.1:4411/", "--interview"])).toEqual({
			api: "http://127.0.0.1:4411",
			interview: true,
			home: false,
		});
		expect(parseArgs(["--api", "ftp://x"])).toEqual({
			error: expect.stringContaining("http or https"),
		});
		expect(parseArgs(["--api", "http://x:1", "--what"])).toEqual({
			error: "unknown argument: --what",
		});
	});
});

describe("cliArgs", () => {
	it("repeats the flag once per element of a list of scalars", () => {
		const args = cliArgs(["cv", "createVersion"], {
			name: "Platform / SRE",
			itemIds: [3, 4],
		});
		expect(args.slice(1)).toEqual([
			"cv",
			"createVersion",
			"--json",
			"--name",
			"Platform / SRE",
			"--item-ids",
			"3",
			"--item-ids",
			"4",
		]);
		expect(
			cliArgs(["profile", "setStory"], {
				competencies: ["ownership", "delivery"],
			}).filter((a) => a === "--competencies"),
		).toHaveLength(2);
	});

	it("keeps objects and lists of objects as one JSON flag", () => {
		const cards = [{ topic: "a" }];
		const args = cliArgs(["study", "addCards"], { cards, advanceStage: false });
		expect(args).toContain("--cards");
		expect(args[args.indexOf("--cards") + 1]).toBe(JSON.stringify(cards));
		expect(args[args.indexOf("--advance-stage") + 1]).toBe("false");
	});
});

describe("seed", () => {
	it("calls the API in the order of the writing rules", async () => {
		const calls: string[] = [];
		const log: {
			command: string;
			flags: Record<string, unknown>;
			opts?: { as: "agent" };
		}[] = [];
		const pages: { topic: string; document: PageDocument }[] = [];
		const datasets: { name: string; kind: string }[] = [];
		let nextId = 1;
		const call = async (
			command: [string, string],
			flags: Record<string, unknown>,
			opts?: { as: "agent" },
		) => {
			calls.push(command.join(" "));
			log.push({ command: command.join(" "), flags, opts });
			const list = (key: string) =>
				(flags[key] ?? []) as { title?: string; topic?: string }[];
			const name = command.join(" ");
			if (name === "study putSources")
				return {
					sources: list("sources").map((s) => ({
						id: nextId++,
						title: s.title,
					})),
				};
			if (name === "study addCards")
				return {
					cards: list("cards").map((c) => ({ id: nextId++, topic: c.topic })),
				};
			if (name === "cv setItems")
				return {
					items: (flags.items as object[]).map(() => ({ id: nextId++ })),
				};
			if (name === "study addProbes")
				return {
					probes: (flags.probes as object[]).map(() => ({ id: nextId++ })),
				};
			if (name === "study debrief")
				return { debrief: { id: nextId++ }, stage: null };
			if (name === "profile setStory") return { story: { id: nextId++ } };
			if (name === "companies addPerson") return { id: nextId++ };
			if (name === "submissions create") {
				// A new submission starts with its "saved" row, dated today.
				const id = nextId++;
				return { id, stages: [{ id: 1000 + id, stage: "saved" }] };
			}
			if (name === "companies create" || name === "cv createVersion")
				return { id: nextId++ };
			if (command[1] === "putDataset") {
				datasets.push(flags as { name: string; kind: string });
				const ids: Record<string, number> = {
					"checkout-latency": 9,
					incidents: 10,
					"checkout-pods": 11,
				};
				return { dataset: { id: ids[String(flags.name)] } };
			}
			if (command[1] === "putPage") {
				pages.push(flags as { topic: string; document: PageDocument });
				return { version: 1 };
			}
			return {};
		};
		const done = await seed(
			{ api: "http://x", interview: true, home: false },
			call,
		);
		expect(calls).toEqual([
			"study putSources",
			"cv setItems",
			"cv setItems",
			"cv createVersion",
			"submissions create",
			"companies create",
			"companies addPerson",
			"submissions create",
			"submissions update",
			"submissions addStage",
			"submissions addStage",
			"submissions addStage",
			"submissions deleteStage",
			"submissions create",
			"submissions update",
			"submissions addStage",
			"submissions deleteStage",
			"companies create",
			"study setDemand",
			"study setInterview",
			"study debrief",
			"profile setStory",
			"profile setStory",
			"profile setStory",
			"study addProbes",
			"cv setItems",
			"study putDataset",
			"study putDataset",
			"study putDataset",
			"study addCards",
			"study putPage",
			"study putPage",
			"study putPage",
		]);
		const only = (name: string) => log.filter((l) => l.command === name);
		// The interview is a technical round that covers something.
		expect(only("study setInterview")[0]?.flags).toMatchObject({
			kind: "technical",
			covers: expect.any(String),
		});
		// The debrief: three questions, one untagged, no stage move.
		const debrief = only("study debrief")[0]?.flags as {
			advanceStage: boolean;
			kind: string;
			questions: { topic?: string }[];
		};
		expect(debrief.advanceStage).toBe(false);
		expect(debrief.kind).toBe("recruiter_screen");
		expect(debrief.questions).toHaveLength(3);
		expect(debrief.questions.filter((q) => !q.topic)).toHaveLength(1);
		// S2's title is the long Portuguese one.
		const creates = only("submissions create").map((l) => l.flags.title);
		expect(creates[2]).toBe(
			"Pessoa Especialista Sênior de Engenharia de Plataformas | Observability & Runtime Engineering",
		);
		// Two stories as the user, one draft as the agent with an originNote.
		const stories = only("profile setStory");
		expect(stories.map((l) => l.opts)).toEqual([
			undefined,
			undefined,
			{ as: "agent" },
		]);
		expect(stories[2]?.flags.originNote).toEqual(expect.any(String));
		expect(stories[0]?.flags.originNote).toBeUndefined();
		// The stale edit targets a probed bullet.
		const probed = (
			(only("study addProbes")[0]?.flags.probes ?? []) as {
				cvItemId: number;
			}[]
		).map((p) => p.cvItemId);
		const edit = only("cv setItems")[2]?.flags.items as { id: number }[];
		expect(probed).toContain(edit?.[0]?.id as number);
		// Quiet Corp's submission is made before its company record, so nothing links it.
		expect(only("submissions create")[0]?.flags.companyName).toBe("Quiet Corp");
		// The "saved" row a new submission starts with (today) is removed once its
		// backdated rows are in, so the latest real stage is the current one.
		expect(only("submissions deleteStage").map((l) => l.flags)).toEqual([
			{ id: expect.any(Number), stageId: expect.any(Number) },
			{ id: expect.any(Number), stageId: expect.any(Number) },
		]);
		expect(
			only("submissions update").map((l) => l.flags.companyId),
		).toHaveLength(2);
		expect(datasets.map((d) => [d.name, d.kind])).toEqual([
			["checkout-latency", "series"],
			["incidents", "sql"],
			["checkout-pods", "shell"],
		]);
		expect(done).toMatchObject({
			sources: 7,
			cards: 14,
			pageVersion: 1,
			drillPageVersion: 1,
			exercisePageVersion: 1,
			datasetId: 9,
			submissionId: done.submissionIds?.[0],
		});
		expect(done.submissionIds).toHaveLength(3);
		expect(done.storyIds).toHaveLength(2);
		expect(done.probeIds).toHaveLength(4);
		expect(done.probeIds).toContain(done.staleProbeId);
		expect(done.companyId).toBeGreaterThan(0);
		expect(done.emptyCompanyId).toBeGreaterThan(0);
		expect(done.draftStoryId).toBeGreaterThan(0);
		expect(done.debriefId).toBeGreaterThan(0);
		expect(done.cvVersionId).toBeGreaterThan(0);
		// Both pages pass the page check: the diagram on k8s-networking, the drill on its dataset.
		expect(pages.map((p) => p.topic)).toEqual([
			"k8s-networking",
			"incident-response",
			"sql-indexes",
		]);
		for (const p of pages) expect(checkPage(p.document).ok).toBe(true);
		const k8s = pages[0]?.document.elements ?? {};
		expect(k8s["pod-to-pod"]?.type).toBe("Diagram");
		// ST4 video: the FOSDEM clip (8:10 to 8:50), a playlist of each mode and an InfoQ reading.
		const clip = k8s["kube-proxy"];
		expect(clip?.type === "Clip" && [clip.props.start, clip.props.end]).toEqual(
			[490, 530],
		);
		expect(
			["otel-stops", "otel-per-clip", "otel-plain"].map((key) => {
				const element = k8s[key];
				return element?.type === "Playlist" ? element.props.mode : null;
			}),
		).toEqual(["stops", "per-clip", "plain"]);
		const reading = k8s["tracing-reading"];
		expect(reading?.type).toBe("Reading");
		// The reading cites the InfoQ source, which the Sources block lists.
		const infoq = 6;
		expect(reading?.type === "Reading" && reading.props.source).toBe(infoq);
		const listed = k8s.sources;
		expect(listed?.type === "Sources" && listed.props.items).toContain(infoq);
		const drill = pages[1]?.document.elements.checkout;
		expect(drill?.type === "Drill" && drill.props.dataset).toBe(9);
		// ST5: the sql, manifest and shell exercises on sql-indexes, on their datasets.
		const exercises = pages[2]?.document.elements ?? {};
		const kinds = ["per-service", "probe-fix", "oom-pod"].map((key) => {
			const element = exercises[key];
			return element?.type === "Check"
				? [
						element.props.kind,
						"dataset" in element.props ? element.props.dataset : null,
					]
				: null;
		});
		expect(kinds).toEqual([
			["sql", 10],
			["manifest", null],
			["shell", 11],
		]);
	});
});

describe("seed --home", () => {
	it("stars two library entries and saves a layout", async () => {
		const calls: [string, unknown][] = [];
		let nextId = 1;
		const call = async (
			command: [string, string],
			flags: Record<string, unknown>,
		) => {
			calls.push([command.join(" "), flags]);
			if (command[1] === "putSources")
				return {
					sources: (flags.sources as { title: string }[]).map((s) => ({
						id: nextId++,
						title: s.title,
					})),
				};
			if (command[1] === "addCards") return { cards: [] };
			if (command[1] === "putDataset") return { dataset: { id: nextId++ } };
			if (command[1] === "putPage") return { version: 1 };
			if (command[1] === "library")
				return { entries: [{ id: "a" }, { id: "b" }, { id: "c" }] };
			return {};
		};
		const done = await seed(
			{ api: "http://x", interview: false, home: true },
			call as never,
		);
		expect(done.starredEntries).toEqual(["a", "b"]);
		const names = calls.map(([name]) => name);
		expect(names.slice(-4)).toEqual([
			"study library",
			"study star",
			"study star",
			"study setHomeLayout",
		]);
	});
});
