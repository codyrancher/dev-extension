<script>
// The usage meters: the plans' weekly allowance (CLD, AGY) and the node's memory and disk (MEM, DISK).
//
// They were the foot of the sidebar, and moved here when the sidebar left the desktop (the person, 2026-11-30: the
// workspaces became a page of their own and these needed "a new place ... perhaps in the headers"). One component so
// the footer and the phone's drawer draw the same numbers from the same reads: `layout="footer"` is one row of groups
// along the foot of the page, `layout="stack"` the same groups one under another (each plan's five-hour session over
// its week, the node's memory over its disk).
//
// Both reads are on dev-api's hub (events.ts `watch`), so a second copy of this costs nothing extra: one read in dev-api
// shared by every tab, pushed only when a number moved. Each is seeded from localStorage so the bars never pop in.
//
// The plans are the agent's (design B3, multi-user P2.13): without an agent of one's own they are another person's
// usage, so only the node's memory and disk are drawn, and until GET /me has said, neither plan is.
import { whenAdminKnown } from '../install-gate';
import { watch } from '../events';
import { meNow, readMe, devFetch, DEV_API } from '../api';
import { meRecordAgentOwn } from '../me-record.mjs';
import {
  Box, CliMark, Row, Stack, UiButton, UiIcon, UiLink, UiProgressBar, UiText
} from '../ui';
import { cliMark } from '../agent-clis.mjs';
import { claudeConnectionMeterName, claudeConnectionMeterTitle, claudeConnectionMeterLabel } from '../claude-connection.mjs';
import { SIGNIN_CHAT } from '../agent-signin.mjs';
import { askAgentSignin } from '../agent-signin';
import { DEV_PRODUCT, BLANK_CLUSTER, SETTINGS_ROUTE } from '../config/constants';

/** A value kept in this browser, or null where storage is off or holds nothing usable. */
function kept(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null');
  } catch {
    return null;
  }
}

/**
 * A plan read that says its CLI is not signed in, or its login expired: the read's own words, as /system/health reads
 * them (dev-api/system-health.mjs).
 */
function usageSignedOut(block) {
  return /not signed in|has expired|login has expired/i.test(String(block?.error || ''));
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
    Box, CliMark, Row, Stack, UiButton, UiIcon, UiLink, UiProgressBar, UiText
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
      /**
       * dev-api's GET /me/usage (multi-user phase 3, P3.7): the person's own Claude and agy plan windows, and
       * `staleSince` while their agent is stopped. Kept per person, so one browser never shows another's numbers.
       */
      usage: null,
      /**
       * How new conversations connect, from dev-api's health: `aws` (Claude Platform on AWS, which keeps the spend, so
       * the plan's limit is not shown at all) or `login`.
       */
      via:   kept('dev.claudeVia') === 'aws' ? 'aws' : 'login',
      /**
       * The chat's words for a Claude Code that is not signed in, and its button (agent-signin.mjs); the button's
       * accessible name starts with what it shows: "Sign in: you're not signed in to Claude Code".
       */
      signin: { ...SIGNIN_CHAT, label: `${ SIGNIN_CHAT.action }: ${ SIGNIN_CHAT.line.charAt(0).toLowerCase() }${ SIGNIN_CHAT.line.slice(1) }` },
    };
  },

  computed: {
    /** The person has an agent of their own: the plans' bars are theirs to see (true only once GET /me has said). */
    agentOwn() {
      return meRecordAgentOwn(meNow.record, meNow.known) === true;
    },

    /** New conversations on Claude Platform on AWS, for someone with an agent of their own: no Claude limit to show. */
    onAws() {
      return this.via === 'aws' && this.agentOwn;
    },

    /** What the bottom names Claude by: the AWS line, or the login limit's label (claude-connection.mjs). */
    claudeName() {
      return claudeConnectionMeterName(this.via);
    },

    /** Claude's mark, for the footer's AWS line, which has no limit's group to take it from. */
    claudeMark() {
      return cliMark('claude');
    },

    /** Its tooltip: which connection new conversations use. */
    claudeTitle() {
      return claudeConnectionMeterTitle(this.via);
    },

    /** Its link's accessible name: the name it shows, then the tooltip's words. */
    claudeLabel() {
      return claudeConnectionMeterLabel(this.via);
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

      if (!this.agentOwn) {
        return out;
      }
      const clock = (iso) => {
        const when = iso ? new Date(iso) : null;

        return when && !Number.isNaN(when.getTime()) ? when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
      };
      // How old the numbers are (design review of phase 3, 6.3): never the read's own error, which is not the person's.
      const old = (block) => {
        if (this.usage?.staleSince) {
          return `, as of ${ clock(this.usage.staleSince) }, while your agent is stopped`;
        }

        return block.staleSince ? `, as of ${ clock(block.staleSince) }; newer numbers couldn't be read` : '';
      };
      const at = (iso) => {
        const when = iso ? new Date(iso) : null;

        return when && !Number.isNaN(when.getTime()) ? when.toLocaleString([], {
          weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit'
        }) : '';
      };
      const claude = this.via === 'aws' ? null : this.usage?.claude;

      if (claude?.week && !usageSignedOut(claude)) {
        const week = claude.week;
        const resets = at(week.resetsAt);
        const beside = [
          claude.session && `five-hour session ${ claude.session.percent }%`,
          claude.opus && `Opus week ${ claude.opus.percent }%`,
          claude.sonnet && `Sonnet week ${ claude.sonnet.percent }%`,
        ].filter(Boolean);

        out.push({
          label:   'CLD',
          percent: week.percent,
          value:   `${ week.percent }% wk`,
          title:   `Your Claude plan${ claude.plan ? ` (${ claude.plan })` : '' }: ${ week.percent }% of this week's limit used${ resets ? `, resets ${ resets }` : '' }${ beside.length ? ` · ${ beside.join(' · ') }` : '' }${ old(claude) }`,
        });
      }
      const agy = this.usage?.agy;

      if (agy?.week && !usageSignedOut(agy)) {
        const week = agy.week;
        const resets = at(week.resetsAt);
        const beside = [
          agy.session && `five-hour session ${ agy.session.percent }%`,
          agy.claudeWeek && `Claude/GPT week ${ agy.claudeWeek.percent }%`,
        ].filter(Boolean);

        out.push({
          label:   'AGY',
          percent: week.percent,
          value:   `${ week.percent }% wk`,
          title:   `Your Antigravity plan: ${ week.percent }% of this week's limit used (${ 100 - week.percent }% left)${ resets ? `, resets ${ resets }` : '' }${ beside.length ? ` · ${ beside.join(' · ') }` : '' }${ old(agy) }`,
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
        // Signed out, or never signed in to Claude: Claude's Sign in in the bars' place, with the chat's words as its
        // tooltip (2026-12-20). Antigravity never signed in is absent; one whose login expired says "Signed out"
        // (design review of phase 3, 6.3).
        if (usageSignedOut(u) && (id === 'claude' || /expired/i.test(u.error))) {
          return {
            id, name, mark: cliMark(id), signedOut: true, title: id === 'claude' ? SIGNIN_CHAT.line : `${ name }: you're not signed in`, rows: [],
          };
        }
        if (!u?.week || usageSignedOut(u)) {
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
      const plans = this.agentOwn ? [claude, plan('agy', 'Antigravity', this.usage?.agy, weekTitle('AGY'))] : [];

      return [...plans, node].filter(Boolean);
    },
  },

  mounted() {
    // Ten seconds is the floor dev-api reads the node at; it is pushed only when a number has actually moved. The node is
    // the cluster's, an administrator's to read (decision 17), once the shell has said so: asked before its schemas
    // load, isAdminUser throws, and this hook stopped there (N=45's page rig).
    whenAdminKnown().then((admin) => {
      if (!admin || this.gone) {
        return;
      }
      this.stopStats = watch('/system/stats', (seen) => {
        if (seen?.ok) {
          this.stats = seen;
          keep('dev.systemStats', seen);
        }
      }, { every: 10000 });
    }).catch(() => undefined);
    // dev-api asks the plans at most every five minutes whatever this asks, so the minute is only how soon a new
    // number is seen.
    readMe().then((me) => {
      this.usage ||= me?.owner ? kept(`dev.planUsage.${ me.owner }`) : null;
    }).catch(() => undefined);
    this.stopUsage = watch('/me/usage', (seen) => {
      // GET /me not answered yet (dev-api was down when this mounted): asked again with each read.
      if (!meNow.known) {
        readMe().catch(() => undefined);
      }
      const owner = meNow.record?.owner;

      if (!owner || !seen || typeof seen !== 'object') {
        return;
      }
      // A read that says signed out is kept too: it is what the bar's place says. One that says nothing keeps the last.
      const has = (b) => !!b && (!!b.week || usageSignedOut(b));
      const merged = {
        ...(this.usage || {}),
        ...(has(seen.claude) ? { claude: seen.claude } : {}),
        ...(has(seen.agy) ? { agy: seen.agy } : {}),
        staleSince: String(seen.staleSince || ''),
      };

      this.usage = merged;
      keep(`dev.planUsage.${ owner }`, merged);
    }, { every: 60000, read: () => devFetch(`${ DEV_API }/me/usage`, { timeoutMs: 10_000 }) });
    // How new conversations connect is this Rancher's, in the health an administrator's page already watches (one read
    // in dev-api for every tab). Anyone else's conversations start on their own login, so theirs stays `login`.
    whenAdminKnown().then((admin) => {
      if (!admin || this.gone) {
        return;
      }
      this.stopHealth = watch('/system/health', (seen) => {
        const via = seen?.cli?.claude?.connection?.via;

        if (via === 'aws' || via === 'login') {
          this.via = via;
          keep('dev.claudeVia', via);
        }
      }, { every: 30000 });
    }).catch(() => undefined);
  },

  beforeUnmount() {
    this.gone = true;
    this.stopStats?.();
    this.stopUsage?.();
    this.stopHealth?.();
  },

  methods: {
    /** Claude Code's sign-in sheet, the one the chat's Sign in opens (agent-signin.ts). */
    signIn() {
      askAgentSignin().catch(() => undefined);
    },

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
    v-if="(groups.length || onAws) && layout === 'footer'"
    gap="6"
    align="center"
    wrap
    data-testid="dev-usage-meters"
  >
    <!--
      Claude Platform on AWS: no limit to show, only which connection new conversations use, in the tooltip of Claude's
      mark. The mark alone, as Antigravity's is (the person, 2026-12-20: "We don't need the text label for claude").
    -->
    <UiLink
      v-if="onAws"
      :to="cliTo"
      tone="muted"
      :title="claudeTitle"
      :aria-label="claudeLabel"
      data-testid="dev-usage-claude-connection"
    >
      <CliMark
        :mark="claudeMark"
        :size="16"
        untitled
      />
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
          The footer's tooltips open above it, as the whole strip sits at the window's foot. Claude's mark, whose tooltip
          says which connection new conversations use, opens Agent CLI. The mark alone, as Antigravity's is (the
          person, 2026-12-20: "We don't need the text label for claude"), named by its name and then the tooltip's words.
        -->
        <UiLink
          v-if="group.id === 'claude'"
          :to="cliTo"
          tone="muted"
          :title="claudeTitle"
          :aria-label="claudeLabel"
          data-testid="dev-usage-claude-connection"
        >
          <CliMark
            :mark="group.mark"
            :size="16"
            untitled
          />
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
        <UiButton
          v-if="group.signedOut && group.id === 'claude'"
          variant="link"
          size="small"
          :title="group.title"
          :aria-label="signin.label"
          data-testid="dev-usage-signin"
          @click="signIn"
        >
          {{ signin.action }}
        </UiButton>
        <UiText
          v-else-if="group.signedOut"
          v-clean-tooltip="{ content: group.title, placement: 'top' }"
          size="sm"
          tone="muted"
          :aria-label="group.title"
          data-testid="dev-usage-signed-out"
        >
          Signed out
        </UiText>
        <Stack
          v-else
          gap="1"
        >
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
  <!--
    The phone's drawer (and a desktop column): the same groups as the footer, one under another at the drawer's width,
    so a phone sees each plan's five-hour session too (the person, 2026-12-07: "Mobile needs the 5 hr").
  -->
  <Stack
    v-else-if="groups.length || onAws"
    gap="3"
    data-testid="dev-usage-meters"
  >
    <!--
      Claude Platform on AWS: no limit to show, Claude's mark alone, as on the footer. On the login, the mark beside its
      limit is the link (below). As Antigravity's row is (the person, 2026-12-20: "just like we have for agy").
    -->
    <UiLink
      v-if="onAws"
      :to="cliTo"
      tone="muted"
      :title="claudeTitle"
      :aria-label="claudeLabel"
      data-testid="dev-usage-claude-connection"
    >
      <CliMark
        :mark="claudeMark"
        :size="16"
        untitled
      />
    </UiLink>
    <Row
      v-for="group in groups"
      :key="group.id"
      gap="3"
      align="center"
      :data-meter-group="group.id"
    >
      <!--
        One width for every mark, so the three groups' bars start in one column. Claude's opens Agent CLI, named by its
        name and then its tooltip's words (which connection new conversations use), as on the footer.
      -->
      <Box
        v-if="group.id === 'claude'"
        min-width="16px"
        :shrink="false"
      >
        <UiLink
          :to="cliTo"
          tone="muted"
          :title="claudeTitle"
          :aria-label="claudeLabel"
          data-testid="dev-usage-claude-connection"
        >
          <CliMark
            :mark="group.mark"
            :size="16"
            untitled
          />
        </UiLink>
      </Box>
      <Box
        v-else
        role="img"
        :aria-label="group.name"
        min-width="16px"
        :shrink="false"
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
      <Box fill>
        <UiButton
          v-if="group.signedOut && group.id === 'claude'"
          variant="link"
          size="small"
          :title="group.title"
          :aria-label="signin.label"
          data-testid="dev-usage-signin"
          @click="signIn"
        >
          {{ signin.action }}
        </UiButton>
        <UiText
          v-else-if="group.signedOut"
          size="sm"
          tone="muted"
          :title="group.title"
          data-testid="dev-usage-signed-out"
        >
          Signed out
        </UiText>
        <Stack
          v-else
          gap="1"
        >
          <UiProgressBar
            v-for="row in group.rows"
            :key="row.label"
            compact
            :label="row.label"
            :value-text="row.value"
            :value="row.percent"
            :max="100"
            :title="row.title"
            :tone="row.tone"
            :aria-label="`${ group.name } ${ row.label }`"
            :aria-valuetext="row.title"
          />
        </Stack>
      </Box>
    </Row>
  </Stack>
</template>
