// The comment-style profile from the dashboard: read once and kept. See comment-style.mjs.
import { devApi } from './http';
import { commentStyleOf } from './comment-style.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

let held: Promise<Json> | null = null;

/** The profile dev-api holds, or the defaults when it cannot be read (asked again next time). */
export function readCommentStyle(): Promise<Json> {
  held = held || devApi('/comment-style').then(commentStyleOf).catch(() => {
    held = null;

    return commentStyleOf(null);
  });

  return held;
}
