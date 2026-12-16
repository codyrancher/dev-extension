// Pure helpers for ConversationAskChips: finding conversations waiting for an answer and deciding where a click goes.
import { conversationLabel } from './conversation-id.mjs';

/**
 * Extract conversations currently waiting on the person (`state === 'input'`) from a `/conversations` payload or array.
 * Optionally filter to one workspace name.
 */
export function asksFromConversations(source, { workspace = '' } = {}) {
  const list = Array.isArray(source) ? source : (Array.isArray(source?.conversations) ? source.conversations : []);
  const wantWs = String(workspace || '').trim();
  const out = [];

  for (const c of list) {
    if (!c || !c.id || c.state !== 'input' || c.alive === false || c.endedByShare) {
      continue;
    }
    const ws = String(c.workspace || '').trim();

    if (wantWs && ws !== wantWs) {
      continue;
    }
    const title = String(c.title || '').trim() || conversationLabel(c.id);

    out.push({
      id:        String(c.id),
      title,
      workspace: ws,
      kind:      String(c.kind || (ws ? 'workspace' : 'drawer')),
      comment:   '',
    });
  }

  return out;
}

/**
 * Where clicking an ask chip navigates when the host does not handle `@pick` itself:
 * a workspace conversation opens that workspace straight onto the conversation;
 * a drawer/global conversation opens the agent panel on that session.
 */
export function askDestination(ask) {
  const id = String(ask?.id || '').trim();

  if (!id) {
    return null;
  }
  const workspace = String(ask?.workspace || '').trim();

  if (workspace) {
    return { kind: 'workspace', workspace, view: { open: 'conversation', focus: id } };
  }

  return { kind: 'drawer', id };
}
