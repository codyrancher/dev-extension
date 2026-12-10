<script>
// The sheets of the update road (onboarding P5), drawn over whatever page asked for one, so the inbox item and
// Settings → Dev version open the same sheet: What changed, Go back, and the one confirmation before an update that
// stops running conversations. Mounted once, in DevShell; release-updates.ts's versionSheet says which is open.
// Multi-user P2.13 part 3: Finish the update too, which finish-update.ts's finishRun opens, over the setup gate as
// over any page; `?finish-preview=<state>` (and `setup-<state>`) draws one of its states and changes nothing.
import WhatChangedSheet from './WhatChangedSheet.vue';
import GoBackSheet from './GoBackSheet.vue';
import StopConversationsSheet from './StopConversationsSheet.vue';
import FinishUpdateSheet from './FinishUpdateSheet.vue';
import { versionSheet, runVersionAction, updates, updatesView } from '../../release-updates';
import { finishRun, previewFinish } from '../../finish-update';
import { finishUpdatePreview } from '../../finish-update.mjs';

export default {
  name: 'VersionSheets',

  components: {
    WhatChangedSheet, GoBackSheet, StopConversationsSheet, FinishUpdateSheet,
  },

  data() {
    return {
      sheet: versionSheet, updates, done: false, finish: finishRun,
    };
  },

  mounted() {
    const asked = finishUpdatePreview(this.$route?.query?.['finish-preview']);

    if (asked) {
      previewFinish(asked);
    }
  },

  methods: {
    /** The Finish sheet's Failed state offers Go back where there is no Undo (R2): the Go back sheet, over the page. */
    finishBack(row) {
      runVersionAction('go-back', updatesView(), row || {});
    },

    close() {
      this.sheet.open = '';
    },

    async changed(id) {
      const view = this.sheet.props.view || {};

      if (id === 'update') {
        this.close();
        await runVersionAction('update', view);
      } else if (id === 'not-now') {
        this.close();
        await runVersionAction('not-now', view);
      } else if (id === 'history') {
        await runVersionAction('history', view);
      } else if (id === 'copy-available') {
        await runVersionAction('copy-available', view);
        this.done = true;
        setTimeout(() => {
          this.done = false;
        }, 2000);
      } else {
        this.close();
      }
    },

    async back(pick) {
      if (pick.id !== 'go-back') {
        this.close();

        return;
      }
      await runVersionAction('go-back-confirmed', {}, { version: pick.version, servicesOnly: !!this.sheet.props.servicesOnly });
    },

    async stop(id) {
      if (id !== 'update') {
        this.close();

        return;
      }
      await runVersionAction('update-confirmed', {}, { version: this.sheet.props.version });
    },
  },
};
</script>

<template>
  <WhatChangedSheet
    v-if="sheet.open === 'changed'"
    :form="sheet.props.form"
    :from="sheet.props.from"
    :to="sheet.props.to"
    :releases="sheet.props.releases"
    :busy="updates.busy === 'update'"
    :done="done"
    @close="close"
    @pick="changed"
  />
  <GoBackSheet
    v-else-if="sheet.open === 'go-back'"
    :installed="sheet.props.installed"
    :choices="sheet.props.choices"
    :services-only="sheet.props.servicesOnly"
    :conversations="updates.conversations"
    :dropped="sheet.props.dropped"
    :floored="sheet.props.floored"
    :busy="['go-back', 'finish-back'].includes(updates.busy)"
    @close="close"
    @pick="back"
  />
  <FinishUpdateSheet
    v-else-if="finish.open"
    @go-back="finishBack"
  />
  <StopConversationsSheet
    v-else-if="sheet.open === 'stop'"
    :version="sheet.props.version"
    :count="sheet.props.count"
    :busy="updates.busy === 'update'"
    @close="close"
    @pick="stop"
  />
</template>
