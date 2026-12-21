<script>
// A machine workspace's page (designs/machines/screens-s1.md, sections 8 to 10): its machine, its terminal tabs and
// + New, and nothing of a pod workspace's rail (spec W3). WorkspaceRail is a pod workspace's stages, pull request,
// review, preview, start and Members; none of them means anything for a folder on a machine, so this draws its own,
// smaller rail around the same strip (ConversationTabbed) instead, and a pod workspace's page is left as it was
// (designs/machines/handoffs/c1.md says why).
//
// A tab is a record of dev-api's (GET /me/machine-workspaces/{name}), not a conversation, so a second browser sees the
// same tabs (T6), and a terminal reattaches to its tmux session on the machine after a reload (T2). The machine's own
// fixes are its sheet's (MachineCard, mode="sheet"), which the page opens; the questions it asks are RemoveMachine's.
import { defineAsyncComponent } from 'vue';
import Tab from '@shell/components/Tabbed/Tab';
import {
  Box, Row, Spacer, Stack, StickyBar, UiActionSheet, UiBanner, UiButton, UiDialog, UiDot, UiEmptyState, UiHeading, UiIcon,
  UiIconButton, UiInput, UiLoading, UiModal, UiSpinner, UiSplitButton, UiText,
} from '../ui';
import ConversationTabbed from '../components/tabbed/ConversationTabbed.vue';
import SMenu from '../components/ui/SMenu.vue';
import MachineTerminal from '../components/machines/MachineTerminal.vue';
import MachineCard from '../components/machines/MachineCard.vue';
import RemoveMachine from '../components/machines/RemoveMachine.vue';
import ask from '../components/ask';
import { NarrowMixin } from '../design/narrow';
import { watch } from '../events';
import { MACHINE_NEW_CHOICES } from '../agent-clis.mjs';
import {
  addMachineTerminal, checkMachine, machinesIn, readMachineWorkspace, removeMachineTerminal, renameMachineTerminal,
} from '../machines-api';
import { machineFolderShown, machineStatus } from '../machine-words.mjs';
import { machinePageActions, machinePageEmpty, machineTerminalCloseQuestion } from '../machine-workspace-page.mjs';
import { BLANK_CLUSTER, DEV_PRODUCT, WORKSPACES_ROUTE } from '../config/constants';

// How often the page reads its workspace again, for tabs opened, renamed or closed in another browser (T6): the
// Workspaces list's own cadence. Not while the tab is hidden.
const READ_MS = 5_000;
// A refused terminal reads the machine again, at most this often, however many tabs were refused at once.
const REREAD_MS = 3_000;
// Only for a machine that is not set up, which a workspace's machine seldom is: loaded when it is.
const AddMachineSheet = defineAsyncComponent(() => import('../components/machines/AddMachineSheet.vue'));

export default {
  name: 'MachineWorkspace',

  components: {
    AddMachineSheet, Box, ConversationTabbed, MachineCard, MachineTerminal, RemoveMachine, Row, SMenu, Spacer, Stack,
    StickyBar, Tab, UiActionSheet, UiBanner, UiButton, UiDialog, UiDot, UiEmptyState, UiHeading, UiIcon, UiIconButton, UiInput,
    UiLoading, UiModal, UiSpinner, UiSplitButton, UiText,
  },

  mixins: [NarrowMixin, ask],

  data() {
    return {
      MACHINE_NEW_CHOICES,
      TAB_MENU:  [{ id: 'rename', label: 'Rename' }, { id: 'close', label: 'Close' }],
      // GET /me/machine-workspaces/{name}'s answer: the workspace, its machine as it is now, and its terminal tabs.
      doc:       null,
      loaded:    false,
      missing:   false,
      readError: '',
      // The person's machines whole (GET /me/machines), for the machine's sheet, its user and its newest state.
      machines:  [],
      shown:     '',
      // The link's tab once it has been shown, so a later read does not take the person back to it.
      focused:   '',
      opening:   false,
      held:      '',
      renaming:  '',
      draft:     '',
      closing:   '',
      checking:  false,
      sheet:     false,
      adding:    false,
      more:      false,
      // A phone's open tab, in its sheet (UiModal); the strip's tabs are rows there.
      phoneTab:  '',
      working:   '',
      said:      null,
      error:     '',
    };
  },

  computed: {
    name() {
      return String(this.$route?.params?.name || '');
    },

    workspace() {
      return this.doc?.workspace || null;
    },

    /**
     * The machine whole when the machines list has it, for its user and its sheet; its state as the page last read the
     * workspace, which it reads every few seconds and again as soon as a terminal is refused.
     */
    machine() {
      const own = this.doc?.machine || null;
      const whole = own && this.machines.find((m) => m.id === own.id);

      return whole ? { ...whole, ...own } : own;
    },

    terminals() {
      return this.doc?.terminals || [];
    },

    folder() {
      return machineFolderShown(this.workspace?.folder, this.machine);
    },

    status() {
      return machineStatus(this.machine);
    },

    /** One phrase, `Not answering: timed out`: the detail says why the word is so, so it reads as part of it. */
    stateWords() {
      const { word, detail } = this.status;

      return detail ? `${ word }: ${ detail.charAt(0).toLowerCase() }${ detail.slice(1) }` : word;
    },

    actions() {
      return machinePageActions(this.machine);
    },

    empty() {
      return machinePageEmpty(this.machine, this.folder);
    },

    /** Its words while Check again runs, which only the machine line says (section 8). */
    signingIn() {
      const name = this.machine?.name || 'the machine';

      return this.machine?.user ? `Signing in to ${ name } as ${ this.machine.user }…` : `Signing in to ${ name }…`;
    },

    /** A link's `?open=conversation&focus=<id>` (machineConversationRoute): the tab it names, once the page has it. */
    focus() {
      return this.$route?.query?.open === 'conversation' ? String(this.$route.query.focus || '') : '';
    },

    shownTab() {
      return this.terminals.find((t) => t.tab === this.shown) || null;
    },

    phoneOpen() {
      return this.terminals.find((t) => t.tab === this.phoneTab) || null;
    },
  },

  watch: {
    name() {
      this.doc = null;
      this.loaded = false;
      this.read();
    },

    terminals(list, old) {
      if (this.focus && this.focus !== this.focused && list.some((t) => t.tab === this.focus)) {
        this.focused = this.focus;
        this.show(this.focus);
      } else if (!list.some((t) => t.tab === this.shown)) {
        // The shown tab was closed, here or in another browser: the one that took its place, as a browser's tabs do.
        const at = (old || []).findIndex((t) => t.tab === this.shown);
        const next = at >= 0 ? list[Math.min(at, list.length - 1)] : list[0];

        this.shown = next ? next.tab : '';
      }
      if (this.phoneTab && !list.some((t) => t.tab === this.phoneTab)) {
        this.phoneTab = '';
      }
    },
  },

  created() {
    this.read();
  },

  mounted() {
    this.stopMachines = watch('/me/machines', (doc) => {
      this.machines = machinesIn(doc);
    }, { every: 15_000 });
    this.timer = setInterval(() => {
      if (!document.hidden) {
        this.read();
      }
    }, READ_MS);
  },

  beforeUnmount() {
    this.stopMachines?.();
    clearInterval(this.timer);
  },

  methods: {
    async read() {
      const name = this.name;

      try {
        const doc = await readMachineWorkspace(name);

        if (name !== this.name) {
          return;
        }
        this.doc = doc;
        this.missing = !doc?.workspace || !doc?.machine;
        this.readError = '';
      } catch (e) {
        if (name !== this.name) {
          return;
        }
        if ([403, 404].includes(Number(e?.status))) {
          this.missing = true;
          this.doc = null;
        } else {
          // What was read stays on show: the terminals keep working while dev-api does not answer.
          this.readError = `Workbench could not read ${ name }. It tries again by itself.`;
        }
      } finally {
        this.loaded = true;
      }
    },

    /** A terminal refused for the machine's sake: the machine the page holds is out of date, so read it again. */
    reread() {
      const now = Date.now();

      if (now - (this.rereadAt || 0) < REREAD_MS) {
        return;
      }
      this.rereadAt = now;
      this.read();
    },

    show(tab) {
      this.shown = tab;
      this.$nextTick(() => this.$refs.tabs?.select?.(tab));
    },

    onTab({ tab }) {
      if (tab?.name) {
        this.shown = tab.name;
      }
    },

    goToWorkspaces() {
      this.$router.push({ name: WORKSPACES_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } });
    },

    /** + New: a terminal tab, opened whatever the machine's state, which its box then says (section 9). */
    async newTerminal() {
      if (this.opening || !this.workspace) {
        return;
      }
      this.opening = true;
      this.held = '';
      try {
        const terminal = await addMachineTerminal(this.workspace.name);

        if (terminal?.tab) {
          if (!this.terminals.some((t) => t.tab === terminal.tab)) {
            this.doc = { ...this.doc, terminals: [...this.terminals, terminal] };
          }
          if (this.narrow) {
            this.phoneTab = terminal.tab;
          } else {
            this.show(terminal.tab);
          }
        }
      } catch (e) {
        // At the cap, dev-api's own words: "40 terminals are open. Close one to open another."
        this.held = e?.message || String(e);
      } finally {
        this.opening = false;
      }
    },

    startRename(terminal) {
      this.renaming = terminal.tab;
      this.draft = terminal.title;
      this.$nextTick(() => {
        const input = this.$refs.renameInput;

        (Array.isArray(input) ? input[0] : input)?.focus?.();
      });
    },

    async saveRename(terminal) {
      if (this.renaming !== terminal.tab) {
        return;
      }
      const title = this.draft.trim();

      this.renaming = '';
      if (!title || title === terminal.title) {
        return;
      }
      const was = terminal.title;

      this.retitle(terminal.tab, title);
      try {
        await renameMachineTerminal(this.workspace.name, terminal.tab, title);
      } catch (e) {
        this.retitle(terminal.tab, was);
        this.error = `${ was }: ${ e?.message || e }`;
      }
    },

    retitle(tab, title) {
      this.doc = { ...this.doc, terminals: this.terminals.map((t) => (t.tab === tab ? { ...t, title } : t)) };
    },

    /** Close a tab: its tmux session ends. Asked first only when a program other than the shell runs in it (T5). */
    async close(terminal) {
      if (this.closing) {
        return;
      }
      const question = machineTerminalCloseQuestion(terminal);

      if (question && !(await this.askQuestion(question))) {
        return;
      }
      this.closing = terminal.tab;
      try {
        await removeMachineTerminal(this.workspace.name, terminal.tab);
        this.doc = { ...this.doc, terminals: this.terminals.filter((t) => t.tab !== terminal.tab) };
      } catch (e) {
        this.error = `${ terminal.title }: ${ e?.message || e }`;
      } finally {
        this.closing = '';
      }
    },

    termOf(tab) {
      return this.terminals.find((t) => t.tab === tab) || null;
    },

    onTabAction(terminal, id) {
      if (id === 'rename') {
        this.startRename(terminal);
      } else if (id === 'close') {
        this.close(terminal);
      } else if (id === 'open') {
        this.phoneTab = terminal.tab;
      }
    },

    /** The page's split button, its caret, and a terminal box's button: machinePageActions' ids. */
    async act(id) {
      this.more = false;
      if (id === 'check') {
        return this.check();
      }
      if (id === 'remove') {
        return this.removeWorkspace();
      }
      if (['open', 'key', 'password', 'compare'].includes(id)) {
        if (this.machine?.state === 'new') {
          this.adding = true;
        } else {
          this.sheet = true;
        }
      }
    },

    async check() {
      if (this.checking || !this.machine) {
        return;
      }
      this.checking = true;
      try {
        await checkMachine(this.machine.id);
      } catch (e) {
        this.error = `${ this.machine.name }: ${ e?.message || e }`;
      } finally {
        this.checking = false;
        this.read();
      }
    },

    async removeWorkspace() {
      try {
        if (await this.$refs.machineAsk?.removeWorkspace(this.workspace, this.machine)) {
          this.goToWorkspaces();
        }
      } catch (e) {
        this.error = `${ this.workspace.name }: ${ e?.message || e }`;
      }
    },

    /** The sheet's fixes that ask first (MachineCard, `act`), as the footer answers them (DevSidebar, machineAct). */
    async sheetAct(id) {
      const machine = this.machine;
      const asker = this.$refs.machineAsk;

      try {
        if (id === 'finish') {
          this.sheet = false;
          this.adding = true;
        } else if (id === 'remove') {
          this.sheet = false;
          if (await asker?.removeMachine(machine)) {
            this.goToWorkspaces();
          }
        } else if (id === 'trust') {
          await asker?.trust(machine);
        } else if (id === 'use-key') {
          this.working = 'use-key';
          const said = await asker?.useKey(machine);

          if (said) {
            this.said = said;
          }
        }
      } catch (e) {
        this.error = `${ machine.name }: ${ e?.message || e }`;
      } finally {
        this.working = '';
        this.read();
      }
    },
  },
};
</script>

<template>
  <UiLoading v-if="!loaded" />
  <!-- The page a pod workspace shows for one that isn't here or isn't yours: the same words for both, and here for a
       machine that has gone with its workspaces too. -->
  <Box
    v-else-if="missing || !workspace"
    pad="5"
    fill
  >
    <UiEmptyState
      icon="icon-folder"
      title="You can't open this workspace"
      description="It isn't here, or it isn't yours."
      fill
      data-testid="workspace-cant-open"
    >
      <template #actions>
        <UiSplitButton
          variant="primary"
          :options="[{ id: 'workspaces', label: 'Go to your workspaces', icon: 'icon-folder' }]"
          label="Go to your workspaces"
          testid="workspace-cant-open-go"
          @pick="goToWorkspaces"
        >
          Go to your workspaces
        </UiSplitButton>
      </template>
    </UiEmptyState>
  </Box>
  <Stack
    v-else
    gap="3"
    fill
    data-testid="machine-workspace"
  >
    <UiBanner
      v-if="readError"
      color="error"
      :label="readError"
    />
    <UiBanner
      v-if="error"
      color="error"
      :label="error"
      closable
      @close="error = ''"
    />
    <UiHeading :level="1">
      {{ workspace.name }}
    </UiHeading>
    <Row
      gap="3"
      align="center"
      wrap
    >
      <Row
        gap="2"
        align="center"
        wrap
        data-testid="machine-workspace-line"
      >
        <UiSpinner
          v-if="checking || status.glyph === 'spinner'"
          size="sm"
        />
        <UiDot
          v-else
          :tone="status.tone"
        />
        <UiText>{{ machine.name }}</UiText>
        <UiText
          v-if="checking"
          tone="waiting"
        >
          {{ signingIn }}
        </UiText>
        <UiText
          v-else-if="status.word"
          :tone="status.tone"
        >
          {{ stateWords }}
        </UiText>
        <UiText tone="muted">
          {{ folder }}
        </UiText>
      </Row>
      <Spacer v-if="!narrow" />
      <UiSplitButton
        v-if="!narrow"
        :variant="actions.fix ? 'primary' : 'secondary'"
        :options="[actions.face]"
        :menu="actions.caret"
        :label="actions.face.label"
        :busy="checking && actions.face.id === 'check'"
        testid="machine-workspace-action"
        :more-label="`More for ${ workspace.name }`"
        @pick="act"
      >
        {{ actions.face.label }}
      </UiSplitButton>
    </Row>

    <!-- A phone: the tabs are rows, each opening its terminal in a sheet, as a pod workspace's conversations are. -->
    <Stack
      v-if="narrow"
      gap="3"
      role="list"
      aria-label="Terminals"
    >
      <Row
        v-for="terminal in terminals"
        :key="terminal.tab"
        gap="2"
        align="center"
        role="listitem"
      >
        <template v-if="renaming === terminal.tab">
          <UiInput
            ref="renameInput"
            v-model="draft"
            type="text"
            :aria-label="`Rename ${ terminal.title }`"
            @keyup.enter="saveRename(terminal)"
            @keyup.esc="renaming = ''"
          />
          <UiButton
            variant="secondary"
            @click="saveRename(terminal)"
          >
            Save
          </UiButton>
        </template>
        <UiSplitButton
          v-else
          variant="secondary"
          block
          :label="terminal.title"
          testid="machine-terminal-row-phone"
          :options="[{ id: 'open', label: terminal.title }, ...TAB_MENU]"
          :disabled="closing === terminal.tab"
          value="open"
          @pick="(id) => onTabAction(terminal, id)"
        >
          <Row
            gap="2"
            align="center"
            fill
          >
            <UiIcon
              name="icon-terminal"
              size="sm"
            />
            <UiText truncate>
              {{ terminal.title }}
            </UiText>
            <Spacer />
            <UiIcon
              :name="closing === terminal.tab ? 'icon-spinner' : 'icon-chevron-right'"
              :spin="closing === terminal.tab"
              size="sm"
              tone="muted"
            />
          </Row>
        </UiSplitButton>
      </Row>
      <UiSplitButton
        variant="secondary"
        block
        label="New terminal"
        testid="machine-terminal-new-phone"
        :options="MACHINE_NEW_CHOICES"
        :disabled="opening"
        @pick="newTerminal"
      >
        <Row
          gap="2"
          align="center"
        >
          <UiIcon
            :name="opening ? 'icon-spinner' : 'icon-plus'"
            :spin="opening"
            size="sm"
          />
          <UiText>New terminal</UiText>
        </Row>
      </UiSplitButton>
      <UiText
        v-if="held"
        size="sm"
        tone="muted"
        data-testid="rail-start-held-phone"
      >
        {{ held }}
      </UiText>
    </Stack>

    <Box
      v-else
      as="section"
      fill
      bordered
      radius="ctl"
      tone="raised"
      clip
      min-height="320px"
      :aria-label="`Terminals on ${ machine.name }`"
    >
      <ConversationTabbed
        ref="tabs"
        flat
        :default-tab="shown"
        @changed="onTab"
      >
        <template #tab-header="{ tab }">
          <Row
            v-if="termOf(tab.name)"
            gap="2"
            align="center"
            data-testid="machine-terminal-tab"
            :data-tab="tab.name"
          >
            <UiInput
              v-if="renaming === tab.name"
              ref="renameInput"
              v-model="draft"
              type="text"
              :aria-label="`Rename ${ termOf(tab.name).title }`"
              @click.stop
              @mousedown.stop
              @keydown.enter.stop.prevent="saveRename(termOf(tab.name))"
              @keydown.esc.stop.prevent="renaming = ''"
              @keydown.stop
              @focusout="saveRename(termOf(tab.name))"
            />
            <template v-else>
              <UiIcon
                name="icon-terminal"
                size="sm"
              />
              <UiText
                size="md"
                truncate
                :title="termOf(tab.name).title"
              >
                {{ termOf(tab.name).title }}
              </UiText>
              <SMenu
                :items="TAB_MENU"
                @select="(id) => onTabAction(termOf(tab.name), id)"
              >
                <template #toggle="{ open, toggle }">
                  <UiIconButton
                    :icon="closing === tab.name ? 'icon-spinner icon-spin' : 'icon-chevron-down'"
                    :aria-label="`Actions for ${ termOf(tab.name).title }`"
                    size="sm"
                    :disabled="closing === tab.name"
                    data-testid="machine-terminal-tab-menu"
                    :aria-expanded="open ? 'true' : 'false'"
                    aria-haspopup="menu"
                    @click.stop.prevent="toggle"
                    @mousedown.stop
                  />
                </template>
              </SMenu>
            </template>
          </Row>
        </template>
        <template #tab-row-extras>
          <Box>
            <UiSplitButton
              label="New terminal"
              testid="machine-terminal-new"
              :options="MACHINE_NEW_CHOICES"
              :disabled="opening"
              @pick="newTerminal"
            >
              <UiSpinner
                v-if="opening"
                size="sm"
              />
              <UiIcon
                v-else
                name="icon-plus"
                size="sm"
              />
              <UiText size="md">
                New
              </UiText>
            </UiSplitButton>
          </Box>
          <UiText
            v-if="held"
            size="sm"
            tone="muted"
            truncate
            data-testid="rail-start-held"
          >
            {{ held }}
          </UiText>
        </template>
        <Tab
          v-for="(terminal, i) in terminals"
          :key="terminal.tab"
          :name="terminal.tab"
          :label="terminal.title"
          :weight="terminals.length - i"
        >
          <!-- Every tab's terminal stays attached while another is on show, as a browser's tabs do. -->
          <MachineTerminal
            :workspace="workspace.name"
            :tab="terminal.tab"
            :machine="machine"
            @fix="act"
            @refused="reread"
          />
        </Tab>
      </ConversationTabbed>
      <UiEmptyState
        v-if="!terminals.length"
        icon="icon-terminal"
        :title="empty.title"
        :description="empty.text"
        fill
        data-testid="machine-workspace-empty"
      />
    </Box>

    <!-- Takes the room the rows leave, so the bar is at the foot of the screen, as a phone's actions are. -->
    <Spacer v-if="narrow" />
    <StickyBar
      v-if="narrow"
      edge="bottom"
      role="group"
      :aria-label="`Actions for ${ workspace.name }`"
    >
      <UiSplitButton
        :variant="actions.fix ? 'primary' : 'secondary'"
        block
        :options="[actions.face]"
        :menu="actions.caret"
        :label="actions.face.label"
        :busy="checking && actions.face.id === 'check'"
        more-sheet
        :more-label="`More for ${ workspace.name }`"
        testid="machine-workspace-action-phone"
        @pick="act"
        @more="more = true"
      >
        {{ actions.face.label }}
      </UiSplitButton>
    </StickyBar>
    <UiActionSheet
      v-if="more"
      :title="workspace.name"
      :items="actions.caret"
      @pick="act"
      @close="more = false"
    />

    <UiModal
      v-if="narrow && phoneOpen"
      :title="phoneOpen.title"
      size="large"
      fill
      @close="phoneTab = ''"
    >
      <MachineTerminal
        :workspace="workspace.name"
        :tab="phoneOpen.tab"
        :machine="machine"
        @fix="act"
        @refused="reread"
      />
    </UiModal>

    <RemoveMachine
      ref="machineAsk"
      @changed="read"
    />
    <UiDialog
      v-if="asking"
      v-bind="asking.question"
      data-testid="machine-workspace-dialog"
      @confirm="asking.answer(true)"
      @cancel="asking.answer(false)"
    />
    <MachineCard
      v-if="sheet && machine && machine.user"
      mode="sheet"
      :machine="machine"
      :working="working"
      :said="said"
      @act="sheetAct"
      @changed="read"
      @close="sheet = false"
    />
    <AddMachineSheet
      v-if="adding && machine"
      :machine="machine"
      :machines="machines"
      @changed="read"
      @close="adding = false"
    />
  </Stack>
</template>
