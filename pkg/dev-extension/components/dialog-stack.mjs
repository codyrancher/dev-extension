// The dialogs up (every UiModal, which is components/DevModal.vue), and ☰'s way of closing them. A module of its own so
// the library can export closeDialogs beside UiModal: a .vue file's type is its default export alone.
import { dialogHistoryWhenLeft } from '../dialog-history.mjs';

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

/** How long ☰ gives a dialog's host to take it away before it counts as staying (a host may await a write first). */
export const DIALOG_MENU_WAIT_MS = 400;

/**
 * Resolves true once `dialog` is down; false if another opened over it (a host that asked anyway), or if it is still up
 * after DIALOG_MENU_WAIT_MS: its host kept it (something typed in it, a busy ask).
 */
function dialogDown(dialog) {
  const started = Date.now();

  return new Promise((resolve) => {
    const look = () => {
      if (!shown.includes(dialog)) {
        resolve(true);
      } else if (shown[shown.length - 1] !== dialog || Date.now() - started > DIALOG_MENU_WAIT_MS) {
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
 * ☰ on a phone: close the dialogs up, the top one first, down to the conversation layers, which DevShell closes after.
 * Each is asked through its host with why 'menu', which closes it without asking anything (something typed is never
 * asked about, nor lost): a host that would ask keeps it up instead, as a busy ask's does, and the walk stops there,
 * with it and everything under it up as they were. A dialog that goes takes its own entry. Answers null when there is
 * none to close; otherwise a promise of whether none is left up, kept until the Backs that take the entries of those
 * that went are on their way.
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
      let clear = true;

      for (let dialog = top; dialog && !conversationLayer(dialog); dialog = shown[shown.length - 1]) {
        if (!dialog.closable) {
          clear = false;
          break;
        }
        dialog.requestClose('menu');
        if (!await dialogDown(dialog)) {
          clear = false;
          break;
        }
      }
      await new Promise((resolve) => dialogHistoryWhenLeft(resolve));

      return clear;
    } finally {
      closingDialogs = null;
    }
  })();

  return closingDialogs;
}
