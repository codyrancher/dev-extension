// A tooltip only once the pointer has moved over its control (the designer, 2026-12-22): opening the Assistant moved
// the gear under the pointer that had just pressed, the browser said the pointer had entered the gear, and its
// tooltip covered Change and Ask though the mouse never moved.
//
// A directive for the control, listed before `v-clean-tooltip` so that its mouseenter listener runs before the
// tooltip's. The browser's own mouseenter (`isTrusted`) is held back from the tooltip until the pointer moves over the
// control, which then hands the tooltip a mouseenter of its own. A script's mouseenter passes at once (a tour's "point
// to it"). The control's other listeners get every mouseenter as before, and focus and blur are not touched.

const STATE = '__devTipAfterMove';

export const tipAfterMove = {
  mounted(el) {
    const state = { moved: false, x: NaN, y: NaN };

    // Not moved yet whenever it arrives: a leave always comes between two entries, and a leave puts `moved` back.
    state.enter = (event) => {
      if (!event.isTrusted) {
        return;
      }
      state.x = event.clientX;
      state.y = event.clientY;
      event.stopImmediatePropagation();
    };
    // A move is a change of place: a browser may send a mousemove where the pointer already was, as it checks again
    // what is under the pointer after the page has moved.
    state.move = (event) => {
      if (state.moved || (event.clientX === state.x && event.clientY === state.y && !event.movementX && !event.movementY)) {
        return;
      }
      state.moved = true;
      el.dispatchEvent(new el.ownerDocument.defaultView.MouseEvent('mouseenter'));
    };
    state.leave = () => {
      state.moved = false;
    };
    el.addEventListener('mouseenter', state.enter);
    el.addEventListener('mousemove', state.move);
    el.addEventListener('mouseleave', state.leave);
    el[STATE] = state;
  },

  unmounted(el) {
    const state = el[STATE];

    el.removeEventListener('mouseenter', state.enter);
    el.removeEventListener('mousemove', state.move);
    el.removeEventListener('mouseleave', state.leave);
  },
};
