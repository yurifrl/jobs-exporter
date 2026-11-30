// The Playwright driver (S45): a browser running in its own Docker container
// (`playwright run-server`), reached over Playwright's own protocol at
// `PLAYWRIGHT_WS_URL`. It is the one file of the packages, besides
// `packages/sources/src/http.ts`, that opens a connection, and the access
// rule's test names it (packages/sources/src/access-rule.test.ts):
//
// - the connection target is only the configured address, and its host must
//   be this machine, or the Compose service `playwright` (`PLAYWRIGHT_HOSTS`);
// - the browser itself is in the container: this process only sends it
//   commands. LinkedIn is blocked in the browser by its own resolver: the
//   driver connects with Chromium's `--host-resolver-rules`, so no LinkedIn
//   name resolves, redirects included (a request route does not see a redirect
//   hop; this was tried). The server must be started with `--unsafe`, which
//   lets a client set launch arguments. A server that silently ignores the
//   arguments would let a redirect reach LinkedIn, so before anything else the
//   driver checks, with a harmless name that the same rule maps to this
//   machine, that the rule is in force, and refuses to work when it is not.
//   Requests to LinkedIn that a page makes are also aborted by a route.
//
// The driver executes a plan and decides nothing. It opens a fresh context
// for each call (no cookies, no storage), and it fails rather than guesses:
// a missing or ambiguous selector, a value the page did not keep, a login
// page, a captcha, errors on the page after the click.

import {
	type Browser,
	type BrowserContext,
	chromium,
	type Locator,
	type Page,
} from "playwright-core";
import {
	type BrowserDriver,
	type DriverResult,
	failed,
	PAGE_TEXT_LIMIT,
	PageReadError,
} from "./driver.ts";
import { nonPublicHost, notPublic } from "./hosts.ts";
import type { PlanStep } from "./plan.ts";

/** Hosts a `PLAYWRIGHT_WS_URL` may name: this machine and the Compose service. */
export const PLAYWRIGHT_HOSTS: ReadonlySet<string> = new Set([
	"127.0.0.1",
	"localhost",
	"[::1]",
	"playwright",
]);

const LINKEDIN = /(^|\.)(linkedin\.com|lnkd\.in)$/i;

/** A name nobody owns: the launch rule maps it to this machine, as a probe. */
const GUARD_PROBE_HOST = "guard-probe.exporter.test";
/** Not one of Chromium's unsafe ports, and not one anything listens on. */
const GUARD_PROBE_PORT = 65_530;
/**
 * What the browser is launched with: no name of LinkedIn resolves, and the
 * probe name does. Chromium reads one `--host-resolver-rules` value.
 */
export const BROWSER_LAUNCH_ARGS: readonly string[] = [
	`--host-resolver-rules=MAP ${GUARD_PROBE_HOST} 127.0.0.1, MAP *.linkedin.com ~NOTFOUND, MAP linkedin.com ~NOTFOUND, MAP *.lnkd.in ~NOTFOUND, MAP lnkd.in ~NOTFOUND`,
];

function isLinkedIn(value: string): boolean {
	try {
		return LINKEDIN.test(new URL(value).hostname);
	} catch {
		return false;
	}
}

/** Thrown for an address the driver will not connect to. */
export class PlaywrightAddressError extends Error {
	override name = "PlaywrightAddressError";
}

/**
 * The browser's address, checked: ws or wss, no credentials, a host of
 * `PLAYWRIGHT_HOSTS`. Throws `PlaywrightAddressError` otherwise.
 */
export function checkBrowserAddress(value: string): string {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new PlaywrightAddressError(`"${value}" is not an address`);
	}
	if (url.protocol !== "ws:" && url.protocol !== "wss:") {
		throw new PlaywrightAddressError(`"${value}" must be a ws or wss address`);
	}
	if (url.username !== "" || url.password !== "") {
		throw new PlaywrightAddressError("the browser's address has credentials");
	}
	if (!PLAYWRIGHT_HOSTS.has(url.hostname.toLowerCase())) {
		throw new PlaywrightAddressError(
			`the browser's host "${url.hostname}" is not this machine or the playwright service`,
		);
	}
	return url.href;
}

export type PlaywrightConfig = {
	/** `PLAYWRIGHT_WS_URL`. */
	wsUrl: string;
	/**
	 * Let the browser open an IP address, `localhost` or a name with no dot.
	 * Off in the app; the tests that serve a form from this machine turn it on.
	 */
	allowPrivateAddresses?: boolean;
};

/** The longest one page action (a click, a fill, the form to appear) may take. */
const ACTION_TIMEOUT_MS = 15_000;
const NAVIGATION_TIMEOUT_MS = 30_000;
const CONNECT_TIMEOUT_MS = 30_000;
/** After the click: how long the form may take to go, or an error to show. */
const SETTLE_TIMEOUT_MS = 30_000;
/** Validation errors in the page are believed after this long. */
const ERRORS_AFTER_MS = 1500;
const POLL_MS = 250;

const BLOCKER_SCRIPT = `(() => {
	const visible = (el) => {
		const box = el.getBoundingClientRect();
		const style = getComputedStyle(el);
		return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none";
	};
	if ([...document.querySelectorAll('input[type="password"]')].some(visible)) {
		return "the page shows a login form (a password field)";
	}
	const frames = [...document.querySelectorAll("iframe")].some((f) =>
		/recaptcha|hcaptcha|turnstile|captcha/i.test(f.getAttribute("src") || ""));
	if (frames || document.querySelector(".g-recaptcha, .h-captcha, .cf-turnstile")) {
		return "the page shows a captcha";
	}
	return null;
})()`;

const ERRORS_SCRIPT = `(() => {
	const visible = (el) => {
		const box = el.getBoundingClientRect();
		const style = getComputedStyle(el);
		return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none";
	};
	const out = [];
	for (const el of document.querySelectorAll("input, select, textarea")) {
		if (el.willValidate && !el.checkValidity() && visible(el)) {
			const label = (el.labels && el.labels[0] && el.labels[0].innerText) || el.name || el.id || "a field";
			out.push(label.trim() + ": " + el.validationMessage);
		}
	}
	const selector = '[role="alert"], .error, .errors, .field-error, .error-message, .invalid-feedback, .form-error';
	for (const el of document.querySelectorAll(selector)) {
		const text = (el.innerText || "").trim();
		if (text && visible(el)) out.push(text);
	}
	return [...new Set(out.map((t) => t.replace(/\\s+/g, " ").slice(0, 200)))].slice(0, 10);
})()`;

const TEXT_SCRIPT = `(document.body && document.body.innerText) || ""`;

type Guarded = {
	context: BrowserContext;
	/** The LinkedIn address a page tried to navigate to, if any. */
	linkedin: () => string | null;
	/** The address that is not public that a page tried to navigate to, if any. */
	nonPublic: () => string | null;
};

/** A fresh context that blocks LinkedIn and keeps nothing between calls. */
async function guardedContext(
	browser: Browser,
	allowPrivateAddresses: boolean,
): Promise<Guarded> {
	const context = await browser.newContext({
		acceptDownloads: false,
		serviceWorkers: "block",
		viewport: { width: 1280, height: 900 },
	});
	let linkedin: string | null = null;
	let nonPublic: string | null = null;
	// A redirect hop is not offered to a route, but it is announced here.
	context.on("request", (request) => {
		if (isLinkedIn(request.url()) && request.isNavigationRequest()) {
			linkedin = request.url();
		}
		if (
			!allowPrivateAddresses &&
			request.isNavigationRequest() &&
			nonPublicHost(request.url()) !== null
		) {
			nonPublic = request.url();
		}
	});
	await context.route("**/*", (route) => {
		const request = route.request();
		if (isLinkedIn(request.url())) {
			if (request.isNavigationRequest()) linkedin = request.url();
			return route.abort("blockedbyclient");
		}
		if (!allowPrivateAddresses && nonPublicHost(request.url()) !== null) {
			if (request.isNavigationRequest()) nonPublic = request.url();
			return route.abort("blockedbyclient");
		}
		return route.continue();
	});
	return { context, linkedin: () => linkedin, nonPublic: () => nonPublic };
}

async function pngOf(page: Page): Promise<Uint8Array | null> {
	try {
		return new Uint8Array(
			await page.screenshot({ fullPage: true, type: "png" }),
		);
	} catch {
		return null;
	}
}

async function textOf(page: Page): Promise<string | null> {
	try {
		const text = (await page.evaluate(TEXT_SCRIPT)) as string;
		return text.slice(0, PAGE_TEXT_LIMIT);
	} catch {
		return null;
	}
}

async function pdfOf(browser: Browser, html: string): Promise<Uint8Array> {
	const context = await browser.newContext({ offline: true });
	try {
		const page = await context.newPage();
		await page.setContent(html, { waitUntil: "load" });
		return new Uint8Array(
			await page.pdf({ format: "A4", printBackground: true }),
		);
	} finally {
		await context.close().catch(() => {});
	}
}

const message = (error: unknown) =>
	error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error);

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The one element a selector names; throws a reason when it names none or many. */
async function only(page: Page, selector: string): Promise<Locator> {
	const found = page.locator(selector);
	const count = await found.count();
	if (count !== 1) {
		throw new StepError(
			count === 0
				? `the selector ${selector} matched nothing on the page`
				: `the selector ${selector} matched ${count} elements; not guessing which`,
		);
	}
	return found;
}

/** A step that cannot be done, or that the page did not keep. */
class StepError extends Error {
	override name = "StepError";
}

/** A document printed to a PDF at upload time: the CV or the cover letter. */
type Printable = { html: string | null; pdf: Uint8Array | null };

async function perform(
	page: Page,
	browser: Browser,
	step: PlanStep,
	printouts: Record<"cv" | "letter", Printable>,
): Promise<void> {
	const target = await only(page, step.selector);
	switch (step.kind) {
		case "fill": {
			await target.fill(step.value);
			// What the page kept must be what was meant: a mask or a limit that
			// changed the value is not submitted.
			const kept = await target.inputValue();
			const same = (text: string) => text.replace(/\r\n/g, "\n");
			if (same(kept) !== same(step.value)) {
				throw new StepError(
					`the page changed the value of ${step.selector} while it was typed`,
				);
			}
			return;
		}
		case "select": {
			await target.selectOption(step.options.map((label) => ({ label })));
			const kept = await target.evaluate(
				(el: { selectedOptions: Iterable<{ text: string }> }) =>
					[...el.selectedOptions].map((option) => option.text.trim()),
			);
			if (
				kept.length !== step.options.length ||
				!step.options.every((option) => kept.includes(option))
			) {
				throw new StepError(
					`the page did not keep the choice in ${step.selector}`,
				);
			}
			return;
		}
		case "check":
			await target.setChecked(step.checked);
			if ((await target.isChecked()) !== step.checked) {
				throw new StepError(`the box ${step.selector} did not stay as set`);
			}
			return;
		case "choose":
			await target.check();
			if (!(await target.isChecked())) {
				throw new StepError(`the radio ${step.selector} did not stay chosen`);
			}
			return;
		case "upload": {
			if (step.file.kind === "path") {
				await target.setInputFiles(step.file.path);
				return;
			}
			const printed = printouts[step.file.kind];
			if (printed.html === null) {
				throw new StepError(
					step.file.kind === "cv"
						? "the plan uploads the CV but there is no CV"
						: "the plan uploads the cover letter but there is none",
				);
			}
			printed.pdf ??= await pdfOf(browser, printed.html);
			await target.setInputFiles({
				name: step.file.name,
				mimeType: "application/pdf",
				buffer: Buffer.from(printed.pdf),
			});
			return;
		}
	}
}

/**
 * Connects, with the launch arguments that block LinkedIn, and checks that the
 * server applied them: the probe name must resolve to this machine (the page
 * is refused there) and not fail to resolve.
 */
async function connect(wsUrl: string): Promise<Browser> {
	const browser = await chromium.connect(checkBrowserAddress(wsUrl), {
		timeout: CONNECT_TIMEOUT_MS,
		headers: {
			"x-playwright-launch-options": JSON.stringify({
				args: BROWSER_LAUNCH_ARGS,
			}),
		},
	});
	const context = await browser.newContext();
	try {
		const page = await context.newPage();
		let probe: string | null = null;
		try {
			await page.goto(`http://${GUARD_PROBE_HOST}:${GUARD_PROBE_PORT}/`, {
				timeout: 10_000,
			});
		} catch (error) {
			probe = message(error);
		}
		// The name resolved: refused, or answered. Unresolved is the failure.
		if (probe !== null && !probe.includes("ERR_CONNECTION_REFUSED")) {
			throw new PlaywrightAddressError(
				"the browser did not take the launch arguments that block LinkedIn (is the server started with --unsafe?)",
			);
		}
	} catch (error) {
		await browser.close().catch(() => {});
		throw error;
	} finally {
		await context.close().catch(() => {});
	}
	return browser;
}

export function createPlaywrightDriver(
	config: PlaywrightConfig,
): BrowserDriver & {
	/** Prints HTML to a PDF in the browser, with no network. */
	renderPdf(html: string): Promise<Uint8Array>;
} {
	return {
		name: "playwright",

		async renderPdf(html) {
			const browser = await connect(config.wsUrl);
			try {
				return await pdfOf(browser, html);
			} finally {
				await browser.close().catch(() => {});
			}
		},

		async readPage(url, { timeoutMs }) {
			if (isLinkedIn(url)) {
				throw new PageReadError("LinkedIn is never opened by the app");
			}
			const refused = config.allowPrivateAddresses ? null : nonPublicHost(url);
			if (refused !== null) throw new PageReadError(notPublic(refused));
			let browser: Browser;
			try {
				browser = await connect(config.wsUrl);
			} catch (error) {
				throw new PageReadError(
					`could not reach the browser: ${message(error)}`,
				);
			}
			const timer = setTimeout(() => void browser.close(), timeoutMs);
			let linkedin: () => string | null = () => null;
			let nonPublic: () => string | null = () => null;
			try {
				const guarded = await guardedContext(
					browser,
					config.allowPrivateAddresses === true,
				);
				linkedin = guarded.linkedin;
				nonPublic = guarded.nonPublic;
				const { context } = guarded;
				const page = await context.newPage();
				page.setDefaultTimeout(ACTION_TIMEOUT_MS);
				await page.goto(url, {
					waitUntil: "load",
					timeout: NAVIGATION_TIMEOUT_MS,
				});
				await page
					.waitForLoadState("networkidle", { timeout: 3000 })
					.catch(() => {});
				if (linkedin() !== null || isLinkedIn(page.url())) {
					throw new PageReadError("the page redirects to LinkedIn");
				}
				if (
					nonPublic() !== null ||
					(!config.allowPrivateAddresses && nonPublicHost(page.url()) !== null)
				) {
					throw new PageReadError(
						"the page redirects to an address that is not public",
					);
				}
				const blocker = (await page.evaluate(BLOCKER_SCRIPT)) as string | null;
				if (blocker !== null) throw new PageReadError(blocker);
				return { html: await page.content(), finalUrl: page.url() };
			} catch (error) {
				if (error instanceof PageReadError) throw error;
				if (linkedin() !== null) {
					throw new PageReadError("the page redirects to LinkedIn");
				}
				if (nonPublic() !== null) {
					throw new PageReadError(
						"the page redirects to an address that is not public",
					);
				}
				throw new PageReadError(`could not load the page: ${message(error)}`);
			} finally {
				clearTimeout(timer);
				await browser.close().catch(() => {});
			}
		},

		async run(plan, options, deps): Promise<DriverResult> {
			if (isLinkedIn(plan.url)) {
				return failed("LinkedIn is never opened by the app; apply by hand");
			}
			if (!/^https?:\/\//i.test(plan.url)) {
				return failed("the form's address is not an http or https address");
			}
			const refused = config.allowPrivateAddresses
				? null
				: nonPublicHost(plan.url);
			if (refused !== null) return failed(notPublic(refused));
			if (plan.submitSelector === null) {
				return failed("the plan has no submit button");
			}
			const submitSelector = plan.submitSelector;

			let browser: Browser;
			try {
				browser = await connect(config.wsUrl);
			} catch (error) {
				return failed(`could not reach the browser: ${message(error)}`);
			}
			let clicked = false;
			let timedOut = false;
			const timer = setTimeout(() => {
				timedOut = true;
				void browser.close();
			}, options.timeoutMs);
			let page: Page | undefined;
			let before: Uint8Array | null = null;
			let linkedin: () => string | null = () => null;
			let nonPublic: () => string | null = () => null;

			/** A failed result with the page as it is. */
			const stop = async (
				reason: string,
				uncertain = true,
			): Promise<DriverResult> => {
				const unsure =
					clicked && uncertain
						? " The form had already been sent when this happened, so it may have been received: check before sending it again."
						: "";
				return {
					outcome: "failed",
					reason: `${reason}${unsure}`,
					finalUrl: page && !page.isClosed() ? page.url() : null,
					pageText: page && !page.isClosed() ? await textOf(page) : null,
					before,
					after: clicked && page && !page.isClosed() ? await pngOf(page) : null,
				};
			};

			try {
				const guarded = await guardedContext(
					browser,
					config.allowPrivateAddresses === true,
				);
				linkedin = guarded.linkedin;
				nonPublic = guarded.nonPublic;
				page = await guarded.context.newPage();
				page.setDefaultTimeout(ACTION_TIMEOUT_MS);
				let errorStatus: number | null = null;
				page.on("response", (response) => {
					const request = response.request();
					if (
						clicked &&
						request.isNavigationRequest() &&
						request.frame() === page?.mainFrame() &&
						response.status() >= 400
					) {
						errorStatus = response.status();
					}
				});

				await page.goto(plan.url, {
					waitUntil: "load",
					timeout: NAVIGATION_TIMEOUT_MS,
				});
				await page
					.waitForLoadState("networkidle", { timeout: 3000 })
					.catch(() => {});
				if (linkedin() !== null || isLinkedIn(page.url())) {
					before = await pngOf(page);
					return await stop("the page redirected to LinkedIn");
				}
				if (
					nonPublic() !== null ||
					(!config.allowPrivateAddresses && nonPublicHost(page.url()) !== null)
				) {
					before = await pngOf(page);
					return await stop(
						"the page redirected to an address that is not public",
					);
				}
				const blocker = (await page.evaluate(BLOCKER_SCRIPT)) as string | null;
				if (blocker !== null) {
					before = await pngOf(page);
					return await stop(`${blocker}; apply by hand`);
				}
				try {
					await page
						.locator(submitSelector)
						.first()
						.waitFor({ state: "visible", timeout: ACTION_TIMEOUT_MS });
				} catch {
					before = await pngOf(page);
					return await stop("the form did not appear on the page");
				}

				const printouts: Record<"cv" | "letter", Printable> = {
					cv: { html: deps.cvHtml, pdf: null },
					letter: { html: deps.coverLetterHtml, pdf: null },
				};
				for (const step of plan.steps) {
					try {
						await perform(page, browser, step, printouts);
					} catch (error) {
						before = await pngOf(page);
						return await stop(
							error instanceof StepError
								? error.message
								: `a step failed: ${message(error)}`,
						);
					}
				}
				before = await pngOf(page);
				if (options.preview) {
					return {
						outcome: "previewed",
						reason: null,
						finalUrl: page.url(),
						pageText: await textOf(page),
						before,
						after: null,
					};
				}

				const submit = await only(page, submitSelector);
				clicked = true;
				const startUrl = page.url();
				await submit.click();
				return await settle(
					page,
					submitSelector,
					startUrl,
					() => errorStatus,
					before,
					stop,
				);
			} catch (error) {
				if (linkedin() !== null) {
					return await stop("the page redirected to LinkedIn");
				}
				if (nonPublic() !== null) {
					return await stop(
						"the page redirected to an address that is not public",
					);
				}
				if (timedOut) {
					return await stop(
						`the run took longer than ${Math.round(options.timeoutMs / 1000)} seconds and was stopped`,
					);
				}
				return await stop(`the browser failed: ${message(error)}`);
			} finally {
				clearTimeout(timer);
				await browser.close().catch(() => {});
			}
		},
	};
}

/** After the click: submitted, or why it was not. */
async function settle(
	page: Page,
	submitSelector: string,
	startUrl: string,
	errorStatus: () => number | null,
	before: Uint8Array | null,
	stop: (reason: string, uncertain?: boolean) => Promise<DriverResult>,
): Promise<DriverResult> {
	const started = Date.now();
	for (;;) {
		await sleep(POLL_MS);
		const elapsed = Date.now() - started;
		const status = errorStatus();
		if (status !== null) {
			return stop(`the server answered HTTP ${status} to the form`);
		}
		let present = true;
		try {
			present =
				(await page.locator(submitSelector).first().isVisible()) === true;
		} catch {
			// The page is navigating: look again.
			present = true;
		}
		if (!present) {
			await page.waitForLoadState("load", { timeout: 5000 }).catch(() => {});
			return {
				outcome: "submitted",
				reason: null,
				finalUrl: page.url(),
				pageText: await textOf(page),
				before,
				after: await pngOf(page),
			};
		}
		if (elapsed >= ERRORS_AFTER_MS) {
			let errors: string[] = [];
			try {
				errors = (await page.evaluate(ERRORS_SCRIPT)) as string[];
			} catch {
				errors = [];
			}
			if (errors.length > 0) {
				// The page refused the form: nothing was accepted.
				return stop(
					`the form showed errors after the click: ${errors.join("; ")}`,
					false,
				);
			}
		}
		if (elapsed >= SETTLE_TIMEOUT_MS) {
			const moved = page.url() !== startUrl;
			return stop(
				`the form was still on the page ${Math.round(SETTLE_TIMEOUT_MS / 1000)} seconds after the click${moved ? " (the address changed)" : ""}, so it is not known whether it was sent`,
			);
		}
	}
}
