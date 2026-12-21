/**
 * What the nav's Workspaces and Ranchers headings suggest saying to the agent (2026-11-26).
 *
 * Each heading had a `+` that opened a form. Making either is a conversation now: the agent knows
 * both ways in (session-claude.md, "Making a workspace or a Rancher"), and a prompt can say what a
 * form never asked, such as which issue a workspace is for. So the heading's card suggests a prompt
 * instead of opening a form.
 */

/**
 * The card for `kind` ('workspace', 'rancher' or 'machine'), or null for any other kind: `what` it makes, for
 * "To create a new <what> you can try prompting an agent with:", and the `prompt`. "prompting an
 * agent" opens a new conversation with the prompt in its box; the prompt itself copies.
 *
 * Nothing in a prompt is a literal of anybody's (onboarding P4, R16): a workspace's names the person's own top open
 * issue (`issue`, `{ repo, number }`) when there is one, else the default repository, read at run time.
 */
export function makePrompt(kind, {
  rancherVersion = '', issue = null, defaultRepo = '', machine = null,
} = {}) {
  if (kind === 'workspace') {
    if (issue?.repo && Number(issue.number) > 0) {
      return { what: 'workspace', prompt: `Create a workspace to fix ${ issue.repo }#${ Number(issue.number) }` };
    }

    return { what: 'workspace', prompt: defaultRepo ? `Create a workspace in ${ defaultRepo }` : 'Create a workspace for an issue I name' };
  }
  if (kind === 'rancher') {
    return { what: 'Rancher', prompt: `Create a Rancher called demo on ${ rancherVersion || 'the latest release' }` };
  }
  // A workspace on one of the person's machines (designs/machines/screens-s1.md, section 7): its home folder, for the
  // person to finish with the folder they mean before sending.
  if (kind === 'machine' && machine?.name) {
    return { what: 'workspace', prompt: `Create a workspace on ${ machine.name } in ~/` };
  }

  return null;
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
    makePrompt('workspace', { issue, defaultRepo }).prompt,
  ];
}
