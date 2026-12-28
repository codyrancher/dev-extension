<script>
// Custom My Work widget (`kind: widget` / `type: hook-widget`) rendered inside `HomeFrame`.
// Compiles and mounts the referenced widget hook inside `createHookErrorBoundary`, updates
// `home.counts[widget.id]` on `@count`, and handles loading, hooks-off, disabled, missing,
// and error states exclusively with `ui/` primitives.
import {
  Row, Stack, UiButton, UiQuote, UiSkeleton, UiSplitButton, UiStatusLine, UiText,
} from '../../../ui';
import { DEV_PRODUCT, BLANK_CLUSTER, HOOKS_ROUTE } from '../../../config/constants';
import { home } from '../../../home/home-data';
import {
  hooksState,
  resolveWidgetHookById,
  toggleHooksInTab,
  toggleSingleHook,
} from '../../../hooks/loader';
import { hookDisplayTitle } from '../../../hooks/ui-state.mjs';
import { promptAgentWith } from '../../../overlay';

export default {
  name: 'HookWidget',

  components: {
    Row, Stack, UiButton, UiQuote, UiSkeleton, UiSplitButton, UiStatusLine, UiText,
  },

  props: {
    widget: {
      type:     Object,
      required: true,
    },
  },

  emits: ['count'],

  data() {
    return {
      hooksState,
      localError: '',
      /** Why the hook could not be turned on or off, under the button that was pressed. */
      refused:    '',
      busy:       false,
    };
  },

  computed: {
    hookId() {
      return String(this.widget?.config?.hook || '').trim();
    },

    /** Arbitrary YAML config from `layout.yaml` excluding the reserved `hook` key. */
    widgetConfig() {
      const raw = this.widget?.config;

      if (!raw || typeof raw !== 'object') {
        return Object.freeze({});
      }
      const { hook: _reserved, ...rest } = raw;

      return Object.freeze(rest);
    },

    resolved() {
      return resolveWidgetHookById(this.hookId);
    },

    hookRecord() {
      return this.resolved.hook;
    },

    entry() {
      return this.resolved.entry;
    },

    status() {
      return this.resolved.status;
    },

    hookTitle() {
      return this.hookRecord ? hookDisplayTitle(this.hookRecord) : (this.widget?.title || this.hookId || 'This widget');
    },

    hooksOffGlobally() {
      return !this.hooksState.clusterEnabled || Boolean(this.hooksState.adminOffBy) || Boolean(this.hooksState.cannotRun);
    },

    hooksOffInTab() {
      return !this.hooksOffGlobally && this.hooksState.tabState === 'off';
    },

    isLoading() {
      return !this.hooksState.ready && this.hooksState.loading;
    },

    isCompileError() {
      return this.status?.state === 'failed';
    },

    isRuntimeError() {
      return Boolean(this.localError) || Boolean(this.status?.state === 'runtime-error' && !this.status.dismissed);
    },

    hasError() {
      return this.isCompileError || this.isRuntimeError;
    },

    errorMessage() {
      return String(this.localError || this.status?.runtimeError || this.status?.error || '').trim();
    },

    errorActions() {
      const opts = [
        { id: 'edit-agent', label: 'Edit with an agent' },
        { id: 'open-hooks', label: 'Open Hooks' },
      ];

      if (this.hookRecord && !this.hookRecord.adminDisabled) {
        opts.push({ id: 'turn-off', label: 'Turn off' });
      }

      return opts;
    },

    canRenderHook() {
      return !this.isLoading
        && !this.hooksOffGlobally
        && !this.hooksOffInTab
        && Boolean(this.hookRecord)
        && this.hookRecord.enabled !== false
        && !this.hookRecord.adminDisabled
        && !this.hasError
        && Boolean(this.entry?.component);
    },
  },

  watch: {
    'entry.renderKey'() {
      this.localError = '';
    },

    canRenderHook: {
      immediate: true,
      handler(ok) {
        if (!ok) {
          this.clearCount();
        }
      },
    },
  },

  beforeUnmount() {
    this.clearCount();
  },

  methods: {
    clearCount() {
      if (this.widget?.id && Object.prototype.hasOwnProperty.call(home.counts, this.widget.id)) {
        delete home.counts[this.widget.id];
      }
    },

    onCount(value) {
      if (!this.widget?.id) {
        return;
      }
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        const next = Math.floor(value);

        home.counts[this.widget.id] = next;
        this.$emit('count', next);
      } else {
        this.clearCount();
        this.$emit('count', null);
      }
    },

    onRuntimeError(err) {
      this.localError = err instanceof Error ? err.message : String(err || 'Unexpected error');
      this.clearCount();
    },

    async turnHooksOnTab() {
      this.busy = true;
      try {
        await toggleHooksInTab(true);
      } finally {
        this.busy = false;
      }
    },

    async turnHook(on) {
      if (!this.hookRecord) {
        return;
      }
      this.busy = true;
      this.refused = '';
      try {
        await toggleSingleHook(this.hookRecord.id, on);
      } catch (e) {
        this.refused = `It could not be turned ${ on ? 'on' : 'off' }: ${ e?.message || String(e) }`;
      } finally {
        this.busy = false;
      }
    },

    openHooks() {
      this.$router?.push?.({
        name:   HOOKS_ROUTE,
        params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER },
      }).catch?.(() => undefined);
    },

    async editLayoutWithAgent() {
      const prompt = this.hookId
        ? `On My Work, update or remove the layout entry for the missing widget hook "${ this.hookId }".`
        : 'On My Work, fix the custom widget entry in my layout.';

      await promptAgentWith(prompt, 'my-work-layout', 'An agent changes My Work\'s layout for you.').catch(() => undefined);
    },

    async onErrorAction(actionId) {
      if (actionId === 'open-hooks') {
        this.openHooks();

        return;
      }
      if (actionId === 'turn-off') {
        await this.turnHook(false);

        return;
      }
      if (actionId === 'edit-agent') {
        const msg = this.errorMessage ? ` Error: ${ this.errorMessage }` : '';
        const prompt = `Fix my My Work widget hook ${ this.hookId }.${ msg }`;

        await promptAgentWith(prompt, `hooks-edit-${ this.hookId || 'widget' }`, 'Prompting an agent starts your coding agent.').catch(() => undefined);
      }
    },
  },
};
</script>

<template>
  <Stack
    v-if="isLoading"
    gap="2"
    aria-busy="true"
    data-testid="home-hook-widget-loading"
  >
    <UiSkeleton width="45%" />
    <UiSkeleton width="85%" />
    <UiSkeleton
      size="meta"
      width="65%"
    />
  </Stack>

  <Stack
    v-else-if="hooksOffGlobally || hooksOffInTab"
    gap="2"
    data-testid="home-hook-widget-disabled"
  >
    <UiStatusLine state="idle">
      Hooks are off, so this widget is paused.
    </UiStatusLine>
    <Row
      v-if="hooksOffInTab"
      justify="end"
    >
      <UiButton
        variant="secondary"
        size="small"
        :disabled="busy"
        data-testid="home-hook-widget-enable-tab"
        @click="turnHooksOnTab"
      >
        Turn hooks on in this tab
      </UiButton>
    </Row>
  </Stack>

  <Stack
    v-else-if="hooksState.ready && !hookRecord"
    gap="2"
    data-testid="home-hook-widget-missing"
  >
    <UiStatusLine state="idle">
      The widget hook “{{ hookId }}” was not found.
    </UiStatusLine>
    <Row justify="end">
      <UiButton
        variant="secondary"
        size="small"
        data-testid="home-hook-widget-edit-layout"
        @click="editLayoutWithAgent"
      >
        Edit layout with an agent
      </UiButton>
    </Row>
  </Stack>

  <Stack
    v-else-if="hookRecord && (hookRecord.adminDisabled || hookRecord.enabled === false)"
    gap="2"
    data-testid="home-hook-widget-disabled"
  >
    <UiStatusLine state="idle">
      {{ hookRecord.adminDisabled ? 'An administrator turned this widget hook off.' : 'This widget hook is turned off.' }}
    </UiStatusLine>
    <Row justify="end">
      <UiButton
        v-if="hookRecord.adminDisabled"
        variant="secondary"
        size="small"
        data-testid="home-hook-widget-open-hooks"
        @click="openHooks"
      >
        Open Hooks
      </UiButton>
      <UiButton
        v-else
        variant="secondary"
        size="small"
        :disabled="busy"
        data-testid="home-hook-widget-turn-on"
        @click="turnHook(true)"
      >
        Turn on
      </UiButton>
    </Row>
    <UiText
      v-if="refused"
      size="sm"
      tone="error"
      role="alert"
      data-testid="home-hook-widget-refused"
    >
      {{ refused }}
    </UiText>
  </Stack>

  <Stack
    v-else-if="hasError"
    gap="3"
    data-testid="home-hook-widget-error"
  >
    <UiStatusLine :state="isCompileError ? 'error' : 'warn'">
      {{ hookTitle }} {{ isCompileError ? 'could not load.' : 'hit an error.' }}
    </UiStatusLine>
    <UiQuote
      v-if="errorMessage"
      mono
    >
      {{ errorMessage }}
    </UiQuote>
    <Row justify="end">
      <UiSplitButton
        variant="secondary"
        small
        fit
        :options="errorActions"
        :disabled="busy"
        label="Edit with an agent"
        testid="home-hook-widget-error-action"
        @pick="onErrorAction"
      >
        Edit with an agent
      </UiSplitButton>
    </Row>
    <UiText
      v-if="refused"
      size="sm"
      tone="error"
      role="alert"
      data-testid="home-hook-widget-refused"
    >
      {{ refused }}
    </UiText>
  </Stack>

  <component
    :is="entry.component"
    v-else-if="canRenderHook"
    :key="`${ entry.id }:${ entry.renderKey }`"
    :api="entry.api"
    :config="widgetConfig"
    :widget-id="widget.id"
    @count="onCount"
    @block-error="onRuntimeError"
  />

  <Stack
    v-else
    gap="2"
    aria-busy="true"
    data-testid="home-hook-widget-loading"
  >
    <UiSkeleton width="45%" />
    <UiSkeleton width="85%" />
    <UiSkeleton
      size="meta"
      width="65%"
    />
  </Stack>
</template>
