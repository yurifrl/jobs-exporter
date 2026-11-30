// The LinkedIn names the firecrawl container cannot resolve: compose.yaml's
// `extra_hosts` (honoured by a real Docker engine) and the container's own
// entrypoint (needed on this Mac, where Apple's container runtime ignores
// `extra_hosts`) must list the same names, the Dockerfile must run that
// entrypoint, and the entrypoint must drop root before the program starts.

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

const NAMES = [
	"linkedin.com",
	"www.linkedin.com",
	"lnkd.in",
	"www.lnkd.in",
	"br.linkedin.com",
	"mobile.linkedin.com",
	"touch.www.linkedin.com",
];
const read = (path: string) =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("the firecrawl container's LinkedIn block", () => {
	it("compose.yaml maps every name to 0.0.0.0 on the firecrawl service", () => {
		const compose = read("compose.yaml");
		const service = compose.slice(compose.indexOf("\n  firecrawl:"));
		const block = service.slice(0, service.indexOf("\n  playwright:"));
		const listed = [...block.matchAll(/- "([^":]+):0\.0\.0\.0"/g)].map(
			(m) => m[1],
		);
		expect(listed).toEqual(NAMES);
	});

	it("the entrypoint adds the same names to /etc/hosts and then runs the program as the unprivileged user", () => {
		const script = read("deploy/docker/firecrawl-local/entrypoint.sh");
		for (const name of NAMES) expect(script).toContain(name);
		expect(script.match(/\b[a-z.]*(linkedin\.com|lnkd\.in)\b/g)?.length).toBe(
			NAMES.length,
		);
		expect(script).toMatch(/0\.0\.0\.0/);
		expect(script).toMatch(
			/exec setpriv --reuid=10001 --regid=10001 --init-groups -- "\$@"/,
		);
		// Chromium's sandbox is not touched: no capability or no-new-privs flags.
		expect(script).not.toMatch(/--no-new-privs|--bounding-set|--no-sandbox/);
	});

	it("the Dockerfile copies and runs the entrypoint, and no longer sets USER (the entrypoint drops root)", () => {
		const dockerfile = read("deploy/docker/firecrawl-local/Dockerfile");
		expect(dockerfile).toMatch(/^COPY .*entrypoint\.sh/m);
		expect(dockerfile).toMatch(
			/^ENTRYPOINT \["\/usr\/local\/bin\/entrypoint\.sh"\]/m,
		);
		expect(dockerfile).not.toMatch(/^USER /m);
		expect(dockerfile).toMatch(/Authorization: Bearer \$FIRECRAWL_LOCAL_TOKEN/);
	});
});
