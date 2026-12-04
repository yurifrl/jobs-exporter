import { describe, expect, test } from "vitest";
import { gradeCheck } from "./answers.ts";
import {
	gradeManifest,
	type ManifestAssertion,
	parseManifest,
	parsePath,
	parseQuantity,
} from "./manifest.ts";
import { checkPage } from "./page.ts";
import { exampleManifestCheck, examplePage } from "./rules.ts";

const DEPLOY = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  labels: { tier: front }
spec:
  replicas: 3
  selector: { matchLabels: { app: web } }
  template:
    metadata: { labels: { app: web } }
    spec:
      volumes:
        - name: config
          configMap: { name: web-config }
      containers:
        - name: api
          image: web:1
          ports: [{ containerPort: 8080, name: http }]
          volumeMounts: [{ name: config, mountPath: /etc/web }]
          resources: { limits: { memory: 512Mi, cpu: 500m } }
          readinessProbe: { httpGet: { path: /healthz, port: 8080 } }
        - name: sidecar
          image: proxy:2
---
apiVersion: v1
kind: ConfigMap
metadata: { name: web-config }
data: { mode: fast }
---
apiVersion: v1
kind: Service
metadata: { name: web }
spec:
  selector: { app: web }
  ports: [{ port: 80, targetPort: http }]
`;

const target: { kind: string; name?: string } = {
	kind: "Deployment",
	name: "web",
};
type Test = ManifestAssertion["test"];
const grade = (test: Test, yaml = DEPLOY, t = target) => {
	const verdict = gradeManifest(
		{ assertions: [{ key: "a", label: "a", target: t, test }] },
		yaml,
	);
	if (!("results" in verdict)) throw new Error(JSON.stringify(verdict));
	return verdict.results[0] as NonNullable<(typeof verdict.results)[number]>;
};
const C = "spec.template.spec.containers";

describe("parseManifest", () => {
	test("YAML 1.1: on, no, yes, off, y and n are booleans with this library", () => {
		const parsed = parseManifest("a: on\nb: no\nc: yes\nd: off\ne: y\nf: n\n");
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		const value = parsed.docs[0]?.doc.toJS();
		expect(value).toEqual({
			a: true,
			b: false,
			c: true,
			d: false,
			e: true,
			f: false,
		});
	});

	test("reads several documents and skips empty ones", () => {
		const parsed = parseManifest(
			"---\n---\nkind: A\n---\n# nothing\n---\nkind: B\n",
		);
		expect(parsed.ok && parsed.docs.map((d) => d.kind)).toEqual(["A", "B"]);
	});

	test("refuses an alias, with its line", () => {
		const parsed = parseManifest("a: &x 1\nb: *x\n");
		expect(parsed).toMatchObject({ ok: false, reason: "invalid", line: 2 });
	});

	test("refuses a tag outside the core ones", () => {
		for (const text of ["a: !!binary aGk=", "a: !custom 1", "a: !!set {x}"]) {
			expect(parseManifest(text), text).toMatchObject({
				ok: false,
				reason: "invalid",
			});
		}
		expect(parseManifest("a: !!str 5").ok).toBe(true);
	});

	test("refuses a repeated key", () => {
		expect(parseManifest("a: 1\na: 2\n")).toMatchObject({
			ok: false,
			reason: "invalid",
			line: 2,
		});
	});

	test("caps: 8,001 characters, 301 lines, 5 documents, depth 21", () => {
		expect(parseManifest(`a: ${"x".repeat(8_000)}`)).toMatchObject({
			ok: false,
			reason: "too_large",
		});
		expect(parseManifest(`a: ${"x".repeat(7_990)}`).ok).toBe(true);
		expect(parseManifest("a: 1\n".repeat(301))).toMatchObject({
			ok: false,
			reason: "too_large",
		});
		const docs = (n: number) =>
			Array.from({ length: n }, (_, i) => `k: ${i}`).join("\n---\n");
		expect(parseManifest(docs(4)).ok).toBe(true);
		expect(parseManifest(docs(5))).toMatchObject({
			ok: false,
			reason: "too_large",
		});
		const nested = (levels: number) =>
			`${"[".repeat(levels)}${"]".repeat(levels)}`;
		expect(parseManifest(`a: ${nested(19)}`).ok).toBe(true);
		expect(parseManifest(`a: ${nested(20)}`)).toMatchObject({
			ok: false,
			reason: "too_large",
		});
	});

	test("a syntax error has a line", () => {
		expect(parseManifest("a: 1\nb: [1,\n")).toMatchObject({
			ok: false,
			reason: "invalid",
		});
		const bad = parseManifest("a: 1\nb: [1, 2\nc: 3\n");
		expect(bad.ok).toBe(false);
		expect(!bad.ok && bad.line).toBeGreaterThan(1);
	});
});

describe("parsePath", () => {
	test("accepts the grammar", () => {
		expect(parsePath("metadata.name")).toEqual([
			{ k: "key", name: "metadata" },
			{ k: "key", name: "name" },
		]);
		expect(parsePath("a[0].b[*].c[name=api]")).toEqual([
			{ k: "key", name: "a" },
			{ k: "index", i: 0 },
			{ k: "key", name: "b" },
			{ k: "all" },
			{ k: "key", name: "c" },
			{ k: "select", field: "name", value: "api" },
		]);
		expect(parsePath('metadata.labels["app.kubernetes.io/name"]')).toEqual([
			{ k: "key", name: "metadata" },
			{ k: "key", name: "labels" },
			{ k: "key", name: "app.kubernetes.io/name" },
		]);
	});

	test("refuses what is outside it", () => {
		for (const bad of [
			"",
			".a",
			"a.",
			"a..b",
			"a[",
			"a[]",
			"a[x]",
			"a[*",
			'a["x"',
			'a[""]',
			"a b",
			"a[name=]",
			"a/b",
			`${"a".repeat(201)}`,
		]) {
			expect(parsePath(bad), bad).toBeNull();
		}
	});
});

describe("quantities", () => {
	test("Kubernetes suffixes", () => {
		expect(parseQuantity("512Mi")).toBe(512 * 1024 ** 2);
		expect(parseQuantity("500m")).toBe(0.5);
		expect(parseQuantity("1.5")).toBe(1.5);
		expect(parseQuantity("1e3")).toBe(1000);
		expect(parseQuantity("2G")).toBe(2e9);
		expect(parseQuantity("lots")).toBeNull();
		expect(parseQuantity("1Xi")).toBeNull();
	});
});

describe("the assertion ops", () => {
	test("shape: passes on a Deployment, names the missing field", () => {
		expect(grade({ op: "shape" }).pass).toBe(true);
		const broken = DEPLOY.replace(
			"  selector: { matchLabels: { app: web } }\n",
			"",
		);
		expect(grade({ op: "shape" }, broken)).toMatchObject({
			pass: false,
			detail: "spec.selector is missing",
		});
		const wrongType = DEPLOY.replace(
			"name: web\n  labels",
			"name: 5\n  labels",
		);
		expect(
			grade({ op: "shape" }, wrongType, { kind: "Deployment" }).detail,
		).toBe("metadata.name must be a string");
	});

	test("shape: Service and ConfigMap", () => {
		expect(
			grade({ op: "shape" }, DEPLOY, { kind: "Service", name: "web" }).pass,
		).toBe(true);
		expect(grade({ op: "shape" }, DEPLOY, { kind: "ConfigMap" }).pass).toBe(
			true,
		);
	});

	test("exists and absent", () => {
		expect(
			grade({ op: "exists", path: `${C}[name=api].readinessProbe` }).pass,
		).toBe(true);
		expect(
			grade({ op: "exists", path: `${C}[name=sidecar].readinessProbe` }),
		).toMatchObject({
			pass: false,
			detail: `no value at ${C}[name=sidecar].readinessProbe`,
		});
		expect(
			grade({ op: "absent", path: `${C}[name=sidecar].readinessProbe` }).pass,
		).toBe(true);
		const found = grade({
			op: "absent",
			path: `${C}[name=api].readinessProbe`,
		});
		expect(found.pass).toBe(false);
		expect(found.detail).toMatch(/^found at line \d+$/);
		expect(found.line).toBeGreaterThan(1);
		expect(
			grade(
				{ op: "exists", path: "spec.paused" },
				DEPLOY.replace("replicas: 3", "paused:"),
			).pass,
		).toBe(false);
	});

	test("equals", () => {
		expect(grade({ op: "equals", path: "spec.replicas", value: 3 }).pass).toBe(
			true,
		);
		const wrong = grade({ op: "equals", path: "spec.replicas", value: 2 });
		expect(wrong).toMatchObject({ pass: false });
		expect(wrong.detail).toMatch(/^is 3, at line \d+$/);
		expect(
			grade({ op: "equals", path: "spec.replicas", value: "3" }).pass,
		).toBe(false);
		expect(
			grade({ op: "equals", path: `${C}[*].name`, value: "api" }).pass,
		).toBe(false);
	});

	test("oneOf", () => {
		const path = `${C}[name=api].readinessProbe.httpGet.path`;
		expect(
			grade({ op: "oneOf", path, values: ["/healthz", "/ready"] }).pass,
		).toBe(true);
		expect(grade({ op: "oneOf", path, values: ["/ready"] }).detail).toMatch(
			/^is `\/healthz`, at line \d+$/,
		);
	});

	test("quantity", () => {
		const path = `${C}[name=api].resources.limits.memory`;
		expect(grade({ op: "quantity", path, min: "256Mi", max: "1Gi" }).pass).toBe(
			true,
		);
		expect(grade({ op: "quantity", path, min: "1Gi" })).toMatchObject({
			pass: false,
			detail: "memory 512Mi",
		});
		expect(grade({ op: "quantity", path, max: "256Mi" }).pass).toBe(false);
		expect(
			grade({
				op: "quantity",
				path: `${C}[name=api].resources.limits.cpu`,
				max: "1",
			}).pass,
		).toBe(true);
		expect(
			grade({
				op: "quantity",
				path: `${C}[name=sidecar].resources.limits.memory`,
				min: "1Mi",
			}).detail,
		).toContain("no value at");
		expect(
			grade({ op: "quantity", path: `${C}[name=api].image`, min: "1" }).detail,
		).toBe("image is web:1, not a quantity");
	});

	test("count: matches, or the length of one list", () => {
		expect(grade({ op: "count", path: C, min: 2, max: 2 }).pass).toBe(true);
		expect(grade({ op: "count", path: `${C}[*]`, max: 1 })).toMatchObject({
			pass: false,
			detail: "2 containers",
		});
		expect(grade({ op: "count", path: `${C}[name=nope]`, min: 1 }).pass).toBe(
			false,
		);
		expect(grade({ op: "count", path: `${C}[name=nope]`, max: 0 }).pass).toBe(
			true,
		);
	});

	test("labelsMatch: the pod template, and a Service in another document", () => {
		const own: Test = {
			op: "labelsMatch",
			selector: "spec.selector.matchLabels",
			labels: { path: "spec.template.metadata.labels" },
		};
		expect(grade(own).pass).toBe(true);
		const broken = DEPLOY.replace(
			"metadata: { labels: { app: web } }",
			"metadata: { labels: { app: webb } }",
		);
		expect(grade(own, broken)).toMatchObject({
			pass: false,
			detail: "selector app=web; labels app=webb",
		});
		const service: Test = {
			op: "labelsMatch",
			selector: "spec.selector",
			labels: { target: target, path: "spec.template.metadata.labels" },
		};
		expect(grade(service, DEPLOY, { kind: "Service", name: "web" }).pass).toBe(
			true,
		);
		expect(grade(service, broken, { kind: "Service", name: "web" }).pass).toBe(
			false,
		);
		expect(grade({ ...own, selector: "spec.nothing" }).detail).toBe(
			"no value at spec.nothing",
		);
		expect(
			grade(
				own,
				DEPLOY.replace("{ matchLabels: { app: web } }", "{ matchLabels: {} }"),
			).detail,
		).toBe("spec.selector.matchLabels is empty");
	});

	test("portResolves: a number, a name, and a port that is not declared", () => {
		const port = (p: string): Test => ({
			op: "portResolves",
			port: p,
			ports: { path: `${C}[name=api].ports` },
		});
		expect(grade(port(`${C}[name=api].readinessProbe.httpGet.port`)).pass).toBe(
			true,
		);
		const named = DEPLOY.replace("port: 8080 } }", "port: http } }");
		expect(
			grade(port(`${C}[name=api].readinessProbe.httpGet.port`), named).pass,
		).toBe(true);
		const wrong = DEPLOY.replace("port: 8080 } }", "port: 8000 } }");
		expect(
			grade(port(`${C}[name=api].readinessProbe.httpGet.port`), wrong),
		).toMatchObject({
			pass: false,
			detail: "port 8000, declared ports [8080, http]",
		});
		const service: Test = {
			op: "portResolves",
			port: "spec.ports[*].targetPort",
			ports: { target, path: `${C}[name=api].ports` },
		};
		expect(grade(service, DEPLOY, { kind: "Service" }).pass).toBe(true);
	});

	test("refResolves: volumeMounts to volumes, and envFrom-like names in another document", () => {
		const mounts: Test = {
			op: "refResolves",
			from: `${C}[name=api].volumeMounts[*].name`,
			to: { path: "spec.template.spec.volumes[*].name" },
		};
		expect(grade(mounts).pass).toBe(true);
		const broken = DEPLOY.replace(
			"- name: config\n          configMap",
			"- name: cfg\n          configMap",
		);
		expect(grade(mounts, broken)).toMatchObject({
			pass: false,
			detail: "`config` is not declared",
		});
		const configMap: Test = {
			op: "refResolves",
			from: "spec.template.spec.volumes[*].configMap.name",
			to: { target: { kind: "ConfigMap" }, path: "metadata.name" },
		};
		expect(grade(configMap).pass).toBe(true);
		const missing = DEPLOY.replace(
			"name: web-config }\ndata",
			"name: other }\ndata",
		);
		expect(grade(configMap, missing).pass).toBe(false);
	});

	test("the target: exactly one document of that kind and name", () => {
		const none = grade({ op: "shape" }, DEPLOY, {
			kind: "Deployment",
			name: "checkout",
		});
		expect(none).toMatchObject({
			pass: false,
			detail: "no Deployment named checkout",
		});
		const two = `${DEPLOY}---\napiVersion: v1\nkind: ConfigMap\nmetadata: { name: other }\n`;
		expect(grade({ op: "shape" }, two, { kind: "ConfigMap" }).detail).toBe(
			"2 documents match ConfigMap; expected one",
		);
		expect(
			grade({ op: "shape" }, two, { kind: "ConfigMap", name: "other" }).pass,
		).toBe(true);
	});

	test("yaml_invalid carries the line and the message", () => {
		const verdict = gradeManifest({ assertions: [] }, "a: 1\na: 2\n");
		expect(verdict).toMatchObject({ invalid: "yaml_invalid", line: 2 });
		expect("message" in verdict && verdict.message).toMatch(/unique/);
	});

	test("details never carry the expected value of the assertion", () => {
		const wrong = grade({ op: "equals", path: "spec.replicas", value: 9 });
		expect(wrong.detail).not.toContain("9");
		const q = grade({
			op: "quantity",
			path: `${C}[name=api].resources.limits.memory`,
			min: "7Gi",
		});
		expect(q.detail).not.toContain("7Gi");
	});
});

describe("the exercises mock", () => {
	const props = exampleManifestCheck;
	test("the solution is correct", () => {
		const verdict = gradeCheck(props, {
			kind: "manifest",
			yaml: props.solution,
		});
		expect(verdict).toMatchObject({
			kind: "manifest",
			correct: true,
			passed: 4,
			of: 4,
		});
	});

	test("the starter is wrong: 3 of 4 pass, and the probe fails", () => {
		const verdict = gradeCheck(props, {
			kind: "manifest",
			yaml: props.starter,
		});
		expect(verdict).toMatchObject({ correct: false, passed: 3, of: 4 });
		const failing =
			"results" in verdict ? verdict.results.filter((r) => !r.pass) : [];
		expect(failing).toHaveLength(1);
		expect(failing[0]).toMatchObject({ key: "probe-port", line: 16 });
		expect(failing[0]?.detail).toBe("port 8000, declared ports [8080]");
	});

	test("yaml that does not parse is invalid, not wrong", () => {
		expect(
			gradeCheck(props, { kind: "manifest", yaml: "a: [1,\n" }),
		).toMatchObject({
			invalid: "yaml_invalid",
		});
	});
});

describe("checkPage with a manifest check", () => {
	function page(props: unknown) {
		const doc = structuredClone(examplePage) as unknown as {
			elements: Record<string, unknown>;
			root: string;
		};
		(doc.elements.page as { children: string[] }).children.push("fix");
		doc.elements.fix = { type: "Check", props };
		return doc;
	}
	const mine = (patch: Record<string, unknown>) =>
		page({
			...structuredClone(exampleManifestCheck),
			topic: "k8s-networking",
			why: { kind: "weakness", ref: "topic:k8s-networking/mastery" },
			...patch,
		});
	const codes = (doc: unknown) => {
		const result = checkPage(doc);
		return result.ok ? [] : result.problems.map((p) => p.code);
	};

	test("the example check passes", () => {
		expect(codes(mine({}))).toEqual([]);
	});

	test("reference_fails names the failing assertion", () => {
		const result = checkPage(mine({ solution: exampleManifestCheck.starter }));
		expect(result.ok).toBe(false);
		const problems = result.ok ? [] : result.problems;
		expect(problems.map((p) => p.code)).toEqual(["reference_fails"]);
		expect(problems[0]?.message).toContain("probe-port");
	});

	test("manifest_starter_passes: nothing to fix", () => {
		expect(codes(mine({ starter: exampleManifestCheck.solution }))).toEqual([
			"manifest_starter_passes",
		]);
	});

	test("manifest_unparsable and manifest_too_large", () => {
		expect(codes(mine({ starter: "a: [1,\n" }))).toEqual([
			"manifest_unparsable",
		]);
		expect(codes(mine({ solution: "a: 1\nb: *x\n" }))).toEqual([
			"manifest_unparsable",
		]);
		expect(codes(mine({ starter: "a: 1\n".repeat(301) }))).toEqual([
			"manifest_too_large",
		]);
	});

	test("manifest_path_invalid, at the path", () => {
		const assertions = structuredClone(exampleManifestCheck.assertions);
		(assertions[1] as { test: { selector: string } }).test.selector =
			"spec..bad";
		const result = checkPage(mine({ assertions }));
		const problems = result.ok ? [] : result.problems;
		expect(problems.map((p) => p.code)).toEqual(["manifest_path_invalid"]);
		expect(problems[0]?.path).toBe(
			"/elements/fix/props/assertions/1/test/selector",
		);
	});

	test("duplicate_key for two assertions with one key", () => {
		const assertions = structuredClone(exampleManifestCheck.assertions);
		(assertions[1] as { key: string }).key = "valid";
		expect(codes(mine({ assertions }))).toContain("duplicate_key");
	});

	test("a quantity test needs a bound, and min is at most max", () => {
		const bad = (test: unknown) => {
			const assertions = structuredClone(exampleManifestCheck.assertions);
			(assertions[2] as { test: unknown }).test = test;
			return codes(mine({ assertions }));
		};
		const path =
			"spec.template.spec.containers[name=api].resources.limits.memory";
		expect(bad({ op: "quantity", path })).toContain("invalid_block");
		expect(bad({ op: "quantity", path, min: "1Gi", max: "1Mi" })).toContain(
			"invalid_block",
		);
		expect(bad({ op: "quantity", path, min: "lots" })).toContain(
			"invalid_block",
		);
		expect(bad({ op: "count", path })).toContain("invalid_block");
	});

	test("fewer than 2 assertions is invalid_block", () => {
		expect(
			codes(mine({ assertions: exampleManifestCheck.assertions.slice(0, 1) })),
		).toEqual(["invalid_block"]);
	});
});
