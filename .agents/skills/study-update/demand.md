# Demand: from postings to topics (L17, L21)

Demand says which submissions ask for a topic, with the line that shows it. The app turns it into the score (demand weighted by stage × gap × urgency); the skill only writes it, with `study_setDemand`.

## Reading a posting

For each active submission's posting (`postings_get`):

1. Read the whole description, requirements and "nice to have" included. Many Acme Bank postings are in Portuguese: read them as they are; the topic is in English, the quote stays in Portuguese.
2. List the **technical things the role will be asked about**: tools, systems, practices. Skip soft skills, benefits and generic lines ("passion for technology").
3. Map each to a topic slug from the list below (or from `study_listTopics`). Make a new slug only when nothing fits.
4. For each pair, copy **one quote**: the shortest line of the posting that shows it, word for word, up to 300 characters. Never paraphrase a quote and never write one from memory.

- Good quote: "Experience operating Kubernetes clusters in production (EKS or GKE)" → `kubernetes-operations`.
- Good quote: "Vivência com observabilidade: Prometheus, Grafana e OpenTelemetry" → `prometheus-promql` and `opentelemetry` (one quote may back two topics).
- Bad quote: "The role needs Kubernetes" (not in the posting).
- Bad mapping: "strong communication skills" → any topic.

A recruiter's mail (`mail_readThread`) that names interview subjects outranks the posting: add those topics with the mail's line as the quote.

## Writing it

One `study_setDemand` call per run, every touched topic in it:

```json
{ "topics": [
  { "slug": "kubernetes-networking", "title": "Kubernetes networking",
    "demand": [ { "submissionId": 6, "quote": "Experience with Kubernetes networking (CNI, Services, Ingress)" },
                { "submissionId": 11, "quote": "Conhecimento em redes no Kubernetes" } ] }
] }
```

- `setDemand` **replaces** each listed topic's demand. Read the topic's current entries first (`study_listTopics`) and send them all again with the new ones, minus submissions that are now rejected or withdrawn.
- A topic not listed is left alone.
- An unknown submission is refused (`submission_unknown`); the whole call fails, so check IDs.

## Keeping topics stable

The same idea must keep the same slug run after run, or the scores split and the pages duplicate.

- Before making a slug, look in `study_listTopics` and in this list.
- **Merge near-duplicates** into the broader existing slug: "K8s Services", "Kubernetes Ingress" and "CNI" all go to `kubernetes-networking`; "Grafana dashboards" goes to `observability-dashboards` only if dashboards themselves are asked about, else to `prometheus-promql`.
- Split only when a posting asks for the narrower thing on its own and it is big enough for its own page (say 5+ cards).
- Slugs: lower case, digits and single hyphens, 3 to 60 characters; the title is the readable name.
- Never rename a slug: pages, cards and history hang on it. Report a slug you think is wrong instead.

## Starting topic list (infrastructure, SRE, platform)

| Slug | Title | Covers |
|---|---|---|
| `kubernetes-core` | Kubernetes core objects | Pods, Deployments, ReplicaSets, StatefulSets, DaemonSets, Jobs, probes, rollouts |
| `kubernetes-networking` | Kubernetes networking | Services, kube-proxy, Ingress and Gateway API, CNI, DNS, NetworkPolicy |
| `kubernetes-scheduling` | Kubernetes scheduling and resources | Requests and limits, QoS, affinity, taints and tolerations, autoscaling (HPA, VPA, Cluster Autoscaler, Karpenter) |
| `kubernetes-security` | Kubernetes security | RBAC, ServiceAccounts, Pod Security, secrets, admission control |
| `kubernetes-operations` | Operating Kubernetes | Upgrades, etcd, control plane, troubleshooting nodes and Pods, managed clusters (EKS, GKE) |
| `helm` | Helm | Charts, values, templating, releases |
| `gitops-argocd` | GitOps and Argo CD | Sync, drift, app-of-apps, progressive delivery |
| `terraform` | Terraform | State, modules, plan and apply, providers, drift, workspaces |
| `aws-networking` | AWS networking | VPC, subnets, routing, NAT, security groups, load balancers |
| `aws-iam` | AWS IAM | Policies, roles, IRSA and Pod Identity, least privilege |
| `gcp-platform` | Google Cloud platform | GKE, VPC, IAM, Cloud Load Balancing |
| `prometheus-promql` | Prometheus and PromQL | Metrics types, rate, histograms and quantiles, recording rules, alerting rules |
| `opentelemetry` | OpenTelemetry and tracing | Traces, spans, context propagation, the Collector |
| `logging` | Logging pipelines | Structured logs, Loki, Elasticsearch, retention |
| `slo-error-budgets` | SLOs and error budgets | SLIs, SLOs, error budgets, burn-rate alerts |
| `incident-response` | Incident response | On-call, severity, incident command, postmortems |
| `linux-troubleshooting` | Linux troubleshooting | Processes, memory, disk, file descriptors, systemd, perf tools |
| `networking-fundamentals` | Networking fundamentals | TCP, DNS, HTTP, TLS, load balancing |
| `postgres` | PostgreSQL | Indexes, query plans, MVCC and vacuum, replication, connection pooling |
| `ci-cd` | CI/CD pipelines | Build, test, release strategies (blue-green, canary), GitHub Actions |
| `containers` | Containers | Images, layers, runtimes, cgroups and namespaces |
| `service-mesh` | Service mesh | Istio, Linkerd, mTLS, traffic shifting |
| `distributed-systems` | Distributed systems | Consistency, consensus, queues, idempotency, backpressure |
| `system-design` | System design | Capacity planning, caching, sharding, availability trade-offs |
| `go-language` | Go | Concurrency, goroutines and channels, the standard library |
| `python-language` | Python | Scripting, packaging, async |
| `ai-infrastructure` | AI infrastructure | GPU scheduling, model serving, MLOps pipelines |
| `cost-optimization` | Cloud cost optimization | Rightsizing, spot, reserved capacity, FinOps |

Add a row here when a new slug proves stable (used in two runs), so the next run reuses it.
