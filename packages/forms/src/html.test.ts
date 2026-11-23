import { describe, expect, it } from "vitest";
import { htmlReader, readHtml } from "./html.ts";
import { FormReadError, type Http } from "./reader.ts";
import { readForm } from "./readers.ts";

/** One field of `readHtml`, by label. */
function fieldOf(html: string, label: string) {
	return readHtml(html).fields.find((field) => field.label === label);
}

describe("readHtml labels", () => {
	it("reads label[for]", () => {
		const html = `<form><label for="n">Full name</label><input id="n" name="x"></form>`;
		expect(readHtml(html).fields.map((f) => f.label)).toEqual(["Full name"]);
	});

	it("reads a wrapping label without the control's own text", () => {
		const html = `<form><label>Your city <select name="c"><option value="">Pick</option><option>Berlin</option></select></label></form>`;
		expect(fieldOf(html, "Your city")?.options).toEqual(["Berlin"]);
	});

	it("reads aria-labelledby", () => {
		const html = `<form><span id="a">Phone number</span><input name="p" aria-labelledby="a"></form>`;
		expect(readHtml(html).fields[0]?.label).toBe("Phone number");
	});

	it("reads aria-label", () => {
		const html = `<form><input name="p" aria-label="Portfolio"></form>`;
		expect(readHtml(html).fields[0]?.label).toBe("Portfolio");
	});

	it("reads the legend of a radio group", () => {
		const html = `<form><fieldset><legend>Work permit</legend>
			<label><input type="radio" name="wp" value="a"> Citizen</label>
			<label><input type="radio" name="wp" value="b"> Visa holder</label></fieldset></form>`;
		expect(readHtml(html).fields).toEqual([
			{
				label: "Work permit",
				type: "choice",
				required: false,
				hint: null,
				options: ["Citizen", "Visa holder"],
			},
		]);
	});

	it("reads the placeholder", () => {
		const html = `<form><input name="p" placeholder="LinkedIn profile"></form>`;
		expect(readHtml(html).fields[0]?.label).toBe("LinkedIn profile");
	});

	it("makes the name readable", () => {
		const html = `<form><input name="first_name"><input name="lastName"><input name="job[title]"></form>`;
		expect(readHtml(html).fields.map((f) => f.label)).toEqual([
			"First name",
			"Last name",
			"Job title",
		]);
	});

	it("prefers label[for] to aria-label and the placeholder", () => {
		const html = `<form><label for="n">Visible</label><input id="n" aria-label="Aria" placeholder="Hint"></form>`;
		expect(readHtml(html).fields[0]?.label).toBe("Visible");
	});

	it("removes a trailing star and marks the field required", () => {
		const html = `<form><label for="e">Email *</label><input id="e" type="email"></form>`;
		expect(readHtml(html).fields[0]).toMatchObject({
			label: "Email",
			required: true,
		});
	});

	it("skips a control with no label, name or id", () => {
		expect(
			readHtml(`<form><input><input name="a"></form>`).fields,
		).toHaveLength(1);
	});
});

describe("readHtml types and required", () => {
	const html = `<form>
		<input name="t" type="text" required>
		<input name="e" type="email">
		<input name="ph" type="tel">
		<input name="n" type="number">
		<input name="s" type="search">
		<input name="u" type="url">
		<input name="d" type="date">
		<textarea name="ta" aria-required="true"></textarea>
		<select name="one"><option value="">Choose</option><option>A</option><option>B</option></select>
		<select name="many" multiple><option>X</option><option>Y</option></select>
		<input type="radio" name="yn" value="y" id="yn1"><label for="yn1">Yes</label>
		<input type="radio" name="yn" value="n" id="yn2"><label for="yn2">No</label>
		<label><input type="checkbox" name="lang" value="en"> English</label>
		<label><input type="checkbox" name="lang" value="de"> German</label>
		<label><input type="checkbox" name="agree"> I agree to the terms</label>
		<input type="file" name="cv" accept=".pdf, .doc">
	</form>`;
	const byLabel = new Map(readHtml(html).fields.map((f) => [f.label, f]));

	it.each([
		["T", "text"],
		["E", "text"],
		["Ph", "text"],
		["N", "text"],
		["S", "text"],
		["U", "link"],
		["D", "date"],
		["Ta", "long_text"],
		["One", "choice"],
		["Many", "multi_choice"],
		["Yn", "yes_no"],
		["Lang", "multi_choice"],
		["I agree to the terms", "yes_no"],
		["Cv", "file"],
	])("%s is %s", (label, type) => {
		expect(byLabel.get(label)?.type).toBe(type);
	});

	it("reads required, options and the accept hint", () => {
		expect(byLabel.get("T")?.required).toBe(true);
		expect(byLabel.get("E")?.required).toBe(false);
		expect(byLabel.get("Ta")?.required).toBe(true);
		expect(byLabel.get("One")?.options).toEqual(["A", "B"]);
		expect(byLabel.get("Many")?.options).toEqual(["X", "Y"]);
		expect(byLabel.get("Lang")?.options).toEqual(["English", "German"]);
		expect(byLabel.get("Yn")?.options).toEqual([]);
		expect(byLabel.get("Cv")?.hint).toBe("Accepted: .pdf, .doc");
	});

	it("reads aria-describedby as the hint", () => {
		const page = `<form><input name="a" aria-describedby="h"><p id="h">At most 100 words.</p></form>`;
		expect(readHtml(page).fields[0]?.hint).toBe("At most 100 words.");
	});

	it("drops a disabled first option", () => {
		const page = `<form><select name="s"><option disabled selected>Select one</option><option>A</option></select></form>`;
		expect(readHtml(page).fields[0]?.options).toEqual(["A"]);
	});
});

describe("readHtml skips", () => {
	it("skips hidden controls, buttons, passwords and tokens", () => {
		const html = `<form>
			<input type="hidden" name="x">
			<input type="submit" value="Send">
			<input type="button"><input type="reset"><input type="image">
			<input type="password" name="pw">
			<input name="csrf_value">
			<input name="authenticity_token">
			<input name="honeypot">
			<input name="_gotcha">
			<textarea name="g-recaptcha-response"></textarea>
			<input name="a" style="display: none">
			<input name="b" hidden>
			<div aria-hidden="true"><input name="c"></div>
			<div style="display:none"><input name="d"></div>
			<input name="real_one"><input name="real_two"><input name="real_three"><input name="real_four">
		</form>`;
		expect(readHtml(html).fields.map((f) => f.label)).toEqual([
			"Real one",
			"Real two",
			"Real three",
			"Real four",
		]);
	});

	it("keeps the first of two fields with the same label and says so", () => {
		const html = `<form><label>Email<input name="a"></label><label>EMAIL<input name="b"></label><input name="c"></form>`;
		const read = readHtml(html);
		expect(read.fields.map((f) => f.label)).toEqual(["Email", "C"]);
		expect(read.note).toBe(
			"1 control(s) with a label already listed were skipped.",
		);
	});
});

describe("readHtml picks the form", () => {
	it("takes the form with the most controls", () => {
		const html = `<form action="/search"><input name="q"></form>
			<form id="apply"><input name="name"><input name="email"><textarea name="why"></textarea></form>`;
		expect(readHtml(html).fields.map((f) => f.label)).toEqual([
			"Name",
			"Email",
			"Why",
		]);
	});

	it("takes the whole document when there is no form", () => {
		const html = `<div><input name="name"><textarea name="why"></textarea></div>`;
		expect(readHtml(html).fields).toHaveLength(2);
	});
});

describe("readHtml with no fields", () => {
	it("reports a login form", () => {
		const html = `<form><input name="email"><input type="password" name="pw"><button>Log in</button></form>`;
		const read = readHtml(html);
		expect(read.fields).toEqual([]);
		expect(read.note).toContain("behind a login");
	});

	it("names an applicant system's iframe and its address", () => {
		const html = `<body><iframe src="https://boards.greenhouse.io/embed/job_app?for=acmewidgets&token=1"></iframe></body>`;
		const read = readHtml(html);
		expect(read.fields).toEqual([]);
		expect(read.note).toContain(
			"https://boards.greenhouse.io/embed/job_app?for=acmewidgets&token=1",
		);
		expect(read.note).toContain("Paste that link instead");
	});

	it("reports a captcha", () => {
		const html = `<body><div class="g-recaptcha" data-sitekey="k"></div></body>`;
		expect(readHtml(html).note).toContain("captcha");
	});

	it("reports nothing found", () => {
		const read = readHtml(`<body><p>Apply by email.</p></body>`);
		expect(read.fields).toEqual([]);
		expect(read.note).toContain("No form controls were found");
	});
});

const APPLY_PAGE = `<html><body><form>
	<label for="n">Name *</label><input id="n" name="name" required>
	<label for="m">Why us?</label><textarea id="m" name="why"></textarea>
</form></body></html>`;

function fake(answer: () => Response) {
	const calls: { url: string; init: RequestInit | undefined }[] = [];
	const http: Http = async (input, init) => {
		calls.push({ url: String(input), init });
		return answer();
	};
	return { calls, http };
}

const firecrawl = { url: "http://127.0.0.1:3002/", token: "secret" };
const page = new URL("https://careers.acmewidgets.test/apply/1");

describe("htmlReader", () => {
	it("posts to Firecrawl's v2 scrape with the token and reads the page", async () => {
		const { calls, http } = fake(() =>
			Response.json({
				success: true,
				data: { rawHtml: APPLY_PAGE, metadata: { statusCode: 200 } },
			}),
		);
		const read = await htmlReader.read(page, { http, firecrawl });
		expect(calls).toHaveLength(1);
		expect(calls[0]?.url).toBe("http://127.0.0.1:3002/v2/scrape");
		expect(calls[0]?.init?.method).toBe("POST");
		expect(new Headers(calls[0]?.init?.headers).get("authorization")).toBe(
			"Bearer secret",
		);
		expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
			url: page.href,
			formats: ["rawHtml"],
			waitFor: 3000,
		});
		expect(read.reader).toBe("html");
		expect(read.mode).toBe("browser");
		expect(read.fields.map((f) => f.label)).toEqual(["Name", "Why us?"]);
	});

	it("sends no authorization without a token", async () => {
		const { calls, http } = fake(() =>
			Response.json({ success: true, data: { rawHtml: APPLY_PAGE } }),
		);
		await htmlReader.read(page, {
			http,
			firecrawl: { url: "http://firecrawl:3002", token: null },
		});
		expect(new Headers(calls[0]?.init?.headers).has("authorization")).toBe(
			false,
		);
	});

	it("is not configured without Firecrawl and does not call http", async () => {
		const { calls, http } = fake(() => Response.json({}));
		const error = await htmlReader
			.read(page, { http, firecrawl: null })
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(FormReadError);
		expect((error as FormReadError).kind).toBe("not_configured");
		expect((error as FormReadError).message).toBe(
			"Firecrawl is not configured",
		);
		expect(calls).toHaveLength(0);
	});

	it("fails on an HTTP error and on success false", async () => {
		const down = fake(() => new Response("", { status: 502 }));
		await expect(
			htmlReader.read(page, { http: down.http, firecrawl }),
		).rejects.toThrow("HTTP 502");
		const refused = fake(() =>
			Response.json({ success: false, error: "Unsupported URL" }),
		);
		await expect(
			htmlReader.read(page, { http: refused.http, firecrawl }),
		).rejects.toThrow("Unsupported URL");
	});

	it("keeps the service's error text when it answers a status that is not ok", async () => {
		const unsupported = fake(
			() =>
				new Response(
					JSON.stringify({ success: false, error: "Blocked private address" }),
					{ status: 400, headers: { "content-type": "application/json" } },
				),
		);
		await expect(
			htmlReader.read(page, { http: unsupported.http, firecrawl }),
		).rejects.toThrow(/HTTP 400.*Blocked private address/);
		// Text that is not JSON is shown too, short, and an empty body adds nothing.
		const plain = fake(
			() => new Response("upstream timed out", { status: 504 }),
		);
		await expect(
			htmlReader.read(page, { http: plain.http, firecrawl }),
		).rejects.toThrow(/HTTP 504.*upstream timed out/);
		const long = fake(() => new Response("x".repeat(5000), { status: 500 }));
		const error = await htmlReader
			.read(page, { http: long.http, firecrawl })
			.catch((e: unknown) => e as Error);
		expect((error as Error).message.length).toBeLessThan(400);
	});

	it.each([
		"https://127.0.0.1/apply",
		"https://localhost./apply",
		"https://[::1]/apply",
		"https://10.1.2.3/apply",
		"http://postgres:5432/",
		"https://sub.localhost/x",
		"https://lnkd.in/abc",
		"https://br.linkedin.com/jobs/view/1",
	])("never sends %s to Firecrawl", async (link) => {
		const { calls, http } = fake(() => Response.json({}));
		await expect(
			htmlReader.read(new URL(link), { http, firecrawl }),
		).rejects.toThrow(FormReadError);
		expect(calls).toHaveLength(0);
	});

	it("drops the page and answers link-only when Firecrawl ended on LinkedIn after a redirect", async () => {
		for (const final of [
			"https://www.linkedin.com/jobs/view/123",
			"https://LNKD.in/abc",
			"https://touch.www.linkedin.com./x",
		]) {
			const { http } = fake(() =>
				Response.json({
					success: true,
					data: {
						rawHtml: APPLY_PAGE,
						metadata: {
							statusCode: 200,
							sourceURL: page.href,
							url: final,
						},
					},
				}),
			);
			const read = await htmlReader.read(page, { http, firecrawl });
			expect(read.mode, final).toBe("link_only");
			expect(read.fields, final).toEqual([]);
			expect(read.note, final).toContain("LinkedIn");
		}
	});

	it("drops the page and refuses when Firecrawl ended on an address of this machine or its network", async () => {
		for (const final of [
			"http://127.0.0.1:4400/api/ping",
			"http://localhost./",
			"http://[::1]:3002/health",
			"http://api:4400/x",
			"http://169.254.169.254/latest",
		]) {
			const { http } = fake(() =>
				Response.json({
					success: true,
					data: {
						rawHtml: APPLY_PAGE,
						metadata: { statusCode: 200, url: final },
					},
				}),
			);
			const error = await htmlReader
				.read(page, { http, firecrawl })
				.catch((e: unknown) => e);
			expect(error, final).toBeInstanceOf(FormReadError);
			expect((error as FormReadError).message, final).toContain("redirected");
		}
	});

	it("reads the page when it ended on a public address, even another one, or says nothing of it", async () => {
		for (const metadata of [
			{ statusCode: 200, url: "https://boards.greenhouse.io/acme/jobs/1" },
			{ statusCode: 200, url: page.href, sourceURL: page.href },
			{ statusCode: 200 },
			{ statusCode: 200, url: 5 },
		]) {
			const { http } = fake(() =>
				Response.json({
					success: true,
					data: { rawHtml: APPLY_PAGE, metadata },
				}),
			);
			const read = await htmlReader.read(page, { http, firecrawl });
			expect(read.fields.length, JSON.stringify(metadata)).toBe(2);
		}
	});

	it("answers no fields for a page that answered an error status", async () => {
		const { http } = fake(() =>
			Response.json({
				success: true,
				data: { rawHtml: "<p>Not found</p>", metadata: { statusCode: 404 } },
			}),
		);
		const read = await htmlReader.read(page, { http, firecrawl });
		expect(read.fields).toEqual([]);
		expect(read.note).toContain("HTTP 404");
	});

	it("never sends a LinkedIn link to Firecrawl", async () => {
		const { calls, http } = fake(() => Response.json({}));
		await expect(
			htmlReader.read(new URL("https://www.linkedin.com/jobs/view/1"), {
				http,
				firecrawl,
			}),
		).rejects.toThrow(FormReadError);
		expect(calls).toHaveLength(0);
	});
});

describe("readForm", () => {
	it("chooses by the link, first match wins", async () => {
		const { calls, http } = fake(() =>
			Response.json({ success: true, data: { rawHtml: APPLY_PAGE } }),
		);
		const read = await readForm(page, { http, firecrawl });
		expect(read.reader).toBe("html");
		expect(calls[0]?.url).toBe("http://127.0.0.1:3002/v2/scrape");
		// A Greenhouse link we cannot parse falls through to html.
		const other = await readForm(
			new URL("https://careers.acmewidgets.test/jobs?gh_jid=5"),
			{ http, firecrawl },
		);
		expect(other.reader).toBe("html");
	});
});
