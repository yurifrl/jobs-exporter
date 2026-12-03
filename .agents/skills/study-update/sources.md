# Sources (L4, L12, L13)

Web search finds addresses. `pages_read` reads them (Firecrawl Local, through the app). `task study:transcript -- <id>` reads a YouTube talk's English subtitles. Nothing else opens a page.

## Never LinkedIn

`linkedin.com` and `lnkd.in` are never opened, in any way: not through `pages_read` (it refuses them anyway), not in a browser, not a submission's form address, not a company page, not a post someone linked. `study_putSources` refuses a LinkedIn address too. If a search result is on LinkedIn, skip it and find the same content elsewhere.

## The three tiers

| Tier | What | Used for | Never used for |
|---|---|---|---|
| `primary` | Official docs of the project or vendor, specifications and RFCs, the Google SRE books, a company's own engineering blog and open-source repos, talks by the engineers who built the thing | Every fact on a card, every check's answer and explanation, summary lines | (none) |
| `curated` | Recorded conference talks (KubeCon, SREcon, PromCon, PGConf, re:Invent), hands-on sites (SadServers, Killercoda, pgexercises, PromLabs training), well-known books and blogs by practitioners | Clips; the shape of an exercise (what to ask, which mistake is common) | A card's or check's source (the app refuses it) |
| `anecdotal` | Reddit, GitHub interview-question lists, Glassdoor, Blind, forum threads | Choosing topics: "interviewers at X ask about Y" | Any fact. Shown as unverified. Never opened when the site blocks automated reading (a captcha, a login wall, a 403 from `pages_read`): leave it, do not retry another way |

Be honest with the tier. A blog post that restates the docs is `curated`, even when it is right; cite the docs instead. `reddit.com`, `glassdoor.*`, `teamblind.com` and `blind.com` can only be `anecdotal` (the app refuses another tier).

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
| Kubernetes (core, networking, scheduling, security) | kubernetes.io/docs (Concepts, Tasks, Reference), github.com/kubernetes/enhancements (KEPs) | KubeCon talks on the CNCF YouTube channel, Killercoda Kubernetes scenarios |
| Helm, Argo CD, GitOps | helm.sh/docs, argo-cd.readthedocs.io, opengitops.dev | KubeCon / ArgoCon talks |
| Terraform, IaC | developer.hashicorp.com/terraform/docs, the provider docs on registry.terraform.io | HashiConf talks |
| AWS (VPC, IAM, EKS) | docs.aws.amazon.com (user guides), the AWS Well-Architected framework | re:Invent talks (AWS Events channel) |
| GCP (GKE, VPC, IAM) | cloud.google.com/*/docs, the GKE docs | Google Cloud Next talks |
| Prometheus, PromQL, alerting | prometheus.io/docs (Querying, Practices, Alerting) | PromCon talks, PromLabs blog and training |
| OpenTelemetry, tracing, logs | opentelemetry.io/docs, the W3C Trace Context spec | KubeCon observability talks |
| SLOs, error budgets, incident response, on-call | sre.google/books (SRE book, SRE workbook), the Google SRE "Postmortem culture" chapter | SREcon talks (USENIX channel) |
| Postgres (indexes, MVCC, replication) | postgresql.org/docs/current | PGConf talks, pgexercises.com for the shape of SQL exercises |
| Linux, networking, troubleshooting | man7.org (man pages), kernel.org docs, the RFCs (TCP, DNS, HTTP) | SadServers scenarios, Brendan Gregg's site for performance method |
| Distributed systems, system design | Papers by the authors (Raft, Dynamo, Spanner), the company's engineering blog | Conference talks by those engineers |
| Go, Python, TypeScript | go.dev/doc, docs.python.org, typescriptlang.org/docs | GopherCon, PyCon talks |
| The employer itself | Its engineering blog, its open-source repos, talks by its engineers | Interviews with its engineers |

For a company in Yuri's tracker (C6 Bank, Supabase, ...), search its engineering blog and talks first: what it runs is the best signal for what its interview covers.

## Reading with `pages_read`

- One page per call; the answer has `title`, `finalUrl`, `text` (markdown), `truncated` and `length`.
- `truncated: true`: the page is longer than 60,000 characters. Use the section you need, or find the narrower page (docs usually have one page per concept).
- `page_refused` (`BAD_REQUEST`): LinkedIn, or an address of this machine or its network, before or after a redirect. Do not try another way.
- `page_status` (`BAD_GATEWAY`): the page itself answered an error (403, 404, 500). Skip it; a 403 or a captcha means the site blocks automated reading: leave it.
- `firecrawl_not_configured` (`PRECONDITION_FAILED`) or `firecrawl_failed` (`BAD_GATEWAY`): Firecrawl is off or down. Stop the run and report it; never fall back to another fetch tool.
- Register the page with `study_putSources` using the address you read (`finalUrl` when it redirected), its real title and its tier. `readAt` may be left out.

## Clips and transcripts (L12)

- Only YouTube (`clip_not_youtube` otherwise). Get the video ID from search, then run `task study:transcript -- <id or url>`: it prints `# title (id), mm:ss` and then `[mm:ss] text` lines. It never downloads the video.
- Exit 3 (no English transcript) or 4 (unavailable): no clip from that video.
- Pick the segment by reading the transcript: start a few seconds before the point begins, end when it is made. Six minutes or less. Write the takeaway from what is said in that segment, and fact-check it against the segment's text (SKILL.md step 5).
- The clip's source is the video's address, tier `curated` (a talk by the project's own engineers may be `primary`). Never anecdotal.
