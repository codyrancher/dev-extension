/**
 * What the nav's Workspaces and Ranchers headings suggest saying to the agent (2026-11-26).
 *
 * Each heading had a `+` that opened a form. Making either is a conversation now: the agent knows
 * both ways in (session-claude.md, "Making a workspace or a Rancher"), and a prompt can say what a
 * form never asked, such as which issue a workspace is for. So the heading's card suggests a prompt
 * instead of opening a form.
 */

/**
 * The card for `kind` ('workspace' or 'rancher'), or null for any other kind: `what` it makes, for
 * "To create a new <what> you can try prompting an agent with:", and the `prompt`. "prompting an
 * agent" opens a new conversation with the prompt in its box; the prompt itself copies.
 */
export function makePrompt(kind, { rancherVersion = '' } = {}) {
  if (kind === 'workspace') {
    return { what: 'workspace', prompt: 'Create a workspace to fix rancher/dashboard#12345' };
  }
  if (kind === 'rancher') {
    return { what: 'Rancher', prompt: `Create a Rancher called demo on ${ rancherVersion || 'the latest release' }` };
  }

  return null;
}
