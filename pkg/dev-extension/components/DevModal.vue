<script>
// Every dialog in the product, whichever view it opens over.
//
// A view opened over the page rather than instead of it: the rail keeps the conversation and the
// evidence where they are, and the Review, PR, Browser and Share views come up in front of them,
// closed by the button, the veil or Esc. Confirmations, forms, the file and artifact viewers and
// the whole-file and prose dialogs are all this too.
//
// There were fourteen of these. Five used this; the rest each had a veil, a panel, a close
// button and an Escape listener of their own, at seven different z-indexes, three of which
// closed on Escape together when one was opened over another. On a phone they were a box
// floating in a 94vw margin with its own rounded corners, on a screen with no room to spare.
// Now there is one, and on a phone it is the screen.
import { RcButton } from '@components/RcButton';
import { markRaw } from 'vue';
import { depthOf, openLayer, pressBegan } from './layers';
import { modalStack } from './modal-stack';
import { isNarrow } from '../design/narrow';
import { visibleInsets } from '../viewport-insets.mjs';
import { dialogHistory } from '../dialog-history.mjs';
import { shown } from './dialog-stack.mjs';
import SMenu from './ui/SMenu.vue';

/**
 * ── workspace design ── One slot of the view that holds this dialog's header (UiModalHead), drawn here.
 * Its own component so the view's state the slot reads is tracked by this render and redraws it.
 */
const HeadSlot = {
  name:  'DevModalHeadSlot',
  props: { slots: { type: Object, required: true }, name: { type: String, required: true } },
  render() {
    return this.slots[this.name]?.();
  },
};

export default {
  name: 'DevModal',

  components: { RcButton, SMenu, HeadSlot },

  // ── workspace design ── a view inside claims the header with UiModalHead (its subject and decisions).
  provide() {
    return {
      devModalHead: {
        // Per slot: the latest claimant holding a slot draws it, so a findings section's footer does not take
        // the title a sheet's own view claimed (findings-header.md §6).
        claim: (uid, slots, props) => {
          this.heads = [...this.heads.filter((h) => h.uid !== uid), markRaw({ uid, slots, props })];
        },
        release: (uid) => {
          this.heads = this.heads.filter((h) => h.uid !== uid);
        },
      },
    };
  },

  props: {
    title: {
      type:    String,
      default: '',
    },

    /**
     * A word after the title about where the thing is from or what it is: a ref, a branch, a
     * pull request's number, a kind. Quieter than the title, and the first to give way.
     */
    subtitle: {
      type:    String,
      default: '',
    },

    /**
     * How big the panel is, which is a question about what is in it.
     *
     *   auto   - as tall as its content, up to 86vh, and 560px wide. Forms, confirmations,
     *            anything that is a handful of rows. The default, because it is the safe one:
     *            too small shows a scrollbar, too big shows a void.
     *   medium - 720px, as tall as its content: prose, a list, a longer form.
     *   wide   - 1040px by up to 760px, fixed: something with a column of its own beside the
     *            content - settings with their sections, a run history, a skill's text.
     *   large  - the window, for the things that are a view rather than a dialog: a diff, a
     *            pull request, a browser, a terminal, a file. Stacked inside a `page` modal it is
     *            the window less 64px a side, so 32px of the page around it stays in sight.
     *   page   - a whole page over the one under it (WorkspaceModal: a workspace over My Work):
     *            the window less 32px a side, at most 1600 wide, flush.
     *   full   - every pixel, with no panel edge: a gallery of screenshots and recordings,
     *            where the frame is the thing being looked at.
     *
     * Whatever it is, on a phone (760px and narrower, the product's one breakpoint) it is the
     * whole screen.
     */
    size: {
      type:      String,
      default:   'auto',
      validator: (v) => ['auto', 'medium', 'wide', 'large', 'full', 'page'].includes(v),
    },

    /**
     * Padding round the content. Forms and prose want it; a view - a terminal, a diff, an
     * image - draws its own edges and fills the box. `null` is "what the size suggests": padded
     * for auto and medium, flush for the rest.
     */
    padded: {
      type:    Boolean,
      default: null,
    },

    /**
     * A view that fills the dialog and scrolls inside itself, as a conversation scrolls its transcript: the body is
     * a flex column clipped to the panel rather than a scroller, so only the view's own scroller moves and the
     * dialog never shows a scrollbar of its own (a focus or a landing inside cannot move it either). On a phone the
     * dialog keeps to the visible part of the screen (`visualViewport`), so the foot of the view - a conversation's
     * composer - rides above the keyboard. The view's root fills the body (`fill` on its Box or Stack). Off: the
     * body scrolls what does not fit, as every other dialog's does.
     */
    fill: {
      type:    Boolean,
      default: false,
    },

    /** Whether a click on the veil closes. Off for a form that would lose what was typed. */
    dismissible: {
      type:    Boolean,
      default: true,
    },

    /** Whether the close button and Escape key are available. Off for mandatory setup wizards. */
    closable: {
      type:    Boolean,
      default: true,
    },

    /** Hide the header's close/back button while still allowing Escape and programmatic close. */
    hideClose: {
      type:    Boolean,
      default: false,
    },

    // ── A sheet's header on a phone (Next up's decision sources, 2026-11-27) ──
    /**
     * At 760px and below, draw the header as a sheet's: ‹ back at the left (it closes, as the system
     * back does), the title with the subtitle under it, and a ⋯ menu of `menu` at the right, in place
     * of × and the head slot's links. Wider, nothing changes. Off by default: every other dialog is as it was.
     */
    sheetHeader: {
      type:    Boolean,
      default: false,
    },
    /** The back control's name, e.g. "Back to Next up". */
    backLabel: {
      type:    String,
      default: 'Back',
    },
    /** The ⋯ menu's items, `{ id, label, href?, external? }`: one with `href` opens it in a new tab; every pick emits `menu`. */
    menu: {
      type:    Array,
      default: () => [],
    },
    /** The ⋯ menu at every width, not a phone's only (a sheet whose head links all live in it); × stays on a desktop. */
    menuAlways: {
      type:    Boolean,
      default: false,
    },
    // ── end of the sheet header ──

    /**
     * The head slot holds controls that keep their size (a conversation's Terminal/Chat switch, ConversationModal):
     * the title gives way to them, rather than the controls being squeezed into a sideways scroll on a phone.
     */
    headControls: {
      type:    Boolean,
      default: false,
    },

    // ── Next up's decision sheets (decision-sources.md §1) ──
    /**
     * A sheet's width, by what the decision reads: `sm` 560 (a yes or no with a few facts), `md` 720 (prose
     * and choices), `lg` 900 (code or logs). Its height fits the content up to min(860px, 100vh - 72px), and
     * a flush view, which fills its box, takes that height. Empty leaves `size` in charge, as before.
     */
    width: {
      type:      String,
      default:   '',
      validator: (v) => ['', 'sm', 'md', 'lg'].includes(v),
    },
    // ── end of the decision sheets ──

    /** A test id for the dialog, and `<id>-close` for its close button. */
    testid: {
      type:    String,
      default: '',
    },

    /**
     * In place from its first frame, with no enter animation: a dialog an address opened (a deep link, a reload) is
     * where the page is, not something that arrives over it, and its fade showed the page behind it for a moment
     * (the person, 2026-12-06). Also a dialog opened over a phone's full-screen sheet, which covers it whole anyway.
     */
    instant: {
      type:    Boolean,
      default: false,
    },

    /** On mobile, open below the app header so no modal covers the title bar. */
    belowHeader: {
      type:    Boolean,
      default: true,
    },

    /** Icon for the header close button: `close` (×), `back` (‹), or `list` (conversations list). */
    closeIcon: {
      type:      String,
      default:   'close',
      validator: (v) => ['close', 'back', 'list'].includes(v),
    },

    /** Accessible label and tooltip for the header close/back button (defaults to "Close"). */
    closeLabel: {
      type:    String,
      default: '',
    },

    /**
     * On a phone (760px and under), an entry in history while it is up, so the back gesture closes it and stays on the
     * page (dialog-history.mjs). Off for a layer that keeps an entry of its own: the conversation dialog and list, and
     * a workspace over the page. A dialog opened over that workspace has an entry from it, and none from here.
     */
    historyEntry: {
      type:    Boolean,
      default: true,
    },
  },

  /**
   * `close`, with why: 'escape', 'veil', 'button' or 'back' (a sheet header's ‹, or a phone's back gesture). A caller
   * that treats them alike ignores it; the media viewer goes back to its grid on Escape rather than out. On a phone the
   * dialog's own ways out go back through its history entry first, so `close` comes once that Back has landed.
   */
  emits: ['close', 'menu'],

  data() {
    return {
      /** ── workspace design ── the UiModalHeads inside, `{ uid, slots, props }`, in the order they claimed. */
      heads: [],
      depth: 0,
      /** Opened over a `page` modal: drawn inside its margin when `large`, and counted in modalStack. */
      inPage: false,
      /** Whether the last press began on the veil itself: see onVeilPress. */
      pressedOnVeil: false,
      /** ── decision sheets ── its enter animation is over: see `entered` in mounted. */
      entered: false,
      /** `fill`: the visible viewport's insets from the window's top and bottom, in px (followViewport). */
      viewport: null,
      vpRaf:    0,
      vpTimers: [],
      /** Opened over another dialog on a phone, whose sheet already covers the screen: in place at once (`instant`). */
      overSheet: false,
      /** Opened while a phone's nav was open (from it): drawn over the nav, where the others are under it. */
      overNav:   false,
    };
  },

  computed: {
    /** Under a phone's nav, which ☰ opened over it: inert until the nav closes (modalStack.navOpen). */
    covered() {
      return modalStack.navOpen && !this.overNav;
    },

    /** The latest claimant that has a title, subtitle, head or footer: each slot has its own. */
    owners() {
      const last = (want) => [...this.heads].reverse().find(want) || null;

      return {
        title:    last((h) => h.slots.title),
        subtitle: last((h) => h.slots.subtitle),
        head:     last((h) => h.slots.head),
        footer:   last((h) => h.slots.footer && h.props.footer),
        label:    last((h) => h.props.label),
        compact:  last((h) => h.props.compact),
      };
    },

    /**
     * One above the dialog under it.
     *
     * Document order alone put the newest on top, as long as every dialog was teleported in
     * the order it opened. A conversation opened from the phone's conversation list, and an
     * image or a file opened from inside that conversation, are three dialogs deep, and the
     * order they open in is the order they are stacked whatever the document says.
     */
    /*
     * Not `layer`: that is the dialog's entry on the pile (mounted), and a computed of the same
     * name made the assignment a silent no-op - every first dialog went on the pile as null, and
     * the next Escape anywhere threw on it.
     */
    layerStyle() {
      // Opened from a phone's nav: over it (AppShell lifts it to the modal band + 50).
      if (this.overNav) {
        return { zIndex: `calc(var(--dev-z-modal) + ${ 51 + this.depth })` };
      }

      return this.depth ? { zIndex: `calc(var(--dev-z-modal) + ${ this.depth })` } : null;
    },

    flush() {
      return this.padded === null ? !['auto', 'medium'].includes(this.size) : !this.padded;
    },

    /** `fill`: where the visible viewport is, which a phone's dialog keeps to (the rule is in the 760px block). */
    viewportStyle() {
      if (!this.fill || !this.viewport) {
        return null;
      }
      const style = { '--dm-vv-top': `${ this.viewport.top }px`, '--dm-vv-bottom': `${ this.viewport.bottom }px` };

      if (this.viewport.height) {
        style['--dm-vv-height'] = `${ this.viewport.height }px`;
      }

      return style;
    },
  },

  watch: {
    /** Under the nav its focus is let go (it is inert), and back where it was once the nav has gone. */
    covered(now) {
      const panel = this.$refs.panel;

      if (now) {
        const at = document.activeElement;

        this.focusUnder = panel?.contains(at) ? at : null;
      } else if (this.focusUnder?.isConnected) {
        this.focusUnder.focus?.({ preventScroll: true });
        this.focusUnder = null;
      }
    },
  },

  mounted() {
    /*
     * Escape closes, and Tab stays inside.
     *
     * A dialog that does not hold focus is a dialog only for people who can see it. Three
     * things are what `aria-modal` promises on this element's behalf: focus moves in, Tab
     * cycles within, and focus goes back where it came from.
     *
     * Both keys come through the pile of open layers (layers.ts), which hands them to whatever is
     * on top: a menu open over this takes Escape first, and a dialog opened over this one takes
     * both.
     */
    this.layer = {
      onKey: (e) => {
        /*
         * Neither key, when a terminal or an editor has the caret. Escape is what interrupts
         * Claude in a conversation open in one of these, and what leaves a completion list in
         * an editor; closing the dialog round it took the conversation away instead. Tab is
         * completion there, and Shift+Tab is Claude's mode switch: a trap that moved focus on
         * either took the key from the program it was typed into. The close button is still there.
         */
        if (e.target?.closest?.('.xterm, .CodeMirror, .cm-editor')) {
          return false;
        }
        if (e.key === 'Escape') {
          // Stopped: the page under this has Escape bindings of its own, and the keypress was
          // this dialog's.
          e.stopPropagation();
          if (this.closable) {
            this.requestClose('escape');
          }

          return true;
        }
        if (e.key === 'Tab') {
          this.keepTab(e);

          return true;
        }

        return false;
      },
    };
    this.closeLayer = openLayer(this.layer);
    // Its place in the pile, for the z-index: see `layerStyle`.
    this.depth = depthOf(this.layer);
    // Another dialog is already open (counted before this one is): on a phone its sheet is the whole screen.
    this.overSheet = modalStack.dialogs > 0 && isNarrow();
    modalStack.dialogs += 1;
    this.overNav = modalStack.navOpen;
    if (this.size === 'page') {
      modalStack.pages += 1;
    } else if (modalStack.pages > 0 && this.depth > 0) {
      this.inPage = true;
      modalStack.inPage += 1;
    }
    shown.push(this);
    // A phone's back gesture closes it. Not one that cannot be closed, and not one inside a workspace over the page,
    // which gives the dialogs opened in it an entry each (WorkspaceModal).
    if (this.historyEntry && this.closable && !this.inPage && isNarrow()) {
      this.backEntry = dialogHistory({
        shut:   (why) => this.$emit('close', why),
        narrow: isNarrow,
        // Not while the nav covers it: an entry then would go over the nav's (dialog-history.mjs).
        isTop:  () => shown[shown.length - 1] === this && !this.covered,
        router: this.$router || null,
      });
      this.backEntry.open();
    }
    // ── decision sheets ── A sheet is opaque and in place once its enter animation's time is up, whether or
    // not the animation ran: a tab that draws no frames (in the background, or under automation) held a
    // phone sheet at its first frame, see-through and 24px low, for as long as it was looked at.
    if (this.width) {
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

      this.enterTimer = setTimeout(() => {
        this.entered = true;
      }, reduced ? 120 : 240);
    }
    // `fill`: a phone's keyboard shrinks the visible viewport and not the window, so the dialog follows the former.
    if (this.fill && window.visualViewport) {
      this.onViewport = () => this.followViewport();
      window.visualViewport.addEventListener('resize', this.onViewport);
      window.visualViewport.addEventListener('scroll', this.onViewport);
      window.addEventListener('resize', this.onViewport);
      document.addEventListener('focusin', this.onViewport, true);
      document.addEventListener('focusout', this.onViewport, true);
      this.followViewport();
    }
    this.returnTo = document.activeElement;
    // After paint, because the panel and everything in it has to exist to be focused. Focus
    // stays on an explicit [autofocus] field or a child that already claimed focus; otherwise
    // focus the panel itself rather than the close button so the X never opens highlighted.
    this.$nextTick(() => {
      const panel = this.$refs.panel;

      if (!panel || (document.activeElement && panel.contains(document.activeElement) && document.activeElement !== panel)) {
        return;
      }

      const target = panel.querySelector('[autofocus]') || panel;

      target?.focus?.({ preventScroll: true });
    });
  },

  beforeUnmount() {
    clearTimeout(this.enterTimer);
    this.clearViewportTimers();
    if (this.onViewport) {
      window.visualViewport?.removeEventListener('resize', this.onViewport);
      window.visualViewport?.removeEventListener('scroll', this.onViewport);
      window.removeEventListener('resize', this.onViewport);
      document.removeEventListener('focusin', this.onViewport, true);
      document.removeEventListener('focusout', this.onViewport, true);
    }
    this.closeLayer?.();
    if (shown.includes(this)) {
      shown.splice(shown.indexOf(this), 1);
    }
    this.backEntry?.close();
    modalStack.dialogs = Math.max(0, modalStack.dialogs - 1);
    if (this.size === 'page') {
      modalStack.pages = Math.max(0, modalStack.pages - 1);
    } else if (this.inPage) {
      modalStack.inPage = Math.max(0, modalStack.inPage - 1);
    }
    /*
     * Back where it came from, if that is still somewhere.
     *
     * A button that opened a modal is often removed by what the modal did - approving a pull
     * request takes its own button away - so the element may no longer be in the document.
     */
    if (this.returnTo?.isConnected) {
      this.returnTo.focus?.({ preventScroll: true });
    }
  },

  methods: {
    /**
     * Its own ways out (×, ‹, Escape, the veil): on a phone back through its entry, and `close` once that has landed.
     * ☰'s (`menu`) asks its host first: one that keeps it up (something typed, a busy ask) keeps its entry too, and one
     * that closes it takes the entry as it goes.
     */
    requestClose(why) {
      if (why === 'menu' || !this.backEntry?.leave(why)) {
        this.$emit('close', why);
      }
    },

    /**
     * `fill`: how far the visible viewport is from the window's top and bottom (viewport-insets.mjs). A keyboard
     * covers the bottom, and a phone may pan the top away to show the caret.
     */
    clearViewportTimers() {
      if (this.vpRaf && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.vpRaf);
        this.vpRaf = 0;
      }
      for (const id of this.vpTimers) {
        clearTimeout(id);
      }
      this.vpTimers = [];
    },

    followViewport(recheck = true) {
      const { top, bottom } = visibleInsets(window.innerHeight, window.visualViewport);
      const vv = window.visualViewport;
      const unzoomed = vv && Math.abs((Number(vv.scale) || 1) - 1) <= 0.01;
      const height = bottom > 1 && unzoomed && Number.isFinite(Number(vv.height)) && Number(vv.height) > 0 ? Math.round(Number(vv.height)) : 0;

      if (this.viewport?.top !== top || this.viewport?.bottom !== bottom || this.viewport?.height !== height) {
        this.viewport = { top, bottom, height };
      }
      // Mobile keyboards animate open/closed over ~200-450ms and Android Chrome can omit a final
      // visualViewport resize after tapping Send; re-measure on rAF and after the animation settles.
      if (recheck) {
        this.clearViewportTimers();
        if (typeof requestAnimationFrame === 'function') {
          this.vpRaf = requestAnimationFrame(() => {
            this.vpRaf = 0;
            this.followViewport(false);
          });
        }
        this.vpTimers = [150, 350, 650].map((ms) => setTimeout(() => {
          this.followViewport(false);
        }, ms));
      }
    },

    /** The sheet header's ⋯ menu: a link opens in a new tab, and the host hears every pick. */
    pickMenu(id) {
      const item = this.menu.find((one) => one.id === id);

      if (item?.href) {
        window.open(item.href, '_blank', 'noopener');
      }
      this.$emit('menu', id);
    },

    /** Everything inside the panel a person can Tab to, in document order. */
    focusable() {
      const panel = this.$refs.panel;

      if (!panel) {
        return [];
      }

      return [...panel.querySelectorAll(
        'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )].filter((el) => el.offsetParent !== null || el === document.activeElement);
    },

    /** Tab at either end of the dialog wraps to the other, rather than leaving it. */
    keepTab(e) {
      const stops = this.focusable();

      if (!stops.length) {
        e.preventDefault();
        this.$refs.panel?.focus?.();

        return;
      }

      const first = stops[0];
      const last = stops[stops.length - 1];
      const on = document.activeElement;

      if (e.shiftKey && (on === first || !this.$refs.panel?.contains(on))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (on === last || !this.$refs.panel?.contains(on))) {
        e.preventDefault();
        first.focus();
      }
    },

    /**
     * Where the press that ends in a click began. A drag that selects text in the panel and lets
     * go over the veil makes a click whose target is the veil - the nearest element the press and
     * the release share - so `.self` alone closed the dialog on the person mid-selection. Only a
     * press that began on the veil itself may close it - and only with this dialog on top, since
     * a press outside a menu open over the dialog is the menu's, and puts away only the menu.
     */
    onVeilPress(e) {
      this.pressedOnVeil = e.target === e.currentTarget && pressBegan(this.layer);
    },

    onVeil() {
      const pressed = this.pressedOnVeil;

      this.pressedOnVeil = false;
      if (this.dismissible && pressed) {
        this.requestClose('veil');
      }
    },
  },
};
</script>

<template>
  <Teleport to="body">
    <div
      class="dev-modal"
      :class="{ [`dev-modal--${ size }`]: true, 'dev-modal--in-page': size === 'large' && inPage, 'dev-modal--wsheet': !!width, [`dev-modal--w-${ width }`]: !!width, 'dev-modal--entered': !!width && entered, 'dev-modal--fill': fill, 'dev-modal--instant': instant || overSheet, 'dev-modal--below-header': belowHeader }"
      :style="[layerStyle, viewportStyle]"
      :data-testid="testid || null"
      :inert="covered || null"
      @pointerdown="onVeilPress"
      @click.self="onVeil"
    >
      <!--
        `role` and `aria-modal` on the PANEL, not the veil. The veil is the thing you click to
        dismiss; the dialog is the box.
      -->
      <div
        ref="panel"
        class="dev-modal__panel"
        :class="{ 'dev-modal__panel--flush': flush }"
        role="dialog"
        aria-modal="true"
        :aria-label="(owners.label && owners.label.props.label) || title || 'Dialog'"
        tabindex="-1"
      >
        <!--
          One header for every dialog: what it is on the left, anything it wants to say or offer
          about itself after that, and the way out in the same corner on all of them.
        -->
        <div
          class="dev-modal__head"
          :class="{ 'dev-modal__head--sheet': sheetHeader, 'dev-modal__head--menu': sheetHeader && menuAlways, 'dev-modal__head--owned': !!owners.title && flush, 'dev-modal__head--compact': !!owners.compact, 'dev-modal__head--controls': headControls }"
        >
          <RcButton
            v-if="sheetHeader"
            variant="secondary"
            type="button"
            class="dev-modal__back"
            :aria-label="backLabel"
            :data-testid="testid ? `${ testid }-back` : null"
            @click="requestClose('back')"
          >
            <svg
              viewBox="0 0 16 16"
              width="16"
              height="16"
              aria-hidden="true"
            ><path
              d="M10 3L5 8l5 5"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              stroke-linejoin="round"
              fill="none"
            /></svg>
          </RcButton>
          <div
            class="dev-modal__title"
            :class="{ 'dev-modal__title--subject': !!owners.title }"
          >
            <slot name="title">
              <HeadSlot
                v-if="owners.title"
                :slots="owners.title.slots"
                name="title"
              />
              <template v-else>
                {{ title }}
              </template>
            </slot>
          </div>
          <div
            v-if="subtitle || $slots.head || owners.head || owners.subtitle"
            class="dev-modal__extra"
          >
            <span
              v-if="subtitle || owners.subtitle"
              class="dev-modal__subtitle"
            ><HeadSlot
              v-if="owners.subtitle"
              :slots="owners.subtitle.slots"
              name="subtitle"
            /><template v-else>{{ subtitle }}</template></span>
            <slot name="head" />
            <HeadSlot
              v-if="owners.head"
              :slots="owners.head.slots"
              name="head"
            />
          </div>
          <SMenu
            v-if="sheetHeader && menu.length"
            class="dev-modal__menu"
            :items="menu"
            value=""
            @select="pickMenu"
          >
            <template #toggle="{ open, toggle }">
              <RcButton
                variant="secondary"
                type="button"
                class="dev-modal__menu-toggle"
                :aria-label="`More for ${ title || 'this' }`"
                aria-haspopup="menu"
                :aria-expanded="open ? 'true' : 'false'"
                :data-testid="testid ? `${ testid }-menu` : null"
                @click="toggle"
              >
                <svg
                  viewBox="0 0 16 16"
                  width="16"
                  height="16"
                  aria-hidden="true"
                ><circle
                  cx="3"
                  cy="8"
                  r="1.4"
                  fill="currentColor"
                /><circle
                  cx="8"
                  cy="8"
                  r="1.4"
                  fill="currentColor"
                /><circle
                  cx="13"
                  cy="8"
                  r="1.4"
                  fill="currentColor"
                /></svg>
              </RcButton>
            </template>
          </SMenu>
          <RcButton
            v-if="closable && !hideClose"
            variant="secondary"
            type="button"
            class="dev-modal__close"
            :aria-label="closeLabel || (closeIcon === 'back' ? 'Back' : 'Close')"
            v-clean-tooltip="closeLabel || (closeIcon === 'back' ? 'Back (Esc)' : 'Close (Esc)')"
            :data-testid="testid ? `${ testid }-close` : null"
            @click="requestClose('button')"
          >
            <svg
              viewBox="0 0 16 16"
              width="16"
              height="16"
              aria-hidden="true"
            ><path
              v-if="closeIcon === 'back'"
              d="M10 3L5 8l5 5"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              stroke-linejoin="round"
              fill="none"
            /><g
              v-else-if="closeIcon === 'list'"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              fill="none"
            ><path d="M5.5 4h8M5.5 8h8M5.5 12h8" /><circle
              cx="2.75"
              cy="4"
              r="0.9"
              fill="currentColor"
              stroke="none"
            /><circle
              cx="2.75"
              cy="8"
              r="0.9"
              fill="currentColor"
              stroke="none"
            /><circle
              cx="2.75"
              cy="12"
              r="0.9"
              fill="currentColor"
              stroke="none"
            /></g><path
              v-else
              d="M4 4l8 8M12 4l-8 8"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              fill="none"
            /></svg>
          </RcButton>
        </div>
        <!-- This layer's polite voice: what a link landed on is said here (design/attention.ts). -->
        <div
          class="dev-modal__live"
          role="status"
          aria-live="polite"
          data-dev-live
        />
        <div class="dev-modal__body">
          <slot />
        </div>
        <!--
          What the dialog does, in one row at the bottom: right-aligned, with the thing it is for
          the furthest right, where a dialog's answer is. Pinned outside the scroller, so the
          answer is on screen whatever the body is doing. A dialog that only shows something
          passes no footer and draws no row.
        -->
        <div
          v-if="$slots.footer || owners.footer"
          class="dev-modal__foot"
        >
          <slot name="footer" />
          <HeadSlot
            v-if="owners.footer"
            :slots="owners.footer.slots"
            name="footer"
          />
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style lang="scss" scoped>
.dev-modal__live {
  position:    absolute;
  width:       1px;
  height:      1px;
  margin:      -1px;
  overflow:    hidden;
  clip:        rect(0 0 0 0);
  white-space: nowrap;
  border:      0;
}

.dev-modal {
  // The dashboard's look.
  --dm-bg:      var(--body-bg);
  --dm-text:    var(--body-text);
  --dm-muted:   var(--muted);
  --dm-border:  var(--border);
  --dm-edge:    var(--border);
  --dm-head:    transparent;
  --dm-radius:  var(--r-md);
  // Per theme (design/tokens.css): black shadows read as a smudge on white.
  --dm-shadow:  var(--dev-shadow-modal);
  --dm-veil:    var(--dev-scrim);
  --dm-blur:    none;
  --dm-full-bg: var(--dev-veil-full);

  position:            fixed;
  inset:               0;
  overscroll-behavior: contain;
  // The modal band (design/tokens.css): over the docked agent panel, under the menus a dialog's
  // own controls open. A dialog opened over another is one higher (`layer`).
  z-index:         var(--dev-z-modal);
  display:         flex;
  align-items:     center;
  justify-content: center;
  background:      var(--dm-veil);
  backdrop-filter: var(--dm-blur);
  color:           var(--dm-text);
  animation:       dev-modal-veil .16s ease-out;

  &__panel {
    display:        flex;
    flex-direction: column;
    max-width:      94vw;
    background:     var(--dm-bg);
    color:          var(--dm-text);
    border:         1px solid var(--dm-edge);
    border-radius:  var(--dm-radius);
    box-shadow:     var(--dm-shadow);
    overflow:       hidden;
    outline:        none;
    animation:      dev-modal-in .2s cubic-bezier(.2, .8, .2, 1);
  }

  // As tall as what is in it, with a ceiling so a long one scrolls rather than running off.
  &--auto &__panel,
  &--medium &__panel { max-height: 86vh; }

  &--auto &__panel   { width: var(--dev-modal-sm); }
  &--medium &__panel { width: var(--dev-modal); }

  &--wide &__panel {
    width:  1040px;
    height: min(760px, 86vh);
  }

  // ── workspace design ── the window less 20px a side, so a view's content starts by y 170 at 1440×900.
  &--large &__panel {
    width:  1500px;
    height: calc(100vh - 2 * var(--dev-space-5));
  }

  // The frame is what is being looked at: no panel, no edge, the whole window.
  // A whole page over the one under it (WorkspaceModal): the window less 32px a side, at most 1600 wide.
  &--page &__panel {
    width:     min(1600px, calc(100vw - 64px));
    max-width: none;
    height:    calc(100vh - 64px);
  }

  // A view stacked inside a page modal (a workspace's Findings, its pull request): 32px of the page stays in sight.
  &--large.dev-modal--in-page &__panel {
    width:     min(1500px, calc(100vw - 128px));
    max-width: none;
    height:    calc(100vh - 128px);
  }

  &--full &__panel {
    width:         100%;
    max-width:     none;
    height:        100%;
    border:        0;
    border-radius: 0;
    box-shadow:    none;
    background:    var(--dm-full-bg);
  }

  &--full {
    background:      transparent;
    backdrop-filter: blur(14px);
  }

  &__head {
    display:     flex;
    align-items: center;
    gap:         12px;
    flex:        0 0 auto;
    min-width:   0;
    padding:     10px 12px 10px 20px;
    border-bottom: 1px solid var(--dm-border);
    background:  var(--dm-head);
  }

  &--full &__head { background: transparent; border-bottom: 0; }

  // A page over the page (WorkspaceModal): a quiet 48px header, the page's own title right under it.
  &--page &__head {
    min-height: 48px;
    padding:    0 16px 0 24px;
  }

  &__title {
    display:       flex;
    align-items:   center;
    gap:           10px;
    flex:          1 1 auto;
    min-width:     0;
    overflow:      hidden;
    font-size:     15px;
    font-weight:   700;
    text-overflow: ellipsis;
    white-space:   nowrap;
  }

  /* ── workspace design ── a flush view that holds the header starts its title on its own left edge (10). */
  &__head--owned { padding-left: 10px; }

  /* ── workspace design ── a view's own subject as the title ("#19204 <title>"): 16/22 600, one line. */
  &__title--subject {
    font-size:   var(--dev-font-xl, 16px);
    line-height: var(--dev-font-xl-lh, 22px);
    font-weight: 600;
  }

  &__extra {
    display:     flex;
    align-items: center;
    gap:         8px;
    flex:        0 1 auto;
    min-width:   0;
  }

  &__subtitle {
    flex:          0 1 auto;
    min-width:     0;
    overflow:      hidden;
    color:         var(--dm-muted);
    font-size:     12px;
    font-weight:   400;
    text-overflow: ellipsis;
    white-space:   nowrap;
  }

  /*
   * One close control, the same size and place in every dialog: Rancher's own secondary button,
   * squared to the glyph, so it is the same control as the dialog's other buttons rather than a
   * circle that belonged to nothing else on the page.
   *
   * From the head down, and with RcButton's size class, because RcButton sizes itself with
   * `button.btn-medium:not(.btn-sm)` and a one-class rule loses to that. The radius is stated
   * rather than left to the shell's `.btn`, so no reset in a host can take it to 0. And the
   * filled look RcButton gives a focused button is kept for the keyboard only: the dialog focuses
   * its first control when it opens, which is usually this one, and a close button that opens
   * already lit reads as pressed.
   */
  /* The sheet header's controls are a phone's only: wider, the dialog keeps × and its head links. */
  &__back,
  &__menu { display: none; }

  /* `menuAlways`: the ⋯ menu at a desktop's width too, before ×, and a title that is the subject (16/22). */
  &__head--menu &__menu { display: inline-flex; }

  &__head--menu &__title {
    font-size:   var(--dev-font-xl, 16px);
    line-height: var(--dev-font-xl-lh, 22px);
    font-weight: 600;
  }

  &__head &__back.btn-medium,
  &__head &__menu-toggle.btn-medium {
    flex:          0 0 auto;
    width:         44px;
    height:        44px;
    min-width:     44px;
    padding:       0;
    border:        0;
    background:    none;
    border-radius: var(--dev-r-ctl, 4px);
  }

  &__head &__close.btn-medium {
    flex:          0 0 auto;
    width:         32px;
    height:        32px;
    min-width:     0;
    min-height:    0;
    padding:       0;
    border-radius: var(--dev-r-ctl, 4px);

    &:focus:not(:focus-visible) {
      background: var(--secondary, transparent);
      color:      var(--on-secondary, var(--primary));
    }
  }

  /* ── workspace design ── a toolbar dialog's close is its controls' height, 28 (after the 32 above). */
  &__head--compact &__close.btn-medium { width: var(--dev-control-sm); height: var(--dev-control-sm); }

  /* `headControls`: the head slot's controls keep their width, and the title takes what is left (and truncates). */
  &__head--controls &__title { flex: 1 1 0; }
  &__head--controls &__extra { flex: 0 0 auto; overflow: visible; }

  &__body {
    flex:           1 1 auto;
    min-height:     0;
    display:        flex;
    flex-direction: column;
    overflow:       auto;
    padding:        20px;
    gap:            16px;
    overscroll-behavior: contain;
  }

  /*
   * A view's content is the panel; a dialog's content sits in it.
   *
   * A view - a terminal, a diff, an image - draws its own edges, so it gets no padding. Its
   * content stretches itself (`flex: 1 1 auto; min-height: 0` on its own root): a rule here
   * would not reach it, because a slot's elements carry the scope of the component that wrote
   * them, not of this one.
   */
  &__panel--flush &__body {
    padding: 0;
    gap:     0;
  }

  /*
   * `fill`: the view fills the body and scrolls inside itself, so the body is never a scroller. `clip` rather than
   * `hidden`, because a hidden box still scrolls when a focus or a scrollIntoView inside asks it to. Two classes,
   * so the phone's `overflow-x: hidden` below (one class) cannot turn the clip back into a hidden scroller.
   */
  &--fill &__body {
    overflow: hidden;
    overflow: clip;
  }

  /*
   * The action row, with the primary last. `row-reverse` rather than `flex-end`, so the order
   * the buttons are written in - the answer first, then Cancel, the way the code reads - is the
   * order they are read in, with the answer on the right where the eye ends up.
   */
  &__foot {
    display:         flex;
    flex-direction:  row-reverse;
    justify-content: flex-start;
    align-items:     center;
    flex-wrap:       wrap;
    gap:             12px;
    flex:            0 0 auto;
    padding:         12px 20px;
    border-top:      1px solid var(--dm-border);
    background:      var(--dm-head);
  }

  // Anything the footer puts on the LEFT - a count, a warning - goes last with this class.
  &__foot :deep(.dev-modal__foot-aside) { margin-right: auto; }

  /*
   * A phone: the screen.
   *
   * A dialog in a 94vw margin on a 390px screen is 366px of form inside 24px of dimmed page that
   * cannot be used for anything, with corners rounded on a box the size of the window. So every
   * size takes the whole of it, clear of the notch and the home bar, and the veil has nothing
   * left to show.
   */
  // ── Next up's decision sheets (`width`): S/M/L, the height of what is in them, a 56 header with ⋯ and ×
  // at 32, a padded body and a footer on the popover ground (decision-sources.md §1). Before the phone
  // rules, which make every sheet the screen.
  &--w-sm &__panel { width: var(--dev-modal-sm); }
  &--w-md &__panel { width: var(--dev-modal); }
  &--w-lg &__panel { width: var(--dev-modal-lg); }

  &--wsheet &__panel {
    height:     auto;
    max-width:  calc(100vw - 32px);
    max-height: min(860px, calc(100vh - 72px));
  }

  &--wsheet &__panel--flush { height: min(860px, calc(100vh - 72px)); }

  &--wsheet &__head {
    min-height: 56px;
    padding:    12px 12px 12px 24px;
  }

  &--wsheet &__head &__menu-toggle.btn-medium {
    width:      32px;
    height:     32px;
    min-width:  0;
    min-height: 0;
  }

  &--wsheet &__panel:not(.dev-modal__panel--flush) &__body { padding: 24px; }

  &--wsheet &__foot {
    padding:    12px 24px;
    background: var(--popover-bg);
  }

  // Its enter animation's time is up: the sheet and its veil at their final state, the animation dropped.
  &--wsheet#{&}--entered,
  &--wsheet#{&}--entered &__panel { animation: none; }
  // ── end of the decision sheets ──

  @media (max-width: 760px) {
    /*
     * The screen's width and height (vw, dvh), not the layout viewport's that `inset: 0` follows: a page under the
     * dialog a few pixels too wide widens the layout viewport (innerWidth 399 on a 390 phone), and the sheet's right
     * edge, its "Step 1 of 2" and its buttons then ran off the screen (2026-11-30).
     */
    & {
      align-items: stretch;
      right:       auto;
      bottom:      auto;
      width:       100vw;
      height:      100vh;
      height:      100dvh;
    }

    &__panel,
    &--auto &__panel,
    &--medium &__panel,
    &--wide &__panel,
    &--large &__panel,
    &--page &__panel,
    &--large.dev-modal--in-page &__panel {
      width:         100%;
      max-width:     none;
      height:        100%;
      max-height:    none;
      border:        0;
      border-radius: 0;
      box-shadow:    none;
      animation:     dev-modal-up .22s cubic-bezier(.2, .8, .2, 1);
    }

    &__head,
    &--page &__head {
      padding:    calc(var(--dev-space-2) + env(safe-area-inset-top, 0px)) var(--dev-inset) var(--dev-space-2);
      min-height: var(--header-height, 55px);
      gap:        var(--dev-space-2);
    }

    /*
     * A sheet's header (`sheetHeader`): back, the title over its subtitle, and the ⋯ menu, each control
     * 44px square; the × and the head slot's links give way to them. Nothing in it clips: the title and
     * subtitle shrink and end in an ellipsis.
     */
    &__head--sheet {
      flex-wrap: wrap;
      padding:   calc(var(--dev-space-2) + env(safe-area-inset-top, 0px)) var(--dev-inset) var(--dev-space-2);
      gap:       0 var(--dev-space-2);

      .dev-modal__back,
      .dev-modal__menu { display: inline-flex; }

      .dev-modal__close,
      .dev-modal__extra > :not(.dev-modal__subtitle) { display: none; }

      .dev-modal__title { flex: 1 1 0; min-width: 0; }

      .dev-modal__extra {
        order:     5;
        flex:      1 1 100%;
        padding:   0 calc(44px - var(--dev-inset) + var(--dev-space-2));
        min-width: 0;
      }
    }

    // Matches AppShell's mobile toggle: borderless 44px bar button pulled to left: 0 so × / ‹
    // sits in the exact same top-left corner (cx = 22px) as the navigation drawer's close button.
    &__head &__close.btn-medium {
      order:       -1;
      width:       44px;
      height:      44px;
      min-width:   44px;
      margin-left: calc(-1 * var(--dev-inset));
      border:      0;
      background:  transparent;
      color:       var(--body-text);

      svg {
        width:  18px;
        height: 18px;
      }
    }

    &__head &__back.btn-medium {
      margin-left: calc(-1 * var(--dev-inset));
      color:       var(--body-text);
    }

    &__head &__menu-toggle.btn-medium {
      margin-right: calc(-1 * var(--dev-inset));
    }

    // A row of controls scrolls sideways rather than pushing the close button off the screen.
    &__extra { overflow-x: auto; scrollbar-width: none; }

    &__body { padding: var(--dev-inset); overflow-x: hidden; min-width: 0; }
    &__panel--flush &__body { padding: 0; }

    &__foot { padding: var(--dev-inset) var(--dev-inset) calc(var(--dev-inset) + env(safe-area-inset-bottom, 0px)); }

    // ── workspace design ── a sheet's pinned decision is 48 tall, the sheet's own primary (nextup-mobile §7).
    // Important only to meet design/mobile.css's 44px touch backstop for every dialog control, which is.
    &__head--sheet ~ &__foot :deep(.ui-button.ui-button--large.btn-large:not(.btn-sm)) { min-height: 48px !important; }

    // With no footer the body is the last thing on the screen, so it keeps clear of the home bar.
    &__body:last-child { padding-bottom: calc(var(--dev-inset) + env(safe-area-inset-bottom, 0px)); }
    &__panel--flush &__body:last-child { padding-bottom: env(safe-area-inset-bottom, 0px); }

    // ── Next up's decision sheets: the whole screen, a phone's header (‹ 44, the title at 15/20, ⋯ 44) ──
    // The visible height (dvh), not the largest one a browser's bars can leave (vh): the footer's bottom is
    // the screen's, with the home bar's inset inside the footer's own padding.
    &--wsheet {
      bottom: auto;
      height: 100vh;
      height: 100dvh;
    }

    &--wsheet &__panel,
    &--wsheet &__panel--flush {
      width:      100%;
      max-width:  none;
      height:     100%;
      max-height: none;
    }

    &--wsheet &__head {
      min-height: var(--header-height, 55px);
      padding:    calc(var(--dev-space-2) + env(safe-area-inset-top, 0px)) var(--dev-inset) var(--dev-space-2);
    }

    &--wsheet &__head &__menu-toggle.btn-medium {
      width:  44px;
      height: 44px;
    }

    &--wsheet &__head--menu &__title {
      font-size:   var(--dev-font-lg, 15px);
      line-height: var(--dev-font-lg-lh, 20px);
    }

    &--wsheet &__panel:not(.dev-modal__panel--flush) &__body { padding: var(--dev-inset); }

    &--wsheet &__foot { padding: var(--dev-inset) var(--dev-inset) calc(var(--dev-inset) + env(safe-area-inset-bottom, 0px)); }
    // ── end of the decision sheets ──

    // `fill`: the visible viewport (followViewport), so the keyboard covers nothing of the dialog's foot.
    &--fill {
      top:    var(--dm-vv-top, 0px);
      bottom: var(--dm-vv-bottom, 0px);
      height: auto;
    }

    // `belowHeader`: opens beneath the app's top bar so the title-bar toggle stays in the exact same position.
    &--below-header {
      top:    var(--header-height, 55px);
      height: calc(100vh - var(--header-height, 55px));
      height: calc(100dvh - var(--header-height, 55px));
    }

    &--below-header.dev-modal--fill {
      top:    max(var(--header-height, 55px), var(--dm-vv-top, 0px));
      bottom: auto;
      height: calc(var(--dm-vv-top, 0px) + var(--dm-vv-height, 100dvh) - max(var(--header-height, 55px), var(--dm-vv-top, 0px)));
    }
  }
}

// An address's dialog (`instant`): no enter animation on any screen, so neither it nor its veil lets the page through.
.dev-modal.dev-modal--instant,
.dev-modal.dev-modal--instant .dev-modal__panel { animation: none; }

@keyframes dev-modal-veil { from { opacity: 0; } }
@keyframes dev-modal-in { from { opacity: 0; transform: translateY(6px) scale(.985); } }
@keyframes dev-modal-up { from { opacity: 0; transform: translateY(24px); } }

@media (prefers-reduced-motion: reduce) {
  .dev-modal,
  .dev-modal__panel { animation: none !important; }
}
</style>

<style lang="scss">
/*
 * What a dialog's controls open lands on top of it.
 *
 * The shell appends a select's options and a tooltip to the body at its own z-indexes, 55 and
 * 57 - built for its own modals at 53 - so inside one of these they opened behind the panel: a
 * select that showed nothing when clicked, in the import dialog that is three of them. In the
 * popover band, so a tooltip on a menu's row is over the menu too.
 */
body > .vs__dropdown-menu,
.v-popper__popper {
  z-index: calc(var(--dev-z-popover) + 50) !important;
}

/*
 * And the shell's growls, over all of it. At its own 1000 a "Copied" or a failed save said while
 * a dialog was up landed under the veil, which is the one place it could not be read. Where on
 * the screen they go at phone width is design/mobile.css's.
 */
.dev-root .growl-container {
  z-index: var(--dev-z-toast);
}
</style>
