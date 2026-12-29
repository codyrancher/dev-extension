<script>
// One row of a My Work list: its title, a line of facts, and one button for the next step with the
// rest behind its caret (row-actions.mjs decides which). The button runs through home/run-action.ts,
// so the setup gate, the confirm before a merge and the error all happen here, beside the row.
import { defineAsyncComponent } from 'vue';
import {
  Row, Stack, UiItemCard, UiText, UiButton,
} from '../../ui';
import ActionButton from '../actions/ActionButton.vue';
import TitleWords from '../TitleWords.vue';
import { workspaceRoute, runAction, runPromptAction } from '../../home/run-action';
import { workspaceEmbeds } from '../../home/open-workspace';
import { actionButton, actionPrompt, placeActionId } from '../../action-registry.mjs';
import { actionsDoc } from '../../actions-store';
import { queueFacts } from '../../stage-facts.mjs';
import { advisoryOf, alertWorkspaceName } from '../../reviews';
import { jiraBase } from '../../jira';
import { requireSetup } from '../../setup-status';
import { home, workspaceOf } from '../../home/home-data';
import { linesNow, room, watchRoom } from '../../room';
import { roomOutcomeWords } from '../../room-words.mjs';
import { pressedLine, waitingWork } from '../../home/work-in-line.mjs';
import RoomAction from '../room/RoomAction.vue';

// A row's title opens what it is about over My Work, as Next up's cards do (nextup-workspace-modal.md §1): its
// workspace when it has one, else a pull request's own view; an issue, a bug or an advisory with neither opens on
// GitHub or in Jira.
const WorkspaceModal = defineAsyncComponent(() => import('../WorkspaceModal.vue'));

/** What each kind of row is as a Next up item, for its hidden facts and the modal's name. */
const TASK_OF = {
  review: 'review-asked', mine: 'reviewing-open', issue: 'issue-not-started', jira: 'jira-bug', advisory: 'dependabot', bot: 'dependabot',
};

export default {
  name: 'HomeWorkRow',

  components: {
    Row, Stack, UiItemCard, UiText, UiButton, ActionButton, RoomAction, TitleWords, WorkspaceModal,
  },

  props: {
    /** The row's kind for row-actions and run-action: review, mine, issue, advisory, bot, jira. */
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
    /** Passed to run-action: the row's workspace, its Jira queue. */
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
      busy: false, failed: null, doneNow: false, said: '', open: false, room,
      /** What this row's own press put in line, `{ line, at }` (home/work-in-line.mjs). */
      held: null,
    };
  },

  mounted() {
    this.stopRoom = watchRoom();
  },

  beforeUnmount() {
    this.stopRoom?.();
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
      return ['review', 'mine', 'bot'].includes(this.kind) && this.item.number && this.item.repo ? { repo: this.item.repo, number: this.item.number } : null;
    },

    /** The workspace this row's work is in, by its name: a bug's and an advisory's are not in the row's context. */
    workspaceName() {
      const r = this.row || {};

      if (this.context?.workspace) {
        return this.context.workspace;
      }
      if (this.kind === 'jira') {
        return workspaceOf({ bug: String(r.key || '').toUpperCase() });
      }

      return this.kind === 'bot' ? workspaceOf({ pr: r.number }, r.repo) : (this.kind === 'advisory' ? alertWorkspaceName(r) : '');
    },

    /** What this row's own press put in line, as it is now, or null. */
    pressed() {
      return pressedLine(this.held, this.room.state === 'read' ? this.room.capacity : null);
    },

    /** What this row's work waits in line as (room.ts), or null: the row says its place. With no reading, only its own press is known. */
    line() {
      const waiting = waitingWork(linesNow());
      const name = this.workspaceName;

      return this.pressed || (name && (waiting.get(name) || waiting.get(`lte-${ name }`))) || null;
    },

    /** Whether the button is the line's rather than another start. A pull request of the person's own can still be merged. */
    lineButton() {
      return !!this.line && (this.kind !== 'mine' || !!this.pressed);
    },

    /** Its place, as a card's outcome row says it. */
    lineWords() {
      return this.line ? roomOutcomeWords(this.line) : '';
    },

    /** Why the buttons cannot be pressed yet: Dev is still installing or upgrading on this cluster. */
    blocked() {
      return home.setup?.checked && home.setup.canAct === false ? 'Waiting for Workbench to finish installing' : '';
    },

    /** The placeholders' values for this row (action-registry.mjs), by name. */
    rowVars() {
      const r = this.row || {};
      const repo = r.repo || 'rancher/dashboard';
      const n = Number(r.number) || 0;
      const vars = { repo, title: this.shownTitle, workspace: this.context?.workspace || '' };

      if (['review', 'mine', 'bot'].includes(this.kind) && n) {
        Object.assign(vars, {
          pr: `#${ n }`, prNumber: String(n), prUrl: r.url || `https://github.com/${ repo }/pull/${ n }`, subject: `${ repo } PR #${ n }`, context: `$CLAUDE_HARNESS_API/my-work/pr/${ n }`, contextClause: ` - its context: $CLAUDE_HARNESS_API/my-work/pr/${ n }.`, failures: `(read them from $CLAUDE_HARNESS_API/my-work/pr/${ n }/ci)`,
        });
        if (this.kind === 'bot') {
          vars.bump = `$CLAUDE_HARNESS_API/my-work/dependabot/pr/${ n }/review-context`;
        }
      } else if (this.kind === 'issue' && n) {
        Object.assign(vars, {
          issue: `#${ n }`, issueNumber: String(n), issueUrl: r.url || `https://github.com/${ repo }/issues/${ n }`, subject: `${ repo } issue #${ n }`,
        });
      } else if (this.kind === 'jira' && r.key) {
        Object.assign(vars, {
          bug: r.key, bugUrl: r.url || `${ jiraBase() }/browse/${ r.key }`, bugContext: `$CLAUDE_HARNESS_API/my-work/jira/${ r.key }`, subject: r.key,
        });
      } else if (this.kind === 'advisory') {
        Object.assign(vars, { advisory: advisoryOf(r), subject: r.title || r.slug || '' });
      }

      return vars;
    },

    /** The row's action button (action-registry.mjs): its own presses (row-actions.mjs) and every action of its list. */
    button() {
      const r = this.row || {};
      const own = { mine: true, review: false, bot: false }[this.kind];
      const offered = [this.actions.primary, ...this.actions.menu].map((one) => ({ id: placeActionId(one.id), host: one.id, label: one.label, description: one.description })).filter((one) => one.id);

      return actionButton(`row-${ this.kind }`, {
        vars: this.rowVars, facts: { ...(['review', 'mine', 'bot'].includes(this.kind) ? queueFacts(r) : {}), ...(own === undefined ? {} : { own }) }, offered, face: placeActionId(this.actions.primary.id), doc: actionsDoc(),
      });
    },

    /**
     * The caret's rows that are not actions: the facts the card no longer draws (cards-grid.md §4), which pressing
     * does nothing, and any press of the row's that the table does not know, so nothing it offered is lost.
     */
    extraRows() {
      const unknown = [this.actions.primary, ...this.actions.menu].filter((one) => !placeActionId(one.id)).map((one) => ({ id: `own:${ one.id }`, label: one.label, icon: one.icon }));

      return [...(this.factsLine ? [{ id: '__facts', label: this.factsLine, icon: 'icon-info' }] : []), ...unknown];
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
      return this.busy ? 'Working…' : (this.button.face?.label || 'Edit actions…');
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

    /** A press of the button: the row's own as it always ran, or a prompt or script started in its workspace. */
    run(id) {
      const item = this.button.items.find((one) => one.id === id);

      if (item?.own) {
        return this.pick(item.host);
      }
      const sent = item ? actionPrompt(id, this.rowVars, actionsDoc()) : null;

      return sent ? this.pick('', sent) : undefined;
    },

    /** One of the caret's rows that is not an action: the facts (nothing), or a press the table does not know. */
    extra(id) {
      if (String(id).startsWith('own:')) {
        this.pick(String(id).slice(4));
      }
    },

    async pick(id, sent = null) {
      if (this.busy || this.blocked || (!id && !sent)) {
        return;
      }
      this.busy = true;
      this.failed = null;
      try {
        // The action picked carries where it lands: a dialog on the workspace page, or a link of its own.
        const picked = [this.actions.primary, ...this.actions.menu].find((one) => one.id === id) || {};
        const ctx = {
          router: this.$router, ...this.context, view: picked.view, href: picked.href, vars: this.rowVars,
        };
        const result = sent ? await runPromptAction(this.kind, this.row, ctx, sent) : await runAction(this.kind, id, this.row, ctx);

        if (!result.ok && !result.cancelled) {
          this.failed = result;
        }
        if (result.ok && result.line) {
          // It waits: the row says its place and its button is the line's, for as long as that is so.
          this.held = { line: result.line, at: Date.now() };
          this.said = '';
          home.notice = null;
          this.$emit('done', id || 'prompt');
        } else if (result.ok) {
          // The result on the button that did it, and what it did in a line under it (the notifications
          // rules, 2026-11-27): no toast. run-action's announcement is taken here, where it happened.
          this.said = home.notice?.text || '';
          home.notice = null;
          this.doneNow = true;
          clearTimeout(this.doneTimer);
          this.doneTimer = setTimeout(() => {
            this.doneNow = false;
          }, 2000);
          this.$emit('done', id || 'prompt');
        }
      } finally {
        this.busy = false;
      }
    },

    async fixCredential() {
      const service = this.failed?.credential || 'github';

      if (await requireSetup([service], service === 'jira' ? 'Jira refused the token this needs.' : 'GitHub refused the token this needs.')) {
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
        <TitleWords :text="shownTitle" />
      </UiButton>
      <UiText
        :id="factsId"
        sr-only
      >
        <template v-if="row && row.number">#{{ row.number }}. </template>
        <template v-if="state && !line">{{ state }}. </template>
        <slot name="meta" />
      </UiText>
    </template>
    <template
      v-if="failed || said || line || $slots.detail"
      #detail
    >
      <Stack gap="2">
        <UiText
          v-if="line"
          size="sm"
          tone="waiting"
          role="status"
          data-testid="home-row-line"
        >
          {{ lineWords }}
        </UiText>
        <UiText
          v-if="said && !failed && !line"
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
      <RoomAction
        v-if="lineButton"
        :line="line"
        @failed="failed = { ok: false, error: $event }"
      />
      <ActionButton
        v-else
        :button="button"
        :vars="rowVars"
        :extra="extraRows"
        block
        variant="secondary"
        :label="`${ button.face ? button.face.label : 'Edit actions…' }: ${ shownTitle }`"
        :busy="busy"
        :done="doneNow"
        done-label="Done"
        :disabled="!!blocked"
        :title="blocked || undefined"
        :testid="`home-row-${ kind }`"
        :sheet-title="shownTitle"
        @run="run"
        @extra="extra"
      >
        {{ label }}
      </ActionButton>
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
