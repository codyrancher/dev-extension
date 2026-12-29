<script>
// One workspace, opened: the rail (WorkspaceRail) - its title, tools, what came back from it and
// its conversations, with the stepper and the Actions row where its work has stages. Every
// workspace gets it: one named for an issue, a PR or a bug, a developer's, and one that is none of
// those (Other in the nav), which is the same page without the stages. A preview is a build with no
// pod to work in, and gets its Preview panel instead.
//
// There is no masthead. The workspace's name and state are on the sidebar row you opened it from,
// and Delete is on that row and on the Workspaces list, both of which ask first.
//
// It used to be tabs - Conversations, Review, PR, Browser, Share - for anything without stages,
// addressed by the hash. Each of those is on the rail now, so the tabs went with the last
// workspaces that used them.
//
// Until its pod runs, WorkspaceStart stands in for the rail and says where the start is
// (designs/workspace-start): the four steps, a start that is taking too long, one it can't
// finish, a page that can't read the workspace, a paused one, and one that waits in line for room on this
// Rancher (designs/capacity). `?start-preview=<state>` and `?room-preview=<state>` draw any of those from a
// fixture (workspace-start-view.mjs START_PREVIEWS, room-previews.mjs) and write nothing.
//
// From Finish on, a workspace with an owner who is not the viewer is "You can't open this workspace", as one that is
// not here is (P2.13 part 2): past its Installation, which says whose it is, nothing of it is read, and nothing is
// started. `?workspace-preview=not-yours` draws that state over any workspace, here and in the workspace modal, for a
// capture without a second person's data, and writes nothing.
import {
  Box, Stack, UiBanner, UiDialog, UiEmptyState, UiLoading, UiModal, UiSplitButton, UiStatusLine
} from '../ui';
import ask from '../components/ask';
import WorkspacePreview from '../components/WorkspacePreview.vue';
import WorkspaceRail from '../components/WorkspaceRail.vue';
import WorkspaceStart from '../components/WorkspaceStart.vue';
import MembersSheet from '../components/MembersSheet.vue';
import PrViewLoading from '../components/pr/PrViewLoading.vue';
import {
  canMakeRoom, canPauseHere, levelNow, openRoom, openRoomFor, pause, readRoomAgain, room, ROOM_PREVIEW, roomAct, roomFound, roomPreviewOf, startAnswered, watchRoom, workspaceLine
} from '../room';
import { ROOM_SLOWED, roomRefused } from '../room-words.mjs';
import { subscribeNow } from '../now';
import { linkOf } from '../workspace-link.mjs';
import { readKept, writeKept } from '../page-memory.mjs';
import { prTabs, focusTab } from '../components/pr/pr-view.mjs';
import { appsPlusAvailable, workspaceInstance } from '../apps';
import { adminAnswer } from '../admin-hold.mjs';
import { workspaceLookupRefused } from '../workspace-lookup.mjs';
import { devServerState, restartDevServer } from '../workspace-tools';
import { questionWithHolds } from '../workspace-holds.mjs';
import { deleteQuestion } from '../workspace-inventory.mjs';
import {
  getWorkspace, takeRegistrar, setWorkspaceRunning, workspacePod, workspaceLogTail, setCluster, activeCluster, workspaceFromInstance, workspaceFromSetup, missingCluster, workspaceIdentity, workspaceStartPieces,
  registrarState, meNow, readMe, markWorkspaceSeen, listSharedWorkspaces, deleteWorkspace,
} from '../api';
import { meRecordFinished, meRecordKeeps } from '../me-record.mjs';
import { rememberWorkspace } from '../recent';
import {
  BLANK_CLUSTER, DEV_PRODUCT, LABEL_CLUSTER, LABEL_OWNER, LABEL_ROLE, WORKSPACES_ROUTE
} from '../config/constants';
import { identityOf, identityQuoted } from '../workspace-identity.mjs';
import { knownStatus, noteRole, workspaceTitle } from '../workspace-status';
import {
  readSetup, retrySetup, setupActive, workspaceSetups, setWorkspaceRunningVia, startWorkspaceVia, workspaceStart
} from '../workspace-service';
import { promptAgentWith } from '../overlay';
import {
  startRead, startPollDelay, startPreviewInput, startStandsIn, START_PREVIEWS
} from '../workspace-start-view.mjs';
import { watch } from '../events';
import { pageVisit } from '../visit-gate.mjs'; // ── workspace design ── writes only on a person's visit

const REFRESH_MS = 5000;

/** "Slower for now" is said after this long of it, and until this long after it ended, so that it does not blink. */
const SLOWED_MS = 60_000;

/** `?workspace-preview=not-yours`: the state for someone else's workspace, drawn over this one. */
const NOT_YOURS_PREVIEW = 'not-yours';

export default {
  name: 'DevWorkspaceDetail',

  components: {
    Box, MembersSheet, Stack, UiBanner, UiDialog, UiEmptyState, UiLoading, UiModal, UiSplitButton, UiStatusLine, WorkspacePreview, WorkspaceRail, WorkspaceStart, PrViewLoading,
  },

  mixins: [ask],

  props: {
    /** The workspace, when a host draws this page (the workspace modal); else the address's. */
    name: {
      type:    String,
      default: '',
    },
    /** Where to land, `{ open, focus }` (workspace-link.mjs), from a host; else the address's query. */
    link: {
      type:    Object,
      default: null,
    },
    /** Drawn inside a host: no page chrome, the address left alone, a conversation shown in place. */
    embedded: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['deleted'],

  async fetch() {
    // GET /me says whether this workspace is the viewer's, so it is known before anything of the workspace is read.
    await readMe().catch(() => null);
    // The list's first push can replace that read, which then says nothing: the page waits for the one that did.
    let read = this.refresh();

    while (await read, read !== this.latest && !this.gone) {
      read = this.latest;
    }
  },

  data() {
    return {
      /** The namespace is gone but the Installation stands: a re-render in progress, not a deletion. */
      restarting: false,
      /** This workspace's row in the list as last seen, so a frame that did not touch it is ignored. */
      listedAs:   '',
      /** The cluster the rest of the product was on before this page pointed BASE at its own. */
      cameFromCluster: undefined,
      /** What this page last pointed BASE at, so the restore can tell whether it still owns it. */
      pointedAtCluster: undefined,
      /** Its cluster is not registered here any more: there is no pod to wait for. */
      clusterGone: false,
      /** Not an administrator: all of it is dev-api's to say, since Kubernetes shows them nothing of it (V74). */
      member:      false,
      /** The role its Installation asks for, over the one its name implies. See LABEL_ROLE. */
      role:        '',
      /** Whose it is (LABEL_OWNER), from its Installation or its row in the list; '' for nobody, or not read yet. */
      owner:       registrarState.list?.workspaces?.find((w) => w.name === (this.name || this.$route?.params?.workspace))?.owner || '',
      /** Shared workspace record from GET /workspaces?scope=shared when this workspace is shared with the viewer. */
      sharedRecord:  null,
      /** Workspace name for which listSharedWorkspaces() has already been checked. */
      sharedChecked: '',
      /** The shared workspace whose mark as new this page has seen to (noteOpened). */
      openedNoted:   '',
      /** Whether its dev server was stopped on purpose, which is not the same as not being up. */
      devPaused:   false,
      devPausedAt: 0,
      workspace:    null,
      pod:          '',
      // The last line the container printed, while it is still starting, and when it last changed: a
      // dev server whose log has stood still for minutes is stuck (WorkspaceStart's E). See refresh.
      logTail:      '',
      logSince:     0,
      error:        '',
      busy:         false,
      stopRegistrar: null,
      // Whether this open has already spun a stopped workspace back up. Once: the poll re-reads
      // it as `starting`, and a second start would only race the first. See refresh.
      autoStarted:  false,
      /** The person paused it, or took it out of line: this open never starts it again on its own. */
      heldStopped:  false,
      // Seen running since this page opened: a pause after that is somebody's, and stays.
      sawRunning:   false,
      /** The room there is on this Rancher (room.ts). */
      room,
      /** dev-api's answer when opening it started nothing, `{ level, mayStartNow }`: this Rancher was busy or full. */
      held:         null,
      /** When this page first saw it wait for room, until it is started some other way: the start says there is room now. */
      roomWaitedAt: 0,
      /** Its place in line as a press here was answered, until the list has it. */
      answeredLine: null,
      /** Since a minute it is held below its usual speed, and when it last was. */
      slowed:       false,
      slowedAt:     0,
      /** Where the start is (workspace-start-view.mjs startRead), while it has no running pod or is not ready yet. */
      start:        null,
      /** When this page asked for the start, or first saw it starting: the first step's clock when dev-api cannot say. */
      startAskedAt: 0,
      /** The start request itself was refused, `{ message }`: said, rather than swallowed. */
      refused:      null,
      /** Since when the page has not been able to read the workspace (`restarting`). */
      restartingSince: 0,
      /** When this page first saw its pod running, for the dev server's clock when dev-api cannot say. */
      podSeenAt:    0,
      /** When `?start-preview=` was drawn: its fixtures are timed from here, so their clocks tick. */
      previewAt:    Date.now(),
      /**
       * The quick look while it starts: every two seconds for three minutes rather than on the
       * registrar's next change, which is up to twenty seconds after a pod is up, then every ten.
       * See pollWhileStarting.
       */
      startPoll:    null,
      startPollFrom: 0,
      /** The page has gone: nothing it started may go on asking. */
      gone:         false,
      /** The pull request view the address opened was closed while this page was still reading: not opened again. */
      linkDismissed: false,
      /** The pull request view a host opened on its own has closed, and the rest of the workspace is drawn (`prFirst`). */
      restShown:     false,
      /** Members, open over the page: who else can see its owner's workspaces. */
      membersOpen:   readKept(`members.${ this.name || this.$route?.params?.workspace }`, 'session') === '1',
      /** The host's link Members was opened for, which stays as it is: closed, Members is not opened for it again. */
      membersTaken:  null,
    };
  },

  computed: {
    /** Which workspace: the host's (`name`), else the page's address. */
    wsName() {
      return this.name || this.$route.params.workspace;
    },

    sharedMeta() {
      const shared = (w) => (w?.name === this.wsName && ['collaborator', 'viewer'].includes(w.shareRole || w.role) ? w : null);

      // The list's row first: it moves while the page is open, where the others stay as they were first read (V74).
      return shared(this.listed) || shared(this.sharedRecord) || shared(this.workspace);
    },

    isSharedWorkspace() {
      return Boolean(this.sharedMeta);
    },

    isSharedViewer() {
      if (!this.sharedMeta) {
        return false;
      }

      return Boolean(this.sharedMeta.ownerRemoved || this.sharedMeta.ownerState === 'removed' || (this.sharedMeta.shareRole || this.sharedMeta.role) === 'viewer');
    },

    /** Shared with someone who may only look: dev-api refuses them its start, and Rancher every command in its pod. */
    viewsOnly() {
      return this.member && this.isSharedViewer;
    },

    /**
     * Someone else's, from Finish on (P2.13 part 2, me-record.mjs meRecordKeeps): its owner is set and is not the
     * viewer (and it is not shared with the viewer as collaborator or viewer). Drawn as one that is not here, and
     * nothing of it is read or started. Before Finish, nobody's is.
     */
    notYours() {
      const query = this.$route?.query?.['workspace-preview'];
      const asked = (typeof query === 'string' && query) || (typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get('workspace-preview') || '');

      if (asked === NOT_YOURS_PREVIEW) {
        return true;
      }
      // A person's own and what is shared with them are on their list, so with no owner known it hasn't been read yet.
      if (this.isSharedWorkspace || (this.member && !this.owner)) {
        return false;
      }

      return !meRecordKeeps(meNow.record, this.owner);
    },

    /**
     * Whether who else sees this workspace is the viewer's to say: their own only. Somebody it is shared with has no say,
     * and an administrator changes another person's members in Rancher (designs/multi-user, 4.1).
     */
    canShare() {
      return !!this.workspace && !this.isSharedWorkspace && meRecordFinished(meNow.record) && meRecordKeeps(meNow.record, this.owner);
    },

    /** Whether the address, or the host's link, asks for Members. */
    membersLinked() {
      return !!linkOf(this.link || this.$route?.query)?.members;
    },

    /**
     * The pull request view an address opens over this workspace (workspace-link.mjs), or the one open before a reload,
     * as `{ focus }`; null for none. While the page reads, that view is drawn at once, loading, where it will be (the
     * person, 2026-12-06), rather than the page's loader, then the workspace, then the view arriving over it.
     */
    linkedPr() {
      if (this.linkDismissed) {
        return null;
      }
      const link = linkOf(this.link || this.$route?.query);

      if (link) {
        return link.modal === 'pr' ? { focus: link.prFocus || '' } : null;
      }

      return readKept(`modal.${ this.wsName }`, 'session') === 'pr' ? { focus: readKept(`pr-focus.${ this.wsName }`, 'session') } : null;
    },

    /**
     * A host's link straight onto the pull request view (a card's press on My Work): the rail draws that view alone, and
     * nothing of the page behind it is drawn or read, until it is closed (WorkspaceRail `prFirst`).
     */
    prFirst() {
      return this.embedded && !this.linkDismissed && !this.restShown && linkOf(this.link)?.modal === 'pr';
    },

    /** The pull request view's tabs before anything of it is read: their names, no counts. */
    linkedTabs() {
      return prTabs();
    },

    /**
     * What the workspace is for (step 17): its Installation's labels, which the workspace read here
     * carries, else its row in the list this tab holds. Not the number its name happens to spell.
     */
    identity() {
      return this.workspace ? identityOf(this.workspace) : workspaceIdentity(this.wsName);
    },

    /** The pull request it reviews, 0 for none. */
    prNumber() {
      return this.identity.pr || 0;
    },

    /** The issue it fixes, 0 for none. */
    issueNumber() {
      return this.identity.issue || 0;
    },

    /** Read, and not leased: a workspace from before leasing, whose last part to come up is its dev server, not its dependencies. */
    fromBeforeLeasing() {
      return !!this.workspace && !identityOf(this.workspace).leased;
    },

    /** True while there is no pod to talk to yet. */
    starting() {
      return !!this.workspace && this.workspace.state !== 'running' && this.workspace.state !== 'stopped';
    },

    /**
     * Whether there is nothing to show yet: no pod to run anything in.
     *
     * Deliberately *not* the pod's readiness. Readiness here means the dev server's port
     * answers, and that is the last thing to come up: a pod restart is followed by one to
     * three minutes of webpack, during which the checkout is there, the toolchain is there,
     * the tunnel works and an agent can do its whole job. Gating the page on readiness hid the
     * stages, the conversations and the evidence for minutes after every restart - and for
     * ever when the dev server had been stopped on purpose. So the gate is a running pod,
     * which is exactly what the tunnel needs, and the dev server gets a line of its own below.
     *
     * A roll is the exception: workspacePod remembers the old pod's name for a minute, so while
     * the workspace isn't ready and its start reads starting, slow or cannot, the new pod is
     * still in its init container and the start card stands in (startStandsIn).
     */
    notReady() {
      // A start preview's card stands in for the rail as a real start does.
      return !!this.workspace && !this.stopped && !this.clusterGone
        && (startStandsIn({ pod: this.pod, ready: this.workspace.ready, verdict: this.start }) || (!!this.startPreview && this.startPreview.kind !== 'server'));
    },

    /**
     * Up, but not serving yet: worth a line, not worth hiding the page for. Not while setup is still checking out and
     * starting the agent: "everything else works now" was said over a setup with two minutes to go (W4), and the
     * setup's own steps say what is happening.
     */
    serverComing() {
      // Not behind a pull request view a host opened on its own (prFirst): the page under it is not drawn yet.
      return !this.prFirst && !!this.workspace && !!this.pod && !this.stopped && !this.notReady && !(this.workspace.ready > 0) && !this.devPaused && !setupActive(workspaceSetups.byName[this.wsName]);
    },

    /** `?start-preview=<state>`: a fixture's input (workspace-start-view.mjs), or null. Nothing on the page writes while one is drawn. */
    startPreview() {
      const query = this.$route?.query?.['start-preview'];
      const asked = (typeof query === 'string' && query) || (typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get('start-preview') || '');

      return START_PREVIEWS.includes(asked) ? { ...startPreviewInput(asked, { name: this.wsName, at: this.previewAt }), title: this.title } : null;
    },

    /** `?room-preview=<state>`: what a made-up reading says of this workspace, or null. */
    roomPreview() {
      return roomPreviewOf();
    },

    setup() {
      return workspaceSetups.byName[this.wsName] || null;
    },

    /** What it is called, here as on Workspaces and over the rail. */
    title() {
      const own = [this.workspace, this.listed, this.setup].find((it) => it?.title)?.title;

      return workspaceTitle({ name: this.wsName, title: own }, knownStatus(this.wsName)?.title || '');
    },

    /** Its cluster is not in this Rancher any more. */
    clusterGoneWords() {
      return `${ identityQuoted(this.title) } was made on cluster ${ this.workspace?.cluster }, which is not registered in this Rancher any more. It has no pod and cannot get one; its conversations are in the agent pod and still open. Make it again on a cluster that is here, or delete it.`;
    },

    /** Its row in the list, once that is read. */
    listed() {
      return (registrarState.list?.workspaces || []).find((w) => w.name === this.wsName) || null;
    },

    /** Its place in line, by whichever reading has it: the line's, its row in the list, its setup, or a press here. */
    roomLine() {
      return this.pod ? null : workspaceLine(this.wsName, this.listed?.line, this.setup?.line, this.answeredLine);
    },

    /**
     * Why it was not started when it was opened, at the level this Rancher is at now; null once there is room again,
     * which leaves it paused with its Open it.
     */
    heldNow() {
      const level = levelNow();

      if (!this.held || !this.stopped || (this.room.state === 'read' && !this.room.capacity?.note && level === 'ok')) {
        return null;
      }

      return level === 'ok' || level === this.held.level ? this.held : { level, mayStartNow: level === 'busy' };
    },

    /** H: in line, not started for want of room, or taken out before it was made (room-words.mjs roomWorkspaceView). */
    roomInput() {
      const of = { kind: 'room', ...this.startOf, canMake: this.canMakeRoom };

      if (this.roomPreview) {
        return { ...of, ...this.roomPreview };
      }
      if (this.roomLine) {
        return { ...of, line: this.roomLine, withAgent: !!(this.setup?.conversations?.length || this.setup?.pending?.length) };
      }
      if (this.heldNow) {
        return { ...of, held: this.heldNow };
      }

      // Its row says so of one never made; its setup says so too of one that was, and that one is only paused.
      return (this.listed || this.setup)?.takenOut && !this.pod ? { ...of, takenOut: true, mayMake: !this.isSharedViewer } : null;
    },

    canMakeRoom() {
      return canMakeRoom();
    },

    /** It was started and the cluster has no room for it, which can be so on a Rancher that is not busy. */
    noRoom() {
      return this.notReady && this.start?.state === 'cannot' && this.start.cause === 'no-room';
    },

    /** It waits for room, in line or as the cluster sees it, and starts by itself. */
    waitsForRoom() {
      return !!this.roomLine || this.noRoom;
    },

    /** What became of the room it wanted: 'none', 'found', 'over' once it does not start, '' when that could not be read. */
    roomWanted() {
      const read = this.start || (['running', 'stopped'].includes(this.workspace?.state) ? this.workspace : null);

      if (this.noRoom || !read) {
        return this.noRoom ? 'none' : '';
      }

      return ['starting', 'slow', 'running'].includes(read.state) ? 'found' : 'over';
    },

    /** Its entry among the workspaces held below their usual speed. */
    slowedNow() {
      return (this.room.state === 'read' && (this.room.capacity?.slowed || []).find((it) => !it.tool && [this.wsName, '*'].includes(it.workspace))) || null;
    },

    slowedWords() {
      return this.slowed && !this.startInput ? ROOM_SLOWED : '';
    },

    /** What every start view is told: whose it is, and that a viewer has nothing to press. */
    startOf() {
      const it = { name: this.wsName, title: this.title, owns: this.canShare };

      return this.viewsOnly ? {
        ...it, viewOnly: true, owner: String(this.sharedMeta?.ownerDisplayName || '').split(/\s+/)[0], ownerRemoved: !!this.sharedMeta?.ownerRemoved,
      } : it;
    },

    /**
     * What WorkspaceStart draws in place of the rail (A to D and F to H), or null while the rail is drawn: no room for
     * it, a refused start, a paused workspace, one the page can't read, or one with no running pod yet.
     */
    startInput() {
      const it = this.startOf;

      if (this.startPreview) {
        return this.startPreview.kind === 'server' ? null : this.startPreview;
      }
      if (this.roomInput) {
        return this.roomInput;
      }
      if (this.refused) {
        return { kind: 'start', ...it, refused: this.refused };
      }
      if (this.stopped) {
        return { kind: 'stopped', ...it, pausedBy: this.workspace.pausedBy };
      }
      if (this.restarting && (!this.workspace || this.notReady)) {
        return { kind: 'waiting', ...it, since: this.restartingSince };
      }
      if (this.notReady) {
        return {
          kind: 'start', ...it, verdict: this.start, autoStarted: this.autoStarted, createdAt: this.workspace.createdAt, waitedAt: this.roomWaitedAt, canMake: canPauseHere(),
        };
      }

      return null;
    },

    /** E: the one line above the rail while the dev server (before leasing) or the dependencies (leased) come up. */
    serverInput() {
      if (this.startPreview) {
        return this.startPreview.kind === 'server' ? this.startPreview : null;
      }
      if (!this.serverComing) {
        return null;
      }

      return {
        kind: 'server', ...this.startOf, leased: !this.fromBeforeLeasing, since: (this.start?.state === 'running' && this.start.runningSince) || this.podSeenAt, logLine: this.logTail, logSince: this.logSince,
      };
    },

    stopped() {
      return this.workspace?.state === 'stopped';
    },

    /** A preview: a build to look at, with no pod to work in, so its Preview panel and not the rail. */
    preview() {
      return !!this.workspace?.preview;
    },
  },

  watch: {
    workspace(next) {
      if (next && this.isSharedWorkspace) {
        this.noteOpened();
      }
    },

    /** Members kept open over a reload, like the page's other views (the rail's `modal`). */
    membersOpen(on) {
      writeKept(`members.${ this.wsName }`, on ? '1' : '', 'session');
    },

    membersLinked() {
      this.takeMembers();
    },

    /** A link to Members waits until the page knows whose the workspace is. */
    canShare() {
      this.takeMembers();
    },

    /** Found to be someone else's while open (Finish done in this tab): a start waiting on the person's visit is called off. */
    notYours(on) {
      if (on) {
        this.startWait?.();
        this.startWait = null;
        this.workspace = null;
      }
    },

    waitsForRoom: {
      handler(on) {
        this.roomWaitedAt = on ? (this.roomWaitedAt || Date.now()) : this.roomWaitedAt;
      },
      immediate: true,
    },

    /** The sheet that is open for it says that it starts, or closes. */
    roomWanted(now) {
      if (now === 'found' || now === 'over') {
        roomFound(identityQuoted(this.title), now === 'found');
      }
    },

    /** F's clock: since when the page has not been able to read the workspace. */
    restarting: {
      handler(on) {
        this.restartingSince = on ? (this.restartingSince || Date.now()) : 0;
      },
      immediate: true,
    },
  },

  mounted() {
    rememberWorkspace(this.wsName);
    this.stopRoom = watchRoom();
    this.stopClock = subscribeNow(5000, (now) => this.seeSlowed(now));
    /*
     * Where the rest of the product was pointed before this page moved it.
     *
     * `setCluster` writes a module-global BASE that every request in this extension is built
     * from, and this page points it at its workspace's cluster - which is right while the page
     * is open and wrong the moment it is not. It was never put back, so opening a workspace on a
     * downstream cluster and then going to My Work sent My Work's reads to that cluster: a 500
     * per request when the cluster has since been unregistered, and the page drawing nothing
     * until it was reloaded, because a reload is what resets a module global. That is the whole
     * of "every page needs refreshing once".
     *
     * The two callers in api.ts already save and restore around their own switch; this is the
     * third, and it is the one that outlives its own call.
     */
    this.cameFromCluster = activeCluster();
    // The workspace list arrives on dev-api's event socket. This page re-reads its workspace only
    // when its own row in it changed: every frame used to, for whichever workspace had moved.
    this.stopRegistrar = watch('/registrar', (doc) => {
      takeRegistrar(doc);
      const listed = (doc?.workspaces || []).find((w) => w.name === this.wsName) || null;
      const row = JSON.stringify(listed);

      if (listed?.owner) {
        this.owner = listed.owner;
      }
      if (row !== this.listedAs) {
        this.listedAs = row;
        this.refresh();
      }
    }, { every: REFRESH_MS });
  },

  beforeUnmount() {
    this.gone = true;
    clearTimeout(this.startPoll);
    this.startPoll = null;
    this.stopRegistrar?.();
    this.stopRoom?.();
    this.stopClock?.();
    this.startWait?.();
    this.seenWait?.();
    /*
     * Put it back, but only if this page is still the one that moved it.
     *
     * Restoring unconditionally assumes this page is the last to have touched BASE, and during a
     * navigation that is not guaranteed: the page being opened may resolve its own cluster before
     * this one is torn down, and an unconditional restore would then point the new page's requests
     * at the old page's cluster - the very fault this restore exists to prevent, with the sign
     * reversed. Checking first makes the restore safe in any order.
     */
    if (this.cameFromCluster !== undefined && activeCluster() === this.pointedAtCluster) {
      setCluster(this.cameFromCluster);
    }
  },

  methods: {
    /** The view the address opened, closed before the page had read the workspace: forgotten, so the rail does not open it. */
    closeLinkedPr() {
      this.linkDismissed = true;
      writeKept(`modal.${ this.wsName }`, '', 'session');
      if (!this.link && !this.embedded) {
        const query = { ...this.$route.query };

        delete query.open;
        delete query.focus;
        delete query.tab;
        this.$router.replace({ query, hash: this.$route.hash }).catch(() => {});
      }
    },

    focusTab,

    /** Open Members for the link that asks for it, once, and take it off the page's own address, as the rail does its own. */
    takeMembers() {
      if (!this.membersLinked || !this.canShare || (this.link && this.membersTaken === this.link)) {
        return;
      }
      this.membersTaken = this.link;
      this.membersOpen = true;
      if (this.link || this.embedded) {
        return;
      }
      const query = { ...this.$route.query };

      delete query.open;
      this.$router.replace({ query, hash: this.$route.hash }).catch(() => {});
    },

    /**
     * Point BASE at this workspace's own cluster before anything reads the workspace.
     *
     * getWorkspace reads the namespace out of BASE, but the page does not know the cluster until
     * it has read the workspace - and a workspace hosted on a downstream cluster is not in
     * `local`, so that first read finds nothing, the page never learns where to look, and it sits
     * on the "restarting" banner for ever (the Installation still stands, so it is not read as
     * deleted). The Installation is a management object, the same on every cluster, and it carries
     * the cluster as a label; read it first and set BASE from it. Local workspaces resolve to
     * `local` and are unaffected. See setCluster / LABEL_CLUSTER / getWorkspace.
     */
    /**
     * Point this page's requests at the cluster its workspace is on - unless that cluster is
     * gone, in which case they stay local.
     *
     * A workspace whose cluster has been unregistered otherwise sends every lookup to a proxy
     * that answers 500, and the page spent thirteen seconds going round that before drawing
     * anything. There is no pod on a cluster that is not there; what the page has to show is
     * the Installation and a sentence saying so, and both are here.
     */
    async resolveCluster() {
      try {
        const instance = await workspaceInstance(this.$store, this.wsName);
        const cluster = instance?.metadata?.labels?.[LABEL_CLUSTER];

        this.role = instance?.metadata?.labels?.[LABEL_ROLE] || '';
        this.owner = instance?.metadata?.labels?.[LABEL_OWNER] || this.owner;
        noteRole(this.wsName, this.role);

        if (!cluster) {
          return;
        }
        this.clusterGone = await missingCluster(cluster).catch(() => false);
        if (this.clusterGone) {
          // Draw it from the Installation now rather than after three failed polls.
          if (!this.workspace && instance) {
            this.workspace = workspaceFromInstance(instance);
            this.restarting = false;
          }

          return;
        }
        this.pointAt(cluster);
      } catch { /* leave BASE as it is; a local workspace is found there anyway */ }
    },

    /**
     * Every request from here on to `cluster`, recorded so leaving the page puts it back (beforeUnmount). Not once the
     * page has gone: a read that ended after it was left pointed the whole session at that cluster.
     */
    pointAt(cluster) {
      if (!this.gone) {
        setCluster(cluster);
        this.pointedAtCluster = cluster;
      }
    },

    /**
     * Whether the page keeps looking on its own: while the workspace has no running pod (A to D, which
     * stays live, so a pull the kubelet retried or room that freed up is seen), while the page can't
     * read it (F), and while the dev server or the dependencies come up (E). Never for a preview.
     */
    startPolling() {
      if (this.gone || this.clusterGone || this.startPreview) {
        return false;
      }
      if (this.restarting) {
        return true;
      }

      return !!this.workspace && !this.stopped && !this.refused && (this.notReady || this.serverComing);
    },

    /**
     * Read again every two seconds while it starts, for the first three minutes, then every five
     * (workspace-start-view.mjs startPollDelay) until it runs; every ten while it can't start, can't be
     * read, or its dev server comes up.
     *
     * The page otherwise re-reads when the registrar changes, and dev-api rewrites that every
     * fifteen seconds, so a step the pod reached would show up to half a minute late. One loop at
     * a time; it ends itself once there is nothing to wait for, or the page goes.
     */
    pollWhileStarting() {
      if (this.startPoll) {
        return;
      }
      if (!this.startPolling()) {
        this.startPollFrom = 0;

        return;
      }
      this.startPollFrom = this.startPollFrom || Date.now();
      const delay = () => {
        let state = this.start?.state === 'cannot' ? 'cannot' : '';

        if (this.restarting) {
          state = 'waiting';
        } else if (this.pod && this.serverComing) {
          state = 'server';
        }

        return startPollDelay({ from: this.startPollFrom, now: Date.now(), state });
      };
      const step = async() => {
        this.startPoll = null;
        if (!this.startPolling()) {
          this.startPollFrom = 0;

          return;
        }
        await this.refresh().catch(() => {});
        if (!this.startPoll && this.startPolling()) {
          this.startPoll = setTimeout(step, delay());
        } else if (!this.startPoll) {
          this.startPollFrom = 0;
        }
      };

      this.startPoll = setTimeout(step, delay());
    },

    /** Where the start is: dev-api's reading, or, from a dev-api without the route, the pod and its events read here. */
    async readStart() {
      const name = this.wsName;
      const start = await startRead({
        ask:       () => workspaceStart(name),
        pieces:    () => (this.member ? null : workspaceStartPieces(name)),
        replicas:  this.workspace?.replicas || 0,
        startedAt: this.startAskedAt,
      }).catch(() => null);

      if (!this.gone && name === this.wsName) {
        // A person has only dev-api to ask, so one read it did not answer says nothing new.
        this.start = this.member && start?.fallback ? this.start : start;
      }
    },

    /** Its running pod's name, '' for none. A person's is up once it is ready, or once its start says that it runs. */
    async podNow() {
      if (!(this.workspace.replicas > 0)) {
        return '';
      }
      if (!this.member) {
        return await workspacePod(this.wsName).catch(() => '') || '';
      }
      if (!(this.workspace.ready > 0)) {
        await this.readStart();
      }

      return this.workspace?.ready > 0 || this.start?.state === 'running' ? this.wsName : '';
    },

    /** The last line its container printed, '' for none, or while Rancher doesn't let the person read it. */
    async lastLogLine() {
      const pod = this.member ? await workspacePod(this.wsName).catch(() => '') : this.pod;

      return pod ? workspaceLogTail(this.wsName, pod) : '';
    },

    /**
     * A person's workspace that the list was read without. One made a moment ago has its setup before dev-api's list has
     * it, and is drawn as starting; any other is not here, or not theirs.
     */
    async notListed(over) {
      // One shared with them that isn't any more has nothing to ask about.
      const setup = this.setup || (this.isSharedWorkspace ? null : await readSetup(this.wsName));

      if (over()) {
        return;
      }
      this.workspace = setupActive(setup) ? workspaceFromSetup(setup) : null;
      this.restarting = false;
      // What this read saw, so that the next push that has its row reads again, though the row is the one from before.
      this.listedAs = 'null';
      this.pollWhileStarting();
    },

    async resolveShared() {
      const name = this.wsName;

      try {
        const list = await listSharedWorkspaces();
        const hit = (Array.isArray(list) ? list : []).find((w) => w && w.name === name) || null;

        if (this.wsName === name) {
          this.sharedRecord = hit;
          if (hit?.owner) {
            this.owner = hit.owner;
          }
        }
      } catch {
        /* ignore */
      } finally {
        if (this.wsName === name) {
          this.sharedChecked = name;
        }
      }
    },

    /**
     * A workspace shared with the person is marked as new in their lists until they open it, whichever way they came:
     * dev-api is told here, once. Only the shared list says whether it still is new, not the row this page is drawn from.
     */
    async noteOpened() {
      const name = this.wsName;

      if (this.openedNoted === name) {
        return;
      }
      this.openedNoted = name;
      const row = this.sharedRecord?.name === name ? this.sharedRecord : (await listSharedWorkspaces().catch(() => [])).find((w) => w?.name === name);

      if (row?.seen === false && !this.gone) {
        this.seenWait = pageVisit().onVisit(() => markWorkspaceSeen(name).catch(() => {}));
      }
    },

    /** Read the workspace again. `latest` is the newest read, which is the one that answers. */
    refresh() {
      this.latest = this.readPage();

      return this.latest;
    },

    async readPage() {
      // Reads overlap (the list's push, the start's poll, a press): one that ends after a later one began, or after the
      // page has gone, says nothing.
      const read = Symbol('read');
      const over = () => this.gone || this.reading !== read;

      this.reading = read;
      this.member = await adminAnswer() === false;
      if (over()) {
        return;
      }
      // Until the workspace is known, BASE may be pointed at the wrong cluster - a downstream
      // workspace is not in `local` - so resolve the cluster from the Installation first, and keep
      // trying each poll until it is known (the first read of the Installation list can miss).
      // Once the workspace is loaded, the setCluster below keeps BASE on its cluster.
      // A person's row says its cluster, its owner and whether it is shared, so theirs starts with the row below.
      if (!this.member && (!this.workspace?.cluster || this.clusterGone)) {
        await this.resolveCluster();
      }

      if (this.resolveShared && !this.member && !this.isSharedWorkspace && this.sharedChecked !== this.wsName && (this.notYours || !this.owner)) {
        await this.resolveShared();
      }

      // Someone else's: nothing more of it is read, polled or started, and the page draws it as one that is not here.
      if (this.notYours) {
        this.workspace = null;
        this.restarting = false;

        return;
      }

      // Nothing to look up on a cluster that is not registered: resolveCluster has already
      // drawn what there is to draw from the Installation.
      if (this.clusterGone) {
        return;
      }

      // It throws only for a person, when the list itself could not be read: no answer, which is not "not here".
      const fresh = await getWorkspace(this.wsName).catch(() => undefined);

      if (over()) {
        return;
      }
      if (fresh === undefined) {
        this.restarting = true;
        this.pollWhileStarting();

        return;
      }
      if (this.member) {
        if (!fresh) {
          await this.notListed(over);

          return;
        }
        this.owner = fresh.owner || this.owner;
        noteRole(this.wsName, fresh.role || '');
      }
      const resolved = fresh
        ? (this.sharedMeta ? {
          ...this.sharedMeta,
          ...fresh,
          shareRole:        this.sharedMeta.shareRole || this.sharedMeta.role || fresh.shareRole || fresh.role,
          ownerDisplayName: this.sharedMeta.ownerDisplayName || this.sharedMeta.ownerName || fresh.ownerDisplayName || fresh.ownerName,
          ownerRemoved:     Boolean(this.sharedMeta.ownerRemoved || this.sharedMeta.ownerState === 'removed' || fresh.ownerRemoved),
        } : fresh)
        : (this.sharedMeta ? {
          ...this.sharedMeta,
          state:    this.sharedMeta.state || 'running',
          replicas: this.sharedMeta.replicas ?? (this.sharedMeta.state === 'stopped' ? 0 : 1),
          ready:    this.sharedMeta.ready ?? (this.sharedMeta.state === 'running' ? 1 : 0),
        } : null);

      if (!resolved) {
        // No namespace is not the same as no workspace. A workspace being re-rendered onto a
        // changed App has its namespace deleted and made again, and for those seconds - or for
        // one failed request - this page used to declare it deleted, stop polling, and tear
        // down the conversation that was open in it. The conversation runs in the agent pod and
        // was never affected. The Installation is the workspace's identity: while it stands,
        // keep what is on screen and keep looking.
        //
        // And a request that failed is not a request that answered "no". Rancher restarting
        // underneath this page made every lookup fail for a minute, and the page took that
        // for a deletion and stopped asking - so it stayed a "may have been deleted" banner
        // until somebody reloaded it. Absence is only believed when the Installation lookup
        // itself answered: it found nothing, or Rancher refused it, or this person cannot see
        // Installations at all (workspace-lookup.mjs). Only no answer keeps the page and keeps polling.
        let instance;

        try {
          instance = await workspaceInstance(this.$store, this.wsName);
        } catch (e) {
          instance = workspaceLookupRefused(e, { canSeeInstallations: appsPlusAvailable(this.$store) }) ? null : undefined;
        }
        if (over()) {
          return;
        }

        if (instance !== null) {
          if (!this.workspace && instance) {
            // First open of a workspace still coming up - a downstream one whose cluster is
            // provisioning, or whose namespace has not answered yet. The Installation is already
            // here, so show the workspace as starting from it rather than a blank "not answering"
            // page; the next poll fills in the real record once the namespace answers.
            this.workspace = workspaceFromInstance(instance);
            this.restarting = false;
            if (this.workspace.cluster) {
              this.pointAt(this.workspace.cluster);
            }
          } else {
            // A workspace already on screen missed a lookup - a re-render, a flap. Keep it and say
            // it is catching up rather than tearing it down.
            this.restarting = true;
          }
          this.pollWhileStarting();

          return;
        }
        this.workspace = null;
        this.restarting = false;

        return;
      }
      this.restarting = false;
      this.workspace = resolved;

      // Point everything that follows at the cluster this workspace is actually on. It is set
      // here rather than by the router because a page is about one workspace and every request
      // it makes is about that workspace's cluster: see setCluster.
      if (this.workspace?.cluster) {
        this.pointAt(this.workspace.cluster);
      }

      // Opening a paused workspace starts it: a workspace is here because someone came to use it,
      // whoever or whatever paused it. Once per open; the next poll reads it as `starting`. One paused
      // while its page stood open stays paused: the page of a tab nobody looked at undid every pause. So does
      // one an administrator paused with a reason, which the page gives beside Start it. On a
      // Rancher with no room for it, it is only opened (`open`): the page says why it did not start.
      // ── workspace design ── Starting a pod is a write: only once a person is here (visit-gate.mjs),
      // never under a preview, never after the person paused it here, and never while it waits in line.
      this.sawRunning = this.sawRunning || fresh?.replicas > 0;
      if (!this.autoStarted && !this.sawRunning && !this.heldStopped && !this.workspace?.pausedBy && !this.startPreview && !ROOM_PREVIEW && !this.roomLine && !this.isSharedViewer && this.workspace?.state === 'stopped' && !this.startWait) {
        this.startWait = pageVisit().onVisit(() => {
          if (this.gone || this.autoStarted || this.sawRunning || this.heldStopped || this.workspace?.state !== 'stopped') {
            return;
          }
          this.autoStarted = true;
          this.startIt('open').then(() => this.refresh()).catch(() => {});
        });
      }
      // Someone started it: whatever refused a start before is over.
      if (this.workspace.replicas > 0) {
        this.refused = null;
        this.held = null;
        this.answeredLine = null;
      }

      // Only ask for the pod when there could be one: a stopped workspace has none.
      const foundPod = await this.podNow();

      if (over()) {
        return;
      }
      this.pod = foundPod || (this.isSharedWorkspace && this.workspace.state === 'running' ? (this.workspace.pod || this.wsName) : '');
      if (!this.pod && this.workspace.replicas > 0) {
        this.startAskedAt = this.startAskedAt || Date.now();
      }
      if (this.pod && !this.podSeenAt) {
        this.podSeenAt = Date.now();
      } else if (!this.pod) {
        this.podSeenAt = 0;
      }
      // Where the start is, while there is one to say: no running pod yet, or not ready yet. Asked
      // on every read while it isn't ready, a running answer included: in a roll the remembered pod
      // is the old one, and only the start says the new one is in its init container.
      const following = this.workspace.replicas > 0 && (!this.pod || !(this.workspace.ready > 0));

      if (following) {
        // A person's was read for their pod, above.
        if (!this.member) {
          await this.readStart();
        }
      } else {
        this.start = null;
        this.startAskedAt = 0;
        // Its next start is another one. While it is stopped its turn may just have come, before the start is seen here.
        this.roomWaitedAt = this.workspace.replicas > 0 ? 0 : this.roomWaitedAt;
      }
      // The log's last line, only while the workspace is still coming up: quoted when the dev
      // server or the dependencies stall, and once the workspace is running it is the terminal's
      // job rather than this page's.
      const logTail = this.starting && this.pod ? await this.lastLogLine() : '';

      if (logTail !== this.logTail || !this.logSince) {
        this.logSince = Date.now();
      }
      this.logTail = logTail;
      // Only while it looks unready, and not on every poll: one exec answers whether the dev
      // server was stopped on purpose, which is the difference between a workspace that cannot
      // be used and one that simply is not serving a page.
      if (!(this.workspace.ready > 0) && this.pod && !this.viewsOnly && document.visibilityState !== 'hidden' && Date.now() - this.devPausedAt > 15000) {
        this.devPausedAt = Date.now();
        this.devPaused = await devServerState(this.wsName).then((d) => d.paused).catch(() => false);
      } else if (this.workspace.ready > 0) {
        this.devPaused = false;
      }
      // Read again soon rather than on the registrar's schedule while there is a start to follow.
      // A restart, a rollout, a first boot - all of them end the same way.
      this.pollWhileStarting();
    },

    async run(action, done) {
      this.error = '';
      this.busy = true;

      try {
        await action();
        await this.refresh();
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      } finally {
        this.busy = false;
      }
    },

    /** Ask for its start: `open` only opens a paused one, `wait` waits in line when there is no room, `now` does not. */
    async startIt(how) {
      await startWorkspaceVia(this.wsName, how).then((answer) => this.startTook(answer), (e) => this.startRefused(e));
    },

    /** What a start came to: taken, in line, or nothing at all because there is no room. This page says which itself. */
    async startTook(answer) {
      // Only opened, and an administrator paused it since the page read it: the next read says who, and why.
      if (answer?.pausedBy) {
        return;
      }
      const came = startAnswered(answer, { press: false });

      this.refused = null;
      if (came === 'held') {
        // The level is read before it is said, or the last reading's could deny it.
        await readRoomAgain();
      }
      this.held = came === 'held' ? answer.held : null;
      this.answeredLine = came === 'in-line' ? answer.line : null;
      if (came === 'started') {
        this.startAsked();
      }
    },

    /** Start now or Take it out, on its place in line. Taken out, a paused one stays paused while this page is open. */
    actInLine(id) {
      return this.run(async() => {
        if (!await roomAct(id, this.roomLine, (question) => this.askText(question))) {
          return;
        }
        // Started by the press, or not to be started: either way not because there is room.
        this.roomWaitedAt = 0;
        if (id === 'take-out') {
          this.heldStopped = true;
          this.answeredLine = null;
        }
      }, () => {});
    },

    /** Said only of what lasts: after a minute of it, and until a minute after it ended. */
    seeSlowed(now) {
      if (this.slowedNow) {
        this.slowed = this.slowed || now - Date.parse(this.slowedNow.since) >= SLOWED_MS;
        this.slowedAt = now;
      } else if (now - this.slowedAt >= SLOWED_MS) {
        this.slowed = false;
      }
    },

    /** A start was asked for and taken: its first step is timed from now. */
    startAsked() {
      this.refused = null;
      this.start = null;
      this.startAskedAt = Date.now();
      // A new start is followed closely again, every two seconds for its first three minutes.
      this.startPollFrom = Date.now();
    },

    /** A start request refused: said as the start that can't begin (WorkspaceStart's D), not swallowed. */
    startRefused(e) {
      this.refused = { message: e?.message || String(e) };
    },

    /** The one way to start a workspace from this page: G's Open it, H's answers, and D's Try again after a refused start. */
    startStopped(how = 'wait') {
      this.roomWaitedAt = 0;

      return this.run(() => this.startIt(how), () => {});
    },

    /** The one way on from a workspace this person can't open (phase1-design.md 5.1); in the modal, the route change closes it. */
    goToWorkspaces() {
      this.$router.push({ name: WORKSPACES_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } });
    },

    /**
     * Take the pod down and let the Deployment make a new one: D's caret, B's when dev-api can't
     * restart it, and a leased workspace's stuck dependencies.
     *
     * The one action that helps a workspace that is up but not answering - a container that
     * OOMed mid-install, a dev server wedged before the port opened - and it is safe: the
     * checkout, the artifacts and the conversations are all outside the pod. The start is sent as
     * the person's (`manual`), so dev-api does not restart it again on its own, and as one that
     * does not wait (`now`): it takes back what it just gave up.
     */
    restartWorkspace() {
      this.roomWaitedAt = 0;

      return this.run(async() => {
        await setWorkspaceRunning(this.wsName, false);
        await setWorkspaceRunningVia(this.wsName, true, { manual: true, room: 'now' }).then((answer) => this.startTook(answer), (e) => this.startRefused(e));
      }, () => {});
    },

    /** D's Pause it, asked first when something of it would be lost: this open does not start it again on its own. */
    pauseWorkspace() {
      return this.run(() => pause({
        workspace: this.wsName, what: this.title, mine: !this.isSharedWorkspace, owner: String(this.workspace?.ownerDisplayName || '').split(/\s+/)[0],
      }, (question) => this.askText(question), () => {
        this.heldStopped = true;
        this.roomWaitedAt = 0;
      }).catch((e) => {
        throw new Error(roomRefused(e?.message || e, { named: identityQuoted(this.title) }));
      }), () => {});
    },

    /** A stuck dev server's restart, from before leasing: the pod stays. */
    restartDevServer() {
      return this.run(async() => {
        await restartDevServer(this.wsName);
        this.logSince = Date.now();
      }, () => {});
    },

    /** What WorkspaceStart's action asked for. A preview's actions do nothing: it writes nothing. */
    pickStart(id, prompt) {
      if (this.startPreview || this.busy) {
        return;
      }
      if (id === 'make-room') {
        if (this.noRoom) {
          openRoomFor(identityQuoted(this.title));
        } else {
          openRoom();
        }
      } else if (ROOM_PREVIEW) {
        return;
      } else if (this.roomLine) {
        this.actInLine(id);
      } else if (id === 'make') {
        this.run(() => retrySetup(this.wsName, 'now'), () => {});
      } else if (id === 'ask') {
        // A new drawer conversation with the prompt waiting in its box, unsent (overlay.ts), gated on agent setup.
        promptAgentWith(prompt, 'workspace-start', 'Prompting an agent starts your coding agent.').catch((e) => {
          this.error = e?.message || String(e);
        });
      } else if (id === 'restart') {
        this.restartWorkspace();
      } else if (id === 'pause') {
        this.pauseWorkspace();
      } else if (id === 'start' || id === 'wait' || id === 'retry') {
        this.startStopped(id === 'start' && this.heldNow ? 'now' : 'wait');
      } else if (id === 'restart-dev') {
        this.restartDevServer();
      } else if (id === 'members') {
        this.membersOpen = true;
      } else if (id === 'delete-workspace') {
        this.remove();
      }
    },

    /** Delete it while it is paused, when what it holds that GitHub does not can't be read: the question says so. */
    async remove() {
      const name = this.wsName;

      this.error = '';
      try {
        const gone = await this.askQuestion({
          ...questionWithHolds(deleteQuestion(this.title), null), work: () => deleteWorkspace(this.$store, name),
        });

        if (gone && this.embedded) {
          this.$emit('deleted');
        } else if (gone) {
          this.goToWorkspaces();
        }
      } catch (e) {
        this.error = e?.message || String(e);
      }
    },
  },
};
</script>

<template>
  <!-- An address's pull request view: its dialog at once, at its final size and on its tab, loading (PrViewLoading). -->
  <UiModal
    v-if="$fetchState.pending && linkedPr"
    size="large"
    title="Pull request"
    sheet-header
    instant
    back-label="Back to the workspace"
    @close="closeLinkedPr"
  >
    <PrViewLoading
      part="all"
      :tabs="linkedTabs"
      :tab="focusTab(linkedPr.focus)"
      :number="prNumber"
      inset
    />
  </UiModal>
  <UiLoading v-else-if="$fetchState.pending" />
  <!--
    Not here, someone else's, refused, or no Installations to see: one state for all four, so the words never say which
    (S4, P2.13 part 2). Decided before the start view: only a lookup nobody answered (`restarting`) waits, so someone
    who can't open this workspace never sees where its start is.
  -->
  <Box
    v-else-if="notYours || (!workspace && !(restarting && startInput))"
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
  <!-- In place of the page it cannot draw yet, rather than a banner over nothing (the notification rules): F. -->
  <WorkspaceStart
    v-else-if="!workspace"
    :input="startInput"
  />
  <Stack
    v-else
    gap="2"
    fill
  >
    <!--
      Its cluster is gone: said plainly, because "the pod is not answering" reads as something
      that will pass, and this will not until the workspace is made somewhere that exists.
    -->
    <UiBanner
      v-if="clusterGone"
      color="warning"
      :label="clusterGoneWords"
    />
    <!--
      No banner here for a workspace that is restarting: the start's card below says it, in place
      of the rail, and `restarting` is also set for a lookup that simply missed a poll while the pod
      is up and fine, when "it isn't answering" is not even true.
    -->
    <UiBanner
      v-if="error"
      color="error"
      :label="error"
    />

    <!--
      Until its pod runs, the start (designs/workspace-start) stands in for the rail: where it is,
      what is taking too long, why it can't start and what helps, or that it is paused or in line. Every
      button on the rail needs a pod to run in, and a page of buttons that do nothing is worse than
      a card that says why.
    -->
    <WorkspaceStart
      v-if="startInput"
      :input="startInput"
      :busy="busy"
      @pick="pickStart"
    />

    <!--
      Up, but the dev server (or, leased, the dependencies) is not ready yet: a line, not a wall,
      since everything else on the page works meanwhile; boxed with what helps once it is stuck.
    -->
    <!-- In the body's inset, as the rail under it is: flush against a modal's edge it read as a stray line (L4). -->
    <Box
      v-if="serverInput"
      inset
      flush-bottom
    >
      <WorkspaceStart
        :input="serverInput"
        :busy="busy"
        @pick="pickStart"
      />
    </Box>

    <Box
      v-if="slowedWords"
      inset
      flush-bottom
    >
      <UiStatusLine
        state="waiting"
        role="status"
        data-testid="dev-workspace-slowed"
      >
        {{ slowedWords }}
      </UiStatusLine>
    </Box>

    <WorkspaceRail
      v-if="!startInput && !stopped && !notReady && !preview"
      :workspace="workspace"
      :pr="prNumber"
      :issue="issueNumber"
      :link="linkDismissed ? null : link"
      :embedded="embedded"
      :pr-first="prFirst"
      :can-share="canShare"
      @rest="restShown = true"
      @members="membersOpen = true"
      @deleted="$emit('deleted')"
    />

    <!-- A preview: the build, its state and its link. -->
    <Box
      v-if="!startInput && !stopped && !notReady && preview"
      pad="5"
      fill
    >
      <WorkspacePreview :workspace="workspace" />
    </Box>
    <MembersSheet
      v-if="membersOpen && canShare"
      @close="membersOpen = false"
    />
    <UiDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />
  </Stack>
</template>
