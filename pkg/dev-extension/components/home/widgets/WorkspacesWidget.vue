<script>
// Recent workspaces: the ones you were last in, most recent first, one press away. What Dev opening
// straight into your last workspace used to give, kept on the page that Dev opens on now.
import {
  UiText, UiLink, UiNoticeRow, UiBadge, UiItemCard, UiSplitButton,
} from '../../../ui';
import { emptySentence, workspaceItemName } from '../../../first-run-copy.mjs';
import WorkList from '../WorkList.vue';
import { home } from '../../../home/home-data';
import { workspaceRoute } from '../../../home/run-action';
import { knownStatus, statusLine } from '../../../workspace-status';
import { ago } from '../../../chat-state.mjs';

export default {
  name: 'HomeWorkspacesWidget',

  components: {
    UiText, UiLink, UiNoticeRow, UiBadge, UiItemCard, UiSplitButton, WorkList,
  },

  props: {
    widget: {
      type:     Object,
      required: true,
    },
  },

  computed: {
    config() {
      return this.widget.config;
    },

    /** Most recently opened first (the person's own `seen` marks), then newest. */
    rows() {
      const seen = home.prefs?.seen || {};

      return home.workspaces
        .filter((w) => this.config.includeStopped || w.state !== 'stopped')
        .map((w) => ({
          ...w, key: w.name, openedAt: seen[w.name] || 0, label: workspaceItemName(w),
        }))
        .sort((a, b) => b.openedAt - a.openedAt || String(b.createdAt).localeCompare(String(a.createdAt)));
    },

    loading() {
      return !home.workspacesLoaded;
    },

    /** What a workspace is and what makes one, when there is none (onboarding P4, R10). */
    emptySentence() {
      return emptySentence(this.widget);
    },
  },

  methods: {
    route(name) {
      return workspaceRoute(name);
    },

    stage(name) {
      const status = knownStatus(name);

      return status ? statusLine(status) : '';
    },

    opened(row) {
      return row.openedAt ? `opened ${ ago(new Date(row.openedAt).toISOString()) }` : `made ${ ago(row.createdAt) }`;
    },

  },
};
</script>

<template>
  <WorkList
    :rows="rows"
    :limit="config.rows"
    :loading="loading"
    :label="widget.title"
  >
    <template #default="{ row }">
      <!--
        The same row as every work list (desktop.md §3). A workspace is the place itself, so its title goes
        to its page: there is no decision source over My Work for "a workspace".
      -->
      <UiItemCard tone="working">
        <template #title>
          <UiLink
            :to="route(row.name)"
            :aria-describedby="`workspace-facts-${ row.name }`"
          >
            {{ row.label }}
          </UiLink>
          <!-- At rest only the title and the action (2026-11-27); the facts are the title's description. -->
          <UiText
            :id="`workspace-facts-${ row.name }`"
            sr-only
          >
            {{ [row.title ? row.name : '', config.showStage ? stage(row.name) : '', row.state && row.state !== 'running' ? row.state : '', opened(row)].filter(Boolean).join(' · ') }}
          </UiText>
        </template>
        <template #footer>
          <UiSplitButton
            block
            variant="secondary"
            :options="[{ id: 'open', label: 'Open' }]"
            value="open"
            :label="`Open ${ row.label }`"
            @pick="$router.push(route(row.name))"
          >
            Open
          </UiSplitButton>
        </template>
      </UiItemCard>
    </template>
    <template #empty>
      <!-- Day one (onboarding P4, R10): what a workspace is and what makes one, muted, with nothing to press. -->
      <UiNoticeRow
        as="div"
        tone="muted"
        quiet-message
        :message="emptySentence"
        data-testid="home-workspaces-empty"
      />
    </template>
  </WorkList>
</template>
