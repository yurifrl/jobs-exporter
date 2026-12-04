// Subtitles as data: a WebVTT file parsed into cues, and a time window of
// them cut to a size an AI can read. Pure; the fetching is in `sources`.

export type Cue = { start: number; end: number; text: string }; // seconds

export const TRANSCRIPT_CUES_MAX = 1500;
export const TRANSCRIPT_CHARS_MAX = 60_000;

const TIME = String.raw`(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})`;
const TIMING = new RegExp(`^${TIME}\\s+-->\\s+${TIME}(?:\\s|$)`);

const round = (x: number) => Math.round(x * 10) / 10;

function seconds(h: string | undefined, m: string, s: string, ms: string) {
	return Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;
}

function cleanText(lines: string[]): string {
	return lines
		.join(" ")
		.replace(/<[^>]*>/g, "")
		.replace(/&nbsp;/g, " ")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&")
		.replace(/\s+/g, " ")
		.trim();
}

/** The cues of a WebVTT file, or null when it is not WebVTT or has no valid cue. */
export function parseVtt(text: string): Cue[] | null {
	const lines = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
	const first = lines[0] ?? "";
	if (!/^WEBVTT(?:[ \t]|$)/.test(first)) return null;
	const blocks: string[][] = [];
	let block: string[] = [];
	for (const line of lines.slice(1)) {
		if (line.trim() === "") {
			if (block.length > 0) blocks.push(block);
			block = [];
		} else block.push(line);
	}
	if (block.length > 0) blocks.push(block);

	const found: Cue[] = [];
	for (const lines of blocks) {
		const head = lines[0] ?? "";
		if (/^(NOTE|STYLE|REGION)(?:[ \t]|$)/.test(head)) continue;
		const at = TIMING.test(head) ? 0 : 1;
		const match = TIMING.exec(lines[at] ?? "");
		if (match === null) continue;
		const start = seconds(
			match[1],
			match[2] ?? "0",
			match[3] ?? "0",
			match[4] ?? "0",
		);
		const end = seconds(
			match[5],
			match[6] ?? "0",
			match[7] ?? "0",
			match[8] ?? "0",
		);
		if (!(end > start)) continue;
		const body = cleanText(lines.slice(at + 1));
		if (body === "") continue;
		found.push({ start, end, text: body });
	}
	// Array.prototype.sort is stable.
	found.sort((a, b) => a.start - b.start);
	const merged: Cue[] = [];
	for (const cue of found) {
		const last = merged[merged.length - 1];
		if (last !== undefined && last.text === cue.text) {
			last.end = Math.max(last.end, cue.end);
		} else merged.push({ ...cue });
	}
	if (merged.length === 0) return null;
	return merged.map((c) => ({
		start: round(c.start),
		end: round(c.end),
		text: c.text,
	}));
}

/** Ends a cue cut to fit the character cap. */
export const TRANSCRIPT_CUT_MARK = " [cut]";

/**
 * The cues that start in [from, to), in order, stopped before a cue that
 * would pass the caps. A cue belongs to the window it starts in, so a cue
 * still running at `from` came back in the window before, and paging from
 * `nextFrom` returns every cue exactly once.
 *
 * When stopped early, `nextFrom` is the whole second the first cue left out
 * starts in (`from` is whole seconds), and the cues kept from that second on
 * are left for the next call. When every cue kept starts in that same second
 * as `from`, the call still moves on: `nextFrom` is the second after, a
 * single cue longer than the character cap comes back cut to it with
 * TRANSCRIPT_CUT_MARK, and the rest of that one second is left out (only
 * when one second holds more than the caps). `nextFrom` is null when the
 * next second is not before `to`.
 */
export function windowCues(
	cues: readonly Cue[],
	from: number,
	to: number,
	caps: { cues: number; chars: number } = {
		cues: TRANSCRIPT_CUES_MAX,
		chars: TRANSCRIPT_CHARS_MAX,
	},
): { cues: Cue[]; truncated: boolean; nextFrom: number | null } {
	const kept: Cue[] = [];
	let chars = 0;
	const stop = (keep: Cue[], next: number) => ({
		cues: keep,
		truncated: true,
		nextFrom: next < to ? next : null,
	});
	for (const cue of cues) {
		if (!(cue.start >= from && cue.start < to)) continue;
		if (kept.length < caps.cues && chars + cue.text.length <= caps.chars) {
			kept.push(cue);
			chars += cue.text.length;
			continue;
		}
		const second = Math.floor(cue.start);
		if (kept.length === 0) {
			const room = Math.max(0, caps.chars - TRANSCRIPT_CUT_MARK.length);
			const cut = {
				...cue,
				text: cue.text.slice(0, room) + TRANSCRIPT_CUT_MARK,
			};
			return stop([cut], second + 1);
		}
		const before = kept.filter((c) => c.start < second);
		return before.length > 0 ? stop(before, second) : stop(kept, second + 1);
	}
	return { cues: kept, truncated: false, nextFrom: null };
}
