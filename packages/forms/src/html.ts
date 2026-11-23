// The `html` reader: any public page that is not Greenhouse or LinkedIn.
// Firecrawl Local (S41, S42) loads the page and answers with its HTML; this
// reader finds the form controls in that HTML. Nothing here clicks or types:
// Firecrawl Local has no browser actions.
//
//   POST {FIRECRAWL_URL}/v2/scrape
//   { url, formats: ["rawHtml"], waitFor: 3000 }
//   -> { success: true, data: { rawHtml, metadata: { statusCode, ... } } }

import { type HTMLElement, type Node, NodeType, parse } from "node-html-parser";
import { isLinkedIn } from "./linkedin.ts";
import {
	type FieldType,
	type FormRead,
	FormReadError,
	type FormReader,
	isYesNo,
	labelKey,
	type ProposedField,
} from "./reader.ts";

const WAIT_FOR_MS = 3000;
const SKIPPED_INPUTS = new Set([
	"hidden",
	"button",
	"submit",
	"reset",
	"image",
	"password",
]);
const NOT_A_FIELD = /csrf|token|captcha|honeypot|_gotcha/i;
/** Hosts of applicant systems whose form a page may embed in an iframe. */
const APPLICANT_SYSTEMS = [
	"greenhouse.io",
	"lever.co",
	"ashbyhq.com",
	"workable.com",
	"smartrecruiters.com",
	"myworkdayjobs.com",
	"icims.com",
	"jobvite.com",
	"recruitee.com",
	"bamboohr.com",
	"teamtailor.com",
	"breezy.hr",
	"personio.de",
	"personio.com",
	"join.com",
	"comeet.com",
];
const CAPTCHA_FRAMES = /recaptcha|hcaptcha|turnstile|captcha/i;
/** A form with at most this many controls and a password is a login form. */
const LOGIN_FORM_CONTROLS = 3;

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/** The text under a node, leaving out form controls and scripts. */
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

/** A trailing (or leading) `*` is removed and marks the field required. */
function stripStar(label: string): { label: string; star: boolean } {
	const cleaned = squash(label);
	const star = /(^\*+\s*)|(\s*\*+$)/.test(cleaned);
	return {
		label: star ? cleaned.replace(/(^\*+\s*)|(\s*\*+$)/g, "").trim() : cleaned,
		star,
	};
}

/** `first_name` and `applicantEmail[0]` as "First name" and "Applicant email". */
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

type Control = HTMLElement;

function inputType(el: Control): string {
	return (el.getAttribute("type") ?? "text").trim().toLowerCase();
}

/** A control the reader looks at: not hidden, not a button, not a token. */
function isField(el: Control): boolean {
	const tag = el.tagName.toLowerCase();
	if (tag !== "input" && tag !== "select" && tag !== "textarea") return false;
	if (tag === "input" && SKIPPED_INPUTS.has(inputType(el))) return false;
	if (hiddenElement(el)) return false;
	const named = `${el.getAttribute("name") ?? ""} ${el.getAttribute("id") ?? ""}`;
	return !NOT_A_FIELD.test(named);
}

function controlsIn(scope: HTMLElement): Control[] {
	return scope.querySelectorAll("input, select, textarea").filter(isField);
}

/** The page's lookups: ids, and the labels by the id they point at. */
function indexOf(root: HTMLElement) {
	const byId = new Map<string, HTMLElement>();
	for (const el of root.querySelectorAll("[id]")) {
		const id = el.getAttribute("id");
		if (id && !byId.has(id)) byId.set(id, el);
	}
	const labelFor = new Map<string, HTMLElement>();
	for (const label of root.querySelectorAll("label[for]")) {
		const target = label.getAttribute("for");
		if (target && !labelFor.has(target)) labelFor.set(target, label);
	}
	return { byId, labelFor };
}
type Index = ReturnType<typeof indexOf>;

function ancestor(el: HTMLElement, tag: string): HTMLElement | null {
	for (let node = el.parentNode; node; node = node.parentNode) {
		if (node.tagName?.toLowerCase() === tag) return node;
	}
	return null;
}

function referenced(el: HTMLElement, attribute: string, index: Index) {
	const ids = (el.getAttribute(attribute) ?? "").split(/\s+/).filter(Boolean);
	return squash(
		ids
			.map((id) => index.byId.get(id))
			.map((found) => (found ? found.text : ""))
			.join(" "),
	);
}

/** The label of one control, in the order the design lists. */
function labelOf(el: Control, index: Index): string {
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

function legendOf(el: HTMLElement): string {
	const fieldset = ancestor(el, "fieldset");
	const legend = fieldset?.querySelector("legend");
	return legend ? squash(textOf(legend)) : "";
}

/** The label of a radio or checkbox group: the group's, not an option's. */
function groupLabelOf(members: Control[], index: Index): string {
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

/** One option's label: its `label[for]`, its wrapping label, or its value. */
function optionLabel(el: Control, index: Index): string {
	const id = el.getAttribute("id");
	const explicit = id ? index.labelFor.get(id) : undefined;
	const wrapping = ancestor(el, "label");
	return (
		(explicit ? squash(textOf(explicit)) : "") ||
		(wrapping ? squash(textOf(wrapping)) : "") ||
		squash(el.getAttribute("value") ?? "")
	);
}

function selectOptions(select: Control): string[] {
	const options = select.querySelectorAll("option");
	return options.flatMap((option, position) => {
		const value = option.getAttribute("value");
		const label = squash(option.text);
		const placeholder =
			position === 0 &&
			(value === "" ||
				(value === undefined && label === "") ||
				option.hasAttribute("disabled"));
		return placeholder || label === "" ? [] : [label];
	});
}

function describedBy(el: Control, index: Index): string | null {
	return referenced(el, "aria-describedby", index) || null;
}

function acceptHint(el: Control): string | null {
	const accept = squash(el.getAttribute("accept") ?? "");
	return accept === "" ? null : `Accepted: ${accept.replace(/\s*,\s*/g, ", ")}`;
}

function ariaRequired(el: Control): boolean {
	return el.getAttribute("aria-required")?.toLowerCase() === "true";
}

/** The proposed fields of a scope, in document order. */
function fieldsIn(scope: HTMLElement, index: Index) {
	const fields: ProposedField[] = [];
	let repeated = 0;
	const seen = new Set<string>();
	const grouped = new Set<string>();
	const controls = controlsIn(scope);

	function add(field: ProposedField) {
		const key = labelKey(field.label);
		if (key === "") return;
		if (seen.has(key)) {
			repeated += 1;
			return;
		}
		seen.add(key);
		fields.push(field);
	}

	for (const el of controls) {
		const tag = el.tagName.toLowerCase();
		const type = tag === "input" ? inputType(el) : tag;

		if (type === "radio" || type === "checkbox") {
			const name = el.getAttribute("name");
			const members = name
				? controls.filter(
						(other) =>
							inputType(other) === type &&
							other.tagName.toLowerCase() === "input" &&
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
				add({
					label,
					type: "yes_no",
					required: required || star,
					hint: describedBy(el, index),
					options: [],
				});
				continue;
			}
			const { label, star } = stripStar(groupLabelOf(members, index));
			const options = members
				.map((member) => stripStar(optionLabel(member, index)).label)
				.filter((option) => option !== "");
			const fieldType: FieldType =
				type === "checkbox"
					? "multi_choice"
					: isYesNo(options)
						? "yes_no"
						: "choice";
			add({
				label,
				type: fieldType,
				required: required || star,
				hint: describedBy(members[0] ?? el, index),
				options: fieldType === "yes_no" ? [] : options,
			});
			continue;
		}

		const { label, star } = stripStar(labelOf(el, index));
		const required = el.hasAttribute("required") || ariaRequired(el) || star;
		const hint = describedBy(el, index);
		if (tag === "select") {
			const multiple = el.hasAttribute("multiple");
			const options = selectOptions(el);
			add({
				label,
				type: multiple ? "multi_choice" : "choice",
				required,
				hint,
				options,
			});
		} else if (tag === "textarea") {
			add({ label, type: "long_text", required, hint, options: [] });
		} else if (type === "file") {
			add({
				label,
				type: "file",
				required,
				hint: hint ?? acceptHint(el),
				options: [],
			});
		} else if (type === "url") {
			add({ label, type: "link", required, hint, options: [] });
		} else if (type === "date") {
			add({ label, type: "date", required, hint, options: [] });
		} else {
			add({ label, type: "text", required, hint, options: [] });
		}
	}
	return { fields, repeated };
}

/** Why a page has no fields: a login, an applicant system, a captcha, or nothing. */
function emptyNote(root: HTMLElement): string {
	if (root.querySelector('input[type="password" i]')) {
		return "A login form was found: the application form is behind a login. Add the fields by hand or paste them to the AI.";
	}
	for (const frame of root.querySelectorAll("iframe")) {
		const src = frame.getAttribute("src") ?? "";
		let host = "";
		try {
			host = new URL(src).hostname.toLowerCase();
		} catch {
			continue;
		}
		if (
			APPLICANT_SYSTEMS.some(
				(system) => host === system || host.endsWith(`.${system}`),
			)
		) {
			return `The form is in an iframe from ${host}: ${src}. Paste that link instead.`;
		}
	}
	const captcha =
		root.querySelector(".g-recaptcha, .h-captcha, [data-sitekey]") ??
		root
			.querySelectorAll("iframe")
			.find((frame) => CAPTCHA_FRAMES.test(frame.getAttribute("src") ?? ""));
	if (captcha) {
		return "A captcha was found, so the form cannot be read. Add the fields by hand or paste them to the AI.";
	}
	return "No form controls were found on the page. It may be behind a login or built by scripts that did not run. Add the fields by hand or paste them to the AI.";
}

/** Reads the fields out of a page's HTML. Pure. */
export function readHtml(html: string): {
	fields: ProposedField[];
	note: string | null;
} {
	const root = parse(html);
	const index = indexOf(root);
	let scope: HTMLElement = root;
	let best = 0;
	for (const form of root.querySelectorAll("form")) {
		const count = controlsIn(form).length;
		if (count > best) {
			best = count;
			scope = form;
		}
	}
	if (best === 0) best = controlsIn(root).length;
	if (best === 0) return { fields: [], note: emptyNote(root) };
	if (
		best <= LOGIN_FORM_CONTROLS &&
		scope.querySelector('input[type="password" i]')
	) {
		return { fields: [], note: emptyNote(root) };
	}
	const { fields, repeated } = fieldsIn(scope, index);
	if (fields.length === 0) return { fields: [], note: emptyNote(root) };
	return {
		fields,
		note:
			repeated > 0
				? `${repeated} control(s) with a label already listed were skipped.`
				: null,
	};
}

/**
 * Whether a host is not a public name: an IP address, `localhost` in any
 * spelling, a name with no dot (a service of the compose network), `.local` or
 * `.internal`. The same rule as `isNonPublicPageHost` in `@exporter/sources`,
 * which the access rule applies to the address sent to Firecrawl; copied here
 * because packages do not import each other, and used on the address Firecrawl
 * says it ended on after any redirect.
 */
function isNonPublicHost(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/\.+$/, "");
	return (
		host === "" ||
		host.startsWith("[") ||
		/^[0-9.]+$/.test(host) ||
		host === "localhost" ||
		host.endsWith(".localhost") ||
		!host.includes(".") ||
		host.endsWith(".local") ||
		host.endsWith(".internal")
	);
}

/** The service's own words about a failure: its `error`, or a short plain body. */
async function serviceReason(response: Response): Promise<string> {
	let text = "";
	try {
		text = (await response.text()).trim();
	} catch {
		return "";
	}
	let reason = text;
	try {
		const error = (JSON.parse(text) as { error?: unknown } | null)?.error;
		if (typeof error === "string") reason = error.trim();
	} catch {
		// Not JSON: the text itself, cut below.
	}
	if (reason === "") return "";
	return `: ${reason.replace(/\s+/g, " ").slice(0, 200)}`;
}

function endpoint(base: string): string {
	return `${base.replace(/\/+$/, "")}/v2/scrape`;
}

export const htmlReader: FormReader = {
	name: "html",
	matches: (url) => !isLinkedIn(url),
	async read(url, { http, firecrawl }): Promise<FormRead> {
		if (isLinkedIn(url)) {
			throw new FormReadError("failed", "LinkedIn is never fetched");
		}
		if (isNonPublicHost(url.hostname)) {
			throw new FormReadError(
				"failed",
				`${url.hostname} is not a public address, so it is not read`,
			);
		}
		if (firecrawl === null) {
			throw new FormReadError("not_configured", "Firecrawl is not configured");
		}
		const headers: Record<string, string> = {
			"content-type": "application/json",
			accept: "application/json",
		};
		if (firecrawl.token) headers.authorization = `Bearer ${firecrawl.token}`;
		const response = await http(endpoint(firecrawl.url), {
			method: "POST",
			headers,
			body: JSON.stringify({
				url: url.href,
				formats: ["rawHtml"],
				waitFor: WAIT_FOR_MS,
			}),
		});
		if (!response.ok) {
			throw new FormReadError(
				"failed",
				`Firecrawl answered HTTP ${response.status}${await serviceReason(response)}`,
			);
		}
		let answer: unknown;
		try {
			answer = await response.json();
		} catch {
			throw new FormReadError("failed", "Firecrawl did not answer with JSON");
		}
		const body = (answer ?? {}) as {
			success?: unknown;
			error?: unknown;
			data?: {
				rawHtml?: unknown;
				metadata?: { statusCode?: unknown; url?: unknown };
			};
		};
		const rawHtml = body.data?.rawHtml;
		if (body.success === false || typeof rawHtml !== "string") {
			const why = typeof body.error === "string" ? `: ${body.error}` : "";
			throw new FormReadError("failed", `Firecrawl returned no page${why}`);
		}
		// Firecrawl follows redirects itself: `metadata.url` is where it ended
		// (`metadata.sourceURL` is the address it was asked for). A page that
		// ended on LinkedIn or on a non-public address is thrown away unread.
		const finalUrl = body.data?.metadata?.url;
		if (typeof finalUrl === "string") {
			let final: URL | null = null;
			try {
				final = new URL(finalUrl);
			} catch {
				// An address that does not parse names no host; the page is read.
			}
			if (final !== null && isLinkedIn(final)) {
				return {
					reader: "linkedin",
					mode: "link_only",
					fields: [],
					note: "The page redirected to LinkedIn, which is not read from this machine. Open the page yourself and add the fields by hand, or paste them to the AI.",
				};
			}
			if (final !== null && isNonPublicHost(final.hostname)) {
				throw new FormReadError(
					"failed",
					`The page redirected to ${final.hostname}, which is not a public address, so it was not read`,
				);
			}
		}
		const status = body.data?.metadata?.statusCode;
		if (typeof status === "number" && status >= 400) {
			return {
				reader: "html",
				mode: "browser",
				fields: [],
				note: `The page answered HTTP ${status}, so there is no form to read.`,
			};
		}
		return { reader: "html", mode: "browser", ...readHtml(rawHtml) };
	},
};
