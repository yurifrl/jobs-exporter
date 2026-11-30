---
title: Multi-tenant exporter (login, shared job data, embedded browser, agents on substrate)
date: 2026-11-30
description: Turn the single-user exporter into a multi-user app. Covers login and MCP login copied from budget, per-user data, shared feeds, a query cache for search sources, an embedded browser the user and the AI share, and agents fired on agent-substrate through ax.
tags: [multi-tenant, auth, oauth, mcp, browser, agents, ax, substrate]
---

# Multi-tenant exporter (MT-plan)

Status: proposed, 2026-11-30. Decisions are numbered **T1, T2, ...**. Yuri answered T1, T2 and T6 to T11 on 2026-11-30. All decisions are answered. This plan assumes the deploy plan (`2026-11-30_kubernetes-deploy.md`) is done first. The app then runs single-user on the tailnet, and this plan opens it to more users.

## Where we start (from the code, 2026-11-30)

- **No auth.** `apps/api/src/origin.ts` trusts loopback. The caller (`page`, `cli`, `mcp`, `chat`, `agent`, `schedule`) comes from a header, `x-exporter-started-by`. `attendedOnly` operations (submit, send mail, review, ...) are safe only because the API is local.
- **No `user_id` anywhere.** Yuri is hard-coded in several places:
  - column defaults `'yuri'`;
  - the enums `["yuri","ai"]` and `["yuri","claude"]`;
  - unique keys that cover the whole table: `companies.name_key`, `profile_entries.key`, `cv_items.slug` and `cv_versions.name`;
  - one-row tables: `run_budget` and `raw_retention`;
  - prompts that name Yuri.
- **Already shared by design:**
  - `raw_postings`, which is unique on (source, source_posting_id);
  - `posting_origins`, `jobs`, `posting_classifications` and `plugins`.
- **Per user by nature:** `filters` and everything under them, `runs` of kind `search`, `submissions*`, `companies*`, `profile*`, `cv*`, `mail*`, `agent_runs*` and `submission_attempts`.
- **The `postings` view** means "linked from any enabled filter". That is implicitly Yuri's list.
- **`sql_query`** runs AI-written SQL as one read-only role. With more than one user it would show everyone's filters and runs.
- **Mail** runs `gws` as one Google account.
- **The browser** gets a fresh Playwright context for each attempt and keeps no cookies.

## Phases

| Phase | What | Depends on |
|---|---|---|
| MT1 | Users and web login | deploy |
| MT2 | MCP login (OAuth 2.1) and CLI login | MT1 |
| MT3 | Tenancy: an owner on every row, scoping, and RLS for `sql_query` | MT1 |
| MT4 | Shared job data: shared feeds and a cache for search queries | MT3 |
| MT5 | Agents fired on agent-substrate through ax | MT3 |
| MT6 | Embedded browser shared by the user and the AI | MT3 (and MT5 for the AI side) |
| MT7 | Mail and calendar for each user (Google OAuth) | MT3 |
| MT8 | Public exposure (`*.syscd.live`), invites and quotas | MT1 to MT3 |

MT4, MT5 and MT6 do not depend on each other and can run in parallel.

---

## MT1: users and web login

Copy budget's own auth code. budget uses no auth library: it is Hono and raw `pg`. Our API is oRPC on Bun with Drizzle, so the routes become plain `fetch` handlers mounted in `apps/api/src/app.ts` before the oRPC handler.

- **New package `packages/accounts`** (proposed name; it offers "who the user is").
  - Tables: `users` (id uuid, email unique lower-case, name, role `admin|user`, status `active|disabled`, `created_at`, `signed_in_at`).
  - Session JWT issue and verify, ported from `budget/api/src/user/auth.ts`. Sessions are stateless HS256, `kind: "session"`, signed with `SESSION_SECRET`.
  - `resolveOrCreateUser(email)` with an advisory lock. The first user becomes admin.
- **Login methods (T1, agreed 2026-11-30): all three, like budget.** Google OIDC, Cloudflare Access, and email + password for users an admin creates.
  - Port `user/{google,access,access-routes,password,throttle}.ts`: argon2id through `Bun.password`, a lockout per email, and `session_version` so a password change ends old sessions.
  - Sign-in is limited to invited emails (T11, MT8).
- **Cookie:** `exporter_session`, httpOnly, Secure, SameSite=Lax, 30 days.
- **Replace the origin check with a principal on every request.** `apps/api/src/startedBy.ts` stops trusting the header.
  - `page` means a valid session cookie.
  - `mcp` means an OAuth access token (MT2).
  - `cli` means a CLI token (MT2).
  - `agent` means a run token minted for each run (MT5), tied to one user and one agent run, that expires when the run ends.
  - `schedule` means the worker's service token, which acts as the user who owns the filter.
- **`attendedOnly` now means "first-party session only".** This is budget's `requireFirstPartySession`. The rule "the app drafts, the user approves" carries over unchanged, generalised from Yuri to each user.
- **Port:** `budget/api/src/user/{auth,google,return-to,session-cookie}.ts`, trimmed. Check the Google `id_token` signature against Google's JWKS; budget does not.
- **Done:** the page redirects to Google when signed out. API tests cover each caller kind. A request without a principal gets 401. A request with the old `x-exporter-started-by: page` header gets 401.

### Admin and features (copied from budget)

- `users.role` is `admin | user`. The first user becomes admin.
- **Features:** the list lives in code (port `budget/shared/src/features.ts`). Stored values live in `feature_overrides` (port budget's migration `0103_feature_overrides.sql`): a value for everyone (`user_id` null) or for one user. A value resolves in this order: the user's override, the everyone value, then the default in code. The API enforces it (`isEnabled`); the page only shows or hides.
- **First features:**
  - `shared-anthropic-key`: may use the installation's Claude key (T8).
  - `shared-brightdata-key`: may run LinkedIn searches on the installation's Bright Data account.
  - `agents-on-ax`: may start agents in the sandboxes (MT5).
  - `embedded-browser`: may open the browser in the submission page (MT6).
- **Admin page:** a tab or app for admins only, with Users (invite, disable, role) and Features (everyone switch, per-user overrides). It is modelled on `budget/admin/src/pages/{Users,Features}.tsx` and rebuilt in `apps/web`.

## MT2: MCP login and CLI login

Copy `budget/api/src/oauth/*` almost as is. It is self-contained.

- Metadata: `/.well-known/oauth-protected-resource[/mcp]` and `/.well-known/oauth-authorization-server`.
- Client registration: `POST /oauth/register`. This is RFC 7591 dynamic registration, public clients only, with the redirect URI rules for loopback and the claude, cursor and vscode schemes.
- Authorization: `GET`/`POST /oauth/authorize`, with a consent page and a CSRF token tied to the user and the request.
- Tokens:
  - `POST /oauth/token`: S256 PKCE, refresh tokens that rotate, and reuse detection.
  - `POST /oauth/revoke`.
  - Access tokens are JWTs with `kind: "access"`.
- Tables: `oauth_clients`, `oauth_grants`, `oauth_codes` and `oauth_refresh_tokens`, the last two stored as hashes only. This is migration `0025_oauth.sql` from budget, renumbered.
- **`/mcp`** gives 401 with `WWW-Authenticate: Bearer resource_metadata=…`, which starts Claude Code's login flow.
  - Scopes are `read` and `write`. A token with `read` only sees `kind: read` tools.
  - Our MCP tools already call contract procedures, so the user's principal goes into the oRPC context and the scoping from MT3 applies the same way.
- **"Connected apps"** page: list and revoke grants (`/oauth/grants`).
- **CLI:** port `budget/api/src/cli/{auth,credentials}.ts`. `jobs login` runs the loopback PKCE flow and stores tokens in `~/.config/exporter/credentials.json` with mode 0600.
- **Done:**
  - `claude mcp add --transport http exporter https://exporter.syscd.tech/mcp` signs in through the browser and lists the tools.
  - Revoking the grant on the page makes the next call fail.
  - The ports of budget's `oauth.test.ts` and `mcp.test.ts` pass.

## MT3: tenancy

- **How to scope (T2, agreed 2026-11-30: C).**
  - A. Scope in the app layer: every query in a feature package takes `userId`. This is budget's model.
  - B. Postgres RLS on every per-user table, with `SET LOCAL app.user_id` in a transaction for each request.
  - C. A, and RLS only on the read-only role that `sql_query` uses.
  - Recommended: **C**. Packages stay explicit and testable. The one path where the model writes its own SQL is fenced by the database: RLS policies on the read-only role, and `sql.query` runs in a read-only transaction after `SET LOCAL app.user_id`.
- **Migration:**
  - Add `user_id uuid not null references users` to every per-user table listed above.
  - Backfill with Yuri's user, which is created before the migration runs by `EXPORTER_BOOTSTRAP_ADMIN_EMAIL`.
  - Unique keys become per user: `(user_id, name_key)`, `(user_id, key)`, `(user_id, slug)` and `(user_id, name)`.
  - The `'yuri'` defaults and enums become `user | ai`. The display name comes from `users.name`.
- **`run_budget` becomes per user,** or per user plus a global ceiling (T3: per user plus a global ceiling). `raw_retention` stays global.
- **Views:** `postings`, `visible_jobs` and `visible_classifications` become per user: linked from an enabled filter *of the current user*. They become functions or carry a `user_id` column that RLS filters on.
- **Retention:** a posting that any user has a submission for is kept. This is fine; it is a shared fact, not a leak.
- **Companies (T4: per user, option A):**
  - A. Each user has their own list, with their notes and people.
  - B. A shared `companies` catalog, with notes and people per user.
  - Recommended: **A** for now, because notes and contacts are personal. A later step can link companies to a shared ATS board.
- **Prompts and agents:** "Yuri" in agent files and MCP instructions becomes "the user". The user's name comes from the profile.
- **Done:**
  - A test with two users: user B cannot read, list, update or `sql_query` any of user A's rows, for every contract operation. This is a generated test that walks `listProcedures()`.
  - `migrate.test.ts` also checks that every per-user table has `user_id` and an RLS policy for the read-only role.

## MT4: shared job data and the query cache

The idea: fetch each piece of job data once, and give each user their own view.

### Feed sources (no provider-side filter)

himalayas, remotive, remoteok, weworkremotely, jobicy, greenhouse, lever and ashby.

- They stay global, as they are now. One schedule syncs for everyone into `raw_postings`. Each user's filters link stored postings by rule (`packages/filters/src/link.ts`) into `filter_postings`.
- **ATS boards** (Greenhouse, Lever, Ashby): `sources.settings` holds one global board list. Change it to `source_boards(user_id, plugin, board)`. The sync fetches the union of all users' boards, once per board.

### Search sources (provider-side filter)

linkedin.brightdata, linkedin.apify and wellfound.apify: paid, and filtered by title, location, remote and age.

- **New table `search_queries`:**
  - `id`, `plugin`, `query_key` (unique on (plugin, query_key)), `input` jsonb (normalised), `last_run_id`, `last_fetched_at`.
  - The key is a hash of the normalised input: title lower-cased, trimmed, spaces collapsed; locations sorted; `remote`; `maxAgeDays` rounded to the provider's buckets (24h, 7d, 30d) so near-identical queries share.
- **Filters subscribe to queries.** A filter's search plugins resolve to `search_query_id`s through `filter_queries(filter_id, search_query_id)`.
- **A run becomes a fetch of a query,** not of a filter.
  - When a filter's schedule fires, or a user presses run, the API looks up the query.
  - If `last_fetched_at` is within the freshness window (T5, open; proposed 12 hours for LinkedIn), it does not fetch. It links that run's stored postings to the filter, as a `local_link` run.
  - Otherwise it fetches once. Every filter subscribed to the query gets linked when the run finishes.
  - Two users asking for the same thing at the same time share one in-flight run: the Temporal workflow ID is `search-<query_id>-<window>`, so a second start finds the running one.
- **Schedules:** one Temporal schedule per active query, at the tightest interval among its subscribers. Filter schedules no longer each start a run.
- **Cost (T6, agreed by Yuri 2026-11-30: "it eats on both budgets"):** every user whose filter gets the results is charged the full cost of the fetch in their own `run_budget`, cache hits included. The shared fetch saves money for the platform, not for the user.
- **Done:** two users with the filter "Senior Backend Engineer", remote, LinkedIn: one Bright Data call and two filters with the same postings. A test asserts one `runs` row of kind `search` and two `filter_postings` sets. A third user with "senior  backend engineer " hits the same key.

## MT5: agents on agent-substrate through ax

There are two ways to bring an agent:

1. **The user's own agent over MCP** (MT2). Their Claude Code or other client logs in with OAuth and uses the tools. Nothing runs on our side.
2. **Agents the app fires.** These are our agent files (`agents/*.yaml`), started from the page, a schedule or another agent. Today they run inside the worker (`apps/worker/src/workflows/agentRun.ts`, model calls through the AI SDK).

For (2), add a second runner on the cluster's sandbox stack. `agent-substrate` (namespace `ate-system`) provides gVisor sandboxes. `ax` (namespace `ax-system`) is the task layer on top: Tasks are applied and resumed with `ax apply` and `ax resume`, and `ax ssh` gives stdio into a task. **Substrate alone has no task API that we would want to drive, so we go through ax** (T7, agreed 2026-11-30). A working proof of concept already exists: `.worktrees/ax-substrate/scripts/ax-poc/` (`host.ts`, `guest.ts`). The loop runs in a sandbox with **no network**, and the host answers model calls and tool calls over `ax ssh` stdio.

- **Runner choice for each agent file:** add `runner: worker | ax` (default `worker`) to the agent YAML. This is a contract change in `packages/agents` (open/closed: a new runner; the existing loop is untouched).
- **The `ax` runner:** a Temporal activity in the worker plays the POC's `host.ts` role.
  1. Stage `guest.ts`, `loop.ts` and `run.json`, then run `ax apply` and `ax resume`.
  2. Relay the model calls: the worker holds the model key; the sandbox never sees it.
  3. Relay tool calls to the API with the run's own token: the `agent` caller, scoped to one user (MT1).
  4. `ax delete` the task when done.
  - The sandbox has no network, so it cannot reach LinkedIn, our database or the user's secrets.
- **Worker image:** add the `ax` CLI. Set `AX_SERVER=http://ax-server.ax-system.svc:8080`, which is only reachable inside the cluster: ax has no auth.
  - Pin the sandbox image by digest. The POC uses `ghcr.io/yurifrl/ax/claude-code:v0.4.0-rc.1@sha256:…` and stages a bun binary.
  - Building our own guest image with bun included saves the staging step.
- **Heavier agents** (Claude Code or omp headless inside the sandbox, like `agents/examples/ax/03-agent-task.yaml`) are a later option. They need network egress through agentgateway with an allow-list, and a model key in the sandbox. Out of scope for MT5.
- **Model key (T8, Yuri 2026-11-30): bring your own key by default, plus a feature an admin can turn on.** This is copied from budget's `shared-jev-key`.
  - Each user saves their own Anthropic key. It is encrypted with the installation's master key: port `budget/api/src/core/secret-box.ts` (AES-GCM, versioned key, `CREDENTIALS_ENCRYPTION_KEY`).
  - The feature `shared-anthropic-key` (default off) lets a user run agents and chat on the installation's `ANTHROPIC_API_KEY` instead. It can be turned on for everyone or for one user.
  - With neither, agent runs and chat are refused with a clear message.
  - The per-user token budget still applies (`AGENT_MAX_TOKENS`, `run_budget`).
  - Features and the admin page land in MT1 (see "Admin and features").
- **Done:**
  - `agents/company-brief.yaml` with `runner: ax` finishes from the page on the cluster.
  - Its steps show in the Agents tab.
  - `ax get tasks` is empty afterwards.
  - The run's tool calls appear with `started_by = agent` and the right `user_id`.

## MT6: embedded browser

**Goal:** on a submission page the user sees a live browser opened at that job's apply page. They log in (to the ATS, Workday and so on) by hand. Then an agent, or the submit step, uses **the same browser instance with the same cookies** to read the form, gather data and fill it. The user watches and can take over at any time.

### Parts

1. **A browser session for each user,** with a persistent profile (cookies, storage) on a volume, one per user. Pages can be opened in it for each submission.
2. **A live view in the page.** It shows the screen and takes keyboard and mouse input. It is embedded in the submission page in an iframe or canvas, authenticated with the user's session.
3. **Control by the AI** over CDP or Playwright `connectOverCDP` on the same browser. `packages/forms` and `packages/apply` get a driver that attaches to "the user's browser" instead of opening a fresh context.
4. **A lock** so the user and the AI do not type at once. The UI shows "AI is driving" or "You are driving", and the user can take control.

### Options (T9, agreed 2026-11-30: Steel Browser; a 1-day spike confirms it, neko is the fallback)

| Option | What | Live view | AI control | Notes |
|---|---|---|---|---|
| A. Steel Browser (open source, self-hosted) | A browser API built for agents | Built-in session viewer | CDP, Playwright, Puppeteer | Sessions and profile persistence built in. Closest to the goal |
| B. neko (m1k1o/neko) | Chromium in a container, streamed over WebRTC | Very good, low latency | CDP if we expose the debug port | Made for humans first; we add CDP |
| C. Our own: Playwright + CDP `Page.startScreencast` over a websocket | Frames to a canvas, input through `Input.dispatch*` | Fair (JPEG frames) | Native | Most code; full control; no extra service |
| D. camofox (already in the cluster, `camofox.camofox.svc:9377`) | Anti-detect browser service | Unknown | Its own API | Check in the spike; likely not interactive |

Recommended: spike **A**, with **B** as the fallback. Run one browser pod per active user, started when needed and stopped after N minutes idle. The pod comes from a small "browser sessions" controller in the worker (a Temporal workflow per session), not from a CRD.

### Which browser does what (agreed by Yuri, 2026-11-30)

- **Steel** handles everything that needs the user or an action on the page: logging in, taking over, and filling and submitting forms. The AI drives it over CDP, and the user confirms the final submit on the page.
- **Firecrawl Local** handles everything that only reads (pages, forms), using Steel's cookies so it can read pages behind the user's login. The cookies are passed as a `Cookie` header on each scrape; the spike proves this.
- **Playwright goes away.** It is already out of the chart. It leaves the code and Compose once the Steel submit driver replaces `packages/apply/src/playwright.ts`.

### Rules that change

- **LinkedIn (T10, agreed 2026-11-30: blocked; the rule stays).**
  - The cluster's traffic leaves through the home IP, so an embedded browser that opens LinkedIn is the same thing the AGENTS.md rule forbids. The current exception covers only an agent reading one apply page.
  - Proposed: the embedded browser blocks `*.linkedin.com` and `*.licdn.com` with host resolver rules and a Cilium FQDN deny, the same as Playwright today. LinkedIn applications stay "the user opens LinkedIn in their own browser".
  - Any other choice needs Yuri to change the rule, and the plan to name which egress it uses (for example a residential proxy from Bright Data).
- **"The app drafts; the user approves."** The AI may read and fill in the embedded browser. The **final submit click** still goes only through `submissions.submit` after the user confirms on the page. The browser driver refuses to click a submit control on its own.
- **Stored logins are sensitive.** Profile volumes are per user, never mounted into agent sandboxes, encrypted at rest (Longhorn encrypted StorageClass), and can be deleted from the page ("Forget my browser logins").

### Done

- From a submission, "Open browser" shows the apply page live within 5 seconds.
- The user logs in. "Read the form" (`submissions.readForm`) then runs against that logged-in page and returns its fields.
- Closing and reopening a day later is still logged in.
- User B cannot attach to user A's session: a test, plus a manual check.

## MT7: mail and calendar for each user

- Replace `gws` (one account) with Google OAuth for each user: scopes `gmail.modify` and `calendar.readonly`, asked for incrementally after sign-in.
- Refresh tokens are stored encrypted in `user_google_tokens`.
- `packages/mail` keeps its interface. A new driver implementation calls the Gmail REST API with the user's token. `gws` stays the driver for local dev.
- `mail.send` stays `attendedOnly`.
- **Done:** two users link their own Gmail threads and neither sees the other's.

## MT8: public exposure, invites and quotas

- **Invites (T11, agreed 2026-11-30):** an admin page that adds emails to an allow-list, which is what lets someone sign in.
- **Quotas:** per user, for Bright Data spend, agent tokens and browser minutes.
- **Public host:** `exporter.syscd.live` with a Cloudflare Access bypass for the app host (the app does its own auth, as budget does), set in home-systems-values `cloudflare-access`. The Temporal UI and ax stay on `*.syscd.tech`.
- **Security review:** before going public, run `agentic-owasp` over the auth, OAuth and tenancy code, then review it in a fresh session.

---

## Decisions

| # | Question | Answer |
|---|---|---|
| T1 | Login methods | All three, like budget (Yuri) |
| T2 | Scoping | App-layer `user_id`, plus RLS on the `sql_query` role (Yuri) |
| T3 | Bright Data budget | Per user, plus a global ceiling (default, not objected to) |
| T4 | Companies | Per user (default, not objected to) |
| T5 | Freshness window for shared queries | 12 h for LinkedIn (default, not objected to) |
| T6 | Who pays for a shared fetch | Every user who gets it pays the full cost (Yuri) |
| T7 | Agents: ax, or substrate's API directly | ax (Yuri) |
| T8 | Model key | Bring your own by default; the admin feature `shared-anthropic-key` grants the installation's key (Yuri) |
| T9 | Embedded browser tech | Steel Browser, after a spike (Yuri) |
| T10 | LinkedIn in the embedded browser | Blocked; the rule stays (Yuri) |
| T11 | Who may sign up | Admin invites (Yuri) |

## How the work is split

Each phase gets its own design doc in `docs/designs/` before any code is written, as the SM versions do. Each phase is built in its own worktree under `.worktrees/`. Sonnet subagents write well-specified tasks. Opus does the auth, OAuth and RLS work. A fresh session reviews each phase, and that review is the phase's last check alongside `bun run typecheck && bun run lint && bun run test`.
