// A conversation just opened by somebody's press, waiting to take the cursor (2026-11-23).
//
// A new conversation, a fork, a reopened one or one picked from a list was put on its tab and left there:
// nothing had the cursor, so the next thing anybody did was click into the box they had just asked for.
// Every opener now asks for it here, and whichever view draws that conversation - the chat's box, or the
// terminal - takes it when it is drawn: the pane can take seconds to start, and the view to mount behind
// it, so the ask waits for the view rather than the other way round.

/** How long an ask waits for its view: a pane started from nothing can take most of this to come up. */
const WAIT_MS = 60_000;

let wanted = { id: '', until: 0, typing: false };
const listeners = new Set<(id: string) => void>();

/**
 * Ask for `id`'s view to take the cursor, now if it is drawn, else when it is. `typing` when the opener left words in
 * its box for the person to finish, so the box takes it on a touch screen too (ChatPane takeFocus).
 */
export function focusConversation(id: string, { typing = false }: { typing?: boolean } = {}): void {
  if (!id) {
    return;
  }
  if (typeof document !== 'undefined') {
    const active = document.activeElement as HTMLElement | null;

    if (active && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))) {
      active.blur?.();
    }
  }
  wanted = { id, until: Date.now() + WAIT_MS, typing };
  for (const listener of [...listeners]) {
    listener(id);
  }
}

/** The ask for `id`, when it was asked for and still is: the first view to take it spends it. */
export function takeConversationAsk(id: string): { typing: boolean } | null {
  if (!id || wanted.id !== id || Date.now() > wanted.until) {
    return null;
  }
  const { typing } = wanted;

  wanted = { id: '', until: 0, typing: false };

  return { typing };
}

/** Whether `id` was asked for and still is, for a view that takes the cursor the same way either way. */
export function takeConversationFocus(id: string): boolean {
  return !!takeConversationAsk(id);
}

/** Hear every ask, for a view already drawn when its conversation is asked for. */
export function onConversationFocus(listener: (id: string) => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

/**
 * Put the cursor in `el`, unless somebody is typing somewhere else by now: an ask can wait a minute, and
 * taking the cursor out of a box mid-sentence is worse than not taking it at all.
 *
 * A newly added tab often mounts while still hidden (`display: none` until `ConversationTabbed.select`
 * runs on a subsequent tick), where `el.focus()` is a silent no-op. Retry briefly until `el` is visible
 * and actually holds focus, stopping immediately if it detaches or the user starts typing elsewhere.
 */
export function focusUnlessBusy(el: HTMLElement | null | undefined): void {
  if (!el || typeof document === 'undefined') {
    return;
  }

  const isTypingElsewhere = (): boolean => {
    const active = document.activeElement as HTMLElement | null;

    return !!active && active !== el && active !== document.body &&
      (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName));
  };

  const tryFocus = (): boolean => {
    if (!el.isConnected || isTypingElsewhere()) {
      return true;
    }
    if (el.offsetParent === null) {
      return false;
    }
    el.focus();

    return document.activeElement === el;
  };

  if (tryFocus()) {
    return;
  }

  let tries = 0;
  const maxTries = 30;
  const retry = () => {
    tries++;
    if (tryFocus() || tries >= maxTries) {
      return;
    }
    setTimeout(retry, 50);
  };

  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(retry);
  } else {
    setTimeout(retry, 50);
  }
}
