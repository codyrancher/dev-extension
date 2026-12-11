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
import { goBackAgentsLines } from '../../go-back-agents.mjs';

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
