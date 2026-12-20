// Pure helpers for ConversationAskChips: finding conversations waiting for an answer and deciding where a click goes.
import { conversationLabel } from './conversation-id.mjs';

/** The most of a question a chip carries; the whole of it is in the conversation. */
const CHIP_QUESTION_MAX = 80;

/**
 * What a waiting conversation asks, in its own words, or '': its question's text (dev-api's `question`), else a
 * structured chat's open question (`ask`, agent-conversations.mjs adapterAsk), else the question's header. Next up's
 * card title (next-up.mjs agentTitle) and the ask chip both name a conversation with no title of its own by it.
 */
export function conversationQuestion(c) {
  const q = c?.question || {};
  const open = c?.ask?.tool === 'AskUserQuestion' ? c.ask.text : '';

  return String(q.questions?.[0]?.question || q.question || q.text || open || q.header || '').replace(/\s+/g, ' ').trim();
}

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
    // Its own title where its source has one (dev-api's document has none), else what it asks, else its number.
    const own = String(c.title || '').trim();
    const asked = conversationQuestion(c);
    const title = (own && own !== conversationLabel(c.id) ? own : '') ||
      (asked.length > CHIP_QUESTION_MAX ? `${ asked.slice(0, CHIP_QUESTION_MAX - 1).trimEnd() }…` : asked) ||
      conversationLabel(c.id);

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
