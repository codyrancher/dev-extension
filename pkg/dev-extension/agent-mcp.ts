// The MCP servers a conversation in the agent pod can reach, and how they get there.
//
// This is the extension's own addition to the agent's seed rather than part of it: the seed is
// generated from another repository (see seed.generated.ts, "Do not edit"), so anything written
// there is lost the next time it is regenerated. `agentSourceFiles()` is the seam the extension
// owns, and these files are added through it.
//
// Which servers there are, and how each CLI takes them, is mcp-tools.mjs's alone: a tool added there
// reaches every CLI, and a CLI added to agent-clis.mjs needs its way of taking them there too.

import { TOOLS } from './mcp-tools.mjs';

/**
 * What a CLI starts a Workbench tool with: `/seed/<name>-mcp.sh` for each tool in mcp-tools.mjs, which runs that tool
 * by its own name (mcp-sync.mjs `run`). The key is fetched as the server starts rather than written into a config:
 * `~/.claude.json` lives on a hostPath that outlives the pod, and a token written there sits in plain text on the node
 * for as long as the volume does. Revoking the key in Settings is enough to stop it working.
 *
 * The store is the pod's own person's, by name (seed/agent/person-store.mjs): GET $API/me says whose this pod is, and
 * their store is `dev-u-<id>/secrets` once Finish has moved it. Before that there is no key, never the old store in
 * dev-system, and never the first store a label finds: the pod is shared.
 */
export const TOOL_MCP_WRAPPER = `#!/bin/sh
# Started by a CLI as an MCP server; speaks stdio, so nothing may be printed on stdout.
set -e

# Assume nothing about the environment. An MCP client may hand a server a bare one, and this needs three things that
# are normally inherited: a PATH with kubectl, node and npx on it, a HOME for npx to work in, and a kubeconfig for the
# key lookup. Without them the lookup fails and the server exits before it speaks, which the client reports as the
# connection closing rather than as anything diagnosable. The kubeconfig is the pod's own account by name (multi-user
# phase 3, I8): the store is read as the pod, and a pane has no apiserver address for kubectl to fall back on.
PATH="\${PATH:-}:/workspace/.home/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export PATH
: "\${HOME:=/workspace/.home}"
KUBECONFIG=/seed/pod-kubeconfig
export HOME KUBECONFIG

exec node /seed/mcp-sync.mjs run "$(basename "$0" -mcp.sh)"
`;

/**
 * What the pod's boot still starts (withMcpBoot). It kept `~/.claude.json` in step until the loop moved to agents-api
 * (mcp-sync.mjs), which a release restarts where this needed the pod to. It ends at once: boot.sh and the splice stay
 * as they are, so the pod is not rolled for it.
 */
export const MCP_REFRESH = `// The MCP loop is agents-api's now (mcp-sync.mjs); see agent-mcp.ts.
`;

/** What the agent is told about the servers, appended to its CLAUDE file. */
export const MCP_GUIDANCE = `

## Figma

When a Figma key is set in Workbench's Settings, a \`figma\` MCP server is running and
its tools are yours to call. Check your available tools for it rather than assuming either way:
the key can be set or removed between conversations, and a conversation that started before a
key was set will not have it (the one after will).

Use it whenever the work refers to a design. A link to a Figma file in an issue, a pull request
comment or a review is something to open and read, not something to infer from. Two habits worth
keeping:

- Read the frames the comment actually points at. A design review that describes what you
  imagine the design says is worse than one that says the design could not be read.
- Say what you could not see. If a file is not reachable with this key, write that down in the
  report rather than quietly reviewing against the implementation alone.
`;

/** The extension's own files, added to the generated seed. */
export function mcpSeedFiles(): Record<string, string> {
  return {
    ...Object.fromEntries(Object.keys(TOOLS).map((name) => [`${ name }-mcp.sh`, TOOL_MCP_WRAPPER])),
    'mcp-refresh.mjs': MCP_REFRESH,
  };
}

/**
 * Start the refresher from boot, by splicing a line in before the process boot ends on.
 *
 * boot.sh is generated, so this is string surgery on somebody else's file and is written to fail
 * safely: if the line it anchors to is not there any more, the seed goes out unchanged and the
 * MCP servers simply do not appear. A boot.sh that has been edited into something this does not
 * recognise must not be a boot.sh that no longer boots.
 */
export function withMcpBoot(boot: string): string {
  const anchor = /\nexec /;

  if (!anchor.test(boot) || boot.includes('mcp-refresh.mjs')) {
    return boot;
  }

  return boot.replace(anchor, `
# The MCP servers a conversation can reach, kept in step with the secret store. Backgrounded:
# nothing here waits for it, and it runs for the life of the pod. See agent-mcp.ts.
(
  while ! command -v node >/dev/null 2>&1; do sleep 10; done
  CLAUDE_HOME="$AGENT_HOME" node /seed/mcp-refresh.mjs
) >"$WORKSPACE/.mcp.log" 2>&1 &

exec `);
}
