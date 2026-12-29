<script>
// Dependabot: a repository's security advisories to fix, most severe first, and its Dependabot pull
// requests as a merge queue (Review runs the team's checklist; a MERGE verdict with green CI offers
// Approve & merge). Read when shown and every 30 s while it stays open; collapsed, it is read once for
// its count and not again.
import {
  Stack, Section, UiBadge, UiText, UiLink,
} from '../../../ui';
import ConnectGithub from '../ConnectGithub.vue';
import WorkList from '../WorkList.vue';
import WorkRow from '../WorkRow.vue';
import { alertRows, rowActions, checkBadges } from '../../../row-actions.mjs';
import {
  home, homeRepo, dependabotOf, liveDependabot, serviceState,
} from '../../../home/home-data';
import { workspaceRoute } from '../../../home/run-action';
import { allowedMerges } from '../../../merge-ways';
import { agoWords as ago } from '../../../time-format.mjs';

const SEVERITY_TONES = {
  critical: 'error', high: 'error', medium: 'attention', low: 'muted',
};

export default {
  name: 'HomeDependabotWidget',

  components: {
    Stack, Section, UiBadge, UiText, UiLink, ConnectGithub, WorkList, WorkRow,
  },

  props: {
    widget: {
      type:     Object,
      required: true,
    },
  },

  beforeUnmount() {
    this.stop?.();
  },

  computed: {
    config() {
      return this.widget.config;
    },

    repo() {
      return this.config.repo || homeRepo();
    },

    held() {
      return dependabotOf(this.repo);
    },

    alerts() {
      return alertRows(this.held.groups, this.config.minSeverity);
    },

    prs() {
      return this.held.prs.filter((pr) => !pr.merged).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    },

    show() {
      return new Set(this.config.show);
    },

    github() {
      return serviceState('github');
    },

    /** The repository to read, '' while GitHub is not connected. */
    reading() {
      return this.github === 'todo' ? '' : this.repo;
    },
  },

  watch: {
    /** Read again when GitHub is connected, and when the apps land and name the default repository. */
    reading: {
      immediate: true,
      handler(repo) {
        this.stop?.();
        this.stop = repo ? liveDependabot(repo) : null;
      },
    },
  },

  methods: {
    checkBadges,

    review(pr) {
      return home.botReviews[String(pr.number)] || null;
    },

    alertActions(group) {
      return rowActions('advisory', group);
    },

    botActions(pr) {
      return rowActions('bot', pr, { review: this.review(pr), merges: () => allowedMerges(pr.repo || this.repo) });
    },

    severityTone(severity) {
      return SEVERITY_TONES[severity] || 'muted';
    },

    verdict(pr) {
      const review = this.review(pr);

      if (!review) {
        return null;
      }

      return {
        label: review.verdict ? review.verdict.toUpperCase() : (review.state === 'ended' ? 'no verdict' : 'reviewing'),
        tone:  !review.verdict ? 'muted' : (review.verdict === 'merge' ? 'done' : 'error'),
        reason: review.reason || '',
        workspace: review.workspace || '',
      };
    },

    route(name) {
      return workspaceRoute(name);
    },

    ago(when) {
      return ago(when);
    },
  },
};
</script>

<template>
  <Stack gap="4">
    <ConnectGithub
      v-if="(github === 'todo' || github === 'failed') && !held.groups.length && !held.prs.length"
      :github="github"
      why="Dependabot's advisories and pull requests are read from GitHub with your token."
    />
    <template v-else>
      <!-- An error, said as one where it happened (the notifications rules, 2026-11-27). -->
      <UiText
        v-if="held.error"
        size="sm"
        tone="error"
        role="alert"
        data-testid="home-dependabot-error"
      >
        {{ repo }}'s advisories could not be read: {{ held.error }}
      </UiText>
      <Section
        v-if="show.has('alerts')"
        title="Advisories"
        :level="4"
        :count="held.loaded ? alerts.length : null"
      >
        <template #badges>
          <UiLink
            :href="`https://github.com/${ repo }/security/dependabot`"
            external
          >on GitHub</UiLink>
        </template>
        <WorkList
          :rows="alerts"
          :limit="config.rows"
          :loading="!held.loaded"
          label="Advisories"
        >
          <template #default="{ row }">
            <WorkRow
              kind="advisory"
              :row="{ ...row, repo }"
              :actions="alertActions(row)"
              :title="row.title"
              :href="row.url"
            >
              <template #meta>
                <UiBadge
                  :tone="severityTone(row.severity)"
                  size="xs"
                >{{ row.severity }}</UiBadge>
                <UiText
                  size="xs"
                  tone="muted"
                  mono
                >{{ row.ghsaId }}</UiText>
                <UiText
                  size="xs"
                  tone="muted"
                >{{ row.packages.join(', ') }}</UiText>
                <UiText
                  size="xs"
                  tone="muted"
                >{{ row.alerts.length }} in {{ row.manifests.length }} file{{ row.manifests.length === 1 ? '' : 's' }}</UiText>
                <UiText
                  size="xs"
                  :tone="row.patchedVersion ? 'default' : 'muted'"
                >{{ row.patchedVersion ? `fixed in ${ row.patchedVersion }` : 'no patch yet' }}</UiText>
                <UiLink
                  v-for="pr in row.prs"
                  :key="pr.number"
                  :href="pr.url"
                  external
                >#{{ pr.number }}</UiLink>
              </template>
            </WorkRow>
          </template>
          <template #empty>
            <UiText
              size="sm"
              tone="muted"
            >
              No open advisories at {{ config.minSeverity }} or above in {{ repo }}.
            </UiText>
          </template>
        </WorkList>
      </Section>
      <Section
        v-if="show.has('prs')"
        title="Dependabot pull requests"
        :level="4"
        :count="held.loaded ? prs.length : null"
      >
        <WorkList
          :rows="prs"
          :limit="config.rows"
          :loading="!held.loaded"
          label="Dependabot pull requests"
        >
          <template #default="{ row }">
            <WorkRow
              kind="bot"
              :row="row"
              :actions="botActions(row)"
              :title="`#${ row.number } ${ row.packageName || row.title }`"
              :href="row.url"
            >
              <template #meta>
                <UiBadge
                  v-for="badge in checkBadges(row.ci)"
                  :key="badge.label"
                  :tone="badge.tone"
                  size="xs"
                >{{ badge.label }}</UiBadge>
                <UiText
                  v-if="row.fromVersion"
                  size="xs"
                  tone="muted"
                  mono
                >{{ row.fromVersion }} → {{ row.toVersion }}</UiText>
                <UiText
                  size="xs"
                  tone="muted"
                >updated {{ ago(row.updatedAt) }}</UiText>
                <template v-if="verdict(row)">
                  <UiBadge
                    :tone="verdict(row).tone"
                    size="xs"
                  >{{ verdict(row).label }}</UiBadge>
                  <UiText
                    v-if="verdict(row).reason"
                    size="xs"
                    tone="muted"
                  >{{ verdict(row).reason }}</UiText>
                  <UiLink
                    v-if="verdict(row).workspace"
                    :to="route(verdict(row).workspace)"
                  >conversation</UiLink>
                </template>
                <UiText
                  v-else
                  size="xs"
                  tone="muted"
                >not reviewed</UiText>
              </template>
            </WorkRow>
          </template>
          <template #empty>
            <UiText
              size="sm"
              tone="muted"
            >
              No open Dependabot pull requests in {{ repo }}.
            </UiText>
          </template>
        </WorkList>
      </Section>
    </template>
  </Stack>
</template>
