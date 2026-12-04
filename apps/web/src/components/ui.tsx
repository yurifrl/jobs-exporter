import type { PostingSummary } from "@exporter/contract";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { type Failure, failureOf, type Refusal } from "../client.ts";

export type Loaded<T> = {
	/** The last good answer; kept while a refresh is in flight. */
	data: T | null;
	failure: Failure | null;
	loading: boolean;
};

/**
 * Calls `load` when it changes (wrap it in `useCallback`) and on `reload`.
 * A late answer to an older call is dropped. `reload({ quiet: true })` keeps
 * the current data on screen without a loading state, for timed refreshes.
 */
export function useLoad<T>(load: () => Promise<T>): Loaded<T> & {
	reload: (options?: { quiet?: boolean }) => void;
} {
	const [state, setState] = useState<Loaded<T>>({
		data: null,
		failure: null,
		loading: true,
	});
	const latest = useRef(0);

	const reload = useCallback(
		(options?: { quiet?: boolean }) => {
			const call = ++latest.current;
			if (options?.quiet !== true) {
				setState((previous) => ({ ...previous, loading: true }));
			}
			load().then(
				(data) => {
					if (call === latest.current) {
						setState({ data, failure: null, loading: false });
					}
				},
				(error: unknown) => {
					if (call === latest.current) {
						setState((previous) => ({
							data: previous.data,
							failure: failureOf(error),
							loading: false,
						}));
					}
				},
			);
		},
		[load],
	);

	useEffect(() => {
		reload();
	}, [reload]);

	return { ...state, reload };
}

const REFUSAL_TEXT: Record<Refusal, string> = {
	no_ceiling:
		"Refused: no monthly record limit is set, so a paid source cannot be switched on. Set one under Config on the Sources page.",
	over_ceiling:
		"Refused: this month's records used and held have reached the monthly ceiling.",
	already_running:
		"Refused: this filter already has a run in progress. Wait for it to finish.",
};

/** A failed call: a plain sentence for a refusal, then the API's code and message. */
export function ErrorNote({
	failure,
	what,
}: {
	failure: Failure;
	/** What failed, e.g. "Could not load filters". */
	what?: string;
}) {
	return (
		<div className="error-note" role="alert">
			{failure.refusal !== null && (
				<p className="refusal">{REFUSAL_TEXT[failure.refusal]}</p>
			)}
			{what !== undefined && failure.refusal === null && <p>{what}.</p>}
			<p>
				<code className="error-code">{failure.code}</code>
				{failure.status !== null && (
					<span className="muted"> ({failure.status})</span>
				)}
				: {failure.message}
			</p>
		</div>
	);
}

/** Loading, error and empty states around a loaded value. */
export function LoadGate<T>({
	loaded,
	what,
	children,
}: {
	loaded: Loaded<T>;
	what: string;
	children: (data: T) => ReactNode;
}) {
	return (
		<>
			{loaded.failure !== null && (
				<ErrorNote failure={loaded.failure} what={`Could not load ${what}`} />
			)}
			{loaded.data === null && loaded.loading && (
				<p className="muted">Loading {what}…</p>
			)}
			{loaded.data !== null && (
				<div
					className={loaded.loading ? "stale" : undefined}
					aria-busy={loaded.loading}
				>
					{children(loaded.data)}
				</div>
			)}
		</>
	);
}

/** A link only when the URL is http or https; third-party URLs may be anything. */
export function safeUrl(url: string | null): string | null {
	if (url === null) {
		return null;
	}
	try {
		const parsed = new URL(url);
		return parsed.protocol === "http:" || parsed.protocol === "https:"
			? parsed.href
			: null;
	} catch {
		return null;
	}
}

export function ExternalLink({
	href,
	children,
	className,
}: {
	href: string | null;
	children: ReactNode;
	className?: string;
}) {
	const url = safeUrl(href);
	if (url === null) {
		return href === null ? null : (
			<span className="muted" title="Not an http link">
				{children}
			</span>
		);
	}
	return (
		<a
			href={url}
			target="_blank"
			rel="noopener noreferrer"
			className={className}
		>
			{children}
		</a>
	);
}

/**
 * Copies a string to the clipboard and says "Copied" for 2 seconds, or "Copy
 * failed" when the browser refuses. `text` may be a function that fetches the
 * text when the button is clicked.
 */
export function CopyButton({
	text,
	label = "Copy",
	disabled = false,
}: {
	text: string | (() => Promise<string>);
	label?: string;
	disabled?: boolean;
}) {
	const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
	const timer = useRef<number | undefined>(undefined);
	useEffect(() => () => window.clearTimeout(timer.current), []);

	async function copy() {
		try {
			await navigator.clipboard.writeText(
				typeof text === "string" ? text : await text(),
			);
			setState("copied");
		} catch {
			setState("failed");
		}
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => setState("idle"), 2000);
	}

	return (
		<button
			type="button"
			className="copy-button"
			disabled={disabled}
			onClick={() => void copy()}
		>
			{state === "copied"
				? "Copied"
				: state === "failed"
					? "Copy failed"
					: label}
		</button>
	);
}

// Formatting --------------------------------------------------------------

const number = new Intl.NumberFormat();

export function formatNumber(value: number): string {
	return number.format(value);
}

/**
 * A filter's name: its title; for a source's accept-everything filter, which
 * has none, "Everything from <source>".
 */
export function filterName(filter: {
	title: string;
	source: string | null;
}): string {
	return filter.title === "" && filter.source !== null
		? `Everything from ${filter.source}`
		: filter.title;
}

export function formatDateTime(value: string | null): string {
	if (value === null) {
		return "";
	}
	const date = new Date(value);
	return Number.isNaN(date.getTime())
		? value
		: date.toLocaleString(undefined, {
				dateStyle: "medium",
				timeStyle: "short",
			});
}

export function formatDate(value: string | null): string {
	if (value === null) {
		return "";
	}
	const date = new Date(value);
	return Number.isNaN(date.getTime())
		? value
		: date.toLocaleDateString(undefined, { dateStyle: "medium" });
}

/** The posting date, marked "about" when the source only gave a relative one. */
export function formatPosted(posting: PostingSummary): string {
	const text = formatDate(posting.postedAt);
	return posting.postedPrecision === "relative" && text !== ""
		? `about ${text}`
		: text;
}

/** "120,000 to 150,000 USD", or the source's own pay text, or "". */
export function formatPay(posting: PostingSummary): string {
	const { payMin, payMax, payCurrency, payText } = posting;
	const currency = payCurrency === null ? "" : ` ${payCurrency}`;
	if (payMin !== null && payMax !== null) {
		return payMin === payMax
			? `${formatNumber(payMin)}${currency}`
			: `${formatNumber(payMin)} to ${formatNumber(payMax)}${currency}`;
	}
	if (payMin !== null) {
		return `from ${formatNumber(payMin)}${currency}`;
	}
	if (payMax !== null) {
		return `up to ${formatNumber(payMax)}${currency}`;
	}
	return payText ?? "";
}

export function WorkplaceBadge({ workplace }: { workplace: string }) {
	return <span className={`badge workplace-${workplace}`}>{workplace}</span>;
}
