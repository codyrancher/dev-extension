/**
 * Prompts Workbench offers to start a conversation with. Making a workspace is a conversation (2026-11-26): the agent knows
 * how, and a prompt can say what a form never asked, such as which issue it is for.
 */

/**
 * A workspace to make: for the person's own top open issue (`issue`, `{ repo, number }`) when there is one, else in the
 * default repository, read at run time. Nothing in it is a literal of anybody's (onboarding P4, R16).
 */
export function workspacePrompt({ issue = null, defaultRepo = '' } = {}) {
  if (issue?.repo && Number(issue.number) > 0) {
    return `Create a workspace to fix ${ issue.repo }#${ Number(issue.number) }`;
  }

  return defaultRepo ? `Create a workspace in ${ defaultRepo }` : 'Create a workspace for an issue I name';
}

/**
 * What the Workspaces page's Create workspace puts in a new conversation's box (the person, 2026-12-20: "I don't want
 * to have the issue hardcoded in the injected prompt"): no issue, and the trailing space where the person types theirs,
 * the caret after it. Not sent.
 */
export const CREATE_WORKSPACE_PROMPT = 'Create a workspace to fix ';

/** What the agent panel offers before its first message (R16): orient, change the page, make something. */
export function drawerPrompts({ customize = '', issue = null, defaultRepo = '' } = {}) {
  return [
    'What should I work on first?',
    customize || 'On My Work, move My pull requests above Next up',
    workspacePrompt({ issue, defaultRepo }),
  ];
}
