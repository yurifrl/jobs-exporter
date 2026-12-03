# Writing the blocks (ST2)

`study_catalog` is the authority on shapes, limits and refusal codes; read it once per run. This file is about writing each block **well**. Everything is in English (L20), short, plain, and true to its source.

## General

- **One page per topic.** The `Page` has `topic` (the slug) and `title` ("Kubernetes networking"). Blocks are listed in order in `children`; a block's key is its ID and must stay the same across versions (answers and flags point at it). Good keys say what the block is: `summary`, `cards`, `service-types`, `p99-from-histogram`, `kube-proxy-clip`, `sources`.
- **A good order:** Summary, Deck, checks (easy to hard), Clip, Sources.
- **`why` is evidence, not prose.** Pick the kind that is true: `demand` (`topic:<slug>/demand`) when submissions ask for it; `source` (`source:<id>`) when the block teaches what that source says; `weakness` (`topic:<slug>/mastery`) only when `study_progress` shows mastery known and below 70%; `interview` (`submission:<id>/stage:<id>`) only for a real interview stage. The app writes the chip text; never write numbers yourself.
- **Use Yuri's words** where he has them (his CV and notes say "EKS", "Argo CD", "SLO burn"); otherwise the source's words.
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

`answer: { value, tolerance, unit? }`. Tolerance is absolute and at most 10% of the value (0.01 when the value is 0). The unit is fixed by the check; Yuri types only the number. Use it for a real computation, not a memorized constant.

Good: "An SLO is 99.9% availability over 30 days. How many minutes of downtime does the error budget allow?" `{ "value": 43.2, "tolerance": 0.5, "unit": "min" }`, explain: "0.1% of 30 × 24 × 60 = 43,200 minutes is 43.2 minutes."

Bad: "How many ports does Kubernetes use?" (no single answer); a tolerance of 20 on a value of 43.2 (refused, and a wrong answer would pass).

### `order`

3 to 8 items, **written in the correct order**; the app shows them shuffled. Items differ after trim and lower case. Use it for a real sequence: the path of a packet, the steps of a rollout, the phases of an incident.

Good: the path of a request to a ClusterIP Service: "Client Pod sends to the Service's virtual IP", "kube-proxy rules on the node rewrite the destination to a Pod IP", "The packet is routed to the chosen Pod", "The Pod's container answers".

Bad: items with no single right order ("Monitoring", "Logging", "Tracing").

## Clip (`Clip` block)

`title`, `source` (the video's study source, `curated` or `primary`), `start` and `end` in whole seconds, `takeaway`: one sentence (up to 240 characters) saying what to take from it.

- The segment is **six minutes or less** and chosen from the transcript (`task study:transcript`). Start a few seconds before the point; end when it is made.
- The takeaway says what is said in the segment, not what the whole talk is about.
- Good takeaway: "Why kube-proxy's iptables mode slows down with thousands of Services, and what IPVS and eBPF change."
- Bad takeaway: "A great talk about Kubernetes." / "Watch this to learn networking."
- No transcript, no clip.

## Sources block

`items`: the IDs of every source the page cites (cards' sources included); 1 to 40, no repeats. It carries no topic and no why. Every source used by a check, a clip, a card in a deck or a `source:` ref must be listed (`source_not_on_page`).

## Patching an existing page

`study_getPage`, then `study_patchPage { topic, expectedVersion, ops }`. Paths start with `/elements/`. To add a block: `add` the element at `/elements/<key>` and `add` its key into `/elements/page/children/<index>` (or `-` for the end). To remove one: `remove` both. Keep keys stable. A `test` op first guards a change to an item inside a list.

## Refusals

One refusal lists every problem (`problems` in the error data, each with `code`, `path`, `message`). Fix all of them, then resend; at most twice. The ones you will meet most:

- `invalid_block`: a field outside the block's schema, or a `why` kind that does not match its ref.
- `ref_unresolved`: the evidence is not there (no demand yet, mastery unknown, a source not on the page).
- `source_tier`: a card or check source that is not `primary`.
- `source_not_on_page`: add the source ID to the Sources block.
- `reference_fails`: the check's own answer is not graded correct (a `correct` index out of range, a tolerance of 0 with a rounded value).
- `duplicate_card`, `duplicate_options`, `tolerance_too_wide`, `clip_too_long`.
- `page_cap`, `card_cap`: stop for the day.
