// The gws functions with a fake runner: no test here calls the real `gws`.
// The people, addresses and messages are invented.

import { describe, expect, it } from "vitest";
import {
	addressesIn,
	buildRaw,
	GwsError,
	getThreadSummary,
	isAddress,
	listEvents,
	MailInputError,
	type Run,
	readThread,
	searchThreads,
	sendMessage,
	stripHtml,
} from "./gws.ts";

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64url");

/** A Gmail message in the shape `threads.get` returns. */
function message(
	id: string,
	headers: Record<string, string>,
	extra: Record<string, unknown> = {},
) {
	return {
		id,
		threadId: "t1",
		snippet: `snippet of ${id}`,
		internalDate: "1795300000000",
		payload: {
			mimeType: "text/plain",
			headers: Object.entries(headers).map(([name, value]) => ({
				name,
				value,
			})),
			body: { size: 1, data: b64("hello") },
		},
		...extra,
	};
}

/** A runner that answers by the words before `--params` and records every call. */
function fakeRun(
	answers: Record<string, unknown | ((args: string[]) => unknown)>,
) {
	const calls: string[][] = [];
	const run: Run = async (args) => {
		calls.push(args);
		const key = args.slice(0, args.indexOf("--params")).join(" ");
		if (!(key in answers)) throw new Error(`unexpected call: ${key}`);
		const answer = answers[key];
		return typeof answer === "function" ? answer(args) : answer;
	};
	return { run, calls };
}

const paramsOf = (args: string[]) =>
	JSON.parse(args[args.indexOf("--params") + 1] as string) as Record<
		string,
		unknown
	>;

describe("addresses", () => {
	it("finds the addresses in a header, in lower case", () => {
		expect(
			addressesIn('Sam Rivers <Sam@Example.com>, "Kim, A." <kim@acme.test>'),
		).toEqual(["sam@example.com", "kim@acme.test"]);
		expect(addressesIn("no address here")).toEqual([]);
	});

	it("accepts a bare address and nothing else", () => {
		expect(isAddress("sam@example.com")).toBe(true);
		for (const bad of [
			"sam",
			"sam@example",
			"Sam <sam@example.com>",
			"a@b.c, d@e.f",
			"sam@exa mple.com",
			"",
		]) {
			expect(isAddress(bad), bad).toBe(false);
		}
	});
});

describe("searchThreads", () => {
	const thread = {
		id: "t1",
		messages: [
			message("m1", {
				Subject: "Platform engineer at Acme",
				From: "Sam Rivers <sam@acme.test>",
				To: "alex@example.com",
			}),
			message(
				"m2",
				{
					Subject: "Re: Platform engineer at Acme",
					From: "alex@example.com",
					To: "Sam Rivers <sam@acme.test>",
					Cc: "Kim Lee <kim@acme.test>",
				},
				{ internalDate: "1795400000000", snippet: "Thursday works" },
			),
		],
	};

	it("lists, then reads each thread's headers, with the query and the limit", async () => {
		const { run, calls } = fakeRun({
			"gmail users threads list": { threads: [{ id: "t1" }, { id: "t2" }] },
			"gmail users threads get": (args: string[]) =>
				paramsOf(args).id === "t1" ? thread : { id: "t2", messages: [] },
		});
		const found = await searchThreads(run, '"Acme" newer_than:180d', 5);

		expect(paramsOf(calls[0] as string[])).toEqual({
			userId: "me",
			q: '"Acme" newer_than:180d',
			maxResults: 5,
		});
		expect(paramsOf(calls[1] as string[])).toEqual({
			userId: "me",
			id: "t1",
			format: "metadata",
		});
		expect(found).toEqual([
			{
				gmailThreadId: "t1",
				subject: "Platform engineer at Acme",
				from: "alex@example.com",
				to: "Sam Rivers <sam@acme.test>",
				lastMessageAt: new Date(1795400000000).toISOString(),
				snippet: "Thursday works",
				messageCount: 2,
				participants: ["sam@acme.test", "alex@example.com", "kim@acme.test"],
			},
			{
				gmailThreadId: "t2",
				subject: "",
				from: "",
				to: "",
				lastMessageAt: null,
				snippet: "",
				messageCount: 0,
				participants: [],
			},
		]);
	});

	it("gives an empty list when Gmail lists nothing, and only reads", async () => {
		const { run, calls } = fakeRun({
			"gmail users threads list": { resultSizeEstimate: 0 },
		});
		expect(await searchThreads(run, "x", 10)).toEqual([]);
		expect(calls).toHaveLength(1);
	});

	it("passes through an error from gws", async () => {
		const run: Run = async () => {
			throw new GwsError("quota", 1);
		};
		await expect(searchThreads(run, "x", 10)).rejects.toThrow("quota");
	});

	it("getThreadSummary reads one thread's headers", async () => {
		const { run, calls } = fakeRun({ "gmail users threads get": thread });
		const summary = await getThreadSummary(run, "t1");
		expect(summary.subject).toBe("Platform engineer at Acme");
		expect(calls).toHaveLength(1);
	});
});

describe("readThread", () => {
	it("reads the plain-text part, names attachments and takes the date from Gmail", async () => {
		const answer = {
			id: "t1",
			messages: [
				{
					id: "m1",
					internalDate: "1795300000000",
					snippet: "Hi Alex",
					payload: {
						mimeType: "multipart/mixed",
						headers: [
							{ name: "Subject", value: "Hello" },
							{ name: "From", value: "Sam <sam@acme.test>" },
							{ name: "To", value: "alex@example.com" },
							{ name: "Cc", value: "kim@acme.test" },
						],
						parts: [
							{
								mimeType: "multipart/alternative",
								parts: [
									{
										mimeType: "text/plain",
										body: { data: b64("Hi Alex,\nCan we talk? Ünïcode ok.") },
									},
									{
										mimeType: "text/html",
										body: { data: b64("<p>Hi Alex</p>") },
									},
								],
							},
							{
								mimeType: "application/pdf",
								filename: "job-description.pdf",
								body: { attachmentId: "a1", size: 1000 },
							},
						],
					},
				},
			],
		};
		const { run, calls } = fakeRun({ "gmail users threads get": answer });
		const thread = await readThread(run, "t1");
		expect(paramsOf(calls[0] as string[]).format).toBe("full");
		expect(thread.subject).toBe("Hello");
		expect(thread.messages).toEqual([
			{
				id: "m1",
				from: "Sam <sam@acme.test>",
				to: "alex@example.com",
				cc: "kim@acme.test",
				date: new Date(1795300000000).toISOString(),
				text: "Hi Alex,\nCan we talk? Ünïcode ok.",
				attachments: ["job-description.pdf"],
			},
		]);
		// An attachment is only named: nothing but threads.get was called.
		expect(calls).toHaveLength(1);
	});

	it("strips an HTML-only message and survives a message with no body", async () => {
		const { run } = fakeRun({
			"gmail users threads get": {
				messages: [
					{
						id: "m1",
						payload: {
							mimeType: "text/html",
							headers: [
								{ name: "Date", value: "Tue, 3 Nov 2026 10:00:00 +0000" },
							],
							body: {
								data: b64(
									"<style>p{}</style><p>Hello&nbsp;Alex &amp; team</p><p>Bye<br>Sam</p>",
								),
							},
						},
					},
					{ id: "m2", payload: { mimeType: "multipart/mixed" } },
					"not a message",
				],
			},
		});
		const { messages } = await readThread(run, "t1");
		expect(messages).toHaveLength(2);
		expect(messages[0]?.text).toBe("Hello Alex & team\nBye\nSam");
		expect(messages[0]?.date).toBe("2026-11-03T10:00:00.000Z");
		expect(messages[1]).toMatchObject({ id: "m2", text: "", date: null });
	});

	it("stripHtml removes scripts, tags and decodes entities", () => {
		expect(
			stripHtml(
				"<script>x()</script><div>a &lt;b&gt; &#65;&#x42;</div><div>c</div>",
			),
		).toBe("a <b> AB\nc");
	});
});

/** The headers and body of a raw message, decoded. */
function parseRaw(raw: string) {
	const [head = "", body = ""] = Buffer.from(raw, "base64url")
		.toString("utf8")
		.split("\r\n\r\n");
	const headers = Object.fromEntries(
		head.split("\r\n").map((line) => {
			const at = line.indexOf(": ");
			return [line.slice(0, at), line.slice(at + 2)];
		}),
	);
	return {
		headers,
		body: Buffer.from(body.replaceAll("\r\n", ""), "base64").toString("utf8"),
	};
}

describe("sendMessage", () => {
	const sent = { id: "m9", threadId: "t9", labelIds: ["SENT"] };

	it("sends a new conversation as raw base64url and returns the IDs", async () => {
		const { run, calls } = fakeRun({ "gmail users messages send": sent });
		const result = await sendMessage(run, {
			to: ["sam@acme.test", "kim@acme.test"],
			cc: ["lee@acme.test"],
			subject: "Thank you",
			body: "Line one\n\nLine two ✓",
		});
		expect(result).toEqual({ gmailMessageId: "m9", gmailThreadId: "t9" });
		expect(calls).toHaveLength(1);
		const args = calls[0] as string[];
		expect(paramsOf(args)).toEqual({ userId: "me" });
		const body = JSON.parse(args[args.indexOf("--json") + 1] as string);
		expect(Object.keys(body)).toEqual(["raw"]);
		const parsed = parseRaw(body.raw);
		expect(parsed.headers).toMatchObject({
			To: "sam@acme.test, kim@acme.test",
			Cc: "lee@acme.test",
			Subject: "Thank you",
			"Content-Type": 'text/plain; charset="UTF-8"',
		});
		expect(parsed.headers["In-Reply-To"]).toBeUndefined();
		expect(parsed.body).toBe("Line one\n\nLine two ✓");
	});

	it("encodes a subject that is not ASCII", () => {
		const { headers } = parseRaw(
			buildRaw({ to: ["a@b.co"], subject: "Olá, vaga de SRE", body: "x" }),
		);
		expect(headers.Subject).toBe(
			`=?UTF-8?B?${Buffer.from("Olá, vaga de SRE").toString("base64")}?=`,
		);
	});

	it("replies in the thread: the thread's ID in the body, In-Reply-To and References from its newest message", async () => {
		const { run, calls } = fakeRun({
			"gmail users threads get": {
				messages: [
					message("m1", { "Message-ID": "<one@acme.test>" }),
					message("m2", {
						"Message-Id": "<two@acme.test>",
						References: "<one@acme.test>",
					}),
				],
			},
			"gmail users messages send": sent,
		});
		await sendMessage(run, {
			to: ["sam@acme.test"],
			subject: "Re: Hello",
			body: "Thursday works.",
			replyToThreadId: "t1",
		});
		expect(
			calls.map((c) => c.slice(0, c.indexOf("--params")).join(" ")),
		).toEqual(["gmail users threads get", "gmail users messages send"]);
		expect(paramsOf(calls[0] as string[])).toMatchObject({
			id: "t1",
			format: "metadata",
		});
		const args = calls[1] as string[];
		const body = JSON.parse(args[args.indexOf("--json") + 1] as string);
		expect(body.threadId).toBe("t1");
		const { headers } = parseRaw(body.raw);
		expect(headers["In-Reply-To"]).toBe("<two@acme.test>");
		expect(headers.References).toBe("<one@acme.test> <two@acme.test>");
	});

	it("replies to a named message", async () => {
		const { run, calls } = fakeRun({
			"gmail users messages get": message("m1", {
				"Message-ID": "<one@acme.test>",
			}),
			"gmail users messages send": sent,
		});
		await sendMessage(run, {
			to: ["sam@acme.test"],
			subject: "Re: Hello",
			body: "Yes.",
			replyToThreadId: "t1",
			replyToMessageId: "m1",
		});
		expect(paramsOf(calls[0] as string[])).toMatchObject({ id: "m1" });
		const args = calls[1] as string[];
		const { headers } = parseRaw(
			JSON.parse(args[args.indexOf("--json") + 1] as string).raw,
		);
		expect(headers["In-Reply-To"]).toBe("<one@acme.test>");
		expect(headers.References).toBe("<one@acme.test>");
	});

	it("refuses a message with no recipient, a bad address or a line break in the subject, and sends nothing", async () => {
		const { run, calls } = fakeRun({ "gmail users messages send": sent });
		await expect(
			sendMessage(run, { to: [], subject: "x", body: "y" }),
		).rejects.toThrow(MailInputError);
		await expect(
			sendMessage(run, { to: ["not an address"], subject: "x", body: "y" }),
		).rejects.toThrow('"not an address" is not an email address');
		await expect(
			sendMessage(run, {
				to: ["a@b.co"],
				cc: ["Sam <a@b.co>"],
				subject: "x",
				body: "y",
			}),
		).rejects.toThrow(MailInputError);
		await expect(
			sendMessage(run, {
				to: ["a@b.co"],
				subject: "x\r\nBcc: spy@evil.test",
				body: "y",
			}),
		).rejects.toThrow("line break");
		expect(calls).toHaveLength(0);
	});

	it("passes an error from gws through", async () => {
		const run: Run = async () => {
			throw new GwsError("Insufficient Permission", 1);
		};
		await expect(
			sendMessage(run, { to: ["a@b.co"], subject: "x", body: "y" }),
		).rejects.toThrow("Insufficient Permission");
	});

	it("refuses an answer with no message ID, and says the message may have been sent", async () => {
		const { run } = fakeRun({ "gmail users messages send": {} });
		const error = await sendMessage(run, {
			to: ["a@b.co"],
			subject: "x",
			body: "y",
		}).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(GwsError);
		expect((error as GwsError).maybeSent).toBe(true);
	});

	it("an error of the send call keeps what gws said about whether Gmail may have the message", async () => {
		for (const maybeSent of [false, true]) {
			const run: Run = async () => {
				throw new GwsError("boom", null, maybeSent);
			};
			const error = await sendMessage(run, {
				to: ["a@b.co"],
				subject: "x",
				body: "y",
			}).catch((e: unknown) => e);
			expect((error as GwsError).maybeSent).toBe(maybeSent);
		}
	});

	it("an error while reading the thread to reply in is never a maybe: nothing was sent yet", async () => {
		const run: Run = async () => {
			throw new GwsError("did not answer", null, true);
		};
		const error = await sendMessage(run, {
			to: ["a@b.co"],
			subject: "x",
			body: "y",
			replyToThreadId: "t1",
		}).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(GwsError);
		expect((error as GwsError).maybeSent).toBe(false);
		expect((error as GwsError).message).toBe("did not answer");
	});
});

describe("listEvents", () => {
	it("maps events, skips cancelled ones and passes the window", async () => {
		const { run, calls } = fakeRun({
			"calendar events list": {
				items: [
					{
						id: "e1",
						summary: "Interview with Acme",
						location: "Video call",
						hangoutLink: "https://meet.example/abc",
						htmlLink: "https://calendar.example/e1",
						start: { dateTime: "2026-11-25T14:00:00-03:00" },
						end: { dateTime: "2026-11-25T15:00:00-03:00" },
						attendees: [{ email: "Sam@Acme.test" }, { displayName: "x" }],
					},
					{ id: "e2", status: "cancelled", summary: "Gone" },
					{
						id: "e3",
						summary: "Day off",
						htmlLink: "https://calendar.example/e3",
						start: { date: "2026-11-26" },
						end: { date: "2026-11-27" },
					},
				],
			},
		});
		const events = await listEvents(run, {
			from: new Date("2026-11-22T00:00:00Z"),
			to: new Date("2026-12-22T00:00:00Z"),
		});
		expect(paramsOf(calls[0] as string[])).toMatchObject({
			calendarId: "primary",
			timeMin: "2026-11-22T00:00:00.000Z",
			timeMax: "2026-12-22T00:00:00.000Z",
			singleEvents: true,
			orderBy: "startTime",
		});
		expect(events).toEqual([
			{
				id: "e1",
				title: "Interview with Acme",
				start: "2026-11-25T14:00:00-03:00",
				end: "2026-11-25T15:00:00-03:00",
				attendees: ["sam@acme.test"],
				link: "https://meet.example/abc",
				location: "Video call",
			},
			{
				id: "e3",
				title: "Day off",
				start: "2026-11-26",
				end: "2026-11-27",
				attendees: [],
				link: "https://calendar.example/e3",
				location: "",
			},
		]);
	});

	it("gives an empty list for an empty answer", async () => {
		const { run } = fakeRun({ "calendar events list": {} });
		expect(
			await listEvents(run, { from: new Date(0), to: new Date(1) }),
		).toEqual([]);
	});
});
