---
title: Deploy exporter to talos-default with Argo CD
date: 2026-11-30
description: Helm chart in deploy/chart, images on private GHCR built by GitHub Actions, an Argo Application in home-systems, shared CNPG Postgres, and automatic rollout on push.
tags: [deploy, kubernetes, argocd, helm, github-actions, ghcr]
---

# Deploy exporter to talos-default (K-plan)

Status: proposed, 2026-11-30. Decisions are numbered **K1, K2, ...**; anything still waiting for Yuri is marked *open*.

## Done means

Each check passes or fails:

1. `helm lint deploy/chart` and `helm template deploy/chart -f deploy/chart/values.yaml` render without errors (in CI and locally).
2. A push to `main` in `yurifrl/jobs-exporter` runs `.github/workflows/deploy.yml`, which pushes `ghcr.io/yurifrl/exporter-{api,worker,firecrawl}:sha-<sha>`, all **private** (`gh api /users/yurifrl/packages/container/exporter-api --jq .visibility` → `private`).
3. The same workflow commits the new tags to `deploy/chart/values.yaml`. Argo shows `exporter` **Synced** and **Healthy** within 3 minutes, and `kubectl --context admin@talos-default -n exporter get deploy -o wide` shows the new tag.
4. `kubectl -n exporter get pods` shows api, worker, firecrawl, playwright, temporal-frontend/history/matching/worker/web all Running. No pod uses a Postgres image.
5. The `migrate` Job completes against `pg-rw.databases.svc.cluster.local:5432/exporter`.
6. `curl https://exporter.syscd.tech/api/openapi.json` from the tailnet answers 200. The page loads in a browser at `https://exporter.syscd.tech`.
7. `bun run typecheck && bun run lint && bun run test` still pass after `docker/` moves to `deploy/docker/`.

## What gets deployed

Everything in `compose.yaml` except Postgres, which is the shared CNPG cluster `pg` (namespace `databases`, service `pg-rw.databases.svc.cluster.local`).

| Compose service | In the cluster | Image |
|---|---|---|
| postgres | **not deployed**: CNPG managed role + `Database` CR in home-systems `k8s/applications/postgres.yaml` | — |
| temporal (dev server, SQLite) | Temporal Helm chart 1.8.0 on shared Postgres (`exporter_temporal`, `exporter_temporal_visibility`), copied from `budget.yaml` (K4) | upstream |
| migrate | Helm `Job` (Argo `Sync` hook, `BeforeHookCreation`), same image as the API, `bun src/migrate.ts` | `exporter-api` |
| api | `Deployment` + `Service` :4400 + Istio `VirtualService` | `exporter-api` |
| worker | `Deployment`, no Service | `exporter-worker` |
| firecrawl | `Deployment` + `Service` :3002, seccomp profile from `deploy/docker/firecrawl-local/seccomp.json` | `exporter-firecrawl` (built in CI, amd64) |
| playwright | `Deployment` + `Service` :3000, `mcr.microsoft.com/playwright:v1.65.1-noble`, `run-server` | upstream |

## Repository changes (this repo)

```
deploy/
  docker/firecrawl-local/   ← moved from docker/firecrawl-local (git mv)
  chart/
    Chart.yaml
    values.yaml             ← image tags pinned by CI (imageTags.*)
    templates/
      _helpers.tpl
      api.yaml              ← Deployment + Service + VirtualService
      worker.yaml
      firecrawl.yaml
      playwright.yaml
      migrate-job.yaml
      externalsecret.yaml   ← 1Password item "exporter" → Secret "exporter"
      evidence-pvc.yaml     ← only if K6 = PVC
.github/workflows/
  ci.yml                    ← typecheck, lint, test, helm lint (PRs and main)
  deploy.yml                ← build, push, pin tags
```

- `apps/api/Dockerfile` and `apps/worker/Dockerfile` stay next to their apps (locality of behavior). Only `docker/` moves (K2).
- Update every reference to `docker/firecrawl-local`: `compose.yaml` (`build.context`), `Taskfile.yml` (`task firecrawl`), `docker/firecrawl-local/README.md`, `build.sh` paths, AGENTS.md, README.md.
- Fix found during research: `apps/api/Dockerfile` does not copy `packages/apply/package.json` while the worker's does. Check that the API image still installs, and add it if needed.
- `apps/api/src/origin.ts` accepts only loopback and `api:4400`. Add an `ALLOWED_HOSTS` env (comma list, e.g. `exporter.syscd.tech`) so the page works behind the gateway, still refusing other hosts. HTTPS origin must be accepted for those hosts.
- Worker → API calls use `API_URL=http://exporter-api.exporter.svc:4400`; extend the "program" host allowance in `origin.ts` to that service name (from `API_INTERNAL_HOST`).

## GitHub Actions (K3)

`deploy.yml`, modelled on `budget/.github/workflows/deploy.yml`:

1. Trigger: push to `main` with paths `apps/**`, `packages/**`, `agents/**`, `deploy/docker/**`, `bun.lock`, `package.json`. Skip if the commit author is `github-actions[bot]` (no loop).
2. `permissions: { contents: write, packages: write }`; login to GHCR with `GITHUB_TOKEN`. New packages inherit the private repo's visibility; link them to the repo (`org.opencontainers.image.source` label) so they stay private.
3. Build with `docker/build-push-action` + buildx + GHA cache:
   - `exporter-api`, `exporter-worker`: `linux/amd64,linux/arm64` (cluster mixes amd64 and arm64 nodes).
   - `exporter-firecrawl`: `linux/amd64` only (the Rust build needs ~6 GB RAM; the chart pins it with `nodeSelector: kubernetes.io/arch: amd64`). Only rebuilt when `deploy/docker/firecrawl-local/**` changes; otherwise the old tag stays.
4. Tag `sha-<short sha>` (+ `latest`).
5. `yq -i '.imageTags.api = "sha-…"' deploy/chart/values.yaml` (and worker/firecrawl), commit as `github-actions[bot]` with `[skip ci]`, push with 3 rebase-retries.

No pull secrets: every Talos node already has GHCR auth for `ghcr.io` (`nostos/templates/*.yaml`, `op://kubernetes/ghcr-image-pull-secret`).

## Rollout on push (K1, agreed 2026-11-30: A)

| Option | How | For | Against |
|---|---|---|---|
| **A. Tag pin in this repo** (budget, syscd-app do this) | CI commits `imageTags` into `deploy/chart/values.yaml`; Argo watches this repo | Proven here; every deploy is a git commit; rollback = `git revert`; no extra controller | Bot commits on `main`: local `git pull --rebase` before push |
| B. Argo CD Image Updater (used by ourtube) | `ImageUpdater` CR tracks `ghcr.io/yurifrl/exporter-*` newest `sha-*` by build time | No bot commits in this repo | Polls every 2 min; three images to keep in step; state lives outside git unless write-back is set |
| C. Commit to home-systems | CI pushes the tag into home-systems | Single source of deploy truth | Needs a cross-repo token; mixes app churn into infra history |

Recommended: **A**.

## home-systems changes (pushed straight to main, per its AGENTS.md)

1. **1Password item `exporter`** (vault `kubernetes`), fields: `DATABASE_URL`, `DATABASE_READONLY_URL`, `EXPORTER_DB_PASSWORD`, `EXPORTER_READONLY_PASSWORD`, `TEMPORAL_DB_PASSWORD`, `BRIGHTDATA_API_TOKEN`, `APIFY_TOKEN`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `CHAT_MODEL`, `FIRECRAWL_TOKEN`, `ARGOCD_SSH_PRIVATE_KEY`. Yuri creates it (or I script it like `budget/scripts/create-1password-item.sh` once approved; it writes to his vault).
2. **`k8s/applications/postgres.yaml`**: managed roles `exporter` (login, createrole) and `exporter_temporal`; `Database` CRs `exporter` (owner `exporter`), `exporter_temporal`, `exporter_temporal_visibility`, `databaseReclaimPolicy: retain`. The `basic-auth` secrets come from ExternalSecrets in `databases` declared inside `exporter.yaml` (budget pattern).
   - `exporter_readonly` is **not** a CNPG managed role. `migrate.ts` creates and alters it, and on PG 16 altering another role needs CREATEROLE plus ADMIN on that role. So the managed role `exporter` gets `createrole: true`, and migrate keeps owning the read-only role (review finding, 2026-11-30).
3. **`k8s/applications/exporter.yaml`**: Application in `argocd`, namespace `exporter`, ambient label, automated prune + selfHeal, sources:
   - `git@github.com:yurifrl/jobs-exporter.git`, `path: deploy/chart`, `targetRevision: main`, `valueFiles: [values.yaml]`.
   - `https://go.temporal.io/helm-charts` `temporal` 1.8.0, `releaseName: exporter-temporal`, values copied from budget (postgres12 driver, `numHistoryShards: 512`, hooks off, admintools on, UI on).
   - `k8s/charts/support` for the `databases`-namespace ExternalSecrets, the `argocd-exporter` repository secret (deploy key), and the Temporal UI VirtualService on `exporter-temporal.syscd.tech`.
4. Deploy key: read-only deploy key on `yurifrl/jobs-exporter`, private half in 1Password `exporter.ARGOCD_SSH_PRIVATE_KEY`.
5. Firecrawl seccomp: add `machine.seccompProfiles` entry `firecrawl.json` (content of `deploy/docker/firecrawl-local/seccomp.json`) to the amd64 Talos node templates in `nostos/templates/`. This changes node config, so it waits for Yuri's OK.
6. Verify: `helm template` the chart; push; `kubectl get application exporter -n argocd -o jsonpath='{.status.sync.status} {.status.health.status}'` → `Synced Healthy`.

## Exposure (K5)

Until login exists (multi-tenant plan, MT1), the API has **no auth**. So:

- Page + API at `exporter.syscd.tech` only (tailnet, `syscd-tls`), never `*.syscd.live`.
- Temporal UI at `exporter-temporal.syscd.tech`.
- `/mcp` reachable on the tailnet; Claude Code on the Mac points at `https://exporter.syscd.tech/mcp`.

## Submitting and its screenshots (K6, set aside 2026-11-30)

Yuri: the submit step should run through Firecrawl, take no screenshots, and use Longhorn if it ever needs a shared folder. Firecrawl Local cannot click or type, so which driver submits in the cluster is set aside. Until it is decided, `SUBMIT_DRIVER` stays `off` in the chart and `EVIDENCE_DIR` is an emptyDir.

## Things that keep working as they are

- `SUBMIT_DRIVER` defaults `off` in the chart; turning it on is one value.
- `AGENTS_ENABLED`, `MAIL_ENABLED`, `CALENDAR_ENABLED` default off. `gws` is not in the image; mail stays local-only until the multi-tenant plan's MT7.
- LinkedIn rule: the cluster egresses through the home IP, the same as this Mac. The Playwright launch header and Firecrawl `/etc/hosts` LinkedIn blocks stay; the chart adds a Cilium `CiliumNetworkPolicy` with `toFQDNs` deny for `*.linkedin.com` and `*.licdn.com` on the playwright and firecrawl pods as a second wall.
- Local dev (`task dev`, Compose) is unchanged apart from the `deploy/docker` path.

## Tasks, each with its check

| # | Task | Check | Model |
|---|---|---|---|
| T1 | `git mv docker deploy/docker`, fix references | `rg -n 'docker/firecrawl-local' --glob '!deploy/**'` empty; `docker compose config` OK; tests pass | Haiku |
| T2 | `ALLOWED_HOSTS` + internal host in `origin.ts`, with tests | `bun test apps/api` | Sonnet |
| T3 | Evidence in Postgres (if K6 = A): migration, `evidence.ts`, `attemptImage` | tests in `packages/apply`, `apps/api` | Sonnet |
| T4 | `deploy/chart` | `helm lint`, `helm template` | Sonnet |
| T5 | `ci.yml` + `deploy.yml` | `actionlint`; first run green; packages private | Sonnet |
| T6 | home-systems: postgres roles/DBs, `exporter.yaml`, secrets | `helm template`; Argo Synced/Healthy | Opus (me), after Yuri creates the 1Password item |
| T7 | End-to-end check list above | all 7 checks | me |
| T8 | Fresh-session review of T1–T6 | review notes addressed | Opus subagent |

Order: T1, T2, T3 in parallel → T4 → T5 → (1Password item) → T6 → T7 → T8.
