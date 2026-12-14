<script>
// The terminal drawer's conversations, on a phone.
//
// On a laptop these are AgentPanel: a drawer the chord opens, docked to an edge, with a tab per
// conversation. None of that reaches a phone - there is no chord, no edge worth docking to and
// no room for a tab row over a terminal - so the conversations that are nobody's workspace's
// had no way in at all from one.
//
// This is that way in, and it is the shape the workspace page already gives its conversations
// at phone width (WorkspaceRail, the "Conversations" card): a list of full-width rows, one per
// conversation, each a split button whose press opens it and whose caret renames, forks or ends
// it, and a "New conversation" under them. The list is a dialog of the whole screen, and the
// conversation opened from it is the conversation dialog over it (ConversationModal, the one every
// conversation opens in), so back - the close button, Escape, or the phone's own back gesture - goes
// back one layer at a time: conversation, list, page. The conversation's layer keeps its own entry.
//
// The conversations are the drawer's own (panelSessions), in the order the drawer last had them,
// so the same three show up in the same order on both. Above them, the agent's start state as the drawer says it
// (multi-user phase 3, design review 4.2), and a conversation opened while it is not up shows that in its body.
import { installState } from '../install-state';
import {
  Box, Divider, Row, Spacer, Stack, UiActionSheet, UiButton, UiDot, UiIcon, UiIconButton, UiInput, UiModal, UiSkeleton, UiSplitButton, UiStatusLine, UiText,
} from '../ui';
import SetupAction from './setup/SetupAction.vue';
import AgentStateBody from './agent/AgentStateBody.vue';
import {
  agentNow, agentPress, agentWake, readAgent, whenAgentUp,
} from '../agent-now';
import { agentStartView, agentStartBody } from '../agent-start.mjs';
import PodTerminal from './PodTerminal';
import ConversationModal from './ConversationModal.vue';
import { CLI_CHOICES, NEW_CONVERSATION_CHOICES } from '../agent-clis.mjs';
import NewConversationModal from './NewConversationModal.vue';
import { focusConversation } from '../chat-focus';
import { readPrefs } from '../prefs';
import {
  agentSessions, panelSessions, startAgentSession, renameAgentSession, endAgentSession, forkAgentSession,
} from '../agent';
import { conversationLabel } from '../conversation-id.mjs';
import { ensureAgentCredential } from '../credential';
import { requireSetup } from '../setup-status';
import { arrange, readDrawerState } from '../drawer';
import { readKept, writeKept } from '../page-memory.mjs';
import { historyEntryIs, historyEntryMark, historyEntryState } from '../history-entry.mjs';

/** How often the dots re-read what each conversation is doing; the drawer's own beat. */
const STATES_POLL_MS = 12_000;

/** The marker this component's history entries carry, so a pop can tell they are its own. */
const HISTORY_KEY = 'devConversations';

export default {
  name: 'GlobalConversations',

  components: {
    AgentStateBody, Box, ConversationModal, Divider, NewConversationModal, PodTerminal, Row, SetupAction, Spacer, Stack, UiActionSheet, UiButton, UiDot, UiIcon, UiIconButton, UiInput, UiModal, UiSkeleton, UiSplitButton, UiStatusLine, UiText,
  },

  props: {
    /** Opened from the title-bar button: jump straight into the last-used chat, and close straight back to the page. */
    resumeLast: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['close'],

  data() {
    return {
      agentNow,
      sessions:   [],
      loading:    true,
      /** How many rows the list had last time (page-memory.mjs): the rows held while it is read, so New conversation stays put. */
      lastCount:  Math.min(8, Number(readKept('conversations-count')) || 3),
      error:      '',
      /** Which CLI the plain press of "New conversation" uses; '' reads as claude. */
      defaultCli: '',
      /** The new-conversation dialog, open (NewConversationModal). */
      choosing:   false,
      starting:   false,
      /** The conversation being forked, by id, while its copy is being made. */
      forking:    '',
      /** The conversation being renamed in its row, and the text so far. */
      renaming:   '',
      draft:      '',
      /** The conversation open over the list, by id, or '' for none. */
      chat:             '',
      /** Opened directly into a chat from the title bar; closing the chat returns straight to the page in 1 tap. */
      resumedDirectly:  false,
      /** Whether resumeLast has already run for this mount. */
      resumedOnce:      false,
      /** Quick conversation switcher bottom sheet open over the active chat. */
      switching:        false,
      /** Whether the list's layer has an entry in history: 0 or 1 (the conversation's is ConversationModal's). */
      entries:    0,
      /** The mark the list's entry was pushed with (history-entry.mjs): the key alone is also on the entries a reload left. */
      entryMark:  '',
      /** Quietly retrying the agent credential after a transient failure once session reads succeed. */
      retryingIdentity: false,
      timer:      null,
    };
  },

  computed: {
    CLI_CHOICES:              () => CLI_CHOICES,
    NEW_CONVERSATION_CHOICES: () => NEW_CONVERSATION_CHOICES,

    /** What a row offers: the same set the drawer's tab and the workspace card carry. */
    ACTIONS: () => [
      { id: 'open', label: 'Open', icon: 'icon-chevron-right', what: 'Open this conversation' },
      { id: 'rename', label: 'Rename', icon: 'icon-edit', what: 'Give this conversation a name' },
      { id: 'fork', label: 'Fork', icon: 'icon-copy', what: 'Carry on from here in a new conversation' },
      { id: 'close', label: 'End', icon: 'icon-close', what: 'End this conversation' },
    ],

    /**
     * The drawer's start line (review 4.2): an administrator also reads the pod's own words, as the shell answered
     * (installState), since isAdminUser throws until the shell's schemas load (N=45's page rig).
     */
    agentLine() {
      return agentStartView(this.agentNow.agent, { now: this.agentNow.now, admin: installState.admin === true, pressed: this.agentNow.pressed });
    },

    agentBody() {
      return agentStartBody(this.agentNow.agent, { now: this.agentNow.now, pressed: this.agentNow.pressed });
    },

    /** Own active conversations (excluding ended shared-workspace transcripts). */
    activeSessions() {
      return this.sessions.filter((s) => !s?.endedByShare);
    },

    /** Ended shared-workspace transcripts grouped under exact N2.8 Divider labels. */
    endedShareGroups() {
      const map = new Map();

      for (const s of this.sessions) {
        const info = s?.endedByShare;

        if (!info) {
          continue;
        }
        const kind = info.kind || 'removed';
        const owner = String(info.ownerName || info.ownerDisplayName || 'The owner').trim() || 'The owner';
        const key = `${ kind }::${ owner }`;
        let label = `Ended when ${ owner } removed you`;

        if (kind === 'downgraded') {
          label = `Ended when ${ owner } made you a viewer`;
        } else if (kind === 'owner-removed') {
          label = `Ended when ${ owner } lost access`;
        }
        if (!map.has(key)) {
          map.set(key, { key, kind, owner, label, sessions: [] });
        }
        map.get(key).sessions.push(s);
      }

      return [...map.values()];
    },

    /** Looked up fresh, so a refresh that replaces the list cannot strand the open one. */
    chatSession() {
      return this.sessions.find((s) => s.id === this.chat) || null;
    },

    /** Items for the in-chat quick switcher sheet: active chats + New + Manage. */
    switchItems() {
      const stateWord = { working: 'Working', input: 'Waiting for you', finished: 'Done' };
      const rows = this.activeSessions.map((s) => ({
        id:          `chat:${ s.id }`,
        label:       s.title || 'Conversation',
        description: stateWord[s.state] || '',
      }));

      if (rows.length) {
        rows.push({ id: '__div__', divider: true });
      }
      rows.push({ id: '__new__', label: 'New conversation', icon: 'icon-plus' });
      rows.push({ id: '__manage__', label: 'Manage conversations', icon: 'icon-edit' });

      return rows;
    },
  },

  mounted() {
    readPrefs().then((prefs) => {
      this.defaultCli = prefs.cli || '';
    }).catch(() => {});
    window.addEventListener('popstate', this.onPop);
    this.push();
    agentWake().catch(() => undefined);
    this.refresh();
    this.timer = setInterval(() => this.pollStates(), STATES_POLL_MS);
  },

  beforeUnmount() {
    window.removeEventListener('popstate', this.onPop);
    clearInterval(this.timer);
  },

  methods: {
    /** "Try again", from the start line or a conversation's body. */
    agentPick(row) {
      if (row?.id === 'start') {
        agentPress('start').then(() => readAgent(true)).catch(() => undefined);
      }
    },

    // -----------------------------------------------------------------------
    // Layers, and the back gesture
    //
    // Each layer - the list, then a conversation over it - puts an entry in history as it
    // opens, so Android's back button and iOS's edge swipe close the top one rather than leaving
    // the page from under both. Every way out goes through history while there is an entry to
    // go back through, and `onPop` does the closing, so there is one path for all of them.
    // -----------------------------------------------------------------------

    push() {
      try {
        // Over the state under it (vue-router keeps its position there and reads it back), marked as this entry alone.
        const mark = historyEntryMark('conversations');

        history.pushState(historyEntryState(history.state, HISTORY_KEY, mark), '');
        this.entryMark = mark;
        this.entries += 1;
      } catch {
        // No entry: the layer still opens, and closes by its button and Escape alone.
      }
    },

    /** A pop that went past the list's own entry closes the list; the conversation's entry going is ConversationModal's. */
    onPop() {
      if (historyEntryIs(history.state, HISTORY_KEY, this.entryMark)) {
        return;
      }
      if (this.entries) {
        this.entries -= 1;
      }
      this.$emit('close');
    },

    /** Close the list: back through its history entry if it has one, directly if not. */
    back() {
      if (this.entries >= 1) {
        history.back();

        return;
      }
      this.$emit('close');
    },

    /** The conversation's dialog went (back, ×, Escape, or another conversation took its place): the list is under it. */
    closeChat() {
      this.switching = false;
      this.chat = '';
      writeKept('conversations-chat', '', 'session');
      if (this.resumedDirectly) {
        this.resumedDirectly = false;
        this.back();
      }
    },

    /** Handle a pick from the in-chat conversation switcher sheet. */
    pickSwitch(id) {
      this.switching = false;
      if (id === '__new__') {
        this.startNew(this.defaultCli);

        return;
      }
      if (id === '__manage__') {
        this.resumedDirectly = false;
        this.chat = '';
        writeKept('conversations-chat', '', 'session');

        return;
      }
      if (id.startsWith('chat:')) {
        const target = this.sessions.find((s) => s.id === id.slice(5));

        if (target) {
          this.open(target);
        }
      }
    },

    // -----------------------------------------------------------------------
    // The conversations
    // -----------------------------------------------------------------------

    async refresh() {
      this.loading = true;
      this.error = '';
      try {
        // Before the list, for the reason AgentPanel gives: a pane started before the pod has
        // this person's kubeconfig runs as nobody. Not fatal, and said rather than refused.
        await ensureAgentCredential().catch((e) => {
          this.error = `The agent has no Rancher identity: ${ e?.message || e }`;
        });
        this.sessions = arrange(await panelSessions(), readDrawerState().order || []);
        this.recoverIdentity();
        writeKept('conversations-count', String(this.sessions.length));
        // The conversation open over the list before this tab was reloaded, opened again while it lasts.
        const kept = readKept('conversations-chat', 'session');

        if (kept && !this.chat && this.sessions.some((s) => s.id === kept)) {
          this.open({ id: kept });
        } else if (this.resumeLast && !this.resumedOnce && !this.chat) {
          this.resumedOnce = true;
          const last = readKept('conversations-last-chat');
          const target = this.sessions.find((s) => s.id === last) || this.activeSessions[0];

          if (target) {
            this.resumedDirectly = true;
            this.open(target);
          }
        }
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.loading = false;
      }
    },

    /** The dots only; adding and removing rows is refresh's, so nothing moves under a thumb. */
    async pollStates() {
      // Nothing read while the tab is hidden, as the drawer's own beat (AgentPanel.vue).
      if (this.loading || document.visibilityState === 'hidden') {
        return;
      }
      let fresh;

      try {
        fresh = await agentSessions();
      } catch {
        return;
      }
      const now = new Map(fresh.map((s) => [s.id, s]));

      this.sessions = this.sessions.map((s) => {
        const at = now.get(s.id);

        // No state is dev-api not having said (agentSessions): the dot keeps what it had.
        return at ? { ...s, title: this.renaming === s.id ? s.title : at.title, state: at.state ?? s.state, cli: at.cli || s.cli } : { ...s, state: 'none' };
      });
      this.recoverIdentity();
    },

    /** Retry the agent credential quietly once network reads succeed so a transient mobile error does not stick. */
    recoverIdentity() {
      if (this.retryingIdentity || !this.error.startsWith('The agent has no Rancher identity:')) {
        return;
      }
      this.retryingIdentity = true;
      ensureAgentCredential({ force: false }).then(() => {
        if (this.error.startsWith('The agent has no Rancher identity:')) {
          this.error = '';
        }
      }).catch(() => {}).finally(() => {
        this.retryingIdentity = false;
      });
    },

    open(session) {
      this.renaming = '';
      this.chat = session.id;
      writeKept('conversations-last-chat', session.id);
      writeKept('conversations-chat', session.id, 'session');
      // Opened - new, forked or picked from the list - is somewhere to type: the cursor goes in its box.
      focusConversation(session.id);
    },

    act(session, what) {
      if (what === 'rename') {
        this.renaming = session.id;
        this.draft = session.title || '';
        this.$nextTick(() => {
          const box = this.$refs.renameInput;

          (Array.isArray(box) ? box[0] : box)?.focus();
        });

        return;
      }
      if (what === 'fork') {
        this.fork(session);

        return;
      }
      if (what === 'close') {
        this.end(session);

        return;
      }
      this.open(session);
    },

    /** A new conversation, opened at once: on a phone the list is only the way to one. */
    async startNew(cli = '', launch = {}) {
      if (cli === 'choose') {
        this.choosing = true;

        return;
      }
      if (this.starting) {
        return;
      }
      // ── onboarding: the coding agent, asked for here if it is not set up ──
      if (!await requireSetup(['agent'], 'A new conversation starts with your coding agent.')) {
        return;
      }
      // ── end onboarding ──
      this.starting = true;
      this.error = '';
      try {
        // Made once the agent's pod answers: while it starts, its start state is drawn above the list and the press waits.
        const id = await whenAgentUp(() => startAgentSession('panel', '', { ...launch, cli: typeof cli === 'string' ? cli : '' }));
        const session = {
          id, title: conversationLabel(id), state: 'none', cli: cli === 'claude' ? '' : cli
        };

        this.choosing = false;

        this.sessions = [...this.sessions, session];
        this.open(session);
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.starting = false;
      }
    },

    async fork(session) {
      if (this.forking) {
        return;
      }
      this.forking = session.id;
      this.error = '';
      try {
        // Not gated on setup: a fork continues a conversation whose CLI already ran (see WorkspaceRail's fork).
        const id = await forkAgentSession(session);

        await this.refresh();
        const copy = this.sessions.find((s) => s.id === id);

        if (copy) {
          this.open(copy);
        }
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.forking = '';
      }
    },

    async end(session) {
      this.sessions = this.sessions.filter((s) => s.id !== session.id);
      try {
        await endAgentSession(session.id);
      } catch (e) {
        this.error = e?.message || String(e);
      }
    },

    stateTone(state) {
      if (state === 'working') {
        return 'working';
      }
      if (state === 'input') {
        return 'asking';
      }
      if (state === 'finished') {
        return 'done';
      }

      return 'muted';
    },

    async saveRename(session) {
      const title = this.draft.trim();

      this.renaming = '';
      if (!title || title === session.title) {
        return;
      }
      session.title = title;
      try {
        await renameAgentSession(session.id, title);
      } catch (e) {
        this.error = e?.message || String(e);
      }
    },
  },
};
</script>

<template>
  <UiModal
    size="large"
    :padded="true"
    title="Conversations"
    @close="back"
  >
    <Stack gap="3">
        <Stack
          v-if="agentLine"
          gap="3"
          data-testid="conversations-start-state"
          :data-state="agentLine.state"
        >
          <UiStatusLine
            :state="agentLine.glyph"
            :strong="agentLine.glyph === 'error'"
          >
            {{ agentLine.text }}
            <template
              v-if="agentLine.quote"
              #quote
            >
              {{ agentLine.quote }}
            </template>
            <template
              v-if="agentLine.fix"
              #fix
            >
              {{ agentLine.fix }}
            </template>
          </UiStatusLine>
          <SetupAction
            v-if="agentLine.action"
            :face="agentLine.action"
            :about="agentLine.text"
            :busy="!!agentNow.pressing"
            testid="conversations-try-again"
            @pick="agentPick({ id: $event })"
          />
        </Stack>
        <UiText
          v-if="error"
          as="p"
          size="sm"
          tone="error"
        >
          {{ error }}
        </UiText>
        <!-- The rows' places while the agent pod is read, as many as last time, so the list lands where they stood. -->
        <Stack
          v-if="loading && !sessions.length"
          gap="3"
          aria-busy="true"
          data-testid="conversations-loading"
        >
          <UiSkeleton
            v-for="n in lastCount"
            :key="n"
            size="control"
            width="100%"
          />
        </Stack>
        <UiText
          v-else-if="!activeSessions.length && !endedShareGroups.length"
          as="p"
          size="sm"
          tone="muted"
        >
          No conversations yet. Start one below.
        </UiText>
        <Row
          v-for="s in activeSessions"
          :key="s.id"
          gap="2"
          align="center"
        >
          <template v-if="renaming === s.id">
            <UiInput
              ref="renameInput"
              v-model="draft"
              :aria-label="`Rename ${ s.title || 'conversation' }`"
              @keyup.enter="saveRename(s)"
              @keydown.esc.stop="renaming = ''"
            />
            <UiButton
              variant="secondary"
              @click="saveRename(s)"
            >
              Save
            </UiButton>
          </template>
          <UiSplitButton
            v-else
            variant="secondary"
            block
            :label="s.title || 'Conversation'"
            :options="ACTIONS"
            :disabled="forking === s.id"
            value="open"
            @pick="(what) => act(s, what)"
          >
            <Row
              gap="2"
              align="center"
              fill
            >
              <UiDot :tone="stateTone(s.state)" />
              <UiText truncate>
                {{ s.title || 'Conversation' }}
              </UiText>
              <Spacer />
              <UiIcon
                :name="forking === s.id ? 'icon-spinner' : 'icon-chevron-right'"
                :spin="forking === s.id"
                size="sm"
                tone="muted"
              />
            </Row>
          </UiSplitButton>
        </Row>
        <UiSplitButton
          variant="secondary"
          block
          label="New conversation"
          :value="defaultCli"
          :options="NEW_CONVERSATION_CHOICES"
          :disabled="starting"
          @pick="startNew"
        >
          <Row
            gap="2"
            align="center"
          >
            <UiIcon
              :name="starting ? 'icon-spinner' : 'icon-plus'"
              :spin="starting"
              size="sm"
            />
            <UiText>New conversation</UiText>
          </Row>
      </UiSplitButton>
      <Stack
        v-for="group in endedShareGroups"
        :key="group.key"
        gap="2"
        :data-testid="`ended-share-group-${ group.kind }`"
      >
        <Divider :label="group.label" />
        <Row
          v-for="s in group.sessions"
          :key="s.id"
          gap="2"
          align="center"
        >
          <UiSplitButton
            variant="secondary"
            block
            :label="`Read ${ s.title || 'conversation' }`"
            :options="[{ id: 'read', label: 'Read' }]"
            :menu="[]"
            value="read"
            :data-testid="`ended-share-conv-${ s.id }`"
            @run="open(s)"
            @pick="open(s)"
          >
            <Row
              gap="2"
              align="center"
              fill
            >
              <UiText truncate>
                {{ s.title || 'Conversation' }}
              </UiText>
              <Spacer />
              <UiText
                size="sm"
                tone="muted"
              >
                Read
              </UiText>
            </Row>
          </UiSplitButton>
        </Row>
      </Stack>
    </Stack>
  </UiModal>
  <NewConversationModal
    v-if="choosing"
    :initial-cli="defaultCli"
    :busy="starting"
    @start="(asked) => startNew(asked.cli, asked)"
    @close="choosing = false"
  />
  <ConversationModal
    v-if="chatSession"
    :title="chatSession.title || 'Conversation'"
    @close="closeChat"
  >
    <AgentStateBody
      v-if="agentBody"
      :body="agentBody"
      :busy="!!agentNow.pressing"
      @pick="agentPick"
    />
    <PodTerminal
      v-else
      :key="chatSession.id"
      :session="chatSession.id"
      :mode="chatSession.cli || ''"
      :read-only="Boolean(chatSession.endedByShare)"
    />
    <template #actions>
      <UiIconButton
        icon="icon-list-flat"
        size="bar"
        aria-label="Switch conversation"
        data-testid="conversation-switch"
        @click="switching = true"
      />
    </template>
  </ConversationModal>
  <UiActionSheet
    v-if="switching && chatSession"
    title="Conversations"
    :items="switchItems"
    :current="`chat:${ chatSession.id }`"
    rows-label="Conversations"
    list
    @pick="pickSwitch"
    @close="switching = false"
  />
</template>
