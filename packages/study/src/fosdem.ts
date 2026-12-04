// FOSDEM talks as video for clips and playlists (L29, L33). A clip's source
// is a talk page; the app derives the video and subtitle addresses from it
// and the clip's room, so they are always FOSDEM's and the agent cannot
// point a player at another host. See section 1 of
// docs/designs/study-st4-video.md.

/** FOSDEM publishes subtitles beside its videos from this year on. */
export const FOSDEM_SUBTITLES_FROM = 2025;
/** Where a talk's page lives once its edition is archived. */
export const FOSDEM_ARCHIVE_HOST = "archive.fosdem.org";
/** Where its video, mp4 and subtitle files are (it redirects the videos to mirrors). */
export const FOSDEM_VIDEO_HOST = "video.fosdem.org";

const YEAR = /^20\d\d$/;
/**
 * An event slug: "fosdem-2025-4146-discovering-...", and from 2026 on a
 * code and words such as "DTGNQS-k8s-checkpoint-restore-wg" or
 * "ABTDUF-the_perfect_open_source_toolkit" (upper case and underscores, V2
 * and V7).
 */
const SLUG = /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/;
const ROOM = /^[a-z0-9]{2,24}$/;
const MEDIA = /^(.+)\.(av1\.webm|mp4|vtt)$/;

export type FosdemTalk = { year: number; slug: string };
export type FosdemMedia = { webm: string; mp4: string; vtt: string };
/** What a player needs: the files, and the talk page for the attribution. */
export type ClipVideo = FosdemMedia & { year: number; talkUrl: string };

const slugOk = (slug: string) =>
	slug.length >= 1 && slug.length <= 200 && SLUG.test(slug);

function parse(input: string): URL | null {
	try {
		return new URL(input);
	} catch {
		return null;
	}
}

/**
 * The year and slug of a talk page in its stored form,
 * `https://archive.fosdem.org/<year>/schedule/event/<slug>` (no trailing
 * slash, query or fragment), or null for anything else.
 */
export function fosdemTalk(url: string): FosdemTalk | null {
	const u = parse(url);
	if (u?.protocol !== "https:" || u.host !== FOSDEM_ARCHIVE_HOST) return null;
	if (u.search || u.hash || u.username || u.password) return null;
	const parts = u.pathname.split("/");
	const [empty, year, schedule, event, slug, ...rest] = parts;
	if (
		empty !== "" ||
		rest.length > 0 ||
		schedule !== "schedule" ||
		event !== "event" ||
		!year ||
		!YEAR.test(year) ||
		!slug ||
		!slugOk(slug)
	)
		return null;
	return { year: Number(year), slug };
}

/** The talk page of a talk, in its stored form. */
export function fosdemTalkUrl(talk: FosdemTalk): string {
	return `https://${FOSDEM_ARCHIVE_HOST}/${talk.year}/schedule/event/${talk.slug}`;
}

/**
 * Whether a URL points at a FOSDEM event page on `fosdem.org` or
 * `archive.fosdem.org`, well formed or not: `putSources` canonicalizes the
 * first and refuses one that does not parse.
 */
export function isFosdemEventUrl(url: URL): boolean {
	const host = url.hostname
		.toLowerCase()
		.replace(/\.+$/, "")
		.replace(/^www\./, "");
	return (
		(host === "fosdem.org" || host === FOSDEM_ARCHIVE_HOST) &&
		/^\/[^/]+\/schedule\/event(?:\/|$)/.test(url.pathname)
	);
}

/**
 * A FOSDEM event URL in its stored form: the archive host, https, no trailing
 * slash. Null when it is not a talk page that parses.
 */
export function canonicalFosdemUrl(url: URL): string | null {
	const path = url.pathname.replace(/\/+$/, "");
	if (url.search || url.port || url.username || url.password) return null;
	const stored = `https://${FOSDEM_ARCHIVE_HOST}${path}`;
	return fosdemTalk(stored) ? stored : null;
}

/** The three files of a talk recorded in `room`. */
export function fosdemMedia(talk: FosdemTalk, room: string): FosdemMedia {
	const base = `https://${FOSDEM_VIDEO_HOST}/${talk.year}/${room}/${talk.slug}`;
	return { webm: `${base}.av1.webm`, mp4: `${base}.mp4`, vtt: `${base}.vtt` };
}

/**
 * A clip's video from its source URL and room; null when the source is not
 * a talk page or the room does not match the pattern (a stored page that no
 * longer parses).
 */
export function clipVideo(
	sourceUrl: string | undefined,
	room: string,
): ClipVideo | null {
	const talk = sourceUrl ? fosdemTalk(sourceUrl) : null;
	if (!talk || !ROOM.test(room)) return null;
	return {
		year: talk.year,
		talkUrl: fosdemTalkUrl(talk),
		...fosdemMedia(talk, room),
	};
}

/**
 * A talk's file address on `video.fosdem.org`, as copied from a talk page
 * (`/<year>/<room>/<slug>.av1.webm`, `.mp4` or `.vtt`), parsed; null for
 * anything else. `study.transcript` takes it.
 */
export function fosdemMediaUrl(
	input: string,
): (FosdemTalk & { room: string }) | null {
	const u = parse(input);
	if (u?.protocol !== "https:" || u.host !== FOSDEM_VIDEO_HOST) return null;
	if (u.search || u.hash || u.username || u.password) return null;
	const [empty, year, room, file, ...rest] = u.pathname.split("/");
	const media = file ? MEDIA.exec(file) : null;
	const slug = media?.[1];
	if (
		empty !== "" ||
		rest.length > 0 ||
		!year ||
		!YEAR.test(year) ||
		!room ||
		!ROOM.test(room) ||
		!slug ||
		!slugOk(slug)
	)
		return null;
	return { year: Number(year), room, slug };
}
