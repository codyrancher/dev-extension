<script>
// Go back to an earlier version by choice (onboarding P5, U29, the design's 2.5; F9's "Finish going back" with A3's
// copy): what going back does, that updates pause until Resume updates, and whether the agent restarts, all before the
// press. Opening it only reads. The face is the danger variant: it restarts Dev's services.
// Since multi-user phase 3 (its design review 6.5) the agent line is up to two or three: the viewer's own agent first,
// then the first agent's when it restarts, then everyone else's that the version stops (go-back-agents.mjs).
import {
  Row, Stack, UiModal, UiRadioGroup, UiSplitButton, UiStatusLine, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import {
  goBackAgentsLines, goBackAgentsStops, goBackAccessLine, GO_BACK_AGENTS_NAMED,
} from '../../go-back-agents.mjs';

/** "Cam Ruiz's", "Cam Ruiz's and Dana Shah's", "A's, B's, C's and 2 others'". */
function browserOwnerNames(names) {
  const shown = names.slice(0, GO_BACK_AGENTS_NAMED).map((n) => `${ n }'s`);
  const more = names.length - shown.length;
  const parts = more > 0 ? [...shown, `${ more } ${ more === 1 ? 'other\'s' : 'others\'' }`] : shown;

  return parts.length > 1 ? `${ parts.slice(0, -1).join(', ') } and ${ parts[parts.length - 1] }` : parts.join('');
}

export default {
  name: 'GoBackSheet',

  components: {
    Row, Stack, UiModal, UiRadioGroup, UiSplitButton, UiStatusLine, UiText,
  },

  mixins: [NarrowMixin],

  props: {
    /** The version this Rancher runs now. */
    installed: { type: String, required: true },
    /** `[{ version, ran, restarts }]`: the versions this Rancher ran that the chart site still lists, newest first. */
    choices: { type: Array, required: true },
    /** The pages already run the version (F9): only the services go back. */
    servicesOnly: { type: Boolean, default: false },
    /** Running conversations on this Rancher, or null when unread. */
    conversations: { type: Number, default: null },
    /** GET /system/agent-pods, `[{ owner, userId, name, state, running, adopted, version }]`, or null when unread. */
    pods: { type: Array, default: null },
    /** Non-adopted browser pods (`dev-u-<id>/browser`) that may stop when going back before Phase 4 R1. */
    browserPods: { type: Array, default: null },
    /** Active people (`[{ name, admin, access, state }]`) to warn when going back before Phase 5 R1. */
    people: { type: Array, default: null },
    /** The Phase 5 R1 version boundary; targets older than this lose non-admin access. */
    phase5Version: { type: String, default: '' },
    /** The viewer's user id, and whether they are the adopted person (GET /me's `adopted`, null unknown). */
    me: { type: String, default: '' },
    adopted: { type: Boolean, default: null },
    /** "Versions older than X are no longer on the chart site.", when some were dropped. */
    dropped: { type: String, default: '' },
    /** "Versions older than R1 aren't offered…", when this Rancher has run a phase 1 release (release-floor.mjs). */
    floored: { type: String, default: '' },
    busy: { type: Boolean, default: false },
  },

  emits: ['close', 'pick'],

  data() {
    return { chosen: this.choices[0]?.version || '' };
  },

  computed: {
    choice() {
      return this.choices.find((c) => c.version === this.chosen) || this.choices[0] || { version: '' };
    },

    agentLines() {
      return goBackAgentsLines({
        target: this.choice.version, restarts: this.choice.restarts ?? null, conversations: this.conversations, me: this.me, adopted: this.adopted, pods: this.pods,
      });
    },

    /**
     * Phase 4 Go-back browser lines (design review §2.2): appended after agent lines only when a non-adopted
     * `dev-u-<id>/browser` pod will stop (target is older than the release that started it).
     */
    browserLines() {
      const source = Array.isArray(this.browserPods)
        ? this.browserPods
        : (Array.isArray(this.pods)
          ? this.pods
            .filter((p) => p && (p.browser || p.browserState))
            .map((p) => ({
              owner:   p.owner,
              userId:  p.userId,
              name:    p.name,
              adopted: p.browserAdopted ?? p.adopted,
              state:   p.browserState || p.state,
              version: p.browserVersion || p.version,
            }))
          : []);
      const stopping = source.filter((p) => p && !p.adopted && p.state !== 'stopped' && goBackAgentsStops(p, this.choice.version));

      if (!stopping.length) {
        return [];
      }
      const lines = [];
      const mine = this.me ? stopping.find((p) => p.userId === this.me) : null;

      if (mine) {
        lines.push({
          id:    'browser-own',
          state: 'warn',
          text:  'Your agents\' browser stops until Workbench is updated again.',
          fix:   'Your GitHub sign-in is kept.',
        });
      }
      const others = stopping.filter((p) => !this.me || p.userId !== this.me);

      if (others.length) {
        const names = others.map((p) => String(p.name || p.owner || 'Someone'));

        lines.push({
          id:    'browser-others',
          state: 'warn',
          text:  `${ browserOwnerNames(names) } ${ others.length === 1 ? 'GitHub browser stops' : 'GitHub browsers stop' } until Workbench is updated again.`,
          fix:   others.length === 1 ? 'Their GitHub sign-in is kept.' : 'Their GitHub sign-ins are kept.',
        });
      }

      return lines;
    },

    accessLine() {
      return goBackAccessLine({ target: this.choice.version, people: this.people, phase5Version: this.phase5Version });
    },

    options() {
      return this.choices.map((c) => ({ value: c.version, label: `${ c.version }${ c.ran ? ` · ${ c.ran }` : '' }` }));
    },
  },
};
</script>

<template>
  <UiModal
    :title="`Go back to Workbench ${ choice.version }?`"
    width="sm"
    data-testid="go-back-sheet"
    @close="$emit('close')"
  >
    <Stack gap="4">
      <Stack gap="2">
        <UiStatusLine
          state="info"
          :spoken="''"
          strong
        >
          {{ servicesOnly ? `Puts Workbench's services back on ${ choice.version }. About a minute.` : `Installs ${ choice.version } again and restarts Workbench's services. About a minute.` }}
        </UiStatusLine>
        <UiStatusLine
          state="info"
          :spoken="''"
          strong
        >
          Workbench stays on {{ choice.version }} until you press Resume updates.
        </UiStatusLine>
        <UiStatusLine
          v-for="line in agentLines"
          :key="line.id"
          :state="line.state"
          :spoken="''"
          :data-testid="line.id === 'own' ? 'go-back-agent' : `go-back-agent-${ line.id }`"
        >
          {{ line.text }}
          <template
            v-if="line.fix"
            #fix
          >
            {{ line.fix }}
          </template>
        </UiStatusLine>
        <UiStatusLine
          v-for="line in browserLines"
          :key="line.id"
          :state="line.state"
          :spoken="''"
          :data-testid="line.id === 'browser-own' ? 'go-back-browser' : 'go-back-browser-others'"
        >
          {{ line.text }}
          <template
            v-if="line.fix"
            #fix
          >
            {{ line.fix }}
          </template>
        </UiStatusLine>
        <UiStatusLine
          v-if="accessLine"
          :state="accessLine.state"
          :spoken="''"
          data-testid="go-back-access"
        >
          {{ accessLine.text }}
          <template
            v-if="accessLine.fix"
            #fix
          >
            {{ accessLine.fix }}
          </template>
        </UiStatusLine>
      </Stack>
      <UiRadioGroup
        v-if="choices.length > 1"
        v-model="chosen"
        :options="options"
        data-testid="go-back-choices"
      />
      <UiText
        v-if="dropped"
        size="sm"
        tone="muted"
        data-testid="go-back-dropped"
      >
        {{ dropped }}
      </UiText>
      <UiText
        v-if="floored"
        size="sm"
        tone="muted"
        data-testid="go-back-floored"
      >
        {{ floored }}
      </UiText>
    </Stack>
    <template #footer>
      <Row
        justify="end"
        fill
      >
        <!-- The sheet footer ConnectSheet has (the designer's captures review, M1): the face alone, full width on a phone. -->
        <UiSplitButton
          variant="danger"
          :options="[{ id: 'go-back', label: `Go back to ${ choice.version }` }]"
          value="go-back"
          :menu="[]"
          :label="`Go back to ${ choice.version }`"
          :busy="busy"
          :block="narrow"
          testid="go-back-face"
          @pick="(id) => $emit('pick', id === 'go-back' ? { id, version: choice.version } : { id })"
        >
          Go back to {{ choice.version }}
        </UiSplitButton>
      </Row>
    </template>
  </UiModal>
</template>
