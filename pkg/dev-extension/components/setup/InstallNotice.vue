<script>
// "Dev was added to this Rancher. Open it to set it up." (P2's R7, design 1.1, A4; not "installed", which is the word
// of the card setup ends on): one notice in the bottom-right corner of
// Rancher's shell after the extension is installed, for an administrator, on any page but Dev's own, until setup
// starts or they press Open Dev or Not now. Not modal, no scrim, never takes focus; Open Dev and the caret are in the
// tab order, and Escape is Not now. install-notice.ts decides when it shows; this only draws it.
import { UiToast, UiText } from '../../ui';
import SetupAction from './SetupAction.vue';

export default {
  name: 'InstallNotice',

  components: { UiToast, UiText, SetupAction },

  props: {
    /** Drawn for a visual check: pressing it does nothing. */
    preview: { type: Boolean, default: false },
  },

  emits: ['open', 'dismiss'],

  mounted() {
    this.onKey = (event) => {
      if (event.key === 'Escape' && this.$el?.contains?.(document.activeElement)) {
        this.pick('not-now');
      }
    };
    document.addEventListener('keydown', this.onKey);
  },

  beforeUnmount() {
    document.removeEventListener('keydown', this.onKey);
  },

  methods: {
    pick(id) {
      if (this.preview) {
        return;
      }
      this.$emit(id === 'open' ? 'open' : 'dismiss');
    },
  },
};
</script>

<template>
  <UiToast
    placement="end"
    :duration="0"
    data-testid="dev-installed-notice"
  >
    <UiText><UiText weight="semibold">Workbench was added to this Rancher.</UiText> Open it to set it up.</UiText>
    <template #action>
      <SetupAction
        bare
        :face="{ id: 'open', label: 'Open Workbench' }"
        :menu="[{ id: 'not-now', label: 'Not now' }]"
        variant="primary"
        about="Workbench"
        testid="dev-installed-notice-open"
        @pick="pick"
      />
    </template>
  </UiToast>
</template>
