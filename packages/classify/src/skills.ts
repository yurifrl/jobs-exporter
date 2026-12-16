// The skills and tools a posting mentions, by canonical name (D70,
// proposed). The one skill list of the app: `stats.topSkills` counts these.
// It leans on the user's field (SRE, platform, AI agent infrastructure) and the
// profile's core skills, plus the wider market (frontend, data, soft
// skills) so the stats can compare. Add a line to track more, and bump
// CLASSIFIER_VERSION so stored postings are classified again.
//
// A pattern without the `i` flag is case-sensitive on purpose: "Go", "Rust",
// "Helm" and "Chef" are ordinary words in lower case.

const SKILLS: [string, RegExp][] = [
	// Orchestration and GitOps
	["kubernetes", /\b(kubernetes|k8s|eks|gke|aks|openshift)\b/i],
	["helm", /\bHelm\b|\bhelm (chart|charts)\b/],
	["argocd", /\bargo ?cd\b/i],
	["flux", /\bFlux ?(CD)?\b/],
	["crossplane", /\bcrossplane\b/i],
	["docker", /\b(docker|containerd|podman)\b/i],
	["istio", /\bistio\b/i],
	["linkerd", /\blinkerd\b/i],
	["envoy", /\bEnvoy\b/],
	["nomad", /\bNomad\b/],
	// Infrastructure as code
	["terraform", /\b(terraform|opentofu)\b/i],
	["pulumi", /\bpulumi\b/i],
	["ansible", /\bansible\b/i],
	["chef", /\bChef\b/],
	["puppet", /\bPuppet\b/],
	["packer", /\bPacker\b/],
	["cloudformation", /\bcloud ?formation\b/i],
	["cdk", /\bCDK\b/],
	// Clouds
	["aws", /\b(aws|amazon web services)\b/i],
	["gcp", /\b(gcp|google cloud)\b/i],
	["azure", /\bazure\b/i],
	["cloudflare", /\bcloudflare\b/i],
	// Languages
	[
		"go",
		/\b(golang|Go(?= (programming|language|developer|code|services|microservices|\/|,))|(in|with|using|write|writing) Go\b)|\bGo(?=[,/]| (and|or) )|(?<=[,/] ?)Go\b/,
	],
	["python", /\bpython\b/i],
	["rust", /\bRust\b/],
	["elixir", /\belixir\b/i],
	["typescript", /\btypescript\b/i],
	["javascript", /\bjavascript\b/i],
	["nodejs", /\bnode(\.?js)?\b/i],
	["kotlin", /\bkotlin\b/i],
	["scala", /\bscala\b/i],
	["csharp", /\bc#|\.net\b/i],
	["php", /\bphp\b/i],
	["swift", /\bSwift\b/],
	["java", /\bJava\b(?!\s*script)/],
	["ruby", /\bRuby\b|\brails\b/i],
	["c++", /\bC\+\+/],
	["bash", /\b(bash|shell scripting)\b/i],
	// Observability
	["prometheus", /\bprometheus\b/i],
	["grafana", /\bgrafana\b/i],
	["datadog", /\bdatadog\b/i],
	["opentelemetry", /\b(opentelemetry|open telemetry|otel)\b/i],
	["elasticsearch", /\b(elasticsearch|elastic stack|elk|opensearch)\b/i],
	["splunk", /\bsplunk\b/i],
	["pagerduty", /\bpagerduty\b/i],
	// Data stores and messaging
	["postgres", /\b(postgres|postgresql)\b/i],
	["mysql", /\bmysql\b/i],
	["redis", /\bredis\b/i],
	["kafka", /\bkafka\b/i],
	["cassandra", /\bcassandra\b/i],
	["mongodb", /\bmongo ?db\b/i],
	["sql", /\bsql\b/i],
	["rabbitmq", /\brabbitmq\b/i],
	["graphql", /\bgraphql\b/i],
	["grpc", /\bgrpc\b/i],
	["rest-apis", /\brest(ful)? apis?\b|\brestful\b/i],
	["microservices", /\bmicro-?services?\b/i],
	// CI/CD
	["github-actions", /\bgithub actions\b/i],
	["gitlab-ci", /\bgitlab( ci)?\b/i],
	["jenkins", /\bjenkins\b/i],
	["circleci", /\bcircle ?ci\b/i],
	["vault", /\b(hashicorp vault|Vault)\b/],
	["ci-cd", /\bci\/cd\b|\bcontinuous (integration|delivery|deployment)\b/i],
	["gitops", /\bgitops\b/i],
	["git", /\bgit\b/i],
	// Frontend
	["react", /\breact(\.?js)?\b|\breact native\b/i],
	["nextjs", /\bnext\.?js\b/i],
	["vue", /\bvue(\.?js)?\b/i],
	["angular", /\bangular\b/i],
	["figma", /\bfigma\b/i],
	// Practices
	["linux", /\blinux\b/i],
	["sre", /\bsre\b|\bsite reliability\b/i],
	["devops", /\bdevops\b/i],
	["platform-engineering", /\bplatform engineer(ing)?\b/i],
	["observability", /\bobservability\b/i],
	["serverless", /\bserverless\b|\baws lambda\b/i],
	["security", /\bsecurity\b|\bsecops\b|\bdevsecops\b/i],
	["networking", /\bnetworking\b|\btcp\/ip\b|\bdns\b/i],
	["distributed-systems", /\bdistributed systems?\b/i],
	["slo", /\b(slos?|slis?|service level objectives?|error budgets?)\b/i],
	[
		"incident-response",
		/\b(incident (response|management)|on[- ]call|postmortems?|post-mortems?)\b/i,
	],
	["chaos-engineering", /\bchaos engineering\b/i],
	["load-testing", /\b(load|performance|stress) testing\b/i],
	["capacity-planning", /\bcapacity planning\b/i],
	["finops", /\b(finops|cost optimi[sz]ation|cloud cost)\b/i],
	[
		"security-compliance",
		/\b(soc ?2|iso ?27001|pci[- ]dss|hipaa|nist|lgpd|gdpr)\b/i,
	],
	// AI infrastructure
	["llm", /\b(llms?|large language models?|generative ai|genai)\b/i],
	["machine-learning", /\bmachine learning\b|\bML\b/],
	["mcp", /\b(mcp|model context protocol)\b/i],
	["ai-agents", /\b(ai agents?|agentic|agent infrastructure)\b/i],
	["gpu", /\b(gpus?|cuda)\b/i],
	["ray", /\bRay\b/],
	["kubeflow", /\bkubeflow\b/i],
	// Data
	["airflow", /\bairflow\b/i],
	["spark", /\bSpark\b/],
	["snowflake", /\bsnowflake\b/i],
	["bigquery", /\bbig ?query\b/i],
	["data-engineering", /\bdata engineer(ing)?\b|\betl\b|\bdata pipelines?\b/i],
	["dbt", /\bdbt\b/i],
	["temporal", /\btemporal\.io\b|\btemporal workflows?\b/i],
	// Ways of working and domain
	["agile", /\bagile\b|\bscrum\b/i],
	["saas", /\bsaas\b/i],
	["fintech", /\bfintech\b|\bpayments?\b/i],
	["startup", /\bstart-?ups?\b/i],
	["english", /\benglish\b/i],
	["mentoring", /\bmentor(ing|ship)?\b/i],
	["leadership", /\bleadership\b|\bpeople management\b/i],
	["customer-facing", /\b(customer|client)[- ]facing\b/i],
	["sales", /\bsales\b/i],
];

/** Canonical names, sorted, each once. */
export function readSkills(text: string): string[] {
	const found = new Set<string>();
	for (const [name, pattern] of SKILLS) {
		if (pattern.test(text)) found.add(name);
	}
	return [...found].sort();
}

/** Every canonical name the readers know, for filters and docs. */
export const KNOWN_SKILLS: readonly string[] = SKILLS.map(
	([name]) => name,
).sort();
