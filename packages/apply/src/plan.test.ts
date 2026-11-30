import { describe, expect, it } from "vitest";
import {
	buildPlan,
	type PlanField,
	type PlanFiles,
	type PlanLetter,
	type PlanValue,
} from "./plan.ts";

const NO_FILES: PlanFiles = { cv: null, coverLetter: null };
const URL = "https://jobs.example.test/apply";

const text = (label: string, value: string): PlanField => ({
	label,
	type: "text",
	value: { text: value },
});

function page(body: string, submit = '<button type="submit">Send</button>') {
	return `<html><body><form action="/send" method="post">${body}${submit}</form></body></html>`;
}

describe("buildPlan: controls", () => {
	it("fills text, long text, link and date controls by label", () => {
		const html = page(`
			<label for="n">Full name *</label><input id="n" name="name">
			<label for="m">About you</label><textarea id="m" name="about"></textarea>
			<label for="l">Portfolio</label><input id="l" type="url" name="site">
			<label for="d">Start date</label><input id="d" type="date" name="start">
		`);
		const plan = buildPlan(
			html,
			URL,
			[
				text("Full name", "Ada Lovelace"),
				{
					label: "About you",
					type: "long_text",
					value: { text: "Hello\nworld" },
				},
				{
					label: "Portfolio",
					type: "link",
					value: { text: "https://ada.test" },
				},
				{ label: "Start date", type: "date", value: { date: "2027-01-04" } },
			],
			NO_FILES,
		);
		expect(plan.steps).toEqual([
			{ kind: "fill", selector: "#n", value: "Ada Lovelace" },
			{ kind: "fill", selector: "#m", value: "Hello\nworld" },
			{ kind: "fill", selector: "#l", value: "https://ada.test" },
			{ kind: "fill", selector: "#d", value: "2027-01-04" },
		]);
		expect(plan.submitSelector).toMatch(/button/);
		expect(plan.unmatchedRequired).toEqual([]);
		expect(plan.unusedFields).toEqual([]);
		expect(plan.problems).toEqual([]);
	});

	it("selects an option that equals the value, ignoring case", () => {
		const html = page(`
			<label for="c">Country</label>
			<select id="c" name="country"><option value="">Pick</option><option>Germany</option><option>Brazil</option></select>
		`);
		const plan = buildPlan(
			html,
			URL,
			[{ label: "Country", type: "choice", value: { text: "brazil" } }],
			NO_FILES,
		);
		expect(plan.steps).toEqual([
			{ kind: "select", selector: "#c", options: ["Brazil"] },
		]);
	});

	it("does not guess an option: a value that is not an option is unused", () => {
		const html = page(`
			<label for="c">Country *</label>
			<select id="c" name="country"><option>Germany</option><option>Brazil</option></select>
		`);
		const plan = buildPlan(
			html,
			URL,
			[{ label: "Country", type: "choice", value: { text: "Braz" } }],
			NO_FILES,
		);
		expect(plan.steps).toEqual([]);
		expect(plan.unusedFields).toEqual(["Country"]);
		expect(plan.unmatchedRequired).toEqual(["Country"]);
	});

	it("selects several options of a multiple select, all or none", () => {
		const html = page(`
			<label for="s">Skills</label>
			<select id="s" name="skills" multiple><option>Go</option><option>TypeScript</option><option>Rust</option></select>
		`);
		const ok = buildPlan(
			html,
			URL,
			[
				{
					label: "Skills",
					type: "multi_choice",
					value: { choices: ["go", "Rust"] },
				},
			],
			NO_FILES,
		);
		expect(ok.steps).toEqual([
			{ kind: "select", selector: "#s", options: ["Go", "Rust"] },
		]);
		const bad = buildPlan(
			html,
			URL,
			[
				{
					label: "Skills",
					type: "multi_choice",
					value: { choices: ["Go", "COBOL"] },
				},
			],
			NO_FILES,
		);
		expect(bad.steps).toEqual([]);
		expect(bad.unusedFields).toEqual(["Skills"]);
	});

	it("chooses one radio of a group, yes and no too", () => {
		const html = page(`
			<fieldset><legend>Work permit *</legend>
				<label><input type="radio" name="permit" value="y"> Yes</label>
				<label><input type="radio" name="permit" value="n"> No</label>
			</fieldset>
			<fieldset><legend>Shift</legend>
				<label><input type="radio" name="shift" value="d" id="shift-d"> Day</label>
				<label><input type="radio" name="shift" value="n" id="shift-n"> Night</label>
			</fieldset>
		`);
		const plan = buildPlan(
			html,
			URL,
			[
				{ label: "Work permit", type: "yes_no", value: { yesNo: true } },
				{ label: "Shift", type: "choice", value: { text: "night" } },
			],
			NO_FILES,
		);
		expect(plan.steps).toEqual([
			{ kind: "choose", selector: 'input[name="permit"][value="y"]' },
			{ kind: "choose", selector: "#shift-n" },
		]);
		expect(plan.unmatchedRequired).toEqual([]);
	});

	it("ticks the chosen boxes of a group and unticks a box that was ticked", () => {
		const html = page(`
			<fieldset><legend>Interests</legend>
				<label><input type="checkbox" name="i" value="a" id="ia"> Music</label>
				<label><input type="checkbox" name="i" value="b" id="ib" checked> Chess</label>
				<label><input type="checkbox" name="i" value="c" id="ic"> Go</label>
			</fieldset>
		`);
		const plan = buildPlan(
			html,
			URL,
			[
				{
					label: "Interests",
					type: "multi_choice",
					value: { choices: ["Music", "Go"] },
				},
			],
			NO_FILES,
		);
		expect(plan.steps).toEqual([
			{ kind: "check", selector: "#ia", checked: true },
			{ kind: "check", selector: "#ib", checked: false },
			{ kind: "check", selector: "#ic", checked: true },
		]);
	});

	it("ticks a single checkbox for yes, and only when it changes", () => {
		const html = page(`
			<label><input type="checkbox" id="terms" name="terms" required> I accept the terms</label>
			<label><input type="checkbox" id="news" name="news" checked> Send me news</label>
		`);
		const plan = buildPlan(
			html,
			URL,
			[
				{ label: "I accept the terms", type: "yes_no", value: { yesNo: true } },
				{ label: "Send me news", type: "yes_no", value: { yesNo: true } },
			],
			NO_FILES,
		);
		expect(plan.steps).toEqual([
			{ kind: "check", selector: "#terms", checked: true },
		]);
		expect(plan.unusedFields).toEqual([]);
	});

	it("puts money in one control as the amount", () => {
		const html = page(`
			<label for="s">Salary expectation</label><input id="s" type="number" name="salary">
		`);
		const plan = buildPlan(
			html,
			URL,
			[
				{
					label: "Salary expectation",
					type: "money",
					value: { amount: 85000, currency: "EUR", period: "year" },
				},
			],
			NO_FILES,
		);
		expect(plan.steps).toEqual([
			{ kind: "fill", selector: "#s", value: "85000" },
		]);
	});

	it("puts money in amount and currency controls when both exist", () => {
		const html = page(`
			<label for="s">Salary expectation</label><input id="s" name="salary">
			<label for="c">Salary expectation currency</label>
			<select id="c" name="cur"><option>USD - Dollar</option><option>EUR - Euro</option></select>
		`);
		const plan = buildPlan(
			html,
			URL,
			[
				{
					label: "Salary expectation",
					type: "money",
					value: { amount: 85000.5, currency: "eur", period: "year" },
				},
			],
			NO_FILES,
		);
		expect(plan.steps).toEqual([
			{ kind: "fill", selector: "#s", value: "85000.5" },
			{ kind: "select", selector: "#c", options: ["EUR - Euro"] },
		]);
		expect(plan.unmatchedRequired).toEqual([]);
	});

	it("does not fill a money field whose currency control cannot take it", () => {
		const html = page(`
			<label for="s">Salary *</label><input id="s" name="salary">
			<label for="c">Salary currency</label>
			<select id="c" name="cur"><option>USD</option></select>
		`);
		const plan = buildPlan(
			html,
			URL,
			[
				{
					label: "Salary",
					type: "money",
					value: { amount: 1, currency: "EUR", period: "month" },
				},
			],
			NO_FILES,
		);
		expect(plan.steps).toEqual([]);
		expect(plan.unusedFields).toEqual(["Salary"]);
		expect(plan.unmatchedRequired).toEqual(["Salary"]);
	});
});

describe("buildPlan: files", () => {
	const html = page(`
		<label for="cv">Resume / CV *</label><input id="cv" type="file" name="cv">
		<label for="ref">Reference letter</label><input id="ref" type="file" name="ref">
	`);

	it("uploads the file at the field's location", () => {
		const plan = buildPlan(
			html,
			URL,
			[
				{
					label: "Reference letter",
					type: "file",
					value: { fileName: "ref.pdf", fileLocation: "/home/yuri/ref.pdf" },
				},
				{
					label: "Resume / CV",
					type: "file",
					value: { fileName: "cv.pdf", fileLocation: "/home/yuri/cv.pdf" },
				},
			],
			NO_FILES,
		);
		expect(plan.steps).toEqual([
			{
				kind: "upload",
				selector: "#ref",
				file: { kind: "path", path: "/home/yuri/ref.pdf", name: "ref.pdf" },
			},
			{
				kind: "upload",
				selector: "#cv",
				file: { kind: "path", path: "/home/yuri/cv.pdf", name: "cv.pdf" },
			},
		]);
	});

	it("uploads the attached CV for a résumé field with no location", () => {
		const plan = buildPlan(
			html,
			URL,
			[{ label: "Resume / CV", type: "file", value: { fileName: "cv.pdf" } }],
			{ cv: { name: "cv.pdf" }, coverLetter: null },
		);
		expect(plan.steps).toEqual([
			{
				kind: "upload",
				selector: "#cv",
				file: { kind: "cv", name: "cv.pdf" },
			},
		]);
	});

	it("does not invent a file: no CV attached, or another file with no location", () => {
		const plan = buildPlan(
			html,
			URL,
			[
				{ label: "Resume / CV", type: "file", value: { fileName: "cv.pdf" } },
				{
					label: "Reference letter",
					type: "file",
					value: { fileName: "r.pdf" },
				},
			],
			NO_FILES,
		);
		expect(plan.steps).toEqual([]);
		expect(plan.unusedFields).toEqual(["Resume / CV", "Reference letter"]);
		expect(plan.unmatchedRequired).toEqual(["Resume / CV"]);
	});
});

const LETTER: PlanLetter = {
	name: "cover-letter.pdf",
	text: "Dear team,\n\nI would like to join.",
};

describe("buildPlan: the cover letter (SM9)", () => {
	const withLetter: PlanFiles = { cv: null, coverLetter: LETTER };

	it("fills a text field that asks for the letter with the letter's text", () => {
		const plan = buildPlan(
			page(`
				<label for="letter">Cover letter</label><textarea id="letter" name="letter"></textarea>
			`),
			URL,
			[{ label: "Cover letter", type: "long_text", value: null }],
			withLetter,
		);
		expect(plan.steps).toEqual([
			{ kind: "fill", selector: "#letter", value: LETTER.text },
		]);
		expect(plan.unusedFields).toEqual([]);
	});

	it("uploads the printed letter for a file control that asks for one", () => {
		const plan = buildPlan(
			page(`
				<label for="letter">Cover letter</label><input id="letter" type="file" name="letter">
			`),
			URL,
			[{ label: "Cover letter", type: "file", value: null }],
			withLetter,
		);
		expect(plan.steps).toEqual([
			{
				kind: "upload",
				selector: "#letter",
				file: {
					kind: "letter",
					name: "cover-letter.pdf",
					text: LETTER.text,
				},
			},
		]);
	});

	it("fills the paste box of an attach-or-paste question, and says the file was left", () => {
		const plan = buildPlan(
			page(`
				<label for="letter_file">Cover letter</label><input id="letter_file" type="file" name="letter_file">
				<label for="letter_text">Cover letter</label><textarea id="letter_text" name="letter_text"></textarea>
			`),
			URL,
			[{ label: "Cover letter", type: "long_text", value: null }],
			withLetter,
		);
		expect(plan.steps).toEqual([
			{ kind: "fill", selector: "#letter_text", value: LETTER.text },
		]);
		expect(plan.unusedFields).toEqual([]);
		expect(plan.notes).toEqual([
			"The cover letter was pasted into the form's text box; the file input was left empty.",
		]);
	});

	it("fills nothing when the letter's question gives two boxes", () => {
		const plan = buildPlan(
			page(`
				<label for="a">Cover letter</label><textarea id="a" name="a"></textarea>
				<label for="b">Cover letter</label><textarea id="b" name="b"></textarea>
			`),
			URL,
			[{ label: "Cover letter", type: "long_text", value: null }],
			withLetter,
		);
		expect(plan.steps).toEqual([]);
		expect(plan.unusedFields).toEqual(["Cover letter"]);
		expect(plan.notes).toEqual([]);
	});

	it("matches the letter's label in its other languages", () => {
		const plan = buildPlan(
			page(`
				<label for="a">Carta de apresentação</label><textarea id="a" name="a"></textarea>
				<label for="b">Anschreiben</label><textarea id="b" name="b"></textarea>
				<label for="c">Motivation letter</label><textarea id="c" name="c"></textarea>
			`),
			URL,
			[
				{ label: "Carta de apresentação", type: "long_text", value: null },
				{ label: "Anschreiben", type: "long_text", value: null },
				{ label: "Motivation letter", type: "long_text", value: null },
			],
			withLetter,
		);
		expect(plan.steps).toHaveLength(3);
		expect(plan.unusedFields).toEqual([]);
	});

	it("leaves a control that is not a box alone, a URL or a date one", () => {
		const plan = buildPlan(
			page(`
				<label for="letter">Cover letter *</label><input id="letter" type="url" name="letter" required>
			`),
			URL,
			[{ label: "Cover letter", type: "long_text", value: null }],
			withLetter,
		);
		expect(plan.steps).toEqual([]);
		expect(plan.unusedFields).toEqual(["Cover letter"]);
		expect(plan.unmatchedRequired).toEqual(["Cover letter"]);
	});

	it("does not take a link to the letter for the letter", () => {
		const plan = buildPlan(
			page(`
				<label for="letter">Cover letter link</label><textarea id="letter" name="letter"></textarea>
			`),
			URL,
			[{ label: "Cover letter link", type: "link", value: null }],
			withLetter,
		);
		expect(plan.steps).toEqual([]);
		expect(plan.unusedFields).toEqual([]);
		expect(plan.notes).toEqual([]);
	});

	it("leaves a letter field unfilled with no letter written, and says which", () => {
		const plan = buildPlan(
			page(`
				<label for="letter">Cover letter *</label><textarea id="letter" name="letter" required></textarea>
			`),
			URL,
			[{ label: "Cover letter", type: "long_text", value: null }],
			NO_FILES,
		);
		expect(plan.steps).toEqual([]);
		expect(plan.unusedFields).toEqual(["Cover letter"]);
		expect(plan.unmatchedRequired).toEqual(["Cover letter"]);
		expect(plan.problems).toEqual([]);
	});

	it("never overwrites a letter field that has its own value", () => {
		const plan = buildPlan(
			page(`
				<label for="letter">Cover letter</label><textarea id="letter" name="letter"></textarea>
			`),
			URL,
			[
				{
					label: "Cover letter",
					type: "long_text",
					value: { text: "Typed into the field itself." },
				},
			],
			withLetter,
		);
		expect(plan.steps).toEqual([
			{
				kind: "fill",
				selector: "#letter",
				value: "Typed into the field itself.",
			},
		]);
	});
});

describe("buildPlan: what is left out", () => {
	it("lists a required control with no value, by the form's own label", () => {
		const html = page(`
			<label for="a">Email *</label><input id="a" type="email" name="email" required>
			<label for="b">Phone</label><input id="b" name="phone">
		`);
		const plan = buildPlan(html, URL, [], NO_FILES);
		expect(plan.unmatchedRequired).toEqual(["Email"]);
	});

	it("lists a field with a value that matched no control", () => {
		const html = page(
			`<label for="a">Email</label><input id="a" name="email">`,
		);
		const plan = buildPlan(
			html,
			URL,
			[text("Email", "a@b.test"), text("Pet's name", "Rex")],
			NO_FILES,
		);
		expect(plan.unusedFields).toEqual(["Pet's name"]);
		expect(plan.steps).toHaveLength(1);
	});

	it("leaves a field with no value alone", () => {
		const html = page(
			`<label for="a">Email</label><input id="a" name="email">`,
		);
		const empty: PlanValue | null = null;
		const plan = buildPlan(
			html,
			URL,
			[{ label: "Email", type: "text", value: empty }],
			NO_FILES,
		);
		expect(plan.steps).toEqual([]);
		expect(plan.unusedFields).toEqual([]);
	});

	it("compares labels without case, stars, colons and extra spaces", () => {
		const html = page(
			`<label for="a">  First   NAME: *</label><input id="a" name="first">`,
		);
		const plan = buildPlan(html, URL, [text("first name", "Ada")], NO_FILES);
		expect(plan.steps).toEqual([
			{ kind: "fill", selector: "#a", value: "Ada" },
		]);
	});

	it("does not guess between two controls with one label", () => {
		const html = page(`
			<label for="a">Email *</label><input id="a" name="e1">
			<label for="b">Email</label><input id="b" name="e2">
		`);
		const plan = buildPlan(html, URL, [text("Email", "a@b.test")], NO_FILES);
		expect(plan.steps).toEqual([]);
		expect(plan.unusedFields).toEqual(["Email"]);
		expect(plan.unmatchedRequired).toEqual(["Email"]);
	});

	it("does not guess between two fields with one label", () => {
		const html = page(`<label for="a">Email</label><input id="a" name="e1">`);
		const plan = buildPlan(
			html,
			URL,
			[text("Email", "a@b.test"), text("email", "c@d.test")],
			NO_FILES,
		);
		expect(plan.steps).toEqual([]);
		expect(plan.unusedFields).toEqual(["Email", "email"]);
	});

	it("skips hidden inputs, honeypots and tokens", () => {
		const html = page(`
			<input type="hidden" name="csrf" value="x">
			<input name="_gotcha" required>
			<div style="display:none"><input name="trap" required></div>
			<label for="a">Email</label><input id="a" name="email">
		`);
		const plan = buildPlan(html, URL, [text("Email", "a@b.test")], NO_FILES);
		expect(plan.unmatchedRequired).toEqual([]);
		expect(plan.steps).toHaveLength(1);
	});
});

describe("buildPlan: selectors", () => {
	it("uses the id, else the name, else a path of positions", () => {
		const html = `<html><body><form>
			<input id="by-id" name="n1" aria-label="One">
			<input name="by-name" aria-label="Two">
			<input name="dup" aria-label="Three"><input name="dup" aria-label="Four">
			<input id="odd id" aria-label="Five">
			<button type="submit">Go</button>
		</form></body></html>`;
		const plan = buildPlan(
			html,
			URL,
			[
				text("One", "1"),
				text("Two", "2"),
				text("Three", "3"),
				text("Four", "4"),
				text("Five", "5"),
			],
			NO_FILES,
		);
		const selectors = plan.steps.map((step) => step.selector);
		expect(selectors[0]).toBe("#by-id");
		expect(selectors[1]).toBe('[name="by-name"]');
		expect(selectors[2]).toBe("html > body > form > input:nth-of-type(3)");
		expect(selectors[3]).toBe("html > body > form > input:nth-of-type(4)");
		expect(selectors[4]).toBe('[id="odd id"]');
	});

	it("does not use an id that two elements share", () => {
		const html = `<html><body><form>
			<input id="x" aria-label="One"><input id="x" aria-label="Two">
			<button type="submit">Go</button></form></body></html>`;
		const plan = buildPlan(html, URL, [text("One", "1")], NO_FILES);
		expect(plan.steps[0]).toMatchObject({
			selector: "html > body > form > input:nth-of-type(1)",
		});
	});
});

describe("buildPlan: the submit control and the form", () => {
	it("takes the one submit button, an input submit, or the only button", () => {
		const one = buildPlan(
			page("", '<button id="go">Send</button>'),
			URL,
			[],
			NO_FILES,
		);
		expect(one.submitSelector).toBe("#go");
		const input = buildPlan(
			page("", '<input type="submit" id="go2" value="Send">'),
			URL,
			[],
			NO_FILES,
		);
		expect(input.submitSelector).toBe("#go2");
		const only = buildPlan(
			page("", '<button type="button" id="only">Send</button>'),
			URL,
			[],
			NO_FILES,
		);
		expect(only.submitSelector).toBe("#only");
	});

	it("refuses to pick one of two submit buttons", () => {
		const plan = buildPlan(
			page(
				"",
				'<button id="a" type="submit">Save draft</button><button id="b" type="submit">Submit</button>',
			),
			URL,
			[],
			NO_FILES,
		);
		expect(plan.submitSelector).toBeNull();
		expect(plan.problems.join(" ")).toMatch(/2 submit buttons/);
	});

	it("says so when there is no submit button or no form", () => {
		expect(
			buildPlan(page("", ""), URL, [], NO_FILES).problems.join(" "),
		).toMatch(/no submit button/);
		expect(
			buildPlan("<html><body><p>Hello</p></body></html>", URL, [], NO_FILES)
				.problems,
		).toEqual(["No form was found on the page."]);
	});

	it("refuses LinkedIn: the address, and a form that posts there", () => {
		const onLinkedIn = buildPlan(
			page('<input name="a" aria-label="A">'),
			"https://www.linkedin.com/jobs/view/1",
			[],
			NO_FILES,
		);
		expect(onLinkedIn.problems.join(" ")).toMatch(/LinkedIn/);
		const posts = buildPlan(
			`<form action="https://www.linkedin.com/x"><input name="a" aria-label="A"><button>Go</button></form>`,
			URL,
			[],
			NO_FILES,
		);
		expect(posts.problems.join(" ")).toMatch(/LinkedIn/);
		expect(posts.steps).toEqual([]);
	});

	it("refuses a page at an address that is not public, and a form that posts to one", () => {
		for (const address of [
			"http://127.0.0.1/apply",
			"http://localhost./apply",
			"http://api:4400/apply",
			"https://10.0.0.5/apply",
		]) {
			const plan = buildPlan(
				page('<input name="a" aria-label="A">'),
				address,
				[],
				NO_FILES,
			);
			expect(plan.problems.join(" "), address).toMatch(/not a public address/);
			expect(plan.steps, address).toEqual([]);
		}
		const posts = buildPlan(
			`<form action="http://postgres:5432/x"><input name="a" aria-label="A"><button>Go</button></form>`,
			URL,
			[],
			NO_FILES,
		);
		expect(posts.problems.join(" ")).toMatch(/not a public address/);
		expect(posts.steps).toEqual([]);
	});
});
