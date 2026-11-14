/**
 * Everything open over the page, oldest first: dialogs, menus, popovers, hover cards.
 *
 * One pile, because the keys and the presses belong to whatever is on top of it. Each overlay
 * used to listen for Escape on its own, at whatever phase it happened to choose, so a dialog's
 * capture listener heard Escape before the reviewer picker open inside it did and closed the whole
 * pull request instead of the picker. The dialog kept a list of menu class names to stand aside
 * for; anything not on the list - the reviewer picker, the comment pop-out - was closed with
 * whatever was under it. Here the order something opened in is the order Escape takes them back.
 *
 * Also the deck's question - is anything open over it? - because a pile of open things answers
 * it already. See `overlayOpen`.
 */
import { computed, ref } from 'vue';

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
   * Whether the Focus deck should leave the arrow keys and the wheel alone while this is open.
   * Everything but a hover card, which opens under a resting pointer and should not take the
   * wheel from somebody who has only moved it.
   */
  holds?: boolean;
}

const stack: Layer[] = [];
const held = ref(0);

/** The layer that was on top when the current press began. See `pressBegan`. */
let pressedOn: Layer | null = null;

/** Whether anything that holds the deck's keys is open. */
export const overlayOpen = computed(() => held.value > 0);

/*
 * What a control inside a layer opens on the body without being a layer of ours: the shell's
 * select options and tooltips. A press in one is a press in whatever opened it.
 */
const FOREIGN = '.vs__dropdown-menu, .v-popper__popper';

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
  if (top.contains?.(target) || target.closest?.(FOREIGN)) {
    return;
  }
  top.onOutside(event);
}

/**
 * Put a layer on the pile; the answer takes it off again.
 *
 * Listened for on the window in the capture phase, so the pile hears a key or a press before
 * anything on the page does - which is the point: the page's own Escape bindings (the deck's, a
 * terminal's) are under whatever is open over them.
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
  if (layer.holds !== false) {
    held.value += 1;
  }

  return () => {
    const at = stack.indexOf(layer);

    if (at < 0) {
      return;
    }
    stack.splice(at, 1);
    if (layer.holds !== false) {
      held.value = Math.max(0, held.value - 1);
    }
    if (!stack.length) {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPress, true);
    }
  };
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
