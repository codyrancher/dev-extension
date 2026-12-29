// A person's conversations that ended with their share of somebody's workspaces: dev-api's rows with `endedByShare`. The
// agent pod lists none of them any more, so they come from dev-api's document alone. Their transcripts stay the person's.
import { parseConversationId } from './conversation-id.mjs';

/** Why one ended, to go after "This conversation"; the same words head its group. '' for one that did not end so. */
export function endedWords(row) {
  const info = row?.endedByShare;
  const owner = String(info?.ownerName || '').trim() || 'the owner';

  if (!info) {
    return '';
  }
  if (info.kind === 'downgraded') {
    return `ended when you became a viewer of ${ owner }'s workspaces`;
  }
  if (info.kind === 'owner-removed') {
    return `ended when ${ owner } lost access`;
  }

  // By whoever took it away: the owner, or an administrator with the person's whole access to Workbench.
  return `ended with your access to ${ owner }'s workspaces`;
}

/** Its name, or for one whose name went with its directory where it was started from, or its number. */
function endedTitle(row) {
  const id = parseConversationId(row.id);

  return String(row.title || '').trim() || id?.location || (id ? `Conversation ${ id.ordinal }` : 'Conversation');
}

/** The ended ones in dev-api's document, in its order: `[{ id, title, workspace, cli, why }]`. */
export function endedConversations(answer) {
  return (answer?.conversations || []).filter((row) => row?.id && row.endedByShare).map((row) => ({
    id: row.id, title: endedTitle(row), workspace: String(row.workspace || ''), cli: row.cli === 'agy' ? 'agy' : '', why: endedWords(row),
  }));
}

/** Those under what ended them: `[{ label, sessions }]`. */
export function endedGroups(sessions) {
  const groups = new Map();

  for (const session of sessions) {
    groups.set(session.why, [...(groups.get(session.why) || []), session]);
  }

  return [...groups].map(([why, held]) => ({ label: `${ why.charAt(0).toUpperCase() }${ why.slice(1) }`, sessions: held }));
}
