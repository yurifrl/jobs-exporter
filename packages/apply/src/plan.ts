// The fill plan: what to type, select and click on an employer's form, worked
// out before any browser opens (docs/designs/submission-manager-sm4-submit.md).
// Pure: the page's HTML, the submission's fields and the files go in, a plan
// comes out. A driver only executes it and decides nothing.
//
// The parsing rules (which controls count, how a control is labelled, what
// type it has) are the `html` reader's of `@exporter/forms`, written again
// here: the two packages do not import each other.
//
// Refuse over guess: a control that matches two fields, a value that fits no
// option, a form with two submit buttons: none is filled, and a required
// control left unfilled stops the run before the click.
//
// The letter (SM9, S66): a field that names a cover letter and carries no value
// of its own is filled from the submission's letter, as text in a text box and
// as the printed PDF in a file control. A field with its own value is never
// overwritten.

import { isCoverLetterLabel } from "@exporter/contract";
import { type HTMLElement, type Node, NodeType, parse } from "node-html-parser";
import { nonPublicHost, notPublic } from "./hosts.ts";

/** What a submission's field asks for: the nine SM1 types. */
export type FieldType =
	| "text"
	| "long_text"
	| "choice"
	| "multi_choice"
	| "yes_no"
	| "date"
	| "link"
	| "file"
	| "money";

/** A field's value, as the API shows it (`FieldValue` of the contract). */
export type PlanValue = {
	text?: string;
	choices?: string[];
	yesNo?: boolean;
	date?: string;
	amount?: number;
	currency?: string;
	period?: string;
	fileName?: string;
	fileLocation?: string;
};

/** A submission's field, with what the plan needs of it. */
export type PlanField = {
	label: string;
	type: FieldType;
	value: PlanValue | null;
};

/** The submission's cover letter: its text, and the name its PDF takes. */
export type PlanLetter = { name: string; text: string };

/** What the app can upload besides a file the user named. */
export type PlanFiles = {
	/** The attached CV's file name (a PDF made from its HTML); null when none. */
	cv: { name: string } | null;
	/** The submission's cover letter, for a field that asks for one. */
	coverLetter: PlanLetter | null;
};

/** How a plan is built. */
export type PlanOptions = {
	/**
	 * Let a plan be built from a page on an IP address, `localhost` or a name
	 * with no dot, and from a form that posts to one. Off in the app; the tests
	 * that serve a form from this machine turn it on.
	 */
	allowPrivateAddresses?: boolean;
};

/**
 * A file to upload: one on this machine, or the CV or the letter printed. The
 * letter carries its own text, so the driver prints what the plan was made
 * from rather than reading a letter that may have changed since.
 */
export type PlanFile =
	| { kind: "path"; path: string; name: string }
	| { kind: "cv"; name: string }
	| { kind: "letter"; name: string; text: string };

export type PlanStep =
	| { kind: "fill"; selector: string; value: string }
	| { kind: "select"; selector: string; options: string[] }
	| { kind: "check"; selector: string; checked: boolean }
	| { kind: "choose"; selector: string }
	| { kind: "upload"; selector: string; file: PlanFile };

export type Plan = {
	url: string;
	steps: PlanStep[];
	/** Null when the form has no submit control, or more than one. */
	submitSelector: string | null;
	/** Labels of required controls the plan does not fill. */
	unmatchedRequired: string[];
	/**
	 * Labels of submission fields left unfilled: a value that took no control,
	 * or a letter the submission does not have.
	 */
	unusedFields: string[];
	/**
	 * What the plan chose between ways the form offers, in words for the
	 * attempt's reason: today, a letter pasted into the box of a question that
	 * also takes a file.
	 */
	notes: string[];
	/** Reasons the form cannot be submitted at all; empty when it can. */
	problems: string[];
};

const SKIPPED_INPUTS = new Set([
	"hidden",
	"button",
	"submit",
	"reset",
	"image",
	"password",
]);
const NOT_A_FIELD = /csrf|token|captcha|honeypot|_gotcha/i;
const TEXT_LIKE = new Set([
	"text",
	"email",
	"tel",
	"number",
	"search",
	"url",
	"date",
]);
/** Controls that hold a passage of typed text: the letter fits these, no other. */
const PLAIN_TEXT: Record<string, true> = { text: true, textarea: true };
const RESUME_LABEL = /r[ée]sum[ée]|\bcv\b|curriculum/i;
/** Hosts of LinkedIn; the plan refuses any form that is or posts there. */
const LINKEDIN = /(^|\.)(linkedin\.com|lnkd\.in)$/i;

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/** A label as controls and fields are compared: no star, no colon, lower case. */
export function normalise(label: string): string {
	return squash(label)
		.replace(/^\*+\s*|\s*\*+$/g, "")
		.replace(/\s*[:?.]+$/, "")
		.trim()
		.toLowerCase();
}

function isLinkedInUrl(value: string): boolean {
	try {
		return LINKEDIN.test(new URL(value).hostname);
	} catch {
		return false;
	}
}

function textOf(node: Node): string {
	if (node.nodeType === NodeType.TEXT_NODE) return node.text;
	if (node.nodeType !== NodeType.ELEMENT_NODE) return "";
	const tag = (node as HTMLElement).tagName?.toLowerCase();
	if (
		tag === "select" ||
		tag === "textarea" ||
		tag === "input" ||
		tag === "script" ||
		tag === "style"
	) {
		return "";
	}
	return node.childNodes.map(textOf).join(" ");
}

/** A trailing (or leading) `*` marks the field required. */
function stripStar(label: string): { label: string; star: boolean } {
	const cleaned = squash(label);
	const star = /(^\*+\s*)|(\s*\*+$)/.test(cleaned);
	return {
		label: star ? cleaned.replace(/(^\*+\s*)|(\s*\*+$)/g, "").trim() : cleaned,
		star,
	};
}

function readable(name: string): string {
	const spaced = name
		.replace(/\[\d*\]/g, " ")
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/[_\-.[\]]+/g, " ");
	const words = squash(spaced).toLowerCase();
	return words === "" ? "" : words[0]?.toUpperCase() + words.slice(1);
}

function hiddenElement(el: HTMLElement): boolean {
	for (let node: HTMLElement | null = el; node; node = node.parentNode) {
		if (node.hasAttribute?.("hidden")) return true;
		if (node.getAttribute?.("aria-hidden")?.toLowerCase() === "true") {
			return true;
		}
		if (/display\s*:\s*none/i.test(node.getAttribute?.("style") ?? "")) {
			return true;
		}
	}
	return false;
}

type Element = HTMLElement;

const inputType = (el: Element) =>
	(el.getAttribute("type") ?? "text").trim().toLowerCase();
const tagOf = (el: Element) => el.tagName.toLowerCase();

function isField(el: Element): boolean {
	const tag = tagOf(el);
	if (tag !== "input" && tag !== "select" && tag !== "textarea") return false;
	if (tag === "input" && SKIPPED_INPUTS.has(inputType(el))) return false;
	if (hiddenElement(el)) return false;
	const named = `${el.getAttribute("name") ?? ""} ${el.getAttribute("id") ?? ""}`;
	return !NOT_A_FIELD.test(named);
}

const controlsIn = (scope: Element) =>
	scope.querySelectorAll("input, select, textarea").filter(isField);

function ancestor(el: Element, tag: string): Element | null {
	for (let node = el.parentNode; node; node = node.parentNode) {
		if (node.tagName?.toLowerCase() === tag) return node;
	}
	return null;
}

/** The page's lookups: ids, labels by the id they point at, name counts. */
function indexOf(root: Element) {
	const byId = new Map<string, Element>();
	const idCount = new Map<string, number>();
	for (const el of root.querySelectorAll("[id]")) {
		const id = el.getAttribute("id");
		if (!id) continue;
		idCount.set(id, (idCount.get(id) ?? 0) + 1);
		if (!byId.has(id)) byId.set(id, el);
	}
	const labelFor = new Map<string, Element>();
	for (const label of root.querySelectorAll("label[for]")) {
		const target = label.getAttribute("for");
		if (target && !labelFor.has(target)) labelFor.set(target, label);
	}
	const nameCount = new Map<string, number>();
	for (const el of root.querySelectorAll("[name]")) {
		const name = el.getAttribute("name");
		if (name) nameCount.set(name, (nameCount.get(name) ?? 0) + 1);
	}
	return { byId, idCount, labelFor, nameCount };
}
type Index = ReturnType<typeof indexOf>;

function referenced(el: Element, attribute: string, index: Index): string {
	const ids = (el.getAttribute(attribute) ?? "").split(/\s+/).filter(Boolean);
	return squash(
		ids
			.map((id) => index.byId.get(id))
			.map((found) => (found ? found.text : ""))
			.join(" "),
	);
}

function legendOf(el: Element): string {
	const legend = ancestor(el, "fieldset")?.querySelector("legend");
	return legend ? squash(textOf(legend)) : "";
}

function labelOf(el: Element, index: Index): string {
	const id = el.getAttribute("id");
	const explicit = id ? index.labelFor.get(id) : undefined;
	const wrapping = ancestor(el, "label");
	const found = [
		explicit ? squash(textOf(explicit)) : "",
		wrapping ? squash(textOf(wrapping)) : "",
		referenced(el, "aria-labelledby", index),
		squash(el.getAttribute("aria-label") ?? ""),
		legendOf(el),
		squash(el.getAttribute("placeholder") ?? ""),
		readable(el.getAttribute("name") ?? el.getAttribute("id") ?? ""),
	].find((candidate) => candidate !== "");
	return found ?? "";
}

function groupLabelOf(members: Element[], index: Index): string {
	const first = members[0];
	if (first === undefined) return "";
	for (let node = first.parentNode; node; node = node.parentNode) {
		const role = node.getAttribute?.("role");
		if (role !== "radiogroup" && role !== "group") continue;
		const named =
			referenced(node, "aria-labelledby", index) ||
			squash(node.getAttribute("aria-label") ?? "");
		if (named !== "") return named;
	}
	return legendOf(first) || readable(first.getAttribute("name") ?? "");
}

function optionLabel(el: Element, index: Index): string {
	const id = el.getAttribute("id");
	const explicit = id ? index.labelFor.get(id) : undefined;
	const wrapping = ancestor(el, "label");
	return (
		(explicit ? squash(textOf(explicit)) : "") ||
		(wrapping ? squash(textOf(wrapping)) : "") ||
		squash(el.getAttribute("value") ?? "")
	);
}

const ariaRequired = (el: Element) =>
	el.getAttribute("aria-required")?.toLowerCase() === "true";

// Selectors ---------------------------------------------------------------

const SIMPLE_IDENT = /^[A-Za-z_][\w-]*$/;
const cssString = (text: string) =>
	`"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** `#id` when the id is plain, else the attribute form. */
function idSelector(id: string): string {
	return SIMPLE_IDENT.test(id) ? `#${id}` : `[id=${cssString(id)}]`;
}

/** `tag:nth-of-type(k)` from the top of the document down to the element. */
function pathOf(el: Element): string {
	const parts: string[] = [];
	for (let node: Element | null = el; node; node = node.parentNode) {
		const tag = node.tagName?.toLowerCase();
		if (!tag) break;
		const same = (node.parentNode?.childNodes ?? []).filter(
			(sibling) =>
				sibling.nodeType === NodeType.ELEMENT_NODE &&
				(sibling as Element).tagName?.toLowerCase() === tag,
		);
		const position = same.indexOf(node as unknown as Node) + 1;
		parts.unshift(
			same.length > 1 && position > 0 ? `${tag}:nth-of-type(${position})` : tag,
		);
	}
	return parts.join(" > ");
}

/**
 * A stable CSS selector for one control: its id when no other element has it,
 * else its name when no other element has it, else a path of positions.
 * `option` is a radio's or a checkbox's value, which tells group members apart.
 */
function selectorOf(el: Element, index: Index, member = false): string {
	const id = el.getAttribute("id");
	if (id && index.idCount.get(id) === 1) return idSelector(id);
	const name = el.getAttribute("name");
	if (name) {
		if (!member && index.nameCount.get(name) === 1) {
			return `[name=${cssString(name)}]`;
		}
		const value = el.getAttribute("value");
		if (member && value !== undefined) {
			return `${tagOf(el)}[name=${cssString(name)}][value=${cssString(value)}]`;
		}
	}
	return pathOf(el);
}

// Controls -----------------------------------------------------------------

type Option = { label: string; selector: string; checked: boolean };

type Control = {
	kind: "text" | "select" | "radio" | "checkboxes" | "checkbox" | "file";
	/** As the form shows it, for reports. */
	shown: string;
	key: string;
	required: boolean;
	selector: string;
	inputType: string;
	multiple: boolean;
	/** Select options, radio options, checkbox options. */
	options: Option[];
	/** A single checkbox that is ticked in the page as loaded. */
	checked: boolean;
};

function selectOptions(select: Element): Option[] {
	return select.querySelectorAll("option").flatMap((option, position) => {
		const value = option.getAttribute("value");
		const label = squash(option.text);
		const placeholder =
			position === 0 &&
			(value === "" ||
				(value === undefined && label === "") ||
				option.hasAttribute("disabled"));
		return placeholder || label === ""
			? []
			: [{ label, selector: "", checked: false }];
	});
}

/** The form's controls, groups of radios and checkboxes made one each. */
function controlsOf(scope: Element, index: Index): Control[] {
	const controls: Control[] = [];
	const grouped = new Set<string>();
	const elements = controlsIn(scope);
	for (const el of elements) {
		const tag = tagOf(el);
		const type = tag === "input" ? inputType(el) : tag;

		if (type === "radio" || type === "checkbox") {
			const name = el.getAttribute("name");
			const members = name
				? elements.filter(
						(other) =>
							tagOf(other) === "input" &&
							inputType(other) === type &&
							other.getAttribute("name") === name,
					)
				: [el];
			const groupKey = `${type}:${name ?? ""}`;
			if (name && grouped.has(groupKey)) continue;
			if (name) grouped.add(groupKey);
			const required = members.some(
				(member) => member.hasAttribute("required") || ariaRequired(member),
			);
			if (type === "checkbox" && members.length === 1) {
				const { label, star } = stripStar(labelOf(el, index));
				controls.push({
					kind: "checkbox",
					shown: label,
					key: normalise(label),
					required: required || star,
					selector: selectorOf(el, index),
					inputType: type,
					multiple: false,
					options: [],
					checked: el.hasAttribute("checked"),
				});
				continue;
			}
			const { label, star } = stripStar(groupLabelOf(members, index));
			controls.push({
				kind: type === "radio" ? "radio" : "checkboxes",
				shown: label,
				key: normalise(label),
				required: required || star,
				selector: "",
				inputType: type,
				multiple: type === "checkbox",
				options: members.map((member) => ({
					label: stripStar(optionLabel(member, index)).label,
					selector: selectorOf(member, index, true),
					checked: member.hasAttribute("checked"),
				})),
				checked: false,
			});
			continue;
		}

		const { label, star } = stripStar(labelOf(el, index));
		const base = {
			shown: label,
			key: normalise(label),
			required: el.hasAttribute("required") || ariaRequired(el) || star,
			selector: selectorOf(el, index),
			inputType: type,
			multiple: false,
			options: [],
			checked: false,
		};
		if (tag === "select") {
			controls.push({
				...base,
				kind: "select",
				multiple: el.hasAttribute("multiple"),
				options: selectOptions(el),
			});
		} else if (type === "file") {
			controls.push({ ...base, kind: "file" });
		} else {
			controls.push({ ...base, kind: "text" });
		}
	}
	return controls;
}

/** The form with the most visible controls, or the document when none has any. */
function formOf(root: Element): Element | null {
	let scope: Element | null = null;
	let best = 0;
	for (const form of root.querySelectorAll("form")) {
		const count = controlsIn(form).length;
		if (count > best) {
			best = count;
			scope = form;
		}
	}
	if (scope) return scope;
	// No control anywhere in a form: a lone form is still the form.
	const forms = root.querySelectorAll("form");
	if (forms.length === 1 && forms[0]) return forms[0];
	return controlsIn(root).length > 0 ? root : null;
}

/** The form's one submit control, or why there is not exactly one. */
function submitOf(
	scope: Element,
	index: Index,
): { selector: string | null; problem: string | null } {
	const submits = scope.querySelectorAll("button, input").filter((el) => {
		if (hiddenElement(el)) return false;
		const type = (el.getAttribute("type") ?? "").trim().toLowerCase();
		if (tagOf(el) === "input") return type === "submit" || type === "image";
		// A button with no type, or an unknown one, submits.
		return type === "submit" || !["button", "reset"].includes(type);
	});
	if (submits.length === 1 && submits[0]) {
		return { selector: selectorOf(submits[0], index), problem: null };
	}
	if (submits.length === 0) {
		const buttons = scope
			.querySelectorAll("button, input[type=button]")
			.filter((el) => !hiddenElement(el));
		const only = buttons.length === 1 ? buttons[0] : undefined;
		if (only) return { selector: selectorOf(only, index), problem: null };
		return {
			selector: null,
			problem: "The form has no submit button.",
		};
	}
	return {
		selector: null,
		problem: `The form has ${submits.length} submit buttons; the app does not guess which one to press.`,
	};
}

// Matching -----------------------------------------------------------------

const present = (value: PlanValue | null): value is PlanValue =>
	value !== null && Object.values(value).some((part) => part !== undefined);

const lower = (text: string) => squash(text).toLowerCase();

/** A form's option that equals the value, ignoring case. */
function optionEqual(options: Option[], value: string): Option | undefined {
	const matches = options.filter((o) => lower(o.label) === lower(value));
	return matches.length === 1 ? matches[0] : undefined;
}

/** A currency's option: "EUR", or "EUR - Euro" for the code "EUR". */
function currencyOption(options: Option[], code: string): Option | undefined {
	const exact = optionEqual(options, code);
	if (exact) return exact;
	const prefixed = options.filter((o) =>
		new RegExp(`^${code}(?![A-Za-z])`, "i").test(squash(o.label)),
	);
	return prefixed.length === 1 ? prefixed[0] : undefined;
}

const amountText = (amount: number) => String(amount);

/** The steps one field makes on one control, or why it makes none. */
function stepsFor(
	field: PlanField,
	control: Control,
	files: PlanFiles,
): PlanStep[] | string {
	const value = field.value;
	if (!present(value)) return "it has no value";
	switch (control.kind) {
		case "text": {
			if (
				!TEXT_LIKE.has(control.inputType) &&
				control.inputType !== "textarea" &&
				control.inputType !== "text"
			) {
				return `its control is a ${control.inputType} control`;
			}
			let text: string | undefined;
			if (
				field.type === "text" ||
				field.type === "long_text" ||
				field.type === "link" ||
				field.type === "choice"
			) {
				text = value.text;
			} else if (field.type === "date") text = value.date;
			else if (field.type === "money") {
				text =
					value.amount === undefined ? undefined : amountText(value.amount);
			}
			if (text === undefined || text.trim() === "") {
				return `a ${field.type} value does not fit a text control`;
			}
			return [{ kind: "fill", selector: control.selector, value: text }];
		}
		case "select": {
			if (field.type === "multi_choice") {
				if (!control.multiple)
					return "a multiple choice needs a multiple select";
				const picked = (value.choices ?? []).map((choice) =>
					optionEqual(control.options, choice),
				);
				if (picked.length === 0 || picked.some((p) => p === undefined)) {
					return "a choice is not an option of the select";
				}
				return [
					{
						kind: "select",
						selector: control.selector,
						options: picked.map((p) => (p as Option).label),
					},
				];
			}
			let wanted: string | undefined;
			if (field.type === "choice") wanted = value.text;
			else if (field.type === "yes_no") {
				wanted =
					value.yesNo === undefined ? undefined : value.yesNo ? "yes" : "no";
			}
			if (wanted === undefined) {
				return `a ${field.type} value does not fit a select`;
			}
			const option = optionEqual(control.options, wanted);
			if (!option) return `"${wanted}" is not an option of the select`;
			return [
				{ kind: "select", selector: control.selector, options: [option.label] },
			];
		}
		case "radio": {
			let wanted: string | undefined;
			if (field.type === "choice") wanted = value.text;
			else if (field.type === "yes_no") {
				wanted =
					value.yesNo === undefined ? undefined : value.yesNo ? "yes" : "no";
			}
			if (wanted === undefined) {
				return `a ${field.type} value does not fit radio buttons`;
			}
			const option = optionEqual(control.options, wanted);
			if (!option) return `"${wanted}" is not one of the radio buttons`;
			return [{ kind: "choose", selector: option.selector }];
		}
		case "checkboxes": {
			if (field.type !== "multi_choice") {
				return `a ${field.type} value does not fit a group of checkboxes`;
			}
			const chosen = value.choices ?? [];
			const picked = chosen.map((choice) =>
				optionEqual(control.options, choice),
			);
			if (chosen.length === 0 || picked.some((p) => p === undefined)) {
				return "a choice is not one of the checkboxes";
			}
			const steps: PlanStep[] = [];
			for (const option of control.options) {
				const wanted = picked.includes(option);
				// A step only where the box would change: the page as loaded decides.
				if (wanted !== option.checked) {
					steps.push({
						kind: "check",
						selector: option.selector,
						checked: wanted,
					});
				}
			}
			return steps;
		}
		case "checkbox": {
			if (field.type !== "yes_no" || value.yesNo === undefined) {
				return `a ${field.type} value does not fit a checkbox`;
			}
			return value.yesNo === control.checked
				? []
				: [{ kind: "check", selector: control.selector, checked: value.yesNo }];
		}
		case "file": {
			if (field.type !== "file") {
				return `a ${field.type} value does not fit a file control`;
			}
			const name = value.fileName?.trim() || "file";
			if (
				value.fileLocation !== undefined &&
				value.fileLocation.trim() !== ""
			) {
				return [
					{
						kind: "upload",
						selector: control.selector,
						file: { kind: "path", path: value.fileLocation, name },
					},
				];
			}
			if (RESUME_LABEL.test(field.label) || RESUME_LABEL.test(control.shown)) {
				return files.cv
					? [
							{
								kind: "upload",
								selector: control.selector,
								file: { kind: "cv", name: files.cv.name },
							},
						]
					: "it asks for a CV and the submission has no CV version attached";
			}
			return "it names a file but not where the file is on this machine";
		}
	}
}

/**
 * The steps for a field that names a cover letter and carries no value of its
 * own (SM9, S66): the letter's text in a text box, or the PDF the driver prints
 * in a file control. A field with its own value never comes here.
 */
function letterSteps(
	field: PlanField,
	control: Control,
	files: PlanFiles,
): PlanStep[] | string {
	const letter = files.coverLetter;
	const none = "it asks for a cover letter and the submission has none";
	if (control.kind === "file") {
		if (field.type !== "file") {
			return `a ${field.type} value does not fit a file control`;
		}
		return letter
			? [
					{
						kind: "upload",
						selector: control.selector,
						file: { kind: "letter", name: letter.name, text: letter.text },
					},
				]
			: none;
	}
	// A passage of text goes in a box, never in a control that expects a URL or
	// a date: the letter is not either.
	if (control.kind === "text" && PLAIN_TEXT[control.inputType] === true) {
		return letter
			? [{ kind: "fill", selector: control.selector, value: letter.text }]
			: none;
	}
	return "it has no value";
}

/**
 * The money field's currency control: a control labelled like the field with
 * "currency" added, or a control labelled "currency" when the form has only
 * one.
 */
function currencyControl(
	key: string,
	controls: readonly Control[],
): Control | undefined {
	const named = controls.filter((c) =>
		[`${key} currency`, `${key} (currency)`, `${key} - currency`].includes(
			c.key,
		),
	);
	if (named.length === 1) return named[0];
	const plain = controls.filter((c) => c.key === "currency");
	return plain.length === 1 ? plain[0] : undefined;
}

/** What each field of a money value sends to the form. */
function moneySteps(
	field: PlanField,
	amountControl: Control,
	controls: readonly Control[],
	used: Set<Control>,
): PlanStep[] | string {
	const value = field.value;
	if (!present(value) || value.amount === undefined) {
		return "a money value has no amount";
	}
	const currency = currencyControl(normalise(field.label), controls);
	const amount = stepsFor(field, amountControl, {
		cv: null,
		coverLetter: null,
	});
	if (typeof amount === "string") return amount;
	if (!currency || currency === amountControl) return amount;
	if (value.currency === undefined) return "a money value has no currency";
	let steps: PlanStep[];
	if (currency.kind === "select") {
		const option = currencyOption(currency.options, value.currency);
		if (!option) {
			return `"${value.currency}" is not an option of the currency select`;
		}
		steps = [
			{ kind: "select", selector: currency.selector, options: [option.label] },
		];
	} else if (currency.kind === "text") {
		steps = [
			{ kind: "fill", selector: currency.selector, value: value.currency },
		];
	} else {
		return "the currency control is not a text control or a select";
	}
	used.add(currency);
	return [...amount, ...steps];
}

/**
 * The control a field takes: the only one labelled like it, or, for a field
 * that asks for the cover letter, the paste box of a question that offers a
 * file input and a box (Greenhouse's "attach or paste"), with a note saying the
 * file input was left. Anything else is not guessed.
 */
function controlFor(
	field: PlanField,
	candidates: readonly Control[],
): { control: Control; note: string | null } | null {
	if (candidates.length === 1) {
		const [only] = candidates;
		return only ? { control: only, note: null } : null;
	}
	if (present(field.value) || candidates.length !== 2) return null;
	const box = candidates.find(
		(control) => control.kind === "text" && control.inputType === "textarea",
	);
	const file = candidates.find((control) => control.kind === "file");
	if (!box || !file) return null;
	return {
		control: box,
		note: "The cover letter was pasted into the form's text box; the file input was left empty.",
	};
}

/**
 * The plan for a page. `fields` are the submission's, `files` what can be
 * uploaded. Never throws: what cannot be done is in `problems`,
 * `unmatchedRequired` and `unusedFields`.
 */
export function buildPlan(
	html: string,
	url: string,
	fields: readonly PlanField[],
	files: PlanFiles,
	options: PlanOptions = {},
): Plan {
	const plan: Plan = {
		url,
		steps: [],
		submitSelector: null,
		unmatchedRequired: [],
		unusedFields: [],
		notes: [],
		problems: [],
	};
	if (isLinkedInUrl(url)) {
		plan.problems.push("LinkedIn is never opened by the app; apply by hand.");
		return plan;
	}
	const privateHost = options.allowPrivateAddresses ? null : nonPublicHost(url);
	if (privateHost !== null) {
		plan.problems.push(`${notPublic(privateHost)}.`);
		return plan;
	}
	const root = parse(html);
	const scope = formOf(root);
	if (!scope) {
		plan.problems.push("No form was found on the page.");
		return plan;
	}
	const action = scope.getAttribute("action");
	if (action && isLinkedInUrl(new URL(action, url).href)) {
		plan.problems.push("The form posts to LinkedIn; apply by hand.");
		return plan;
	}
	const postsTo =
		action && !options.allowPrivateAddresses
			? nonPublicHost(new URL(action, url).href)
			: null;
	if (postsTo !== null) {
		plan.problems.push(
			`The form posts to ${postsTo}, which is not a public address.`,
		);
		return plan;
	}
	const index = indexOf(root);
	const controls = controlsOf(scope, index);
	const submit = submitOf(scope, index);
	plan.submitSelector = submit.selector;
	if (submit.problem) plan.problems.push(submit.problem);

	const controlsByKey = new Map<string, Control[]>();
	for (const control of controls) {
		controlsByKey.set(control.key, [
			...(controlsByKey.get(control.key) ?? []),
			control,
		]);
	}
	const fieldsByKey = new Map<string, PlanField[]>();
	for (const field of fields) {
		const key = normalise(field.label);
		fieldsByKey.set(key, [...(fieldsByKey.get(key) ?? []), field]);
	}

	const used = new Set<Control>();
	for (const field of fields) {
		// An empty field is left alone, except one that asks for the letter.
		if (!present(field.value) && !isCoverLetterLabel(field.label)) {
			continue;
		}
		const key = normalise(field.label);
		// A field with a value, or one that asks for the letter, is a candidate.
		const sameField = (fieldsByKey.get(key) ?? []).filter(
			(f) => present(f.value) || isCoverLetterLabel(f.label),
		);
		const candidates = controlsByKey.get(key) ?? [];
		// Two fields of one label, or controls nothing chooses between: not
		// guessed.
		const choice =
			sameField.length === 1 ? controlFor(field, candidates) : null;
		if (choice === null) {
			plan.unusedFields.push(field.label);
			continue;
		}
		const { control, note } = choice;
		const steps = !present(field.value)
			? letterSteps(field, control, files)
			: field.type === "money"
				? moneySteps(field, control, controls, used)
				: stepsFor(field, control, files);
		if (typeof steps === "string") {
			plan.unusedFields.push(field.label);
			continue;
		}
		if (note !== null) plan.notes.push(note);
		used.add(control);
		plan.steps.push(...steps);
	}

	for (const control of controls) {
		if (control.required && !used.has(control)) {
			plan.unmatchedRequired.push(control.shown || control.selector);
		}
	}
	return plan;
}
