# Writing the blocks (ST2, ST4, ST4 video, ST5)

`study_catalog` is the authority on shapes, limits and refusal codes; read it once per run. This file is about writing each block **well**. Everything is in English (L20), short, plain, and true to its source.

## General

- **One page per topic.** The `Page` has `topic` (the slug) and `title` ("Kubernetes networking"). Blocks are listed in order in `children`; a block's key is its ID and must stay the same across versions (answers and flags point at it). Good keys say what the block is: `summary`, `cards`, `service-types`, `p99-from-histogram`, `kube-proxy-clip`, `sources`. Keys of playlist items, stops and checks, and of a reading's checks, are unique in the block and stay the same across versions.
- **A good order:** Summary, Deck, checks (easy to hard), hands-on exercises, Clip or Playlist, Reading, Sources.
- **`why` is evidence, not prose.** Pick the kind that is true: `demand` (`topic:<slug>/demand`) when submissions ask for it; `source` (`source:<id>`) when the block teaches what that source says; `weakness` (`topic:<slug>/mastery`) only when `study_progress` shows mastery known and below 70%; `interview` (`submission:<id>/stage:<id>`) only for a real interview stage. The app writes the chip text; never write numbers yourself.
- **Use the user's words** where they have them (their CV and notes say "EKS", "Argo CD", "SLO burn"); otherwise the source's words.
- **Never pad.** Five sharp cards beat twelve vague ones. A topic with no good primary source gets no page this run.

## Summary

Up to three lines of what an interviewer wants to hear: the core idea, the trade-off, the common mistake. Each line is a fact from a primary source on the page. At most 300 characters per line.

- Good: "A Service gives a stable virtual IP; kube-proxy (or an eBPF data plane) maps it to the ready Pods behind its selector."
- Good: "Use a histogram, not a summary, when you must aggregate latency across instances: summaries' quantiles cannot be averaged."
- Bad: "Kubernetes networking is a very important topic for SRE interviews." (no fact)
- Bad: "Services are fast and reliable." (vague, not checkable)

## Cards (`study_addCards`, then a `Deck` with their IDs)

A card holds **one fact**. Front: a question with one answer (up to 500 characters). Back: the answer, then at most one sentence of why (up to 1,500 characters, but aim for under 300). Source: a `primary` source ID that states the fact.

- Good: front "What does a Service of type ClusterIP give you?" / back "A virtual IP reachable only inside the cluster; it is the default Service type."
- Good: front "In PromQL, what does `rate()` need that `irate()` does not?" / back "Nothing more: both take a range vector of a counter. `rate()` averages over the whole range; `irate()` uses only the last two samples, so it is for fast-moving graphs, not alerts."
- Bad: front "Explain Kubernetes Services." (an essay, not a card)
- Bad: front "ClusterIP, NodePort and LoadBalancer: what are they and when do you use each, and what about ExternalName?" (four facts: split into four cards)
- Bad: a back that adds a fact the source does not state.

Rules:

- **Check the deck for duplicates** first: `study_listCards { topic }`. The app refuses the same front (`duplicate_card`), but a reworded duplicate is still a duplicate.
- A card is **never edited**. A wrong card is replaced: add the new one, then `study_retireCard { id, replacedBy }`.
- Cloze-style fronts ("A ___ is the smallest deployable unit") are fine when the blank has one answer.

## Checks (`Check` block)

Every check has `prompt` (up to 500), `source` (a `primary` source ID on the page), `explain` (up to 1,000: why the answer is right, from the source), `kind`, and its answer. The app runs the reference answer through the checker and refuses the page if it fails (`reference_fails`). Self-test each one after writing (SKILL.md step 7).

### `choice`

2 to 6 options, exactly one right (`correct` is its index). Options are different after trim and lower case.

- Write **plausible wrong options**: the real mistakes people make, not jokes.
- Never "all of the above", "none of the above" or two options that are both true.
- Shuffle where the right option sits across checks; do not always make it the first.

Good:

```json
{ "kind": "choice", "prompt": "A Deployment's Pods are Ready, but its Service has no endpoints. What is the most likely cause?",
  "options": ["The Service selector does not match the Pod labels", "The Pods have no resource limits", "The Service is of type ClusterIP", "The Deployment has only one replica"],
  "correct": 0, "explain": "A Service selects Pods by label; with no match it has no endpoints, whatever the Pods' state." }
```

Bad: options "Labels", "Selectors", "Labels and selectors" (overlapping, more than one right).

### `numeric`

`answer: { value, tolerance, unit? }`. Tolerance is absolute and at most 10% of the value (0.01 when the value is 0). The unit is fixed by the check; the user types only the number. Use it for a real computation, not a memorized constant.

Good: "An SLO is 99.9% availability over 30 days. How many minutes of downtime does the error budget allow?" `{ "value": 43.2, "tolerance": 0.5, "unit": "min" }`, explain: "0.1% of 30 × 24 × 60 = 43,200 minutes is 43.2 minutes."

Bad: "How many ports does Kubernetes use?" (no single answer); a tolerance of 20 on a value of 43.2 (refused, and a wrong answer would pass).

### `order`

3 to 8 items, **written in the correct order**; the app shows them shuffled. Items differ after trim and lower case. Use it for a real sequence: the path of a packet, the steps of a rollout, the phases of an incident.

Good: the path of a request to a ClusterIP Service: "Client Pod sends to the Service's virtual IP", "kube-proxy rules on the node rewrite the destination to a Pod IP", "The packet is routed to the chosen Pod", "The Pod's container answers".

Bad: items with no single right order ("Monitoring", "Logging", "Tracing").

### PromQL: a `choice` check whose options are queries

There is no `promql` kind yet (`study_catalog` lists the kinds there are): write a PromQL question as a `choice` check, "which query returns ...", with **four queries, one right**. Each wrong option is a real mistake people make, never a typo or a made-up function:

- `irate()` where the question is an alert or a dashboard over minutes (`irate` uses only the last two samples of the range);
- a sum missing its `by (...)` (or `by` where `without` keeps the labels you need), so the result has the wrong label set;
- `rate()` over a gauge (`rate` and `increase` are for counters; a gauge needs `deriv`, `delta` or the raw value);
- dividing before summing (`sum(a / b)` against `sum(a) / sum(b)`), or a `histogram_quantile` whose inner sum drops `le`.

The source is a primary page of the Prometheus docs that states the rule the right option follows: Querying basics, Operators (aggregation, vector matching with `on` and `ignoring`), Functions (`rate`, `irate`, `increase`, `histogram_quantile`), and the Prometheus 3.0 migration guide for range selectors. PromLabs material is curated: use it for the shape of a question only. The `explain` says why the right query is right and what the most tempting wrong one returns, from the docs.

Good:

```json
{ "kind": "choice", "prompt": "Which query gives each instance's HTTP request rate per second, averaged over the last 5 minutes, fit for an alert?",
  "options": ["sum by (instance) (rate(http_requests_total[5m]))", "sum by (instance) (irate(http_requests_total[5m]))", "sum(rate(http_requests_total[5m]))", "sum by (instance) (rate(http_requests_in_flight[5m]))"],
  "correct": 0, "explain": "rate() averages a counter's increase over the whole range, as an alert wants; irate() looks only at the last two samples, a plain sum drops the instance label, and http_requests_in_flight is a gauge, which rate() does not apply to." }
```

## Hands-on exercises (`Check` kinds `sql`, `manifest`, `shell`)

Hands-on checks go on topics whose demand asks for SQL or Postgres, Kubernetes, or debugging and on-call. At most 2 per page per run, added with `study_patchPage`. A page holds at most 6 `sql` checks. Sessions offer one hands-on check per 12 minutes. `study_catalog` gives the exact fields; `datasetSchemas` there gives each dataset's shape.

### `sql`

First the dataset: `study_putDataset { name, title, kind: "sql", data }`. The data is declarative (`tables` with `columns` of a fixed type list, an optional `primaryKey`, and `rows`); the app writes the `CREATE TABLE` and the inserts and loads them into a fresh in-memory Postgres to check them (`sql_dataset_load_failed` with Postgres's message when it will not load). No DDL of yours is ever run. Then the check: `dataset` (its ID), `starter?`, `solution` (the reference query), `expected` (`columns` and `rows`, written **by hand from the data**), `ordered?`, `key?`, `tolerance?` and 1 to 3 `pitfalls` (`query` and `hint`).

When the page is saved the app runs the solution and every pitfall on the dataset: the solution must give exactly `expected` within 1 s (`reference_fails`, `reference_error`, `reference_slow`), and each pitfall must run (`pitfall_error`) and must **not** give `expected` (`pitfall_passes`). Two independent statements of yours must agree, and the data must be able to tell the right query from the wrong ones.

- Start from a Postgres docs chapter and cite it as `source`: 7 Queries (joins, `GROUP BY` and `HAVING`, `WITH`), 9.21 Aggregate Functions, 9.22 Window Functions, 9.9 Date/Time. pgexercises is curated: for the shape only.
- **One concept per check:** a filter before grouping, a `LEFT JOIN` that keeps zeros, `count(*)` against `count(col)` with NULLs, `rank()` against `row_number()`.
- **The dataset is 5 to 30 rows that make the trap matter:** a sev 3 row that a missing `WHERE` counts, a NULL that `count(col)` skips, a tie that `rank` and `row_number` treat differently.
- State the columns and their names in the prompt ("return service and n"), and the order when it matters. Set `ordered` only when the prompt asks for an order, and `key` (for example `["service"]`) when rows have a natural identity: then a wrong row shows which cell differs.
- Prefer numbers to intervals (`extract(epoch from ...) / 60`). Times are UTC; say so in the dataset's `note`.
- An expected value is read by the type of the column the query returns: in a `timestamp`, `timestamptz` or `jsonb` column a string is read as that type (`"2026-11-02 10:04:00+00"` equals `2026-11-02T10:04:00Z`), in a `text` column it is compared as written.
- `tolerance` pairs each returned row with a different expected row (rows within the tolerance of two expected rows cannot both take one); under `ordered`, row i is compared with expected row i. Keep it as small as the rounding needs.
- Pitfalls are the mistakes the dataset is built to expose. Each `hint` names the mechanism in one line ("WHERE runs before GROUP BY: without it every row is counted"), never the fixed query.
- The user's query must be one `SELECT`, `WITH ... SELECT`, `VALUES` or `TABLE`; it runs read-only, as a role that can only read the dataset, stopped after 4 s.

### `manifest`

`starter` (the broken YAML the user edits), `solution` (the fixed YAML) and 2 to 8 `assertions` (`key`, `label`, `target: { kind, name? }`, `test`). The ops: `shape`, `exists`, `absent`, `equals`, `oneOf`, `quantity`, `count`, `labelsMatch`, `portResolves`, `refResolves`; paths look like `spec.template.spec.containers[name=api].readinessProbe.httpGet.port` or `metadata.labels["app.kubernetes.io/name"]`. The app checks that the solution passes every assertion (`reference_fails`, naming the ones that fail) and that the starter does not (`manifest_starter_passes`). YAML is read as YAML 1.1, as kubectl reads it: `on`, `no`, `yes` and `off` are booleans.

- **A real bug from the Kubernetes docs:** a selector against the template labels, a probe port against `containerPort`, a Service `targetPort` name, a missing memory limit, `volumeMounts` against `volumes`, `maxUnavailable` against `replicas`. Pages: Labels and Selectors; Configure Liveness, Readiness and Startup Probes; Service; Resource Management for Pods and Containers.
- The starter fails exactly the assertion that teaches. The other assertions guard against "fixes" that delete the thing (an `exists` on the probe, a `shape`).
- No YAML anchors or aliases (refused). At most 8,000 characters, 300 lines, 4 documents.
- The prompt describes the symptom ("this Deployment never gets traffic"), never the fix.

### `shell`

First the dataset: `study_putDataset { name, title, kind: "shell", data }` with the prompt's `host`, `user` and `cwd`, a table of `commands` (`match`, `output`, `exit?`) and optional `fallbacks` per program. Nothing ever runs: the terminal is a simulator over this table. A `match` is a pattern: a literal token, `*` (any one token), `**` last (the rest), `{a,b}` (either). After `|` only `grep` (fixed strings, `-i`, `-v`, `-A`, `-B`, `-C`), `head`, `tail` and `wc -l` work. Then the check: `dataset`, `start?` (commands already run, shown in the scrollback), `answer: { accept, caseSensitive? }` and `solution` (one way to find it, command by command). The app refuses a solution command that matches no entry, or whose last output does not contain `accept[0]` (`reference_fails`), and an accepted answer that the prompt or a `start` output already shows (`shell_answer_given`).

- **An investigation of 2 to 4 steps** from the Kubernetes "Debug Running Pods" and "Determine the Reason for Pod Failure" pages or the man pages (man7.org; `signal(7)`: exit 137 is 128 + 9). SadServers is curated: for the shape only.
- **Outputs copy the real tool's columns and wording** from the docs' examples.
- Patterns cover the usual argument forms (`{-n,--namespace}`, `{pods,pod,po}`); give `kubectl` and `journalctl` a fallback.
- The answer is a name or a number found only by a non-obvious step (the OOMKilled pod, not the namespace).

### Fact check of exercises

The fresh agent (SKILL.md step 5) gets each exercise's prompt, `explain`, every pitfall `hint` and every assertion `label`, with the cited source text, and confirms each claim about semantics with a quote. Expected results are checked by the app, so they are not fact-checked. For `shell`, it also compares the outputs' format with the docs' examples.

## Clip (`Clip` block)

A clip is a span of a FOSDEM talk of 2025 or later (`sources.md`, "Clips and transcripts").

- Fields: `title`, `source` (the talk page's study source, `curated`), `room` (copied from `study_transcript`'s answer, lower case letters and digits, never guessed), `speakers` (as the talk page names them: "Israel Blancas, Jose Gomez-Selles"), `start` and `end` in whole seconds, `takeaway`: one sentence (up to 240 characters) saying what to take from it.
- The app builds the video addresses and the attribution line (`FOSDEM <year> · <speakers> · CC BY 2.0 BE`). Write no address.
- The segment is **six minutes or less** and chosen from the subtitles (`study_transcript`). Start a few seconds before the point; end when it is made.
- The takeaway says what the speaker explains, not what the whole talk is about, and not a raw subtitle line.
- Good takeaway: "Why kube-proxy's iptables mode slows down with thousands of Services, and what IPVS and eBPF change."
- Bad takeaway: "A great talk about Kubernetes." / "Watch this to learn networking." / a line copied from the subtitles that says "cube cuddle" for `kubectl`.
- No subtitles, no clip. Refusals: `clip_not_fosdem` (the source is not a FOSDEM talk page), `clip_no_subtitles` (before 2025), `clip_bad_range`, `clip_too_long`, `source_tier`.

## Playlist (`Playlist` block)

Several clips, in one of three modes. Every mode needs subtitles, so every clip follows the Clip rules above (each item has its own `room` and `speakers`). At most 2,700 s in all (`playlist_too_long`). Keys of items, stops and checks are unique in the block (`duplicate_key`). An item may have its own `why`.

| Mode | What it is | Limits |
|---|---|---|
| `stops` | One clip, paused at questions | up to 900 s; 1 to 8 stops strictly inside the clip, in order, at least 20 s apart, no more than 360 s without a stop |
| `per-clip` | 2 to 8 clips, each with checks | each up to 360 s; 1 to 3 checks per clip |
| `plain` | 2 to 10 clips to watch, no checks | each up to 360 s |

- A stop goes at the second the speaker has just made the point; its question is about what was said. Codes: `stop_outside_clip`, `stops_out_of_order`, `stops_too_close`, `stop_gap_too_long`.
- Checks in a playlist cite a `primary` source, as any check does. A question about what is said is checked against the subtitle window, and a technical fact also against the primary source.
- Use `stops` when one talk makes several separate points, `per-clip` for a short run of talks on one topic, `plain` for background viewing with nothing to answer.
- Bad: a stop at the very start of the clip; a question whose answer is only a number the subtitles may have misheard; a playlist of clips on unrelated topics.

## Reading (`Reading` block)

A short quote from an InfoQ talk, with 1 to 3 questions about it. It is read, not played (`sources.md`, "InfoQ readings").

- Fields: `title` (the talk's title), `source` (the InfoQ presentation page, `curated`), `speakers`, optional `event` ("QCon London 2025"), `section` (the topic heading the passage sits under) and `note` (one line: why this passage), `passage`, `checks`.
- `passage` is **200 to 1,200 characters, copied verbatim** from what `pages_read` returned, in the speaker's words. Never edited, never joined from two places.
- Each check has a `key`, a prompt, its answer and an explanation, and **no `source` of its own**. It must be answerable from the passage alone. Its answer is recorded but does not count toward mastery.
- **Only the passage quotes the talk.** A reading's prompts, options, explanations and `note` are your own words: never copy the transcript into them beyond a few words (a term, a short phrase). The character caps below count the passage only, so a quote moved into an explanation would slip past them.
- Limits: at most 3 readings on a page (`too_many_readings`); at most 2 per source on a page, 2,000 characters per source on a page and 3,000 per source across all current pages (`reading_source_overused`); a source on another host is `reading_host`.
- Good: a passage where the speaker explains why a retry budget beats a fixed retry count, and the question "What does the speaker say a retry budget limits?".
- Bad: a passage over 1,200 characters; a question whose answer is in the talk but not in the passage; a check that adds a fact from the docs (put that on a card instead, with a primary source).

## Drill (`Drill` block, and its dataset with `study_putDataset`)

An incident scenario the user plays through: an alert fires, panels show the data, and at each step they pick a move. The app scores their run against a rubric. `study_catalog` prints a full example drill and its dataset; copy their shape.

**Where a scenario comes from.**

- The incident chapters of the Google SRE books: *Site Reliability Engineering* ch. 12 "Effective Troubleshooting", ch. 13 "Emergency Response", ch. 14 "Managing Incidents" (its worked incident is a good model of roles and communication), ch. 15 "Postmortem Culture"; *The Site Reliability Workbook* ch. 5 "Alerting on SLOs" (burn rates such as 14.4) and ch. 9 "Incident Response" (its case studies).
- Or a published postmortem on a company's own engineering blog, which is primary under `sources.md`.
- Cite it as the drill's `source` (primary, listed in the Sources block).
- The story may change names and numbers. The mechanism (what fails, why a move helps or hurts) must be the source's.

**Alert and data.**

- Write the alert as a real page: a rule name (`CheckoutLatencySLOBurn`), a burn rate, and the SLO in one sentence.
- Build the dataset so it tells the same story: series of 30 to 120 points around the incident (`axis: { start: "13:30", stepSeconds: 60, points: 60 }`, each series exactly `points` values long), a marker at the change that caused it, and log lines a responder would really see (pod names, a timeout with a duration). The clock has no dates: the axis may not run past 23:59:59.
- The panels' last values must match what the alert and the steps say. Check it before sending.
- Put the dataset first with `study_putDataset` and use its `id`. Panels name series by `key`; `log: true` needs log lines.

**Decisions.**

- 3 or 4 decisions on the main run. Branch (an option's `next` names another step) only where a bad move really changes what happens next, such as a restart that causes its own outage. An option with no `next` ends the drill.
- 2 to 4 options per step, each a move real engineers make under pressure (dig into traces, scale up, restart the database, roll back, wait). Never a joke option.
- Every step has at least one `good` option and at least one that is not.
- At most 6 decisions on any run and at most 256 runs in all; no step can be reached twice on one run.
- Step times (`at`) never go back along a run, and the alert fires (`firedAt`) at or before the first step.

**Consequences.**

- Say what happens next, with the mechanism and its cost: "Worse. Six pods open more connections to a pool already at 100 of 100; queueing grows and p99 climbs to 1.4 s."
- Not a verdict ("Wrong, you should have rolled back.") and not a lecture.
- Grades: `good` (the source's recommended move), `meh` (reasonable but slow or incomplete), `bad` (it makes things worse).

**Rubric.**

- 3 to 5 rules taken from the source's own principles: mitigate before you diagnose; declare and communicate; check recent changes; roll back when you can; confirm recovery against the SLI before closing.
- Each rule `needs` the tags (1 to 3) of the moves that show it, and options earn tags with `hits`. A rule is met when every tag it needs was hit on the run.
- A `bad` move must cost a rule, and the good moves must earn every rule (`drill_grade_mismatch` otherwise). At least one run must score full and at least one less.
- `yes` and `no` say what the user did, in one sentence each.

**Cards.** At most 5 in `cards`: facts the drill teaches, from the primary source, added with `study_addCards` first, of the page's topic. A card only the drill lists reaches the user's reviews after they finish the drill once. Good: "At a 14.4x burn rate, what share of a 30-day budget goes in one hour?"

- List in a drill's `cards` only cards that are in no `Deck` on the page: cards made for this drill. A card that is also in a Deck counts as a deck card: it is offered as a new card whether or not the user has finished the drill, so listing it in the drill holds nothing back, and the debrief only says "already in your deck".

**Sources.** A drill names one `source`, the one its scenario follows. Its rubric rules may also rest on other primary sources listed on the page (a principle from another SRE chapter, say); say which in the rule's text ("Roll back first (SRE Workbook, ch. 9)").

**Bad:**

- every option leading to the same consequence;
- a rubric rule no move can meet;
- a dataset whose numbers contradict the alert;
- a scenario invented with no source.

## Diagram (`Diagram` block)

`title`, `source` (primary), `layout: "flow"`, `nodes`, `edges`, and optionally `zones`, `steps` and `legend`. The app lays it out itself, as columns where the page is wide enough to draw them at full size and as rows otherwise (always on a phone), so you only give the parts and their order. Titles, notes and edge labels wrap and are never cut; every edge label widens the gap it sits in, so a chain of 4 or more nodes with labels on every edge is drawn as rows. Label only the edges where the label says something the nodes do not.

- Use one when the order of parts matters: a packet path, a request through services, a pipeline, a reconcile loop. Not for lists or hierarchies.
- Labels of at most 24 characters in the system's own names (`kube-proxy`, `cni0 bridge`). A `note` (32 characters) for an address or a port.
- At most 6 layers and 3 nodes per layer. **List nodes in reading order**: the layout keeps that order where it can, so the order you list them in decides how the wires run. More than 2 crossing wires is refused (`diagram_crossings`): list the nodes in another order, or split the diagram.
- Every node has an edge. Edges go forward; a loop back is an edge with `back: true` (at most 2).
- `zones` (2 or 3) for hosts, nodes or regions, in flow order: every node then names its zone, and no edge goes from a later zone to an earlier one.
- `style: "alt"` for "what the client thinks" against the real path, with a `legend` that names both.
- Step markers: `step` 1, 2, ... n on the edges, each used once, and a `steps` list of exactly n lines written from the source.
- Bad: a node with no edge; one box per paragraph of text; a diagram that repeats the summary.

## Probes (`study_addProbes`, `interview.md`)

A probe asks about one line of the user's CV. Its points list what a strong answer contains, never facts about the user. A technical sub-question is a card or a check, not a probe.

- Good point: "Say how you measured 37%: before and after, over what period".
- Bad point: "The cost was $40k a month." (a fact about the user that the CV line does not state)

## Sources block

`items`: the IDs of every source the page cites (cards' sources included); 1 to 40, no repeats. It carries no topic and no why. Every source used by a check, a clip, a drill, a diagram, a card in a deck or a drill, or a `source:` ref must be listed (`source_not_on_page`).

## Patching an existing page

`study_getPage`, then `study_patchPage { topic, expectedVersion, ops }`. Paths start with `/elements/`. To add a block: `add` the element at `/elements/<key>` and `add` its key into `/elements/page/children/<index>` (or `-` for the end). To remove one: `remove` both. Keep keys stable. A `test` op first guards a change to an item inside a list.

## Refusals

One refusal lists every problem (`problems` in the error data, each with `code`, `path`, `message`). Fix all of them, then resend; at most twice.

Every page refusal code and what it means is in `study_catalog`'s `rules`, in its "Refusals" list, which the app writes from its own code list. Read it there; it is not copied here, so it cannot go stale. Two that are easy to mix up:

- `source_tier` is a **page** refusal: a block cites a source whose stored tier is too low for it (a card, check, drill or diagram needs `primary`; a clip, playlist clip or reading needs better than `anecdotal`).
- `tier_not_allowed` is a **`study_putSources`** refusal: the tier you gave is not allowed for that address (`primary` for a FOSDEM talk or an InfoQ presentation, anything but `anecdotal` for a forum).
