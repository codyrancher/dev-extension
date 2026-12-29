<script>
// A workspace's Static site and Tools links, and the sheet each opens.
//
// A leased (`lte-`) workspace holds the work and runs nothing: a storybook, a Rancher and the tools of a person's own
// are attached while the work needs them and released when it does not.
//
// Every button here is one call to dev-api, which is also what the agent's `tools` command
// calls. So a dev server attached from a conversation appears on this list, and one released
// here is gone for the agent too; there is no second path that can drift.
import {
  workspaceTools, startTool, stopTool, renewTool, adminStopUserTool, isUserToolKind, toolHref, toolLogsHref, toolShut, toolState, TOOLS, TOOLS_SHOWN
} from '../tools';
import { DEFAULT_LEASE_MINUTES } from '../config/constants';
import { promptAgentWith } from '../overlay';
import { hookPromptHelp } from '../hooks/prompt-help.mjs';
import {
  Box, Card, Row, Stack, UiBadge, UiBanner, UiButton, UiCopyButton, UiDialog, UiEmptyState, UiIcon, UiLink, UiLinkAction, UiList, UiListRow, UiModal, UiSplitButton, UiText,
} from '../ui';
import { previewState, agentShares } from '../previews';
import { adminAnswer } from '../admin-hold.mjs';
import {
  STATIC_SHARE_COPY, SHARE_PROMPTS, sharePromptSent, staticSites,
} from '../static-shares.mjs';
import { watch } from '../events';
import { canPauseHere, lineLeft, lineNow, openRoomFor, roomFound, startAnswered } from '../room';
import { ROOM_NONE, roomInLine, roomToolNotice } from '../room-words.mjs';
import RoomAction from './room/RoomAction.vue';
import { pageVisit } from '../visit-gate.mjs';

export default {
  name: 'WorkspaceTools',

  components: {
    Box, Card, RoomAction, Row, Stack, UiBadge, UiBanner, UiButton, UiCopyButton, UiDialog, UiEmptyState, UiIcon, UiLink, UiLinkAction, UiList, UiListRow, UiModal, UiSplitButton, UiText,
  },

  props: {
    /** The workspace's name. */
    workspace: {
      type:     String,
      required: true,
    },

    /**
     * Whether this workspace's stage has nothing to serve - a fix waiting on a reviewer, or one
     * already merged. The dev server is released once when it becomes true, because a webpack
     * compiling for somebody who is not coming back is the most expensive idle thing on the
     * node.
     */
    idleStage: {
      type:    Boolean,
      default: false,
    },

    /** Caller's role on this workspace (`owner`, `collaborator`, `viewer`, `admin`). */
    role: {
      type:    String,
      default: 'owner',
    },

    /** Owner's display name for shared-workspace copy. */
    ownerDisplayName: {
      type:    String,
      default: '',
    },

    /** True when the owner's Workbench access has been removed (§8.4). */
    ownerRemoved: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['notice', 'error', 'prompt'],

  data() {
    return {
      tools:    [],
      busy:     '',
      /** Whether this visit has already released the dev server for a stage that cannot use it. */
      released: false,
      stopTools: null,
      /*
       * The static sites this workspace shares, beside the tools rather than on a tab of their own.
       *
       * A share is not a leased tool - it is an Installation that outlives the lease and has a
       * public address - but it answers the same question the tools row answers, "what can
       * this workspace give me". An agent makes them (agentMade); the dashboard and Storybook
       * Installations of the dashboard-preview App are read too, for a workspace that has one
       * from before the sheet stopped building them (static-shares.mjs).
       */
      shares:   { dashboard: null, storybook: null },
      /** Shares an agent made with the rancher-share App; see agentShares. */
      agentMade: [],
      /** Whether the shares have been read once, so an empty list is not offered prompts before it is known to be empty. */
      sharesRead: false,
      /** The list of them could not be read, which is not that there are none. */
      sharesUnread: false,
      SHARE_PROMPTS,
      STATIC_SHARE_COPY,
      /** Whether the static sites' sheet is open. */
      sharesOpen:     false,
      /** Stacked Tools sheet (?open=tools, design.md §5.6, D14 (a)). */
      toolsSheetOpen: false,
      /** Why the last press in the Tools sheet did not happen, said in the sheet: the page's own banner is behind it. */
      toolError:      '',
      /** Admin stop-with-reason target for a running user tool (`T-9`, `design.md` §8.3). */
      adminStopTarget: null,
      adminStopping:   false,
    };
  },

  computed: {
    isViewer() {
      return this.role === 'viewer' || this.ownerRemoved;
    },

    isAdminOnly() {
      return this.role === 'admin';
    },

    ownerFirstName() {
      const s = String(this.ownerDisplayName || '').trim();

      return s ? s.split(/\s+/)[0] : 'the owner';
    },

    viewerToolsDescription() {
      if (this.ownerRemoved) {
        return `This workspace is read-only while ${ this.ownerFirstName } has no access.`;
      }

      return `Ask ${ this.ownerFirstName } to make you a collaborator if you need to open them.`;
    },

    userToolRows() {
      return (this.tools || []).filter((t) => t && (t.userTool || isUserToolKind(t.kind)));
    },

    runningUserTools() {
      return this.userToolRows.filter((t) => t.running);
    },

    visibleUserTools() {
      if (this.isAdminOnly || this.role === 'collaborator' || this.role === 'viewer') {
        return this.runningUserTools;
      }

      return this.userToolRows;
    },

    adminStopOwnerFirst() {
      const name = String(this.adminStopTarget?.ownerName || this.ownerDisplayName || '').trim();

      return name ? name.split(/\s+/)[0] : 'the owner';
    },

    /** The running tools the sheet lists: not the browser and the master, which run for everybody and are not in it, nor one in line. */
    runningShown() {
      return [...this.rows.map((row) => row.tool), ...this.visibleUserTools].filter((tool) => tool.running && !this.lineOf(tool));
    },

    startingTools() {
      return this.runningShown.some((tool) => !tool.ready);
    },

    /**
     * Designer Guardrail #1 (`D11`): Viewers on a shared workspace (when `!ownerRemoved`) can open
     * the Tools link to see and click Open on running `u-*` user tools, while stock tools stay hidden.
     */
    showToolsLink() {
      if (this.ownerRemoved) {
        return false;
      }
      if (this.role === 'viewer') {
        return this.runningUserTools.length > 0;
      }
      if (this.isAdminOnly) {
        return this.runningShown.length > 0;
      }

      return true;
    },

    /** Every share this workspace has, one row each, whoever made it (static-shares.mjs). */
    sites() {
      return staticSites({ shares: this.shares, agentMade: this.agentMade });
    },

    /** What the Static site link says beside its name: how many are up, or that one is building. */
    sharesEntry() {
      const shared = this.sites.length;
      const building = this.sites.some((site) => site.status === 'building');

      return {
        badge: building ? 'building' : shared || '',
        building,
      };
    },

    /**
     * Workbench's own tools that a person starts, running or not. An administrator looking at somebody else's workspace
     * is not given them: dev-api takes their stop, with a reason, for a person's own tools only.
     */
    rows() {
      if (this.isAdminOnly) {
        return [];
      }

      return TOOLS_SHOWN.map((kind) => {
        const tool = this.tools.find((t) => t.kind === kind) || { kind, workspace: this.workspace, running: false };

        return { kind, label: TOOLS[kind].label, state: toolState(tool), tool };
      });
    },
  },

  watch: {
    idleStage() {
      this.releaseForStage();
    },

    /** One that had no room has it now, or was stopped: the sheet that is open for it says so, or closes. */
    tools(now, was) {
      for (const tool of was.filter((it) => it.noRoom)) {
        const it = now.find((t) => t.kind === tool.kind);

        if (!it?.noRoom) {
          roomFound(this.labelOf(tool), !!it?.running && !it.removing && !it.problem && !it.line);
        }
      }
    },

    '$route.query.open': {
      immediate: true,
      handler(val) {
        if (val === 'tools') {
          this.toolsSheetOpen = true;
        }
      },
    },
  },

  async fetch() {
    await Promise.all([this.read(), this.readShares()]);
  },

  mounted() {
    /*
     * A tool that was just attached is still starting, and its lease is counting down while
     * nobody is pressing anything, so the list refreshes itself.
     *
     * The tools come off dev-api's event socket, so the strip redraws when one actually
     * changes state rather than every twenty seconds for ever; with no socket the watch falls
     * back to the same twenty-second fetch. The shares and the lease are read on the same
     * beat, because the thing that changes them is the thing that changed the tools.
     */
    this.stopTools = watch(`/tools/${ this.workspace }`, (answer) => {
      this.tools = answer?.tools || [];
      this.releaseForStage();
      this.readShares().catch(() => {});
    }, { every: 20000 });
    this.stopVisitWait = pageVisit().onVisit(() => this.releaseForStage());
  },

  beforeUnmount() {
    this.stopVisitWait?.();
    this.stopTools?.();
  },

  methods: {
    /** What each share is, now. A failed read leaves what is on screen alone. */
    async readShares() {
      // They are Installations, which only an administrator can list: not asked for by anybody else, but said (V74).
      if (await adminAnswer() === false) {
        this.sharesUnread = true;
        this.sharesRead = true;

        return;
      }
      for (const kind of ['dashboard', 'storybook']) {
        const state = await previewState(this.$store, this.workspace, 'local', kind).catch(() => null);

        if (state) {
          this.shares = { ...this.shares, [kind]: state };
        }
      }
      // The other kind of share, which this panel used to be blind to.
      const made = await agentShares(this.$store, this.workspace).catch(() => null);

      this.agentMade = made || this.agentMade;
      this.sharesUnread = !made;
      this.sharesRead = true;
    },

    /** The static sites' sheet, over a fresh read, so it says what is being shared now. */
    openShares() {
      this.sharesOpen = true;
      this.readShares().catch(() => {});
    },

    /**
     * An example prompt pressed: into this workspace's conversation, sent by the rail (its sendPrompt, which asks for
     * the coding agent first and starts a conversation when there is none), as the pull request view's prompts are.
     * The sheet closes so the conversation it went to is what is in view.
     */
    sendPrompt(prompt) {
      this.$emit('prompt', sharePromptSent(prompt));
      this.sharesOpen = false;
    },

    toolHref,
    toolShut,
    toolState,

    /** Its place in line while it waits for room, else null: dev-api answers it as running and not ready. */
    lineOf(tool) {
      return tool?.line && !lineLeft(tool.line) ? lineNow(tool.line) : null;
    },

    /** What keeps it from coming up: its place in line, no room for it, or why it can't start, with the cluster's words to hover. */
    heldBy(tool) {
      const line = this.lineOf(tool);

      if (tool?.removing) {
        return null;
      }
      if (line) {
        return { text: roomInLine(line), tone: 'waiting' };
      }

      return tool?.noRoom ? { text: ROOM_NONE, tone: 'attention' } : tool?.problem ? { text: tool.problem, tone: 'error', title: tool.detail } : null;
    },

    labelOf(tool) {
      return tool.label || TOOLS[tool.kind]?.label || tool.kind;
    },

    memberToolOwner(ut) {
      return String(ut?.ownerName || this.ownerDisplayName || 'Owner');
    },

    memberToolTitle(ut) {
      const owner = this.memberToolOwner(ut);
      const label = String(ut?.label || ut?.kind || 'Tool');

      return `${ owner }'s ${ label }`;
    },

    /** What can be done to one tool now, the likeliest first: the split button's face. */
    toolOptions(tool) {
      const own = isUserToolKind(tool.kind);

      if (!tool.running) {
        return [{ id: 'start', label: 'Start' }, ...(own ? [{ id: 'edit', label: 'Edit' }] : [])];
      }
      const stop = { id: 'stop', label: 'Stop' };
      const rest = [{ id: 'renew', label: `Add ${ DEFAULT_LEASE_MINUTES } minutes` }, ...(own ? [{ id: 'logs', label: 'Logs' }] : [])];

      if (tool.noRoom && canPauseHere()) {
        return [{ id: 'make-room', label: 'Make room' }, stop, ...rest];
      }

      // While it is starting there is nothing to open yet.
      return tool.ready && toolHref(tool) ? [{ id: 'open', label: 'Open' }, ...rest, { id: 'stop-line', divider: true }, stop] : [stop, ...rest];
    },

    async onToolPick(tool, actionId) {
      const { kind } = tool;

      if (actionId === 'open') {
        window.open(toolHref(tool), '_blank', 'noopener');
      } else if (actionId === 'logs') {
        window.open(toolLogsHref(this.workspace, kind), '_blank', 'noopener');
      } else if (actionId === 'make-room') {
        openRoomFor(this.labelOf(tool));
      } else if (actionId === 'edit') {
        const id = String(tool.hookId || kind.replace(/^u-/, ''));
        const spec = hookPromptHelp({ kind: 'tool', mode: 'edit', hookId: id });

        this.closeTools();
        await promptAgentWith(spec.prompt, `hooks-edit-${ id }`, 'Prompting an agent starts your coding agent.').catch(() => undefined);
      } else {
        await this.change(tool, actionId);
      }
    },

    /**
     * Start one, give it another lease's worth, or give it back.
     *
     * The lease is the point of the arrangement: a tool nobody releases goes by itself, so the
     * cost of forgetting is the rest of an hour and a half rather than the rest of the week.
     */
    async change(tool, actionId) {
      const { kind } = tool;
      const label = this.labelOf(tool);

      this.busy = kind;
      this.toolError = '';
      try {
        if (actionId === 'stop') {
          await stopTool(this.workspace, kind);
          this.replace({ kind, workspace: this.workspace, running: false });
          this.$emit('notice', `${ label } is stopped.`);
        } else if (actionId === 'renew') {
          this.replace(await renewTool(this.workspace, kind, DEFAULT_LEASE_MINUTES));
        } else {
          const started = await startTool(this.workspace, kind, DEFAULT_LEASE_MINUTES);

          this.replace(started);
          this.$emit('notice', startAnswered(started) === 'in-line' ? roomToolNotice(label, started.line) : `${ label } is starting, for ${ DEFAULT_LEASE_MINUTES } minutes.`);
        }
      } catch (e) {
        this.toolError = e?.message || String(e);
      } finally {
        this.busy = '';
      }
    },

    closeTools() {
      this.toolsSheetOpen = false;
      this.toolError = '';
    },

    openAdminStop(ut) {
      this.adminStopTarget = ut;
    },

    async confirmAdminStop(reason) {
      const target = this.adminStopTarget;
      const clean = String(reason || '').trim();

      if (!target || !clean || this.adminStopping) {
        return;
      }
      this.adminStopping = true;
      try {
        await adminStopUserTool(this.workspace, target.kind, clean);
        this.adminStopTarget = null;
        await this.read();
      } catch (e) {
        this.$emit('error', e);
      } finally {
        this.adminStopping = false;
      }
    },

    async read() {
      if (!this.workspace) {
        return;
      }
      this.tools = await workspaceTools(this.workspace).catch(() => []);
      await this.releaseForStage();
    },

    /** One tool as it is now, in its place in the list. What an answer about a tool leaves out, a person's own tool's name, stays. */
    replace(tool) {
      this.tools = this.tools.some((t) => t.kind === tool.kind)
        ? this.tools.map((t) => (t.kind === tool.kind ? { ...t, error: '', line: null, noRoom: false, problem: '', ...tool } : t))
        : [...this.tools, tool];
    },

    /** Release the dev server for a stage that cannot use it, once per visit, and not before a person is here: it is a write. */
    async releaseForStage() {
      const server = this.tools.find((tool) => tool.kind === 'dev-server');

      if (this.released || !this.idleStage || !server?.running || !pageVisit().visited()) {
        return;
      }
      this.released = true;
      try {
        await stopTool(this.workspace, 'dev-server');
        this.replace({ kind: 'dev-server', workspace: this.workspace, running: false });
      } catch (e) {
        console.debug(`[tools] releasing the dev server: ${ e?.message || e }`); // eslint-disable-line no-console
      }
    },
  },
};
</script>

<template>
  <!--
    The static site share and the tools, as two of the page's review links. The component also does something unseen:
    the dev server is released when the stage goes idle.
  -->
  <!-- ── workspace design ── one of the page's review links: no glyph (it opens over the page), the count as a badge. -->
  <!-- Under D14 (a) / S32 as B, Viewers see neither Static site nor Tools links in the bar. -->
  <UiLinkAction
    v-if="!isViewer && !isAdminOnly"
    :title="STATIC_SHARE_COPY.what"
    :badge="sharesEntry.badge"
    :badge-tone="sharesEntry.building ? 'working' : 'default'"
    data-testid="dev-for-review-share"
    @click="openShares"
  >
    Static site
  </UiLinkAction>
  <UiLinkAction
    v-if="showToolsLink"
    :badge="runningShown.length ? String(runningShown.length) : ''"
    :badge-tone="startingTools ? 'working' : 'default'"
    data-testid="dev-for-review-tools"
    @click="toolsSheetOpen = true"
  >
    Tools
  </UiLinkAction>

  <!-- Stacked Tools sheet (?open=tools, design.md §5.6, D14 (a) / S32 as B). -->
  <UiModal
    v-if="toolsSheetOpen"
    title="Tools"
    width="sm"
    data-testid="workspace-tools-sheet"
    @close="closeTools"
  >
    <Stack
      v-if="isViewer"
      gap="4"
      data-testid="workspace-tools-viewer"
    >
      <Stack gap="2">
        <UiText as="p">
          The tools for this workspace.
        </UiText>
        <UiText
          as="p"
          tone="muted"
        >
          Only the owner and collaborators can open a workspace's pages.
        </UiText>
      </Stack>
      <UiEmptyState
        v-if="ownerRemoved || (role === 'viewer' && runningUserTools.length === 0)"
        title="Viewers can't open this workspace's tools"
        :description="viewerToolsDescription"
        data-testid="workspace-tools-viewer-empty"
      />
      <UiList
        v-else
        boxed
        label="Workspace tools"
        data-testid="workspace-tools-viewer-user-tools"
      >
        <UiListRow
          v-for="ut in runningUserTools"
          :key="ut.kind"
          :data-testid="`workspace-tools-user-row-${ ut.kind }`"
        >
          <template #title>
            {{ memberToolTitle(ut) }}
          </template>
          <template #meta>
            Running · {{ memberToolOwner(ut) }}'s tool
          </template>
          <template #actions>
            <UiLink
              v-if="toolHref(ut)"
              :href="toolHref(ut)"
              external
              :data-testid="`workspace-tools-user-open-${ ut.kind }`"
            >
              Open
            </UiLink>
          </template>
        </UiListRow>
      </UiList>
    </Stack>
    <Stack
      v-else
      gap="4"
    >
      <UiText as="p">
        The tools for this workspace.
      </UiText>
      <UiBanner
        v-if="toolError"
        color="error"
        :label="toolError"
      />
      <UiList
        v-if="rows.length || visibleUserTools.length"
        boxed
        label="Workspace tools"
      >
        <UiListRow
          v-for="row in rows"
          :key="row.kind"
          :data-testid="`workspace-tools-row-${ row.kind }`"
        >
          <template #title>
            {{ row.label }}
          </template>
          <template #meta>
            <!-- A stack: each sentence has a line of its own at every width. -->
            <Stack gap="1">
              <UiText
                v-if="heldBy(row.tool)"
                size="sm"
                :tone="heldBy(row.tool).tone"
                :title="heldBy(row.tool).title"
                :data-testid="`workspace-tools-line-${ row.kind }`"
              >
                {{ heldBy(row.tool).text }}
              </UiText>
              <template v-else>
                {{ row.state }}
              </template>
              <UiText
                v-if="toolShut(row.tool)"
                as="p"
                size="sm"
                tone="muted"
                :data-testid="`workspace-tools-shut-${ row.kind }`"
              >
                {{ toolShut(row.tool) }}
              </UiText>
            </Stack>
          </template>
          <template #actions>
            <RoomAction
              v-if="lineOf(row.tool)"
              :line="row.tool.line"
              @done="read"
              @failed="toolError = $event"
            />
            <UiSplitButton
              v-else
              variant="secondary"
              small
              fit
              :options="toolOptions(row.tool)"
              :disabled="busy === row.kind || row.tool.removing"
              :label="`${ toolOptions(row.tool)[0].label } ${ row.label }`"
              :testid="`workspace-tools-action-${ row.kind }`"
              @pick="(id) => onToolPick(row.tool, id)"
            >
              {{ toolOptions(row.tool)[0].label }}
            </UiSplitButton>
          </template>
        </UiListRow>

        <UiListRow
          v-for="ut in visibleUserTools"
          :key="ut.kind"
          :data-testid="`workspace-tools-user-row-${ ut.kind }`"
        >
          <template #title>
            {{ isAdminOnly || ut.memberOpenOnly || role === 'collaborator' ? memberToolTitle(ut) : (ut.label || ut.kind) }}
          </template>
          <template #meta>
            <UiText
              v-if="heldBy(ut)"
              size="sm"
              :tone="heldBy(ut).tone"
              :title="heldBy(ut).title"
              :data-testid="`workspace-tools-line-${ ut.kind }`"
            >
              {{ heldBy(ut).text }}
            </UiText>
            <template v-else>
              {{ isAdminOnly || ut.memberOpenOnly || role === 'collaborator'
                ? `Running · ${ memberToolOwner(ut) }'s tool`
                : (ut.running ? toolState(ut) : 'Your tool · not running') }}
            </template>
          </template>
          <template #actions>
            <RoomAction
              v-if="lineOf(ut)"
              :line="ut.line"
              @done="read"
              @failed="toolError = $event"
            />
            <UiButton
              v-else-if="isAdminOnly"
              variant="secondary"
              size="small"
              :disabled="busy === ut.kind || adminStopping"
              :data-testid="`workspace-tools-admin-stop-${ ut.kind }`"
              @click="openAdminStop(ut)"
            >
              Stop {{ memberToolTitle(ut) }}…
            </UiButton>
            <template v-else-if="ut.memberOpenOnly || role === 'collaborator'">
              <!-- A viewer's tool has no address to open (dev-api gives none), and none of the owner's actions either. -->
              <UiLink
                v-if="toolHref(ut)"
                :href="toolHref(ut)"
                external
                :data-testid="`workspace-tools-user-open-${ ut.kind }`"
              >
                Open
              </UiLink>
            </template>
            <UiSplitButton
              v-else
              variant="secondary"
              small
              fit
              :options="toolOptions(ut)"
              :disabled="busy === ut.kind || ut.removing"
              :label="`${ toolOptions(ut)[0].label } ${ ut.label || ut.kind }`"
              :testid="`workspace-tools-user-action-${ ut.kind }`"
              @pick="(id) => onToolPick(ut, id)"
            >
              {{ toolOptions(ut)[0].label }}
            </UiSplitButton>
          </template>
        </UiListRow>
      </UiList>
    </Stack>
  </UiModal>

  <UiDialog
    v-if="adminStopTarget"
    :title="`Stop ${ memberToolTitle(adminStopTarget) }?`"
    :message="`The one running for ${ workspace } stops now, and ${ adminStopOwnerFirst } can start it again. ${ adminStopOwnerFirst } sees that you stopped it, and why.`"
    input
    input-label="Why"
    :placeholder="`${ adminStopOwnerFirst } sees this`"
    confirm-label="Stop it"
    danger
    :busy="adminStopping"
    @confirm="confirmAdminStop"
    @cancel="adminStopTarget = null"
  />

  <UiModal
    v-if="sharesOpen"
    title="Static site share"
    @close="sharesOpen = false"
  >
    <!--
      Every static site this workspace shares, one row each, whoever made it: its icon, its name and its link, which
      is how it opens, and a status word only while it is not serving. With none, two prompts that ask the agent for
      one, each sent to this workspace's conversation on a press, or copied.
    -->
    <Stack
      gap="4"
      data-testid="static-site-sheet"
    >
      <Stack gap="2">
        <UiText as="p">
          {{ STATIC_SHARE_COPY.what }}
        </UiText>
        <UiText
          as="p"
          size="sm"
          tone="secondary"
        >
          {{ STATIC_SHARE_COPY.why }}
        </UiText>
      </Stack>
      <UiList
        v-if="sites.length"
        boxed
        label="Shared sites"
      >
        <UiListRow
          v-for="site in sites"
          :key="site.key"
          :data-testid="site.testid"
        >
          <template #lead>
            <UiIcon :name="site.icon" />
          </template>
          <template #title>
            <Stack
              gap="1"
              align="start"
            >
              <Row
                gap="2"
                wrap
              >
                <UiText weight="semibold">
                  {{ site.title }}
                </UiText>
                <UiBadge
                  v-if="site.statusText"
                  :tone="site.statusTone"
                  :title="site.statusTitle"
                  size="xs"
                  data-testid="static-site-status"
                >
                  {{ site.statusText }}
                </UiBadge>
              </Row>
              <UiLink
                v-if="site.href"
                :href="site.href"
                external
                touch
                data-testid="static-site-link"
              >
                {{ site.href }}
              </UiLink>
              <UiText
                v-else
                size="sm"
                tone="muted"
              >
                no public name yet
              </UiText>
            </Stack>
          </template>
        </UiListRow>
      </UiList>
      <Stack
        v-else-if="sharesRead"
        gap="3"
        data-testid="static-site-empty"
      >
        <UiText
          as="p"
          weight="semibold"
        >
          {{ sharesUnread ? "The shared sites can't be listed" : 'Nothing is shared yet' }}
        </UiText>
        <UiText
          as="p"
          size="sm"
          tone="secondary"
        >
          {{ sharesUnread ? 'There may be some that this page can\'t show.' : '' }}
          Ask the agent for one. A press sends the prompt to this workspace's conversation.
        </UiText>
        <Stack gap="2">
          <Row
            v-for="prompt in SHARE_PROMPTS"
            :key="prompt.id"
            gap="2"
            align="center"
          >
            <Box fill>
              <Card
                as="button"
                type="button"
                interactive
                tone="raised"
                gap="1"
                title="Send to this workspace's conversation"
                :data-prompt="prompt.id"
                data-testid="static-site-prompt"
                @click="sendPrompt(prompt)"
              >
                <UiText>{{ prompt.text }}</UiText>
              </Card>
            </Box>
            <UiCopyButton
              :text="prompt.text"
              label="Copy prompt"
              data-testid="static-site-prompt-copy"
            />
          </Row>
        </Stack>
      </Stack>
      <UiText
        v-else
        as="p"
        size="sm"
        tone="muted"
      >
        Reading…
      </UiText>
    </Stack>
  </UiModal>
</template>
