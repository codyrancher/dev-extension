/**
 * The status line's Show, named for what it opens (workspace-roomier.md §4): "Show the 6 subagents", or "Show the
 * 6 tasks" when background tasks are among them, the noun stripLine uses; "Hide the subagents" once open.
 * Kept out of subagents.mjs, which the agent seed carries.
 *
 * @param {{ kind?: string }[]} rows
 * @param {boolean} open
 * @returns {string}
 */
export function showLabel(rows, open) {
  const list = Array.isArray(rows) ? rows : [];
  const agents = list.every((r) => r?.kind === 'agent');
  const noun = `${ agents ? 'subagent' : 'task' }${ list.length === 1 ? '' : 's' }`;

  if (open) {
    return `Hide the ${ agents ? 'subagents' : 'tasks' }`;
  }

  return `Show the ${ list.length } ${ noun }`;
}
