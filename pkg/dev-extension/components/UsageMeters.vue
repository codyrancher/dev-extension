<script>
// The usage meters: the plans' weekly allowance (CLD, AGY) and the node's memory and disk (MEM, DISK).
//
// They were the foot of the sidebar, and moved here when the sidebar left the desktop (the person, 2026-11-30: the
// workspaces became a page of their own and these needed "a new place ... perhaps in the headers"). One component so
// the footer and the phone's drawer draw the same numbers from the same reads: `layout="footer"` is one row of four
// meters along the foot of the page, `layout="stack"` the sidebar's column of four.
//
// Both reads are on dev-api's hub (events.ts `watch`), so a second copy of this costs nothing extra: one read in dev-api
// shared by every tab, pushed only when a number moved. Each is seeded from localStorage so the bars never pop in.
import { watch } from '../events';
import {
  Box, Row, Stack, UiIcon, UiLink, UiProgressBar, UiText
} from '../ui';
import CliMark from './CliMark.vue';
import { cliMark } from '../agent-clis.mjs';
import { claudeConnectionMeterName } from '../claude-connection.mjs';
import { DEV_PRODUCT, BLANK_CLUSTER, SETTINGS_ROUTE } from '../config/constants';

/** A value kept in this browser, or null where storage is off or holds nothing usable. */
function kept(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null');
  } catch {
    return null;
  }
}

/** Kept for the next load; a full or disabled storage only means the bars start empty next time. */
function keep(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

export default {
  name: 'UsageMeters',

  components: {
    Box, CliMark, Row, Stack, UiIcon, UiLink, UiProgressBar, UiText
  },

  props: {
    /** `stack`: one meter per line, the sidebar's and the drawer's; `footer`: one row along the page's foot. */
    layout: {
      type:      String,
      default:   'stack',
      validator: (v) => ['stack', 'footer'].includes(v),
    },
  },

  data() {
    return {
      /** `{ memTotal, memUsed, diskTotal, diskUsed, ok }` from dev-api's `/system/stats`. */
      stats: kept('dev.systemStats'),
      /** dev-api's `/system/usage`: the Claude and agy plan windows. */
      usage: kept('dev.planUsage'),
      /**
       * How new conversations connect, from dev-api's health: `aws` (Claude Platform on AWS, which keeps the spend, so
       * the plan's limit is not shown at all) or `login`.
       */
      via:   kept('dev.claudeVia') === 'aws' ? 'aws' : 'login',
    };
  },

  computed: {
    /** What the bottom names the connection: the AWS line, or the login limit's label (claude-connection.mjs). */
    claudeName() {
      return claudeConnectionMeterName(this.via);
    },

    /** Settings → Agent CLI, where the choice is made. */
    cliTo() {
      return { name: SETTINGS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER }, hash: '#cli' };
    },

    /**
     * The plan's weekly allowance, as a bar above the machine's two.
     *
     * The week across models - what `/usage` calls "Current week (all models)" - and only that on the bar; the
     * five-hour session and the per-model weeks, where the plan has them, are the hover. Numbers dev-api could not
     * refresh stay, and the hover says how old they are.
     */
    usageBars() {
      const out = [];
      const at = (iso, how) => {
        const when = iso ? new Date(iso) : null;

        return when && !Number.isNaN(when.getTime()) ? when.toLocaleString([], how) : '';
      };
      const claude = this.via === 'aws' ? null : this.usage?.claude;

      if (claude?.week) {
        const week = claude.week;
        const resets = at(week.resetsAt, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
        const beside = [
          claude.session && `five-hour session ${ claude.session.percent }%`,
          claude.opus && `Opus week ${ claude.opus.percent }%`,
          claude.sonnet && `Sonnet week ${ claude.sonnet.percent }%`,
        ].filter(Boolean);
        const old = claude.staleSince ? ` · as of ${ at(claude.staleSince, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) }, since ${ claude.error || 'it could not be read' }` : '';

        out.push({
          label:   'CLD',
          percent: week.percent,
          value:   `${ week.percent }% wk`,
          title:   `${ this.claudeName }${ claude.plan ? ` (${ claude.plan })` : '' }: ${ week.percent }% of this week's limit used${ resets ? `, resets ${ resets }` : '' }${ beside.length ? ` · ${ beside.join(' · ') }` : '' }${ old }`,
        });
      }
      const agy = this.usage?.agy;

      if (agy?.week) {
        const week = agy.week;
        const resets = at(week.resetsAt, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
        const beside = [
          agy.session && `five-hour session ${ agy.session.percent }%`,
          agy.claudeWeek && `Claude/GPT week ${ agy.claudeWeek.percent }%`,
        ].filter(Boolean);
        const old = agy.staleSince ? ` · as of ${ at(agy.staleSince, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) }, since ${ agy.error || 'it could not be read' }` : '';

        out.push({
          label:   'AGY',
          percent: week.percent,
          value:   `${ week.percent }% wk`,
          title:   `Antigravity: ${ week.percent }% of this week's limit used (${ 100 - week.percent }% left)${ resets ? `, resets ${ resets }` : '' }${ beside.length ? ` · ${ beside.join(' · ') }` : '' }${ old }`,
        });
      }

      return out;
    },

    /**
     * The node's two bars, as the harness drew them: percentages rounded the same way and the same eighty percent warn
     * line. A total of zero means that source could not be read, and the bar is dropped rather than drawn at 0%, which
     * would say "empty" about something unknown.
     */
    bars() {
      if (!this.stats?.ok) {
        return [];
      }
      const of = (label, used, total) => (total > 0 ? [{
        label, used, total, percent: Math.round((used / total) * 100)
      }] : []);

      return [
        ...of('MEM', this.stats.memUsed || 0, this.stats.memTotal || 0),
        ...of('DISK', this.stats.diskUsed || 0, this.stats.diskTotal || 0),
      ];
    },

    /**
     * The footer's groups: each plan with its five-hour session and its week, then the node with its memory and disk.
     * A plan with no session running says 0% and why in its hover; a plan never read has no group.
     */
    groups() {
      const pct = (w) => Math.max(0, Math.min(100, Math.round(Number(w?.percent) || 0)));
      const clock = (iso) => {
        const when = iso ? new Date(iso) : null;

        return when && !Number.isNaN(when.getTime()) ? when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
      };
      const tone = (p) => (p > 80 ? 'error' : 'accent');
      const plan = (id, name, u, weekTitle) => {
        if (!u?.week) {
          return null;
        }
        const s = u.session;
        const at = s ? clock(s.resetsAt) : '';

        return {
          id,
          name,
          mark:       cliMark(id),
          valueWidth: '32px',
          rows:       [
            {
              label: '5 hr', percent: pct(s), value: `${ pct(s) }%`, tone: tone(pct(s)), title: s ? `${ name }: ${ pct(s) }% of the five-hour session used${ at ? `, resets ${ at }` : '' }` : `${ name }: no five-hour session is running`,
            },
            {
              label: 'Week', percent: pct(u.week), value: `${ pct(u.week) }%`, tone: tone(pct(u.week)), title: weekTitle || `${ name }: ${ pct(u.week) }% of this week's limit used`,
            },
          ],
        };
      };
      const weekTitle = (label) => this.usageBars.find((b) => b.label === label)?.title || '';
      const node = this.bars.length ? {
        id:         'node',
        name:       'Node',
        mark:       null,
        valueWidth: '52px',
        rows:       this.bars.map((bar) => ({
          label: bar.label === 'MEM' ? 'Mem' : 'Disk', percent: bar.percent, value: this.bytes(bar.used), tone: tone(bar.percent), title: `${ bar.label === 'MEM' ? 'Memory' : 'Disk' }: ${ this.bytes(bar.used) } of ${ this.bytes(bar.total) } used (${ bar.percent }%)`,
        })),
      } : null;

      const claude = this.via === 'aws' ? null : plan('claude', this.claudeName, this.usage?.claude, weekTitle('CLD'));

      return [claude, plan('agy', 'Antigravity', this.usage?.agy, weekTitle('AGY')), node].filter(Boolean);
    },

    /** Every meter in one shape, the plans first: what both layouts draw. */
    meters() {
      return [
        ...this.usageBars.map((bar) => ({
          label:     bar.label,
          percent:   Math.min(100, bar.percent),
          value:     bar.value,
          title:     bar.title,
          ariaLabel: `${ bar.label } weekly usage`,
          ariaText:  bar.title,
        })),
        ...this.bars.map((bar) => ({
          label:     bar.label,
          percent:   bar.percent,
          value:     this.bytes(bar.used),
          title:     `${ bar.label }: ${ this.bytes(bar.used) } of ${ this.bytes(bar.total) } used (${ bar.percent }%)`,
          ariaLabel: `${ bar.label } used`,
          ariaText:  `${ this.bytes(bar.used) } of ${ this.bytes(bar.total) }, ${ bar.percent }%`,
        })),
      ].map((meter) => ({ ...meter, tone: meter.percent > 80 ? 'error' : 'accent' }));
    },
  },

  mounted() {
    // Ten seconds is the floor dev-api reads the node at; it is pushed only when a number has actually moved.
    this.stopStats = watch('/system/stats', (seen) => {
      if (seen?.ok) {
        this.stats = seen;
        keep('dev.systemStats', seen);
      }
    }, { every: 10000 });
    // dev-api asks the plans at most every five minutes whatever this asks, so the minute is only how soon a new
    // number is seen.
    this.stopUsage = watch('/system/usage', (seen) => {
      if (seen?.claude?.week || seen?.agy?.week) {
        const merged = {
          ...(this.usage || {}),
          ...(seen.claude?.week ? { claude: seen.claude } : {}),
          ...(seen.agy?.week ? { agy: seen.agy } : {}),
        };

        this.usage = merged;
        keep('dev.planUsage', merged);
      }
    }, { every: 60000 });
    // The health every page already watches says how new conversations connect; one read in dev-api for every tab.
    this.stopHealth = watch('/system/health', (seen) => {
      const via = seen?.cli?.claude?.connection?.via;

      if (via === 'aws' || via === 'login') {
        this.via = via;
        keep('dev.claudeVia', via);
      }
    }, { every: 30000 });
  },

  beforeUnmount() {
    this.stopStats?.();
    this.stopUsage?.();
    this.stopHealth?.();
  },

  methods: {
    /** Bytes the way the harness wrote them, so the numbers read the same. */
    bytes(n) {
      if (n >= 1e9) {
        return `${ (n / 1e9).toFixed(1) } GB`;
      }
      if (n >= 1e6) {
        return `${ (n / 1e6).toFixed(0) } MB`;
      }

      return `${ (n / 1e3).toFixed(0) } KB`;
    },
  },
};
</script>

<template>
  <!--
    The footer's strip: one group per source, its mark and name, and its two meters stacked (the person, 2026-11-30:
    "maybe stack some"): each plan's five-hour session over its week, and the node's memory over its disk.
  -->
  <Row
    v-if="(groups.length || via === 'aws') && layout === 'footer'"
    gap="6"
    align="center"
    wrap
    data-testid="dev-usage-meters"
  >
    <!-- Claude Platform on AWS: no limit to show, only which connection new conversations use. -->
    <UiLink
      v-if="via === 'aws'"
      :to="cliTo"
      tone="muted"
      data-testid="dev-usage-claude-connection"
    >
      <UiText size="sm">
        {{ claudeName }}
      </UiText>
    </UiLink>
    <Row
      v-for="group in groups"
      :key="group.id"
      gap="3"
      align="center"
      :data-meter-group="group.id"
    >
      <Row
        gap="1"
        align="center"
      >
        <!--
          The footer's tooltips open above it, as the whole strip sits at the window's foot. Claude's mark and its label,
          which names the connection as the stacked layout does, open Agent CLI; a narrow strip cuts the label short.
        -->
        <UiLink
          v-if="group.id === 'claude'"
          :to="cliTo"
          tone="muted"
          :title="group.name"
          :aria-label="group.name"
          data-testid="dev-usage-claude-connection"
        >
          <Row
            gap="1"
            align="center"
          >
            <CliMark
              :mark="group.mark"
              :size="16"
              untitled
            />
            <Box
              max-width="96px"
              min-width="0"
            >
              <UiText
                size="sm"
                truncate
                data-testid="dev-usage-claude-label"
              >
                {{ group.name }}
              </UiText>
            </Box>
          </Row>
        </UiLink>
        <Box
          v-else
          v-clean-tooltip="{ content: group.name, placement: 'top' }"
          role="img"
          :aria-label="group.name"
        >
          <CliMark
            v-if="group.mark"
            :mark="group.mark"
            :size="16"
            untitled
          />
          <UiIcon
            v-else
            name="icon-cluster"
            size="sm"
            tone="muted"
          />
        </Box>
      </Row>
      <Box
        min-width="180px"
        max-width="200px"
        :shrink="false"
      >
        <Stack gap="1">
          <UiProgressBar
            v-for="row in group.rows"
            :key="row.label"
            compact
            :label="row.label"
            :value-text="row.value"
            :value-width="group.valueWidth"
            :value="row.percent"
            :max="100"
            v-clean-tooltip="{ content: row.title, placement: 'top' }"
            :tone="row.tone"
            :aria-label="`${ group.name } ${ row.label }`"
            :aria-valuetext="row.title"
          />
        </Stack>
      </Box>
    </Row>
  </Row>
  <Stack
    v-else-if="meters.length || via === 'aws'"
    gap="2"
    data-testid="dev-usage-meters"
  >
    <UiLink
      v-if="via === 'aws' || usageBars.some((bar) => bar.label === 'CLD')"
      :to="cliTo"
      tone="muted"
      data-testid="dev-usage-claude-connection"
    >
      <UiText size="sm">
        {{ claudeName }}
      </UiText>
    </UiLink>
    <UiProgressBar
      v-for="meter in meters"
      :key="meter.label"
      compact
      :label="meter.label"
      :value-text="meter.value"
      :value="meter.percent"
      :max="100"
      :tone="meter.tone"
      :title="meter.title"
      :aria-label="meter.ariaLabel"
      :aria-valuetext="meter.ariaText"
    />
  </Stack>
</template>
