<script>
// The drawer's Live tab (docs/live-dev/plan.md §11, "Phase 4"), and the phone list's Live row opens the same: live dev
// as the owner works it, from any page. The owner's alone (decision 5: admins only).
//
// - **The slot:** the Dev menu's own Live section (LiveMenu.vue, live-menu.mjs's rules), drawn across the tab: what is
//   served, what is building, and the same moves (start on an experiment, switch this tab, open a live tab, "#n ready
//   · reload", back to stable, stop). Nothing reloads by itself (decision 6), and nothing here switches a backend or
//   ships (decision 3).
// - **Ask:** a question to the experiment's conversation in the slot's workspace, with a context line (where the
//   person is, which build this tab runs); the conversation is drawn under it, chat first as everywhere else.
// - **Build log**, **Changes** and **Ship** (Phase 5b): Ship sends the experiment's agent dev-api's `ship` template (the
//   release checklist, ending with its push to main and POST /live/shipped), as Ask sends a question, and draws the
//   release dev-api's runner then builds and publishes from /live's `release`. Since Phase 5c an open admin tab
//   installs it as the person (release-install.ts, from live-feed.ts, not from here), and the view draws the install,
//   the runner's checks after it, a rollback, and the release pin with the owner's Clear.
//
// What the tab does is pushed, not polled: the section follows /live on dev-api's hub, and the log, the diff and the
// conversations are read when somebody looks and again when the slot reports a new build. Nothing here keeps a timer;
// a tab nobody can see (`shown` false, or the browser tab hidden) reads nothing.
import LiveMenu from './LiveMenu.vue';
import LiveChanges from './LiveChanges.vue';
import PodTerminal from './PodTerminal';
import {
  askLive, shipLive, readLiveLog, liveConversations, liveConversationCommand, LIVE_RELEASE,
} from '../live-tab';
import {
  liveAskContext, liveConversationOf, liveFirstError, liveLogView, liveReleaseView, liveRouteOf, liveSaveStamp, liveStamp,
  LIVE_ASK_TITLE, LIVE_VIEWS,
} from '../live-panel.mjs';
import { liveTabOf } from '../live-menu.mjs';
import { readReleaseRecord, clearReleasePin } from '../release-install';

/** What dev-api did with an Ask, said the way the tab says it. */
const DELIVERED = {
  typed:  'typed into it',
  queued: 'its agent starts with it',
};

export default {
  name: 'LivePanel',

  components: { LiveMenu, LiveChanges, PodTerminal },

  props: {
    /** Whether the tab is in front of the person: the drawer open on it, or the phone's Live view open. */
    shown: {
      type:    Boolean,
      default: false,
    },
  },

  /**
   * `state`: what the drawer's tab header draws (the status dot, and "#n ready" in a live tab). `close`: the section
   * took the person to the experiment's page, so whatever holds this may go.
   */
  emits: ['state', 'close'],

  data() {
    return {
      /** What the Live section says (live-menu.mjs liveMenuView), as LiveMenu draws it. */
      menu:     {
        show: false, kind: 'none', tone: 'off', title: '', detail: '', workspace: '', serving: 0, ready: 0, actions: [],
      },
      /** dev-api's /live, as LiveMenu heard it; undefined until the first record. */
      record:   undefined,
      /** This tab's channel. It changes only with a reload, so it is read once. */
      tab:      liveTabOf(window),
      visible:  document.visibilityState !== 'hidden',
      /** Which view is open under Ask. */
      pane:     'conversation',
      /** Whether the tab has been in front of the person yet: the conversation's terminal is not made before. */
      opened:   false,

      question: '',
      asking:   false,
      askError: '',
      askNote:  '',

      conversations:        [],
      /** The workspace the conversations were read for. */
      conversationsFor:     '',
      conversationsLoading: false,
      /** The conversation the last Ask went to, which wins over the one the list would pick. */
      conversationId:       '',

      log:        '',
      /** The slot's stamp the log was read at. */
      logAt:      '',
      logLoading: false,
      logError:   '',

      shipping:  false,
      shipError: '',
      shipNote:  '',

      /** The release pin as the Ship view last read it (Phase 5c), and the owner's Clear. */
      pinRead:    null,
      pinReadFor: '',
      unpinning:  false,
      pinNote:    '',
      pinError:   '',
    };
  },

  computed: {
    VIEWS: () => LIVE_VIEWS,

    /** The workspace that holds the slot, while it holds it: where Ask, the log and the changes are. */
    workspace() {
      const bound = this.record?.bound;

      return bound && !bound.removing ? String(bound.workspace || '') : '';
    },

    /** Somebody can see this, and is allowed to: the only time anything here is read. */
    active() {
      return this.shown && this.visible && this.menu.show;
    },

    stamp() {
      return liveStamp(this.record);
    },

    saveStamp() {
      return liveSaveStamp(this.record);
    },

    /** Where the person is now, as the router says it (reactive), else as the address says it. */
    route() {
      return liveRouteOf(this.$route?.fullPath || `${ window.location.pathname }${ window.location.search }`);
    },

    contextLine() {
      return liveAskContext({
        route: this.route, tab: this.tab, release: LIVE_RELEASE, record: this.record,
      });
    },

    /** The experiment's conversation: the one the last Ask reached, else the one the next Ask would. */
    conversation() {
      const chosen = (this.conversationId && this.conversations.find((c) => c.id === this.conversationId))
        || (this.conversationId ? { id: this.conversationId, title: LIVE_ASK_TITLE, cli: '' } : liveConversationOf(this.conversations));

      return chosen && this.workspace ? {
        id: chosen.id, title: chosen.title || LIVE_ASK_TITLE, cli: chosen.cli || '', command: liveConversationCommand(this.workspace, chosen.id, chosen.cli || ''),
      } : null;
    },

    logView() {
      return liveLogView(this.log);
    },

    firstError() {
      return liveFirstError(this.record);
    },

    /** The release dev-api's runner is on, from /live's `release`: pushed, so nothing here reads it. */
    release() {
      return liveReleaseView(this.record?.release);
    },

    /** The pin as this view read it, else as the runner last read it; '' with none. */
    pinLine() {
      if (this.pinRead) {
        return this.pinRead.pin ? `Pinned to ${ this.pinRead.pin }${ this.pinRead.reason ? `: ${ this.pinRead.reason }` : '' }${ this.pinRead.at ? ` (${ this.pinRead.at })` : '' }` : '';
      }

      return this.release.pin;
    },

    /** When the pin is read again: the view opened, and each time the release moves. */
    pinStamp() {
      return `${ this.release.state } ${ this.record?.release?.version || '' } ${ this.record?.release?.pin?.pin || '' }`;
    },
  },

  watch: {
    active(on) {
      if (on) {
        this.opened = true;
      }
      this.refresh();
    },

    pane() {
      this.refresh();
    },

    stamp() {
      this.refresh();
    },

    pinStamp() {
      this.refresh();
    },

    workspace() {
      this.conversations = [];
      this.conversationsFor = '';
      this.conversationId = '';
      this.log = '';
      this.logAt = '';
      this.askNote = '';
      this.askError = '';
      this.shipNote = '';
      this.shipError = '';
      this.refresh();
    },
  },

  mounted() {
    document.addEventListener('visibilitychange', this.onVisibility);
    this.opened = this.active;
    this.refresh();
  },

  beforeUnmount() {
    document.removeEventListener('visibilitychange', this.onVisibility);
  },

  methods: {
    onView(view) {
      this.menu = view;
      this.$emit('state', {
        show: !!view.show, tone: view.tone, title: view.title, detail: view.detail, ready: view.ready,
      });
    },

    onRecord(record) {
      this.record = record;
    },

    onVisibility() {
      this.visible = document.visibilityState !== 'hidden';
    },

    choose(pane) {
      this.pane = pane;
    },

    /** Read what the open view draws, if somebody can see it and it is older than what the slot last said. */
    refresh() {
      if (!this.active || !this.workspace) {
        return;
      }
      if (this.pane === 'log') {
        this.readLog();
      } else if (this.pane === 'conversation') {
        this.readConversations();
      } else if (this.pane === 'ship') {
        this.readPin();
      }
      // Changes reads itself (LiveChanges), from the same `active` and the save's stamp.
    },

    async readLog(force = false) {
      const want = this.stamp;

      if (this.logLoading || (!force && want === this.logAt)) {
        return;
      }
      this.logLoading = true;
      this.logError = '';
      try {
        this.log = await readLiveLog(this.workspace);
        this.logAt = want;
        this.$nextTick(() => this.$refs.log?.querySelector('[data-first="true"]')?.scrollIntoView({ block: 'center' }));
      } catch (e) {
        this.logError = e?.message || String(e);
      } finally {
        this.logLoading = false;
      }
      // A compile that ended while this read was out is read once more.
      if (this.active && this.pane === 'log' && this.stamp !== want) {
        this.readLog();
      }
    },

    async readConversations(force = false) {
      const workspace = this.workspace;

      if (this.conversationsLoading || (!force && this.conversationsFor === workspace)) {
        return;
      }
      this.conversationsLoading = true;
      try {
        const list = await liveConversations(workspace);

        if (workspace === this.workspace) {
          this.conversations = list;
          this.conversationsFor = workspace;
        }
      } catch (e) {
        // The list is what picks the conversation to draw; without it the tab says there is none yet, and the
        // next look asks again.
        this.conversationsFor = '';
      } finally {
        this.conversationsLoading = false;
      }
    },

    /**
     * Ask: the question and the context line, as they read the moment it is sent, through dev-api's workspace
     * service (live-tab.ts askLive). The conversation it went to is drawn under the box.
     */
    async ask() {
      const question = this.question.trim();
      const workspace = this.workspace;

      if (!question || !workspace || this.asking) {
        return;
      }
      this.asking = true;
      this.askError = '';
      this.askNote = '';
      try {
        const answer = await askLive(workspace, question, this.contextLine);
        const went = answer?.conversation;

        this.question = '';
        if (went?.id) {
          this.conversationId = went.id;
          this.askNote = `Sent to ${ went.title || LIVE_ASK_TITLE }${ DELIVERED[went.delivery] ? `: ${ DELIVERED[went.delivery] }` : '' }.`;
        }
        this.pane = 'conversation';
        await this.readConversations(true);
      } catch (e) {
        this.askError = e?.message || String(e);
      } finally {
        this.asking = false;
      }
    },

    /** The release pin, read as the person (release-install.ts), once per move of the release. */
    async readPin(force = false) {
      const want = this.pinStamp;

      if (!force && want === this.pinReadFor) {
        return;
      }
      this.pinReadFor = want;
      try {
        const read = await readReleaseRecord();

        this.pinRead = { pin: read.pin, reason: read.reason, at: read.at };
      } catch (e) {
        this.pinRead = null;
      }
    },

    /** The owner's Clear: the pin off, as the person, so installs follow the version order from the next page load. */
    async unpin() {
      if (this.unpinning) {
        return;
      }
      this.unpinning = true;
      this.pinError = '';
      this.pinNote = '';
      try {
        this.pinNote = await clearReleasePin();
        await this.readPin(true);
      } catch (e) {
        this.pinError = e?.message || String(e);
      } finally {
        this.unpinning = false;
      }
    },

    /**
     * Ship: dev-api's `ship` template to the experiment's conversation (live-tab.ts shipLive). The agent does the rest,
     * and the release's progress arrives on /live; the conversation is drawn so its steps can be watched.
     */
    async ship() {
      const workspace = this.workspace;

      if (!workspace || this.shipping || this.release.busy) {
        return;
      }
      this.shipping = true;
      this.shipError = '';
      this.shipNote = '';
      try {
        const went = (await shipLive(workspace))?.conversation;

        if (went?.id) {
          this.conversationId = went.id;
          this.shipNote = `Sent the ship checklist to ${ went.title || LIVE_ASK_TITLE }${ DELIVERED[went.delivery] ? `: ${ DELIVERED[went.delivery] }` : '' }. The release below follows what its agent pushes.`;
        }
        await this.readConversations(true);
      } catch (e) {
        this.shipError = e?.message || String(e);
      } finally {
        this.shipping = false;
      }
    },
  },
};
</script>

<template>
  <div
    class="live-panel"
    data-testid="live-panel"
    :data-kind="menu.kind"
  >
    <LiveMenu
      class="live-panel__menu"
      inline
      @view="onView"
      @record="onRecord"
      @close="$emit('close')"
    />
    <template v-if="menu.show && workspace">
      <form
        class="live-panel__ask"
        data-testid="live-ask"
        @submit.prevent="ask"
      >
        <textarea
          v-model="question"
          class="live-panel__question"
          rows="2"
          data-testid="live-ask-text"
          :placeholder="`Ask ${ workspace }'s agent what to change, or what it did. Ctrl+Enter sends.`"
          aria-label="A question for the experiment's agent"
          @keydown.enter.ctrl.prevent="ask"
          @keydown.enter.meta.prevent="ask"
        />
        <div class="live-panel__ask-row">
          <span
            class="live-panel__context"
            data-testid="live-ask-context"
            :title="`Sent with the question: ${ contextLine }`"
          >context: {{ contextLine }}</span>
          <button
            type="submit"
            class="live-panel__send"
            data-testid="live-ask-send"
            :disabled="asking || !question.trim()"
          >
            {{ asking ? 'Sending…' : 'Send' }}
          </button>
        </div>
        <p
          v-if="askError"
          class="live-panel__error"
          role="alert"
          data-testid="live-ask-error"
        >
          {{ askError }}
        </p>
        <p
          v-else-if="askNote"
          class="live-panel__note"
          data-testid="live-ask-note"
        >
          {{ askNote }}
        </p>
      </form>

      <div
        class="live-panel__views"
        role="tablist"
        aria-label="What the Live tab shows"
      >
        <button
          v-for="v in VIEWS"
          :key="v.id"
          type="button"
          role="tab"
          class="live-panel__view"
          :class="{ 'live-panel__view--on': pane === v.id }"
          :aria-selected="pane === v.id"
          :data-testid="`live-view-${ v.id }`"
          @click="choose(v.id)"
        >
          {{ v.label }}
        </button>
      </div>

      <div class="live-panel__body">
        <!--
          Kept once made, as the drawer keeps every conversation's terminal: coming back to it is instant and its
          scrollback is intact. Made only once the tab has been in front of somebody.
        -->
        <div
          v-show="pane === 'conversation'"
          class="live-panel__conversation"
          data-testid="live-conversation"
          :data-conversation="conversation ? conversation.id : ''"
        >
          <PodTerminal
            v-if="conversation && opened"
            :key="conversation.id"
            class="live-panel__terminal"
            :session="conversation.id"
            :command="conversation.command"
            :mode="conversation.cli"
          />
          <p
            v-else
            class="live-panel__note"
          >
            {{ conversationsLoading ? 'Reading the workspace\'s conversations…' : `No conversation in ${ workspace } yet: Ask starts one.` }}
          </p>
        </div>

        <div
          v-if="pane === 'log'"
          class="live-panel__scroll"
          data-testid="live-log"
        >
          <div class="live-panel__log-head">
            <span
              v-if="firstError"
              class="live-panel__first-error"
              data-testid="live-log-first-error"
            >{{ firstError }}</span>
            <span
              v-else
              class="live-panel__note"
            >{{ logLoading && !log ? 'Reading the build\'s log…' : `The build's log, newest last` }}</span>
            <button
              type="button"
              class="live-panel__refresh"
              :disabled="logLoading"
              title="Read the log again"
              @click="readLog(true)"
            >
              <i class="icon icon-refresh" />
            </button>
          </div>
          <p
            v-if="logError"
            class="live-panel__error"
            role="alert"
          >
            {{ logError }}
          </p>
          <pre
            ref="log"
            class="live-panel__log"
          ><span
            v-for="line in logView.lines"
            :key="line.n"
            class="live-panel__line"
            :class="{ 'live-panel__line--error': line.error, 'live-panel__line--first': line.first }"
            :data-first="line.first ? 'true' : null"
          >{{ line.text }}{{ '\n' }}</span></pre>
        </div>

        <div
          v-else-if="pane === 'changes'"
          class="live-panel__scroll"
        >
          <LiveChanges
            :workspace="workspace"
            :stamp="saveStamp"
            :active="active"
          />
        </div>

        <div
          v-else-if="pane === 'ship'"
          class="live-panel__scroll"
        >
          <div
            class="live-panel__ship"
            data-testid="live-ship"
          >
            <p class="live-panel__note">
              Ship sends {{ workspace }}'s agent the release checklist: rebase on main, the generators, the tests, a
              version bump, a push to main. dev-api then builds and publishes that commit in the cluster, an open admin
              page installs it as you, and dev-api checks that every piece took it, rolling back to the last good release
              if not.
            </p>
            <div class="live-panel__ship-row">
              <button
                type="button"
                class="live-panel__send"
                data-testid="live-ship-send"
                :disabled="shipping || release.busy"
                :title="release.busy ? 'A release is on its way: one at a time' : `Send ${ workspace }'s agent the ship checklist`"
                @click="ship"
              >
                {{ shipping ? 'Sending…' : 'Ship' }}
              </button>
              <span
                v-if="shipError"
                class="live-panel__error"
                role="alert"
                data-testid="live-ship-error"
              >{{ shipError }}</span>
              <span
                v-else-if="shipNote"
                class="live-panel__note"
                data-testid="live-ship-note"
              >{{ shipNote }}</span>
            </div>
            <div
              class="live-panel__release"
              data-testid="live-ship-release"
              :data-state="release.state"
            >
              <div class="live-panel__release-head">
                <span
                  class="live-panel__dot"
                  :class="`live-panel__dot--${ release.tone }`"
                />
                <span data-testid="live-ship-title">{{ release.title }}</span>
                <span
                  v-if="release.sha"
                  class="live-panel__note"
                >{{ release.sha }}</span>
              </div>
              <p
                v-if="release.detail"
                class="live-panel__note"
                data-testid="live-ship-detail"
              >
                {{ release.detail }}
              </p>
              <ol
                v-if="release.steps.length"
                class="live-panel__steps"
                data-testid="live-ship-steps"
              >
                <li
                  v-for="step in release.steps"
                  :key="step.name"
                  :data-state="step.state"
                  :data-step="step.name"
                >
                  {{ step.label }}: {{ step.state }}
                </li>
              </ol>
              <p
                v-if="release.install"
                class="live-panel__note"
                data-testid="live-ship-install"
              >
                {{ release.install }}
              </p>
              <ul
                v-if="release.checks.length"
                class="live-panel__checks"
                data-testid="live-ship-checks"
              >
                <li
                  v-for="check in release.checks"
                  :key="check.name"
                  :data-check="check.name"
                  :data-ok="check.ok ? 'true' : 'false'"
                >
                  {{ check.label }}: {{ check.ok ? 'yes' : 'not yet' }} · {{ check.said }}
                </li>
              </ul>
              <pre
                v-if="release.log"
                class="live-panel__log"
                data-testid="live-ship-log"
              >{{ release.log }}</pre>
            </div>
            <div
              v-if="pinLine || pinNote || pinError"
              class="live-panel__ship-row"
              data-testid="live-ship-pin"
            >
              <span
                v-if="pinLine"
                class="live-panel__note"
                data-testid="live-ship-pin-line"
              >{{ pinLine }}</span>
              <button
                v-if="pinLine"
                type="button"
                class="live-panel__send"
                data-testid="live-ship-unpin"
                :disabled="unpinning"
                title="Take the release pin off: installs follow the version order from the next page load"
                @click="unpin"
              >
                {{ unpinning ? 'Clearing…' : 'Clear the pin' }}
              </button>
              <span
                v-if="pinError"
                class="live-panel__error"
                role="alert"
                data-testid="live-ship-pin-error"
              >{{ pinError }}</span>
              <span
                v-else-if="pinNote"
                class="live-panel__note"
                data-testid="live-ship-pin-note"
              >{{ pinNote }}</span>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style lang="scss" scoped>
// The drawer's tab, or the phone's dialog: a column that fills what it is given, the views scrolling inside it.
.live-panel {
  display:        flex;
  flex-direction: column;
  flex:           1 1 auto;
  gap:            var(--dev-space-3);
  min-height:     0;
  min-width:      0;
  padding:        var(--dev-space-3) var(--dev-space-4);
  box-sizing:     border-box;
  background:     var(--body-bg);
  color:          var(--body-text);

  &__menu { flex: 0 0 auto; }

  &__ask {
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-2);
    flex:           0 0 auto;
  }

  &__question {
    width:         100%;
    box-sizing:    border-box;
    min-height:    44px;
    padding:       var(--dev-space-2) var(--dev-space-3);
    border:        1px solid var(--border);
    border-radius: var(--dev-r-ctl);
    background:    var(--input-bg, var(--body-bg));
    color:         var(--body-text);
    font:          inherit;
    font-size:     13px;
    line-height:   1.4;
    resize:        vertical;
  }

  &__ask-row {
    display:     flex;
    align-items: center;
    gap:         var(--dev-space-3);
  }

  &__context {
    flex:          1 1 auto;
    min-width:     0;
    overflow:      hidden;
    text-overflow: ellipsis;
    white-space:   nowrap;
    font-size:     11px;
    color:         var(--muted);
  }

  // Every button here sets its own line-height and min-height: Rancher's global button rule gives buttons a 40px
  // line-height, which would make each of these a band twice the height of the text in it.
  &__send {
    flex:          0 0 auto;
    height:        28px;
    min-height:    0;
    padding:       0 var(--dev-space-4);
    line-height:   1.4;
    border:        0;
    border-radius: var(--dev-r-ctl);
    background:    var(--primary);
    color:         var(--primary-text, #fff);
    font-size:     13px;
    cursor:        pointer;

    &:disabled { opacity: 0.55; cursor: default; }
  }

  &__views {
    display:       flex;
    flex:          0 0 auto;
    gap:           var(--dev-space-1);
    border-bottom: 1px solid var(--border);
  }

  &__view {
    min-height:    0;
    padding:       var(--dev-space-1) var(--dev-space-3);
    line-height:   1.4;
    border:        0;
    border-bottom: 2px solid transparent;
    background:    transparent;
    color:         var(--muted);
    font-size:     12px;
    cursor:        pointer;

    &--on {
      color:         var(--body-text);
      border-bottom-color: var(--primary);
    }
  }

  &__body {
    display:        flex;
    flex-direction: column;
    flex:           1 1 auto;
    min-height:     0;
  }

  &__conversation {
    display:        flex;
    flex-direction: column;
    flex:           1 1 auto;
    min-height:     0;
  }

  &__terminal {
    flex:       1 1 auto;
    min-height: 0;
  }

  &__scroll {
    flex:       1 1 auto;
    min-height: 0;
    overflow:   auto;
  }

  &__log-head {
    display:       flex;
    align-items:   center;
    gap:           var(--dev-space-3);
    margin-bottom: var(--dev-space-2);
  }

  &__refresh {
    flex:          0 0 auto;
    margin-left:   auto;
    height:        24px;
    min-height:    0;
    padding:       0 var(--dev-space-2);
    line-height:   1.4;
    border:        1px solid var(--border);
    border-radius: var(--dev-r-ctl);
    background:    transparent;
    color:         var(--body-text);
    cursor:        pointer;

    &:disabled { opacity: 0.55; cursor: default; }
  }

  &__first-error {
    font-size:     12px;
    color:         var(--error);
    overflow-wrap: anywhere;
  }

  &__log {
    margin:      0;
    padding:     var(--dev-space-2);
    border:      1px solid var(--border);
    border-radius: var(--dev-r-ctl);
    background:  var(--terminal-bg, var(--box-bg, var(--body-bg)));
    font-size:   11px;
    line-height: 1.45;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  &__line {
    &--error { color: var(--error); }

    // The newest compile's first error, which is what the person came to the log for.
    &--first {
      display:     inline-block;
      width:       100%;
      background:  rgba(220, 53, 69, 0.14);
      outline:     1px solid var(--error);
      font-weight: 600;
    }
  }

  &__note,
  &__error,
  &__ship {
    margin:        0;
    font-size:     12px;
    line-height:   1.4;
    color:         var(--muted);
    overflow-wrap: anywhere;
  }

  &__error { color: var(--error); }

  &__ship {
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-3);
    color:          var(--body-text);
  }

  &__ship-row {
    display:     flex;
    align-items: center;
    flex-wrap:   wrap;
    gap:         var(--dev-space-3);
  }

  &__release {
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-2);
    padding:        var(--dev-space-3);
    border:         1px solid var(--border);
    border-radius:  var(--dev-r-ctl);
  }

  &__release-head {
    display:     flex;
    align-items: center;
    gap:         var(--dev-space-2);
    font-size:   13px;
    font-weight: 600;
  }

  // The tab header's and the Dev menu's colours: the same thing said in the same colour wherever it is said.
  &__dot {
    flex:          0 0 8px;
    width:         8px;
    height:        8px;
    border-radius: 50%;
    background:    var(--muted);

    &--busy { background: var(--warning); }
    &--ok { background: var(--success); }
    &--failed { background: var(--error); }
  }

  &__checks {
    margin:       0;
    padding-left: var(--dev-space-5, 20px);
    font-size:    12px;
    line-height:  1.5;

    li[data-ok='true'] { color: var(--success); }
    li[data-ok='false'] { color: var(--muted); }
  }

  &__steps {
    margin:       0;
    padding-left: var(--dev-space-5, 20px);
    font-size:    12px;
    line-height:  1.5;

    li[data-state='running'] { font-weight: 600; }
    li[data-state='ok'] { color: var(--success); }
    li[data-state='failed'] { color: var(--error); }
    li[data-state='waiting'] { color: var(--muted); }
  }
}

// A phone: the box and the button big enough for a thumb.
@media (max-width: 760px) {
  .live-panel {
    &__send { height: 40px; }
    &__view { min-height: 40px; }
  }
}
</style>
