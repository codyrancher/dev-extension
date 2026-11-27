<script>
// Standard action button wrapping Rancher's RcButton.
//
// It also carries the result of what it started (the notification rule: the result of an action shows on
// the action's own button): `busy` while the work runs, `done` for the caller's moment afterwards, and the
// caller puts an error under it, linked with aria-describedby. components/button-result.ts drives the three.
import { RcButton } from '@components/RcButton';

export default {
  name: 'UiButton',

  components: { RcButton },

  props: {
    /**
     * ── workspace design ── `danger` is a destructive action: the error color on the secondary's shape.
     */
    variant: {
      type:      String,
      default:   'secondary',
      validator: (v) => ['primary', 'secondary', 'tertiary', 'link', 'danger'].includes(v),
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
  },
};
</script>

<template>
  <RcButton
    class="ui-button"
    :class="[`ui-button--${ size }`, { 'ui-button--uniform': !!minWidth, 'ui-button--done': done && !busy, 'ui-button--danger': variant === 'danger' }]"
    :style="minWidth ? { minWidth } : undefined"
    :variant="variant === 'danger' ? 'secondary' : variant"
    :size="size === 'xs' ? 'small' : size"
    :left-icon="busy || done ? undefined : leftIcon || undefined"
    :right-icon="rightIcon || undefined"
    :disabled="disabled || busy"
    :aria-busy="busy ? 'true' : undefined"
    v-bind="$attrs"
  >
    <template
      v-if="busy || done"
      #before
    >
      <i
        class="icon ui-button__state"
        :class="busy ? 'icon-spinner icon-spin' : 'icon-checkmark'"
        aria-hidden="true"
      />
    </template>
    <template v-if="done && !busy && doneLabel">
      {{ doneLabel }}
    </template>
    <slot v-else />
    <span
      class="ui-button__said"
      aria-live="polite"
    >{{ done && !busy ? (doneLabel || 'Done') : '' }}</span>
  </RcButton>
</template>

<style lang="scss" scoped>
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

.ui-button--danger,
.ui-button--danger:hover:not(:disabled) {
  border-color: var(--status-error, var(--error));
  color:        var(--status-error, var(--error));
}

.ui-button--uniform {
  justify-content: center;
  text-align:      center;
  white-space:     nowrap;
}

.ui-button__state {
  margin-right: 6px;
}

.ui-button--done .ui-button__state {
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
