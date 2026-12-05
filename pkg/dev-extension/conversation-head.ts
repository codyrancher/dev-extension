// The header a conversation's Terminal/Chat switch goes into.
//
// The switch is the pane's (PodTerminal: which face it shows is its own state, kept per conversation), but where it
// is drawn is the view's: the conversation dialog's header (ConversationModal), a discussion's header row, the tab
// strip of the drawer or a workspace, the review agent's panel. A view provides one of these; every pane inside it
// claims it, and the view draws the claimed switch (ConversationViewSwitch) in its own header. It floated over the
// transcript's top right on a desktop, where it covered the first message and its Copy, and took a row of its own
// under the header on a phone (the person, 2026-12-05).
import { markRaw, reactive } from 'vue';

/** What the view provides and the pane injects. */
export const CONVERSATION_HEAD = 'devConversationHead';

/** One pane's claim: which conversation it is, which face it shows, and how to show the other. */
export interface ConversationHeadClaim {
  uid: number;
  session: () => string;
  view: () => string;
  setView: (view: string) => void;
}

export interface ConversationHead {
  claims: ConversationHeadClaim[];
  claim(claim: ConversationHeadClaim): void;
  release(uid: number): void;
}

/** A header for one view, reactive: the switch it draws follows the panes as they come and go. */
export function createConversationHead(): ConversationHead {
  const head: ConversationHead = reactive({
    claims: [] as ConversationHeadClaim[],
    claim(claim: ConversationHeadClaim) {
      head.claims = [...head.claims.filter((c) => c.uid !== claim.uid), markRaw(claim)];
    },
    release(uid: number) {
      head.claims = head.claims.filter((c) => c.uid !== uid);
    },
  }) as ConversationHead;

  return head;
}
