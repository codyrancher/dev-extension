<script>
// Paste a link in place (onboarding P4, design 1.4): one field, one result line, one split button (face Start fix or
// Start the review, caret Cancel). The link is checked on GitHub with the person's token before anything starts, and
// each reason it cannot start is its own sentence (first-steps.mjs firstStepsRefusal); never silent. Shared by First
// steps and the "PRs assigned to me" empty state. The host passes `start`, which runs the action and answers
// `{ ok, error }`; this only checks the link and says what happened.
import {
  Box, Row, Stack, UiField, UiInput, UiResultLine, UiSplitButton,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import { githubReadNow } from '../../github';
import {
  firstStepsParse, firstStepsRefusal, firstStepsChecking, FIRST_STEPS_COPY,
} from '../../first-steps.mjs';

export default {
  name: 'HomePasteLink',

  components: {
    Box, Row, Stack, UiField, UiInput, UiResultLine, UiSplitButton,
  },

  mixins: [NarrowMixin],

  props: {
    /** `issue` (a fix) or `pr` (a review). */
    kind: {
      type:      String,
      default:   'issue',
      validator: (v) => ['issue', 'pr'].includes(v),
    },
    /** Runs the action on a link that passed: `({ repo, number, title, url }) => Promise<{ ok, error? }>`. */
    start: {
      type:     Function,
      required: true,
    },
    /** The face's variant: the page's one primary when the host says so. */
    variant: {
      type:    String,
      default: 'secondary',
    },
    /** Whether Cancel is offered (First steps' row goes back to its sentence; an empty state has nothing to go back to). */
    cancellable: {
      type:    Boolean,
      default: true,
    },
    testid: {
      type:    String,
      default: 'paste-link',
    },
  },

  emits: ['cancel'],

  data() {
    return {
      text: '', busy: false, result: null,
    };
  },

  computed: {
    label() {
      return this.kind === 'pr' ? FIRST_STEPS_COPY.paste.review : FIRST_STEPS_COPY.paste.fix;
    },

    face() {
      return this.kind === 'pr' ? FIRST_STEPS_COPY.pasteFace.review : FIRST_STEPS_COPY.pasteFace.fix;
    },

    caret() {
      return this.cancellable ? [{ id: 'cancel', label: 'Cancel' }] : [];
    },
  },

  mounted() {
    if (this.cancellable) {
      this.$nextTick(() => this.focusField());
    }
  },

  methods: {
    focusField() {
      this.$refs.input?.focus?.();
    },

    pick(id) {
      if (id === 'cancel') {
        this.$emit('cancel');
      } else {
        this.submit();
      }
    },

    cancel() {
      if (this.cancellable) {
        this.$emit('cancel');
      }
    },

    async submit() {
      if (this.busy) {
        return;
      }
      const text = this.text.trim();
      const link = firstStepsParse(text);

      if (!text || !link) {
        this.result = { tone: text ? 'error' : 'attention', text: firstStepsRefusal(this.kind, text) };
        this.focusField();

        return;
      }
      this.busy = true;
      this.result = { tone: 'secondary', busy: true, text: firstStepsChecking(text) };
      let answer = null;
      let failure = null;

      try {
        answer = await githubReadNow(`/repos/${ link.repo }/issues/${ link.number }`);
      } catch (e) {
        const status = Number(e?.status) || 0;

        failure = [401, 403, 404, 410, 422].includes(status) ? { status } : { network: true };
      }
      const why = firstStepsRefusal(this.kind, text, { answer, failure });

      if (why) {
        this.result = { tone: 'error', text: why };
        this.busy = false;

        return;
      }
      try {
        const done = await this.start({
          repo: link.repo, number: link.number, title: answer?.title || '', url: answer?.html_url || '',
        });

        // What it started waits in line: `said` is its place, since nothing opens to show it.
        this.result = done?.said ? { tone: 'secondary', text: done.said } : (done && !done.ok && done.error ? { tone: 'error', text: done.error } : null);
        if (done?.ok) {
          this.text = '';
        }
      } finally {
        this.busy = false;
      }
    },
  },
};
</script>

<template>
  <Box
    as="form"
    :data-testid="testid"
    @submit.prevent="submit"
    @keydown.esc.prevent="cancel"
  >
    <Stack gap="1">
      <Row
        gap="3"
        align="end"
        :wrap="narrow"
      >
        <Box
          fill
          max-width="520px"
        >
          <UiField :label="label">
            <UiInput
              ref="input"
              v-model="text"
              name="link"
              autocomplete="off"
              :aria-label="label"
              :data-testid="`${ testid }-input`"
            />
          </UiField>
        </Box>
        <UiSplitButton
          :variant="variant"
          :options="[{ id: 'start', label: face }]"
          :menu="caret"
          value="start"
          :label="face"
          :busy="busy"
          :block="narrow"
          :testid="`${ testid }-start`"
          @pick="pick"
        >
          {{ face }}
        </UiSplitButton>
      </Row>
      <UiResultLine
        :tone="result ? result.tone : 'secondary'"
        :busy="!!(result && result.busy)"
        :data-testid="`${ testid }-result`"
      >
        <template v-if="result">
          {{ result.text }}
        </template>
      </UiResultLine>
    </Stack>
  </Box>
</template>
