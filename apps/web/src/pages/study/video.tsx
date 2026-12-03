// The FOSDEM player (ST4, L33, L36): one talk file in a plain <video>, kept
// to a clip's span. FOSDEM publishes no poster, so an idle frame drawn here
// covers the video until it plays; the attribution line sits under every
// player. Subtitles come from our API (`study.transcript`) as a `blob:`
// track, because FOSDEM sends no CORS header on its files. Nothing loads
// until play (`preload="none"`), and unmounting stops the download.

import type { PlaylistClip } from "@exporter/blocks";
import type {
	ClipVideo,
	StudyTranscriptInput,
	StudyTranscriptOutput,
} from "@exporter/contract";
import {
	createContext,
	type Ref,
	useContext,
	useEffect,
	useImperativeHandle,
	useRef,
	useState,
} from "react";
import { client } from "../../client.ts";
import { ExternalLink } from "../../components/ui.tsx";
import { clock } from "./session.ts";

/** The webm first (AV1, smaller), then the mp4 (H.264): the codec strings read from the real files (V6). */
export const WEBM_TYPE = 'video/webm; codecs="av01.0.08M.08, opus"';
export const MP4_TYPE = 'video/mp4; codecs="avc1.640028"';
export const LICENCE_URL = "https://creativecommons.org/licenses/by/2.0/be/";
/** Whether subtitles are on, remembered across clips ("on" or "off"). */
export const SUBTITLES_KEY = "exporter.study.subtitles";
/** How close to the end a time counts as the end (timeupdate comes every 15 to 250 ms). */
const END_SLACK = 0.25;

/** The span of a talk a player keeps to. */
export type ClipSpan = Pick<
	PlaylistClip,
	"title" | "room" | "speakers" | "start" | "end"
>;

/** What the playlist views drive: play from the span, pause, read and set the time. */
export type VideoController = {
	/** Plays, from the start when it has not played or has ended; false when the browser refuses. */
	play: () => Promise<boolean>;
	pause: () => void;
	currentTime: () => number;
	seek: (seconds: number) => void;
	paused: () => boolean;
};

export type Transcript = (
	input: StudyTranscriptInput,
) => Promise<StudyTranscriptOutput>;

/** Where the subtitles come from: our API, or a test's stand-in. */
export const TranscriptContext = createContext<Transcript>((input) =>
	client.study.transcript(input),
);

/** hh:mm:ss.mmm, as WebVTT writes a cue time. */
function stamp(seconds: number): string {
	const ms = Math.max(0, Math.round(seconds * 1000));
	const h = Math.floor(ms / 3_600_000);
	const m = Math.floor((ms % 3_600_000) / 60_000);
	const s = Math.floor((ms % 60_000) / 1000);
	const pad = (n: number, w = 2) => String(n).padStart(w, "0");
	return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms % 1000, 3)}`;
}

/**
 * The cues `study.transcript` returned, written back as a WebVTT file. A
 * cue's text is one line (a blank line would end the cue) with `&`, `<` and
 * `>` escaped, so no `-->` from the text can read as a timing.
 */
export function toVtt(cues: StudyTranscriptOutput["cues"]): string {
	const escapeText = (text: string) =>
		text
			.replace(/\s+/g, " ")
			.trim()
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;");
	const body = cues
		.map((c) => `${stamp(c.start)} --> ${stamp(c.end)}\n${escapeText(c.text)}`)
		.join("\n\n");
	return `WEBVTT\n\n${body}\n`;
}

function loadSubtitles(): boolean {
	try {
		return localStorage.getItem(SUBTITLES_KEY) === "on";
	} catch {
		return false;
	}
}

function saveSubtitles(on: boolean): void {
	try {
		localStorage.setItem(SUBTITLES_KEY, on ? "on" : "off");
	} catch {
		// A blocked storage forgets the choice, nothing else.
	}
}

/** "8:10 → 14:30 · 6:20". */
export function spanLine(start: number, end: number): string {
	return `${clock(start)} → ${clock(end)} · ${clock(end - start)}`;
}

/** "FOSDEM 2025 · Israel Blancas, Jose Gomez-Selles · CC BY 2.0 BE", each part linked. */
export function Attribution({
	video,
	speakers,
}: {
	video: ClipVideo;
	speakers: string;
}) {
	return (
		<p className="st-attrib">
			<ExternalLink className="st-attrib-link" href={video.talkUrl}>
				FOSDEM {video.year}
			</ExternalLink>
			<span aria-hidden="true"> · </span>
			<span>{speakers}</span>
			<span aria-hidden="true"> · </span>
			<ExternalLink className="st-attrib-link st-nowrap" href={LICENCE_URL}>
				CC BY 2.0 BE
			</ExternalLink>
		</p>
	);
}

type Props = {
	video: ClipVideo | null;
	clip: ClipSpan;
	controller?: Ref<VideoController>;
	/**
	 * Every time update, with the current second, before the end is checked.
	 * Returning true says the caller holds the video there (a stop opened),
	 * so the clip is not treated as ended.
	 */
	onTime?: (seconds: number) => boolean | undefined;
	/** The span's end was reached and the video paused there. */
	onEnded?: () => void;
	/** Play as soon as it mounts ("Play all"); `onRefused` when the browser says no. */
	autoStart?: boolean;
	onRefused?: () => void;
};

/** A FOSDEM clip: the frame (idle, playing, ended or failed) and its attribution line. */
export function FosdemVideo(props: Props) {
	if (props.video === null) {
		return (
			<div className="st-video">
				<div className="st-frame st-vframe">
					<div className="st-vframe-over failed">
						<div className="st-vframe-mid">
							<p className="st-vframe-note">
								This clip's video is not a FOSDEM talk.
							</p>
						</div>
					</div>
				</div>
			</div>
		);
	}
	return <Player {...props} video={props.video} />;
}

type Phase = "idle" | "playing" | "ended" | "failed";

function Player({
	video,
	clip,
	controller,
	onTime,
	onEnded,
	autoStart,
	onRefused,
}: Props & { video: ClipVideo }) {
	const element = useRef<HTMLVideoElement>(null);
	const firstSource = useRef<HTMLSourceElement>(null);
	const lastSource = useRef<HTMLSourceElement>(null);
	const trackElement = useRef<HTMLTrackElement>(null);
	const [phase, setPhase] = useState<Phase>("idle");
	const [subtitles, setSubtitles] = useState(loadSubtitles);
	const [track, setTrack] = useState<string | null>(null);
	const [trackState, setTrackState] = useState<"idle" | "loading" | "failed">(
		"idle",
	);
	const transcript = useContext(TranscriptContext);
	const started = useRef(false);
	const ended = useRef(false);
	/** False once unmounted: a subtitle answer that comes later makes no blob. */
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	const listeners = useRef({ onTime, onEnded });
	listeners.current = { onTime, onEnded };
	const { start, end } = clip;
	const fragment = `#t=${start},${end}`;

	async function play(): Promise<boolean> {
		const v = element.current;
		if (v === null || phase === "failed") return false;
		// Already playing (a second call, as StrictMode's effects make): nothing to do.
		if (started.current && !v.paused) return true;
		const t = v.currentTime;
		if (!started.current || t < start - 1 || t >= end - END_SLACK)
			v.currentTime = start;
		started.current = true;
		ended.current = false;
		try {
			await v.play();
			return true;
		} catch {
			return false;
		}
	}

	useImperativeHandle(controller, () => ({
		play,
		pause: () => element.current?.pause(),
		currentTime: () => element.current?.currentTime ?? start,
		seek: (seconds) => {
			if (element.current) element.current.currentTime = seconds;
		},
		paused: () => element.current?.paused ?? true,
	}));

	async function loadTrack() {
		if (track !== null || trackState !== "idle") return;
		setTrackState("loading");
		try {
			const answer = await transcript({
				url: video.vtt,
				from: Math.max(0, start - 5),
				to: Math.min(86_400, end + 5),
			});
			if (!mounted.current) return;
			const blob = new Blob([toVtt(answer.cues)], { type: "text/vtt" });
			setTrack(URL.createObjectURL(blob));
			setTrackState("idle");
		} catch {
			// No subtitles: the CC button goes; playback is unaffected.
			setTrackState("failed");
		}
	}

	function toggleSubtitles() {
		const next = !subtitles;
		setSubtitles(next);
		saveSubtitles(next);
		if (next) void loadTrack();
	}

	// The track shows only while subtitles are on.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the track element mounts once `track` is set
	useEffect(() => {
		const text = trackElement.current?.track;
		if (text) text.mode = subtitles ? "showing" : "disabled";
	}, [subtitles, track]);

	// The blob is ours to free.
	useEffect(
		() => () => {
			if (track !== null) URL.revokeObjectURL(track);
		},
		[track],
	);

	// The last source failing (neither file plays here) is the video failing.
	useEffect(() => {
		const source = lastSource.current;
		const fail = () => setPhase("failed");
		source?.addEventListener("error", fail);
		return () => source?.removeEventListener("error", fail);
	}, []);

	// The sources are set here and removed on unmount, which stops the
	// download (the element reloads empty). Setting them in the effect, not
	// in the markup, keeps them under StrictMode, which runs this cleanup once
	// on mount and then the setup again. "Play all" plays once they are set; a
	// play cut short by the cleanup is not a refusal.
	// biome-ignore lint/correctness/useExhaustiveDependencies: per file, with the span's fragment
	useEffect(() => {
		const v = element.current;
		const webm = firstSource.current;
		const mp4 = lastSource.current;
		if (v === null || webm === null || mp4 === null) return;
		webm.setAttribute("src", `${video.webm}${fragment}`);
		mp4.setAttribute("src", `${video.mp4}${fragment}`);
		v.load();
		let live = true;
		if (autoStart)
			void play().then((ok) => {
				if (!ok && live) onRefused?.();
			});
		return () => {
			live = false;
			v.pause();
			webm.removeAttribute("src");
			mp4.removeAttribute("src");
			v.load();
		};
	}, [video.webm, video.mp4, fragment]);

	function onPlay() {
		const v = element.current;
		if (v === null) return;
		// Played from the browser's own controls: keep to the span.
		const t = v.currentTime;
		if (t < start - 1 || t >= end - END_SLACK) v.currentTime = start;
		started.current = true;
		ended.current = false;
		setPhase("playing");
		if (subtitles) void loadTrack();
	}

	function onTimeUpdate() {
		const v = element.current;
		if (v === null) return;
		const t = v.currentTime;
		if (started.current && t < start - 1) {
			v.currentTime = start;
			return;
		}
		// A stop before t is opened first; the clip ends only when none is.
		if (listeners.current.onTime?.(t) === true) return;
		if (t >= end - END_SLACK && !ended.current) {
			ended.current = true;
			v.pause();
			v.currentTime = end;
			setPhase("ended");
			listeners.current.onEnded?.();
		}
	}

	// A seek outside [start - 1, end] goes back to the nearer edge. The new
	// time is inside, so the seeking event it fires changes nothing.
	function onSeeking() {
		const v = element.current;
		if (v === null || !started.current) return;
		const t = v.currentTime;
		if (t < start - 1) v.currentTime = start;
		else if (t > end) v.currentTime = end;
	}

	const where = `FOSDEM ${video.year} · ${clip.room}`;
	return (
		<div className="st-video">
			<div className={`st-frame st-vframe ${phase}`}>
				{/* biome-ignore lint/a11y/useMediaCaption: subtitles are machine-made and off by default; the CC button adds them as a track */}
				<video
					ref={element}
					preload="none"
					controls
					playsInline
					onPlay={onPlay}
					onTimeUpdate={onTimeUpdate}
					onSeeking={onSeeking}
					onError={() => setPhase("failed")}
				>
					{/* The src of each is set by the effect above. */}
					<source ref={firstSource} type={WEBM_TYPE} />
					<source ref={lastSource} type={MP4_TYPE} />
					{track !== null && (
						<track
							ref={trackElement}
							kind="subtitles"
							srcLang="en"
							label="English (machine-made)"
							src={track}
							default={subtitles}
						/>
					)}
				</video>
				{phase !== "playing" && (
					<div className={`st-vframe-over ${phase}`}>
						<span className="st-vframe-top">{where}</span>
						<div className="st-vframe-mid">
							{phase === "failed" ? (
								<>
									<p className="st-vframe-note" role="alert">
										This video cannot load here.
									</p>
									<ExternalLink className="st-vframe-link" href={video.talkUrl}>
										Watch on the FOSDEM page
									</ExternalLink>
								</>
							) : (
								<>
									<button
										type="button"
										className="st-vplay"
										aria-label={
											phase === "ended"
												? `Replay from ${clock(start)}`
												: `Play the clip from ${clock(start)}`
										}
										onClick={() => void play()}
									/>
									<p className="st-vframe-title">
										{phase === "ended"
											? `Clip ended · Replay from ${clock(start)}`
											: clip.title}
									</p>
								</>
							)}
						</div>
						<div className="st-vframe-foot">
							<span className="st-num st-vframe-span">
								{spanLine(start, end)}
							</span>
							<span className="st-vframe-who">{clip.speakers}</span>
						</div>
					</div>
				)}
				{phase !== "failed" && trackState !== "failed" && (
					<button
						type="button"
						className="st-cc"
						aria-pressed={subtitles}
						title="Subtitles: English, machine-made"
						onClick={toggleSubtitles}
					>
						CC
						{subtitles && <span className="st-cc-note"> machine-made</span>}
					</button>
				)}
			</div>
			<Attribution video={video} speakers={clip.speakers} />
		</div>
	);
}
