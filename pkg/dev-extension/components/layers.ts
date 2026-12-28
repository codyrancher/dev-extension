/**
 * Everything open over the page, oldest first: dialogs, menus, popovers, hover cards.
 *
 * One pile, because the keys and the presses belong to whatever is on top of it. Each overlay
 * used to listen for Escape on its own, at whatever phase it happened to choose, so a dialog's
 * capture listener heard Escape before the reviewer picker open inside it did and closed the whole
 * pull request instead of the picker. The dialog kept a list of menu class names to stand aside
 * for; anything not on the list - the reviewer picker, the comment pop-out - was closed with
 * whatever was under it. Here the order something opened in is the order Escape takes them back.
 */

export interface Layer {
  /**
   * Every key pressed while this is open, the top layer first. Returns true when the key was
   * this layer's; a key nobody on top claims goes to the layer under it, which is how a dialog
   * under an open menu still keeps Tab inside itself.
   */
  onKey?: (event: KeyboardEvent) => boolean | void;
  /**
   * A press that began outside it, while it is on top. Menus and popovers close on that; a
   * dialog leaves this out, because its veil is the outside and the veil decides.
   */
  onOutside?: (event: PointerEvent) => void;
  /** Whether a press landed in it: its panel, and the control that opened it. */
  contains?: (node: Node) => boolean;
  /**
   * ☰ on a phone: close it, as a press outside would. Menus, popovers and action sheets have it; a dialog leaves it
   * out, because ☰ closes dialogs through their hosts, top first (dialog-stack.mjs).
   */
  dismiss?: () => void;
}

const stack: Layer[] = [];

/** The layer that was on top when the current press began. See `pressBegan`. */
let pressedOn: Layer | null = null;

/*
 * What a control inside a layer opens on the body without being a layer of ours: the shell's
 * select options and tooltips. A press in one is a press in whatever opened it.
 */
const FOREIGN = '.vs__dropdown-menu, .v-popper__popper';

/*
 * A control that dismisses every layer itself, on its click: a phone's ☰ (DevShell's toggleDrawer). A press on it is
 * not a press outside, or the menu over it would close on the press, ahead of the click: the inbox's sheet sent its
 * Back then, and the nav's entry waited for it, so a Back pressed meanwhile left Workbench (2026-12-19).
 */
export const DISMISSES_LAYERS = '[data-dismisses-layers]';

function onKey(event: KeyboardEvent) {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i]?.onKey?.(event)) {
      return;
    }
  }
}

function onPress(event: PointerEvent) {
  const top = stack[stack.length - 1] || null;
  const target = event.target as Element | null;

  pressedOn = top;
  if (!top?.onOutside || !target) {
    return;
  }
  if (top.contains?.(target) || target.closest?.(FOREIGN) || target.closest?.(DISMISSES_LAYERS)) {
    return;
  }
  top.onOutside(event);
}

/**
 * Put a layer on the pile; the answer takes it off again.
 *
 * Listened for on the window in the capture phase, so the pile hears a key or a press before
 * anything on the page does - which is the point: the page's own Escape bindings (a terminal's)
 * are under whatever is open over them.
 */
export function openLayer(layer: Layer): () => void {
  // Nothing to put on the pile: a null there would take every key after it down with it.
  if (!layer || typeof layer !== 'object') {
    return () => {};
  }
  if (!stack.length) {
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPress, true);
  }
  stack.push(layer);

  return () => {
    const at = stack.indexOf(layer);

    if (at < 0) {
      return;
    }
    stack.splice(at, 1);
    if (!stack.length) {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPress, true);
    }
  };
}

/**
 * A field's suggestions, while they show: Escape puts the list away and leaves the dialog round the field open. The
 * field's own key handler hears Escape after the pile has given it to that dialog.
 */
export function openSuggestions(close: () => void): () => void {
  return openLayer({
    onKey(event) {
      if (event.key !== 'Escape') {
        return false;
      }
      event.preventDefault();
      event.stopPropagation();
      close();

      return true;
    },
  });
}

/** ☰ on a phone: every menu, popover and action sheet up closes, the top one first. Answers how many were asked to. */
export function dismissLayers(): number {
  const open = stack.filter((layer) => typeof layer.dismiss === 'function').reverse();

  open.forEach((layer) => layer.dismiss?.());

  return open.length;
}

/** How many layers are under this one: what a dialog adds to its z-index. */
export function depthOf(layer: Layer): number {
  return Math.max(0, stack.indexOf(layer));
}

/**
 * Whether the press in progress began with this layer on top.
 *
 * A press outside an open menu closes the menu, and by the time the dialog under it hears the
 * same press the menu is gone and the dialog is on top. Asked about the moment the press began,
 * the answer is the menu - so that press put the menu away and left the dialog where it was.
 */
export function pressBegan(layer: Layer): boolean {
  return pressedOn === layer;
}
