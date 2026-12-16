# Sources (L4, L12, L13, L29 to L37)

Web search finds addresses. `pages_read` reads them (Firecrawl Local, through the app). `study_transcript` reads a FOSDEM talk's subtitles (L29, L34). Nothing else opens a page.

## Never LinkedIn

`linkedin.com` and `lnkd.in` are never opened, in any way: not through `pages_read` (it refuses them anyway), not in a browser, not a submission's form address, not a company page, not a post someone linked. `study_putSources` refuses a LinkedIn address too. If a search result is on LinkedIn, skip it and find the same content elsewhere.

## The three tiers

| Tier | What | Used for | Never used for |
|---|---|---|---|
| `primary` | Official docs of the project or vendor, specifications and RFCs, the Google SRE books, a company's own engineering blog and open-source repos | Every fact on a card, every check's answer and explanation, summary lines | (none) |
| `curated` | FOSDEM talk pages and InfoQ presentations (always `curated`, never `primary`: the app refuses `primary`, L35), hands-on sites (SadServers, Killercoda, pgexercises, PromLabs training), well-known books and blogs by practitioners | Clips and playlists (FOSDEM talks of 2025 or later only), readings (InfoQ presentations only); the shape of an exercise (what to ask, which mistake is common) | A card's or check's source (the app refuses it) |
| `anecdotal` | Reddit, GitHub interview-question lists, Glassdoor, Blind, forum threads | Choosing topics: "interviewers at X ask about Y" | Any fact. Shown as unverified. Never opened when the site blocks automated reading (a captcha, a login wall, a 403 from `pages_read`): leave it, do not retry another way |

A talk by a project's own engineers is still `curated` on these two hosts: source the same claim from that project's docs or blog. Be honest with the tier. A blog post that restates the docs is `curated`, even when it is right; cite the docs instead. `reddit.com`, `glassdoor.*`, `teamblind.com` and `blind.com` can only be `anecdotal` (the app refuses another tier).

## How to judge a primary source

A source is primary when all of these hold:

- **The author owns the thing.** `kubernetes.io` for Kubernetes, `prometheus.io` for Prometheus, `postgresql.org/docs` for Postgres, `cloud.google.com/.../docs` for GCP, `docs.aws.amazon.com` for AWS, `developer.hashicorp.com` for Terraform, `opentelemetry.io` for OpenTelemetry, `datatracker.ietf.org` for an RFC, `sre.google` for the SRE books. A company's own engineering blog is primary for how that company does things.
- **It is the current version.** Prefer `/docs/current/` or the latest stable page over a versioned old one. Note a version when the fact depends on it ("since Kubernetes 1.29").
- **The fact is on the page you read**, in the text `pages_read` returned, not in your memory of the topic. If you cannot point at the sentence, it is not sourced.

Not primary: vendor marketing pages, tutorials on content farms, Medium posts, Stack Overflow answers, AI-written summaries, cheat sheets.

## Starting points per subject (for infrastructure, SRE and platform roles)

Look here first; use web search to reach the exact page.

| Subject | Primary | Curated |
|---|---|---|
| Kubernetes (core, networking, scheduling, security) | kubernetes.io/docs (Concepts, Tasks, Reference), github.com/kubernetes/enhancements (KEPs) | Killercoda Kubernetes scenarios; FOSDEM containers and virtualization talks, where one fits |
| Helm, Argo CD, GitOps | helm.sh/docs, argo-cd.readthedocs.io, opengitops.dev | none yet |
| Terraform, IaC | developer.hashicorp.com/terraform/docs, the provider docs on registry.terraform.io | none yet |
| AWS (VPC, IAM, EKS) | docs.aws.amazon.com (user guides), the AWS Well-Architected framework | none yet |
| GCP (GKE, VPC, IAM) | cloud.google.com/*/docs, the GKE docs | none yet |
| Prometheus, PromQL, alerting | prometheus.io/docs (Querying, Practices, Alerting) | PromLabs blog and training; FOSDEM monitoring talks |
| OpenTelemetry, tracing, logs | opentelemetry.io/docs, the W3C Trace Context spec | FOSDEM monitoring talks |
| SLOs, error budgets, incident response, on-call | sre.google/books (SRE book, SRE workbook), the Google SRE "Postmortem culture" chapter | InfoQ talks on SLOs and incidents (readings) |
| Postgres (indexes, MVCC, replication) | postgresql.org/docs/current | FOSDEM PostgreSQL talks, pgexercises.com for the shape of SQL exercises |
| Linux, networking, troubleshooting | man7.org (man pages), kernel.org docs, the RFCs (TCP, DNS, HTTP) | SadServers scenarios, Brendan Gregg's site for performance method |
| Distributed systems, system design | Papers by the authors (Raft, Dynamo, Spanner), the company's engineering blog | InfoQ talks (readings) |
| Go, Python, TypeScript | go.dev/doc, docs.python.org, typescriptlang.org/docs | FOSDEM Go and Python talks |
| The employer itself | Its engineering blog, its open-source repos, engineering posts | Interviews with its engineers |

For a company in the user's tracker (Acme Bank, Example Corp, ...), search its engineering blog and talks first: what it runs is the best signal for what its interview covers.

## Reading with `pages_read`

- One page per call; the answer has `title`, `finalUrl`, `text` (markdown), `truncated` and `length`.
- `truncated: true`: the page is longer than 60,000 characters. Use the section you need, or find the narrower page (docs usually have one page per concept).
- `page_refused` (`BAD_REQUEST`): LinkedIn, or an address of this machine or its network, before or after a redirect. Do not try another way.
- `page_status` (`BAD_GATEWAY`): the page itself answered an error (403, 404, 500). Skip it; a 403 or a captcha means the site blocks automated reading: leave it.
- `firecrawl_not_configured` (`PRECONDITION_FAILED`) or `firecrawl_failed` (`BAD_GATEWAY`): Firecrawl is off or down. Stop the run and report it; never fall back to another fetch tool.
- Register the page with `study_putSources` using the address you read (`finalUrl` when it redirected), its real title and its tier. `readAt` may be left out.


## Clips and transcripts (L29, L33, L34)

A clip is a span of a FOSDEM talk of 2025 or later. FOSDEM has much less Kubernetes, AWS and GCP material than KubeCon or re:Invent. When no talk fits a topic, its page has no video; an InfoQ reading or nothing is the honest result.

**Finding a talk.** Web search finds addresses (`site:archive.fosdem.org 2025 <topic>`). Then `pages_read`, in this order, stopping as soon as a talk fits:

1. A track page, `https://archive.fosdem.org/<year>/schedule/track/<track>/`. It lists a devroom's events with title, speakers, room and slug, and no video links.
2. The talk page, `https://archive.fosdem.org/<year>/schedule/event/<slug>/`. It has the abstract, the speakers, and the `.av1.webm`, `.mp4` and `.vtt` links.
3. `study_transcript { url }` with the `.vtt` (or `.webm`) link from the talk page. It returns `talk { year, room, slug, talkUrl }`, `media { webm, mp4 }` and `cues`. Without `from` and `to` it returns the whole talk, cut at 1,500 cues or 60,000 characters (`truncated`; call again with `from: nextFrom`, whole seconds, and each cue comes back once). Then a window (`from`, `to`, whole seconds, `from` before `to`; otherwise `transcript_refused`) to check a span: a cue belongs to the window it starts in. Do not use the yearly schedule XML: it is too big.

Devrooms (2025 track slugs, checked; **verify per year**, names and slugs change):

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

2026 differs (checked 2026-12-03 at `https://archive.fosdem.org/2026/schedule/tracks/`): there is no `monitoring` track. The tracks include `containers`, `databases`, `dns`, `ebpf`, `go`, `identity-and-access-management`, `kernel`, `main`, `main_k`, `network`, `python`, `rust`, `sboms-and-supply-chains`, `security`, `software-defined-storage`, `software-performance`, `testing-and-continuous-delivery` and `virtualization-and-cloud-infrastructure`. 2026 event slugs look like `DTGNQS-k8s-checkpoint-restore-wg` (a 6-character upper-case code, then words); 2025 slugs look like `fosdem-2025-4146-discovering-the-magic-behind-opentelemetry-instrumentation`. `fosdem.org/2026/...` redirects to `archive.fosdem.org/2026/...`. 2026 talks have subtitles too (one checked). Search the newest year first, and never read a track of a year before 2025 for clips.

**What the talk page gives.** The room in the video path is the room code in lower case without the dot (`UD2.120 (Chavanne)` is `ud2120`), and the file name is the event slug. `video.fosdem.org` answers a video file with a redirect to a mirror; that is normal, and `study_transcript` counts it as present. Copy `room` from the `study_transcript` answer, never from the track page and never by guessing.

**Register the talk.** `study_putSources` with the talk page address (`https://archive.fosdem.org/<year>/schedule/event/<slug>`), the talk's own title and tier `curated` (`primary` is refused, L35). A `fosdem.org/<year>/schedule/event/<slug>/` address is stored as the archive address; a FOSDEM event address that does not parse is `invalid_url`.

**Politeness (per run, this skill's rule; the app does not count it).** At most 3 track pages and 6 talk pages from FOSDEM through `pages_read`, and at most 6 distinct talks read with `study_transcript`. Windowed calls on a talk already read in this run do not count toward the 6: the app answers them from its 30-minute cache. One request at a time, at least 1 s apart. `page_status` and `no_subtitles` are not retried. The app's own limit, which it enforces: at most 30 distinct talks fetched an hour, then `transcript_busy` (use talks already read, or stop and report). Neither `archive.fosdem.org` nor `video.fosdem.org` has a `robots.txt` (checked 2026-12-03); if one appears and is stricter, it wins.

**Cutting the span.** Pick it from the cues: start a few seconds before the point begins, end when it is made. Six minutes or less (a `stops` clip up to 900 s, with a stop at least every 360 s). Write the takeaway from what is said, and fact-check it (SKILL.md step 5). If `media` shows both files missing, write no clip.

## InfoQ readings (L30, L37)

InfoQ publishes transcripts of its talks with no timestamps, so they are read, not played.

- `pages_read { url: "https://www.infoq.com/presentations/<slug>/" }`. The transcript text and its topic headings are in the page's served HTML, so `pages_read` returns them. Only `/presentations/` pages; never a login or a paywalled page.
- One talk at a time, **at least 3 s between any two InfoQ requests** (its crawl delay), at most 3 InfoQ talks per run.
- Copy the passage verbatim from the `pages_read` text, under one topic heading (`section`). Check that it is an exact substring after collapsing whitespace, before sending.
- `study_putSources` with tier `curated`. A reading never backs a card or a standalone check (L35).
- **What a page may quote (the app's caps, `reading_source_overused`; they count passages only).** Per source: at most 2 readings on a page, at most 2,000 characters on a page, and at most 3,000 characters across every current page, other topics' pages included. A passage may be 1,200 characters, so two full-length passages from one talk (2,400) already break the 2,000 on a page. If another topic's page quotes 2,000 characters of the same talk, this page has 1,000 left. Prompts, explanations and the note are your own words and never quote the transcript beyond a few words.
