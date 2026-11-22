import { describe, expect, it, vi } from "vitest";
import type { FetchLike } from "../http.ts";
import { BrightDataError, download, poll, trigger } from "./brightdata.ts";

const TOKEN = "test-token-3f9a1c";

type Call = { url: URL; init: RequestInit };

/** A stand-in for the network: records each call and answers from a queue. */
function fake(...answers: (Response | Error)[]) {
	const calls: Call[] = [];
	const send: FetchLike = async (input, init) => {
		calls.push({ url: new URL(input), init: init ?? {} });
		const answer = answers.shift();
		if (answer === undefined) throw new Error("no answer queued");
		if (answer instanceof Error) throw answer;
		return answer;
	};
	return { calls, auth: { token: TOKEN, fetch: send } };
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

async function caught(promise: Promise<unknown>): Promise<BrightDataError> {
	try {
		await promise;
	} catch (error) {
		expect(error).toBeInstanceOf(BrightDataError);
		return error as BrightDataError;
	}
	throw new Error("expected a rejection");
}

async function collect(records: AsyncIterable<unknown>): Promise<unknown[]> {
	const all: unknown[] = [];
	for await (const record of records) all.push(record);
	return all;
}

const args = {
	datasetId: "gd_lpfll7v5hcqtkxl6l",
	discoverBy: "keyword",
	input: [{ location: "Brazil", keyword: "staff engineer" }],
	limitPerInput: 5,
	limitTotal: 5,
};

describe("trigger", () => {
	it("sends the documented request and returns the snapshot ID", async () => {
		const { calls, auth } = fake(jsonResponse({ snapshot_id: "s_abc123" }));
		expect(await trigger(args, auth)).toBe("s_abc123");

		expect(calls).toHaveLength(1);
		const call = calls[0] as Call;
		expect(call.url.origin + call.url.pathname).toBe(
			"https://api.brightdata.com/datasets/v3/trigger",
		);
		expect(Object.fromEntries(call.url.searchParams)).toEqual({
			dataset_id: "gd_lpfll7v5hcqtkxl6l",
			type: "discover_new",
			discover_by: "keyword",
			include_errors: "true",
			limit_multiple_results: "5",
		});
		expect(call.init.method).toBe("POST");
		expect(call.init.headers).toEqual({
			"Content-Type": "application/json",
			Authorization: `Bearer ${TOKEN}`,
		});
		expect(JSON.parse(call.init.body as string)).toEqual({
			input: [{ location: "Brazil", keyword: "staff engineer" }],
			limit_per_input: 5,
		});
	});

	it("leaves out the discovery and total-limit parameters when not given", async () => {
		const { calls, auth } = fake(jsonResponse({ snapshot_id: "s_1" }));
		await trigger(
			{ datasetId: "gd_x", input: [{ url: "u" }], limitPerInput: 1 },
			auth,
		);
		expect(Object.fromEntries((calls[0] as Call).url.searchParams)).toEqual({
			dataset_id: "gd_x",
			include_errors: "true",
		});
	});

	it.each([0, -1, 1.5, Number.NaN])(
		"refuses the limit %s before any request",
		async (limit) => {
			const { calls, auth } = fake();
			await caught(trigger({ ...args, limitPerInput: limit }, auth));
			await caught(trigger({ ...args, limitTotal: limit }, auth));
			expect(calls).toHaveLength(0);
		},
	);

	it("gives every request a time limit", async () => {
		const { calls, auth } = fake(
			jsonResponse({ snapshot_id: "s_1" }),
			jsonResponse({ status: "running" }),
			jsonResponse([]),
		);
		await trigger(args, auth);
		await poll("s_1", auth);
		await collect(download("s_1", auth));
		expect(calls).toHaveLength(3);
		for (const call of calls) {
			expect(call.init.signal).toBeInstanceOf(AbortSignal);
			expect(call.init.signal?.aborted).toBe(false);
		}
	});

	it("reports a request that timed out as no answer", async () => {
		const { auth } = fake(
			new DOMException("The operation timed out.", "TimeoutError"),
		);
		const error = await caught(trigger(args, auth));
		expect(error.status).toBe(0);
		expect(error.message).toMatch(/no answer \(The operation timed out/);
	});

	it("gives a clear error for an error response", async () => {
		const { auth } = fake(
			jsonResponse(
				{ error: "Invalid input provided", code: "validation_error" },
				400,
			),
		);
		const error = await caught(trigger(args, auth));
		expect(error.status).toBe(400);
		expect(error.message).toMatch(/trigger failed with HTTP 400/);
		expect(error.message).toMatch(/Invalid input provided/);
	});

	it("reports a plain-text 401", async () => {
		const { auth } = fake(new Response("Invalid credentials", { status: 401 }));
		const error = await caught(trigger(args, auth));
		expect(error.status).toBe(401);
		expect(error.message).toMatch(/Invalid credentials/);
	});

	it("fails when the answer has no snapshot ID, quoting the answer", async () => {
		const { auth } = fake(jsonResponse({ id: "s_other", echo: TOKEN }));
		const error = await caught(trigger(args, auth));
		expect(error.message).toMatch(/no snapshot_id/);
		expect(error.message).toContain('"id":"s_other"');
		expect(error.message).toContain("[token removed]");
		expect(error.message).not.toContain(TOKEN);
	});
});

describe("poll", () => {
	it.each([
		["starting", { status: "running" }],
		["running", { status: "running" }],
		["ready", { status: "ready" }],
		["canceled", { status: "failed", reason: "the snapshot was canceled" }],
	])("maps %s", async (status, expected) => {
		const { calls, auth } = fake(
			jsonResponse({ snapshot_id: "s_1", dataset_id: "gd_x", status }),
		);
		expect(await poll("s_1", auth)).toEqual(expected);
		const call = calls[0] as Call;
		expect(call.url.href).toBe(
			"https://api.brightdata.com/datasets/v3/progress/s_1",
		);
		expect(call.init.method).toBe("GET");
		expect(call.init.headers).toEqual({ Authorization: `Bearer ${TOKEN}` });
	});

	it("maps failed, with the provider's message", async () => {
		const { auth } = fake(
			jsonResponse({
				status: "failed",
				error_message: "No data found in discovery",
			}),
		);
		expect(await poll("s_1", auth)).toEqual({
			status: "failed",
			reason: "No data found in discovery",
		});
	});

	it("maps failed without a message", async () => {
		const { auth } = fake(jsonResponse({ status: "failed" }));
		const result = await poll("s_1", auth);
		expect(result.status).toBe("failed");
	});

	it.each(["closing", "collecting", "digesting", "building"])(
		"treats the in-between status %s as running",
		async (status) => {
			const { auth } = fake(jsonResponse({ status }));
			expect(await poll("s_1", auth)).toEqual({ status: "running" });
		},
	);

	it("treats an unknown status as running and logs it once", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			for (let i = 0; i < 3; i++) {
				const { auth } = fake(jsonResponse({ status: "mystery" }));
				expect(await poll("s_1", auth)).toEqual({ status: "running" });
			}
			expect(warn).toHaveBeenCalledTimes(1);
			expect(String(warn.mock.calls[0]?.[0])).toMatch(
				/unknown status "mystery"/,
			);
		} finally {
			warn.mockRestore();
		}
	});

	it("gives a clear error for a missing snapshot", async () => {
		const { auth } = fake(jsonResponse({ error: "Snapshot not found" }, 404));
		const error = await caught(poll("s_nope", auth));
		expect(error.status).toBe(404);
		expect(error.message).toMatch(/progress failed with HTTP 404/);
	});
});

describe("download", () => {
	it("yields the records of a ready snapshot", async () => {
		const records = [
			{ job_posting_id: "1", job_title: "A" },
			{ job_posting_id: "2", job_title: "B" },
		];
		const { calls, auth } = fake(jsonResponse(records));
		expect(await collect(download("s_1", auth))).toEqual(records);
		const call = calls[0] as Call;
		expect(call.url.href).toBe(
			"https://api.brightdata.com/datasets/v3/snapshot/s_1?format=json",
		);
		expect(call.init.method).toBe("GET");
		expect(call.init.headers).toEqual({ Authorization: `Bearer ${TOKEN}` });
	});

	it("yields nothing for the documented empty-snapshot answer", async () => {
		const { auth } = fake(new Response("Snapshot is empty", { status: 400 }));
		expect(await collect(download("s_1", auth))).toEqual([]);
	});

	it.each([202, 409])("says not ready on HTTP %s", async (status) => {
		const { auth } = fake(
			jsonResponse({ status: "running", message: "try again in 10s" }, status),
		);
		const error = await caught(collect(download("s_1", auth)));
		expect(error.status).toBe(status);
		expect(error.message).toMatch(/not ready yet/);
	});

	it("fails on an answer that is not an array", async () => {
		const { auth } = fake(jsonResponse({ oops: true }));
		expect((await caught(collect(download("s_1", auth)))).message).toMatch(
			/expected a JSON array/,
		);
	});

	it("fails on an answer that is not JSON", async () => {
		const { auth } = fake(new Response("<html>"));
		expect((await caught(collect(download("s_1", auth)))).message).toMatch(
			/not JSON/,
		);
	});
});

describe("the token", () => {
	it("never appears in an error, even when the provider echoes it", async () => {
		const echo = () =>
			new Response(`bad header: Bearer ${TOKEN}`, { status: 500 });
		const failures = [
			caught(trigger(args, fake(echo()).auth)),
			caught(poll("s_1", fake(echo()).auth)),
			caught(collect(download("s_1", fake(echo()).auth))),
			caught(trigger(args, fake(new Error(`connect failed ${TOKEN}`)).auth)),
			caught(trigger(args, fake(new Response(`not json ${TOKEN}`)).auth)),
			caught(collect(download("s_1", fake(new Response(TOKEN)).auth))),
		];
		for (const error of await Promise.all(failures)) {
			expect(error.message).not.toContain(TOKEN);
			expect(String(error.stack)).not.toContain(TOKEN);
			expect(JSON.stringify(error)).not.toContain(TOKEN);
			expect(error.cause).toBeUndefined();
		}
	});

	it("is removed before a long answer is cut, so no part of it leaks", async () => {
		// The token starts just before the 500-character cut and crosses it.
		// Cutting first would have left "test-token" or "test" in the message.
		for (const at of [490, 496]) {
			const body = `${"x".repeat(at)}${TOKEN}${"y".repeat(100)}`;
			const failures = [
				caught(trigger(args, fake(new Response(body, { status: 500 })).auth)),
				caught(trigger(args, fake(new Response(body)).auth)),
			];
			for (const error of await Promise.all(failures)) {
				expect(error.message).not.toContain(TOKEN.slice(0, 4));
			}
		}
	});

	it("is not sent to a host off the provider list", async () => {
		// The URL is built here, so this guards the constant, not the caller.
		const { calls, auth } = fake(jsonResponse({ snapshot_id: "s_1" }));
		await trigger(args, auth);
		expect(calls.every((c) => c.url.hostname === "api.brightdata.com")).toBe(
			true,
		);
	});
});
