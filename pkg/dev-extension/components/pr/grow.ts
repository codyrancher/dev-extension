// `v-grow`: a comment box that can be made tall in one click.
//
// Every composer in the PR and Review tabs is a few rows high, which is right for a sentence
// and wrong for a paragraph with a code block in it. The directive puts a small "expand"
// control in the box's bottom corner, shown while the pointer or the focus is on the box, that
// toggles it to most of the viewport and back; the box also grows with what is typed
// (field-sizing) where the browser can, so the control is for the cases where you want the
// room before you have typed it.
import type { Directive } from 'vue';
import { tipOn } from '../../ui/tips';

const TALL = 'ui-textarea--tall';
/** What UiTextarea styles a box `v-grow` is on by: it grows with what is typed. */
const GROWS = 'ui-textarea--grows';
const CONTROL = Symbol('grow');

interface Grown extends HTMLTextAreaElement {
  [CONTROL]?: { button: HTMLButtonElement; observer: ResizeObserver | null };
}

export const vGrow: Directive<Grown> = {
  mounted(el) {
    const parent = el.parentElement;

    if (!parent || el[CONTROL]) {
      return;
    }
    // The control is laid over the box's own corner, so the box's parent is what it is
    // positioned in; a parent that is not positioned is made so, which changes nothing else.
    if (getComputedStyle(parent).position === 'static') {
      parent.style.position = 'relative';
    }
    const button = document.createElement('button');

    button.type = 'button';
    button.className = 'ui-textarea-grow';
    button.textContent = '⤢';
    // In the tab order, with a name: the only way to the room it gives is not a pointer's.
    button.setAttribute('aria-label', 'Make the box taller');
    button.setAttribute('aria-pressed', 'false');
    // Workbench's own tooltip rather than the browser's: the directive's hook, since this button is in no template.
    tipOn(button, 'Expand the box');
    // UiTextarea's stylesheet is scoped to it: a control made here rather than in a template has
    // no scope attribute, so without these it is styled as Rancher styles a bare button (40px,
    // grey) instead of as the small corner control UiTextarea describes for it.
    for (const attr of Array.from(el.attributes)) {
      if (attr.name.startsWith('data-v-')) {
        button.setAttribute(attr.name, attr.value);
      }
    }
    // Bottom right of the box, clear of the resize grip in the corner and of a scrollbar down
    // the side; followed as the box grows with typing, is dragged, or is toggled.
    // In the box's right padding (UiTextarea keeps it free), above the resize grip. On a phone the
    // control is a 44px target under the box instead (UiTextarea), where nothing is placed by hand.
    const place = () => {
      if (getComputedStyle(button).position !== 'absolute') {
        button.style.left = '';
        button.style.top = '';

        return;
      }
      button.style.left = `${ el.offsetLeft + el.offsetWidth - button.offsetWidth - 5 }px`;
      button.style.top = `${ el.offsetTop + el.offsetHeight - button.offsetHeight - 16 }px`;
    };

    button.addEventListener('mousedown', (event) => event.preventDefault()); // keep the focus in the box
    button.addEventListener('click', () => {
      const tall = el.classList.toggle(TALL);

      button.textContent = tall ? '⤡' : '⤢';
      tipOn(button, tall ? 'Shrink the box' : 'Expand the box');
      button.setAttribute('aria-label', tall ? 'Make the box shorter' : 'Make the box taller');
      button.setAttribute('aria-pressed', tall ? 'true' : 'false');
      el.focus();
      requestAnimationFrame(place);
    });
    el.classList.add(GROWS);
    el.insertAdjacentElement('afterend', button);
    place();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);

    observer?.observe(el);
    el[CONTROL] = { button, observer };
  },

  updated(el) {
    const control = el[CONTROL];

    if (control && control.button.parentElement !== el.parentElement) {
      // The template moved the box (a re-render with a different key): put the control back
      // beside it.
      el.insertAdjacentElement('afterend', control.button);
    }
  },

  unmounted(el) {
    const control = el[CONTROL];

    if (control) {
      control.observer?.disconnect();
      control.button.remove();
      delete el[CONTROL];
    }
  },
};

export default vGrow;
