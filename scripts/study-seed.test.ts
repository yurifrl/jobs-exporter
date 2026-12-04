import { describe, expect, it } from "bun:test";
import { checkPage, type PageDocument } from "../packages/blocks/src/index.ts";
import { parseArgs, seed } from "./study-seed.ts";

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
		});
	});

	it("takes a throwaway API and --interview", () => {
		expect(parseArgs(["--api=http://127.0.0.1:4411/", "--interview"])).toEqual({
			api: "http://127.0.0.1:4411",
			interview: true,
		});
		expect(parseArgs(["--api", "ftp://x"])).toEqual({
			error: expect.stringContaining("http or https"),
		});
		expect(parseArgs(["--api", "http://x:1", "--what"])).toEqual({
			error: "unknown argument: --what",
		});
	});
});

describe("seed", () => {
	it("calls the API in the order of the writing rules", async () => {
		const calls: string[] = [];
		const pages: { topic: string; document: PageDocument }[] = [];
		const datasets: { name: string; kind: string }[] = [];
		let nextId = 1;
		const call = async (
			command: [string, string],
			flags: Record<string, unknown>,
		) => {
			calls.push(command.join(" "));
			const list = (key: string) =>
				(flags[key] ?? []) as { title?: string; topic?: string }[];
			if (command[1] === "putSources")
				return {
					sources: list("sources").map((s) => ({
						id: nextId++,
						title: s.title,
					})),
				};
			if (command[1] === "addCards")
				return {
					cards: list("cards").map((c) => ({ id: nextId++, topic: c.topic })),
				};
			if (command[1] === "create") return { id: 42 };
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
		const done = await seed({ api: "http://x", interview: true }, call);
		expect(calls).toEqual([
			"study putSources",
			"submissions create",
			"submissions addStage",
			"study setDemand",
			"study setInterview",
			"study putDataset",
			"study putDataset",
			"study putDataset",
			"study addCards",
			"study putPage",
			"study putPage",
			"study putPage",
		]);
		expect(datasets.map((d) => [d.name, d.kind])).toEqual([
			["checkout-latency", "series"],
			["incidents", "sql"],
			["checkout-pods", "shell"],
		]);
		expect(done).toEqual({
			sources: 7,
			cards: 14,
			pageVersion: 1,
			drillPageVersion: 1,
			exercisePageVersion: 1,
			datasetId: 9,
			submissionId: 42,
		});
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
