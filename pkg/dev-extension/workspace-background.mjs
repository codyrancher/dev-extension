// Which workspaces are working for their subagents alone (the person, 2026-12-01: "when the agent is not running but
// sub-agents are", Next up's darker blue). The page's alone: dev-api carries stage-derive.mjs whole, and has no use
// for it. Pure, for tests/agent-background.test.mjs.

/**
 * The workspaces working for their subagents alone (the person, 2026-12-01: "when the agent is not running but
 * sub-agents are", Next up's darker blue): each whose working conversations are all `background` (agent-activity.mjs
 * activityBackground). A main agent working anywhere in the workspace is the plain `working`.
 *
 * @param {Iterable<{ workspace?: string, state?: string, background?: boolean }>} items
 * @returns {Record<string, true>}
 */
export function workspaceBackground(items) {
  const working = {};

  for (const item of items || []) {
    if (item?.workspace && item.state === 'working') {
      working[item.workspace] = (working[item.workspace] ?? true) && item.background === true;
    }
  }

  return Object.fromEntries(Object.entries(working).filter(([, all]) => all));
}
