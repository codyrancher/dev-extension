<script>
// Reusable `(i)` trigger + HoverCard showing an example agent prompt for creating or editing a Live Hook.
// Matches the Workspaces / Ranchers heading prompt pattern in DevSidebar.vue with zero raw HTML and zero component styles.
import {
  Stack, UiCopyText, UiIconButton, UiLink, UiText,
} from '../../ui';
import HoverCard from '../HoverCard.vue';
import hoverCard from '../hover-card';
import { hookPromptHelp } from '../../hooks/prompt-help.mjs';
import { startAgentConversationWith } from '../../overlay';
import { requireSetup } from '../../setup-status';

export default {
  name: 'HookPromptHelp',

  components: {
    HoverCard,
    Stack,
    UiCopyText,
    UiIconButton,
    UiLink,
    UiText,
  },

  mixins: [hoverCard],

  props: {
    kind: {
      type:    String,
      default: 'hook',
    },

    mode: {
      type:    String,
      default: 'create',
    },

    hookId: {
      type:    String,
      default: '',
    },

    testid: {
      type:    String,
      default: 'dev-hook-prompt-help',
    },
  },

  emits: ['error'],

  computed: {
    spec() {
      return hookPromptHelp({
        kind:   this.kind,
        mode:   this.mode,
        hookId: this.hookId,
      });
    },
  },

  methods: {
    show(event) {
      this.openCard({ id: this.spec.tag }, event, { label: this.spec.label });
    },

    toggle(event) {
      if (this.card) {
        this.dropCard();

        return;
      }
      const anchor = event?.currentTarget;

      if (!anchor?.getBoundingClientRect) {
        return;
      }
      this.cardHover.cancel();
      this.card = {
        item:  { id: this.spec.tag },
        label: this.spec.label,
        anchor,
      };
    },

    onBlur(event) {
      // Keep the card open when keyboard focus moves into its popover controls.
      if (event?.relatedTarget?.closest?.('.dev-popover')) {
        return;
      }
      this.hideCard();
    },

    async promptAgent() {
      this.dropCard();
      if (!await requireSetup(['agent'], 'Prompting an agent starts your coding agent.')) {
        return;
      }
      try {
        await startAgentConversationWith(this.spec.prompt, this.spec.tag);
      } catch (e) {
        this.$emit('error', e?.message || String(e));
      }
    },
  },
};
</script>

<template>
  <UiIconButton
    icon="icon-info"
    size="sm"
    :tone="card ? 'accent' : 'muted'"
    :active="Boolean(card)"
    :aria-label="spec.label"
    :aria-expanded="card ? 'true' : 'false'"
    :data-testid="testid"
    @mouseenter="show($event)"
    @mouseleave="hideCard"
    @focus="show($event)"
    @blur="onBlur($event)"
    @click.stop="toggle($event)"
  />

  <HoverCard
    v-if="card"
    :card="card"
    @keep="keepCard"
    @hide="hideCard"
    @drop="dropCard"
  >
    <template #body>
      <Stack gap="2">
        <UiText size="sm">
          {{ spec.intro }}
          <UiLink
            href="#"
            :data-testid="`${ testid }-agent`"
            @click.prevent="promptAgent"
          >
            prompting an agent
          </UiLink>
          with:
        </UiText>
        <UiCopyText
          :text="spec.prompt"
          mono
          label="Copy the prompt"
          :data-testid="`${ testid }-prompt`"
        />
      </Stack>
    </template>
  </HoverCard>
</template>
