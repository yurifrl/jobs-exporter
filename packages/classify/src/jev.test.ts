// Jev through the real TypeSafe SDK, with a fake `fetch` in place of the
// network: checks the request the classifier sends and how it reads answers.

import { describe, expect, it } from "vitest";
import type { ClassifyInput } from "./attributes.ts";
import {
	createJev,
	JEV_MODEL,
	type Jev,
	refineWithJev,
	unknownAttributes,
} from "./jev.ts";
import { classifyByRules } from "./rules.ts";

type Sent = {
	url: string;
	headers: Headers;
	body: {
		model: string;
		state: Record<string, string>;
		questions: Record<
			string,
			{ type: string; instructions: string; criteria: Record<string, string> }
		>;
	};
};

function fakeJev(answers: Record<string, [string, number]>): {
	jev: Jev;
	sent: Sent[];
} {
	const sent: Sent[] = [];
	const fetch = async (url: string, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body)) as Sent["body"];
		sent.push({ url, headers: new Headers(init?.headers), body });
		const reply: Record<string, unknown> = {};
		for (const name of Object.keys(body.questions)) {
			const [label, confidence] = answers[name] ?? ["not_stated", 0.9];
			reply[name] = {
				type: "choice",
				choice: label,
				confidence,
				probabilities: { [label]: confidence },
			};
		}
		return new Response(
			JSON.stringify({
				model: JEV_MODEL,
				answers: reply,
				usage: { input_tokens: 812, output_tokens: 0 },
			}),
			{ status: 200, headers: { "content-type": "application/json" } },
		);
	};
	return {
		jev: createJev({ apiKey: "test-key", fetch, compression: false }),
		sent,
	};
}

const vague: ClassifyInput = {
	title: "Site Reliability Engineer",
	company: "Example",
	locationText: "Remote",
	workplace: "remote",
	remoteScope: "unknown",
	description:
		"Keep our platform up. You will be paid well. Degree in CS from a good university.",
};

describe("unknownAttributes", () => {
	it("lists what the rules left unknown", () => {
		expect(unknownAttributes(classifyByRules(vague))).toEqual([
			"remoteScope",
			"degree",
			"hiringModel",
			"seniority",
			"timezone",
		]);
	});

	it("does not ask where an on-site job hires", () => {
		const c = classifyByRules({ ...vague, workplace: "onsite" });
		expect(unknownAttributes(c)).not.toContain("remoteScope");
	});
});

describe("refineWithJev", () => {
	it("asks one request with the unknown attributes and merges confident answers", async () => {
		const { jev, sent } = fakeJev({
			remoteScope: ["americas", 0.9],
			degree: ["soft", 0.7],
			hiringModel: ["employee", 0.4],
			seniority: ["mid", 0.8],
		});
		const refined = await refineWithJev(vague, classifyByRules(vague), jev);

		expect(sent).toHaveLength(1);
		const request = sent[0];
		expect(request?.url).toBe("https://api.typesafe.ai/v1/systemone");
		expect(request?.headers.get("authorization")).toBe("Bearer test-key");
		expect(request?.body.model).toBe(JEV_MODEL);
		expect(request?.body.state.title).toBe("Site Reliability Engineer");
		expect(Object.keys(request?.body.questions ?? {})).toEqual([
			"remoteScope",
			"degree",
			"hiringModel",
			"seniority",
			"timezone",
		]);
		expect(request?.body.questions.degree?.type).toBe("choice");
		expect(request?.body.questions.degree?.criteria).toHaveProperty(
			"not_stated",
		);

		const c = refined.classification;
		expect(c.remoteScope).toBe("americas");
		expect(c.degree).toBe("soft");
		expect(c.seniority).toBe("mid");
		// Below the confidence bar: stays unknown.
		expect(c.hiringModel).toBe("unknown");
		// "not_stated": stays unknown.
		expect(c.tzMin).toBe(null);
		expect(c.brazil).toBe("yes");
		expect(c.by.remoteScope).toBe("jev");
		expect(c.by.hiringModel).toBe("rules");
		expect(c.confidence.remoteScope).toBe(0.9);
		expect(c.evidence.remoteScope).toContain("americas");
		expect(refined.answered).toEqual(["remoteScope", "degree", "seniority"]);
		expect(refined.model).toBe(JEV_MODEL);
		expect(refined.inputTokens).toBe(812);
	});

	it("needs more confidence to drop a role than to keep it", async () => {
		const { jev } = fakeJev({
			remoteScope: ["us", 0.8],
			degree: ["strict", 0.8],
		});
		const c = (await refineWithJev(vague, classifyByRules(vague), jev))
			.classification;
		expect(c.remoteScope).toBe("unknown");
		expect(c.degree).toBe("unknown");
		expect(c.brazil).toBe("unverified");

		const sure = fakeJev({
			remoteScope: ["us", 0.95],
			degree: ["strict", 0.9],
		});
		const d = (await refineWithJev(vague, classifyByRules(vague), sure.jev))
			.classification;
		expect(d.remoteScope).toBe("us-only");
		expect(d.degree).toBe("strict");
		expect(d.brazil).toBe("no");
	});

	it("maps time zone answers to offsets", async () => {
		const { jev } = fakeJev({ timezone: ["americas", 0.9] });
		const c = (await refineWithJev(vague, classifyByRules(vague), jev))
			.classification;
		expect([c.tzMin, c.tzMax]).toEqual([-8, -3]);
	});

	it("ignores a label it did not offer", async () => {
		const { jev } = fakeJev({ seniority: ["wizard", 0.99] });
		const c = (await refineWithJev(vague, classifyByRules(vague), jev))
			.classification;
		expect(c.seniority).toBe("unknown");
	});

	it("sends nothing when the rules answered everything", async () => {
		const { jev, sent } = fakeJev({});
		const full: ClassifyInput = {
			...vague,
			title: "Senior SRE",
			remoteScope: "worldwide",
			description:
				"Independent contractor role. No degree required, or equivalent experience. Work in UTC-3 hours.",
		};
		const refined = await refineWithJev(full, classifyByRules(full), jev);
		expect(sent).toHaveLength(0);
		expect(refined.asked).toEqual([]);
		expect(refined.model).toBe(null);
	});

	it("throws when Jev refuses the key", async () => {
		const jev = createJev({
			apiKey: "bad",
			compression: false,
			fetch: async () =>
				new Response(JSON.stringify({ error: { message: "bad key" } }), {
					status: 401,
					headers: { "content-type": "application/json" },
				}),
		});
		await expect(
			refineWithJev(vague, classifyByRules(vague), jev),
		).rejects.toThrow();
	});
});
