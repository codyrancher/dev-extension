<script>
// Page failure StatusBar shown above a failing or errored page hook.
// Primary action opens the global conversation with a pre-filled fix/edit prompt via promptAgentWith.
import { promptAgentWith } from '../overlay';
import { hookPromptHelp } from '../hooks/prompt-help.mjs';
import {
  restoreSingleHookVersion,
  setOriginalPageShown,
  toggleSingleHook,
  dismissHookRuntimeError,
} from '../hooks/loader';
import { hookFailureBarView } from '../hooks/ui-state.mjs';
import {
  Box, StatusBar, UiQuote, UiSplitButton, UiStatusLine,
} from '../ui';

export default {
  name: 'HookFailureBar',

  components: {
    Box, StatusBar, UiQuote, UiSplitButton, UiStatusLine,
  },

  props: {
    /** The page hook record currently matched by the route. */
    hook: {
      type:    Object,
      default: null,
    },

    /** Runtime status for `hook`. */
    status: {
      type:    Object,
      default: null,
    },

    /** Admin display name when all of the person's hooks are disabled by an administrator. */
    adminOffBy: {
      type:    String,
      default: '',
    },

    /** Reason quoted when all of the person's hooks are disabled by an administrator. */
    adminOffReason: {
      type:    String,
      default: '',
    },
  },

  data() {
    return { busy: false };
  },

  computed: {
    view() {
      const adminOff = this.adminOffBy ? { by: this.adminOffBy, reason: this.adminOffReason } : null;

      return hookFailureBarView(this.hook, this.status, adminOff);
    },
  },

  methods: {
    async onPick(id) {
      if (!this.hook || this.busy) {
        return;
      }
      if (id === 'edit' || id === 'edit-agent') {
        const spec = hookPromptHelp({
          kind:   this.hook.kind || 'page',
          mode:   'edit',
          hookId: this.hook.id,
        });
        const errQuote = String(this.view?.quote || '').trim();
        const prompt = errQuote
          ? `Fix my ${ spec.what } ${ this.hook.id }. Error:\n${ errQuote }`
          : spec.prompt;

        await promptAgentWith(prompt, `hooks-fix-${ this.hook.id }`, 'Prompting an agent starts your coding agent.').catch(() => undefined);

        return;
      }
      if (id === 'dismiss') {
        dismissHookRuntimeError(this.hook.id);

        return;
      }
      if (id === 'show-original') {
        setOriginalPageShown(this.hook.path || this.$route?.path || '', true);

        return;
      }
      this.busy = true;
      try {
        if (id === 'restore') {
          const opt = this.view?.options?.find((o) => o.id === 'restore');

          if (opt?.version) {
            await restoreSingleHookVersion(this.hook.id, opt.version);
          }
        } else if (id === 'disable') {
          await toggleSingleHook(this.hook.id, false);
        }
      } catch {
        // Leave the bar in place if the action fails.
      } finally {
        this.busy = false;
      }
    },
  },
};
</script>

<template>
  <Box
    v-if="view"
    pad="3"
    compact
    data-testid="dev-hook-failure-bar"
    :data-state="view.state"
  >
    <StatusBar stack-narrow>
      <UiStatusLine
        :state="view.state"
        strong
      >
        {{ view.message }}
      </UiStatusLine>

      <template #controls>
        <UiSplitButton
          variant="primary"
          small
          :options="view.options"
          :disabled="busy"
          :label="view.faceLabel || 'Edit'"
          testid="dev-hook-failure-action"
          @pick="onPick"
        >
          {{ view.faceLabel || 'Edit' }}
        </UiSplitButton>
      </template>

      <template
        v-if="view.quote"
        #note
      >
        <UiQuote :mono="view.state !== 'idle'">
          {{ view.quote }}
        </UiQuote>
      </template>
    </StatusBar>
  </Box>
</template>
