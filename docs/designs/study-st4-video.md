# Study section, ST4 addendum: video from FOSDEM, InfoQ as reading

Status: design addendum, written 2026-12-03. It revises the video and playlist parts of `docs/designs/study-st4.md` after the user's decisions L29 and L30 (plan `.agents/plans/2026-12-02_study-section.md`, "Amendments from the first run and the video investigation"). Built on the `study-st4` branch, server and web (slices A to E; see "Built differently"); not merged. It builds on the `study-st4` branch as it stands: drills, diagrams and datasets are built, migration `0032_study_st4.sql` exists, and playlists are not built ("Built differently" 1 to 3). Anything that is not a plan decision is marked **proposed**. New amendments are numbered **L33 to L37**, after the plan's L32. They are all proposed.

What it replaces in `study-st4.md`:

| `study-st4.md` | Now |
|---|---|
| Problem 1 and its "proposed amendment L29" (a `plain` playlist may hold a clip with no transcript) | **Withdrawn.** This document calls it "ST4-P1" so it does not clash with the plan's L29. Every FOSDEM talk a clip may use has subtitles (section 1, `clip_no_subtitles`), so no mode needs the exception |
| Problem 2 (`stops` up to 900 s, at most 360 s without a stop) | Kept (L36) |
| Problem 5 (`item` on `study_attempts`) | Already built in 0032; no further migration |
| Problem 8 (the YouTube IFrame API script) and open question 3 | **Dropped.** The browser plays FOSDEM's files in a plain `<video>`, with no third-party script |
| Section 1 "Transcripts: what each mode needs" and "Other video hosts" | Replaced by sections 1 and 4 below |
| `clip_not_youtube`, `videoOf`, `youtube.ts`, `VideoFrame`, section 6 "Driving the video for `stops`" | Replaced by `clip_not_fosdem`, `fosdem.ts`, `video.tsx`, and section 4 below |
| Section 7 "The skill" (playlist parts), and the hard limit about YouTube cookies | Replaced by sections 3, 5 and 6 below |
| Open questions 1 and 3 | Withdrawn. Question 2 is carried over as question 4 below |

The decisions left unchanged are those of ST2, ST3 and ST4 that this document does not mention: the gates with one refusal, `PAGE_REFUSALS`, L10 and L11, the `why` grammar and L22, the caps of L24, L23, the snapshot session builder, idempotent attempts, and AI answers not being recorded.

## Facts to re-verify with one real fetch each (before slice B)

The research results are taken as given, except these points, which the implementer checks once and records under "Built differently":

| # | Check | Why it matters |
|---|---|---|
| V1 | On one 2025 talk page (`https://archive.fosdem.org/2025/schedule/event/<slug>/`): the `.av1.webm`, `.mp4` and `.vtt` links. Also the exact room segment of the video path (the track page shows the room as "UD2.120 (Chavanne)"; the path is expected to be `ud2120`), and whether the file name equals the event slug | `room` pattern; deriving the media from `{ year, room, slug }` |
| V2 | Event slugs look like `fosdem-2025-4146-discovering-the-magic-behind-opentelemetry-instrumentation`. One seen was about 130 characters long | Slug pattern and the 200-character cap |
| V3 | Whether `video.fosdem.org` answers a GET or HEAD directly or **redirects to a mirror**. If it redirects, list the mirror hosts | `fosdemFetch` never follows a redirect. The browser follows one, but then CORS and range requests happen at the mirror |
| V4 | Headers on a `.vtt`: `Content-Type`, `Access-Control-Allow-Origin`, size. Headers on a `.av1.webm` and an `.mp4`: `Accept-Ranges: bytes`, a `206` for a `Range` request, `Content-Length` | Range seeking, the `<track>` route, caps |
| V5 | The VTT as Whisper "tiny" writes it: cue form, `X-TIMESTAMP-MAP`, overlapping or repeated cues | `parseVtt` |
| V6 | The webm's AV1 codec string and the mp4's codec (`MediaSource.isTypeSupported` in the browser, or `ffprobe` on the first megabyte) | The `type` attribute of each `<source>`, so that a browser without AV1 skips the webm |
| V7 | One 2026 talk: does it have a `.vtt`? (FOSDEM's experiment may stop) | Whether `clip_no_subtitles` stays a year floor or is a per-talk fact found by the skill |
| V8 | `robots.txt` of `archive.fosdem.org` and `video.fosdem.org` | Politeness rule |
| V9 | `pages.read` on one InfoQ talk page returns the transcript in its markdown, with its topic headings (not behind a script or a login) | The reading route |

Checked while writing this (two requests): `https://archive.fosdem.org/2025/schedule/tracks/` lists the track slugs used in section 3. A track page (`/2025/schedule/track/monitoring/`) lists each event's slug, speakers and room, and **no video links**: those are on the talk page.

## 1. The `Clip` block, revised (L33, proposed)

### What it stores

YouTube leaves the catalog. A clip is a span of one FOSDEM talk from 2025 or later.

```ts
// packages/blocks/src/page.ts
/** The room segment of a FOSDEM video address, "ud2120" (to verify, V1). */
export const fosdemRoom = z.string().min(2).max(24).regex(/^[a-z0-9]+$/);
export const clipBody = {
  title: line(120),        // what the span shows, the user-facing
  source: id,              // a study source whose url is a FOSDEM talk page (2025 or later)
  room: fosdemRoom,        // copied from study.transcript's answer, never guessed
  speakers: line(160),     // as the talk page names them: "Israel Blancas, Jose Gomez-Selles"
  start: second,
  end: second,
  takeaway: line(240),
};
export const clipProps = z.strictObject({ ...common, ...clipBody });   // the Clip block
export const playlistClip = z.strictObject(clipBody);                  // a playlist's clip
```

The block holds **no media addresses, attribution text or licence.** The app derives them, so they are always true and the agent cannot point a player at another host:

| Derived | From | By |
|---|---|---|
| `year`, `slug` | the source URL | `fosdemTalk(url)` in `packages/study/src/fosdem.ts` (new) |
| `webm` `https://video.fosdem.org/<year>/<room>/<slug>.av1.webm`, `mp4` the same with `.mp4`, `vtt` the same with `.vtt` | `year`, `slug`, `room` | `fosdemMedia(talk, room)` |
| `talkUrl` | the source URL, in its stored form | — |
| Attribution `FOSDEM <year> · <speakers> · CC BY 2.0 BE`, linked to `talkUrl`; the licence linked to `https://creativecommons.org/licenses/by/2.0/be/` | `year`, `speakers`, a constant | the web, from `ClipVideo` |

`study.getPage` replaces `videoIds` with `videos: Record<attemptKey, ClipVideo | null>`. The key is the block key for a `Clip`, `"<block>#clip"` for a `stops` playlist, and `"<block>#<item>"` for playlist items. `ClipVideo = { year, talkUrl, webm, mp4, vtt }`. The session's `clip` item replaces `videoId` with `video: ClipVideo | null`. The page never parses an address.

### `study_sources` for a FOSDEM talk

No new column, so no migration:

| Column | Value |
|---|---|
| `url` | `https://archive.fosdem.org/<year>/schedule/event/<slug>`. `normalizeUrl` already drops the trailing `/`. `putSources` **canonicalizes** `https://fosdem.org/<year>/schedule/event/<slug>/` to the archive host (proposed), so one talk is one row |
| `title` | the talk's title, as the talk page gives it |
| `tier` | `curated`, always (L35 below) |
| `read_at` | when the skill last read its subtitles |

The year and the slug are structured fields in effect: `fosdemTalk` parses them, and `putSources` refuses a FOSDEM event URL that does not parse (`invalid_url`). The room is not on the source, because the talk page is the citation and its address has no room. It sits on each clip, copied from `study.transcript`. Several clips of one talk repeat it, which is harmless.

`fosdemTalk(url)` accepts only `https://archive.fosdem.org/<year>/schedule/event/<slug>` with `year` `20\d\d` and `slug` matching `^[a-z0-9]+(?:[-_][a-z0-9]+)*$`, 1 to 200 characters (V2). Underscores occur in older years.

### Gates

Structure (`checkPage`, in `blocks`):

| Code | When |
|---|---|
| `invalid_block` | a missing or malformed `room` or `speakers` (schema) |
| `clip_bad_range`, `clip_too_long` | unchanged: `end > start`, at most 360 s (900 s for a `stops` clip, section 4) |

Data (`gatePage`, in `study`):

| Code | When | Replaces |
|---|---|---|
| `clip_not_fosdem` | the clip's source URL is not a FOSDEM talk page (`fosdemTalk` gives null) | `clip_not_youtube` |
| `clip_no_subtitles` | the talk's year is before 2025, when FOSDEM started publishing subtitles. The plan's "no transcript, no clip" (L12 kept by L29), checked mechanically as far as the app can without a fetch | — |
| `source_tier` | an anecdotal clip source. With L35 a FOSDEM talk is always `curated`, so this cannot fire for a well-formed source, but the rule stays | unchanged |

**Host allow-list.** The player's host is `video.fosdem.org` by construction, since the app builds the address. The talk page host is `archive.fosdem.org` (after canonicalizing). Neither is an input the agent can bend.

### YouTube: removed from the catalog and the player

Nothing can be written for YouTube (L29), so keeping it is dead code:

| Where | Change |
|---|---|
| `packages/study/src/sources.ts` | `youtubeVideoId` and `YOUTUBE_ID` deleted; its tests in `sources.test.ts` deleted |
| `packages/study/src/pages.ts`, `session.ts` | `youtubeVideoId` calls give way to `fosdemTalk` and `fosdemMedia`; `videoIds` becomes `videos` |
| `packages/blocks/src/rules.ts` | `clip_not_youtube` removed from `PAGE_REFUSALS`; `clip_not_fosdem` and `clip_no_subtitles` added. The example page's `kube-proxy-clip` becomes a FOSDEM clip |
| `packages/blocks/src/page.ts` | `Clip` description rewritten: "A span of a FOSDEM talk (2025 or later)…" |
| `packages/study/src/fixtures.ts`, `testsnapshot.ts` | the `VIDEO` source becomes a 2025 FOSDEM talk page; clips gain `room` and `speakers` |
| `apps/web/src/pages/study/items.tsx` | `embedUrl`, the iframe and "not a YouTube video" deleted (section 4's player instead) |
| `apps/web/src/study.test.tsx` | "a clip is a youtube-nocookie embed…" replaced by the `<video>` tests (section 7) |
| `scripts/study-seed.ts` | the seeded video source and clip become FOSDEM ones |

The deployed database had no clip and no YouTube source in use (3 pages, 19 cards, no clip), so the shape changes with no data migration. A stored page that held an old-shape clip would read as broken (ST2 "Built differently" 17), not crash.

### Does the app check that the media exist when a page is saved?

**Recommended: no HEAD in `putPage`. The skill proves the file exists through `study.transcript`, which reports it.**

- `putPage` and `patchPage` run in one transaction behind an advisory lock (ST2 "Built differently" 6). A network call there holds the lock for seconds and makes a deterministic gate depend on a third party's uptime.
- The gates are tested with literal data. A HEAD would need a fake network in every page test.
- `study.transcript`, which the skill must call anyway to cut the span, fetches `<slug>.vtt` under the given room. A wrong room or slug is a 404 there. On a cache miss it also sends one HEAD each to `.av1.webm` and `.mp4` and returns `media: { webm, mp4 }`. The skill copies `room` from that answer (section 2) and writes no clip when both media are false.
- If a file disappears later, the player shows its error state (section 4) and the user can flag the block. No silent break.

## 2. The transcript route (L34, proposed)

### Recommendation: a dedicated `study.transcript`, not `pages.read`

`pages.read` goes through Firecrawl, which turns a page into markdown. On a VTT file it would at best return a blob of text, cut at 60,000 characters with no window and no timing structure. Its host rule ("any public page") is also too wide for the AGENTS.md rule L29 asks for. A small operation with its own one-host access rule is narrower and gives the agent cues it can cut from.

| | |
|---|---|
| Operation | `study.transcript`, effect `read`, `POST /api/study/transcript` (POST because it calls out, like `pages.read`) |
| Who | every caller: the page (for subtitles, section 4), CLI, MCP, chat, agents |
| Input | `{ url, from?, to? }`. `url` is a talk's address on `video.fosdem.org` (`/<year>/<room>/<slug>.av1.webm`, `.mp4` or `.vtt`), copied from the talk page. `from` and `to` are whole seconds, `0 ≤ from < to ≤ 86,400` |
| Output | `{ talk: { year, room, slug, talkUrl }, media: { webm: boolean, mp4: boolean }, cues: { start, end, text }[], from, to, truncated, nextFrom: number \| null, total: { cues, seconds } }`. `start` and `end` are seconds rounded to 0.1. `talkUrl` is the archive address to put in `study.putSources` |
| Caps | the `.vtt` body is at most 2 MB (refused above). An answer holds at most 1,500 cues or 60,000 characters of cue text, whichever comes first. When cut, `truncated: true` and `nextFrom` is the start of the first cue left out |
| Window | only cues that overlap `[from, to)`. Left out: the whole talk. The skill reads the whole talk once (most fit) and then a window to check a span |
| Cache (proposed) | in-process, keyed by `<year>/<room>/<slug>`: the parsed cues and `media`, at most 16 talks for 30 minutes. Windowed calls and the page's subtitle calls do not refetch |

Errors (`data.reason`):

| Status | Reason | When |
|---|---|---|
| `BAD_REQUEST` | `transcript_refused` | not `https://video.fosdem.org/<year>/<room>/<slug>.<ext>` with the patterns above, or a year before 2025 |
| `NOT_FOUND` | `no_subtitles` | the `.vtt` answers 404 (wrong room or slug, or no subtitles): no clip from this talk |
| `BAD_GATEWAY` | `transcript_failed` | any other status, a redirect (V3), over 2 MB, a timeout, or a body that is not WebVTT |

Where it lives (no new package, no new import edge):

| File | What |
|---|---|
| `packages/sources/src/http.ts` | `fosdemFetch(input, init, { fetch })`: host exactly `video.fosdem.org` (`FOSDEM_HOSTS`, plus the mirrors V3 finds, if any), https only, no credentials or port. **GET only for a path ending `.vtt`, HEAD only for `.av1.webm` and `.mp4`**, so a video is never downloaded. No body, no redirect followed, User-Agent `exporter-study-reader/1`, a 30 s timeout, the body read through `readCapped` at 2 MB. `isLinkedInHost` assertion as for the other lists |
| `packages/study/src/fosdem.ts` (new) | `fosdemTalk(url)`, `fosdemMediaUrl(url)` (parses the input address), `fosdemMedia(talk, room)` |
| `packages/study/src/transcript.ts` (new) | `parseVtt(text): Cue[]` (pure) and `windowCues(cues, from, to, caps)` |
| `apps/api/src/router/study.ts` | the `transcript` handler: parse the input, `fosdemFetch` the `.vtt` and the two HEADs, parse, cache, window. Its fetch is injected for tests, as `formsHttp` is |
| `packages/contract/src/study.ts` | the operation and its schemas; `contract.test.ts` lists it |

`parseVtt` rules: the file starts with `WEBVTT`; `NOTE`, `STYLE` and `REGION` blocks are skipped. Cue timings take `hh:mm:ss.mmm` or `mm:ss.mmm`, and settings after the timing are ignored. Tags (`<c>`, `<00:01.000>`, `<v Speaker>`) are stripped, and `&amp;`, `&lt;`, `&gt;`, `&nbsp;` decoded. Whitespace is collapsed, empty cues dropped, and a cue whose text repeats the previous one is merged into it. Cues are sorted by start. A file with no valid cue is `transcript_failed`.

### What happens to yt-dlp

**Removed** in the same slice:

- `deploy/docker/yt-dlp/` (`Dockerfile`, `transcript.py`) deleted;
- the `study:transcript:build` and `study:transcript` tasks deleted from `Taskfile.yml`;
- ST3's design section C gets a line: "Removed 2026-12-03 (L29, L34)";
- the `AGENTS.md` rule replaced, and the ST3 status sentence ("`task study:transcript` (YouTube subtitles through `yt-dlp` in a container, L12)") rewritten to name `study.transcript`.

The new `AGENTS.md` rule line, replacing "YouTube subtitles for study clips (L12)":

```
- **FOSDEM subtitles for study clips (L29).** The app may fetch a FOSDEM talk's WebVTT subtitle file from `video.fosdem.org` (GET, `.vtt` only) and check that its video files exist (HEAD on `.av1.webm` and `.mp4`, never a download), through the operation `study.transcript` only (`fosdemFetch` in `packages/sources/src/http.ts`), one talk at a time, to cut a clip from its subtitles; the browser plays FOSDEM's files itself and every player shows FOSDEM's attribution (CC BY 2.0 BE). YouTube is not fetched in any way, and its bot check is never worked around. (Agreed by the user on 2026-12-03, L29; replaces the YouTube rule of L12.)
```

## 3. Finding talks (skill, proposed)

**Route.** Web search finds addresses (`site:archive.fosdem.org 2025 <topic>`), as the skill already does. Then `pages.read` reads, in this order, stopping as soon as a talk fits:

1. **A track page:** `https://archive.fosdem.org/<year>/schedule/track/<track>/`. One page lists a devroom's events with title, speakers, room and slug. It shows no video links (checked).
2. **The talk page:** `https://archive.fosdem.org/<year>/schedule/event/<slug>/`. It has the abstract, the speakers, the slides, and the `.av1.webm`, `.mp4` and `.vtt` links.
3. **`study.transcript { url: <the .vtt or .webm link from the talk page> }`**: the cues, `talkUrl`, `room` and `media`.

The per-year schedule XML is **not** used: it covers the whole conference (around a thousand events), is too big for `pages.read`'s 60,000-character cap, and the track page gives the same fields for one devroom.

**Devrooms that matter for these roles.** Track slugs are from the 2025 index (checked). **Verify per year:** names and slugs change, and devrooms come and go. There was no "Software Defined Networking" or configuration-management devroom in 2025.

| Topic area | 2025 tracks (slug) |
|---|---|
| Prometheus, OpenTelemetry, alerting, SLOs | Monitoring and Observability (`monitoring`) |
| Containers, runtimes, Kubernetes pieces | Containers (`containers`), Virtualization and Cloud Infrastructure (`virtualization`) |
| Linux internals, eBPF, networking path | Kernel (`kernel`), eBPF (`ebpf`), Network (`network`), DNS (`dns`) |
| Postgres, databases | PostgreSQL (`postgresql`), Cloud Native Databases (`databases`), MySQL (`mysql`) |
| Languages | Go (`go`), Rust (`rust`), Python (`python`) |
| Delivery, supply chain, security | Testing and Continuous Delivery (`testing`), Security (`security`), SBOM (`sbom`), Identity and Access Management (`iam`) |
| Storage | Software Defined Storage (`storage`) |
| Broad talks | Main Track Janson (`main_track_janson`), Main Track K Building (`main_track_k_building`) |

FOSDEM has much less Kubernetes, AWS and GCP material than KubeCon or re:Invent. For such topics a page often has no clip, and an InfoQ reading (section 5) or no video at all is the honest result (question 1).

**Years.** Only 2025 and later are expected to have subtitles (a 2024 talk checked had none; V7 for 2026). The skill searches the newest year first and never reads a track of an earlier year for clips.

**Politeness rule (proposed):**

- per run, at most 3 track pages and 6 talk pages from FOSDEM through `pages.read`, plus at most 6 `study.transcript` calls on distinct talks;
- one request at a time, at least 1 s apart;
- a `page_status` or `no_subtitles` answer is not retried;
- whatever V8's `robots.txt` says overrides these numbers if it is stricter.

## 4. Playlists on FOSDEM files (L36, proposed)

### Blocks

`study-st4.md` section 1 stands with these changes. The `Check` and `Clip` split into reusable parts (`checkOf`, `clipBody`) is now needed and built, so the JSON Schema test of `checkProps` it described applies. `clipBody` is the one above. Modes, limits, keys, `playlist_too_long` (2,700 s), the stop rules (`stop_outside_clip`, `stops_out_of_order`, `stops_too_close`, `stop_gap_too_long`), `playlistState` and `attemptKey` (already in `page.ts`) are unchanged.

Each playlist clip passes the data gates of a `Clip`: `source_unknown`, `source_not_on_page`, `source_tier`, `clip_not_fosdem`, `clip_no_subtitles`. Playlist checks keep `source` and `source_tier` (primary).

### Subtitles per mode (replaces "Transcripts: what each mode needs")

| Mode | Needs the subtitle text | How it is enforced |
|---|---|---|
| `stops` | yes: a stop's second is chosen where the speaker has just made the point, and the question is about what was said | `clip_no_subtitles` (2025+); the skill reads the window |
| `per-clip` | yes: the span is cut from the subtitles and the takeaway says what is said | the same |
| `plain` | yes: the span is cut from the subtitles, as for any clip | the same. **ST4-P1's no-transcript exception is withdrawn.** Every allowed talk has subtitles, so the exception would only let unchecked takeaways through |

L29's rule for questions holds in every mode: the answer to a question about what is said is checked against the subtitle window, and a technical fact also against a primary source on the page (section 6).

### Length caps (kept)

- `per-clip` and `plain` items: 360 s each.
- A `stops` clip: up to 900 s, with no more than 360 s without a stop (`stop_gap_too_long`).
- Total per playlist: 2,700 s.

### The player: `apps/web/src/pages/study/video.tsx` (new)

One component, `FosdemVideo`, used by `ClipItem`, the three playlist views and the session. It replaces the planned `youtube.ts`.

```tsx
<video preload="none" controls playsInline src-less>
  <source src={video.webm} type='video/webm; codecs="av01…"' />  {/* exact string from V6 */}
  <source src={video.mp4}  type='video/mp4; codecs="avc1…"' />
  {track && <track kind="subtitles" srcLang="en" label="English (machine-made)" src={track} />}
</video>
```

- **No `crossorigin` attribute** on `<video>`. With it, the media themselves would need CORS headers from FOSDEM (V4), which plain playback does not need.
- **Start and end.** On first play, `currentTime = start`, then `play()`. Each `<source>` URL also carries `#t=<start>,<end>`, so a browser that honours media fragments starts there. `timeupdate` (every 15 to 250 ms) enforces the end: at `t ≥ end − 0.25` it pauses, sets `currentTime = end` and shows "Clip ended · Replay from 08:10".
  - A seek outside `[start − 1, end]` is clamped back to the nearer edge (proposed: the span is the content).
- **Controller** exposed to the playlist views: `{ currentTime, play, pause, onTime(cb), onEnded(cb) }`. No third-party script.
- **`stops`.** On `timeupdate`, when `t ≥ at − 0.25` for the first undone stop:
  - pause, open that stop's question, and move focus to its heading;
  - "Continue the video" calls `play()` (a click, so it is allowed);
  - seeking forward past an undone stop pauses there and opens it;
  - the strip's head follows `currentTime`.

  Everything else in `study-st4.md`'s stop strip (dots, 44 px targets, order rule) is unchanged. The "API blocked" case is gone: `timeupdate` is always there.
- **`plain`, "Play all".** On the clip's end, the next unwatched item's sources are swapped in and `play()` is called, and the finished one is ticked. If `play()` is refused (autoplay policy, iOS Safari, to verify), the button reads "Next clip".
- **`per-clip`.** Only the current item mounts a `FosdemVideo`.

**Bandwidth and performance.** A talk's `.mp4` can be hundreds of MB.

- `preload="none"` everywhere, so nothing loads until play. The topic page may hold several players and loads none of them.
- The `.av1.webm` source comes first (smaller); the `.mp4` is the fallback for browsers without AV1 decode. A browser skips a `<source>` whose `type` it cannot play, which needs the exact codec strings (V6).
- **Seeking relies on HTTP range requests.** Verify that `video.fosdem.org` answers `Range` with `206` (V4). Verify that seeking to 08:10 in a 40-minute file starts playing within about 3 s, and that the network panel shows a few MB transferred, not the whole file, for both the webm (it needs a Cues index) and the mp4 (its `moov` box may be at the end). If one of them seeks badly, put the other first.
- Only the playing element is ever loaded. On unmount the sources are removed and `load()` called, so a session moving on stops the download.

**The idle frame (no poster).** FOSDEM publishes no poster image, so the frame draws its own, over the `<video>` in the same 16:9 box (no layout shift when it hides):

- top left: "FOSDEM 2025 · ud2120";
- centre: a 64 px play button (the 44 px rule holds);
- below it: the clip title in at most 2 lines;
- bottom: "08:10 → 14:30 · 6:20" and the speakers.

It uses the surface colour from `study.css`. It hides on the first `play` event and comes back after "Clip ended".

**Subtitles in the player.** Recommended: **always served from our API, never from FOSDEM's `.vtt` directly.**

- The page calls `study.transcript { url: video.vtt, from: start − 5, to: end + 5 }`, writes the cues back as WebVTT, and sets a `blob:` URL as the `<track>` `src`. A `blob:` URL is same-origin, so the track works whatever V4 shows about CORS, and the media need no `crossorigin`.
- The track loads only when the user turns subtitles on (`CC` in the frame's corner; the choice is kept in `localStorage`). Default off (question 2), with the label "English (machine-made)".
- If a cross-origin track turns out to be needed later, the check is that the `.vtt` response carries `Access-Control-Allow-Origin` and the `<video>` sets `crossorigin="anonymous"`. That also needs CORS on the media files, which is why this design avoids it.
- If the call fails, the CC button is hidden. Playback is unaffected.

**Attribution under every player**, `Clip` and every playlist item alike, one line:

`FOSDEM 2025 · Israel Blancas, Jose Gomez-Selles · CC BY 2.0 BE`

- "FOSDEM 2025" links to `talkUrl`;
- "CC BY 2.0 BE" links to `https://creativecommons.org/licenses/by/2.0/be/`;
- shown on the topic page and in the session, and never hidden at narrow widths (it wraps).

**When the file cannot load.**

- An `error` on the last `<source>`, or a network error: the frame shows "This video cannot load here." with "Watch on the FOSDEM page" (`talkUrl`), in the same 16:9 box. Questions stay answerable in order.
- `video: null` (a stored page whose source no longer parses): "This clip's video is not a FOSDEM talk." with the questions still answerable.

**Content Security Policy.** The app sends none today. If one is added, it needs `media-src https://video.fosdem.org blob:` (and the mirrors, if any, from V3).

Keys and touch are as in `study-st4.md`, with one change: Space plays or pauses in every mode.

## 5. The `reading` block (L30; limits L37, proposed)

### Fields

```ts
const readingCheck = checkOf({ key: itemKey }, { source: false });   // a check with no source of its own
export const readingProps = z.strictObject({
  ...common,                       // topic, why
  title: line(120),                // the talk's title on InfoQ
  source: id,                      // a study source: the InfoQ talk page
  speakers: line(160),
  event: line(80).optional(),      // "QCon London 2025"
  section: line(120).optional(),   // the transcript's topic heading the passage sits under
  passage: z.string().min(200).max(1200),   // verbatim, in the speaker's words
  note: line(160).optional(),      // one line: why this passage
  checks: z.array(readingCheck).min(1).max(3),
});
```

- **The link to watch is derived**, not stored: it is the source URL (the InfoQ page holds the video). The block draws "Watch the talk on InfoQ →".
- **Attribution line**, drawn by the app: `<speakers> · <title> · <event>, InfoQ`, linked to the source.
- **At least one check (proposed).** A reading is active, and it needs no new attempt kind: its checks record as `choice`, `numeric` or `order` with `item` = the check key, which 0032 already allows. A "read" tick would need a new `kind` and a migration.

### Limits that keep it a short quote

| Code | Rule | Where |
|---|---|---|
| `invalid_block` | a passage of 200 to 1,200 characters (about 30 s to 2 min of speech) | schema |
| `reading_source_overused` | more than 2 `Reading` blocks with the same source on one page, or more than 2,000 characters quoted from one source across the page, or more than 3,000 across all current pages | `gatePage` (reads the other pages, as `source_in_use` does) |
| `too_many_readings` | more than 3 `Reading` blocks on a page | `checkPage` |

A 40-minute talk's transcript runs to about 40,000 characters, so 3,000 is under 8%: a quote with a link back, never the talk.

### Gates

| Code | When |
|---|---|
| `reading_host` | the source URL is not on `READING_HOSTS`. To start, `https://www.infoq.com/presentations/<slug>` (`slug` `^[a-z0-9]+(-[a-z0-9]+)*$`). The list lives in `packages/study/src/sources.ts` |
| `source_unknown`, `source_not_on_page`, `source_tier` (anecdotal refused) | reused |
| `reference_fails`, `duplicate_options`, `duplicate_items`, `tolerance_too_wide` | reused on each reading check |
| `duplicate_key` | two checks with one key |

### Tier, and what a reading may back (L35, proposed)

- **Talk transcripts are `curated`, mechanically.** `putSources` refuses `primary` for FOSDEM talk pages and `infoq.com/presentations/` (`tier_not_allowed`), as it already holds forum hosts to `anecdotal`. A talk is the speaker's own words, but it is not official documentation, and FOSDEM's subtitles are machine-made (L29).
- **The cost:** a talk by a project's own engineer can no longer be `primary` on these two hosts (`sources.md` allowed it). The same claim is sourced from that project's docs or blog instead.
- **So a card or a standalone `Check` never cites a reading or a clip.** The app already requires primary for both, and `addCards` refuses non-primary.
- **A reading's checks are comprehension checks about the passage itself.** Their answer must be stated in the stored passage, which is the one place the fresh agent verifies them against. A playlist's checks keep their primary `source`.

### In a session

- **Minutes:** `max(1, passage.length / 1000) + Σ MINUTES[check.kind]`, at about 200 words a minute.
- **Offered** while a check is unanswered. Done means every check has an attempt, as a `per-clip` item.
- **One per session at 12 and 30 minutes, none at 5.** It is not video, so it has its own allowance and does not use the clip one.
- **Order:** after video items, before ST2's check groups.
- **Mastery: not counted** (proposed). Mastery counts only checks whose answer stands on a primary source. Reading checks are recorded and drive "done", and appear on the topic page, but add nothing to `masteryOf`. `study.home.previews` gains `readings`.
- **`study.answer`:** `Reading` takes `item` = a check key, graded by `gradeCheck`. A missing, unknown or extra `item` is `item_unknown`.

### How the skill reads InfoQ

- `pages.read { url: "https://www.infoq.com/presentations/<slug>/" }` (V9), **one talk at a time, at least 3 s between any two InfoQ requests** (its `robots.txt` crawl delay), at most 3 InfoQ talks per run. Only `/presentations/` pages; never a login or a paywalled page.
- The passage is copied **verbatim** from the `pages.read` text, under one topic heading (`section`). The skill checks it is an exact substring after collapsing whitespace before sending, and the fresh agent gets the read text to confirm.
- `putSources` with tier `curated` and `readAt`.

## 6. Fact check and quality for machine-made subtitles (skill rules)

Whisper "tiny" gets technical terms wrong ("cube cuddle" for `kubectl`, "prom QL", numbers misheard). Rules for `SKILL.md` and `writing.md`:

1. **Subtitles choose the span; they are never quoted as fact.** Start a few seconds before the point begins and end once it is made. Stops go at the second the point is made.
2. **A takeaway or a question says what the speaker explains** ("why the speaker splits burn-rate alerts into two windows"), not a raw quote of the subtitle text.
3. **Every question about a clip is checked twice by the fresh agent:**
   - against the subtitle window (`study.transcript { url, from: start, to: end }`, copied into the prompt): "Is this said in the span?";
   - where the answer is a technical fact (a number, a flag, a behaviour), against the primary source the check cites: "Does the source state it?".

   Both must be **yes** with a quote, or the check is dropped.
4. **Correct misheard terms only from a primary source**, never by guessing. A term the skill cannot confirm is left out of the takeaway.
5. **Drop a clip whose subtitle window is unintelligible:** more than about a fifth of its cues make no sense, the speaker's point cannot be followed from the text, or it is mostly a demo with no speech. Log it in the report.
6. **Never cite subtitles for a card**, and never put a subtitle line in a card's back (L29). The app enforces the tier part (L35).
7. **Readings:** the passage is the speaker's words as InfoQ published them. A reading's question must be answerable from the passage alone. A claim in it that goes beyond the passage is not written.

## 7. What changes on `study-st4`, and what is new

**Sequencing.** Another engineer is building the drill and diagram screens in this worktree. Server slices A to C touch no web file and can land first. Slice D touches `StudyBlocks.tsx`, `StudySession.tsx`, `session.ts` (web), `items.tsx` and `study.css`, so it starts after their web slice is committed. The branch must not merge before the web draws drills ("Built differently" 15).

**Migration: none beyond 0032.** `item`, the `(session, page, block, item)` key, the 30-minute duration and the kinds `choice`, `numeric`, `order`, `clip` cover stop answers, per-clip and reading checks, and plain ticks. `study_sources` gains no column.

### Slice A: blocks and gates (server)

| File | Change |
|---|---|
| `packages/blocks/src/page.ts` | `checkOf` / `clipBody` split; `Clip` with `room`, `speakers`; `Playlist` (3 modes) and `Reading` in `pageCatalog` and `pageElementSchema`; descriptions; the playlist, stop and reading rules in `checkPage`; `too_many_readings` |
| `packages/blocks/src/playlist.ts` (new) | stop rules, `playlistState` |
| `packages/blocks/src/answers.ts` | checkers typed over `CheckContent` |
| `packages/blocks/src/rules.ts` | codes out: `clip_not_youtube`. Codes in: `clip_not_fosdem`, `clip_no_subtitles`, the stop codes, `playlist_too_long`, `reading_host`, `reading_source_overused`, `too_many_readings`. Writing rules for Clip, Playlist and Reading; example page with a FOSDEM clip and a reading |
| `packages/study/src/fosdem.ts` (new) | `fosdemTalk`, `fosdemMediaUrl`, `fosdemMedia` |
| `packages/study/src/sources.ts` | `youtubeVideoId` removed; FOSDEM URL canonicalized; `tier_not_allowed` for talk hosts (L35); `READING_HOSTS`; `source_in_use` covers playlist checks (primary), playlist clips and readings (not anecdotal) |
| `packages/study/src/pages.ts` | data gates for clips, playlist clips and checks, readings; `videos` instead of `videoIds` |
| `packages/study/src/evidence.ts` | `namedIds` over playlists and readings |
| `packages/study/src/attempts.ts` | dispatch by `item` for `Playlist` and `Reading` (`study-st4.md` section 5 table, plus `Reading`) |
| `packages/study/src/fixtures.ts`, `testsnapshot.ts` | FOSDEM source, an InfoQ source, a playlist per mode, a reading |
| `packages/contract/src/study.ts`, `apps/api/src/router/study.ts` | `videos`, answer `item` docs |

Tests:

- one per new code;
- `clip_too_long` at 361 s (per-clip) and at 901 s (stops), with 360 and 900 accepted;
- `clip_not_fosdem` for a YouTube URL and for `fosdem.org/…/event/x` that is not canonical in a raw row;
- `clip_no_subtitles` for 2024;
- the `room` pattern;
- `fosdemTalk` and `fosdemMedia` on the V1 example;
- `putSources` canonicalizes and refuses `primary` for both talk hosts;
- `reading_source_overused` across two pages;
- the three playlist modes as listed in `study-st4.md` slice 1 ("The three playlist modes");
- a reading check answer recorded with its `item`, `item_unknown` on a reading without `item`, an AI caller's answer not recorded;
- the JSON Schema of `checkProps` unchanged by the split.

### Slice B: `study.transcript`, and yt-dlp out

| File | Change |
|---|---|
| `packages/sources/src/http.ts`, `http.test.ts`, `access-rule.test.ts` | `fosdemFetch`, `FOSDEM_HOSTS` |
| `packages/study/src/transcript.ts` (new) and test, with a fixture VTT copied from V5 | `parseVtt`, `windowCues` |
| `packages/contract/src/study.ts`, `contract.test.ts` | the operation |
| `apps/api/src/router/study.ts`, `study.test.ts` | handler, cache, injected fetch |
| deleted | `deploy/docker/yt-dlp/`, the two tasks in `Taskfile.yml` |
| `AGENTS.md` | the rule line (section 2) and the status sentence |

Tests:

- `fosdemFetch` refuses another host, http, a port, credentials, POST, GET on `.mp4`, HEAD on `.vtt`, and a redirect, with no request made;
- the 2 MB cap;
- `parseVtt` on: both timing forms, settings, tags, entities, `NOTE` blocks, repeated cues merged, a file with no cue;
- the handler: a window, `truncated` and `nextFrom`, `no_subtitles` on 404, `transcript_refused` for 2024 and for a non-FOSDEM host, the cache (a second call makes no request), `media` from the HEADs;
- MCP lists `study_transcript`.

### Slice C: session, mastery, progress, home

| File | Change |
|---|---|
| `packages/study/src/snapshot.ts` | `watched` folded into `latest` by item |
| `packages/study/src/session.ts` | playlist parts and reading items; `MINUTES`; reading allowance; order |
| `packages/study/src/mastery.ts`, `progress.ts`, `home.ts` | playlist checks count, reading checks do not; `failedChecks[].item`; `previews.readings` |
| contract `SessionItem` | `clip` and `playlist` items carry `video` / `videos`; a `reading` item |
| router `toSession` | the new item kinds |

Tests:

- every test under `study-st4.md` "Tests that pin it" for playlists;
- `nextSession(5)` has no reading;
- `nextSession(12)` and `nextSession(30)` have at most one;
- a reading is offered until all its checks are answered;
- mastery is unchanged by a right reading check and moved by a right stop check.

### Slice D: web (after the drill and diagram web slice)

| File | Change |
|---|---|
| `apps/web/src/pages/study/video.tsx` (new) | `FosdemVideo`, controller, idle frame, attribution, error states, CC button with a blob track (`toVtt`) |
| `items.tsx` | `ClipItem` on `FosdemVideo`; `embedUrl` removed |
| `playlist.tsx` (new) | `StopsPlayer`, `PerClipList`, `PlainList`, `PlaylistPart` |
| `reading.tsx` (new) | `ReadingBlock` (topic page) and `ReadingItem` (session): the passage as a `<blockquote cite>`, attribution, the watch link, the checks |
| `StudyBlocks.tsx`, `StudyTopic.tsx`, `StudySession.tsx`, `session.ts`, `study.css` | registry entries, `videos`, items, keys; CSS from the mock with the `st-` prefix |
| `scripts/study-seed.ts` | a real 2025 FOSDEM talk source, a clip, a playlist per mode, and an InfoQ reading |

Tests (`bun test`, happy-dom):

- the `<video>` has `preload="none"`, no `crossorigin`, and two `<source>`s with the webm first, each with `#t=start,end`;
- the attribution line text and both links;
- `timeupdate` past `end` pauses (stubbed `currentTime`);
- stops: a `timeupdate` at `at − 0.2` pauses and opens stop 1, stop 2's dot is disabled until stop 1 is answered, and the answer handler gets `item`;
- an `error` on the last source shows the message and keeps the questions;
- CC on calls `study.transcript` with the window and sets a `blob:` track;
- per-clip locking;
- a plain tick sends `{ kind: "clip", watched }` with `item`;
- a reading's checks send `item`, and the passage renders as a blockquote with `cite`;
- `keyAction` for stops, plain and reading.

**By hand in the browser**, on a throwaway database from `scripts/study-seed.ts`, at 390, 768 and 1280 px, with `agent-browser` shots of each:

1. **One real FOSDEM file played from a start to an end second.** A seeded clip of a 2025 talk, `start` 490, `end` 530:
   - the idle frame shows;
   - play starts at 8:10;
   - the network panel shows `206` responses and a few MB, not the whole file;
   - the video pauses by itself at 8:50 with "Clip ended";
   - note which source played (webm or mp4) in Chrome and in Safari, if available.
2. **Stops on the real file:** it pauses at stop 1 and opens its question; Continue plays on to stop 2.
3. **CC on:** cues appear in time with speech, labelled "English (machine-made)".
4. **A broken room** in a throwaway fixture: the error message and the FOSDEM link show, and the questions work.
5. **Topic page:** a Clip, the three playlists and a reading. Nothing loads before play (network panel). The attribution wraps at 390.
6. **A 30-minute session** with a playlist part and a reading, run end to end at 390 and 1280.
7. **The scripted checks:**
   - no sideways scroll;
   - answering a stop, ticking a plain item, answering a reading check, or the idle frame hiding moves no element;
   - every dot, tick and play button has a 44 px hit area.

### Slice E: skill and docs

| File | Change |
|---|---|
| `.agents/skills/study-update/SKILL.md` | L29: FOSDEM only; finding talks (section 3); `study_transcript` in the tool list and the order of calls; the politeness numbers; fact check rules (section 6); the InfoQ route and its 3 s delay. YouTube lines removed, and the hard limit becomes "never fetch YouTube" |
| `sources.md` | "Clips and transcripts" rewritten for FOSDEM and `study.transcript`; the devroom table; FOSDEM and InfoQ talk addresses `curated` only (L35); KubeCon and other YouTube channels removed from the clip column |
| `writing.md` | Clip (`room`, `speakers`), Playlist (3 modes, all with subtitles), Reading (verbatim passage, limits, comprehension checks); bad examples: a quoted subtitle line as a fact, a reading longer than the cap, a check answerable only from outside the passage |
| plan | L33 to L37 added as proposed under the 2026-12-03 amendments; the L29 line notes "built as L33 and L34" |
| `docs/designs/study-st4.md` | one line under Status pointing here; "Built differently" items appended as built |
| `docs/designs/study-st3.md` | section C marked removed |

Every slice ends with `bun run typecheck`, `bun run lint` and `bun run test` passing, and a fresh session's review.

### The amendments, as they go into the plan (all proposed)

| | Amendment |
|---|---|
| L33 | **A clip is a span of a FOSDEM talk from 2025 or later.** Its source is the talk page, and the block adds the room and the speakers; the app derives the media addresses and the attribution. YouTube is removed from the catalog and the player. No HEAD on save |
| L34 | **`study.transcript`** reads a talk's `.vtt` from `video.fosdem.org` through its own access rule, returns cues in a window, and checks with HEAD that the video files exist. yt-dlp and its tasks are removed |
| L35 | **Talk transcripts are `curated` only** (FOSDEM talk pages, `infoq.com/presentations/`), so a card or a standalone check never cites one |
| L36 | **Playlists play FOSDEM files in a plain `<video>`.** Every mode needs subtitles. Caps: 360 s per item, `stops` up to 900 s with a stop at least every 360 s, 2,700 s per playlist. Subtitles come through our API |
| L37 | **A reading** quotes 200 to 1,200 characters, has 1 to 3 comprehension checks, and is limited to at most 2 per source per page, 2,000 characters per source per page, 3,000 across pages, and 3 per page. Its checks do not count toward mastery |

## 8. Open questions for the user

1. **Topics FOSDEM does not cover.** FOSDEM has little Kubernetes, AWS or GCP material. When no FOSDEM talk fits a topic, should its page simply have no video, with an InfoQ reading where one exists? Recommended: yes. Adding another video host means a new outside fetch and its own rule, and is better decided once the pages show where the gaps really are.
2. **Subtitles on or off by default.** FOSDEM's subtitles are machine-made and get technical words wrong. Recommended: off by default, with one tap to turn them on, and the choice remembered.
3. **Every reading comes with a question or two.** Recommended: yes, 1 to 3 short questions about the passage, so a reading is something you do and it shows as done. These answers do not move your mastery, because the passage is a talk, not the official docs.
4. **Longer talks with questions at stops.** May a stops playlist run up to 15 minutes, as long as a question comes at least every six minutes? Recommended: yes (carried over from ST4's question 2).

## Built differently

Slices A, B, C and E are built on the `study-st4` branch (2026-12-03), and slice D (the web player and screens) after them. "Changed after review" at the end records what a review of the whole branch changed. Open questions 1 to 4 are taken as recommended. What differs from the design above, and why.

### The facts V1 to V9, as checked (2026-12-03, with `curl`, User-Agent `exporter-study-reader/1`, one request at a time; 15 requests to FOSDEM and its mirrors, 1 to InfoQ)

| # | Requested | What came back | What it changed |
|---|---|---|---|
| V1 | GET `https://archive.fosdem.org/2025/schedule/event/fosdem-2025-4146-discovering-the-magic-behind-opentelemetry-instrumentation/` | 200. Links to `https://video.fosdem.org/2025/ud2120/<slug>.av1.webm`, `.mp4` and `.vtt`; room "UD2.120 (Chavanne)", room page `/2025/schedule/room/ud2120/`. The file name is the event slug | Nothing: `{ year, room, slug }` derive the media as designed |
| V2 | (same page; and the 2026 pages below) | 2025: `fosdem-2025-4146-...`, 79 characters. **2026: `DTGNQS-k8s-checkpoint-restore-wg` and `ABTDUF-the_perfect_open_source_toolkit_for_container_monitoring`**: an upper-case code, then words with `-` or `_` | The slug pattern allows upper case: `^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$`, 1 to 200. `normalizeUrl` keeps the path's case, so the stored URL keeps it too |
| V3 | HEAD `.av1.webm` and `.mp4` on `video.fosdem.org` | **302** to a mirror (mirrorbits): `Location: https://mirror.cyberbits.eu/fosdem/2025/...` for the webm and `https://ftp.belnet.be/mirror/FOSDEM/video/2025/...` for the mp4, with `Link: rel=duplicate` lines naming `ftp.belnet.be`, `mirror.as35701.net`, `ftp.fau.de`, `mirrors.dotsrc.org`. The `.vtt` is served directly (200) | `fosdemFetch` still never follows a redirect: it returns `{ status, location, body }`, and `study.transcript` counts a 3xx with a `Location` on a HEAD as "the file exists". `FOSDEM_HOSTS` stays `video.fosdem.org` alone (the app never contacts a mirror). The browser follows the redirect, so playback, range requests and any CORS happen at a mirror chosen by location; a future CSP needs `media-src https:` (the mirror list is not fixed), not only `https://video.fosdem.org` |
| V4 | GET `.vtt` (with an `Origin` header); ranged GET of 1 MB of the webm at the mirror, and of the mp4 at its mirror | `.vtt`: 200, `content-type: application/octet-stream`, 34,698 bytes, `accept-ranges: bytes`, **no `Access-Control-Allow-Origin`**. webm (mirror.cyberbits.eu, Caddy): **206**, `content-range: bytes 0-1048575/98976703`, `content-type: video/webm`, no CORS header. mp4 (ftp.belnet.be, nginx): **206**, `content-range: bytes 0-1048575/692028848`, `content-type: video/mp4` | Range requests work at both mirrors. With no CORS header anywhere, the design's choice stands: no `crossorigin`, and subtitles go through `study.transcript` into a `blob:` track. The content type of the `.vtt` is not checked; the body must start with `WEBVTT` |
| V5 | (the `.vtt` above) | `WEBVTT`, then cues in the `mm:ss.mmm --> mm:ss.mmm` form only, no `X-TIMESTAMP-MAP`, no settings, no tags; consecutive repeated cues ("Thank you." twice at 0:00 and 0:07); 337 cues over 29:49 | `parseVtt` as designed (both timing forms kept). The first 200 cues are the test fixture `packages/study/src/transcript.fixture.vtt`, with a `NOTE` block naming the source and FOSDEM's licence (CC BY 2.0 BE); it parses to 199 cues |
| V6 | `ffprobe` on the first MB of the webm; the mp4's first MB and a 1 MB range at the start of its `moov` box | webm: AV1 Main profile, level 8 (4.0), 8-bit 4:2:0, 1920×1080; Opus mono 48 kHz; 1,801 s. mp4: `ftyp`, `free`, then a 690 MB **`mdat` first; `moov` (2.2 MB) is at the end**; video `avc1` with `avcC` 64 00 28 (High, level 4.0). The audio track's sample entry lies past the 1 MB read | The `<source type>` strings: `video/webm; codecs="av01.0.08M.08, opus"` and `video/mp4; codecs="avc1.640028"` (the mp4's audio codec is not named: unread, likely `mp4a.40.2`, and a wrong audio name would make a browser skip the source). With `moov` at the end, the mp4 needs a range read of its tail before it can seek, so the webm first is right; whether the webm has a Cues index for seeking was not checked (slice D's by-hand check) |
| V7 | GET `https://archive.fosdem.org/2026/schedule/track/monitoring/` (404); `https://fosdem.org/2026/schedule/track/monitoring/` (301 to the archive); `/2026/schedule/tracks/`; `/2026/schedule/track/containers/`; one 2026 talk page; its `.vtt` | **2026 has subtitles**: `https://video.fosdem.org/2026/ua2118/DTGNQS-k8s-checkpoint-restore-wg.vtt` answers 200, 73 cues, same form. **2026's track slugs differ**: no `monitoring`; kebab-case slugs such as `containers`, `databases`, `ebpf`, `kernel`, `network`, `security`, `software-defined-storage`, `testing-and-continuous-delivery`, `virtualization-and-cloud-infrastructure`, `main`, `main_k`. `fosdem.org/2026` now redirects to the archive | `clip_no_subtitles` stays a year floor (before 2025). The skill's devroom table notes the 2026 slugs and "verify per year" |
| V8 | GET `/robots.txt` on both hosts | 404 on both | No rule to follow beyond the design's politeness numbers, which stand |
| V9 | GET `https://www.infoq.com/presentations/observability-layers/` (one request) | 200, 200 KB of HTML. The transcript is **in the served HTML**: `<h2>Transcript</h2>` and topic headings as `<h2>` ("Backstory", ...), with the speaker's paragraphs, not rendered by a script and not behind a login | `pages.read` through Firecrawl should return it; this could not be run here (the app was not started) |

### What differs in the build

1. **`fosdemFetch`** takes `options: { fetch? }` and falls back to `globalThis.fetch` inside `http.ts`, like the other fetchers, so the access rule (only `http.ts` touches the global fetch) holds and `access-rule.test.ts` counts five fetchers. The router takes an optional `fosdemHttp` for tests; `testDeps` sets one that refuses every request, so no API test reaches FOSDEM. `readCapped` gained an optional cap for the 2 MB limit.
2. **`study.transcript`'s reader** (`transcriptReader` in `apps/api/src/router/study.ts`): `from` defaults to 0 and `to` to 86,400; `from ≥ to` is `transcript_refused`; a cue is in the window when `end > from` and `start < to` (changed after review: a cue belongs to the window it starts in, item R1); `total.seconds` is the last cue's end; a `.vtt` with no valid cue is `transcript_failed`; the two HEADs run only on a cache miss, and a HEAD that fails counts the file as missing rather than failing the call (changed after review: such a talk is not cached, item R2). The cache keeps at most 16 talks for 30 minutes, oldest first out.
3. **`checkOf(extra, sourced)`** takes the fields that go before the prompt and the ones between the prompt and `explain`, so the `Check` block keeps its field order and its JSON Schema byte for byte; `packages/blocks/src/check-props.schema.json` is that schema as it was before the split, and a test compares. `readingCheck = checkOf({ key }, {})`. `clipProps` changed (room, speakers), as designed.
4. **`examplePage`** replaces its YouTube clip with a FOSDEM one (`otel-clip`, 490 to 700 s, room `ud2120`) and gains a `Reading` (the InfoQ passage above, source 3). **`examplePlaylists`** (one per mode) is exported and printed by `pageWritingRules()`; the study fixtures and the literal test snapshots build their playlists from it.
5. **`sourceNeeds(block)`** in `sources.ts` lists every source a block stands on with the tier it needs (primary for checks, stop and per-clip checks, drills and diagrams; not anecdotal for clips, playlist clips and readings). The page gates, `namedIds` and `source_in_use` all read it, so they cannot drift apart.
6. **An item's own `why`** (per-clip and plain) is checked as the block's is: `ref_topic_mismatch` in `checkPage`, `source_not_on_page` and `ref_unresolved` in `gatePage`; its source ref is loaded as evidence; the session's chips for that part come from it.
7. **`reading_source_overused`** reports its problems at the last reading of that source on the page: more than 2 readings, more than 2,000 characters on the page, more than 3,000 with the other topics' current pages (a broken stored page counts as none). Changed after review: each cap a source breaks is its own problem in the one refusal (it was one problem per source, the first cap broken).
8. **`watched` folded into `latest`**: a clip, and a plain item, is done when its *latest* attempt says `watched: true`, so an untick offers it again (ST2's rule was "any `watched: true` attempt"). `SnapshotTopic.watched` is gone.
9. **Session playlist items key `videos` by attempt key** (`<block>#clip`, `<block>#<item>`), the same keys as `study.getPage`'s `videos`, so the web needs one lookup (`study-st4.md` keyed them `"clip"` or the bare item key). A playlist item carries `sources` (the part's clip and check sources) and no single `source`. A reading item's `done` lists its answered check keys. Video items (clips and playlist parts) share the clip allowance; a reading has its own (one at 12 minutes or more).
10. **`study.progress`'s `failedChecks`** lists playlist checks (stops and per-clip) with their `item`; reading checks are not listed, since they do not count toward mastery.
11. **Superseded** by slice D (built on this branch): the web draws clips, playlists and readings with `FosdemVideo`, and the session player plays them. As first written: **The web, until slice D**: a `Clip`, a `Playlist` and a `Reading` on the topic page draw a one-line placeholder (the clip's says which FOSDEM year), and the session player leaves out clip, playlist and reading items (`playable` in `session.ts`), as it did drills before their screens. The clip item is left out too, because its YouTube player is gone. The session's clip code (its answer handler and item) is removed until slice D draws `FosdemVideo`. The Sources list names "playlist" and "reading" uses.
12. **Fixtures**: `FIXTURE_SOURCES` gains a sixth source, the InfoQ talk (curated); the video source is the real 2025 FOSDEM talk of V1 (`FIXTURE_ROOM = "ud2120"`). `fixturePlaylists` and `fixtureReading` build the new blocks for the k8s-networking page.
13. **`isFosdemEventUrl`** (found while testing) matches `/<year>/schedule/event` with or without a slug, so `https://archive.fosdem.org/2025/schedule/event/` is `invalid_url` rather than stored as an ordinary page.

### What slice D (the web) needs to know

- Types from `@exporter/contract`: `ClipVideo = { year, talkUrl, webm, mp4, vtt }`; `StudyPage.videos: Record<attemptKey, ClipVideo | null>`; `StudyPage.lastAttempts[*].watched?`; `SessionItem` kinds `clip` (`video`), `playlist` (`part: { mode: "stops" } | { mode: "per-clip" | "plain"; item }`, `videos` by attempt key, `sources`, `done`) and `reading` (`done`); `StudyTranscriptInput`/`StudyTranscriptOutput`; `Preview.readings`. From `@exporter/blocks`: `PlaylistProps`, `ReadingProps`, `PlaylistClip`, `playlistState`, `PartResult`, `STOPS_CLIP`, `STOPS_GAP_MIN`, `attemptKey`, `CheckContent`, `gradeCheck`, `referenceAnswer`.
- `<source>` types: `video/webm; codecs="av01.0.08M.08, opus"` first, then `video/mp4; codecs="avc1.640028"`.
- Range requests answer 206 at both mirrors seen. No CORS header on the `.vtt` or the media, so no `crossorigin` and the `blob:` track route are required. The videos redirect to mirrors, so the network panel will show the mirror's host, and a CSP would need `media-src https: blob:`.
- The web's `playable` filter in `apps/web/src/pages/study/session.ts` is where clip, playlist and reading items come back into the player.

### Changed after review (2026-12-03)

A review of the whole branch found these; each is fixed with a test.

- **R1. `study.transcript` pages on whole seconds.** A cue belongs to the window it starts in (`from ≤ start < to`), so a cue still running at `from` came back in the window before and paging returns every cue once (with the old overlap rule, a cue that runs on would come back on every page). `nextFrom` is an integer, the second the first cue left out starts in, and the cues kept from that second on wait for the next call; `nextFrom` is null when that second is not before `to`. Every call moves on: a single cue longer than the character cap comes back cut to it, ending " [cut]", and when one second holds more than the caps, the rest of that second is left out. The contract's `nextFrom` is `int`.
- **R2. The app's own politeness.** `transcriptReader` keeps one fetch in flight per talk (simultaneous misses share it), runs misses through one queue, one talk at a time, with at least 1 s (`TRANSCRIPT_GAP_MS`) between any two requests to FOSDEM, and fetches at most 30 distinct talks an hour per process (`TRANSCRIPT_TALKS_PER_HOUR`); the 31st is `TOO_MANY_REQUESTS` with reason `transcript_busy`, and a talk already cached still answers. The clock and the wait are injected (`fosdemSleep` in the router's deps; `testDeps` waits for nothing). A HEAD that threw or answered anything but 200, a redirect with a Location, or 404 leaves the talk uncached (that call reports the file missing); only a 404 is cached as missing. An error message never carries a redirect's Location.
- **R3. A stops part reloaded after its last stop.** The stored session keeps which of the item's parts were answered right (`partsRight`, beside `parts`), so after a reload the stops answered in the session show as answered with their result, a stop answered in an earlier session shows as answered with no result, and when none is left the part shows "All stops answered" and Continue. The tally sent at Continue counts every stop answered in the session, before the reload too. A per-clip part's and a reading's question tally does the same.
- **R4. Seeking and stops.** The player tells the stops player the time before it checks the end (`onTime` returns true while a stop holds the video), so a seek or a jump past the clip's end, or past several stops at once (a background tab), pauses at the earliest unanswered stop and opens it; the clip ends only when no stop is pending. A seek past a stop while paused also opens it. A seek after the span is clamped back to `end`, beside the existing clamp before `start`; the clamped time is inside the span, so its own `seeking` event changes nothing.
- **R5. React StrictMode (the dev server).** The `<source>` addresses are set in an effect and removed in its cleanup (they were in the markup, and StrictMode's mount-time cleanup removed them for good). "Play all" plays from the same effect, and a play cut short by that cleanup is not a refusal; `play()` does nothing when the clip is already playing.
- **R6. A tick is a state.** A clip's or plain item's tick in a session replaces that session's earlier tick of the same item (`onConflictDoUpdate` on the session key), so tick, untick, tick stores the last one; a check's answer and a drill run are still recorded once per session.
- **R7. Talks through every address.** `isTalkPage` also counts a file on `video.fosdem.org`, a FOSDEM host with a trailing dot, and an InfoQ presentation in any case or under a locale (`/br/presentations/...`); `normalizeUrl` drops a trailing dot from the host. Each is `tier_not_allowed` as `primary`.
- **R8. A reading's own words.** The caps count the passage only; the block's description and `writing.md` say that the prompts, explanations and note are the writer's own words and never quote the transcript beyond a few words, and the skill's fresh-agent check gets the page text to confirm it.
- **R9. The player's loose ends.** A subtitle answer that arrives after the player unmounted makes no `blob:` URL. `toVtt` writes each cue's text on one line, so no line break or `-->` from the text can end a cue or read as a timing. The reading's paragraphs use their position as the React key (two may read the same). The topic page reads a playlist's latest answers by `attemptKey`.
