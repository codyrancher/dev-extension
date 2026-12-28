<script>
// First steps (onboarding P4, design section 1): three rows that complete themselves and then leave. What each row
// says and offers is first-steps.mjs's; this draws it, runs the presses through the same gate as every row on My
// Work (run-action.ts), and opens a started workspace in the large modal (G-5). The record and the marks are
// home/first-steps.ts's.
import { defineAsyncComponent } from 'vue';
import {
  Row, Stack, UiLink, UiList, UiListRow, UiModal, UiResultLine, UiSplitButton, UiStatusLine, UiText,
} from '../../../ui';
import { NarrowMixin } from '../../../design/narrow';
import PasteLink from '../PasteLink.vue';
import TitleWords from '../../TitleWords.vue';
import { home, homeRepo } from '../../../home/home-data';
import { runAction, workspaceRoute } from '../../../home/run-action';
import { workspaceEmbeds } from '../../../home/open-workspace';
import { linesNow, room, watchRoom } from '../../../room';
import { roomOutcomeWords } from '../../../room-words.mjs';
import { pressedLine, waitingWork } from '../../../home/work-in-line.mjs';
import RoomAction from '../../room/RoomAction.vue';
import {
  firstStepsNow, firstStepsVisit, readFirstStepsStatuses, noteFirstSteps, markFirstSteps, firstStepsPreviewing,
} from '../../../home/first-steps';

const WorkspaceModal = defineAsyncComponent(() => import('../../WorkspaceModal.vue'));
const IssueListWidget = defineAsyncComponent(() => import('./IssueListWidget.vue'));

/** Where each in-flight face opens the workspace (workspace-link.mjs). */
const LINKS = {
  reply:  { open: 'conversation', focus: 'newest' },
  'ready-fix':    { open: 'review' },
  'ready-review': { open: 'pr', focus: 'first:finding' },
};

export default {
  name: 'HomeFirstSteps',

  components: {
    Row, Stack, UiLink, UiList, UiListRow, UiModal, UiResultLine, UiSplitButton, UiStatusLine, UiText, PasteLink, RoomAction, TitleWords, WorkspaceModal, IssueListWidget,
  },

  mixins: [NarrowMixin],

  data() {
    return {
      pasting: '', busy: '', said: {}, modal: null, browsing: false, room,
      /** What a press here put in line, by its step: `{ line, at }` (home/work-in-line.mjs). */
      held: {},
    };
  },

  mounted() {
    this.stopRoom = watchRoom();
  },

  beforeUnmount() {
    this.stopRoom?.();
  },

  computed: {
    view() {
      return firstStepsNow();
    },

    /** The steps, one whose workspace waits in line saying its place, with the line's button in place of its own. */
    rows() {
      const read = this.room.state === 'read' ? this.room.capacity : null;
      const waiting = waitingWork(linesNow());

      return (this.view?.rows || []).map((row) => {
        const line = row.state === 'done' ? null : pressedLine(this.held[row.id], read) || waiting.get(row.workspace) || null;

        return line ? {
          ...row, line, state: 'in-line', words: roomOutcomeWords(line), sentence: '',
        } : row;
      });
    },

    /** The Browse list: today's issue widget itself, on the default repository's open, unassigned issues (R3). */
    browseWidget() {
      return {
        id: 'first-steps-browse', type: 'issue-list', title: '', size: 'full', collapsed: false, config: {
          source: 'unassigned', status: '', milestone: '', showStages: false, columns: ['age'], rows: 10, actions: ['fix', 'open-github'],
        },
      };
    },

    defaultRepo() {
      return homeRepo();
    },

    workspaceNames() {
      return (home.workspaces || []).map((w) => w.name).join(',');
    },
  },

  watch: {
    workspaceNames: {
      immediate: true,
      handler() {
        readFirstStepsStatuses();
      },
    },

    // What the page sees happen is written once, on a person's visit (home/first-steps.ts).
    view: {
      immediate: true,
      handler() {
        noteFirstSteps();
      },
    },
  },

  methods: {
    glyph(row) {
      return {
        todo: 'idle', setup: 'running', working: 'running', question: 'info', ready: 'info', failed: 'warn', done: 'ok',
      }[row.state] || 'idle';
    },

    wordsTone(row) {
      return { done: 'done', failed: 'attention', 'in-line': 'waiting' }[row.state] || (['question', 'ready'].includes(row.state) ? 'accent' : 'muted');
    },

    /** The words after the title; a done row's number is a link, so it is drawn apart from its words. */
    wordsOf(row) {
      return row.done && row.words.endsWith(row.done.label) ? row.words.slice(0, -row.done.label.length).trim() : row.words;
    },

    itemLink(item) {
      return item?.repo && item?.number ? `${ item.repo }#${ item.number }` : '';
    },

    async pick(row, id) {
      this.said = { ...this.said, [row.id]: '' };
      // A preview (`?first=`) draws its example data and starts nothing: only the paste field opens.
      if (firstStepsPreviewing() && id !== 'paste') {
        return;
      }
      if (id === 'paste') {
        this.pasting = row.id;

        return;
      }
      if (id === 'browse') {
        this.browsing = true;

        return;
      }
      if (id === 'hide') {
        await markFirstSteps('hidden', new Date().toISOString());

        return;
      }
      if (id === 'agent') {
        const { openAgentPanel } = await import('../../../overlay');

        await openAgentPanel();

        return;
      }
      if (id === 'fix' || id === 'review') {
        await this.start(row.id, row.item);

        return;
      }
      // Open, Reply, Review the change, Review the findings: the workspace in the modal, at what needs the person.
      const link = id === 'reply' ? LINKS.reply : (id === 'ready' ? LINKS[`ready-${ row.id }`] : null);

      if (id === 'ready') {
        firstStepsVisit.seen = { ...firstStepsVisit.seen, [row.id]: true };
      }
      this.openWorkspace(row.workspace, link, row);
    },

    /** Start fix / Start the review, through the gate every row uses; the workspace opens by itself (G-5). */
    async start(rowId, item) {
      if (!item || firstStepsPreviewing()) {
        return { ok: false };
      }
      const kind = rowId === 'fix' ? 'issue' : 'review';
      const action = rowId === 'fix' ? 'fix' : 'review';

      this.busy = rowId;
      try {
        const result = await runAction(kind, action, { ...item }, { router: this.$router });

        if (result.ok) {
          const made = home.notice?.workspace || '';

          home.notice = null;
          this.pasting = '';
          this.browsing = false;
          if (result.line) {
            this.held = { ...this.held, [rowId]: { line: result.line, at: Date.now() } };
          } else if (made) {
            this.openWorkspace(made, null, { title: `${ rowId === 'fix' ? 'Fix' : 'Review' } #${ item.number }${ item.title ? ` · ${ item.title }` : '' }`, item });
          }
        } else if (result.error) {
          this.said = { ...this.said, [rowId]: result.error };
        }

        return result;
      } finally {
        this.busy = '';
      }
    },

    startFrom(rowId) {
      return (link) => this.start(rowId, link);
    },

    async openWorkspace(name, link, row) {
      if (!name) {
        return;
      }
      if (!await workspaceEmbeds()) {
        this.$router.push(workspaceRoute(name, link?.open ? link : undefined));

        return;
      }
      this.modal = {
        name, link: link || null, title: row?.title || '', url: row?.item?.url || '',
      };
    },
  },
};
</script>

<template>
  <Stack
    v-if="view"
    gap="2"
    data-testid="first-steps"
  >
    <!-- The list leaves by itself: one line for the visit in which the last row was done (R6). -->
    <UiStatusLine
      v-if="view.closing"
      state="ok"
      strong
      data-testid="first-steps-closing"
    >
      {{ view.text }}
    </UiStatusLine>

    <UiList
      v-else
      label="First steps"
    >
      <UiListRow
        v-for="row in rows"
        :key="row.id"
        :state="glyph(row)"
        :data-testid="`first-steps-${ row.id }`"
        :data-state="row.state"
      >
        <template #title>
          <Row
            gap="2"
            align="baseline"
            wrap
          >
            <UiText weight="semibold">
              {{ row.title }}
            </UiText>
            <UiText
              size="sm"
              :tone="wordsTone(row)"
              :data-testid="`first-steps-${ row.id }-words`"
            >
              {{ wordsOf(row) }}<template v-if="row.done && row.done.url">
                <UiLink
                  :href="row.done.url"
                  external
                >{{ row.done.label }}</UiLink>
              </template>
            </UiText>
          </Row>
        </template>
        <template
          v-if="pasting !== row.id && (row.sentence || row.item || said[row.id])"
          #meta
        >
          <Stack gap="1">
            <UiText
              v-if="row.sentence"
              as="p"
              size="md"
              tone="secondary"
            >
              {{ row.sentence }}
            </UiText>
            <Row
              v-if="row.item && itemLink(row.item)"
              gap="2"
              align="baseline"
              wrap
            >
              <UiLink
                :href="row.item.url || `https://github.com/${ row.item.repo }`"
                external
              >
                {{ itemLink(row.item) }}
              </UiLink>
              <UiText
                v-if="row.item.title"
                size="sm"
              >
                <TitleWords :text="row.item.title" />
              </UiText>
            </Row>
            <UiResultLine
              v-if="said[row.id]"
              tone="error"
            >
              {{ said[row.id] }}
            </UiResultLine>
          </Stack>
        </template>
        <template
          v-if="(row.face || row.line) && pasting !== row.id"
          #actions
        >
          <RoomAction
            v-if="row.line"
            :line="row.line"
            @failed="said = { ...said, [row.id]: $event }"
          />
          <UiSplitButton
            v-else
            :variant="row.face.variant"
            :options="[{ id: row.face.id, label: row.face.label }]"
            :menu="row.caret"
            :value="row.face.id"
            :label="row.face.label"
            :busy="busy === row.id"
            :pulse="!!row.face.pulse"
            :block="narrow"
            :menu-title="row.title"
            :more-label="`More for ${ row.title }`"
            :testid="`first-steps-${ row.id }-face`"
            @pick="pick(row, $event)"
          >
            {{ row.face.label }}
          </UiSplitButton>
        </template>
        <template
          v-if="pasting === row.id"
          #detail
        >
          <PasteLink
            :kind="row.id === 'review' ? 'pr' : 'issue'"
            :start="startFrom(row.id)"
            :variant="row.face ? row.face.variant : 'secondary'"
            :testid="`first-steps-${ row.id }-paste`"
            @cancel="pasting = ''"
          />
        </template>
      </UiListRow>
    </UiList>

    <!-- Browse (R3): the issue widget itself, in a modal, on the default repository's open, unassigned issues. -->
    <UiModal
      v-if="browsing"
      width="lg"
      :title="`Open issues in ${ defaultRepo }`"
      testid="first-steps-browse"
      @close="browsing = false"
    >
      <Stack gap="3">
        <UiText
          as="p"
          tone="secondary"
        >
          Open issues nobody is assigned to. Start fix makes a workspace and starts your agent.
        </UiText>
        <IssueListWidget :widget="browseWidget" />
      </Stack>
    </UiModal>

    <WorkspaceModal
      v-if="modal"
      :name="modal.name"
      :link="modal.link"
      :title="modal.title"
      :url="modal.url"
      @close="modal = null"
    />
  </Stack>
</template>
