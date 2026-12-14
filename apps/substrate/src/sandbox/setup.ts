// What runs in a sandbox: the setup script (as root, at every bring-up) and
// the prefix that runs `exporter-agent` as the agent's user.
//
// Why uid 1000 (the proof of concept's finding): after `ax suspend` and
// `ax resume`, every file in /workspace belongs to uid 1000, and root in the
// sandbox has no CAP_DAC_OVERRIDE, so a root process could no longer change
// what it made before a pause. The harness and `exporter-agent` run as uid
// 1000, with their home in /workspace/.home.

import { readFileSync } from "node:fs";

/** The in-sandbox program, installed at every bring-up (it may have changed). */
export const EXPORTER_AGENT_SOURCE = readFileSync(
	new URL("./exporter-agent.py", import.meta.url),
	"utf8",
);

export const EXPORTER_AGENT_PATH = "/usr/local/bin/exporter-agent";

/** Runs a command as the agent's user, with its home in /workspace. */
export const AS_AGENT = [
	"setpriv",
	"--reuid",
	"1000",
	"--regid",
	"1000",
	"--clear-groups",
	"env",
	"HOME=/workspace/.home",
	"PATH=/usr/local/bin:/usr/bin:/bin",
] as const;

/** `ax ssh` arguments that run `exporter-agent <args>` as the agent. */
export function agentCommand(task: string, args: readonly string[]): string[] {
	return ["ssh", task, "--", ...AS_AGENT, EXPORTER_AGENT_PATH, ...args];
}

/**
 * The setup script, run as root with `sh -ec`: install `exporter-agent`, make
 * the home and the spool as the agent's user, then the harness's own setup
 * (nothing for Claude Code, which is in the image).
 */
export function setupScript(harnessSetup: string): string {
	const program = Buffer.from(EXPORTER_AGENT_SOURCE).toString("base64");
	return `printf %s '${program}' | base64 -d > ${EXPORTER_AGENT_PATH}
chmod 755 ${EXPORTER_AGENT_PATH}
command -v python3 >/dev/null
mkdir -p /workspace/.home /workspace/.exporter/turns
chown 1000:1000 /workspace/.home /workspace/.exporter /workspace/.exporter/turns
${harnessSetup}`;
}
