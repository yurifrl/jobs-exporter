// The Playwright driver against a real browser and a form served by this
// test, on this machine: nothing here opens any page that is not served by
// `serve()` below, and nothing is sent anywhere else.
//
// The browser is the Playwright container (`task run:deps`, which runs
// `playwright run-server`) or, where a container cannot be started, a
// Chromium that `playwright-core`'s `launchServer` runs locally; either way
// the driver connects to it at PLAYWRIGHT_WS_URL. Without that variable the
// browser tests are skipped, as the Postgres tests are without
// TEST_DATABASE_URL.
//
//   PLAYWRIGHT_WS_URL=ws://127.0.0.1:3000/ bun run --filter @exporter/apply test
//
// PLAYWRIGHT_TEST_BIND (default 127.0.0.1) is where the test server listens,
// and PLAYWRIGHT_TEST_HOST (default 127.0.0.1) is the name the browser uses
// for it: they differ when the browser is in a container.
//
// The browser server must be started with `--unsafe`, so the driver can set
// the launch arguments that block LinkedIn (see playwright.ts); the driver
// refuses to work with a server that does not take them.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { PageReadError } from "./driver.ts";
import { buildPlan, type PlanField } from "./plan.ts";
import {
	checkBrowserAddress,
	createPlaywrightDriver,
	PlaywrightAddressError,
} from "./playwright.ts";

const WS = process.env.PLAYWRIGHT_WS_URL;
const BIND = process.env.PLAYWRIGHT_TEST_BIND ?? "127.0.0.1";
const HOST = process.env.PLAYWRIGHT_TEST_HOST ?? "127.0.0.1";

if (!WS) {
	process.stderr.write(
		"playwright.test.ts: browser tests skipped, PLAYWRIGHT_WS_URL is not set (needs the Playwright container or a local browser server)\n",
	);
}

describe("checkBrowserAddress", () => {
	it("accepts this machine and the playwright service", () => {
		expect(checkBrowserAddress("ws://127.0.0.1:3000/")).toBe(
			"ws://127.0.0.1:3000/",
		);
		expect(checkBrowserAddress("ws://localhost:3000/")).toBe(
			"ws://localhost:3000/",
		);
		expect(checkBrowserAddress("ws://playwright:3000/")).toBe(
			"ws://playwright:3000/",
		);
		expect(checkBrowserAddress("wss://[::1]:3000/x")).toBe(
			"wss://[::1]:3000/x",
		);
	});

	it("refuses any other host, scheme or credentials", () => {
		for (const bad of [
			"ws://example.com:3000/",
			"ws://127.0.0.1.example.com/",
			"http://127.0.0.1:3000/",
			"ws://user:pw@127.0.0.1:3000/",
			"not an address",
			"ws://www.linkedin.com/",
			"ws://10.0.0.5:3000/",
		]) {
			expect(() => checkBrowserAddress(bad), bad).toThrow(
				PlaywrightAddressError,
			);
		}
	});

	it("does not connect to an address it refuses", async () => {
		const driver = createPlaywrightDriver({ wsUrl: "ws://example.com:3000/" });
		const result = await driver.run(
			{
				url: "https://jobs.example.test/x",
				steps: [],
				submitSelector: "#go",
				unmatchedRequired: [],
				unusedFields: [],
				notes: [],
				problems: [],
			},
			{ preview: true, timeoutMs: 5000 },
			{ cvHtml: null, coverLetterHtml: null },
		);
		expect(result.outcome).toBe("failed");
		expect(result.reason).toMatch(
			/could not reach the browser.*not this machine/,
		);
	});

	it("never opens an address that is not public, before it connects to anything", async () => {
		const driver = createPlaywrightDriver({ wsUrl: "ws://127.0.0.1:1/" });
		for (const url of [
			"http://127.0.0.1:4400/",
			"http://localhost./",
			"http://api:4400/",
			"http://10.0.0.5/",
		]) {
			const result = await driver.run(
				{
					url,
					steps: [],
					submitSelector: "#go",
					unmatchedRequired: [],
					unusedFields: [],
					notes: [],
					problems: [],
				},
				{ preview: false, timeoutMs: 5000 },
				{ cvHtml: null, coverLetterHtml: null },
			);
			expect(result.outcome, url).toBe("failed");
			expect(result.reason, url).toMatch(/not a public address/);
			await expect(driver.readPage(url, { timeoutMs: 5000 })).rejects.toThrow(
				/not a public address/,
			);
		}
	});

	it("never opens LinkedIn, before it connects to anything", async () => {
		const driver = createPlaywrightDriver({ wsUrl: "ws://127.0.0.1:1/" });
		const result = await driver.run(
			{
				url: "https://www.linkedin.com/jobs/view/1",
				steps: [],
				submitSelector: "#go",
				unmatchedRequired: [],
				unusedFields: [],
				notes: [],
				problems: [],
			},
			{ preview: false, timeoutMs: 5000 },
			{ cvHtml: null, coverLetterHtml: null },
		);
		expect(result.outcome).toBe("failed");
		expect(result.reason).toMatch(/LinkedIn/);
		await expect(
			driver.readPage("https://lnkd.in/abc", { timeoutMs: 5000 }),
		).rejects.toThrow(/LinkedIn/);
	});
});

// The test site ----------------------------------------------------------------

type Posted = {
	path: string;
	fields: Record<string, string[]>;
	files: { field: string; name: string; size: number; head: string }[];
};

const FORM = `<!doctype html><html><head><title>Apply</title></head><body>
<form action="/send" method="post" enctype="multipart/form-data">
 <label for="name">Full name *</label><input id="name" name="name" required>
 <label for="email">Email *</label><input id="email" name="email" type="email" required>
 <label for="about">About you</label><textarea id="about" name="about"></textarea>
 <label for="country">Country</label>
 <select id="country" name="country"><option value="">Pick one</option><option value="de">Germany</option><option value="br">Brazil</option></select>
 <fieldset><legend>Work permit *</legend>
  <label><input type="radio" name="permit" value="y" required> Yes</label>
  <label><input type="radio" name="permit" value="n"> No</label>
 </fieldset>
 <fieldset><legend>Interests</legend>
  <label><input type="checkbox" name="interest" value="music"> Music</label>
  <label><input type="checkbox" name="interest" value="chess"> Chess</label>
  <label><input type="checkbox" name="interest" value="go"> Go</label>
 </fieldset>
 <label><input type="checkbox" name="terms" id="terms" required> I accept the terms</label>
 <label for="start">Start date</label><input id="start" type="date" name="start">
 <label for="cv">Resume / CV *</label><input id="cv" type="file" name="cv">
 <label for="ref">Reference letter</label><input id="ref" type="file" name="ref">
 <button type="submit">Send application</button>
</form></body></html>`;

const page = (body: string) =>
	`<!doctype html><html><body>${body}</body></html>`;

/** The fields of a multipart body: text values and the files' names and sizes. */
function parseMultipart(
	body: Buffer,
	contentType: string,
): Omit<Posted, "path"> {
	const boundary = /boundary=(.+)$/.exec(contentType)?.[1];
	const out: Omit<Posted, "path"> = { fields: {}, files: [] };
	if (!boundary) {
		for (const [key, value] of new URLSearchParams(body.toString("utf8"))) {
			out.fields[key] = [...(out.fields[key] ?? []), value];
		}
		return out;
	}
	const delimiter = Buffer.from(`--${boundary}`);
	let from = body.indexOf(delimiter);
	while (from >= 0) {
		const next = body.indexOf(delimiter, from + delimiter.length);
		if (next < 0) break;
		const part = body.subarray(from + delimiter.length + 2, next - 2);
		const split = part.indexOf("\r\n\r\n");
		const head = part.subarray(0, split).toString("utf8");
		const content = part.subarray(split + 4);
		const name = /name="([^"]*)"/.exec(head)?.[1] ?? "";
		const file = /filename="([^"]*)"/.exec(head)?.[1];
		if (file !== undefined) {
			if (file !== "" || content.length > 0) {
				out.files.push({
					field: name,
					name: file,
					size: content.length,
					head: content.subarray(0, 5).toString("latin1"),
				});
			}
		} else {
			out.fields[name] = [
				...(out.fields[name] ?? []),
				content.toString("utf8"),
			];
		}
		from = next;
	}
	return out;
}

function serve() {
	const posts: Posted[] = [];
	const hosts: string[] = [];
	const server: Server = createServer(
		(request: IncomingMessage, response: ServerResponse) => {
			hosts.push(String(request.headers.host));
			const url = new URL(request.url ?? "/", "http://test.local");
			const html = (status: number, body: string) => {
				response.writeHead(status, { "content-type": "text/html" });
				response.end(page(body));
			};
			if (request.method === "POST") {
				const chunks: Buffer[] = [];
				request.on("data", (chunk: Buffer) => chunks.push(chunk));
				request.on("end", () => {
					const parsed = parseMultipart(
						Buffer.concat(chunks),
						String(request.headers["content-type"] ?? ""),
					);
					posts.push({ path: url.pathname, ...parsed });
					if (url.pathname === "/send") {
						response.writeHead(303, { location: "/thanks" });
						response.end();
					} else if (url.pathname === "/send-same") {
						html(200, "<p>Thank you for applying</p>");
					} else if (url.pathname === "/send-bad") {
						html(
							200,
							`<div class="error">Email is not valid</div><form action="/send-bad" method="post"><input name="email" aria-label="Email"><button type="submit">Send</button></form>`,
						);
					} else {
						html(500, "<p>Server error</p>");
					}
				});
				return;
			}
			switch (url.pathname) {
				case "/form":
					response.writeHead(200, { "content-type": "text/html" });
					response.end(FORM);
					return;
				case "/letter":
					html(
						200,
						`<form action="/send" method="post" enctype="multipart/form-data">
 <label for="letter">Cover letter</label><textarea id="letter" name="letter"></textarea>
 <label for="letter-file">Cover letter, as a file</label><input id="letter-file" type="file" name="letter-file">
 <button type="submit">Send</button>
</form>`,
					);
					return;
				case "/thanks":
					html(200, "<h1>Thank you</h1><p>We received your application.</p>");
					return;
				case "/login":
					html(
						200,
						`<form action="/login" method="post"><input name="user" aria-label="User"><input type="password" name="pw" aria-label="Password"><button type="submit">Log in</button></form>`,
					);
					return;
				case "/captcha":
					html(
						200,
						`<form action="/send" method="post"><input name="a" aria-label="A"><iframe src="/recaptcha/api2/anchor" title="captcha"></iframe><button type="submit">Send</button></form>`,
					);
					return;
				case "/maxlen":
					html(
						200,
						`<form action="/send" method="post"><label for="c">Code</label><input id="c" name="code" maxlength="3"><button type="submit">Send</button></form>`,
					);
					return;
				case "/to-send-bad":
					html(
						200,
						`<form action="/send-same" method="post"><label for="e">Email</label><input id="e" name="email"><button type="submit">Send</button></form>`,
					);
					return;
				case "/bad-form":
					html(
						200,
						`<form action="/send-bad" method="post"><label for="e">Email</label><input id="e" name="email"><button type="submit">Send</button></form>`,
					);
					return;
				case "/server-error":
					html(
						200,
						`<form action="/boom" method="post"><label for="e">Email</label><input id="e" name="email"><button type="submit">Send</button></form>`,
					);
					return;
				case "/recaptcha/api2/anchor":
					html(200, "<p>captcha frame</p>");
					return;
				case "/to-linkedin":
					response.writeHead(302, {
						location: `http://www.linkedin.com:${(server.address() as { port: number }).port}/jobs/view/1`,
					});
					response.end();
					return;
				default:
					html(404, "<p>Not found</p>");
			}
		},
	);
	return { server, posts, hosts };
}

describe.skipIf(!WS)("the playwright driver (a real browser)", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
	const site = serve();
	let base = "";
	let folder = "";
	const driver = createPlaywrightDriver({
		wsUrl: WS as string,
		// The test server is on this machine.
		allowPrivateAddresses: true,
	});
	const png = (bytes: Uint8Array | null) =>
		bytes !== null &&
		Buffer.from(bytes.subarray(0, 4)).toString("hex") === "89504e47";

	beforeAll(async () => {
		await new Promise<void>((done) => site.server.listen(0, BIND, done));
		base = `http://${HOST}:${(site.server.address() as { port: number }).port}`;
		folder = await mkdtemp(path.join(tmpdir(), "apply-test-"));
	});
	afterAll(async () => {
		await new Promise((done) => site.server.close(done));
		await rm(folder, { recursive: true, force: true });
	});
	beforeEach(() => {
		site.posts.length = 0;
		site.hosts.length = 0;
	});

	/** The fields of the test form, filled in the way the user would. */
	async function fields(): Promise<PlanField[]> {
		const reference = path.join(folder, "reference.txt");
		await writeFile(reference, "A reference letter");
		return [
			{ label: "Full name", type: "text", value: { text: "Ada Lovelace" } },
			{ label: "Email", type: "text", value: { text: "ada@example.test" } },
			{
				label: "About you",
				type: "long_text",
				value: { text: "First line\nSecond line" },
			},
			{ label: "Country", type: "choice", value: { text: "brazil" } },
			{ label: "Work permit", type: "yes_no", value: { yesNo: true } },
			{
				label: "Interests",
				type: "multi_choice",
				value: { choices: ["Music", "Go"] },
			},
			{ label: "I accept the terms", type: "yes_no", value: { yesNo: true } },
			{ label: "Start date", type: "date", value: { date: "2027-01-04" } },
			{ label: "Resume / CV", type: "file", value: { fileName: "cv.pdf" } },
			{
				label: "Reference letter",
				type: "file",
				value: { fileName: "reference.txt", fileLocation: reference },
			},
		];
	}

	async function planFor(url: string, over?: PlanField[]) {
		const read = await driver.readPage(url, { timeoutMs: 60_000 });
		return buildPlan(
			read.html,
			url,
			over ?? (await fields()),
			{
				cv: { name: "cv.pdf" },
				coverLetter: null,
			},
			// The test server is on this machine.
			{ allowPrivateAddresses: true },
		);
	}

	const options = (preview: boolean) => ({ preview, timeoutMs: 100_000 });
	const CV = "<html><body><h1>Ada Lovelace</h1><p>Engineer</p></body></html>";

	it("reads a page's HTML after it loaded", async () => {
		const read = await driver.readPage(`${base}/form`, { timeoutMs: 60_000 });
		expect(read.html).toContain("Send application");
		expect(read.finalUrl).toBe(`${base}/form`);
	});

	it("fills the form, submits it, and the server receives the right values", async () => {
		const plan = await planFor(`${base}/form`);
		expect(plan.problems).toEqual([]);
		expect(plan.unmatchedRequired).toEqual([]);
		expect(plan.unusedFields).toEqual([]);

		const result = await driver.run(plan, options(false), {
			cvHtml: CV,
			coverLetterHtml: null,
		});
		expect(result.reason).toBeNull();
		expect(result.outcome).toBe("submitted");
		expect(result.finalUrl).toBe(`${base}/thanks`);
		expect(result.pageText).toContain("We received your application.");
		expect(png(result.before)).toBe(true);
		expect(png(result.after)).toBe(true);

		expect(site.posts).toHaveLength(1);
		const posted = site.posts[0] as Posted;
		expect(posted.path).toBe("/send");
		expect(posted.fields).toMatchObject({
			name: ["Ada Lovelace"],
			email: ["ada@example.test"],
			about: ["First line\r\nSecond line"],
			country: ["br"],
			permit: ["y"],
			interest: ["music", "go"],
			terms: ["on"],
			start: ["2027-01-04"],
		});
		const files = Object.fromEntries(posted.files.map((f) => [f.field, f]));
		expect(files.cv).toMatchObject({ name: "cv.pdf", head: "%PDF-" });
		expect(files.cv?.size).toBeGreaterThan(500);
		expect(files.ref).toMatchObject({
			name: "reference.txt",
			size: "A reference letter".length,
		});
	});

	it("fills a letter field with the letter and uploads it as a PDF", async () => {
		const LETTER = "<html><body><p>Dear Acme,</p><p>I write.</p></body></html>";
		const read = await driver.readPage(`${base}/letter`, {
			timeoutMs: 60_000,
		});
		const plan = buildPlan(
			read.html,
			`${base}/letter`,
			[
				{ label: "Cover letter", type: "long_text", value: null },
				{ label: "Cover letter, as a file", type: "file", value: null },
			],
			{
				cv: null,
				coverLetter: { name: "cover-letter.pdf", text: "Dear Acme," },
			},
			// The test server is on this machine.
			{ allowPrivateAddresses: true },
		);
		expect(plan.steps).toContainEqual({
			kind: "fill",
			selector: "#letter",
			value: "Dear Acme,",
		});
		expect(plan.steps).toContainEqual({
			kind: "upload",
			selector: "#letter-file",
			file: { kind: "letter", name: "cover-letter.pdf", text: "Dear Acme," },
		});
		const result = await driver.run(plan, options(false), {
			cvHtml: null,
			coverLetterHtml: LETTER,
		});
		expect(result.outcome).toBe("submitted");
		const posted = site.posts[0] as Posted;
		expect(posted.fields.letter).toEqual(["Dear Acme,"]);
		const files = Object.fromEntries(posted.files.map((f) => [f.field, f]));
		expect(files["letter-file"]).toMatchObject({
			name: "cover-letter.pdf",
			head: "%PDF-",
		});
		expect(files["letter-file"]?.size).toBeGreaterThan(500);
	});

	it("a preview fills the form, keeps the screenshot and posts nothing", async () => {
		const plan = await planFor(`${base}/form`);
		const result = await driver.run(plan, options(true), {
			cvHtml: CV,
			coverLetterHtml: null,
		});
		expect(result.outcome).toBe("previewed");
		expect(result.reason).toBeNull();
		expect(png(result.before)).toBe(true);
		expect(result.after).toBeNull();
		expect(result.finalUrl).toBe(`${base}/form`);
		expect(site.posts).toEqual([]);
	});

	it("fails on a selector that is not on the page, and posts nothing", async () => {
		const plan = await planFor(`${base}/form`);
		const broken = {
			...plan,
			steps: [
				{ kind: "fill" as const, selector: "#no-such-field", value: "x" },
				...plan.steps,
			],
		};
		const result = await driver.run(broken, options(false), {
			cvHtml: CV,
			coverLetterHtml: null,
		});
		expect(result.outcome).toBe("failed");
		expect(result.reason).toMatch(/#no-such-field matched nothing/);
		expect(png(result.before)).toBe(true);
		expect(site.posts).toEqual([]);
	});

	it("fails rather than send a value the page changed", async () => {
		const plan = await planFor(`${base}/maxlen`, [
			{ label: "Code", type: "text", value: { text: "ABCDEFG" } },
		]);
		const result = await driver.run(plan, options(false), {
			cvHtml: null,
			coverLetterHtml: null,
		});
		expect(result.outcome).toBe("failed");
		expect(result.reason).toMatch(/changed the value of #c/);
		expect(site.posts).toEqual([]);
	});

	it("fails on a login page: a password field", async () => {
		await expect(
			driver.readPage(`${base}/login`, { timeoutMs: 60_000 }),
		).rejects.toThrow(PageReadError);
		const result = await driver.run(
			{
				url: `${base}/login`,
				steps: [],
				submitSelector: "button",
				unmatchedRequired: [],
				unusedFields: [],
				notes: [],
				problems: [],
			},
			options(false),
			{ cvHtml: null, coverLetterHtml: null },
		);
		expect(result.outcome).toBe("failed");
		expect(result.reason).toMatch(/login form \(a password field\)/);
		expect(png(result.before)).toBe(true);
		expect(site.posts).toEqual([]);
	});

	it("fails on a captcha frame", async () => {
		const result = await driver.run(
			{
				url: `${base}/captcha`,
				steps: [],
				submitSelector: "button",
				unmatchedRequired: [],
				unusedFields: [],
				notes: [],
				problems: [],
			},
			options(false),
			{ cvHtml: null, coverLetterHtml: null },
		);
		expect(result.outcome).toBe("failed");
		expect(result.reason).toMatch(/captcha/);
		expect(site.posts).toEqual([]);
	});

	it("fails with the browser's own message when the form is refused after the click", async () => {
		// A plan with no step for the required fields: the browser's validation
		// stops the form.
		const plan = await planFor(`${base}/form`);
		const result = await driver.run({ ...plan, steps: [] }, options(false), {
			cvHtml: null,
			coverLetterHtml: null,
		});
		expect(result.outcome).toBe("failed");
		expect(result.reason).toMatch(/the form showed errors after the click/);
		expect(result.reason).toMatch(/Full name \*?: /);
		expect(result.reason).not.toMatch(/may have been received/);
		expect(site.posts).toEqual([]);
	});

	it("fails with the page's error text when the server sends the form back", async () => {
		const plan = await planFor(`${base}/bad-form`, [
			{ label: "Email", type: "text", value: { text: "nope" } },
		]);
		const result = await driver.run(plan, options(false), {
			cvHtml: null,
			coverLetterHtml: null,
		});
		expect(result.outcome).toBe("failed");
		expect(result.reason).toMatch(/Email is not valid/);
		expect(site.posts).toHaveLength(1);
	});

	it("fails when the server answers an error to the form, and says it may have been received", async () => {
		const plan = await planFor(`${base}/server-error`, [
			{ label: "Email", type: "text", value: { text: "ada@example.test" } },
		]);
		const result = await driver.run(plan, options(false), {
			cvHtml: null,
			coverLetterHtml: null,
		});
		expect(result.outcome).toBe("failed");
		expect(result.reason).toMatch(/server answered HTTP 500/);
		expect(result.reason).toMatch(/may have been received/);
	});

	it("counts a page with no form after the click as submitted, with no redirect", async () => {
		const plan = await planFor(`${base}/to-send-bad`, [
			{ label: "Email", type: "text", value: { text: "ada@example.test" } },
		]);
		const result = await driver.run(plan, options(false), {
			cvHtml: null,
			coverLetterHtml: null,
		});
		expect(result.outcome).toBe("submitted");
		expect(result.pageText).toContain("Thank you for applying");
	});

	it("prints HTML to a PDF", async () => {
		const pdf = await driver.renderPdf(CV);
		expect(Buffer.from(pdf.subarray(0, 5)).toString("latin1")).toBe("%PDF-");
		expect(pdf.length).toBeGreaterThan(500);
	});

	it("stops a redirect to LinkedIn inside the browser: the name does not resolve", async () => {
		await expect(
			driver.readPage(`${base}/to-linkedin`, { timeoutMs: 60_000 }),
		).rejects.toThrow(/LinkedIn/);
		const result = await driver.run(
			{
				url: `${base}/to-linkedin`,
				steps: [],
				submitSelector: "button",
				unmatchedRequired: [],
				unusedFields: [],
				notes: [],
				problems: [],
			},
			options(false),
			{ cvHtml: null, coverLetterHtml: null },
		);
		expect(result.outcome).toBe("failed");
		expect(result.reason).toMatch(/redirected to LinkedIn/);
		// Nothing came to this server under that name either (the redirect's
		// port is this server's; a browser without the block would have come).
		expect(site.hosts.filter((host) => /linkedin/i.test(host))).toEqual([]);
		expect(site.posts).toEqual([]);
	});
});
