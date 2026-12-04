# Study section, phase ST4: playlists, drills, diagrams and datasets

Status: design, written 2026-12-03 from the approved plan `.agents/plans/2026-12-02_study-section.md` (L1 to L28, the catalog table, the ST4 row of "Phases") and the mocks `playlist.html`, `drill.html`, `topic.html` (the diagram) and `catalog.html`. Built on the `study-st4` branch (server and web; see "Built differently"), not merged, migration 0032 not applied to the real database. It extends ST2 (`docs/designs/study-st2.md`, including "Built differently") and ST3 (`docs/designs/study-st3.md`), both merged into main at `59e6e97`. Anything that is not a plan decision is marked **proposed**. Acceptance is ST4's row in "Phases": "Tests: the three playlist modes, and a three-decision drill whose debrief adds its cards and scores against its rubric. Screenshots match the mocks' layouts at the three widths."

Video and playlists: see `docs/designs/study-st4-video.md` (FOSDEM clips, playlists in three modes, InfoQ readings). Built on the server and the web (slices A to E).

ST4 keeps everything ST2 settled and changes none of it:

- the gates in `putPage` and `patchPage`, with one refusal listing every problem;
- `PAGE_REFUSALS` as the one typed list of codes;
- the pure checkers of L11;
- the `why` grammar, and chips written by the app (L22);
- the caps of L24 (3 new pages and 20 new cards per day, across AI callers);
- cards made first with `study.addCards` (L23);
- the session builder over a snapshot;
- `study_attempts` with idempotency per session;
- the rule that an AI caller's answers are answered but not recorded ("Built differently" 16).

What ST4 adds sits on top of these.

**What the first real run (2026-12-03) means for this design:**
- **YouTube refused subtitle fetches as a bot**, so today no clip can be written under L12. A separate investigation into a transcript route that needs no login is under way, and its result is unknown. ST4 does not assume transcripts will work: "Transcripts" under section 1 sets a rule per mode, and the app side does not depend on where the video or the transcript comes from.
- **Calendar and mail are off and every submission is at `saved`.** Nothing in ST4 needs interview data. The tests seed an interview, as ST2's tests do.
- **Nothing was refused on the first run.** The caps stay as they are. "The skill" below says how a run budgets a drill against them.

## Problems with the plan

1. **L12 and the YouTube bot check leave playlists with no clips.** L12 refuses any clip with no transcript, and there is no transcript today. **Smallest change (proposed amendment L29):** L12 covers the clips whose span or claim is written from what is said: `Clip`, playlist `stops` and playlist `per-clip`. A `plain` playlist may hold a clip with no transcript, under two conditions:
   - it is the whole video, or a chapter the publisher marked, and is at most six minutes;
   - its title and takeaway are the publisher's own words (the video's title, its description, the conference programme), not a summary of what is said.

   The app cannot verify any of this (ST2 already left "a clip has a transcript" to the skill). The skill enforces it. See "Transcripts" in section 1.
2. **The mocks show clips longer than six minutes.** The `stops` clip in `playlist.html` is 6:20, and the `per-clip` items run 6:10 to 12:10. The plan says six minutes for every clip. **Proposed:**
   - `per-clip` and `plain` items keep the plan's 360 s cap.
   - A `stops` clip may run up to 900 s, as long as at most 360 s pass without a stop (from the start to the first stop, between stops, and from the last stop to the end). Six minutes of passive watching stays the limit, which is the reason behind the plan's cap.
3. **The mock drill does not branch.** Every option in `drill.html` leads to the next decision. The plan says "branching". **Built here:** each option names its `next` step, or ends the drill. The mock's linear drill is the special case where every option points to the same next step.
4. **"Cards added at the end" cannot create cards (L23).** **Proposed:** a drill lists the IDs of live cards of its own topic, made beforehand with `study.addCards`. "Added to your deck" means that a card listed only by the drill (in no `Deck` on the page) is held out of sessions until Yuri has finished the drill once. After that it is offered as a new card like any deck card. The mock's debrief adds cards from two topics; ST2's rule that every card on a page belongs to the page's topic stays, so `card_topic_mismatch` refuses the second topic.
5. **`study_attempts` cannot hold more than one answer per block per session.** A playlist has several checks inside one block. **Proposed:** a column `item` (default `''`) joins the unique key. The plan's table description ("every answer to a check, a drill or an aloud block") is unchanged.
6. **The mock diagram is two hand-drawn SVGs.** The real one is computed by one layout function from one set of nodes and edges, in two orientations (section 1, "Diagram"). Its boxes are uniform and its wires are right-angled. "Screenshots match the mocks' layouts" is therefore read as: the same structure at each width (landscape with zones side by side on wide columns, portrait with the zones stacked on a phone), not the same pixels.
7. **The JSON shapes in `catalog.html` predate the ST2 amendments.** They have `why.label`, string IDs, `video.duration`, edges as `[from, to]` pairs and no item keys. The shapes below replace them.
8. **The YouTube IFrame API script is served only from `www.youtube.com`.** The privacy-enhanced domain serves the player, not the script. To pause at a second, the page loads that one script once, on first use. The player itself stays on `youtube-nocookie.com` (section 6). This is a new third-party script on the page; it should be recorded in `AGENTS.md` as proposed (open question 3).

## Layout

No new package and no new import edge (`study → blocks`, `apps/api → study` and `web → blocks` all exist).

| Where | What |
|---|---|
| `packages/blocks/src/page.ts` | `Playlist`, `Drill`, `Diagram` in `pageCatalog`. The `Check` and `Clip` schemas are split into reusable parts. Rule layer for the three new blocks |
| `packages/blocks/src/playlist.ts` (new) | Stop rules; `playlistState` (what is done, current, locked); `attemptKey` |
| `packages/blocks/src/drill.ts` (new) | `drillPaths`, `gradeDrill`, `bestPath`, the drill rules |
| `packages/blocks/src/diagram.ts` (new) | `layoutDiagram` (layering, ordering, crossings, coordinates for both orientations) and the diagram rules |
| `packages/blocks/src/dataset.ts` (new) | The dataset schema (`seriesDataset`) and `checkDataset` |
| `packages/blocks/src/answers.ts` | Checkers typed over `CheckContent` (a check without `topic` and `why`); no behaviour change |
| `packages/blocks/src/rules.ts` | New codes in `PAGE_REFUSALS`; writing rules for the three blocks and datasets; `examplePage` gains a diagram; `exampleDataset` |
| `packages/study/src/datasets.ts` (new) | `putDataset`, `listDatasets`, `datasetsByIds` |
| `packages/study/src/*` | Tables, gates, attempts, snapshot, mastery, session, progress, home, card retirement (below) |
| `packages/contract/src/study.ts` | New and changed schemas |
| `apps/api/src/router/study.ts` | `study.putDataset` and `study.listDatasets` handlers; the changed outputs |
| `apps/web/src/pages/study/` | `playlist.tsx`, `drill.tsx`, `diagram.tsx`, `youtube.ts` (new); `StudyBlocks.tsx`, `StudySession.tsx`, `session.ts`, `items.tsx`, `study.css`, `StudyDrill.tsx` (new route screen) |

## 1. Blocks

### Splitting `Check` and `Clip` so playlists reuse them (proposed)

In `page.ts` the existing schemas are rebuilt from parts, so a playlist check is the same object as a `Check` block without `topic` and `why`, and a playlist clip is the same object as a `Clip` block without them. The stored `Check` and `Clip` shapes do not change, and a test checks that the JSON Schema of `checkProps` and `clipProps` is the same before and after the split.

```ts
const checkBody = { prompt: line(500), source: id, explain: line(1000) };
const kinds = {
  choice:  { kind: z.literal("choice"), options: z.array(line(300)).min(2).max(6), correct: z.number().int().min(0).max(5) },
  numeric: { kind: z.literal("numeric"), answer: z.strictObject({ value: z.number(), tolerance: z.number().min(0), unit: line(24).optional() }) },
  order:   { kind: z.literal("order"), items: z.array(line(200)).min(3).max(8) },
};
const checkOf = <E extends z.ZodRawShape>(extra: E) => z.discriminatedUnion("kind", [
  z.strictObject({ ...extra, ...checkBody, ...kinds.choice }),
  z.strictObject({ ...extra, ...checkBody, ...kinds.numeric }),
  z.strictObject({ ...extra, ...checkBody, ...kinds.order }),
]);
export const checkProps   = checkOf(common);                       // the Check block, unchanged
export const checkContent = checkOf({});                           // what the checkers read
export const itemKey = blockKey.max(32);                           // same pattern, at most 32 characters
export const playlistCheck = checkOf({ key: itemKey });            // per-clip
export const stopCheck     = checkOf({ key: itemKey, at: second }); // stops

export const clipBody  = { title: line(120), source: id, start: second, end: second, takeaway: line(240) };
export const clipProps = z.strictObject({ ...common, ...clipBody }); // the Clip block, unchanged
export const playlistClip = z.strictObject(clipBody);
```

- `gradeCheck(props: CheckContent, answer)` and `referenceAnswer(props: CheckContent)` widen their parameter type only. `CheckProps` is assignable to `CheckContent`.
- `checkRules(path, props: CheckContent)` takes a path prefix instead of a block key. It runs the existing `duplicate_options`, `duplicate_items`, `tolerance_too_wide` and `reference_fails` rules on every playlist check, with paths such as `/elements/<k>/props/items/2/checks/0`.

### `Playlist`

A discriminated union on `mode`. Every mode carries `common` (`topic`, `why`) and `title` (1–120).

| mode | Fields | Limits |
|---|---|---|
| `stops` | `clip: playlistClip`; `stops: stopCheck[]` | 1–8 stops. The clip runs up to 900 s (Problem 2) |
| `per-clip` | `items: { key, why?, clip: playlistClip, checks: playlistCheck[] }[]` | 2–8 items, 1–3 checks each. Each clip runs up to 360 s |
| `plain` | `items: { key, why?, clip: playlistClip }[]` | 2–10 items, no checks. Each clip runs up to 360 s |

- An item's `why` is optional and defaults to the block's. It goes through the same strict schema (kind tied to its ref), the same `ref_topic_mismatch` rule and the same data resolution. The mock's per-item chips come from it.
- **Keys:** every `items[].key`, `stops[].key` and `checks[].key` matches `itemKey` and is unique within its block, across all three lists (`duplicate_key`). Keys must stay stable across revisions, because attempts point at `(page, block, item)`.
- Total video in a playlist (Σ `end − start`) is at most 2,700 s, 45 minutes (`playlist_too_long`).

Stop rules (`stops` mode):

| Code | When |
|---|---|
| `stop_outside_clip` | `at ≤ clip.start` or `at ≥ clip.end` |
| `stops_out_of_order` | the stops' `at` values are not strictly increasing in list order |
| `stops_too_close` | two neighbouring stops are less than 20 s apart (proposed; keeps the dots and their labels apart on a phone) |
| `stop_gap_too_long` | more than 360 s with no stop: from `start` to the first stop, between two stops, or from the last stop to `end` |
| `clip_bad_range`, `clip_too_long` | reused for every playlist clip, with the cap of its mode (900 s for `stops`, 360 s otherwise) |

`playlistState(props, results)` in `playlist.ts` (pure, used by the session and by the web):

```ts
export function attemptKey(block: string, item?: string): string;   // item ? `${block}#${item}` : block  ('#' is outside the key pattern)
export type PlaylistState = {
  done: string[];          // item keys (per-clip, plain) or stop keys (stops) that are done
  current: string | null;  // the first one not done, in list order; null when all are done
  locked: string[];        // per-clip only: items after `current`
  right: Record<string, { right: number; of: number }>;  // per-clip: per item; stops: under the key "clip"
};
export function playlistState(
  props: PlaylistProps,
  latest: (item: string) => { correct: boolean | null; watched?: boolean } | undefined,
): PlaylistState;
```

What "done" means in each mode:

- **stops:** a stop is done when its check has any attempt, right or wrong.
- **per-clip:** an item is done when every one of its checks has an attempt. The next item unlocks then ("the next unlocking when answered": answered, not answered right).
- **plain:** an item is done when its latest attempt has `watched: true`.

### Transcripts: what each mode needs (proposed, L29)

| Mode | Needs a transcript? | Why | Rule |
|---|---|---|---|
| `stops` | **Yes** | A stop's second only makes sense where the talk has just made the point, and the question is about what was just said | No transcript, no `stops` playlist. The check's fact still comes from a primary source on the page (its `source`, as for any check) |
| `per-clip` | **Yes** | The span is cut from the transcript, the takeaway says what is said, and the questions follow the clip | No transcript, no `per-clip` playlist (L12 as written) |
| `plain` | **No** | Nothing is claimed about what is said: no questions, and the title and takeaway are the publisher's | Whole video or a publisher's chapter, at most 6 minutes, title and takeaway in the publisher's words. With a transcript, the normal clip rules apply and the skill may cut any span |

Whatever transcript route ends up working (the current `yt-dlp` task, a route that needs no login, or none), the app does not change: it never sees a transcript. Recording "transcript read" on `study_sources` was considered and rejected. The agent would set the flag itself, so it would check nothing.

**Other video hosts.** ST4 plays YouTube only, as ST2 does (`clip_not_youtube`). `youtubeVideoId(url)` in `packages/study/src/sources.ts` is kept and wrapped by `videoOf(url): { provider: "youtube"; id } | null` (proposed). On the web, `VideoFrame` takes `{ provider, id, start, end }` and exposes an optional controller (`currentTime`, `pause`, `play`). Adding a host later means one branch in `videoOf`, one embed address and, if the host has a player API, one controller. A host with no controller still runs `stops`: the questions are answered in order and the video does not pause (section 6).

### `Drill`

```ts
const clock    = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);            // "14:05", the scenario's own clock
const grade    = z.enum(["good", "meh", "bad"]);
const option   = z.strictObject({
  text: line(200),            // the move, as Yuri would say it
  short: line(40),            // for the timeline: "rolled back to v2.40.3"
  grade,                      // drawn as the consequence's colour; tied to the rubric by drill_grade_mismatch
  consequence: line(600),     // what happens next in the scenario
  hits: z.array(itemKey).max(3).optional(),   // rubric tags this move earns
  next: itemKey.optional(),   // the next step's key; left out: the drill ends after this move
});
const step     = z.strictObject({ key: itemKey, at: clock, prompt: line(300), context: line(500).optional(),
                                  options: z.array(option).min(2).max(4) });
const rule     = z.strictObject({ key: itemKey, label: line(80), needs: z.array(itemKey).min(1).max(3),
                                  yes: line(200), no: line(200) });
const panel    = z.strictObject({ series: itemKey, label: line(40).optional(),
                                  threshold: z.strictObject({ value: z.number(), label: line(24),
                                                              badWhen: z.enum(["above", "below"]) }).optional() });
export const drillProps = z.strictObject({
  ...common,
  title: line(120),                        // "Checkout is slow"
  source: id,                              // the primary source of the rubric and the general claims (SRE book ch. 14, a published postmortem)
  dataset: id,                             // a study_datasets row of kind "series"
  alert: z.strictObject({ name: line(80), severity: z.enum(["page", "ticket"]), summary: line(300), firedAt: clock }),
  panels: z.array(panel).min(1).max(4),
  log: z.boolean().optional(),             // show the dataset's log lines under the panels
  steps: z.array(step).min(2).max(10),     // steps[0] is the start
  rubric: z.array(rule).min(2).max(6),
  cards: z.array(id).max(5).optional(),    // live cards of the page's topic (Problem 4)
});
```

**The state machine.**
- **Start and moves.** The drill starts at `steps[0]`. On a step, Yuri picks one option. Its consequence is shown, and Continue moves to the step named by `next`. With no `next`, it moves to the debrief. A run is the list of option indices picked, one per step visited (`choices`).
- **What a run has earned.** The run's hits are the union of the `hits` of every option picked. A rubric rule is **met** when every key in its `needs` is among the hits. The mock's "Communicate" needs both `declare` and `update`.
- **Score.** The score is the number of rubric rules met, out of `rubric.length`. Option grades do not add points. They are tied to the rubric by `drill_grade_mismatch` (below), so the colours and the score never disagree.
- **Clock.** Step times (`at`) are the scenario's clock and do not decrease along any path. `alert.firedAt` is at or before `steps[0].at`.

Pure functions (`drill.ts`):

```ts
export type DrillAnswer  = { kind: "drill"; choices: number[] };
export type DrillVerdict = { kind: "drill"; correct: boolean; score: number; max: number;
                             path: string[]; grades: ("good" | "meh" | "bad")[];
                             rubric: { key: string; met: boolean }[] };
export type DrillInvalid = { invalid: "bad_choice" | "drill_unfinished" | "drill_past_end" | "wrong_kind" };
/** Every run from steps[0] to the end, depth first, options in order; stops after limit + 1 runs. */
export function drillPaths(props: DrillProps, limit = DRILL_PATHS_MAX): { choices: number[]; score: number }[];
export function gradeDrill(props: DrillProps, answer: DrillAnswer): DrillVerdict | DrillInvalid;
/** The first full-marks run in drillPaths order (the skill's self-test and the web's "show me the best run"). */
export function bestPath(props: DrillProps): number[];
export const DRILL_PATHS_MAX = 256, DRILL_DECISIONS_MAX = 6;
```

- In `gradeDrill`, a choice outside a step's options is `bad_choice`. Choices that run out before the end are `drill_unfinished`. Choices left over after the end are `drill_past_end`. `correct` is `score === max`.
- **Limits that keep the gate cheap.** At most 10 steps, 4 options each, at most 6 decisions on any run and at most 256 runs. The gate walks every run.

Drill rules (structure, in `blocks`):

| Code | When |
|---|---|
| `duplicate_key` | two steps, or two rubric rules, with the same key |
| `duplicate_item` | a card listed twice |
| `drill_next_unknown` | an option's `next` names no step |
| `drill_cycle` | a step can be reached again from itself |
| `drill_unreachable` | a step that no run from `steps[0]` reaches |
| `drill_path_too_long` | a run of more than 6 decisions |
| `drill_too_many_paths` | more than 256 runs |
| `drill_step_trivial` | a step with no `good` option, or with only `good` options |
| `drill_hit_unknown` | an option hits a tag that no rubric rule needs |
| `drill_rubric_unused` | a rubric rule needs a tag that no option hits |
| `drill_best_not_full` | no run scores full marks (the best run must) |
| `drill_no_worse_path` | every run scores full marks (at least one must score less) |
| `drill_grade_mismatch` | a run made only of `good` options scores less than full, or a run with a `bad` option scores full. A bad move must cost a rubric line, and good moves must earn them all |
| `drill_time_order` | a step's `at` is earlier than the step before it on some run, or `alert.firedAt` is after `steps[0].at` |

"At least one run reaches the end" needs no code of its own: with no cycle and every `next` known, every run ends.

### `Diagram`

```ts
export const diagramProps = z.strictObject({
  ...common,
  title: line(120),
  source: id,                                    // primary (it states how a system works)
  layout: z.literal("flow"),                     // the one layout in ST4; the field leaves room for "sequence" later
  zones: z.array(z.strictObject({ key: itemKey, label: line(24) })).min(2).max(3).optional(),
  nodes: z.array(z.strictObject({
    key: itemKey, label: line(24), note: line(32).optional(),
    emphasis: z.boolean().optional(), zone: itemKey.optional(),
  })).min(2).max(14),
  edges: z.array(z.strictObject({
    from: itemKey, to: itemKey, label: line(24).optional(),
    style: z.enum(["main", "alt"]).optional(),   // alt: dashed, warn colour (the mock's "what the app dials")
    step: z.number().int().min(1).max(9).optional(),   // a numbered marker on the wire
    back: z.boolean().optional(),                // a return edge (a loop); left out of the layering
  })).min(1).max(20),
  steps: z.array(line(240)).min(1).max(9).optional(),  // the text of markers 1..n, shown as a numbered list
  legend: z.strictObject({ main: line(60), alt: line(60).optional() }).optional(),
});
```

**The layout model (`layoutDiagram`, pure, in `blocks`).** Both the gate (crossings) and the web (drawing) use it, so what is refused is exactly what would be drawn badly.

```ts
export type Orientation = "landscape" | "portrait";
export type DiagramLayout = {
  width: number; height: number;          // the viewBox: 720 wide in landscape, 360 in portrait
  boxes: { key: string; x: number; y: number; w: number; h: number; label: string[]; note: string[]; emphasis: boolean }[];
  wires: { from: string; to: string; points: [number, number][]; style: "main" | "alt"; back: boolean;
           label?: { text: string; x: number; y: number }; step?: { n: number; x: number; y: number } }[];
  zones: { key: string; label: string; x: number; y: number; w: number; h: number }[];
  layers: number; widest: number; crossings: number;
};
export function layoutDiagram(props: DiagramProps, orientation: Orientation): DiagramLayout;
```

1. **Graph.** The non-`back` edges form the graph, which must have no cycle (Kahn's algorithm).
2. **Layers.** A node's layer is 0 if nothing points at it, else the highest layer among its predecessors plus 1. With zones, they are laid out in list order along the flow: zone *z* starts at the layer after the last layer of zone *z − 1*, and a node's layer is at least its zone's start. So zones take consecutive, separate ranges of layers, as NODE 1 and NODE 2 do in the mock.
3. **Virtual nodes.** An edge that spans more than one layer gets one virtual node per layer it crosses.
4. **Order within a layer.** It starts from the nodes' list order, with each virtual node after its source. Then 4 barycenter sweeps (down, up, down, up); ties keep the previous position. The order with the fewest crossings seen is kept. The result is deterministic, so the agent controls the result by the order it lists nodes in.
5. **Crossings.** The standard count of crossings between each pair of neighbouring layers, virtual nodes included and back edges excluded.
6. **Coordinates.**
   - **Landscape:** layers are columns from left to right. With L layers, box width is `min(170, (688 − (L − 1)·36) / L)`. Nodes in a layer are centred vertically.
   - **Portrait:** layers are rows from top to bottom. With k nodes in a row, box width is `min(220, (328 − (k − 1)·14) / k)`. Zones become stacked bands, as in the mock's portrait SVG.
   - **Box height:** `22 + 18·labelLines + 15·noteLines`. Text wraps by character count, `floor((w − 16) / 7.5)` per label line at 13 px and `floor((w − 16) / 6.5)` per note line at 11 px, with at most 2 lines each and an ellipsis after that. No DOM measuring, so it runs on the server.
7. **Wires.**
   - Right-angled. In landscape a wire runs from the right side of the source to the left side of the target, with its bend in the middle of the gap. Portrait is the same, transposed.
   - Several wires on one side get evenly spread ports: port *i* of *n* sits at `(i + 1)/(n + 1)` along the side.
   - A long edge runs through its virtual nodes' positions.
   - A back edge runs outside the drawing: above it in landscape, down its right side in portrait.
   - A label sits on the middle segment with a background box. A step marker sits on the first segment.
8. All coordinates are rounded to 0.5.

**Reflow at phone width without two versions from the agent.** The web computes both orientations from the one `props` and draws two `<svg>`s; CSS shows one. Portrait is shown when the block's container is narrower than 640 px (`@container (max-width: 639px)`), landscape otherwise. The 720 px landscape viewBox is then drawn at 640 px or wider, so its 13 px labels never shrink below about 11.5 px. Both are inline SVG with a viewBox, so there is no layout shift.

Diagram rules (structure, in `blocks`; the size limits keep a diagram inside what the layout draws legibly at 360 px):

| Code | When |
|---|---|
| `duplicate_key` | two nodes or two zones with the same key |
| `duplicate_item` | the same `from → to` edge twice |
| `diagram_edge_unknown` | an edge names a node that does not exist |
| `diagram_self_edge` | an edge from a node to itself |
| `diagram_orphan` | a node with no edge |
| `diagram_cycle` | a cycle among the edges that are not `back` |
| `diagram_back_edge` | more than 2 back edges, or a back edge whose target's layer is after its source's |
| `diagram_zone` | zones given and a node with no zone or an unknown zone, or a node with a zone when there are no zones |
| `diagram_zone_order` | an edge (not `back`) from a later zone to an earlier one |
| `diagram_too_deep` | more than 6 layers |
| `diagram_too_wide` | a layer with more than 3 real nodes, or more than 4 nodes counting virtual ones |
| `diagram_crossings` | the computed order has more than 2 crossings (proposed). The message names the crossing edges and says "reorder the nodes or split the diagram" |
| `diagram_steps` | step markers that are not exactly 1..n each used once, or a `steps` list whose length is not n |

### `checkPage` additions

The rule layer runs, for each new block, the rules above and the existing reused ones: `block_topic_mismatch`, `ref_topic_mismatch` for the block's `why` and each item `why`, and `checkRules` and `reference_fails` (L10) for every playlist check. Messages start with their code, as before.

## 2. Gates

### Structure (in `packages/blocks`, `checkPage` and `checkDataset`)

| Code | Block | When |
|---|---|---|
| `duplicate_key` | playlist, drill, diagram, dataset | a key repeated within its block or dataset |
| `stop_outside_clip`, `stops_out_of_order`, `stops_too_close`, `stop_gap_too_long` | playlist `stops` | section 1 |
| `playlist_too_long` | playlist | more than 2,700 s of video |
| `clip_bad_range`, `clip_too_long` (reused) | playlist | each playlist clip; 900 s for `stops`, 360 s otherwise |
| `reference_fails`, `duplicate_options`, `duplicate_items`, `tolerance_too_wide` (reused) | playlist | every playlist check. **Reference answers in playlist checks pass their checkers** |
| `drill_next_unknown`, `drill_cycle`, `drill_unreachable`, `drill_path_too_long`, `drill_too_many_paths`, `drill_step_trivial`, `drill_hit_unknown`, `drill_rubric_unused`, `drill_best_not_full`, `drill_no_worse_path`, `drill_grade_mismatch`, `drill_time_order` | drill | section 1 |
| `diagram_edge_unknown`, `diagram_self_edge`, `diagram_orphan`, `diagram_cycle`, `diagram_back_edge`, `diagram_zone`, `diagram_zone_order`, `diagram_too_deep`, `diagram_too_wide`, `diagram_crossings`, `diagram_steps` | diagram | section 1 |
| `invalid_dataset`, `series_length_mismatch`, `axis_past_midnight`, `marker_outside_axis`, `dataset_too_large` | dataset (`study.putDataset`) | section 3 |

### Data (in `packages/study`, `gatePage` and `putDataset`)

| Code | Block | When |
|---|---|---|
| `source_unknown`, `source_not_on_page` (reused) | all three | every source ID a new block names (playlist clips and checks, the drill's `source`, the diagram's `source`, and the sources of drill cards) is known and listed in `Sources` |
| `source_tier` (reused) | all three | a playlist check, drill or diagram source that is not `primary`, or an anecdotal playlist clip source |
| `clip_not_youtube` (reused) | playlist | each playlist clip's source |
| `ref_unresolved` (reused) | playlist | an item `why` that does not resolve, with the same resolution rules as ST2 |
| `card_unknown`, `card_retired`, `card_topic_mismatch` (reused) | drill | each of `cards` |
| `dataset_unknown` | drill | `dataset` is not a `study_datasets` row |
| `series_unknown` | drill | a panel's `series` is not a series key of the dataset |
| `dataset_no_logs` | drill | `log: true` and the dataset has no log lines |
| `dataset_in_use` | (`putDataset`) | replacing a dataset that a stored page's drill uses (section 3) |

"Series lengths match the panel's time axis" is checked once, in `checkDataset` when the dataset is stored (`series_length_mismatch`). A dataset that a stored page uses cannot be replaced, so a drill can never point at a dataset whose series and axis disagree.

ST2's gates that follow every source a page uses grow with the new blocks:

- `evidence.ts` `namedIds`, which collects the source IDs a page uses (playlist clips and checks, the drill's source, the diagram's source, item `why` refs);
- `source_in_use` in `sources.ts`, which refuses a tier change a stored page needs: primary for playlist checks, drills and diagrams; not anecdotal for playlist clips;
- `retireCard` and `deleteCard`, which rewrite the page with a server revision: `deckCards` becomes `pageCards` (deck and drill cards), and `rewriteDecks` swaps or removes the ID in `Drill.cards` as it does in decks (a drill left with no cards stays);
- the web's Sources "uses" list: "playlist", "drill", "diagram".

All new codes go into `PAGE_REFUSALS`. `problem()` takes nothing else, and the existing test that reads both packages for codes thrown any other way covers them.

### Answer codes (`study.answer`, reason `bad_answer`, nothing recorded)

| Code | When |
|---|---|
| `item_unknown` | an `item` that names nothing in the block, an `item` missing where the block needs one, or an `item` sent to a `Check`, `Clip`, `Drill` or `Diagram` |
| `wrong_kind` (reused) | the answer's kind does not fit (a clip answer to a stop, a check answer to a plain item, any answer to a diagram) |
| `bad_choice` (reused) | a drill choice outside its step's options |
| `drill_unfinished`, `drill_past_end` | section 1 |

## 3. Data

### `study_datasets` (new)

| Column | Type | Notes |
|---|---|---|
| id | integer identity PK | |
| name | text not null unique | slug pattern, 3–60 characters; upsert key |
| title | text not null | 1–120 |
| kind | text not null | check in (`series`). ST5 adds `sql` and `shell` to the check |
| data | jsonb not null | the checked `seriesDataset`, stored exactly as sent |
| created_by | text not null | `StartedBy` |
| created_at, updated_at | timestamptz not null default now() | |

The `series` data (`packages/blocks/src/dataset.ts`, strict):

```ts
const clockSec = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/);
export const seriesDataset = z.strictObject({
  axis: z.strictObject({ start: clock, stepSeconds: z.number().int().min(10).max(3600), points: z.number().int().min(6).max(240) }),
  series: z.array(z.strictObject({ key: itemKey, label: line(40), unit: line(12),
                                   values: z.array(z.number()).min(6).max(240) })).min(1).max(8),
  markers: z.array(z.strictObject({ at: clock, label: line(32) })).max(6).optional(),   // "deploy 13:58"
  logs: z.array(z.strictObject({ at: clockSec, level: z.enum(["debug", "info", "warn", "error"]),
                                 from: line(64), text: line(300) })).max(40).optional(),
});
export function checkDataset(kind: "series", input: unknown):
  { ok: true; data: SeriesDataset } | { ok: false; problems: PageProblem[] };
```

| Code | When |
|---|---|
| `invalid_dataset` | any schema issue (`z.number()` refuses NaN and Infinity) |
| `series_length_mismatch` | a series' `values.length ≠ axis.points` |
| `axis_past_midnight` | `start + stepSeconds × (points − 1)` passes 23:59:59 (the scenario's clock has no dates) |
| `marker_outside_axis` | a marker before the axis start or after its end |
| `duplicate_key` | two series with the same key |
| `dataset_too_large` | `JSON.stringify(data)` longer than 64,000 characters, the same as `STUDY_PATCH_VALUE_MAX` |

How a drill panel uses a dataset:
- `Drill.dataset` is the row ID, and `panels[].series` is a series key in it.
- The panel draws that series over the dataset's axis. Its large number is the series' last value with its unit. Its time labels are the axis start, the markers, and the axis end.
- `log: true` draws the dataset's log lines.
- The data is made up for the drill, and the page says so in small print under the panels: "Scenario data, made up for this drill."

Who may write: every caller (L16). There is no daily cap on datasets (proposed): they do not reach the review queue, and their size is bounded. There is no delete in ST4.

### Attempts: no new table (proposed)

Drill runs and playlist answers fit `study_attempts` with one new column:

| Change | Detail |
|---|---|
| new column `item` | `text not null default ''`; check `item = '' or (item ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(item) <= 32)` |
| unique index | `(session_id, page_id, block_key, item) where session_id is not null`, replacing `(session_id, page_id, block_key)` |
| `kind` check | adds `drill`: (`choice`, `numeric`, `order`, `clip`, `drill`) |
| `duration_ms` check | `between 0 and 1800000` (a drill or a stops clip can take longer than 5 minutes); reviews keep 300,000 |

What a row records:

| Answer to | `block_key` | `item` | `kind` | `answer` | `correct` | `detail` |
|---|---|---|---|---|---|---|
| a `stops` stop | the playlist | the stop key | the check's kind | the `Answer` | the verdict's | the `Verdict` |
| a `per-clip` check | the playlist | the check key | the check's kind | the `Answer` | the verdict's | the `Verdict` |
| a `plain` tick or untick | the playlist | the item key | `clip` | `{ watched }` | null | null |
| a drill run | the drill | `''` | `drill` | `{ choices }` | `score === max` | the `DrillVerdict` |
| a `Check` or `Clip` (unchanged) | the block | `''` | as in ST2 | as in ST2 | as in ST2 | as in ST2 |

- **Idempotency, as ST2's `pass`.** A retry with the same session and item hits the unique index and returns the stored result. Within a session, each stop, check or plain item is recorded once, and a drill is run once. "Run it again" is offered only on the drill's own screen outside a session, where each run is a new row.
- **AI answers are not recorded** ("Built differently" 16). An AI caller gets the verdict (a drill's full `DrillVerdict`) with `recorded: false` and `attemptId: null`. That is what the skill's self-test uses.
- `latestAttempts` becomes `distinct on (page_id, block_key, item)` and returns `item`. Every consumer keys results by `attemptKey(block, item)`. For the existing blocks `item` is `''`, so their keys do not change.

### Migration

The latest on main is `0031_study_keys.sql`, so ST4 takes **`0032_study_st4.sql`**, generated by `drizzle-kit generate` (everything above can be said in Drizzle): create `study_datasets`; alter `study_attempts` (column, index, the two checks). It is journal idx 32, and is **renumbered at merge** if another branch takes 32 first.

`ADD COLUMN ... DEFAULT ''` does not rewrite the table on Postgres 11 or later. Rehearse it as ST2 did: dump, restore into a copy, migrate the copy, check it, then migrate the real database, with Yuri's go-ahead (merging is the go-ahead). It is reversed by dropping `study_datasets`, the column, the new index and the journal row, recreating the old index and restoring the old checks.

`packages/store/src/migrate.ts`: `READONLY_EXCLUDED` gains `study_datasets` with every column (`id`, `name`, `title`, `kind`, `data`, `created_by`, `created_at`, `updated_at`), and `study_attempts` gains `item`. `migrate.test.ts` lists the new table.

## 4. Session and mastery

### Time estimates (added to `MINUTES` in `session.ts`, proposed)

| Item | Minutes |
|---|---|
| `stops` playlist (the whole clip) | `(end − start)/60 + Σ MINUTES[stop.kind]` |
| `per-clip` item (one clip and its checks) | `(end − start)/60 + Σ MINUTES[check.kind]` |
| `plain` item | `(end − start)/60 + 0.5` (as a `Clip`) |
| drill | `1 + 1.5 × (decisions on its longest run)`; three decisions give 5.5, the mock's "about 6 minutes" |

### What enters `nextSession` (proposed)

- **Video items:** a `Clip`, a `stops` playlist, a `per-clip` item and a `plain` item. All share ST2's allowance of one per whole 12 minutes (`floor(minutes/12)`): none in 5 minutes, one in 12, two in 30.
  - A `stops` playlist is offered while it has an undone stop. A session that resumes it starts at its first undone stop; answered stops show as done.
  - A `per-clip` playlist offers only its current item (`playlistState.current`), one per session. Across sessions it resumes at the first item whose checks are not all answered, read from attempts. A new page version keeps progress for unchanged keys. An item whose checks get new keys counts as not done.
  - A `plain` playlist offers its current item (the first not watched), one per session.
  - A playlist that is fully done is not offered again. Its checks still count toward mastery, and the topic page can replay it.
- **Drill:** at most one per session, and only when `minutes ≥ 12`. It is offered when:
  - it has no finished run by Yuri;
  - or its latest run scored below full and is more than 2 days old (`DRILL_RETRY_DAYS`);
  - or its latest run scored full and is more than 30 days old (`DRILL_REFRESH_DAYS`).
- **Order within a topic's material:** new cards, then the drill, then video items in page order, then the check groups of ST2 (wrong, untried, stale). Picking stays greedy: an item that does not fit is skipped. The 60% due-card cap of ST2 ("Built differently" 20) and its "room for material" pass include the new items unchanged.
- **Drill cards (Problem 4):** a live new card that is listed in a `Drill.cards` and in no `Deck` is offered as a new card, after that topic's deck cards and within the same caps, only once the drill has a finished run by Yuri (`SnapshotTopic.drillsDone`). Its chips are the drill's.

Snapshot changes (`snapshot.ts`):
- `latest: Map<attemptKey, BlockResult>`, with `BlockResult = { correct, at, watched?: boolean, score?: { score: number; max: number } }`;
- `watched` is folded into `latest`;
- `drillsDone: Set<blockKey>`.

`SessionItem` gains two kinds (in `session.ts` and the contract):

```ts
| { kind: "playlist"; topic; pageVersion; block; props: PlaylistProps;
    part: { mode: "stops" } | { mode: "per-clip" | "plain"; item: string };
    videoIds: Record<string, string | null>;   // "clip" for stops, item keys otherwise
    sources: SourceRow[]; why: Chip[]; done: string[] }
| { kind: "drill"; topic; pageVersion; block; props: DrillProps; dataset: SeriesDataset;
    cards: SessionCard[]; source: SourceRow | null; why: Chip[];
    last: { score: number; max: number; at: Date } | null }
```

The `why` of a per-clip or plain part is the item's chip when the item has its own `why`, else the block's, plus the interview chip by ST2's rule.

### Mastery (proposed)

`masteryOf(cards, checks, drills, now)`:
- **Checks:** the Check blocks plus every playlist check, stops and per-clip alike. Each adds 1 to the denominator, and 1 to the numerator when its latest attempt is right.
- **Drills:** each adds 1 to the denominator, and its latest run's `score / max` to the numerator. A drill with no run adds 0 and is not evidence: mastery stays null when nothing else is.
- **Plain playlists, Clips and diagrams** do not count.
- "Evidence" is any reviewed card, any check attempt or any drill run.
- `checkResults` becomes `pageResults(page, latest) → { checks: (boolean | null)[]; drills: (number | null)[] }`, used by `topicMastery`, the snapshot and `progress`.

`study.progress.failedChecks` items gain `item?: string`, and playlist checks whose latest answer was wrong are listed with the playlist block and the item key. `study.home.previews` gain `drills: number`; `clips` counts every video item.

### Tests that pin it (slice 2)

- `masteryOf`: a drill at 3 of 4 with no other evidence gives `0.75 / 1`; a drill with no run plus one wrong check gives `0 / 2`; drills with no run alone give null; playlist checks count like Check blocks.
- `nextSession(5)` holds no drill and no video item. `nextSession(12)` holds at most one drill and one video item. `nextSession(30)` holds at most one drill and two video items.
- **Stops:** offered while a stop is undone; not offered after every stop is answered (one wrong included).
- **Per-clip resume:** answer item 1's checks in session A, and session B offers item 2 only. A new page version that changes item 2's check keys still offers item 2. Item 3 is never offered before item 2 is done.
- **Plain:** after item 1 is ticked, item 2 is offered; an untick (`watched: false` as the latest) offers item 1 again.
- **Drill cadence:** with no run it is offered; with a 2 of 4 run 1 day old it is not; at 3 days old it is; with a 4 of 4 run 10 days old it is not; at 31 days old it is.
- **Drill cards:** a card in a drill and in no deck is not offered before a finished run, and is offered after one. A card that is also in a deck is offered either way.
- The same snapshot gives the same items.

## 5. Operations

| Operation | Effect | Route | Input | Output | Who |
|---|---|---|---|---|---|
| `study.putDataset` (new) | write | POST `/study/datasets` | `{ name, title, kind: "series", data }`; `data` is a JSON flag in the CLI | `{ dataset: DatasetView }` | every caller (L16) |
| `study.listDatasets` (new) | read | GET `/study/datasets` | `{ kind? }` | `{ datasets: DatasetSummary[] }` | every caller |
| `study.answer` (changed) | write | as ST2 | adds `item?: itemKey`; `answer` adds `{ kind: "drill", choices: int[] (1–10) }`; `durationMs` up to 1,800,000 | `verdict` adds `DrillVerdict` | as ST2: AI callers answered, not recorded |
| `study.getPage` (changed) | read | as ST2 | — | `StudyPage` adds `datasets: Record<id, DatasetView>` (the drills' datasets); `videoIds` and `lastAttempts` keyed by `attemptKey` (`"<block>#clip"` for a stops clip, `"<block>#<item>"` for items); `lastAttempts` values add `watched?` and `score?` | as ST2 |
| `study.nextSession` (changed) | read | as ST2 | — | `items` add `playlist` and `drill` | as ST2 |
| `study.home`, `study.progress` (changed) | read | as ST2 | — | `previews.drills`; `failedChecks[].item` | as ST2 |
| `study.catalog` (changed) | read | as ST2 | — | adds `datasetSchema: z.toJSONSchema(seriesDataset)` | as ST2 |

- `DatasetView` is `{ id, name, title, kind, data, createdBy, createdAt, updatedAt, usedBy: string[] }`, where `usedBy` holds the topic slugs whose current page uses the dataset.
- `DatasetSummary` is the same without `data`, plus `points`, `series` (the keys) and `logs` (a count).

**`study.putDataset` effects.**
- An unknown name inserts a row.
- A known name replaces `title` and `data` only when no current page's drill uses the row (`dataset_in_use` otherwise: put it under a new name and point the drill at it).
- The `kind` of an existing row never changes (`invalid_dataset`).
- Refusals use reason `dataset_refused` with every problem, all or nothing, in the shape ST2 uses for `cards_refused`.
- A request is at most 64,000 characters of `data` (`dataset_too_large`), inside the existing 2 MB cap on `/api/study/`.

**No `study.drillStep` or `study.finishDrill` (recommended).** The consequences are in the block's props, so the page runs the steps with no server round trip. The run is one `study.answer` with all its choices at the debrief, graded by `gradeDrill` on the server, the same function the page uses (L11). A run abandoned halfway records nothing. A drill is short (at most 6 decisions), and the session's `localStorage` keeps the choices made so far through a reload.

**`study.answer` dispatch:**

| Block | `item` | `answer.kind` | Graded by |
|---|---|---|---|
| `Check` | none | choice, numeric, order | `gradeCheck` (unchanged) |
| `Clip` | none | clip | — (unchanged) |
| `Playlist` `stops` | a stop key | the stop's check kind | `gradeCheck(stop, answer)` |
| `Playlist` `per-clip` | a check key | that check's kind | `gradeCheck(check, answer)` |
| `Playlist` `plain` | an item key | clip | — |
| `Drill` | none | drill | `gradeDrill` |
| `Diagram`, `Summary`, `Deck`, `Sources` | — | — | `wrong_kind` |

`contract.test.ts`'s list of every operation gains the two new ones. MCP, chat and the CLI pick them up from the contract. A `StudyRef` to a playlist, drill or diagram block resolves as any block does (ST3) and draws as a link.

## 6. Web

### Files (`apps/web/src/pages/study/`)

| File | Holds |
|---|---|
| `playlist.tsx` (new) | `PlaylistBlock` (topic page) with `StopsPlayer`, `PerClipList` and `PlainList`; `PlaylistPart` (a session item) |
| `youtube.ts` (new) | `loadYouTubeApi()`, `VideoFrame`, the controller |
| `drill.tsx` (new) | `AlertStrip`, `Panels` (with `Sparkline`), `LogExcerpt`, `DrillRun` (the steps, the timeline, the debrief), `DrillLauncher` (the compact block on the topic page) |
| `StudyDrill.tsx` (new) | the drill's own screen at `#study/drill/<slug>?block=<key>`, on the wide `st-page` (1,120 px), as `drill.html` |
| `diagram.tsx` (new) | `DiagramBlock`: both SVGs from `layoutDiagram`, the legend, the numbered step list, and a visually hidden list of edges ("pod A → veth (step 1)") for screen readers |
| `StudyBlocks.tsx` | `Playlist`, `Drill` and `Diagram` components in the registry; `PageData` adds `datasets`; Sources "uses" gain the new blocks |
| `StudySession.tsx`, `session.ts` | the `playlist` and `drill` items; `ItemResult` adds `{ kind: "playlist"; answered: number; right: number }` and `{ kind: "drill"; score; max; choices }`; `keyAction` for both; a drill's choices so far are kept in the stored session |
| `study.css` | brought over from `mocks.css` with the `st-` prefix: diagram (671–692), rubric (719–723), drill (732–821), the `.term` log (638–646), playlist (915–990), and their container and media rules |
| `App.tsx`, `route.ts` | the route `part === "drill"` |

### The drill

- **On the topic page** the `Drill` block is the compact launcher from `catalog.html`: the alert strip ("PAGE · CheckoutLatencySLOBurn"), "3 decisions · rubric of 4", the last score if there is one, and "Start the drill", which opens the drill's own screen. The topic page is 800 px wide, too narrow for the mock's two columns.
- **The drill screen and the session** draw `drill.html`:
  - the alert strip;
  - the panels, three in a row when the container is 640 px or wider, and compact rows below that (label and value on the left, the sparkline beside them; mocks.css 758–768);
  - the log excerpt, which scrolls sideways inside itself;
  - the step with its choices and consequences;
  - the timeline: a sticky side column when the container is 860 px or wider, a strip above the decision below that.
- **Timeline with branching:** it lists the steps visited so far and the current one, with the strip's columns being `repeat(min(n, 4), 1fr)`. The eyebrow says "Decision k". The page header says "3 decisions" when every run has the same length and "3 to 4 decisions" otherwise.
- **Consequences** share one grid cell (mocks.css 795–806), so a step is as tall before the answer as after it.
- **Pinned actions:** "Next decision" or "See the debrief" sits in a sticky dock at the bottom on a phone (`@media (max-width: 640px)`, mocks.css 811–821). In the session the player's `.st-dock` holds it.
- **Debrief:**
  - the score "N of M";
  - each rubric rule ticked or not, with its `yes` or `no` line;
  - "Added to your deck", listing the drill's cards (front, and "already in your deck" for cards that are in a deck);
  - on the drill screen, "Back to the topic" and "Run it again"; in the session, "Continue".

  The page draws the verdict from `gradeDrill` at once. The server's verdict from the same function is what is recorded.
- **Sparkline:** a pure `sparkPath(values, min, max)` on a 300 × 64 viewBox with `preserveAspectRatio="none"` and `vector-effect: non-scaling-stroke`. The threshold is a dashed line, markers are vertical warn-coloured lines, and the line is drawn in the bad colour when its last value is past the threshold on the `badWhen` side. The panel height is fixed at 64 px (44 px in rows), so there is no shift.

### The playlist

- **`stops`** (on the topic page and as a session item):
  - The frame keeps the clip's `aspect-ratio: 16/9`.
  - Under the frame is our own stop strip, a track with the dots at `(at − start)/(end − start)`: 16 px dots with a 44 px hit area (`::after` with an inset of −14 px).
  - On a container under 560 px, only the current stop's time label is shown. The track's pointer handler picks the nearest stop within 22 px, so neighbouring targets never steal a tap.
  - Dots after the first undone stop are disabled. Below the strip is the question of the open stop: "Stop k of n · 10:20", the choices or input, the explanation (reserved with `visibility: hidden`), and "Continue the video". At the end: "k of n right".
- **`per-clip`:**
  - the progress bar and "2 of 5 done, 31 minutes left";
  - the list (`.st-pl-item` in its states done, now, next and locked). The current item opens its plain iframe (no player API needed) and its checks below.
  - `.st-pl-state` has `min-width: 9.5em` on containers 560 px or wider, so a badge changing from "Up next" to "Ready to play" moves nothing.
- **`plain`:**
  - The list with a tick per item: 28 px, with a 44 px hit area and 32 px on a phone, as mocks.css 974–990.
  - "Play all, 28 minutes" plays the first unwatched item in a frame above the list. With the API, when a clip reaches its end the next one loads and the finished one is ticked. Without the API, the button reads "Next clip" after the first one.

### Driving the video for `stops`

- **Loading.**
  - `loadYouTubeApi()` is a module singleton, called the first time a `stops` player mounts (never on page load, never for a `Clip`, `per-clip` or `plain` item without "Play all").
  - It appends one `<script src="https://www.youtube.com/iframe_api" async>` and chains any existing `window.onYouTubeIframeAPIReady`.
  - It resolves with `window.YT` when ready, or with `null` after the script's `onerror` or 8 seconds.
- **Privacy-enhanced domain.**
  - The page renders the iframe itself: `https://www.youtube-nocookie.com/embed/<id>?start=<start>&end=<end>&rel=0&playsinline=1&enablejsapi=1&origin=<location.origin>`, with ST2's attributes (`referrerPolicy="strict-origin-when-cross-origin"`, no autoplay).
  - The controller is `new YT.Player(iframeElement, { events: { onReady, onStateChange, onError } })`, attached to that existing iframe.
  - If attaching to a nocookie iframe fails, the fallback is `new YT.Player(div, { host: "https://www.youtube-nocookie.com", videoId, playerVars: { start, end, rel: 0, playsinline: 1 } })`. The first commit of slice 3 checks which of the two works.
  - Only the API script comes from `www.youtube.com` (Problem 8).
- **Pausing at a stop.**
  - While the state is PLAYING, a 250 ms interval reads `getCurrentTime()`.
  - When `t ≥ at − 0.25` for the first undone stop, it calls `pauseVideo()`, opens that stop's question and moves focus to its heading.
  - "Continue the video" calls `playVideo()`, which the click allows.
  - Seeking forward past an undone stop pauses and opens that stop; it does not seek back.
  - The strip's head follows the current time.
  - The interval is cleared on pause, on unmount, and while the tab is hidden.
- **When the API is blocked or the video cannot play.** The questions never depend on the video. The order rule (answer stop k before stop k + 1) is the same with or without a player; the player only opens a question at the right moment.
  - **`loadYouTubeApi()` gives null** (an ad blocker, a network rule, offline): the plain nocookie iframe still plays. A one-line note says: "The video will not pause by itself here. Answer each question when the talk reaches its time." The strip has no head, and the dots open questions in order.
  - **`onError`** (2, 5, 100, 101 or 150: a bad ID, an HTML5 error, removed, embedding not allowed): the frame shows "This video cannot play here." with a link to `https://www.youtube.com/watch?v=<id>&t=<start>s`, in the frame's fixed 16:9 box. The questions stay answerable.
  - **No video at all** (the source is not a video address): ST2's "not a YouTube video" message, with the questions still answerable.

### No layout shift, keyboard and touch

- **No layout shift:**
  - the drill's consequences share one grid cell;
  - explanations are reserved;
  - Check, Continue and Next share one grid cell;
  - frames have a fixed aspect ratio;
  - sparklines and SVGs have fixed or viewBox sizes;
  - the playlist state column has a minimum width.

  The plan's scripted no-shift check runs on answering a stop, answering a drill step, and ticking a plain item.

| Item | Keys | Touch |
|---|---|---|
| drill step | A–D or 1–4 choose; Enter for the next decision or the debrief | tap; the dock is pinned |
| stops | Space plays or pauses (only when the API is live); A–F or 1–6 answer; Enter continues the video; ← and → move between enabled dots when the strip has focus | tap the nearest dot; 44 px targets |
| per-clip | A–F answer; Enter for the next check, then the next item | tap |
| plain (session) | Enter "I watched it"; S skips | buttons |
| plain (topic page) | Tab to a tick, Space toggles | a 44 px tick target |
| diagram | none: it is static, with the hidden edge list for screen readers | — |
| any | Esc ends the session, as in ST2 | ✕ |

Every playlist and drill has ST2's "Flag" button (a block flag).

## 7. The skill

### `SKILL.md` gains

- **Order of calls:** `study_putSources` → `study_setDemand` → `study_putDataset` (drills) → `study_addCards` (the drill's cards included) → `study_putPage` or `study_patchPage`.
- **Step 3, picking the work:**
  - A drill fits a topic with demand for incident response, on-call, debugging or SLOs.
  - A diagram fits any page whose topic is a path, a pipeline or a control loop.
  - A playlist is written only under the transcript rules (L29): `stops` and `per-clip` need transcripts; `plain` does not.
  - **Budget:** add drills, playlists and diagrams to existing pages with `study_patchPage` (no page cap). A drill's cards count toward the day's 20.
  - With the YouTube bot check still in place, a run writes no `stops` or `per-clip` playlist and says so once in the report.
- **Step 5, the fact check:**
  - The fresh agent also gets each drill's rubric lines, each consequence's general claim (the mechanism, not the scenario's numbers), the diagram's nodes, edges and step lines, and the cited source text.
  - Anything it cannot confirm with a quote is rewritten or dropped.
  - Scenario-specific numbers (times, percentages) are checked for consistency against the dataset instead, by the writing agent.
- **Step 7, self-test:**
  - **Every playlist check:** `study_answer { topic, block, item: <stop or check key>, answer }`, with the reference answer (must be right) and one plausible wrong answer (must be wrong), as for checks.
  - **Every drill:** walk the best run, `study_answer { topic, block, answer: { kind: "drill", choices: <the good option at each step> } }`, which must give `correct: true` and `score == max`. Walk one bad run (a `bad` option at the first step, then the good ones), which must give `score < max`. The `path` must be the steps the agent intended.
  - A drill that fails either is removed with `study_patchPage` and logged.
  - Diagrams have no self-test. A `diagram_crossings` refusal is fixed by reordering nodes, or by splitting the diagram.
- **Hard limits** gain: never use cookies or a login for YouTube; a plain item with no transcript uses the publisher's words only.

### `writing.md` gains

**Drill.**
- **Where a scenario comes from.**
  - The incident chapters of the Google SRE books: *Site Reliability Engineering* ch. 12 "Effective Troubleshooting", ch. 13 "Emergency Response", ch. 14 "Managing Incidents" (the worked incident in that chapter is a good model of roles and communication), ch. 15 "Postmortem Culture"; *The Site Reliability Workbook* ch. 5 "Alerting on SLOs" (burn rates such as 14.4) and ch. 9 "Incident Response" (its case studies).
  - Or a published postmortem from a company's own engineering blog, which is primary under `sources.md`.
  - Cite it as the drill's `source`.
  - The story may change names and numbers. The mechanism (what fails, why a move helps or hurts) must be the source's.
- **Alert and data.**
  - Write the alert as a real page (a rule name, a burn rate, the SLO in one sentence).
  - Build the dataset so that it tells the same story: series of 30 to 120 points around the incident, a marker at the change that caused it, and log lines that a responder would really see (pod names, a timeout with a duration).
  - The panel's last values must match what the alert and the steps say. Check it before sending.
- **Decisions.**
  - 3 or 4 decisions on the main run; branch only where a bad move really changes what happens next (a failover that causes its own outage).
  - Options are moves real engineers make under pressure (dig into traces, scale up, restart the database, roll back, wait). Never a joke option.
- **Consequences.**
  - Say what happens next, with the mechanism and its cost: "Worse. Six pods open more connections to a pool already at 100 of 100; queueing grows and p99 climbs to 1.4 s."
  - Not a verdict ("Wrong, you should have rolled back.") and not a lecture.
  - Grades: `good` (the source's recommended move), `meh` (reasonable but slow or incomplete), `bad` (it makes things worse).
- **Rubric.**
  - 3 to 5 rules taken from the source's own principles: mitigate before you diagnose; declare and communicate; check recent changes; roll back when you can; confirm recovery against the SLI before closing.
  - Each rule `needs` the tags of the moves that show it. A `bad` move must cost a rule, and good moves must earn every rule (the app refuses otherwise).
  - `yes` and `no` say what Yuri did, in one sentence.
- **Cards.** At most 5, facts the drill teaches, from the primary source, added with `study_addCards` first. "At a 14.4× burn rate, what share of a 30-day budget goes in one hour?"
- **Bad examples:**
  - every option leading to the same consequence;
  - a rubric rule no move can meet;
  - a dataset whose numbers contradict the alert;
  - a scenario invented with no source.

**Diagram.**
- Use one when the order of parts matters (a packet path, a request through services, a pipeline, a reconcile loop). Not for lists or hierarchies.
- Labels of at most 24 characters, using the system's own names. A note for an address or a port.
- At most 3 nodes per layer and 6 layers. List nodes in reading order, which is how the page orders them.
- Zones for hosts, nodes or regions, in flow order.
- `alt` for "what the client thinks" against the real path, with a legend.
- Step markers with a `steps` line each, written from the source.
- Its `source` is primary.
- Bad: a node with no edge; one box per paragraph of text; a diagram that repeats the summary.

**Playlist.**
- **`stops`** (transcript needed):
  - one clip of at most 15 minutes;
  - a stop where the talk has just made a point (from the transcript's timestamps), no more than 6 minutes apart, at least 20 seconds apart;
  - each question answerable from what was just said and backed by a primary source on the page.
- **`per-clip`** (transcript needed): 2 to 8 clips of at most 6 minutes that build on each other, 1 to 3 questions per clip.
- **`plain`:** a short watch list for a topic with no questions. With no transcript, each item is a whole video or a publisher's chapter of at most 6 minutes, and its title and takeaway are the publisher's own words.
- Keys stay stable across versions.

## 8. Slices

### Slice 1: blocks, datasets, gates and answers (server, no UI)

Files:
- `packages/blocks/src/{page,answers,rules,index}.ts`; new `playlist.ts`, `drill.ts`, `diagram.ts`, `dataset.ts`; tests beside each.
- `packages/study/src/`:
  - `tables.ts` (`studyDatasets`, `item`, checks, index);
  - new `datasets.ts`;
  - `pages.ts` (gates, `datasets` and keyed `videoIds` and `lastAttempts` in `getPage`, `rewriteDecks` over drill cards);
  - `page-document.ts` (`pageCards`);
  - `evidence.ts` (`namedIds`);
  - `sources.ts` (`source_in_use`, `videoOf`);
  - `cards.ts` (delete and retire through `pageCards`);
  - `attempts.ts` (dispatch, `item`, drill);
  - `mastery.ts` (`latestAttempts` by item);
  - `fixtures.ts` (a dataset `checkout-latency` with 3 series, a marker and 4 log lines; a playlist per mode; a three-decision drill with a rubric of 4 and 2 cards; a diagram with zones);
  - `index.ts`; tests.
- `packages/store/`: `drizzle/0032_study_st4.sql`, `meta/_journal.json` and snapshot, `src/migrate.ts`, `migrate.test.ts`.
- `packages/contract/src/study.ts`, `contract.test.ts`.
- `apps/api/src/router/study.ts`, `study.test.ts`, `test-db.ts` (`TABLES` gains `study_datasets`).

Tests:
- `checkPage` accepts the fixture page with all three blocks and returns the input itself. JSON Schemas of `checkProps` and `clipProps` are unchanged by the split.
- One test per new structure code, each listed in section 2. Also `reference_fails` on a stop check and on a per-clip check, and `clip_too_long` at 901 s for `stops` (900 accepted) and at 361 s for a per-clip item.
- **The three playlist modes (done when):**
  - each mode's fixture passes;
  - a `stops` playlist with a check field under `items`, a `plain` item with `checks`, and a `per-clip` item without `checks` are each `invalid_block`;
  - `playlistState` for each mode: nothing done, part done, all done, per-clip locking;
  - `study.answer` records a stop answer and a per-clip check answer with their `item`, and a plain tick and untick;
  - a retry with the same session and item records once; two stops in one session record two rows;
  - `item_unknown` on a missing, foreign or extra item; `wrong_kind` on a clip answer to a stop;
  - an AI caller's playlist answer returns the verdict, `recorded: false`.
- **The three-decision drill (done when):**
  - `drillPaths` lists every run with its score;
  - `bestPath` gives full marks;
  - `gradeDrill` on the best run gives `4 of 4` with every rule met and the path of the three steps;
  - on a run with a `meh` first move it gives `3 of 4` with "Check recent changes" not met;
  - `bad_choice`, `drill_unfinished` and `drill_past_end`;
  - a branching fixture where the `bad` "restart Postgres" option leads to an extra step;
  - `study.answer` with the best run from the page records one `drill` attempt (`correct: true`, `detail.score: 4`), and from MCP returns the same verdict with `recorded: false`.
- **Diagram:**
  - `layoutDiagram` is deterministic and gives no crossings for the fixture in both orientations;
  - a crafted K2,2-like case gives exactly the expected crossing count and is refused at 3;
  - zones occupy consecutive layer ranges;
  - portrait box widths follow the formula for k = 1, 2, 3;
  - a back edge is routed outside and not counted.
- **Datasets:**
  - `putDataset` stores, replaces when unused, and refuses `dataset_in_use`, each `dataset_refused` code, and a kind change;
  - `listDatasets` gives `usedBy`;
  - the page gates `dataset_unknown`, `series_unknown` and `dataset_no_logs`;
  - the source and card codes on the new blocks;
  - `source_in_use` for a diagram's source;
  - `retireCard` with `replacedBy` swaps a drill card with a new revision.
- **Router:** a `dataset_refused` comes back as 400 with every problem; MCP lists `study_putDataset` and `study_listDatasets`.
- `pageWritingRules()` names every new code; `exampleDataset` passes `checkDataset`; `examplePage` (now with a diagram) passes `checkPage`.
- `drizzle-kit generate` run again produces no diff.

### Slice 2: session, mastery, progress, home, and the skill

Files:
- `packages/study/src/{snapshot,session,mastery,progress,home}.ts` with tests;
- `packages/contract/src/study.ts` (`SessionItem`, `previews`, `failedChecks`);
- `apps/api/src/router/study.ts` (`toSession`);
- `.agents/skills/study-update/{SKILL.md,writing.md,sources.md}` (section 7; `sources.md` gains L29 under "Clips and transcripts");
- the plan: L29 and the Problem 2 cap, added as proposed amendments.

Tests: every test under "Tests that pin it" in section 4. **The drill's debrief adds its cards (done when):** before a finished drill run, `nextSession(12)` does not offer the drill-only card; after `study.answer` with the best run from the page, it does, while a run from MCP changes nothing.

### Slice 3: web

Files: `apps/web/src/pages/study/{playlist,drill,diagram,StudyDrill}.tsx`, `youtube.ts`, `StudyBlocks.tsx`, `StudySession.tsx`, `session.ts`, `study.css`, `apps/web/src/{App.tsx,route.ts}`, `apps/web/src/study.test.tsx`, `pages/study/session.test.ts`, `scripts/study-seed.ts` (seeds the dataset and the new fixture blocks).

Tests (`bun test` with happy-dom):
- **Stops:** the strip renders one dot per stop at the right left offset. Only the first is enabled. Answering it enables the second and calls the answer handler with `item`.
- **Stops with no player:** `loadYouTubeApi` is stubbed to null; the note shows and every question can be answered in order.
- The stops iframe address is on `youtube-nocookie.com` with `enablejsapi=1`, `origin`, `start` and `end`, and no autoplay.
- **Per-clip:** item 3 shows "Locked" until item 2's checks are answered.
- **Plain:** a tick toggles `aria-pressed` and sends `{ kind: "clip", watched }` with `item`.
- **Drill:**
  - a consequence becomes visible only after a choice;
  - the consequence cell exists before the choice;
  - the debrief shows "4 of 4" for the best run and lists the cards;
  - the answer handler gets `{ kind: "drill", choices }` once.
- **Diagram:** two SVGs with the same number of boxes; the portrait viewBox is 360 wide; the hidden edge list names every edge.
- `parseHash("#study/drill/incident-response?block=checkout")`.
- `keyAction` for the drill and stops items.
- A stored session resumes a drill at its step with the choices made so far.

**By hand in the browser**, on a throwaway database seeded by `scripts/study-seed.ts`, at 390, 768 and 1280 px, with `agent-browser` shots of each:

1. **Topic page:** the three playlists, the drill launcher and the diagram. The diagram is portrait at 390 and landscape at 1280; at 768 it follows the 640 px container rule (state which one shows).
2. **Drill screen:**
   - walk the best run: 4 of 4, with the cards listed;
   - run it again with a bad first move: the consequence is red, the score is below full;
   - the timeline is a strip at 390 and 768, and a side column at 1280;
   - the panels are rows at 390 and three across at 1280;
   - the dock is pinned at 390.
3. **Stops with the API live:** the video pauses at stop 1 and its question opens; Continue plays on to stop 2.
4. **Stops with the API blocked** (block `www.youtube.com/iframe_api` with agent-browser's network routing): the note shows, and all stops can be answered.
5. **A video that cannot be embedded** (a known embedding-disabled ID in a throwaway fixture): the message and link show, and the questions still work.
6. **A 30-minute session** holding a drill and a playlist part, run end to end at 390 and 1280.
7. **The scripted checks:** no page scrolls sideways; answering a stop, a drill step or a tick moves no element; every stop dot and tick has a hit area of at least 44 px (`elementFromPoint` 20 px from its centre lands on it).

Every slice ends with `bun run typecheck`, `bun run lint` and `bun run test` passing, and a fresh session's review. `AGENTS.md`'s status line is updated in slice 3. The `www.youtube.com/iframe_api` script is recorded under Rules as proposed.

## 9. Open questions for Yuri

1. **A plain playlist of videos with no transcript.** Since YouTube refuses subtitle fetches today, should the update be allowed to list short videos (whole videos or chapters, six minutes or less) under their own titles and descriptions, with no questions? Recommended: yes, for plain playlists only. Questions about what a talk says still need its transcript.
2. **Longer talks with questions at stops.** May a stops playlist run up to 15 minutes, as long as a question comes at least every six minutes? Recommended: yes. The mock's 6:20 clip would otherwise be refused, and the stops break up the watching.
3. **Pausing the video at each stop.** This loads YouTube's player script from youtube.com (the video itself stays on the privacy-enhanced domain). The alternative is to show the questions beside a plain video. Recommended: pause. When the script is blocked, the questions still work beside the plain video.
4. **How often a drill comes back.** Recommended: a drill you finished below full marks returns two days later, and one you aced returns after 30 days; never more than one drill per session, and none in a 5-minute session.
5. **Drill cards held back until you finish the drill.** Recommended: yes. A card listed only by a drill appears in your reviews after your first run, so the drill comes before the cards that sum it up.

## Not in ST4

- the `sequence` diagram layout;
- deleting datasets;
- SQL and shell datasets (ST5);
- video hosts other than YouTube;
- drawing a `StudyRef`'s item inline in the chat;
- recording a drill run abandoned halfway;
- re-offering the wrong checks of a finished playlist in sessions.

## Built differently

Slices 1 and 2 are built for **drills, diagrams and datasets only**, on the `study-st4` branch (2026-12-03). Playlists are left for a later task while Yuri decides where their video comes from. What differs from the design above, and why:

1. **Superseded** by `study-st4-video.md`, which builds playlists on FOSDEM files (its slices A to D). As first written: **No playlists.** Not built: the `Playlist` block, `playlist.ts` (`playlistState`, the stop rules), playlist gates and answers, `videoOf`, L29 and the Problem 2 cap in the plan, the transcript rules in `sources.md`, and everything in section 6. The split of `Check` and `Clip` into reusable parts served only playlists, and nothing in a drill or a diagram needed any part of it, so `checkProps` and `clipProps` are untouched (no JSON Schema test is needed for an unchanged schema). `watched` is not folded into `latest`: ST2's clip rule (a clip with any `watched: true` attempt is done) is unchanged; the playlist task folds it for `plain` items. `failedChecks[].item` is in the contract, optional, and nothing sets it yet.
2. **The playlist task needs no migration.** 0032 already has `study_attempts.item` (with its check), the unique key `(session_id, page_id, block_key, item)`, and the 30-minute `duration_ms` cap; the `kind` check already allows `choice`, `numeric`, `order` and `clip`, which is every kind a playlist records. Only the journal number may change at merge if another branch takes 32 first.
3. **`attemptKey` lives in `page.ts`**, next to `itemKey`, since there is no `playlist.ts`. `study.answer` takes `item`, but no block built so far has parts, so any `item` sent to a Check, Clip, Drill or Diagram is `item_unknown` (the design's rule), and on a Summary, Deck or Sources block the answer is `wrong_kind` as before.
4. **`exampleDrill` is exported and printed** by `pageWritingRules()` with `exampleDataset` (the design names only `exampleDataset` and a diagram in `examplePage`). A drill is the hardest block to write, and its rules (grades tied to the rubric) are easiest to follow from a full example; a test checks both pass their rules and are printed. The study fixtures build their drill from it.
5. **The snapshot carries `datasets`** (the drills' datasets, by ID), because a drill session item carries its dataset (`SessionItem.dataset`). `drillsDone` is the set of drill blocks with a recorded run; only Yuri's runs are recorded, so an AI caller's run never releases cards.
6. **Order of a topic's material:** new deck cards, then new cards only a finished drill lists, then the drill, then clips, then checks. A card in a drill and in a deck is a deck card (offered whether or not the drill is done, with the deck's chips); a drill-only card has the drill's chips, also when it is due later.
7. **A drill's minutes use its longest run**, as designed; `exampleDrill`'s longest run is 4 decisions (the bad restart adds a step), so it is planned at 7 minutes, not 5.5.
8. **A drill that loops or names an unknown step** is refused by `drill_cycle` and `drill_next_unknown`; `drillPaths` and `gradeDrill` still stay finite on such input, because a step already on the run ends it. The rules over runs (`drill_path_too_long`, `drill_too_many_paths`, the score and time rules) run only when every `next` is known and there is no cycle, and stop after `drill_too_many_paths` (enumeration stays bounded); its message says so: "fix this first; the other drill rules over runs were not checked".
9. **Diagram layout details the design left open** (`diagram.ts`): virtual nodes sit after a layer's real nodes, ordered by source; portrait `k` counts virtual slots; landscape columns are centred when the layers do not fill the width; a `steps` list with no step markers is `diagram_steps`; the rules that need the layout (`diagram_back_edge` direction, `diagram_too_deep`, `diagram_too_wide`, `diagram_crossings`) run only when the graph is sound (no duplicate keys or edges, no unknown or self edges, no cycle, valid zones). If the layout ever throws, the block is refused as `invalid_block` rather than accepted unchecked. **`diagram_back_edge` is wider than the table** (found in review): a back edge within one layer is refused, and so is one whose drawn wire, in either orientation, would pass through another box (the layout routes a back edge out of the top of its box in landscape and the right side in portrait, so a box stacked beside it would be crossed, and back edges are not in the crossing count). The message says to list the nodes so a back edge's ends come first in their layers.
10. **A dataset's kind change** is reported as `invalid_dataset` at `/kind`. With `series` the only kind, the case is reachable only with a kind `checkDataset` refuses anyway; the rule is there for ST5's `sql` and `shell`. `dataset_in_use` and `usedBy` look at current pages only, as designed.
11. **A drill only reads a `series` dataset:** a drill pointing at a row of another kind is `dataset_unknown`, and the session builder treats it as missing (ready for ST5's kinds). `usedBy` and `dataset_in_use` read a stored page's drills even when the page no longer passes `checkPage`, so a broken page still protects its dataset. Changed after review: each block is parsed on its own (`blocksEachShaped`), so one out-of-shape sibling no longer hides a drill (it read the drills only when the whole page kept its shape).
12. **A drill emptied of cards by retirement** keeps `cards: []` (the schema allows an empty list).
13. **Superseded** by item 16 and the video slice D: the web draws drills, diagrams, clips, playlists and readings. As first written: **The web is touched only so it still type-checks and runs** (section 6 is the later web task): the topic page's registry names a Drill and a Diagram with a one-line placeholder, and the session player leaves drill items out (`playable` in `session.ts`) until the web slice draws them.
14. **A grade keeps the 5-minute duration cap**; only `study.answer` takes up to 30 minutes (`StudyAnswerDurationMs` in the contract).
15. **Superseded**: the web slice landed on this branch (item 16), so the session plays the drills it plans. As first written: **Do not merge before the web slice, or merge with drills switched off.** The server now offers a drill in every session of 12 minutes or more, and the player leaves it out, so such a session is shorter than planned and a drill's own cards are never released until the web draws drills (review finding). No switch was added; the web task should land with this branch or first.
16. **The web slice (drills and diagrams, no playlists)** is built as section 6 says, with these differences. The panels draw the dataset only up to the clock of the step on screen (the debrief: the last step's), so the chart moves with the scenario and never shows the rollback before Yuri makes it; the value shown is the one at that clock. A step does not mark which option was best (only the chosen one, in its grade's colour); the best run is a closed "What a strong answer looks like" at the debrief. A consequence opens with its grade ("Good move", "Partly right", "Bad move"). A run resumed at its debrief before it was recorded is sent again on load (the server records a session's answer to a block once). The drill screen keeps its run in memory only (a reload there starts over; the session keeps it through a reload). "Added to your deck" says "already in your deck" for a card a Deck on the page also holds, on the drill screen only (a session item does not say which cards are in a deck). A wire's label that the layout puts under its step marker (a short wire across one gap, as `examplePage`'s "routed") is moved just clear of the marker by the page. The portrait diagram drops its panel's side padding, so at 390 px its 13 px labels draw at 12.9 px (11 px notes at 10.9 px); at 360 px the labels draw at about 11.8 px.
17. **Changed after review (2026-12-03).** A session drill's duration starts when the drill mounts: the session no longer passes the previous item's start time as the run's `startedAt` (it is optional, set from the drill's mount at the first move). A run resumed at its debrief is sent once under React StrictMode too. The timeline names each move's grade with a mark (✓, ~, ✗) and a hidden label ("Good move"), not colour alone. After "Next decision" the focus goes to the new decision's heading. The diagram's step lines use their position as the React key. `walkDrill` (the steps a run visits, and whether it ended) moved to `packages/blocks`, where `gradeDrill` reads runs through it, so the drill screen and the server cannot drift apart.

18. **Diagram layout sized from its text (2026-12-03, after a real page drew cramped).** The first real diagram (OpenTelemetry, five nodes in a chain, labels on every edge; `packages/blocks/src/test-fixtures/diagram-otel.real.json`) drew at 1280 px as one cramped row: edge labels over the boxes and notes, "Extract remote…" cut, notes clipped. The cause: the landscape viewBox was a fixed 720 wide and divided among however many layers there were (five layers gave 109 px boxes and 36 px gaps), titles and notes were cut at two lines with an ellipsis, a wire's label was centred on the wire's middle segment with no room made for it, so any label wider than the 36 px gap lay over the boxes either side, and the page picked the orientation from the column width alone (landscape from 640 px), whatever the drawing held. What changed, replacing items 6 ("Coordinates", "Box height", the label point) and the reflow paragraph of section 1 and the last sentences of item 16:
    - **Text is measured, wrapped and never cut.** `diagramTextWidth` estimates a text's width per character class, generous for San Francisco, Segoe UI and Roboto (checked against San Francisco at 12 and 13 px, where it is widest). Titles (13 px semibold) and notes (12 px) wrap at spaces, a word wider than the box breaks between letters, and the box grows in height. `DIAGRAM_TEXT` and `DIAGRAM_BOX_PAD` are exported, and the page draws with them, so the measures hold. Every text is 12 px or more at the drawing's own size (step numbers and zone names were 11 px).
    - **Landscape is as wide as it needs.** A column is as wide as its widest title or note on one line, from 84 to 168 px. A gap holds the step markers of the wires that leave it (markers close together across the flow take turns along it) and then their labels, each wrapped to 116 px with its own plate, pushed apart across the flow; the wires bend after the labels. The viewBox width is the sum.
    - **Portrait is 320 wide**, the column of a 360 px phone (326 px), so it is drawn at full size there. Boxes share the row; a gap stacks its labels on shelves (side by side where they fit) after the markers. A back edge's label sits beside its lane in the gap above its source; a back edge with a step marker gets a lane strip wide enough for the marker.
    - **Zones**: names wrap to their band; the page draws them last on a panel-coloured plate so no wire runs through them.
    - **The page never shrinks a drawing.** Each SVG has a min-width of its viewBox width (landscape also a max-width of it; portrait up to 1.25 times). `.st-diagram` is a size container, and `DiagramBlock` writes one `@container (min-width: <landscape width>px)` rule for its own diagram (a `<style>` scoped by `data-diagram`), so the landscape drawing shows only where the column holds it at full size and portrait shows otherwise, before the first paint. Below a 320 px column (narrower than any phone) the panel scrolls rather than shrink the text.
    - The layout returns each wire label's box and lines, each step marker's radius, and each zone name's lines and box; `labelPoint` in the page is gone.
    - Result: the real diagram and the packet fixture are portrait at every width from 360 to 1600 px (their landscape drawings are 1,299 and 876 px wide, more than the 762 px column at 1280); a three-box chain with short labels is landscape from 768 px. No gate changed: the most the gates accept (14 nodes, 6 layers, 3 to a layer, 24-character labels with no space, 32-character notes, 3 zones, a labelled back edge, 9 steps) draws without overlap in both orientations (`diagram.test.ts`, "a legible layout"). Checked in a browser on a dev-only page mounting `DiagramBlock` in the topic page's wrappers (its column widths matched the real page's: 328, 358, 736 and 800 px): no text over a box it does not belong to, no plate over a box or another plate, every text 12 px or more, at 360, 390, 768, 1024, 1280 and 1600 px, light and dark at 390 and 1280. Screenshots: `st4-shots/diagram-real-<width>.png`, `diagram-fixture-<width>.png`, the `-dark` ones, `diagram-short-768.png` (landscape) and `diagram-worst-360.png`.
