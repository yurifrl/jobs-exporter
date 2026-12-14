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

/** Where setup puts the chat's MCP tools and the harnesses' MCP config. */
export const EXPORTER_SHARE = "/usr/local/share/exporter";
export const MCP_CONFIG_PATH = `${EXPORTER_SHARE}/mcp.json`;

/** The MCP config both harnesses read: one stdio server, `exporter`. */
export const MCP_CONFIG = JSON.stringify({
	mcpServers: {
		exporter: { command: EXPORTER_AGENT_PATH, args: ["mcp"] },
	},
});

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

const b64 = (text: string) => Buffer.from(text).toString("base64");

/**
 * The setup script, run as root with `sh -ec`: install `exporter-agent`, the
 * chat's MCP tools (`tools.json`: names and schemas, no data) and the MCP
 * config, make the home and the spool as the agent's user, then the
 * harness's own setup (nothing for Claude Code, which is in the image).
 * After a pause /workspace belongs to the agent's user and root may not
 * write in it, so the spool's folders are made as that user.
 */
export function setupScript(options: {
	harnessSetup: string;
	/** The chat's MCP tools, as `exporter-agent mcp` lists them. */
	tools: readonly unknown[];
}): string {
	const asAgent = AS_AGENT.join(" ");
	return `mkdir -p ${EXPORTER_SHARE}
printf %s '${b64(EXPORTER_AGENT_SOURCE)}' | base64 -d > ${EXPORTER_AGENT_PATH}
chmod 755 ${EXPORTER_AGENT_PATH}
printf %s '${b64(JSON.stringify(options.tools))}' | base64 -d > ${EXPORTER_SHARE}/tools.json
printf %s '${b64(MCP_CONFIG)}' | base64 -d > ${MCP_CONFIG_PATH}
chmod 644 ${EXPORTER_SHARE}/tools.json ${MCP_CONFIG_PATH}
command -v python3 >/dev/null
mkdir -p /workspace/.home /workspace/.exporter
chown 1000:1000 /workspace/.home /workspace/.exporter
${asAgent} mkdir -p /workspace/.exporter/turns /workspace/.exporter/req /workspace/.exporter/res
${options.harnessSetup}`;
}
