/**
 * The MCP servers ("tools") every agent CLI is given, and how each CLI takes them: the one place either is declared
 * (designs/agy-mcp/design.md). A tool added here reaches every CLI, and a CLI added to agent-clis.mjs fails a test
 * until it is here too. mcp-sync.mjs keeps every CLI's config in step with it; agent-mcp.ts writes each tool's script.
 *
 * No imports: the page bundles this (agent-mcp.ts), and /seed carries it beside mcp-sync.mjs (gen-seed's SHARED).
 */

/**
 * Workbench's tools, by the name every CLI knows them by. `secret` gates one: it is offered while the person's store
 * has that key, and the server is handed it as that variable when it starts, never in a config. `label` names it when
 * there is none.
 */
export const TOOLS = {
  figma: {
    label:   'Figma',
    secret:  'FIGMA_API_KEY',
    command: 'npx',
    // Pinned, and its images under the workspace: a server a CLI spawns works in `/`, and scattered them there.
    args:    ['-y', 'figma-developer-mcp@0.13.2', '--stdio', '--image-dir=/workspace/.figma-images'],
    // No telemetry: the usage ping is not the person's to send. A cache of its own: in the agent's, anything run as
    // root left root-owned files, and every later start failed EACCES, which a CLI showed as a server that would not
    // start.
    env:     { DO_NOT_TRACK: '1', FRAMELINK_TELEMETRY: 'off', npm_config_cache: '/workspace/.npm-mcp' },
    dirs:    ['/workspace/.figma-images', '/workspace/.npm-mcp'],
  },
};

/** The script a CLI starts Workbench tool `name` with; dev-shell keeps `/seed/*-mcp.sh` in the agent pod. */
export const toolScript = (name) => `/seed/${ name }-mcp.sh`;

/** What every CLI is given for a Workbench tool, in our shape: the script, never the key. */
export const toolEntry = (name) => ({ command: '/bin/sh', args: [toolScript(name)] });

/** Ours, one shape for every CLI: `{ command, args?, env? }`, or `{ url, headers? }`. */
const stdio = (e) => ({ command: e.command, ...(e.args?.length && { args: e.args }), ...(Object.keys(e.env || {}).length && { env: e.env }) });
const http = (url, e) => ({ url, ...(e.headers && { headers: e.headers }) });

/**
 * How each CLI takes tools, by its CLI_CHOICES id: its config under the home it runs in, whether one may be made
 * there, and an entry each way between its shape and ours. `acp: true` would hand them on ACP's session/new and
 * session/load as well, for a CLI whose ACP mode reads no file; agy's reads its own (agy 1.6.1, tried), so handing them
 * there too would start each server twice.
 */
export const SINKS = {
  claude: {
    file:   (home) => `${ home }/.claude.json`,
    // claude makes this file, and one written before claude had run would be missing claude's own defaults.
    create: false,
    to:     (s) => (s.url ? { type: 'http', ...http(s.url, s) } : stdio(s)),
    from:   (e) => (e.url ? http(e.url, e) : stdio(e)),
  },
  agy: {
    file:   (home) => `${ home }/.gemini/config/mcp_config.json`,
    create: true,
    to:     (s) => (s.url ? { serverUrl: s.url, ...(s.headers && { headers: s.headers }) } : stdio(s)),
    from:   (e) => (e.serverUrl || e.url ? http(e.serverUrl || e.url, e) : stdio(e)),
  },
};

/** Where tools are not given, on purpose. A test names each, so one is left out by design and not forgotten. */
export const EXCLUDED = {
  machine: 'Workbench writes only under ~/.workbench on a machine (designs/machines M10): its CLIs keep their own tools. An agent of the pod working there has the pod ones.',
};

/**
 * What every CLI is to have, from mcp-sync.mjs's state: the adopted servers, and each tool whose key is set and that
 * is not off.
 */
export function wantedOf(state, tools = TOOLS) {
  const wanted = { ...state.adopted };

  for (const name of Object.keys(tools)) {
    state.gates?.[name] && !state.off?.includes(name) && (wanted[name] = toolEntry(name));
  }

  return wanted;
}

const pairs = (o = {}) => Object.entries(o).map(([name, value]) => ({ name, value }));

/** Servers in our shape as ACP's session/new and session/load take them. */
export const acpShape = (wanted) => Object.entries(wanted).map(([name, s]) => (s.url ? {
  type: 'http', name, url: s.url, headers: pairs(s.headers),
} : {
  name, command: s.command, args: s.args || [], env: pairs(s.env),
}));
