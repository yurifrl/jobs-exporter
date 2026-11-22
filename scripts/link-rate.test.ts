import { describe, expect, it } from "bun:test";
import { formatReport, linkRate } from "./link-rate.ts";

const view = (id: number) => `https://www.linkedin.com/jobs/view/${id}/`;

describe("linkRate", () => {
	it("counts apply links, ATS links by system and joined jobs", () => {
		const rate = linkRate(
			[
				{
					jobId: 1,
					url: view(1),
					applyUrl: "https://boards.greenhouse.io/acme/jobs/7012345",
				},
				{
					jobId: 2,
					url: view(2),
					applyUrl:
						"https://jobs.lever.co/acme/0b6a7c1e-2f3d-4e5f-8a9b-0c1d2e3f4a5b/apply",
				},
				{ jobId: 3, url: view(3), applyUrl: "https://careers.example.com/j/1" },
				{ jobId: 4, url: view(4), applyUrl: null },
			],
			new Set([1]),
		);
		expect(rate).toEqual({
			linkedin: 4,
			withApplyLink: 3,
			withAtsLink: 2,
			bySystem: { greenhouse: 1, lever: 1, ashby: 0 },
			joinedToAtsPosting: 1,
			share: 0.5,
		});
		expect(formatReport(rate)).toContain("2 (50.0%)");
	});

	it("gives a share of 0 with no postings", () => {
		expect(linkRate([], new Set()).share).toBe(0);
	});
});
