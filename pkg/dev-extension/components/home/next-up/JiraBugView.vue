<script>
// A SURE bug, for Next up's sheet on interrupt duty (decision-sources.md §2.15): its priority and status in one
// line, the customer's report (12 lines, "Read all") and the recommended step with its reason. Comments and
// attachments are one press away, from the sheet's ⋯ (`extras`). The detail and the agent's filed
// recommendation are two GETs of dev-api's (jira.ts jiraDetail, jiraProposal); the step is read off the bug's
// own status (jira-steps.mjs).
//
// Starting the step is the sheet's footer, which gates and starts it as the card's button does. Applying a
// recommendation the agent has already filed writes to the customer's ticket, so it is the triage form itself
// (JiraTriage, the panel the bug's workspace uses), opened on a press and applied only after a confirmation
// naming the bug.
import {
  Box, Row, Stack, UiBadge, UiBanner, UiButton, UiDialog, UiLink, UiRichText, UiSkeleton, UiText,
} from '../../../ui';
import JiraTriage from '../../JiraTriage.vue';
import AskMixin from '../../ask';
import { renderMd } from '../../pr/diff';
import { devApiUrl } from '../../../reviews';
import { jiraDetail, jiraProposal, TRIAGE_ACTIONS } from '../../../jira';
import { recommendedStep } from './next-up-views.mjs';
import { firstSection } from './next-up-sheets.mjs';

export default {
  name: 'NextUpJiraBugView',

  components: {
    Box, Row, Stack, UiBadge, UiBanner, UiButton, UiDialog, UiLink, UiRichText, UiSkeleton, UiText, JiraTriage,
  },

  mixins: [AskMixin],

  props: {
    /** The bug, as `SURE-12345`. */
    bugKey: {
      type:     String,
      required: true,
    },
    /** Whether the sheet's ⋯ asked for the comments and attachments. */
    extras: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['done'],

  data() {
    return {
      detail:   null,
      proposal: null,
      loading:  true,
      error:    '',
      whole:    false,
      /** Whether the triage form is open, and what it says it can apply. */
      triaging: false,
      triage:   { ready: false, hasChange: false, attachments: 0 },
      applying: false,
    };
  },

  computed: {
    step() {
      return recommendedStep(this.detail, this.proposal, TRIAGE_ACTIONS);
    },

    urgent() {
      return ['blocker', 'critical'].includes(String(this.detail?.priority || '').toLowerCase());
    },

    report() {
      return firstSection(this.detail?.description || '', 12);
    },

    reportHtml() {
      return renderMd((this.whole ? this.detail?.description : this.report.text) || '_(no description)_');
    },

    recommendation() {
      const s = this.step;

      if (!s.label) {
        return `${ this.detail?.status || 'Its status' } is past this team's triage steps.`;
      }
      const why = s.pending ? (s.reason || (s.toStatus ? `The agent recommends moving it to ${ s.toStatus }.` : '')) : '';

      return `Recommended: ${ s.label }.${ why ? ` ${ why }` : '' }`;
    },

    comments() {
      return (this.detail?.comments || []).slice(-3);
    },
  },

  watch: {
    bugKey() {
      this.read();
    },
  },

  mounted() {
    this.read();
  },

  methods: {
    async read() {
      this.loading = true;
      this.error = '';
      const [detail, proposal] = await Promise.all([
        jiraDetail(this.bugKey).catch((e) => {
          this.error = `${ this.bugKey } could not be read: ${ e?.message || e }`;

          return null;
        }),
        jiraProposal(this.bugKey).catch(() => null),
      ]);

      this.detail = detail;
      this.proposal = proposal;
      this.loading = false;
    },

    commentHtml(c) {
      return renderMd(c.body || '');
    },

    attachmentUrl(a) {
      return devApiUrl(a.url);
    },

    /** Write the filled-in form to the ticket, after saying which ticket and what it does. */
    async apply() {
      if (this.applying || !this.triage.hasChange) {
        return;
      }
      const yes = await this.askQuestion({
        title:        `Write to ${ this.bugKey }?`,
        message:      `This writes the comment, the fields and the move you filled in to ${ this.bugKey } in Jira, where the customer's account team sees it.`,
        confirmLabel: 'Apply to the ticket',
      });

      if (!yes) {
        return;
      }
      this.applying = true;
      await new Promise((resolve) => this.$refs.triage.apply(resolve));
      this.applying = false;
    },

    applied() {
      this.$emit('done', `Applied to ${ this.bugKey }`);
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="next-up-jira"
  >
    <UiBanner
      v-if="error"
      color="error"
    >
      {{ error }}
    </UiBanner>
    <Stack
      v-if="loading"
      gap="2"
    >
      <UiSkeleton width="40%" />
      <UiSkeleton width="90%" />
      <UiSkeleton width="80%" />
    </Stack>
    <template v-else-if="detail">
      <UiText
        size="sm"
        :tone="urgent ? 'error' : 'muted'"
      >
        {{ [detail.priority, detail.status].filter(Boolean).join(' · ') }}
      </UiText>
      <UiRichText
        :html="reportHtml"
        size="lg"
      />
      <Row
        v-if="report.more && !whole"
        gap="2"
      >
        <UiButton
          variant="link"
          size="small"
          @click="whole = true"
        >
          Read all
        </UiButton>
      </Row>
      <UiText
        size="md"
        data-testid="next-up-jira-step"
      >
        {{ recommendation }}
      </UiText>

      <Row
        v-if="step.pending && !triaging"
        gap="2"
      >
        <UiButton
          variant="secondary"
          data-testid="next-up-jira-review"
          @click="triaging = true"
        >
          Review the recommendation
        </UiButton>
      </Row>
      <JiraTriage
        v-if="triaging"
        ref="triage"
        :bug="bugKey"
        move="recommendation"
        @state="triage = $event"
        @applied="applied"
        @close="triaging = false"
      />
      <Row
        v-if="triaging && triage.ready"
        gap="2"
      >
        <UiButton
          variant="secondary"
          :disabled="applying"
          data-testid="next-up-jira-apply"
          @click="apply"
        >
          {{ applying ? 'Writing…' : (triage.hasChange ? 'Apply to the ticket' : 'Nothing to apply yet') }}
        </UiButton>
      </Row>

      <!-- The comments and attachments, when the sheet's ⋯ asks for them. -->
      <Stack
        v-if="extras"
        gap="2"
        data-testid="next-up-jira-extras"
      >
        <UiText
          v-for="a in detail.attachments || []"
          :key="a.id"
          size="sm"
        >
          <UiLink
            :href="attachmentUrl(a)"
            external
          >
            {{ a.filename }}
          </UiLink>
        </UiText>
        <Box
          v-for="c in comments"
          :key="c.id"
          pad="2"
          bordered
          radius="card"
        >
          <Stack gap="1">
            <Row gap="2">
              <UiBadge size="xs">
                {{ c.author }}
              </UiBadge>
              <UiText
                size="xs"
                tone="muted"
              >
                {{ c.created ? new Date(c.created).toLocaleDateString() : '' }}
              </UiText>
            </Row>
            <UiRichText
              :html="commentHtml(c)"
              size="sm"
            />
          </Stack>
        </Box>
        <UiText
          v-if="!comments.length && !(detail.attachments || []).length"
          size="sm"
          tone="muted"
        >
          No comments or attachments.
        </UiText>
      </Stack>
    </template>
    <UiDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />
  </Stack>
</template>
