<script>
// Fixed bottom-center floating toast notification container on the token scale.
export default {
  name: 'UiToast',

  props: {
    tone: {
      type:      String,
      default:   'default',
      validator: (v) => ['default', 'info', 'error'].includes(v),
    },

    /** Vertical placement: `bottom` at standard safe-area offset, or `bar` above a bottom bar. */
    offset: {
      type:      String,
      default:   'bottom',
      validator: (v) => ['bottom', 'bar'].includes(v),
    },
  },
};
</script>

<template>
  <div
    class="ui-toast"
    :class="[`ui-toast--tone-${ tone }`, `ui-toast--offset-${ offset }`]"
  >
    <slot />
  </div>
</template>

<style lang="scss" scoped>
.ui-toast {
  position:      fixed;
  left:          50%;
  bottom:        calc(var(--dev-space-5, 24px) + env(safe-area-inset-bottom, 0px));
  z-index:       var(--dev-z-toast, 200);
  display:       inline-flex;
  align-items:   center;
  gap:           var(--dev-space-3);
  max-width:     min(720px, calc(100vw - 2 * var(--dev-space-4, 16px)));
  padding:       var(--dev-space-2) var(--dev-space-4);
  border:        1px solid var(--border);
  border-radius: var(--dev-r-ctl);
  background:    var(--body-bg);
  color:         var(--body-text);
  font-size:     13px;
  box-shadow:    0 8px 24px color-mix(in srgb, var(--body-text) 20%, transparent);
  transform:     translateX(-50%);

  &--offset-bar {
    bottom: calc(var(--dev-space-5, 24px) + 64px + env(safe-area-inset-bottom, 0px));
  }

  &--tone-info {
    border-color: var(--dev-accent);
  }

  &--tone-error {
    border-color: var(--status-error);
    color:        var(--status-error);
  }
}
</style>
