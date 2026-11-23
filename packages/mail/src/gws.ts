// Gmail and Google Calendar through the Google Workspace CLI, `gws`. See
// "Package packages/mail" in docs/designs/submission-manager-sm5.md.
//
// Every function takes `run` as an argument, so tests pass a fake and no test
// calls `gws`. The real `run` (`runGws`) starts the program, and it lives in
// `apps/api/src/gws.ts`: the access rule's test (packages/sources/src/
// access-rule.test.ts) allows no child process in a package. Nothing here
// stores anything, and nothing writes except `sendMessage`.
//
// The JSON shapes are Google's REST shapes (Gmail `threads.list`, `threads.get`
// and `messages.send`, Calendar `events.list`). `gws` returns the API's JSON
// as it is. The readers below accept a missing or odd field instead of
// throwing, because a mailbox holds anything.

/** Runs one `gws` command with these arguments and returns its JSON. */
export type Run = (args: string[]) => Promise<unknown>;

/** `gws` failed, was not found, timed out, or printed something that is not JSON. */
export class GwsError extends Error {
	/** The exit code; null when the program did not start or was stopped. */
	readonly exitCode: number | null;
	/**
	 * True when the call may have reached Google although it failed here: it
	 * timed out, or its answer was lost or not understood. A send that fails
	 * this way may have sent the mail.
	 */
	readonly maybeSent: boolean;
	constructor(
		message: string,
		exitCode: number | null = null,
		maybeSent = false,
	) {
		super(message);
		this.name = "GwsError";
		this.exitCode = exitCode;
		this.maybeSent = maybeSent;
	}
}

/** A message that cannot be sent as it is: no recipient, a bad address, a line break in the subject. */
export class MailInputError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "MailInputError";
	}
}

// Reading JSON of an unknown shape ------------------------------------------

type Rec = Record<string, unknown>;

function asRecord(value: unknown): Rec | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Rec)
		: undefined;
}

function asArray(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

function text(value: unknown): string {
	return typeof value === "string" ? value : "";
}

// Addresses -----------------------------------------------------------------

const ADDRESS = /^[^\s@<>,;"()[\]]+@[^\s@<>,;"()[\]]+\.[^\s@<>,;"()[\]]+$/;

/** True for a bare address such as `sam@example.com`. */
export function isAddress(value: string): boolean {
	return ADDRESS.test(value);
}

/** Every address in a header such as `Sam <sam@example.com>, kim@example.com`, lower case. */
export function addressesIn(header: string): string[] {
	const found = header.match(
		/[^\s@<>,;"()[\]]+@[^\s@<>,;"()[\]]+\.[^\s@<>,;"()[\]]+/g,
	);
	return (found ?? []).map((address) => address.toLowerCase());
}

function unique(values: string[]): string[] {
	return [...new Set(values)];
}

// Threads -------------------------------------------------------------------

export type FoundThread = {
	gmailThreadId: string;
	subject: string;
	/** The newest message's From header, as written. */
	from: string;
	/** The newest message's To header, as written. */
	to: string;
	/** ISO time of the newest message; null when Gmail gave none. */
	lastMessageAt: string | null;
	snippet: string;
	messageCount: number;
	/** Every address in From, To and Cc of the thread's messages, lower case. */
	participants: string[];
};

type Header = { name: string; value: string };

function headersOf(payload: Rec | undefined): Header[] {
	return asArray(payload?.headers).flatMap((item) => {
		const header = asRecord(item);
		const name = text(header?.name);
		return name === "" ? [] : [{ name, value: text(header?.value) }];
	});
}

function headerValue(headers: Header[], name: string): string {
	const wanted = name.toLowerCase();
	return headers.find((h) => h.name.toLowerCase() === wanted)?.value ?? "";
}

function messageTime(message: Rec): string | null {
	const internal = Number(text(message.internalDate));
	if (Number.isFinite(internal) && internal > 0) {
		return new Date(internal).toISOString();
	}
	const parsed = Date.parse(
		headerValue(headersOf(asRecord(message.payload)), "Date"),
	);
	return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

/** What a list needs from a `threads.get` answer (any format). */
function summarise(gmailThreadId: string, answer: unknown): FoundThread {
	const messages = asArray(asRecord(answer)?.messages).flatMap((m) => {
		const message = asRecord(m);
		return message ? [message] : [];
	});
	const first = messages[0];
	const last = messages[messages.length - 1];
	const firstHeaders = headersOf(asRecord(first?.payload));
	const lastHeaders = headersOf(asRecord(last?.payload));
	const participants = unique(
		messages.flatMap((message) => {
			const headers = headersOf(asRecord(message.payload));
			return ["From", "To", "Cc"].flatMap((name) =>
				addressesIn(headerValue(headers, name)),
			);
		}),
	);
	return {
		gmailThreadId,
		subject: headerValue(firstHeaders, "Subject"),
		from: headerValue(lastHeaders, "From"),
		to: headerValue(lastHeaders, "To"),
		lastMessageAt: last ? messageTime(last) : null,
		snippet: text(last?.snippet),
		messageCount: messages.length,
		participants,
	};
}

const threadParams = (id: string, extra: Rec = {}) =>
	JSON.stringify({ userId: "me", id, ...extra });

/**
 * One thread's summary, from its headers only. Throws `GwsError` when Gmail
 * does not know the thread.
 */
export async function getThreadSummary(
	run: Run,
	gmailThreadId: string,
): Promise<FoundThread> {
	const answer = await run([
		"gmail",
		"users",
		"threads",
		"get",
		"--params",
		threadParams(gmailThreadId, { format: "metadata" }),
	]);
	return summarise(gmailThreadId, answer);
}

/**
 * Threads matching a Gmail search query, newest first, at most `limit`. Gmail
 * lists only IDs and snippets, so each thread's headers are read with one more
 * call, one after another.
 */
export async function searchThreads(
	run: Run,
	query: string,
	limit: number,
): Promise<FoundThread[]> {
	const listed = await run([
		"gmail",
		"users",
		"threads",
		"list",
		"--params",
		JSON.stringify({ userId: "me", q: query, maxResults: limit }),
	]);
	const ids = asArray(asRecord(listed)?.threads).flatMap((item) => {
		const id = text(asRecord(item)?.id);
		return id === "" ? [] : [id];
	});
	const found: FoundThread[] = [];
	for (const id of ids.slice(0, limit)) {
		found.push(await getThreadSummary(run, id));
	}
	return found;
}

export type ThreadMessage = {
	id: string;
	from: string;
	to: string;
	cc: string;
	/** ISO time; null when Gmail gave none. */
	date: string | null;
	/** The plain-text part, or the HTML part with its tags removed. */
	text: string;
	/** Names of attached files. They are never downloaded. */
	attachments: string[];
};

export type ReadThread = {
	subject: string;
	snippet: string;
	lastMessageAt: string | null;
	participants: string[];
	messages: ThreadMessage[];
};

function decode(data: unknown): string {
	return typeof data === "string"
		? Buffer.from(data, "base64url").toString("utf8")
		: "";
}

const ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
};

/** HTML as plain text: tags removed, line breaks kept, common entities decoded. */
export function stripHtml(html: string): string {
	return html
		.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, "")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
		.replace(/<[^>]*>/g, "")
		.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
			if (entity.startsWith("#x")) {
				return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
			}
			if (entity.startsWith("#")) {
				return String.fromCodePoint(Number(entity.slice(1)));
			}
			return ENTITIES[entity.toLowerCase()] ?? whole;
		})
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

/** The text of a message: the first plain-text part, else the first HTML part stripped. */
function bodyOf(payload: Rec | undefined): {
	text: string;
	attachments: string[];
} {
	const attachments: string[] = [];
	let plain: string | undefined;
	let html: string | undefined;
	const walk = (part: Rec | undefined) => {
		if (!part) return;
		const filename = text(part.filename);
		if (filename !== "") {
			attachments.push(filename);
		} else {
			const type = text(part.mimeType).toLowerCase();
			const data = decode(asRecord(part.body)?.data);
			if (type === "text/plain" && plain === undefined && data !== "") {
				plain = data;
			} else if (type === "text/html" && html === undefined && data !== "") {
				html = data;
			}
		}
		for (const child of asArray(part.parts)) walk(asRecord(child));
	};
	walk(payload);
	return {
		text: plain ?? (html === undefined ? "" : stripHtml(html)),
		attachments,
	};
}

/** One whole thread, newest message last. */
export async function readThread(
	run: Run,
	gmailThreadId: string,
): Promise<ReadThread> {
	const answer = await run([
		"gmail",
		"users",
		"threads",
		"get",
		"--params",
		threadParams(gmailThreadId, { format: "full" }),
	]);
	const summary = summarise(gmailThreadId, answer);
	const messages = asArray(asRecord(answer)?.messages).flatMap(
		(item): ThreadMessage[] => {
			const message = asRecord(item);
			if (!message) return [];
			const payload = asRecord(message.payload);
			const headers = headersOf(payload);
			const body = bodyOf(payload);
			return [
				{
					id: text(message.id),
					from: headerValue(headers, "From"),
					to: headerValue(headers, "To"),
					cc: headerValue(headers, "Cc"),
					date: messageTime(message),
					text: body.text,
					attachments: body.attachments,
				},
			];
		},
	);
	return {
		subject: summary.subject,
		snippet: summary.snippet,
		lastMessageAt: summary.lastMessageAt,
		participants: summary.participants,
		messages,
	};
}

// Sending -------------------------------------------------------------------

export type OutgoingMessage = {
	to: string[];
	cc?: string[];
	subject: string;
	/** Plain text. */
	body: string;
	/** Gmail's ID of the thread to reply in. */
	replyToThreadId?: string;
	/** Gmail's ID of the message to reply to; the thread's newest when only the thread is given. */
	replyToMessageId?: string;
};

/** A header value that is safe to write: no line break, and UTF-8 words when it needs them. */
function headerText(value: string): string {
	if (/[\r\n]/.test(value)) {
		throw new MailInputError("The subject cannot contain a line break");
	}
	return /^[\x20-\x7e]*$/.test(value)
		? value
		: `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

function wrap76(base64: string): string {
	return base64.match(/.{1,76}/g)?.join("\r\n") ?? "";
}

/** The message as RFC 5322 text, base64url, the way Gmail's `raw` wants it. */
export function buildRaw(
	message: OutgoingMessage,
	reply?: { messageId: string; references: string },
): string {
	const lines = [
		`To: ${message.to.join(", ")}`,
		...((message.cc ?? []).length > 0
			? [`Cc: ${(message.cc ?? []).join(", ")}`]
			: []),
		`Subject: ${headerText(message.subject)}`,
		"MIME-Version: 1.0",
		'Content-Type: text/plain; charset="UTF-8"',
		"Content-Transfer-Encoding: base64",
		...(reply
			? [
					`In-Reply-To: ${reply.messageId}`,
					`References: ${reply.references === "" ? reply.messageId : `${reply.references} ${reply.messageId}`}`,
				]
			: []),
		"",
		wrap76(Buffer.from(message.body, "utf8").toString("base64")),
	];
	return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}

/**
 * The RFC `Message-ID` and `References` of the message to reply to: the given
 * message, or the thread's newest.
 */
async function replyHeaders(
	run: Run,
	message: OutgoingMessage,
): Promise<{ messageId: string; references: string } | undefined> {
	let source: Rec | undefined;
	if (message.replyToMessageId !== undefined) {
		source = asRecord(
			await run([
				"gmail",
				"users",
				"messages",
				"get",
				"--params",
				JSON.stringify({
					userId: "me",
					id: message.replyToMessageId,
					format: "metadata",
				}),
			]),
		);
	} else if (message.replyToThreadId !== undefined) {
		const messages = asArray(
			asRecord(
				await run([
					"gmail",
					"users",
					"threads",
					"get",
					"--params",
					threadParams(message.replyToThreadId, { format: "metadata" }),
				]),
			)?.messages,
		);
		source = asRecord(messages[messages.length - 1]);
	}
	const headers = headersOf(asRecord(source?.payload));
	const messageId = headerValue(headers, "Message-ID");
	return messageId === ""
		? undefined
		: { messageId, references: headerValue(headers, "References") };
}

/**
 * Sends one message from the mailbox, in a thread when `replyToThreadId` or
 * `replyToMessageId` is given. The caller decides whether it may: this is the
 * only function here that writes to Google.
 */
export async function sendMessage(
	run: Run,
	message: OutgoingMessage,
): Promise<{ gmailMessageId: string; gmailThreadId: string }> {
	if (message.to.length === 0) {
		throw new MailInputError("The message has no recipient");
	}
	for (const address of [...message.to, ...(message.cc ?? [])]) {
		if (!isAddress(address)) {
			throw new MailInputError(`"${address}" is not an email address`);
		}
	}
	// Nothing is sent yet: a failure here, a timeout included, is a clean one.
	const reply = await replyHeaders(run, message).catch((error: unknown) => {
		throw error instanceof GwsError && error.maybeSent
			? new GwsError(error.message, error.exitCode)
			: error;
	});
	const raw = buildRaw(message, reply);
	const answer = asRecord(
		await run([
			"gmail",
			"users",
			"messages",
			"send",
			"--params",
			JSON.stringify({ userId: "me" }),
			"--json",
			JSON.stringify({
				raw,
				...(message.replyToThreadId === undefined
					? {}
					: { threadId: message.replyToThreadId }),
			}),
		]),
	);
	const gmailMessageId = text(answer?.id);
	if (gmailMessageId === "") {
		throw new GwsError(
			"Gmail answered the send without a message ID",
			null,
			true,
		);
	}
	return {
		gmailMessageId,
		gmailThreadId: text(answer?.threadId) || message.replyToThreadId || "",
	};
}

// Calendar ------------------------------------------------------------------

export type CalendarEvent = {
	id: string;
	title: string;
	/** `2026-11-25T14:00:00-03:00`, or a day (`2026-11-25`) for an all-day event. */
	start: string;
	end: string;
	/** Attendees' addresses, lower case. */
	attendees: string[];
	/** The video call link, else the event's page; null when there is none. */
	link: string | null;
	location: string;
};

function eventTime(value: unknown): string {
	const time = asRecord(value);
	return text(time?.dateTime) || text(time?.date);
}

/** The primary calendar's events between two times, in start order. Cancelled ones are left out. */
export async function listEvents(
	run: Run,
	{ from, to }: { from: Date; to: Date },
): Promise<CalendarEvent[]> {
	const answer = await run([
		"calendar",
		"events",
		"list",
		"--params",
		JSON.stringify({
			calendarId: "primary",
			timeMin: from.toISOString(),
			timeMax: to.toISOString(),
			singleEvents: true,
			orderBy: "startTime",
			maxResults: 250,
		}),
	]);
	return asArray(asRecord(answer)?.items).flatMap((item): CalendarEvent[] => {
		const event = asRecord(item);
		if (!event || text(event.status) === "cancelled") return [];
		return [
			{
				id: text(event.id),
				title: text(event.summary),
				start: eventTime(event.start),
				end: eventTime(event.end),
				attendees: unique(
					asArray(event.attendees).flatMap((a) => {
						const email = text(asRecord(a)?.email).toLowerCase();
						return email === "" ? [] : [email];
					}),
				),
				link: text(event.hangoutLink) || text(event.htmlLink) || null,
				location: text(event.location),
			},
		];
	});
}
