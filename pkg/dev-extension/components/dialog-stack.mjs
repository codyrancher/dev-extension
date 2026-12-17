// The dialogs up (every UiModal, which is components/DevModal.vue), and ☰'s way of closing them. A module of its own so
// the library can export closeDialogs beside UiModal: a .vue file's type is its default export alone.
import { HISTORY_ENTRY_BACK_MS } from '../history-entry.mjs';

/**
 * Every dialog up, oldest first: the last is the top one, the only one that takes a history entry. DevModal adds each as
 * it mounts and takes it away as it unmounts.
 */
export const shown = [];

/**
 * A conversation layer: the conversation dialog or the conversation list, which keep entries of their own and which
 * DevShell's ☰ closes its own way, after the dialogs over them. A workspace over the page keeps one too, and is a dialog.
 */
function conversationLayer(dialog) {
  return dialog.historyEntry === false && dialog.size !== 'page';
}

/**
 * Resolves true once `dialog` is down; false if another opened over it (an ask: its host kept it), or if it is still up
 * once its Back has had time to land (a busy ask, a host that waits for a reply).
 */
function dialogDown(dialog) {
  const started = Date.now();

  return new Promise((resolve) => {
    const look = () => {
      if (!shown.includes(dialog)) {
        resolve(true);
      } else if (shown[shown.length - 1] !== dialog || Date.now() - started > HISTORY_ENTRY_BACK_MS + 400) {
        resolve(false);
      } else {
        setTimeout(look, 20);
      }
    };

    setTimeout(look, 0);
  });
}

let closingDialogs = null;

/**
 * ☰ on a phone: close the dialogs up, the top one first, each as one Back closes it (`close` with why 'back'), down to
 * the conversation layers, which DevShell closes after. Answers null when there is none to close; otherwise a promise of
 * whether none is left up once each Back has landed: false when a host kept one (an ask over it, a busy ask), and the
 * dialogs under that one stay.
 */
export function closeDialogs() {
  if (closingDialogs) {
    return closingDialogs;
  }
  const top = shown[shown.length - 1];

  if (!top || conversationLayer(top)) {
    return null;
  }
  closingDialogs = (async() => {
    try {
      for (let dialog = top; dialog && !conversationLayer(dialog); dialog = shown[shown.length - 1]) {
        if (!dialog.closable) {
          return false;
        }
        dialog.requestClose('back');
        if (!await dialogDown(dialog)) {
          return false;
        }
      }

      return true;
    } finally {
      closingDialogs = null;
    }
  })();

  return closingDialogs;
}
