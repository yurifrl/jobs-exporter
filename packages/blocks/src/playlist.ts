/**
 * Playlists and readings (ST4, L36, L37): the rules no schema can say, and
 * `playlistState`, what is done, current and locked in a playlist, which the
 * session and the page both read.
 *
 * A playlist's clips run up to 360 s each, or 900 s for the one clip of a
 * `stops` playlist, which may go no more than 360 s without a stop; a
 * playlist holds at most 2,700 s of video. Keys of items, stops and checks
 * are unique within their block, because attempts point at
 * `(page, block, item)`.
 */
import {
	CLIP_SECONDS_MAX,
	checkRules,
	clipRange,
	type PageProblem,
	PLAYLIST_SECONDS_MAX,
	type PlaylistProps,
	problem,
	type ReadingProps,
	STOPS_CLIP_SECONDS_MAX,
} from "./page.ts";
import type { RefusalCode } from "./rules.ts";

/** The closest two stops may be, in seconds (their dots stay apart on a phone). */
export const STOPS_GAP_MIN = 20;
/** The longest a `stops` clip runs without a stop, in seconds. */
export const STOPS_GAP_MAX = 360;

/** The key under which a `stops` playlist's clip is found (`<block>#clip`). */
export const STOPS_CLIP = "clip";

/** The rules of a Playlist block at `at` (its props' path). */
export function playlistRules(
	at: string,
	key: string,
	props: PlaylistProps,
): PageProblem[] {
	const problems: PageProblem[] = [];
	const add = (code: RefusalCode, path: string, message: string) =>
		problems.push(problem(code, path, message));
	const keys: { key: string; path: string }[] = [];
	let seconds = 0;
	const clip = (
		path: string,
		c: { start: number; end: number },
		max: number,
	) => {
		problems.push(...clipRange(path, c, max));
		if (c.end > c.start) seconds += c.end - c.start;
	};

	if (props.mode === "stops") {
		clip(`${at}/clip`, props.clip, STOPS_CLIP_SECONDS_MAX);
		const { start, end } = props.clip;
		props.stops.forEach((stop, i) => {
			const path = `${at}/stops/${i}`;
			keys.push({ key: stop.key, path: `${path}/key` });
			problems.push(...checkRules(path, `${key}#${stop.key}`, stop));
			if (stop.at <= start || stop.at >= end) {
				add(
					"stop_outside_clip",
					`${path}/at`,
					`stop "${stop.key}" at ${stop.at} s is not strictly inside the clip (${start} to ${end})`,
				);
			}
			const before = props.stops[i - 1];
			if (before && stop.at <= before.at) {
				add(
					"stops_out_of_order",
					`${path}/at`,
					`stop "${stop.key}" at ${stop.at} s does not come after stop "${before.key}" at ${before.at} s`,
				);
			} else if (before && stop.at - before.at < STOPS_GAP_MIN) {
				add(
					"stops_too_close",
					`${path}/at`,
					`stop "${stop.key}" is ${stop.at - before.at} s after stop "${before.key}"; stops are at least ${STOPS_GAP_MIN} s apart`,
				);
			}
		});
		// Gaps from the start to the first stop, between stops, and from the
		// last stop to the end; only when the stops are in order.
		const ats = props.stops.map((s) => s.at);
		const ordered = ats.every((a, i) => i === 0 || a > (ats[i - 1] as number));
		if (ordered && end > start) {
			const marks = [start, ...ats, end];
			for (let i = 1; i < marks.length; i++) {
				const gap = (marks[i] as number) - (marks[i - 1] as number);
				if (gap > STOPS_GAP_MAX) {
					const where =
						i === 1
							? "from the start to the first stop"
							: i === marks.length - 1
								? "from the last stop to the end"
								: `between stops ${i - 1} and ${i}`;
					add(
						"stop_gap_too_long",
						i === marks.length - 1
							? `${at}/clip/end`
							: `${at}/stops/${i - 1}/at`,
						`${gap} s pass with no stop ${where}; at most ${STOPS_GAP_MAX} s`,
					);
				}
			}
		}
	} else {
		props.items.forEach((item, i) => {
			const path = `${at}/items/${i}`;
			keys.push({ key: item.key, path: `${path}/key` });
			clip(`${path}/clip`, item.clip, CLIP_SECONDS_MAX);
		});
		if (props.mode === "per-clip") {
			props.items.forEach((item, i) => {
				item.checks.forEach((check, j) => {
					const path = `${at}/items/${i}/checks/${j}`;
					keys.push({ key: check.key, path: `${path}/key` });
					problems.push(...checkRules(path, `${key}#${check.key}`, check));
				});
			});
		}
	}

	const seen = new Set<string>();
	for (const k of keys) {
		if (seen.has(k.key))
			add(
				"duplicate_key",
				k.path,
				`the key "${k.key}" is used twice in "${key}" (items, stops and checks share one set of keys)`,
			);
		seen.add(k.key);
	}
	if (seconds > PLAYLIST_SECONDS_MAX) {
		add(
			"playlist_too_long",
			at,
			`"${key}" holds ${seconds} s of video; a playlist holds at most ${PLAYLIST_SECONDS_MAX}`,
		);
	}
	return problems;
}

/** The rules of a Reading block at `at`: its checks' keys and each check's rules. */
export function readingRules(
	at: string,
	key: string,
	props: ReadingProps,
): PageProblem[] {
	const problems: PageProblem[] = [];
	const seen = new Set<string>();
	props.checks.forEach((check, i) => {
		const path = `${at}/checks/${i}`;
		if (seen.has(check.key))
			problems.push(
				problem(
					"duplicate_key",
					`${path}/key`,
					`two checks of "${key}" have the key "${check.key}"`,
				),
			);
		seen.add(check.key);
		problems.push(...checkRules(path, `${key}#${check.key}`, check));
	});
	return problems;
}

export type PlaylistState = {
	/** Item keys (per-clip, plain) or stop keys (stops) that are done. */
	done: string[];
	/** The first one not done, in list order; null when all are done. */
	current: string | null;
	/** per-clip only: the items after `current`. */
	locked: string[];
	/** per-clip: right answers per item; stops: under the key "clip". */
	right: Record<string, { right: number; of: number }>;
};

/** What `playlistState` reads of an item's or a check's latest attempt. */
export type PartResult = { correct: boolean | null; watched?: boolean };

/**
 * What is done in a playlist, from `latest(item)`, the newest attempt of a
 * stop, a check or a plain item by its key. A stop is done when its check
 * has any attempt, right or wrong; a per-clip item when every one of its
 * checks has one (the next item unlocks then); a plain item when its latest
 * attempt says `watched: true`.
 */
export function playlistState(
	props: PlaylistProps,
	latest: (item: string) => PartResult | undefined,
): PlaylistState {
	const right: PlaylistState["right"] = {};
	const tally = (keys: string[]) => ({
		right: keys.filter((k) => latest(k)?.correct === true).length,
		of: keys.length,
	});
	let order: string[];
	let done: string[];
	if (props.mode === "stops") {
		order = props.stops.map((s) => s.key);
		done = order.filter((k) => latest(k) !== undefined);
		right[STOPS_CLIP] = tally(order);
	} else if (props.mode === "per-clip") {
		order = props.items.map((i) => i.key);
		done = props.items
			.filter((item) => item.checks.every((c) => latest(c.key) !== undefined))
			.map((item) => item.key);
		for (const item of props.items)
			right[item.key] = tally(item.checks.map((c) => c.key));
	} else {
		order = props.items.map((i) => i.key);
		done = order.filter((k) => latest(k)?.watched === true);
	}
	const current = order.find((k) => !done.includes(k)) ?? null;
	const locked =
		props.mode === "per-clip" && current !== null
			? order.slice(order.indexOf(current) + 1)
			: [];
	return { done, current, locked, right };
}
