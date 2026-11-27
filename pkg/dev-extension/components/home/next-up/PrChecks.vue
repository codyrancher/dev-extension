<script>
// Red CI on the person's PR, for Next up's sheet (decision-sources.md §2.8): the failing checks as rows, each
// with its verdict (a known flake, or real), and the first one opened at its failing assertion: at most 15
// lines of its log around the error, the error line highlighted and in view, with the whole log a link away.
// Reads only: dev-api's CI verdict, and one failing job's excerpt per row opened.
import {
  Box, Row, Spacer, Stack, UiBadge, UiBanner, UiButton, UiDisclosure, UiLink, UiSkeleton, UiText,
} from '../../../ui';
import { UiCodeLines } from '../../../ui/code';
import { ciVerdict, ciFailureDetail } from '../../../reviews';
import { ciExcerpt, CHECKS_SHOWN } from './next-up-sheets.mjs';

export default {
  name: 'NextUpPrChecks',

  components: {
    Box, Row, Spacer, Stack, UiBadge, UiBanner, UiButton, UiDisclosure, UiLink, UiSkeleton, UiText, UiCodeLines,
  },

  props: {
    repo: {
      type:     String,
      required: true,
    },
    number: {
      type:     Number,
      required: true,
    },
  },

  data() {
    return {
      failing: [], loading: true, error: '', open: '', logs: {}, all: false,
    };
  },

  computed: {
    flaky() {
      return this.failing.filter((c) => c.flake).length;
    },

    status() {
      return `${ this.failing.length } failing${ this.flaky ? ` · ${ this.flaky } flaky` : '' }`;
    },

    shown() {
      return this.all ? this.failing : this.failing.slice(0, CHECKS_SHOWN);
    },

    hidden() {
      return this.all ? 0 : Math.max(0, this.failing.length - CHECKS_SHOWN);
    },
  },

  mounted() {
    this.read();
  },

  methods: {
    async read() {
      this.loading = true;
      this.error = '';
      const verdict = await ciVerdict(this.number, this.repo).catch((e) => {
        this.error = `CI on #${ this.number } could not be read: ${ e?.message || e }`;

        return null;
      });

      this.failing = verdict?.failing || [];
      this.loading = false;
      if (this.failing.length) {
        await this.show(this.failing[0]);
      }
    },

    /** Open a check at its failing assertion, reading its excerpt the first time. */
    async show(check) {
      this.open = String(check.id);
      if (!this.logs[check.id]) {
        this.logs = { ...this.logs, [check.id]: { loading: true } };
        const detail = await ciFailureDetail(this.number, check.id, this.repo).catch(() => null);

        this.logs = { ...this.logs, [check.id]: { loading: false, ...ciExcerpt(detail?.log, 15) } };
      }
      this.$nextTick(() => this.reveal());
    },

    toggle(check) {
      if (this.open === String(check.id)) {
        this.open = '';
      } else {
        this.show(check);
      }
    },

    /** The error line in view inside its box, without moving the page. */
    reveal() {
      const box = this.$refs.excerpt?.[0]?.$el || this.$refs.excerpt?.[0];
      const log = this.logs[this.open];
      const row = log && box?.querySelector?.(`[data-row="${ log.at }"]`);

      if (row && box) {
        box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 3;
      }
    },

    logOf(check) {
      return this.logs[check.id] || null;
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="next-up-checks"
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
    </Stack>
    <template v-else>
      <UiText
        size="sm"
        tone="muted"
        role="status"
      >
        {{ status }}
      </UiText>
      <UiText
        v-if="!failing.length"
        as="p"
        tone="muted"
      >
        Nothing is failing now.
      </UiText>
      <UiDisclosure
        v-for="check in shown"
        :key="check.id"
        row
        :open="open === String(check.id)"
        data-testid="next-up-check"
        @toggle="toggle(check)"
      >
        <template #summary>
          <Row
            gap="2"
            align="center"
          >
            <UiText
              weight="semibold"
              truncate
              :title="check.name"
            >
              {{ check.name }}
            </UiText>
            <Spacer />
            <UiBadge
              size="sm"
              :tone="check.flake ? 'attention' : 'error'"
            >
              {{ check.flake ? 'flaky' : 'real' }}
            </UiBadge>
          </Row>
        </template>
        <UiSkeleton
          v-if="!logOf(check) || logOf(check).loading"
          width="90%"
        />
        <template v-else>
          <Box
            v-if="logOf(check).rows.length"
            ref="excerpt"
            scroll="both"
            max-height="300px"
            bordered
            radius="card"
            tabindex="-1"
            :aria-label="`The failing assertion of ${ check.name }`"
            :data-next-up-focus="check === failing[0] ? 'error-line' : null"
          >
            <UiCodeLines
              :rows="logOf(check).rows"
              :wrap="false"
              :label="`${ check.name }, around the failure`"
            />
          </Box>
          <UiText
            v-else
            size="sm"
            tone="muted"
          >
            {{ check.assertion || 'The log could not be read.' }}
          </UiText>
          <UiText
            v-if="check.flake"
            size="sm"
            tone="muted"
          >
            Known flake: {{ check.flake.note || check.flake.id }}
          </UiText>
          <UiLink
            v-if="check.url"
            :href="check.url"
            external
          >
            Full log
          </UiLink>
        </template>
      </UiDisclosure>
      <Row
        v-if="hidden"
        gap="2"
      >
        <UiButton
          variant="link"
          size="small"
          @click="all = true"
        >
          Show {{ hidden }} more failing check{{ hidden === 1 ? '' : 's' }}
        </UiButton>
      </Row>
    </template>
  </Stack>
</template>
