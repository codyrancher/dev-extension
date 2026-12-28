<script>
// Standard action button wrapping Rancher's RcButton.
//
// It also carries the result of what it started (the notification rule: the result of an action shows on
// the action's own button): `busy` while the work runs, `done` for the caller's moment afterwards, and the
// caller puts an error under it, linked with aria-describedby. components/button-result.ts drives the three.
import { RcButton } from '@components/RcButton';
import { behindDialog, modalStack } from '../../components/modal-stack';

export default {
  name: 'UiButton',

  components: { RcButton },

  props: {
    /** Hover text, drawn as Workbench's own tooltip rather than the browser's native one. */
    title: {
      type:    String,
      default: '',
    },

    /**
     * ── workspace design ── `danger` is a destructive action: the error color on the secondary's shape, never filled
     * (a finding's Delete beside its filled Mark good), an error tint under a pointer or a press. `success`
     * is a state already reached that a press undoes (a finding marked good): the done color, tinted, on that shape.
     */
    variant: {
      type:      String,
      default:   'secondary',
      validator: (v) => ['primary', 'secondary', 'tertiary', 'link', 'danger', 'success'].includes(v),
    },

    /**
     * ── workspace design ── Heights from the tokens (design/tokens.css), never a number of the button's own:
     * `xs` 24 (`--dev-control-row`, a row's or a file's own action), `small` 28 (`--dev-control-sm`, a
     * toolbar's), `medium` 32 (`--dev-control`), `large` 44 (a phone's primary).
     */
    size: {
      type:      String,
      default:   'medium',
      validator: (v) => ['xs', 'small', 'medium', 'large'].includes(v),
    },

    leftIcon: {
      type:    String,
      default: '',
    },

    rightIcon: {
      type:    String,
      default: '',
    },

    disabled: {
      type:    Boolean,
      default: false,
    },

    /** Optional minimum button width (e.g. '150px') for uniform action rows. */
    minWidth: {
      type:    String,
      default: '',
    },

    /** The work this button started is running: a spinner, the button disabled and marked busy. */
    busy: {
      type:    Boolean,
      default: false,
    },

    /**
     * Busy without giving up focus: marked busy and unavailable (aria-disabled) rather than disabled, so a keyboard
     * user stays on what they pressed. The caller ignores presses meanwhile.
     */
    keepFocus: {
      type:    Boolean,
      default: false,
    },

    /** The work finished: a check, and `doneLabel` in place of the label while the caller keeps it set. */
    done: {
      type:    Boolean,
      default: false,
    },

    /** What `done` says instead of the label, e.g. "Saved". Empty keeps the label beside the check. */
    doneLabel: {
      type:    String,
      default: '',
    },

    /**
     * A text link with no box of its own (`variant="link"`, a link under a card's words): no padding, so its words start at
     * its left edge and line up with what is above them, and 24 tall, WCAG's smallest target, unless its slot is taller.
     */
    flush: {
      type:    Boolean,
      default: false,
    },

    /**
     * A link in the muted color, the body's on hover (`variant="link"`): a word beside a row's real actions that is
     * not one of them - a feed item's Dismiss, as UiNoticeRow draws its own (the Assistant, 2026-12-02).
     */
    muted: {
      type:    Boolean,
      default: false,
    },

    /**
     * A `small` button in a line of words: on a phone its face stays 28 and its target is a finger's 44, reaching 8 past
     * the face above and below, where a 44-tall face made its line tall. Keep 8 clear above and below it.
     */
    reach: {
      type:    Boolean,
      default: false,
    },

    /**
     * The state of what the button opens, on its face: `working` (the status color and a turning spinner, the button
     * still pressable, unlike `busy`), `attention` (it needs the person) or `error`, each in its soft `--status-*` color
     * on the secondary's shape. A discussion's Discuss, which says whether its agent is at work or waiting.
     */
    status: {
      type:      String,
      default:   '',
      validator: (v) => ['', 'working', 'attention', 'error'].includes(v),
    },

    /** Something not seen yet behind it (an unread reply): it breathes until it is hovered, focused or opened. Never a dot. */
    pulse: {
      type:    Boolean,
      default: false,
    },

    /** Spans the full width of its container (e.g. a phone sheet's primary footer button). */
    block: {
      type:    Boolean,
      default: false,
    },
  },

  computed: {
    /** Busy, as drawn: idle under an open dialog, which is the sheet its own press opened (modal-stack.ts). */
    spinning() {
      return this.busy && !(modalStack.dialogs > 0 && behindDialog(this.$el));
    },
  },
};
</script>

<template>
  <RcButton
    v-clean-tooltip="title || undefined"
    class="ui-button"
    :class="[`ui-button--${ size }`, status ? `ui-button--status-${ status }` : '', { 'ui-button--uniform': !!minWidth, 'ui-button--block': block, 'ui-button--done': done && !spinning, 'ui-button--danger': variant === 'danger', 'ui-button--success': variant === 'success', 'ui-button--flush': flush, 'ui-button--muted': muted, 'ui-button--reach': reach, 'ui-button--pulse': pulse }]"
    :style="minWidth ? { minWidth } : undefined"
    :variant="variant === 'danger' || variant === 'success' ? 'secondary' : variant"
    :size="size === 'xs' ? 'small' : size"
    :left-icon="spinning || done || status === 'working' ? undefined : leftIcon || undefined"
    :right-icon="rightIcon || undefined"
    :disabled="disabled || (spinning && !keepFocus)"
    :aria-disabled="spinning && keepFocus ? 'true' : undefined"
    :aria-busy="spinning ? 'true' : undefined"
    v-bind="$attrs"
  >
    <template
      v-if="spinning || done || status === 'working'"
      #before
    >
      <i
        class="icon ui-button__state"
        :class="spinning || (status === 'working' && !done) ? 'icon-spinner icon-spin' : 'icon-checkmark'"
        aria-hidden="true"
      />
    </template>
    <template v-if="done && !spinning && doneLabel">
      {{ doneLabel }}
    </template>
    <slot v-else />
    <span
      class="ui-button__said"
      aria-live="polite"
    >{{ done && !spinning ? (doneLabel || 'Done') : '' }}</span>
  </RcButton>
</template>

<style lang="scss" scoped>
// A small face with a finger's target on a phone (`reach`): the 44 that design/mobile.css asks of every button is
// its reach, drawn by nothing, and not its face. The selectors outrank that backstop's, which is !important too.
@media (max-width: 760px) {
  .dev-root .ui-button.ui-button--reach.ui-button--small,
  .dev-modal .ui-button.ui-button--reach.ui-button--small {
    min-height: var(--dev-control-sm, 28px) !important;
    position:   relative;

    // Placed from inside the 1px border, so 8 past the face is 9 from here.
    &::after {
      content:  '';
      position: absolute;
      inset:    calc((var(--dev-control-sm, 28px) - 44px) / 2 - 1px) min(-1px, calc((100% - 44px) / 2 - 1px));
    }
  }

  .dev-root .ui-button.ui-button--reach.ui-button--xs,
  .dev-modal .ui-button.ui-button--reach.ui-button--xs {
    min-height: var(--dev-control-row, 24px) !important;
    height:     var(--dev-control-row, 24px) !important;
    position:   relative;

    &::after {
      content:  '';
      position: absolute;
      inset:    calc((var(--dev-control-row, 24px) - 44px) / 2 - 1px) min(-1px, calc((100% - 44px) / 2 - 1px));
    }
  }
}

// ── workspace design ── one height per size, from the tokens. RcButton sizes itself with
// `button.btn-small:not(.btn-sm)`, so these carry the size class too to be read after it.
.ui-button.ui-button--xs.btn-small,
.ui-button.ui-button--xs.btn-small:not(.btn-sm) {
  min-height:  var(--dev-control-row, 24px);
  height:      var(--dev-control-row, 24px);
  padding:     0 var(--dev-space-3);
  font-size:   var(--dev-font-sm, 12px);
  line-height: var(--dev-font-sm-lh, 16px);
}

.ui-button.ui-button--small.btn-small,
.ui-button.ui-button--small.btn-small:not(.btn-sm) {
  min-height:  var(--dev-control-sm, 28px);
  height:      var(--dev-control-sm, 28px);
  font-size:   var(--dev-font-md, 13px);
  line-height: var(--dev-font-md-lh, 18px);
}

.ui-button.ui-button--medium.btn-medium,
.ui-button.ui-button--medium.btn-medium:not(.btn-sm) {
  min-height: var(--dev-control, 32px);
  height:     var(--dev-control, 32px);
}

.ui-button.ui-button--large.btn-large,
.ui-button.ui-button--large.btn-large:not(.btn-sm) {
  min-height: 44px;
}

// A flush link: its words at its edge, 24 tall unless the slot it is in makes it taller (a phone's 44 row).
.ui-button.ui-button--flush,
.ui-button.ui-button--flush.btn-small:not(.btn-sm),
.ui-button.ui-button--flush.btn-medium:not(.btn-sm) {
  height:      auto;
  min-height:  var(--ui-button-flush-h, 24px);
  padding:     0;
  gap:         var(--dev-space-2);
}

// A muted link: the muted color (4.5:1 on the page in both themes), the body's on hover, over RcButton's link color.
.ui-button.ui-button--muted.variant-link {
  color: var(--muted);

  &:hover:not(:disabled) { color: var(--body-text); }
}

// The error color on the secondary's shape: 4.5:1 or more on the page in both themes. Over the secondary's own colors,
// which RcButton sets as `.btn.variant-secondary` (a lone `.ui-button--danger` lost to them and drew the accent).
.ui-button.ui-button--danger.variant-secondary,
.ui-button.ui-button--danger.variant-secondary:hover:not(:disabled),
.ui-button.ui-button--danger.variant-secondary:active:not(:disabled) {
  border-color: var(--status-error, var(--error));
  color:        var(--status-error, var(--error));
}

.ui-button.ui-button--danger.variant-secondary:hover:not(:disabled) {
  background: color-mix(in srgb, var(--status-error, var(--error)) 10%, transparent);
}

.ui-button.ui-button--danger.variant-secondary:active:not(:disabled) {
  background: color-mix(in srgb, var(--status-error, var(--error)) 18%, transparent);
}

.ui-button.ui-button--danger.variant-secondary:focus-visible {
  outline:        var(--dev-focus-ring);
  outline-offset: var(--dev-focus-offset);
}

// The done color on a tint of itself: 4.5:1 or more in both themes (the tokens are chosen for it). Over the
// secondary's own colors, which RcButton sets as `.btn.variant-secondary`.
.ui-button.ui-button--success.variant-secondary,
.ui-button.ui-button--success.variant-secondary:hover:not(:disabled) {
  border-color: var(--status-done);
  color:        var(--status-done);
  background:   color-mix(in srgb, var(--status-done) 12%, transparent);
}

// `status`: what the button opens is at work, needs the person, or failed, in the soft status colors (design/tokens.css),
// on the secondary's shape as `danger` is. The face's words stay the body's: the edge and the icon carry the color.
.ui-button.ui-button--status-working.variant-secondary { --ui-button-status: var(--status-working); }
.ui-button.ui-button--status-attention.variant-secondary { --ui-button-status: var(--status-attention); }
.ui-button.ui-button--status-error.variant-secondary { --ui-button-status: var(--status-error); }

.ui-button[class*="ui-button--status-"].variant-secondary,
.ui-button[class*="ui-button--status-"].variant-secondary:hover:not(:disabled) {
  border-color: var(--ui-button-status);
  background:   color-mix(in srgb, var(--ui-button-status) 10%, transparent);
}

.ui-button[class*="ui-button--status-"].variant-secondary :deep(.icon) {
  color: var(--ui-button-status);
}

// `pulse`: the unseen breath every not-yet-seen control has (design/tokens.css), until it is hovered, focused or opened.
.ui-button.ui-button--pulse:not(:disabled) {
  animation: dev-unseen-bar 2.4s ease-in-out var(--dev-unseen-cycles);
}

.ui-button.ui-button--pulse:hover:not(:disabled),
.ui-button.ui-button--pulse:focus-visible:not(:disabled),
.ui-button.ui-button--pulse[aria-expanded="true"] {
  animation: none;
}

@media (prefers-reduced-motion: reduce) {
  // Still, and still seen: the tint and an accent edge inside, as UiIconButton's.
  .ui-button.ui-button--pulse:not(:disabled):not(:hover):not(:focus-visible):not([aria-expanded="true"]) {
    animation:        none;
    background-color: color-mix(in srgb, var(--dev-accent) 14%, transparent);
    box-shadow:       inset 0 0 0 1px var(--dev-accent);
  }

  .ui-button .icon-spin { animation: none; }
}

.ui-button--uniform {
  justify-content: center;
  text-align:      center;
  white-space:     nowrap;
}

.ui-button--block {
  width:           100%;
  justify-content: center;
  text-align:      center;
}

.ui-button__state {
  margin-right: 6px;
}

// On the accent's fill the check is in the label's ink: the done color is 1.4:1 there in dark and 1.2:1 in light.
.ui-button--done:not(.variant-primary) .ui-button__state {
  color: var(--status-done, var(--success));
}

// Read out when the result arrives, and not drawn: the button already shows it.
.ui-button__said {
  position:    absolute;
  width:       1px;
  height:      1px;
  overflow:    hidden;
  clip:        rect(0 0 0 0);
  white-space: nowrap;
}

@media (max-width: 760px) {
  .ui-button--uniform {
    width:     100%;
    min-width: 0 !important;
  }
}
</style>
