<script>
// Workbench menu "Hooks" section (H0-H9, `reviews/phase3-plan-design.md` §3).
// Admin-only in Phase 3. Edit this page (H2) and failing hook rows (H4) navigate directly to `/hooks/<id>`.
import {
  DEV_PRODUCT, BLANK_CLUSTER, HOOKS_ROUTE, HOOK_EDIT_ROUTE,
} from '../config/constants';
import {
  hooksState,
  toggleHooksInTab,
  turnHooksOnForEveryone,
  markHookFailuresSeen,
  setOriginalPageShown,
} from '../hooks/loader';
import { hooksMenuView } from '../hooks/ui-state.mjs';
import {
  Box, Divider, Stack, UiBadge, UiIcon, UiMenuItem, UiQuote, UiStatusLine, UiSwitch, UiText,
} from '../ui';

export default {
  name: 'HooksMenu',

  components: {
    Box, Divider, Stack, UiBadge, UiIcon, UiMenuItem, UiQuote, UiStatusLine, UiSwitch, UiText,
  },

  props: {
    /** Admin gate (Phase 2 is administrators only). */
    admin: {
      type:    Boolean,
      default: false,
    },

    /** Current page hook match `{ hook, showingOriginal, replaces }`, or null. */
    currentPage: {
      type:    Object,
      default: null,
    },
  },

  emits: ['close'],

  data() {
    return {
      hooksState,
      turningOnAll: false,
    };
  },

  computed: {
    view() {
      return hooksMenuView(this.hooksState, this.currentPage, { admin: this.admin });
    },

    hooksTo() {
      return {
        name:   HOOKS_ROUTE,
        params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER },
      };
    },
  },

  methods: {
    async onToggleTab(on) {
      await toggleHooksInTab(on).catch(() => undefined);
    },

    async onTurnOnAll() {
      if (this.turningOnAll) {
        return;
      }
      this.turningOnAll = true;
      try {
        await turnHooksOnForEveryone();
      } catch {
        // Error stays visible on reload / next status check.
      } finally {
        this.turningOnAll = false;
      }
    },

    openForHook(hookId) {
      this.$emit('close');
      if (hookId) {
        markHookFailuresSeen(hookId);
        this.$router?.push?.({
          name:   HOOK_EDIT_ROUTE,
          params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, id: hookId },
        });

        return;
      }
      this.$router?.push?.(this.hooksTo);
    },

    showOriginal() {
      const path = this.currentPage?.hook?.path || this.$route?.path || '';

      setOriginalPageShown(path, true);
      this.$emit('close');
    },

    showYours() {
      const path = this.currentPage?.hook?.path || this.$route?.path || '';

      setOriginalPageShown(path, false);
      this.$emit('close');
    },
  },
};
</script>

<template>
  <Box
    data-testid="dev-menu-hooks"
    :data-state="view.code"
  >
    <Stack gap="1">
      <Divider />
      <Box
        gutter
        pad="2"
      >
        <Stack gap="2">
          <UiText
            size="xs"
            weight="semibold"
            tone="muted"
          >
            Hooks
          </UiText>

          <UiText
            v-if="view.note"
            size="xs"
            tone="muted"
            data-testid="dev-menu-hooks-note"
          >
            {{ view.note }}
          </UiText>

          <UiStatusLine
            v-if="view.statusLine"
            :state="view.statusLine.state"
            data-testid="dev-menu-hooks-status"
          >
            {{ view.statusLine.text }}
            <template
              v-if="view.statusLine.quote"
              #quote
            >
              <UiQuote :mono="false">
                {{ view.statusLine.quote }}
              </UiQuote>
            </template>
            <template
              v-if="view.statusLine.fix"
              #fix
            >
              {{ view.statusLine.fix }}
            </template>
          </UiStatusLine>
        </Stack>
      </Box>

      <UiSwitch
        v-if="view.showSwitch"
        label="Hooks in this tab"
        :model-value="view.switchOn"
        :busy="hooksState.switching"
        data-testid="dev-menu-hooks-switch"
        @update:model-value="onToggleTab"
      />

      <UiMenuItem
        v-if="view.showEditThisPage"
        data-testid="dev-menu-hooks-edit-page"
        @click="openForHook(view.pageHook?.id || '')"
      >
        <template #icon>
          <UiIcon
            name="icon-edit"
            size="xs"
            tone="muted"
          />
        </template>
        Edit this page
      </UiMenuItem>

      <UiMenuItem
        v-if="view.showOriginalPage"
        data-testid="dev-menu-hooks-show-original"
        @click="showOriginal"
      >
        <template #icon>
          <UiIcon
            name="icon-history"
            size="xs"
            tone="muted"
          />
        </template>
        Show the original page
      </UiMenuItem>

      <UiMenuItem
        v-if="view.showYourPage"
        data-testid="dev-menu-hooks-show-yours"
        @click="showYours"
      >
        <template #icon>
          <UiIcon
            name="icon-code"
            size="xs"
            tone="muted"
          />
        </template>
        Show your page
      </UiMenuItem>

      <UiMenuItem
        v-for="row in view.failing"
        :key="row.id"
        :pulse="row.pulse"
        icon-tone="error"
        :data-testid="`dev-menu-hooks-failing-${ row.id }`"
        @click="openForHook(row.id)"
      >
        <template #icon>
          <UiIcon
            name="icon-error"
            size="xs"
            tone="error"
          />
        </template>
        <UiText truncate>
          {{ row.label }}
        </UiText>
      </UiMenuItem>

      <UiMenuItem
        v-if="admin && view.showTurnOnForAll"
        :disabled="turningOnAll"
        data-testid="dev-menu-hooks-turn-on-all"
        @click="onTurnOnAll"
      >
        <template #icon>
          <UiIcon
            name="icon-checkmark"
            size="xs"
            tone="muted"
          />
        </template>
        Turn hooks on for everyone
      </UiMenuItem>

      <UiMenuItem
        :to="hooksTo"
        data-testid="dev-menu-hooks-open"
        @click="$emit('close')"
      >
        <template #icon>
          <UiIcon
            name="icon-code"
            size="xs"
            tone="muted"
          />
        </template>
        Hooks
        <template
          v-if="view.trail"
          #trail
        >
          <UiBadge
            v-if="view.trail.kind === 'badge'"
            :tone="view.trail.tone"
          >
            {{ view.trail.text }}
          </UiBadge>
          <UiText
            v-else
            size="xs"
            tone="muted"
          >
            {{ view.trail.text }}
          </UiText>
        </template>
      </UiMenuItem>
    </Stack>
  </Box>
</template>
