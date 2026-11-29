<script>
// One row of a My Work list: its title, a line of facts, and one button for the next step with the
// rest behind its caret (row-actions.mjs decides which). The button runs through home/run-action.ts,
// so the setup gate, the confirm before a merge and the error all happen here, beside the row.
import { defineAsyncComponent } from 'vue';
import {
  Row, Stack, UiItemCard, UiText, UiSplitButton, UiButton,
} from '../../ui';
import { workspaceRoute } from '../../home/run-action';
import { workspaceEmbeds } from '../../home/open-workspace';
import { runAction } from '../../home/run-action';
import { connect } from '../../home/setup-gate';
import { home } from '../../home/home-data';

// A row's title opens what it is about over My Work, as Next up's cards do (nextup-workspace-modal.md §1): its
// workspace when it has one, else a pull request's own view; an issue, a bug or an advisory with neither opens on
// GitHub or in Jira.
const WorkspaceModal = defineAsyncComponent(() => import('../WorkspaceModal.vue'));

/** What each kind of row is as a Next up item, for its hidden facts and the modal's name. */
const TASK_OF = {
  review: 'review-asked', mine: 'reviewing-open', issue: 'issue-not-started', jira: 'jira-bug', advisory: 'dependabot', bot: 'dependabot', next: 'reviewing-open',
};

export default {
  name: 'HomeWorkRow',

  components: {
    Row, Stack, UiItemCard, UiText, UiSplitButton, UiButton, WorkspaceModal,
  },

  props: {
    /** The row's kind for row-actions and run-action: review, mine, issue, advisory, bot, jira, next. */
    kind: {
      type:     String,
      required: true,
    },
    row: {
      type:     Object,
      required: true,
    },
    /** `{ primary, menu }` from row-actions.mjs. */
    actions: {
      type:     Object,
      required: true,
    },
    title: {
      type:    String,
      default: '',
    },
    /** Where the title goes: the workspace when there is one (a route), else GitHub (a URL). */
    to: {
      type:    [String, Object],
      default: null,
    },
    href: {
      type:    String,
      default: '',
    },
    /** Passed to run-action: the row's workspace, its Jira queue, a Next up item's advisory. */
    context: {
      type:    Object,
      default: () => ({}),
    },
    /** The row's state line (a stage, "CI failing"), when it has one; the facts follow it. */
    state: {
      type:    String,
      default: '',
    },
    tone: {
      type:    String,
      default: 'attention',
    },
  },

  emits: ['done'],

  data() {
    return {
      busy: false, failed: null, doneNow: false, said: '', open: false,
    };
  },

  computed: {
    /** The title without its number: the number leads the facts line instead (desktop.md W2). */
    shownTitle() {
      return this.row?.number ? String(this.title || '').replace(new RegExp(`^#${ this.row.number }\\s+`), '') : this.title;
    },

    /** This row as a Next up item. */
    item() {
      const r = this.row || {};
      const kind = this.kind;
      const task = TASK_OF[kind] || 'reviewing-open';

      return {
        key:       r.key || `${ kind }:${ r.number || r.slug || r.id }`,
        subject:   r.key || `${ kind }:${ r.number || r.slug || r.id }`,
        task,
        title:     this.shownTitle,
        needs:     this.$props.state || this.actions?.primary?.label || '',
        repo:      r.repo || '',
        number:    Number(r.number) || 0,
        url:       r.url || this.href || '',
        workspace: this.context?.workspace || '',
        origin:    kind === 'jira' ? 'bug' : (kind === 'issue' ? 'issue' : 'pr'),
        where:     r.repo || '',
        data:      {
          pr: ['review', 'mine', 'bot'].includes(kind) ? r : null, issue: kind === 'issue' ? r : null, bug: kind === 'jira' ? r : null, cat: this.context?.cat || null, group: kind === 'advisory' ? r : null, kind: kind === 'advisory' ? 'advisory' : '',
        },
      };
    },

    /** The id of the title's hidden description: unique per row on the page. */
    factsId() {
      return `work-row-facts-${ this.kind }-${ String(this.item.key).replace(/[^\w-]/g, '-') }`;
    },

    /** A pull request this row is about, for its PR view when it has no workspace. */
    prOfRow() {
      return ['review', 'mine', 'bot', 'next'].includes(this.kind) && this.item.number && this.item.repo ? { repo: this.item.repo, number: this.item.number } : null;
    },

    /** Why the buttons cannot be pressed yet: Dev is still installing or upgrading on this cluster. */
    blocked() {
      return home.setup?.checked && home.setup.canAct === false ? 'Waiting for Dev to finish installing' : '';
    },

    options() {
      const [primary, ...menu] = [this.actions.primary, ...this.actions.menu].map((one) => ({ id: one.id, label: one.label, icon: one.icon }));

      // The caret's first line is the facts the card no longer draws (cards-grid.md §4); pressing it does nothing.
      return [primary, ...(this.factsLine ? [{ id: '__facts', label: this.factsLine, icon: 'icon-info' }] : []), ...menu];
    },

    /** `#n · owner/repo (when not the default) · state`, plain. */
    factsLine() {
      const r = this.row || {};

      // `this.$props.state`, never `this.state`: Rancher's shell gives every component a `state` of its own (its fetch
      // mixin's `{ pending, error, timestamp }`), which wins over a prop of that name in script, and the menu read
      // "#19204 · [object Object]".
      return [r.number ? `#${ r.number }` : (r.key || ''), r.repo && r.repo !== 'rancher/dashboard' ? r.repo : '', this.$props.state].filter((part) => typeof part === 'string' && part).join(' · ');
    },

    label() {
      return this.busy ? 'Working…' : this.actions.primary.label;
    },
  },

  methods: {
    /** The title: the workspace over My Work, else the pull request's view, else the item on GitHub or in Jira. */
    async openRow() {
      const ws = this.context?.workspace;

      if (ws) {
        if (await workspaceEmbeds()) {
          this.open = true;
        } else {
          this.$router.push(workspaceRoute(ws));
        }
      } else if (this.prOfRow) {
        this.open = true;
      } else if (this.item.url) {
        window.open(this.item.url, '_blank', 'noopener');
      }
    },

    async pick(id) {
      if (this.busy || this.blocked || id === '__facts') {
        return;
      }
      this.busy = true;
      this.failed = null;
      try {
        // The action picked carries where it lands: a dialog on the workspace page, or a link of its own.
        const picked = [this.actions.primary, ...this.actions.menu].find((one) => one.id === id) || {};
        const result = await runAction(this.kind, id, this.row, {
          router: this.$router, ...this.context, view: picked.view, href: picked.href,
        });

        if (!result.ok && !result.cancelled) {
          this.failed = result;
        }
        if (result.ok) {
          // The result on the button that did it, and what it did in a line under it (the notifications
          // rules, 2026-11-27): no toast. run-action's announcement is taken here, where it happened.
          this.said = home.notice?.text || '';
          home.notice = null;
          this.doneNow = true;
          clearTimeout(this.doneTimer);
          this.doneTimer = setTimeout(() => {
            this.doneNow = false;
          }, 2000);
          this.$emit('done', id);
        }
      } finally {
        this.busy = false;
      }
    },

    async fixCredential() {
      const service = this.failed?.credential || 'github';

      if (await connect(service, service === 'jira' ? 'Jira refused the token this needs.' : 'GitHub refused the token this needs.')) {
        this.failed = null;
      }
    },
  },
};
</script>

<template>
  <!--
    One card for every work list (the person, 2026-11-27): at rest only the title and the action. The facts
    (number, state, the widget's meta) are not drawn; they are the title's description for a screen reader.
  -->
  <UiItemCard
    :tone="tone"
    :data-home-row="kind"
  >
    <template #title>
      <UiButton
        variant="link"
        :title="title"
        :aria-describedby="factsId"
        :data-testid="`home-row-${ kind }-title`"
        @click="openRow"
      >
        {{ shownTitle }}
      </UiButton>
      <UiText
        :id="factsId"
        sr-only
      >
        <template v-if="row && row.number">#{{ row.number }}. </template>
        <template v-if="state">{{ state }}. </template>
        <slot name="meta" />
      </UiText>
    </template>
    <template
      v-if="failed || said || $slots.detail"
      #detail
    >
      <Stack gap="2">
        <UiText
          v-if="said && !failed"
          size="sm"
          tone="muted"
          role="status"
          data-testid="home-row-said"
        >
          {{ said }}
        </UiText>
        <!-- An error where the work was, kept until a retry or Dismiss (the notifications rules). -->
        <Stack
          v-if="failed"
          gap="1"
          data-testid="home-row-error"
        >
          <UiText
            size="sm"
            tone="error"
            role="alert"
          >
            {{ failed.error }}
          </UiText>
          <Row
            gap="3"
            align="center"
            wrap
          >
            <UiButton
              v-if="failed.credential"
              variant="secondary"
              size="small"
              @click="fixCredential"
            >
              {{ failed.credential === 'jira' ? 'Connect Jira' : 'Connect GitHub' }}
            </UiButton>
            <UiButton
              variant="tertiary"
              size="small"
              @click="failed = null"
            >
              Dismiss
            </UiButton>
          </Row>
        </Stack>
        <slot name="detail" />
      </Stack>
    </template>
    <template #footer>
      <UiSplitButton
        block
        variant="secondary"
        :options="options"
        :label="`${ actions.primary.label }: ${ shownTitle }`"
        :busy="busy"
        :done="doneNow"
        done-label="Done"
        :disabled="!!blocked"
        :title="blocked || undefined"
        :testid="`home-row-${ kind }`"
        @pick="pick"
      >
        {{ label }}
      </UiSplitButton>
      <WorkspaceModal
        v-if="open"
        :name="context.workspace || ''"
        :pr="context.workspace ? null : prOfRow"
        :title="shownTitle"
        :url="item.url"
        @close="open = false"
      />
    </template>
  </UiItemCard>
</template>
