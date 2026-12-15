<script>
// The sheets of the update road (onboarding P5), drawn over whatever page asked for one, so the inbox item and
// Settings → Dev version open the same sheet: What changed, Go back, and the one confirmation before an update that
// stops running conversations. Mounted once, in DevShell; release-updates.ts's versionSheet says which is open.
// Multi-user P2.13 part 3: Finish the update too, which finish-update.ts's finishRun opens, over the setup gate as
// over any page; `?finish-preview=<state>` (and `setup-<state>`) draws one of its states and changes nothing.
// `?goback-preview=one|choose` draws the Go back sheet from fixtures, for a Rancher with no earlier release to go back
// to (the designer's captures review, M1); its press only closes it. Multi-user phase 3 adds `pods` (as the adopted
// person, with two other people's agents that stop), `pods-for` (as one of them, the first agent restarting too) and
// `pods-many` (five others, three named).
import { meNow } from '../../api';
import { meRecordAdopted } from '../../me-record.mjs';
import WhatChangedSheet from './WhatChangedSheet.vue';
import GoBackSheet from './GoBackSheet.vue';
import StopConversationsSheet from './StopConversationsSheet.vue';
import FinishUpdateSheet from './FinishUpdateSheet.vue';
import { versionSheet, runVersionAction, updates, updatesViewBeforeFinish } from '../../release-updates';
import { finishRun, previewFinish } from '../../finish-update';
import { finishUpdatePreview } from '../../finish-update.mjs';

/** What `?goback-preview=` draws: one version to go back to, or three to choose from (the radio group). */
const GO_BACK_PREVIEWS = {
  one:         [{ version: '0.3.869', ran: 'ran here Nov 28 to Dec 9', restarts: true }],
  pods:        [{ version: '0.3.869', ran: 'ran here Nov 28 to Dec 9', restarts: false }],
  'pods-for':  [{ version: '0.3.869', ran: 'ran here Nov 28 to Dec 9', restarts: true }],
  'pods-many': [{ version: '0.3.869', ran: 'ran here Nov 28 to Dec 9', restarts: false }],
  choose: [
    { version: '0.3.880', ran: 'ran here Dec 2 to Dec 9', restarts: true },
    { version: '0.3.869', ran: 'ran here Nov 28 to Dec 2', restarts: true },
    { version: '0.3.851', ran: 'ran here Nov 20 to Nov 28', restarts: false },
  ],
};

/** The agent pods the `pods` previews draw, and whom each shows the sheet to. */
const GO_BACK_PREVIEW_POD = (name, userId, running, o = {}) => ({
  owner: `local---${ userId }`, userId, name, pod: `dev-u-${ userId }/agent`, state: 'running', running, runs: 0, adopted: false, version: '0.3.900', ...o,
});
const GO_BACK_PREVIEW_PODS = {
  pods: {
    me:   'u-alex',
    pods: [GO_BACK_PREVIEW_POD('Alex Chen', 'u-alex', 2, { adopted: true, version: '' }), GO_BACK_PREVIEW_POD('Cam Ruiz', 'u-cam', 1), GO_BACK_PREVIEW_POD('Dana Shah', 'u-dana', 0)],
  },
  'pods-for': {
    me:   'u-dana',
    pods: [GO_BACK_PREVIEW_POD('Alex Chen', 'u-alex', 1, { adopted: true, version: '', pod: 'dev-agents/agent' }), GO_BACK_PREVIEW_POD('Cam Ruiz', 'u-cam', 2, { runs: 1 }), GO_BACK_PREVIEW_POD('Dana Shah', 'u-dana', 0)],
  },
  'pods-many': {
    me:   'u-alex',
    pods: [GO_BACK_PREVIEW_POD('Alex Chen', 'u-alex', 0, { adopted: true, version: '' }), ...['Cam Ruiz', 'Dana Shah', 'Eli Park', 'Fay Wong', 'Gus Hale'].map((n, k) => GO_BACK_PREVIEW_POD(n, `u-${ k }`, k === 2 ? null : 1))],
  },
};

export default {
  name: 'VersionSheets',

  components: {
    WhatChangedSheet, GoBackSheet, StopConversationsSheet, FinishUpdateSheet,
  },

  data() {
    return {
      sheet: versionSheet, updates, done: false, finish: finishRun, goBackPreview: false, goBackPods: null, me: meNow,
    };
  },

  computed: {
    /** Who views Go back's lines: a preview's person, or GET /me's. */
    goBackWho() {
      if (this.goBackPods) {
        return { me: this.goBackPods.me, adopted: this.goBackPods.pods.some((p) => p.adopted && p.userId === this.goBackPods.me) };
      }

      return { me: String(this.me.record?.userId || ''), adopted: meRecordAdopted(this.me.record, this.me.known) };
    },
  },

  mounted() {
    const asked = finishUpdatePreview(this.$route?.query?.['finish-preview']);

    if (asked) {
      previewFinish(asked);
    }
    const back = GO_BACK_PREVIEWS[this.$route?.query?.['goback-preview']];

    if (back) {
      this.goBackPreview = true;
      this.goBackPods = GO_BACK_PREVIEW_PODS[this.$route?.query?.['goback-preview']] || null;
      this.sheet.props = {
        installed: '0.3.900', choices: back, servicesOnly: false, dropped: '', floored: '',
      };
      this.sheet.open = 'go-back';
    }
  },

  methods: {
    /**
     * The Finish sheet's Failed state offers Go back where there is no Undo (R2): the Go back sheet, over the page, with
     * only the versions that run without Finish (design review R4-S2).
     */
    finishBack(row) {
      runVersionAction('go-back', updatesViewBeforeFinish(), row || {});
    },

    close() {
      this.sheet.open = '';
      this.goBackPreview = false;
      this.goBackPods = null;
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
      if (pick.id !== 'go-back' || this.goBackPreview) {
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
    :conversations="goBackPods ? 1 : updates.conversations"
    :pods="goBackPods ? goBackPods.pods : updates.agentPods"
    :me="goBackWho.me"
    :adopted="goBackWho.adopted"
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
