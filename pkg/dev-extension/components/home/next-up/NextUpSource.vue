<script>
// A Next up task's decision source over My Work (decision-sources.md, the PM's A15, criteria 115-125): everything
// needed to make that one decision and nothing more, and the decision itself in a sticky footer labeled exactly as
// the card's button. A sheet of 560, 720 or 900 by what the decision reads (next-up-sheets.mjs SHEETS), the whole
// screen on a phone, and the browser's back closes it without leaving My Work.
//
// The header is the subject and ⋯ and ×, nothing else: the workspace page and GitHub are in ⋯. The body is a
// small view of what the decision reads (the views beside this file), each drawn from reads of its own; the PR
// view itself is hosted only for findings, which has its own footer. Opening reads and writes nothing: every
// runner here is handed the press that asked (pressNow), and a write to GitHub confirms naming its subject.
import { defineAsyncComponent } from 'vue';
import {
  Box, Row, Spacer, Stack, UiButton, UiModal, UiSplitButton, UiText,
} from '../../../ui';
import { paneCommand } from '../../../conversations';
import {
  decideNextUp, startNextUp, markNextUp, fixStuckNextUp,
} from '../../../home/next-up-run';
import { pressNow } from '../../../home/next-up-presses';
import { nextUpData } from '../../../home/next-up-data';
import { nextUpRowActions, prepLineOf } from '../../../next-up.mjs';
import {
  sheetOf, sheetFooter, subjectOf, latestConversation, SHEET_WIDTH_PROP,
} from './next-up-sheets.mjs';

const InlineChat = defineAsyncComponent(() => import('../../focus/InlineChat.vue'));
const WorkspacePr = defineAsyncComponent(() => import('../../WorkspacePr.vue'));
const AgentPrompt = defineAsyncComponent(() => import('./AgentPrompt.vue'));
const ScreenView = defineAsyncComponent(() => import('./ScreenView.vue'));
const PrSince = defineAsyncComponent(() => import('./PrSince.vue'));
const PrBrief = defineAsyncComponent(() => import('./PrBrief.vue'));
const PrThreads = defineAsyncComponent(() => import('./PrThreads.vue'));
const PrDrafts = defineAsyncComponent(() => import('./PrDrafts.vue'));
const PrChecks = defineAsyncComponent(() => import('./PrChecks.vue'));
const ReviewerPicker = defineAsyncComponent(() => import('./ReviewerPicker.vue'));
const WorkChange = defineAsyncComponent(() => import('./WorkChange.vue'));
const IssueView = defineAsyncComponent(() => import('./IssueView.vue'));
const JiraBugView = defineAsyncComponent(() => import('./JiraBugView.vue'));
const PoolView = defineAsyncComponent(() => import('./PoolView.vue'));

/** Where an agent's prompt and box are, in InlineChat's own markup. */
const TARGETS = {
  option:   '[data-testid="chat-dialog-option"], [data-testid="chat-dialog"] button',
  composer: '[data-testid="chat-bar-input"] textarea, textarea',
};

/** What can hold the keyboard, for a focus target that is a wrapper around its control. */
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), a[href], [tabindex]';

/** The starts whose conversation the sheet goes on to show, rather than closing. */
const SHOW_STARTED = ['address-feedback', 'review-again', 'create-pr', 'resolve-conflicts', 'describe'];

let opened = 0;

export default {
  name: 'NextUpSource',

  components: {
    Box, Row, Spacer, Stack, UiButton, UiModal, UiSplitButton, UiText, InlineChat, WorkspacePr, AgentPrompt, ScreenView, PrSince, PrBrief, PrThreads, PrDrafts, PrChecks, ReviewerPicker, WorkChange, IssueView, JiraBugView, PoolView,
  },

  props: {
    /** The Next up item (next-up.mjs). */
    item: {
      type:     Object,
      required: true,
    },
    /** What to show: `{ view, focus }` (next-up.mjs DECISION_SOURCES / sourceOf). */
    source: {
      type:     Object,
      required: true,
    },
    /** The item's workspace's registrar row, when it has one. */
    workspaceRow: {
      type:    Object,
      default: null,
    },
    /** That workspace's status, for a stopped agent's stage line. */
    status: {
      type:    Object,
      default: null,
    },
    /** The card's primary (nextUpRowActions, or the widget's "Open it"): the footer is labeled as it. */
    primary: {
      type:    Object,
      default: null,
    },
  },

  emits: ['close', 'done', 'started', 'leave'],

  data() {
    return {
      token:   `next-up-${ Date.now() }-${ ++opened }`,
      busy:    '',
      error:   '',
      popped:  false,
      /** ⋯'s Full conversation (an agent) or Comments and attachments (a bug). */
      more:    false,
      /** The drafts as the drafts view has them now: the footer's count follows each mark. */
      drafts:  null,
      /** What stops a merge, as the merge view read it. */
      block:   null,
      /** A conversation a start from here began, which the sheet shows in place of its view. */
      started: '',
      /** A stuck agent's screen as last read: the fix for what is on it (next-up-views.mjs stuckFix). */
      screen:  '',
    };
  },

  computed: {
    sheet() {
      return sheetOf(this.item, this.source);
    },

    body() {
      return this.started ? 'conversation' : this.sheet.body;
    },

    width() {
      return SHEET_WIDTH_PROP[this.started ? 'M' : this.sheet.size] || 'md';
    },

    title() {
      return subjectOf(this.item);
    },

    /** The item with what the sheet learned since it opened (the drafts' marks), for the footer and its runner. */
    live() {
      return this.drafts ? { ...this.item, data: { ...this.item.data, drafts: this.drafts } } : this.item;
    },

    /** The card's primary, or what it becomes as the sheet changes the item (marking every draft). */
    cardPrimary() {
      if (this.drafts || !this.primary) {
        return nextUpRowActions(this.live).primary;
      }

      return this.primary;
    },

    footer() {
      if (this.started) {
        return null;
      }
      const footer = sheetFooter(this.live, this.cardPrimary, this.sheet, { screen: this.screen });

      // A merge something stops says what (decision-sources.md §2.13), and takes the person there.
      if (footer && this.block && this.item.task === 'merge') {
        return { ...footer, label: this.block.label, run: 'blocked', more: [] };
      }

      return footer;
    },

    split() {
      return this.footer?.more?.length ? [{ id: 'main', label: this.footer.label }, ...this.footer.more] : [];
    },

    isFindings() {
      return this.body === 'findings';
    },

    /** ⋯: what the sheet leaves out but the person may want, then the ways out. */
    menu() {
      const agent = this.body === 'agent';
      const findings = this.isFindings ? [
        { id: 'panel:details', label: 'Pull request details' },
        { id: 'panel:description', label: 'Description' },
        { id: 'panel:agent', label: 'Show the agent' },
      ] : [];

      return [
        ...(agent ? [{ id: 'more', label: this.more ? 'Only the last message' : 'Full conversation' }] : []),
        ...(this.body === 'jira' ? [{ id: 'more', label: this.more ? 'Hide comments and attachments' : 'Comments and attachments' }] : []),
        ...findings,
        ...(this.item.workspace ? [{ id: 'leave', label: 'Go to the workspace page' }] : []),
        ...(this.item.url ? [{
          id: 'url', label: this.item.origin === 'bug' ? 'Open in Jira ↗' : 'Open on GitHub ↗', href: this.item.url, external: true,
        }] : []),
      ];
    },

    repo() {
      return this.item.repo || this.item.where || '';
    },

    number() {
      return Number(this.item.number) || 0;
    },

    pr() {
      return this.item.data?.pr || null;
    },

    conversation() {
      return this.started || this.item.conversation || '';
    },

    command() {
      return this.item.workspace && this.conversation ? paneCommand(this.item.workspace, this.conversation) : null;
    },

    /** An errored agent's cause in words, as its card says it. */
    cause() {
      return this.item.task === 'agent-stuck' ? (prepLineOf(this.item)?.text || '') : '';
    },

    bot() {
      const data = this.item.data || {};
      const pr = data.pr || {};
      const verdict = data.review?.verdict ? `The review says ${ String(data.review.verdict).toLowerCase() }${ data.review.reason ? `: ${ data.review.reason }` : '.' }` : (this.item.needs || '');
      const facts = [
        data.kind === 'advisory' ? this.item.why : '',
        pr.number ? `CI ${ data.green ? 'green' : 'not green' }` : '',
        pr.fromVersion ? `${ pr.packageName || '' } ${ pr.fromVersion } → ${ pr.toVersion }`.trim() : '',
      ].filter(Boolean).join(' · ');

      return { verdict, facts };
    },
  },

  mounted() {
    // One history entry, the same URL: the browser's back (a phone's back gesture) closes this and stays.
    try {
      window.history.pushState({ ...(window.history.state || {}), nextUpSource: this.token }, '');
    } catch (e) {}
    window.addEventListener('popstate', this.onPop);
    this.land();
  },

  beforeUnmount() {
    window.removeEventListener('popstate', this.onPop);
    clearTimeout(this.landTimer);
    // Closed any other way than back: take the entry away again, so no entries pile up.
    if (!this.popped && window.history.state?.nextUpSource === this.token) {
      window.history.back();
    }
  },

  methods: {
    onPop() {
      if (window.history.state?.nextUpSource !== this.token) {
        this.popped = true;
        this.$emit('close', 'back');
      }
    },

    bodyEl() {
      return this.$refs.body?.$el || this.$refs.body || null;
    },

    primaryEl() {
      const el = this.$refs.decide?.$el || this.$refs.decide;

      return el?.matches?.('button') ? el : el?.querySelector?.('button');
    },

    /** Put the keyboard on an element, or on the first control inside it when it is only a wrapper. */
    focusOn(el) {
      const target = el?.matches?.(FOCUSABLE) ? el : (el?.querySelector?.(FOCUSABLE) || el);

      // A target taller than a screenful (the draft's description) already starts in view; scrolling to it
      // would only push what sits above it, its tabs, out of sight.
      if ((target?.getBoundingClientRect?.().height || 0) < 320) {
        target?.scrollIntoView?.({ block: 'nearest' });
      }
      target?.focus?.({ preventScroll: true });

      return !!target;
    },

    /**
     * Focus on open (criterion 120): the decision's first control, as SHEETS names it. The views read before
     * they draw it, so this looks again for a few seconds, then settles on the footer's primary.
     */
    land(tries = 0) {
      const how = this.started ? 'composer' : this.sheet.focus;

      if (how === 'self') {
        return;
      }
      this.landTimer = setTimeout(() => {
        const body = this.bodyEl();
        let target = null;

        if (how === 'primary') {
          target = this.primaryEl();
        } else if (how === 'option') {
          target = body?.querySelector?.(TARGETS.option) || (tries > 8 ? body?.querySelector?.(TARGETS.composer) : null);
        } else if (how === 'composer') {
          target = body?.querySelector?.(TARGETS.composer);
        } else {
          target = body?.querySelector?.('[data-next-up-focus]');
        }
        // A view that has read and drawn no target (no thread left, say) gives the keyboard to the footer.
        const loaded = tries > 6 && !body?.querySelector?.('.ui-skeleton');

        if (target) {
          this.focusOn(target);
        } else if (tries < 30 && !(loaded && ['body', 'primary'].includes(how))) {
          this.land(tries + 1);
        } else {
          this.focusOn(this.primaryEl());
        }
      }, 150);
    },

    /** The footer's primary: the same runner the card's button runs, on this press. */
    async run(choice = 'main') {
      const press = pressNow();
      const f = this.footer;

      if (!f || this.busy) {
        return;
      }
      if (f.run === 'decide') {
        let id = f.id;
        let how = { ...(f.how || {}) };

        if (choice === 'send-rerequest') {
          how = { ...how, rerequest: true };
        } else if (choice === 'rerequest-only') {
          id = 'rerequest';
          how = {};
        }
        await this.decide(id, how, press, 'primary');
      } else if (f.run === 'start') {
        await this.begin(f.id, press);
      } else if (f.run === 'done') {
        await this.mark(press);
      } else if (f.run === 'jump') {
        this.jump(f.to);
      } else if (f.run === 'fix') {
        await this.fix(f.id, press);
      } else if (f.run === 'blocked') {
        // What stops it is resolved on GitHub (a thread, a conflict); the PR opens there.
        this.openUrl();
      } else {
        await this.step(f.id);
      }
    },

    async runSecondary() {
      const s = this.footer?.secondary;
      const press = pressNow();

      if (!s || this.busy) {
        return;
      }
      if (s.run === 'decide') {
        await this.decide(s.id, s.how || {}, press, 'secondary');
      } else if (s.run === 'ask') {
        this.ask();
      } else {
        this.jump(s.to);
      }
    },

    /** An agent's answer is made in its prompt: the keyboard goes to the first option, or the box. */
    jump(to) {
      const body = this.bodyEl();
      const target = (to === 'option' && body?.querySelector?.(TARGETS.option)) || body?.querySelector?.(TARGETS.composer);

      this.focusOn(target);
    },

    openUrl() {
      if (this.item.url) {
        window.open(this.item.url, '_blank', 'noopener');
      }
    },

    /**
     * A stuck agent's fix, on this press (decision-sources.md §2.3), by the card's own runner: a sign-in keeps
     * the sheet open so the agent can be restarted from it, a restart closes it, and a workspace's terminal
     * is its page, gone to once this sheet's history entry is.
     */
    async fix(id, press) {
      this.busy = 'primary';
      this.error = '';
      const done = await fixStuckNextUp(id, this.item, press);

      this.busy = '';
      if (done.navigate) {
        const router = this.$router;

        this.$emit('close', 'button');
        setTimeout(() => router.push(done.navigate), 60);
      } else if (!done.ok) {
        this.error = done.cancelled ? '' : (done.error || 'That did not work.');
      } else if (id === 'restart') {
        this.$emit('done', { message: done.message });
      }
    },

    /** The draft's Ask for changes: its workspace's conversation, with the keyboard in the box. */
    ask() {
      const id = latestConversation(nextUpData.conversations, this.item.workspace);

      if (!id) {
        this.error = `There is no conversation in ${ this.item.workspace || 'its workspace' } to ask in.`;

        return;
      }
      this.started = id;
      this.$nextTick(() => this.land());
    },

    /** A primary that opened this sheet: the view's own step toward the decision (next-up-sheets.mjs VIEW_STEP). */
    async step(id) {
      const view = this.$refs.view;

      if (id === 'github') {
        this.openUrl();
      } else if (id === 'mark-all') {
        this.busy = 'primary';
        await view?.markAll?.();
        this.busy = '';
        this.$nextTick(() => this.focusOn(this.primaryEl()));
      } else if (id === 'request') {
        await view?.request?.();
      } else {
        this.land();
      }
    },

    async decide(id, how, press, which) {
      this.busy = which;
      this.error = '';
      const done = await decideNextUp(id, this.live, press, how);

      this.busy = '';
      if (done.ok) {
        this.$emit('done', { message: done.message });
      } else if (!done.cancelled) {
        this.error = done.error || 'That did not work.';
      }
    },

    /** A start from the footer. The starts that go on in a conversation stay open on it. */
    async begin(id, press) {
      this.busy = 'primary';
      this.error = '';
      const done = await startNextUp(id, this.item, press);

      this.busy = '';
      if (!done.ok) {
        this.error = done.cancelled ? '' : (done.error || 'That did not start.');

        return;
      }
      this.$emit('started', done);
      if (done.conversation && SHOW_STARTED.includes(id)) {
        this.started = done.conversation;
        this.$nextTick(() => this.land());
      } else {
        this.$emit('done', { message: done.message, started: done });
      }
    },

    async mark(press) {
      this.busy = 'primary';
      const done = await markNextUp(this.item, { done: true }, press);

      this.busy = '';
      if (done.ok) {
        this.$emit('done', { message: done.message });
      } else if (!done.cancelled) {
        this.error = done.error || 'That did not work.';
      }
    },

    /** ⋯: the workspace page leaves My Work; a link has opened in a new tab already. */
    onMenu(id) {
      if (id === 'leave') {
        this.$emit('leave');
      } else if (id === 'more') {
        this.more = !this.more;
      } else if (String(id).startsWith('panel:')) {
        // What WorkspacePr's findings layout exposes (defineExpose).
        const pr = this.$refs.pr;
        const open = { details: pr?.openDetails, description: pr?.openDescription, agent: pr?.showAgent }[String(id).slice('panel:'.length)];

        open?.();
      }
    },

    /** A view or the PR view says its decision is made. */
    viewDone(message) {
      this.$emit('done', { message: typeof message === 'string' ? message : '' });
    },

    /** "Ready for review" pressed inside the findings view: the same three steps as the rail (mark-ready.ts). */
    async prReady(callback) {
      const done = await decideNextUp('mark-ready', this.item, pressNow());

      callback?.(done.ok || done.cancelled ? '' : (done.error || ''));
      if (done.ok) {
        this.$emit('done', { message: done.message });
      }
    },

    /** The pool's Start fix: a fix of that issue, through the card's gate. */
    async viewStart(what) {
      const press = pressNow();
      const item = {
        ...this.item, number: what.number, repo: what.repo, title: what.title || '', data: {},
      };
      const done = await startNextUp('fix', item, press);

      if (done.ok) {
        this.$emit('done', { message: done.message, started: done });
      } else if (!done.cancelled) {
        this.error = done.error || 'That did not start.';
      }
    },
  },
};
</script>

<template>
  <UiModal
    size="medium"
    :width="width"
    :padded="isFindings ? false : null"
    :title="title"
    sheet-header
    back-label="Back to Next up"
    :menu="menu"
    menu-always
    testid="next-up-source"
    @close="$emit('close', $event || 'button')"
    @menu="onMenu"
  >
    <Stack
      ref="body"
      gap="3"
      fill
      :aria-label="title"
      role="region"
      :data-sheet="body"
      data-testid="next-up-source-body"
    >
      <WorkspacePr
        v-if="body === 'findings'"
        ref="pr"
        :workspace="workspaceRow || { name: item.workspace || '', repo: item.repo || '' }"
        layout="findings"
        :pr="number"
        :issue="Number(item.data?.pr?.issue?.number || 0)"
        :focus="source.focus"
        @done="viewDone"
        @ready="prReady"
      />

      <AgentPrompt
        v-else-if="body === 'agent'"
        ref="view"
        :item="item"
        :status="status"
        :full="more"
        @sent="$emit('done', { message: `Sent to ${ item.workspace || 'the drawer conversation' }.` })"
        @chose="$emit('done', { message: `Answered ${ item.workspace || 'the drawer conversation' }.` })"
      />

      <InlineChat
        v-else-if="body === 'conversation' && conversation"
        :session="conversation"
        :command="command"
        :title="item.workspace ? `In ${ item.workspace }` : 'In the drawer'"
      />

      <ScreenView
        v-else-if="body === 'screen' && item.conversation"
        ref="view"
        :session="item.conversation"
        :cause="cause"
        @screen="screen = $event"
      />

      <PrSince
        v-else-if="body === 'since'"
        :repo="repo"
        :number="number"
        :pr="pr"
      />

      <PrBrief
        v-else-if="body === 'brief'"
        ref="view"
        :mode="sheet.mode"
        :repo="repo"
        :number="number"
        :pr="pr"
        :asked="!!item.data?.byName"
        @block="block = $event"
      />

      <PrThreads
        v-else-if="body === 'threads'"
        :repo="repo"
        :number="number"
      />

      <PrDrafts
        v-else-if="body === 'drafts'"
        ref="view"
        :repo="repo"
        :number="number"
        @drafts="drafts = $event"
      />

      <PrChecks
        v-else-if="body === 'checks'"
        :repo="repo"
        :number="number"
      />

      <ReviewerPicker
        v-else-if="body === 'reviewers'"
        ref="view"
        :repo="repo"
        :number="number"
        :author="item.data?.pr?.author || ''"
        :asked="item.data?.pr?.reviewers || []"
        @done="viewDone"
      />

      <WorkChange
        v-else-if="body === 'change'"
        :workspace="item.workspace"
        :fixes="title"
      />

      <IssueView
        v-else-if="body === 'issue'"
        :repo="repo"
        :number="number"
        :workspace="item.workspace || ''"
      />

      <JiraBugView
        v-else-if="body === 'jira'"
        :bug-key="item.data?.bug?.key || ''"
        :extras="more"
        @done="viewDone"
      />

      <PoolView
        v-else-if="body === 'pool'"
        :repo="repo"
        @start="viewStart"
      />

      <Stack
        v-else-if="body === 'bot'"
        gap="2"
        data-testid="next-up-bot"
      >
        <UiText size="md">
          {{ bot.verdict }}
        </UiText>
        <UiText
          v-if="bot.facts"
          size="sm"
          tone="muted"
        >
          {{ bot.facts }}
        </UiText>
      </Stack>

      <Stack
        v-else
        gap="2"
        data-testid="next-up-task"
      >
        <UiText size="md">
          {{ item.data?.task?.title || title }}
        </UiText>
        <UiText
          v-if="item.why"
          size="sm"
          tone="muted"
        >
          {{ item.why }}
        </UiText>
      </Stack>
    </Stack>

    <template
      v-if="footer || error"
      #footer
    >
      <Row
        gap="2"
        align="center"
        fill
        data-testid="next-up-source-foot"
      >
        <UiText
          v-if="error"
          tone="error"
          size="sm"
          role="alert"
        >
          {{ error }}
        </UiText>
        <Spacer />
        <UiButton
          v-if="footer && footer.secondary"
          variant="secondary"
          :aria-busy="busy === 'secondary' ? 'true' : null"
          data-testid="next-up-source-secondary"
          @click="runSecondary"
        >
          {{ footer.secondary.label }}
        </UiButton>
        <UiSplitButton
          v-if="footer && split.length"
          ref="decide"
          :options="split"
          value="main"
          :label="footer.label"
          variant="primary"
          :busy="busy === 'primary'"
          testid="next-up-source-decide"
          @pick="run"
        >
          {{ footer.label }}
        </UiSplitButton>
        <UiButton
          v-else-if="footer"
          ref="decide"
          variant="primary"
          :aria-busy="busy === 'primary' ? 'true' : null"
          data-testid="next-up-source-decide"
          @click="run('main')"
        >
          {{ footer.label }}
        </UiButton>
      </Row>
    </template>
  </UiModal>
</template>
