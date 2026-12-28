<script>
// Everything that floats beside the control that opened it: menus, the reviewer picker, a card's
// popovers, the hover cards on a row.
//
// There were ten of these and seven ways of placing them. Each one measured its button, guessed
// a corner, listened on the document for a click elsewhere and for Escape - some while closed as
// well as open, some at the capture phase and some not, some not at all - and picked a z-index
// to beat whatever had been in the way: 40, 100, 1000, 1100, 1400, 2000, 3100. So a menu in a
// dialog took Escape from the dialog or lost it to the dialog depending on which one it was.
//
// This is all of that once:
//
//   - teleported to the body, because every one of them is opened from inside something that
//     clips - a scrolling tab row, a card that is `overflow: hidden` four boxes deep, a column
//     in a dialog - and no z-index reaches out of a clipping ancestor;
//   - placed by menu-place.mjs from what the control and the panel actually measure, after the
//     panel has rendered (it is hidden for that one frame rather than drawn somewhere and
//     moved), and placed again on any scroll or resize while it is open, because the panel is
//     fixed to the window and the control is not;
//   - on the pile of open layers (layers.ts) while it is open, which is what gives it Escape
//     before the dialog under it and closes it on a press anywhere else - and nothing is
//     listened for while it is shut.
//
// The panel is the surface - the edge, the background, the shadow - and the slot is what is in
// it. A caller styles its own content rather than this element: a slot's elements carry the
// caller's scope, and this element carries this file's.
//
// `hover` is the one mode that owns its own opening, because what opens it is the pointer and the
// focus on its control, which only this file sees together: the footer's status item (2026-12-20),
// and `hover="cascade"` for a card off one of its rows. Every other caller keeps `open`.
import { placeMenu } from '../menu-place.mjs';
import { focusBack, focusPath } from './focus';
import { depthOf, openLayer } from './layers';
import { aimAt, hoverOpen } from './hover-open';

/** Room between the anchor and a panel with a pointer, for the point to sit in. */
const POINT_GAP = 10;

/** What a key can move to in a hover panel: its controls, in the order they are drawn. */
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The roles `aria-haspopup` can name; a `group` is none of them, so its control says only that it expands. */
const HASPOPUP = ['menu', 'listbox', 'tree', 'grid', 'dialog'];

/** Where the arrow keys stop meaning "move": an arrow in a field moves its caret. */
const TYPING = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

let popovers = 0;

/**
 * The pointer for a panel placed beside its anchor: on the edge facing the anchor, level with the
 * anchor's middle, kept clear of the panel's corners; none when the panel ended up over the anchor.
 */
function pointAt(anchor, at, width, height) {
  const edge = at.left >= anchor.right ? 'left' : at.left + width <= anchor.left ? 'right' : '';
  const middle = anchor.top + anchor.height / 2 - at.top;

  return { edge, y: Math.round(Math.max(12, Math.min(middle, height - 12))) };
}

export default {
  name: 'DevPopover',

  inheritAttrs: false,

  props: {
    open: {
      type:    Boolean,
      default: false,
    },

    /**
     * What it hangs from: an element, or a point `{ x, y }` - where a right-click landed.
     *
     * A press on an element anchor is not a press outside, so the control that opened the panel
     * can close it with the same press rather than the press closing it and the click opening it
     * again.
     */
    anchor: {
      type:    null,
      default: null,
    },

    /** `end`: right edges together, a caret's menu. `start`: left edges together. */
    align: {
      type:    String,
      default: 'end',
    },

    /** The side tried first: `below`, `above`, or `right` or `left` for beside the anchor. */
    side: {
      type:    String,
      default: 'below',
    },

    /**
     * Along the bottom of the screen rather than beside the anchor: the shape a phone wants. A menu there reads as
     * UiActionSheet does, its `aria-label` over it and Cancel under it, and so does a `group`; a dialog or a picker
     * draws a head of its own. With `hover`, only a press or a key opens it.
     */
    sheet: {
      type:    Boolean,
      default: false,
    },

    /**
     * Beside its anchor (`side="right"`), a point on the edge facing it, level with the anchor's
     * middle: a card for a full-width row lands past the row's far end, and the point is what
     * says which row it came from.
     */
    pointer: {
      type:    Boolean,
      default: false,
    },

    role: {
      type:    String,
      default: 'menu',
    },

    /** A fixed width (e.g. '380px'), still never wider than the window. Empty: as wide as its content. */
    width: {
      type:    String,
      default: '',
    },

    /** Room between the anchor and the panel, in px: e.g. to hang it clear of the bar the anchor sits in. */
    gap: {
      type:    Number,
      default: null,
    },

    /**
     * Opened by its own control, drawn in the `trigger` slot (`{ attrs }` to bind on it), rather than by `open`:
     *
     * - `hover`: the pointer resting on the control or the panel, or the focus on either, opens it (hover-open.ts's
     *   delays); a click pins it; Enter, Space or the arrow toward the panel pin it and move into its rows, where the
     *   arrows move between them. Escape closes it back to the control, and Tab past its last row closes it and goes
     *   on to the control after it.
     * - `cascade`: a card off a row of a hover panel, beside the row (`side="left"` or `right`). The pointer opens it
     *   and keeps both it and the panel it came from open, on its way to it over the other rows too (hover-open.ts, aimAt); focus on the row alone does not, so the arrows can run down
     *   the rows. Enter or the arrow toward it opens it on its first control; Escape or the arrow away goes back. One
     *   cascade off a panel is open at a time.
     *
     * A touch is not a hover: a tap pins it, and a tap elsewhere closes it.
     */
    hover: {
      type:      [Boolean, String],
      default:   false,
      validator: (v) => [true, false, 'cascade'].includes(v),
    },
  },

  /**
   * `close`, with why: 'escape' or 'outside'. Opening and closing are the caller's state, but for `hover`, which says
   * each change as `toggle` (true open, false shut) and closes on its own.
   */
  emits: ['close', 'toggle'],

  data() {
    return {
      at: {
        top: 0, left: 0, maxHeight: 0, above: false,
      },
      /** False for the one frame between rendering the panel and measuring it. */
      placed: false,
      /** Where the pointer is: the edge it is on ('' for none) and how far down the panel. */
      point:  { edge: '', y: 0 },
      depth:  0,
      /** Opened from inside a toast (P2's "Dev is installed" notice): drawn above toasts, not under the one it belongs to. */
      overToast: false,
      /** A sheet being dragged down by its grabber: how far, in px. */
      dragY:  0,
      /** `hover`: whether it is open, and whether a click or a key pinned it open past the pointer and the focus. */
      shown:  false,
      pinned: false,
    };
  },

  provide() {
    // A cascade drawn in this panel tells it when the pointer is on the cascade's own panel, which is outside this one.
    return { devPopoverParent: this };
  },

  inject: { devPopoverParent: { default: null } },

  computed: {
    hoverMode() {
      return this.hover === 'cascade' ? 'cascade' : this.hover ? 'hover' : '';
    },

    /** The caller's `open`, or for `hover` its own. */
    isOpen() {
      return this.hoverMode ? this.shown : this.open;
    },

    framed() {
      return this.sheet && ['menu', 'group'].includes(this.role);
    },

    panelId() {
      return this.$attrs.id || `dev-popover-${ this.uid }`;
    },

    /** What the `trigger` slot binds on its control: its state for assistive technology, and what opens it. */
    triggerAttrs() {
      return {
        'aria-expanded': this.isOpen ? 'true' : 'false',
        // Only while the panel is there to point at: an IDREF to nothing is dropped from the accessibility tree.
        'aria-controls': this.isOpen ? this.panelId : undefined,
        'aria-haspopup': HASPOPUP.includes(this.role) ? this.role : undefined,
        onPointerenter:  this.triggerEnter,
        onPointerleave:  this.triggerLeave,
        onFocusin:       this.triggerFocus,
        onFocusout:      this.sync,
        onClick:         this.triggerClick,
        onKeydown:       this.triggerKey,
      };
    },

    placement() {
      const z = `calc(var(${ this.overToast ? '--dev-z-toast' : '--dev-z-popover' }) + ${ this.depth + (this.overToast ? 1 : 0) })`;

      if (this.sheet) {
        return { zIndex: z, transform: this.dragY ? `translateY(${ this.dragY }px)` : null };
      }

      return {
        width:                   this.width || null,
        top:                     `${ this.at.top }px`,
        left:                    `${ this.at.left }px`,
        maxHeight:               this.at.maxHeight ? `${ this.at.maxHeight }px` : null,
        visibility:              this.placed ? null : 'hidden',
        zIndex:                  z,
        '--dev-popover-point-y': this.point.edge ? `${ this.point.y }px` : null,
      };
    },
  },

  watch: {
    isOpen(now) {
      if (this.hoverMode) {
        this.$emit('toggle', now);
      }
      // One card off a list at a time (M12): one its focus held stayed up under the next row's card.
      if (now && this.hoverMode === 'cascade') {
        for (const other of this.parentPopover?.cascades || []) {
          if (other !== this && other.hoverMode === 'cascade' && other.shown) {
            other.dismiss('another');
          }
        }
      }

      return now ? this.show() : this.hide();
    },

    // A hover card moving from one row to the next is the same panel with a new anchor.
    anchor() {
      if (this.open) {
        this.$nextTick(this.place);
      }
    },
  },

  created() {
    this.uid = ++popovers;
    // Not reactive: what the pointer is on ('trigger', 'panel', a cascade's uid) and the cascades drawn in this panel.
    this.pointerOn = new Set();
    this.cascades = new Set();
    // `quiet`: closed by hand, so the focus left on its control does not open it again. `refocusing`: that focus is ours.
    this.quiet = false;
    this.refocusing = false;
    this.focusOnPlace = false;
    this.triggerEl = null;
    // Any popover opened from inside this one's panel: focus in it is still focus in this one.
    this.parentPopover = this.devPopoverParent;
    this.parentPopover?.cascades.add(this);
    // Ends the pointer's way from the row to this card, while it is on it (aimAt).
    this.endAim = null;
    this.hoverTimer = hoverOpen(() => {
      // Not over a card the pointer is on its way to: this row is only being crossed, and asks again if it stops here.
      if (this.wanted() && ![...this.parentPopover?.cascades || []].some((other) => other !== this && other.endAim)) {
        this.shown = true;
      }
    }, () => {
      if (!this.wanted()) {
        this.shown = false;
      }
    });
  },

  mounted() {
    if (this.isOpen) {
      this.show();
    }
  },

  beforeUnmount() {
    this.endAim?.();
    this.hoverTimer.cancel();
    this.parentPopover?.cascades.delete(this);
    this.parentPopover?.cascadePointer(this, false);
    this.hide();
  },

  methods: {
    show() {
      if (this.closeLayer) {
        return;
      }
      this.placed = false;
      this.layer = {
        // The sheet's scrim is its own: a tap there closes it on the click, so the click lands on nothing underneath.
        contains:  (node) => !!(this.$refs.panel?.contains(node) || this.anchorEl()?.contains(node) || this.$refs.scrim?.contains(node)),
        onOutside: (event) => {
          if (!this.hoverMode) {
            this.$emit('close', 'outside');

            return;
          }
          this.dismiss('outside');
          // A press outside a cascade and the panel it came from closes both, as a press outside a menu closes its submenus.
          if (this.parentPopover?.closeLayer && !(event?.target instanceof Node && this.parentPopover.holds(event.target))) {
            this.parentPopover.layer.onOutside(event);
          }
        },
        // A `hover` panel is opened and shut here; the caller of any other shuts it.
        dismiss:   () => (this.hoverMode ? this.dismiss('menu') : this.$emit('close', 'menu')),
        onKey:     (event) => {
          if (this.hoverMode) {
            return this.hoverKey(event);
          }
          // Tab from inside closes it back to its control, as a menu does: the dialog under it
          // would otherwise take the key and pull focus out of a list it cannot see into.
          if (event.key === 'Tab' && this.$refs.panel?.contains(document.activeElement)) {
            event.preventDefault();
            this.$emit('close', 'tab');
            this.anchorEl()?.focus?.({ preventScroll: true });

            return true;
          }
          if (event.key !== 'Escape') {
            return false;
          }
          event.stopPropagation();
          // Focus goes back to the control only when it was in here: a hover card closed from
          // the keyboard should not move the caret of somebody typing elsewhere.
          const inside = this.$refs.panel?.contains(document.activeElement);

          this.$emit('close', 'escape');
          if (inside) {
            this.anchorEl()?.focus?.({ preventScroll: true });
          }
          this.parentPopover?.letGo();

          return true;
        },
      };
      this.closeLayer = openLayer(this.layer);
      this.depth = depthOf(this.layer);
      this.returnTo = focusPath();
      this.overToast = !!this.anchorEl()?.closest?.('.ui-toast');
      // Captured, because what moves the anchor is usually an inner scroller - a tab row, a
      // column - and its scroll does not bubble to the window.
      window.addEventListener('scroll', this.place, true);
      window.addEventListener('resize', this.place);
      this.$nextTick(() => {
        this.place();
        // And again when its own size changes while it is open: rows that grow (six machines each taking "Not
        // answering") ran a list placed for its shorter rows down over the control it opened from.
        if (this.$refs.panel && typeof ResizeObserver !== 'undefined') {
          this.resized = new ResizeObserver(() => this.place());
          this.resized.observe(this.$refs.panel);
        }
      });
    },

    /**
     * Whether a `hover` panel should be open now: pinned, the pointer on its control, its panel or a cascade off it, or
     * the focus in any of them - but on a cascade's row alone, and not after it was closed by hand until the focus
     * comes to the control again.
     */
    wanted() {
      if (this.sheet) {
        return this.pinned;
      }
      if (this.pinned || this.pointerOn.size) {
        return true;
      }
      const active = typeof document === 'undefined' ? null : document.activeElement;

      if (this.quiet || !active || active === document.body) {
        return false;
      }

      return this.panelHolds(active) || (this.hoverMode === 'hover' && !!this.triggerEl?.contains(active));
    },

    /** Open or shut after hover-open.ts's delay, as `wanted` now says: and as it says then, which is asked again. */
    sync() {
      if (!this.hoverMode || this.wanted() === this.shown) {
        return;
      }
      if (this.shown) {
        this.hoverTimer.leave();
      } else {
        this.hoverTimer.enter();
      }
    },

    /** The panel, or a cascade's panel off it. */
    panelHolds(node) {
      if (this.$refs.panel?.contains(node)) {
        return true;
      }
      for (const cascade of this.cascades) {
        if (cascade.panelHolds(node)) {
          return true;
        }
      }

      return false;
    },

    /** The control, the panel or a cascade off it: where a press or the focus still belongs to this popover. */
    holds(node) {
      return !!this.triggerEl?.contains(node) || this.panelHolds(node);
    },

    /**
     * A menu in this cascade's panel was shut by Escape (a machine card's caret, M12): the focus it hands back here
     * does not keep the card up, so the pointer alone does, as after the pointer left it. A key pin still holds it.
     */
    letGo() {
      if (this.hoverMode !== 'cascade' || !this.shown) {
        return;
      }
      this.quiet = true;
      this.sync();
    },

    /** A cascade's panel has the pointer, or has lost it: the panel the cascade came from stays while it does. */
    cascadePointer(cascade, on) {
      if (on) {
        this.pointerOn.add(cascade.uid);
      } else {
        this.pointerOn.delete(cascade.uid);
      }
      this.sync();
    },

    triggerEnter(event) {
      if (event?.pointerType === 'touch') {
        return;
      }
      this.triggerEl = event.currentTarget;
      this.pointerOn.add('trigger');
      this.endAim?.();
      this.sync();
    },

    triggerLeave(event) {
      if (event?.pointerType === 'touch') {
        return;
      }
      this.pointerOn.delete('trigger');
      this.aim(event);
      this.sync();
    },

    /** From the row toward its open card: the card stays up while the pointer is on its way, and no other row's opens. */
    aim(event) {
      if (this.hoverMode !== 'cascade' || !this.shown || !Number.isFinite(event?.clientX)) {
        return;
      }
      this.pointerOn.add('aim');
      this.endAim = aimAt({ x: event.clientX, y: event.clientY }, () => this.$refs.panel?.getBoundingClientRect(), () => {
        this.endAim = null;
        this.pointerOn.delete('aim');
        this.sync();
        // The row it came to rest on, if it is on one, opens its own card now.
        for (const other of this.parentPopover?.cascades || []) {
          if (other !== this) {
            other.sync();
          }
        }
      });
    },

    triggerFocus(event) {
      this.triggerEl = event.currentTarget;
      // The focus handed back by `dismiss` is not the person coming to the control again.
      if (this.refocusing) {
        return;
      }
      this.quiet = false;
      this.sync();
    },

    /**
     * A click from the pointer pins it or, pinned, closes it. Enter and Space click a button with no `detail`: they pin
     * it and move into it, as any press does when it is a sheet, which covers its control.
     */
    triggerClick(event) {
      this.triggerEl = event.currentTarget;
      if (!event.detail || this.sheet) {
        this.pin(true);
      } else if (this.pinned && this.shown) {
        this.dismiss('toggle');
      } else {
        this.pin(false);
      }
    },

    /** The arrow toward the panel: up to a panel above its control, down to one below, sideways to a cascade. */
    triggerKey(event) {
      this.triggerEl = event.currentTarget;
      const toward = this.hoverMode === 'cascade' ? (this.side === 'left' ? 'ArrowLeft' : 'ArrowRight') : (this.side === 'above' ? 'ArrowUp' : 'ArrowDown');

      if (event.key === toward) {
        event.preventDefault();
        this.pin(true);
      }
    },

    panelPointer(on) {
      if (!this.hoverMode) {
        return;
      }
      if (on) {
        this.pointerOn.add('panel');
        this.endAim?.();
      } else {
        this.pointerOn.delete('panel');
      }
      this.parentPopover?.cascadePointer(this, on);
      this.sync();
    },

    /** Open now and stay open; `into` puts the focus on its first control once it is drawn where it goes. */
    pin(into) {
      this.pinned = true;
      this.quiet = false;
      this.hoverTimer.cancel();
      this.shown = true;
      if (into) {
        this.focusOnPlace = true;
        if (this.placed && this.closeLayer) {
          this.$nextTick(this.focusFirst);
        }
      }
    },

    focusFirst() {
      this.focusOnPlace = false;
      this.controls()[0]?.focus?.({ preventScroll: true });
    },

    /** Its controls, in the order a key moves through them. */
    controls() {
      return [...(this.$refs.panel?.querySelectorAll(FOCUSABLE) || [])];
    },

    /**
     * Close a `hover` panel by hand: from a key, a press elsewhere, a second click, or its caller (a row that was chosen).
     * `refocus` hands the focus back to its control. Until that control is come to again, its focus does not reopen it.
     */
    dismiss(why = 'closed', refocus = false) {
      const trigger = this.triggerEl;

      this.pinned = false;
      this.quiet = true;
      this.endAim?.();
      this.pointerOn.clear();
      this.hoverTimer.cancel();
      this.shown = false;
      this.$emit('close', why);
      if (refocus && trigger?.focus) {
        this.refocusing = true;
        try {
          trigger.focus({ preventScroll: true });
        } finally {
          this.refocusing = false;
        }
      }
    },

    /**
     * The keys of an open `hover` panel, from the pile (layers.ts), so a cascade on top hears them first.
     *
     * Escape closes it, back to its control when the focus was in it. In it, the arrows move between its controls (and
     * from a cascade the arrow away goes back to its row), and Tab off either end closes it: past the last control of a
     * list to the control after the list's own (the focus goes back to the control and the browser's Tab moves on from
     * there), before the first back to its control; a cascade both ways back to its row.
     */
    hoverKey(event) {
      const active = document.activeElement;
      const inside = !!this.$refs.panel?.contains(active);

      if (event.key === 'Escape') {
        event.stopPropagation();
        this.dismiss('escape', inside);

        return true;
      }
      if (!inside) {
        return false;
      }
      const controls = this.controls();
      const at = controls.indexOf(active);

      if (event.key === 'Tab') {
        const last = at === controls.length - 1;
        const first = at <= 0;

        if (this.hoverMode === 'cascade' && (event.shiftKey ? first : last)) {
          event.preventDefault();
          this.dismiss('tab', true);

          return true;
        }
        if (!event.shiftKey && last) {
          // No preventDefault: the browser's Tab goes on from the control the focus is handed back to.
          this.dismiss('tab', true);

          return true;
        }
        if (event.shiftKey && first) {
          event.preventDefault();
          this.pinned = false;
          this.triggerEl?.focus?.({ preventScroll: true });

          return true;
        }

        return false;
      }
      if (active?.matches?.(TYPING)) {
        return false;
      }
      if (this.hoverMode === 'cascade' && event.key === (this.side === 'left' ? 'ArrowRight' : 'ArrowLeft')) {
        event.preventDefault();
        this.dismiss('back', true);

        return true;
      }
      const to = {
        ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: controls.length - 1,
      }[event.key];

      if (to === undefined || !controls.length) {
        return false;
      }
      event.preventDefault();
      controls[(to + controls.length) % controls.length].focus({ preventScroll: true });

      return true;
    },

    hide() {
      if (!this.closeLayer) {
        return;
      }
      this.closeLayer();
      this.closeLayer = null;
      // Something in it was chosen, or the page it was on is gone: what was focused in it goes with it.
      if (!this.hoverMode && this.$refs.panel?.contains(document.activeElement)) {
        focusBack(this.returnTo.length ? this.returnTo : focusPath(this.anchorEl()));
      }
      window.removeEventListener('scroll', this.place, true);
      window.removeEventListener('resize', this.place);
      this.resized?.disconnect();
    },

    anchorEl() {
      return this.anchor instanceof Element ? this.anchor : this.hoverMode && this.triggerEl instanceof Element ? this.triggerEl : null;
    },

    /** A sheet closed from its own scrim, grabber or Cancel. */
    shut(why) {
      if (this.hoverMode) {
        this.dismiss(why, true);
      } else {
        this.$emit('close', why);
      }
    },

    /** The sheet's grabber: drag it down past 64px and the sheet closes, as a phone's sheets do. */
    dragStart(event) {
      const startY = event.clientY;
      const grabber = event.currentTarget;
      const move = (e) => {
        this.dragY = Math.max(0, e.clientY - startY);
      };
      const end = () => {
        grabber.removeEventListener('pointermove', move);
        grabber.removeEventListener('pointerup', end);
        grabber.removeEventListener('pointercancel', end);
        if (this.dragY > 64) {
          this.shut('swipe');
        }
        this.dragY = 0;
      };

      grabber.setPointerCapture?.(event.pointerId);
      grabber.addEventListener('pointermove', move);
      grabber.addEventListener('pointerup', end);
      grabber.addEventListener('pointercancel', end);
    },

    anchorRect() {
      const el = this.anchorEl();

      if (el) {
        const r = el.getBoundingClientRect();
        // Opened from a toast: above or below the whole toast, so it does not cover the words it is a menu for.
        const toast = this.overToast ? el.closest('.ui-toast')?.getBoundingClientRect() : null;

        return toast ? {
          left: r.left, right: r.right, width: r.width, top: toast.top, bottom: toast.bottom, height: toast.height,
        } : r;
      }
      const { x, y } = this.anchor || {};

      return Number.isFinite(x) && Number.isFinite(y) ? {
        top: y, bottom: y, left: x, right: x, width: 0, height: 0,
      } : null;
    },

    /**
     * Put it where it fits, from what both rectangles measure.
     *
     * The panel's height is its content's rather than its box's: once a short window has capped
     * it, the box is the cap, and placing by that would decide it fits and uncap it on the next
     * scroll - a panel that grew and shrank as the page moved.
     */
    place() {
      if (!this.isOpen || this.sheet) {
        this.placed = true;
        if (this.focusOnPlace) {
          this.$nextTick(this.focusFirst);
        }

        return;
      }
      const anchor = this.anchorRect();
      const panel = this.$refs.panel;

      if (!anchor || !panel) {
        // Shown where it last was rather than open and invisible, which reads as a dead control.
        this.placed = true;

        return;
      }
      const box = panel.getBoundingClientRect();
      const height = Math.max(box.height, panel.scrollHeight + panel.offsetHeight - panel.clientHeight);

      // The window less its footer (--dev-footer-h, which AppShell keeps on the document while it draws one): a card off
      // the footer's list of machines ran down over its meters at 1440.
      const footer = parseFloat(document.documentElement.style.getPropertyValue('--dev-footer-h')) || 0;

      this.at = placeMenu(anchor, { width: box.width, height }, { width: window.innerWidth, height: window.innerHeight - footer }, {
        align: this.align, side: this.side, ...(this.pointer ? { gap: POINT_GAP } : {}), ...(this.gap !== null ? { gap: this.gap } : {}),
      });
      this.point = this.pointer && this.side === 'right' ? pointAt(anchor, this.at, box.width, this.at.maxHeight || height) : { edge: '', y: 0 };
      this.placed = true;
      // Focused once it is where it goes and seen: a control under `visibility: hidden` takes no focus.
      if (this.focusOnPlace) {
        this.$nextTick(this.focusFirst);
      }
    },
  },
};
</script>

<template>
  <slot
    v-if="hoverMode"
    name="trigger"
    :attrs="triggerAttrs"
  />
  <Teleport to="body">
    <!-- A sheet's scrim: the page under it is out of reach until the sheet goes, and a tap on it closes the sheet. -->
    <div
      v-if="isOpen && sheet"
      ref="scrim"
      class="dev-popover-scrim"
      :style="{ zIndex: placement.zIndex }"
      aria-hidden="true"
      @click="shut('scrim')"
    />
    <div
      v-if="isOpen"
      :id="hoverMode ? panelId : undefined"
      ref="panel"
      v-bind="$attrs"
      class="dev-popover"
      :class="{
        'dev-popover--above': at.above,
        'dev-popover--capped': !!at.maxHeight && !sheet,
        'dev-popover--sheet': sheet,
        [`dev-popover--point-${ point.edge }`]: !!point.edge && !sheet,
      }"
      :role="role"
      :style="placement"
      @pointerenter="$event.pointerType !== 'touch' && panelPointer(true)"
      @pointerleave="$event.pointerType !== 'touch' && panelPointer(false)"
      @focusout="sync"
    >
      <div
        v-if="sheet"
        class="dev-popover__grabber"
        aria-hidden="true"
        @pointerdown="dragStart"
      />
      <div
        v-if="framed && $attrs['aria-label']"
        class="dev-popover__title"
        aria-hidden="true"
      >
        {{ $attrs['aria-label'] }}
      </div>
      <slot />
      <button
        v-if="framed"
        type="button"
        :role="role === 'menu' ? 'menuitem' : undefined"
        class="dev-popover__cancel"
        data-testid="dev-popover-cancel"
        @click="shut('cancel')"
      >
        Cancel
      </button>
    </div>
  </Teleport>
</template>

<style lang="scss" scoped>
/*
 * The dashboard's look: the page's background, its border, a shadow that lifts it off the page.
 * Sized by its content and never wider than the window.
 *
 * It scrolls inside itself only when `place` has had to cap it - `overscroll-behavior` keeps that
 * scroll out of the page under it. Otherwise it clips nothing, because what is in it may open
 * something of its own past its edge: the line-label picker's suggestions hang below it.
 */
.dev-popover {
  position:            fixed;
  width:               max-content;
  max-width:           calc(100vw - 16px);
  margin:              0;
  background:          var(--body-bg);
  color:               var(--body-text);
  border:              1px solid var(--border);
  border-radius:       var(--dev-r-ctl);
  // Per theme (design/tokens.css): black shadows read as a smudge on white.
  box-shadow:          var(--dev-shadow-popover);

  // Flipped above its control: the shadow falls the other way, or it hangs from nothing.
  &--above { box-shadow: var(--dev-shadow-popover-above); }

  &--capped,
  &--sheet {
    overflow-y:          auto;
    overscroll-behavior: contain;
  }

  // The point: a square turned to a diamond, half of it out past the edge facing the anchor, in the
  // panel's own background and border so it reads as part of the panel rather than laid on it.
  &--point-left::before,
  &--point-right::before {
    content:       '';
    position:      absolute;
    top:           calc(var(--dev-popover-point-y, 16px) - 6px);
    width:         11px;
    height:        11px;
    background:    inherit;
    border:        inherit;
    border-radius: 0;
    transform:     rotate(45deg);
  }

  &--point-left::before {
    left:         -7px;
    border-width: 0 0 1px 1px;
  }

  &--point-right::before {
    right:        -7px;
    border-width: 1px 1px 0 0;
  }

  &--sheet {
    inset:         auto 0 0 0;
    width:         auto;
    max-width:     none;
    max-height:    85vh;
    padding-bottom: env(safe-area-inset-bottom, 0px);
    border-width:  1px 0 0;
    border-radius: var(--r-lg) var(--r-lg) 0 0;
  }

  // The sheet's grabber: a 36 by 4 bar in a 24px strip, dragged down to close.
  &__grabber {
    display:         flex;
    justify-content: center;
    align-items:     center;
    height:          24px;
    touch-action:    none;
    cursor:          grab;

    &::after {
      content:       '';
      width:         36px;
      height:        4px;
      border-radius: var(--r-pill);
      background:    var(--border);
    }
  }
}

// UiActionSheet's title and Cancel; Cancel stays at the foot of a list longer than the sheet.
.dev-popover__title {
  padding:       0 16px var(--dev-space-3);
  border-bottom: 1px solid var(--border);
  font-size:     15px;
  font-weight:   600;
  line-height:   20px;
}

.dev-popover__cancel {
  position:    sticky;
  bottom:      0;
  display:     block;
  width:       100%;
  min-height:  48px;
  border:      0;
  border-top:  1px solid var(--border);
  background:  var(--body-bg);
  color:       var(--body-text);
  font:        inherit;
  font-size:   15px;
  font-weight: 600;
  cursor:      pointer;

  &:focus-visible {
    outline:        2px solid var(--dev-accent);
    outline-offset: -2px;
  }
}

.dev-popover-scrim {
  position:   fixed;
  inset:      0;
  background: var(--dev-scrim);
}

// A phone's top bar stays in reach, as it does over a dialog (DevModal's `belowHeader`): ☰ opens the nav whatever is up.
@media (max-width: 760px) {
  .dev-popover-scrim { top: var(--header-height, 55px); }
}

</style>
