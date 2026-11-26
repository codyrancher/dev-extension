// The shapes the review of a branch passes between its pieces (WorkspaceReview.vue and
// components/review/*).
import type { ConversationOrigin } from '../../agent';

/** Where a discussion is about, read back from its title (branch-review.mjs, parseDiscussionTitle). */
export type DiscussionPlace =
  | { kind: 'change'; topic?: string }
  | { kind: 'file'; path: string }
  | { kind: 'lines'; path: string; line: number; startLine: number | null; side: string };

/** A discussion the workspace has, as the dock lists it. */
export interface DiscussionItem {
  /** The conversation's id. */
  id: string;
  title: string;
  /** What the list calls where it is: `shell/x.vue L12–18`, `The whole change`. */
  where: string;
  at: DiscussionPlace;
}

/** The discussion open in the dock: one being started, or one reattached to. */
export interface OpenDiscussion {
  /** Stable for one opened discussion, so its pane is not remounted when its id arrives. */
  key: string;
  /** The conversation, once there is one. */
  id: string;
  title: string;
  where: string;
  context: string;
  from: ConversationOrigin;
  seed: string;
  /** Wait for the first message before starting the conversation (CodeDiscussion's opener). */
  opener?: boolean;
  /** The title from that first message, for a question about the whole change. */
  titleFor?: ((message: string) => string) | null;
  placeholder?: string;
  /** On a phone, put the sheet up as it opens: false for one put back after a reload. */
  sheetOnMount?: boolean;
}
