// What every discussion's agent is doing, and what the person has read, for the Discuss buttons (discussion-button.mjs).
//
// One subscription for the page, however many buttons are drawn: the conversations document (conversations.ts, one
// watch the whole page shares) and the read marks (conversation-reads.ts), held here while any component uses them.
import { onBeforeUnmount, reactive } from 'vue';
import { onConversations } from './conversations';
import { onReadMarks } from './conversation-reads';

export interface DiscussionStates {
  /** The conversations document's rows, by conversation id. */
  rows: Record<string, any>;
  /** The person's read marks (`discussions`) and when they began (`since`). */
  discussions: Record<string, any>;
  since: number;
}

const shared: DiscussionStates = reactive({ rows: {}, discussions: {}, since: 0 });
let users = 0;
let stop: () => void = () => {};

/** The shared states, from a component's setup: subscribed while any component holds them. */
export function useDiscussionStates(): DiscussionStates {
  if (!users++) {
    const stopRows = onConversations((answer: any) => {
      shared.rows = Object.fromEntries(((answer?.conversations || []) as any[]).filter((c) => c?.id).map((c) => [String(c.id), c]));
    });
    const stopMarks = onReadMarks((marks) => {
      shared.discussions = marks?.discussions || {};
      shared.since = Number(marks?.since) || 0;
    });

    stop = () => {
      stopRows();
      stopMarks();
    };
  }
  onBeforeUnmount(() => {
    if (!--users) {
      stop();
    }
  });

  return shared;
}
