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
// finish, a page that can't read the workspace, and a stopped one. `?start-preview=<state>`
// draws any of those from a fixture (workspace-start-view.mjs START_PREVIEWS) and writes nothing.
//
// From Finish on, a workspace with an owner who is not the viewer is "You can't open this workspace", as one that is
// not here is (P2.13 part 2): past its Installation, which says whose it is, nothing of it is read, and nothing is
// started. `?workspace-preview=not-yours` draws that state over any workspace, here and in the workspace modal, for a
// capture without a second person's data, and writes nothing.
import {
  Box, Stack, UiBanner, UiEmptyState, UiLoading, UiModal, UiSplitButton
} from '../ui';
import WorkspacePreview from '../components/WorkspacePreview.vue';
import WorkspaceRail from '../components/WorkspaceRail.vue';
import WorkspaceStart from '../components/WorkspaceStart.vue';
import PrViewLoading from '../components/pr/PrViewLoading.vue';
import { linkOf } from '../workspace-link.mjs';
import { readKept, writeKept } from '../page-memory.mjs';
import { prTabs, focusTab } from '../components/pr/pr-view.mjs';
import { appsPlusAvailable, workspaceInstance } from '../apps';
import { workspaceLookupRefused } from '../workspace-lookup.mjs';
import { devServerState, startDevServer, stopDevServer } from '../workspace-tools';
import {
  getWorkspace, takeRegistrar, setWorkspaceRunning, workspacePod, workspaceLogTail, setCluster, activeCluster, workspaceFromInstance, missingCluster, workspaceIdentity, workspaceStartPieces,
  registrarState, meNow, readMe, markWorkspaceSeen, listSharedWorkspaces,
} from '../api';
import { meRecordKeeps } from '../me-record.mjs';
import { rememberWorkspace } from '../recent';
import {
  BLANK_CLUSTER, DEV_PRODUCT, LABEL_CLUSTER, LABEL_OWNER, LABEL_ROLE, WORKSPACES_ROUTE
} from '../config/constants';
import { identityOf } from '../workspace-identity.mjs';
import { noteRole } from '../workspace-status';
import {
  setupActive, workspaceSetups, setWorkspaceRunningVia, workspaceStart
} from '../workspace-service';
import { promptAgentWith } from '../overlay';
import {
  startRead, startPollDelay, startPreviewInput, startStandsIn, START_PREVIEWS
} from '../workspace-start-view.mjs';
import { watch } from '../events';
import { pageVisit } from '../visit-gate.mjs'; // ── workspace design ── writes only on a person's visit

const REFRESH_MS = 5000;

/** `?workspace-preview=not-yours`: the state for someone else's workspace, drawn over this one. */
const NOT_YOURS_PREVIEW = 'not-yours';

export default {
  name: 'DevWorkspaceDetail',

  components: {
    Box, Stack, UiBanner, UiEmptyState, UiLoading, UiModal, UiSplitButton, WorkspacePreview, WorkspaceRail, WorkspaceStart, PrViewLoading,
  },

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

  async fetch() {
    // GET /me says whether this workspace is the viewer's, so it is known before anything of the workspace is read.
    await readMe().catch(() => null);
    await this.refresh();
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
      /** The role its Installation asks for, over the one its name implies. See LABEL_ROLE. */
      role:        '',
      /** Whose it is (LABEL_OWNER), from its Installation or its row in the list; '' for nobody, or not read yet. */
      owner:       registrarState.list?.workspaces?.find((w) => w.name === (this.name || this.$route?.params?.workspace))?.owner || '',
      /** Shared workspace record from GET /workspaces?scope=shared when this workspace is shared with the viewer. */
      sharedRecord:  null,
      /** Workspace name for which listSharedWorkspaces() has already been checked. */
      sharedChecked: '',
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
      /** The person pressed Stop it: this open never starts it again on its own. */
      heldStopped:  false,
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
    };
  },

  computed: {
    /** Which workspace: the host's (`name`), else the page's address. */
    wsName() {
      return this.name || this.$route.params.workspace;
    },

    sharedMeta() {
      const fromShared = this.sharedRecord?.name === this.wsName ? this.sharedRecord : null;
      const fromWs = this.workspace?.name === this.wsName ? this.workspace : null;
      const fromReg = (registrarState.list?.workspaces || []).find((w) => w.name === this.wsName) || null;
      const candidate = fromShared
        || ((fromWs?.shareRole || fromWs?.role) ? fromWs : null)
        || ((fromReg?.shareRole || fromReg?.role) ? fromReg : null);
      const r = candidate?.shareRole || candidate?.role || '';

      return (r === 'collaborator' || r === 'viewer') ? candidate : null;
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
      if (this.isSharedWorkspace) {
        return false;
      }

      return !meRecordKeeps(meNow.record, this.owner);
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

      return START_PREVIEWS.includes(asked) ? startPreviewInput(asked, { name: this.wsName, at: this.previewAt }) : null;
    },

    /**
     * What WorkspaceStart draws in place of the rail (A to D, F and G), or null while the rail is drawn: a refused
     * start, a stopped workspace, one the page can't read, or one with no running pod yet.
     */
    startInput() {
      const name = this.wsName;

      if (this.startPreview) {
        return this.startPreview.kind === 'server' ? null : this.startPreview;
      }
      if (this.refused) {
        return { kind: 'start', name, refused: this.refused };
      }
      if (this.stopped) {
        return { kind: 'stopped', name };
      }
      if (this.restarting && (!this.workspace || this.notReady)) {
        return { kind: 'waiting', name, since: this.restartingSince };
      }
      if (this.notReady) {
        return {
          kind: 'start', name, verdict: this.start, autoStarted: this.autoStarted, createdAt: this.workspace.createdAt,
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
        kind: 'server', name: this.wsName, leased: !this.fromBeforeLeasing, since: (this.start?.state === 'running' && this.start.runningSince) || this.podSeenAt, logLine: this.logTail, logSince: this.logSince,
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
    /** Found to be someone else's while open (Finish done in this tab): a start waiting on the person's visit is called off. */
    workspace(next) {
      if (next && this.isSharedWorkspace && next.seen === false) {
        next.seen = true;
        markWorkspaceSeen(next.name).catch(() => {});
      }
    },

    notYours(on) {
      if (on) {
        this.startWait?.();
        this.startWait = null;
        this.workspace = null;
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
    this.startWait?.();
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
        setCluster(cluster);
        this.pointedAtCluster = cluster;
      } catch { /* leave BASE as it is; a local workspace is found there anyway */ }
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
        await this.refresh({ quick: true }).catch(() => {});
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
        pieces:    () => workspaceStartPieces(name),
        replicas:  this.workspace?.replicas || 0,
        startedAt: this.startAskedAt,
      }).catch(() => null);

      if (!this.gone && name === this.wsName) {
        this.start = start;
      }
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

    async refresh({ quick = false } = {}) {
      // Until the workspace is known, BASE may be pointed at the wrong cluster - a downstream
      // workspace is not in `local` - so resolve the cluster from the Installation first, and keep
      // trying each poll until it is known (the first read of the Installation list can miss).
      // Once the workspace is loaded, the setCluster below keeps BASE on its cluster.
      if (!this.workspace?.cluster || this.clusterGone) {
        await this.resolveCluster();
      }

      if (this.resolveShared && !this.isSharedWorkspace && this.sharedChecked !== this.wsName && (this.notYours || !this.owner)) {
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

      const fresh = await getWorkspace(this.wsName);
      const resolved = fresh
        ? (this.sharedMeta ? {
          ...this.sharedMeta,
          ...fresh,
          shareRole:        this.sharedMeta.shareRole || this.sharedMeta.role || fresh.shareRole || fresh.role,
          ownerDisplayName: this.sharedMeta.ownerDisplayName || this.sharedMeta.ownerName || fresh.ownerDisplayName || fresh.ownerName,
          ownerRemoved:     Boolean(this.sharedMeta.ownerRemoved || this.sharedMeta.ownerState === 'removed' || fresh.ownerRemoved),
          seen:             this.sharedMeta.seen ?? fresh.seen,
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

        if (instance !== null) {
          if (!this.workspace && instance) {
            // First open of a workspace still coming up - a downstream one whose cluster is
            // provisioning, or whose namespace has not answered yet. The Installation is already
            // here, so show the workspace as starting from it rather than a blank "not answering"
            // page; the next poll fills in the real record once the namespace answers.
            this.workspace = workspaceFromInstance(instance);
            this.restarting = false;
            if (this.workspace.cluster) {
              setCluster(this.workspace.cluster);
              this.pointedAtCluster = this.workspace.cluster;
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
      //
      // Recorded as well as set, which the other two sites did and this one did not. The restore
      // on unmount only acts while `activeCluster()` is still what this page pointed it at, so a
      // move made without recording it is a move that is never undone: leave the page and the
      // whole session goes on addressing that downstream. That is how two workspaces came to be
      // created with a downstream's management id as their Fleet target - see
      // resolveWorkspaceCluster, which no longer reads the session's base for this.
      if (this.workspace?.cluster) {
        setCluster(this.workspace.cluster);
        this.pointedAtCluster = this.workspace.cluster;
      }

      // Opening a stopped workspace starts it: a workspace is here because someone came to use it,
      // whoever or whatever stopped it. Once per open; the next poll reads it as `starting`.
      // ── workspace design ── Starting a pod is a write: only once a person is here (visit-gate.mjs),
      // never under a preview, and never after the person stopped it here.
      if (!this.autoStarted && !this.heldStopped && !this.startPreview && !this.isSharedViewer && this.workspace?.state === 'stopped' && !this.startWait) {
        this.startWait = pageVisit().onVisit(() => {
          if (this.gone || this.autoStarted || this.heldStopped || this.workspace?.state !== 'stopped') {
            return;
          }
          this.autoStarted = true;
          setWorkspaceRunning(this.wsName, true, this.workspace.cluster)
            .then(() => this.startAsked(), (e) => this.startRefused(e))
            .then(() => this.refresh())
            .catch(() => {});
        });
      }
      // Someone started it: whatever refused a start before is over.
      if (this.workspace.replicas > 0) {
        this.refused = null;
      }

      // Only ask for the pod when there could be one: a stopped workspace has none.
      const foundPod = this.workspace.replicas > 0 ? await workspacePod(this.wsName).catch(() => '') || '' : '';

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
        await this.readStart();
      } else {
        this.start = null;
        this.startAskedAt = 0;
      }
      // The log's last line, only while the workspace is still coming up: quoted when the dev
      // server or the dependencies stall, and once the workspace is running it is the terminal's
      // job rather than this page's.
      const logTail = this.starting && this.pod ? await workspaceLogTail(this.wsName, this.pod) : '';

      if (logTail !== this.logTail || !this.logSince) {
        this.logSince = Date.now();
      }
      this.logTail = logTail;
      // Only while it looks unready, and not on every poll: one exec answers whether the dev
      // server was stopped on purpose, which is the difference between a workspace that cannot
      // be used and one that simply is not serving a page.
      if (!(this.workspace.ready > 0) && this.pod && document.visibilityState !== 'hidden' && Date.now() - this.devPausedAt > 15000) {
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

    /**
     * The one way to start a workspace from this page: G's Start it, and D's Try again after a
     * refused start.
     */
    startStopped() {
      return this.run(() => setWorkspaceRunning(this.wsName, true).then(() => this.startAsked(), (e) => this.startRefused(e)), () => {});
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
     * the person's (`manual`), so dev-api does not restart it again on its own.
     */
    restartWorkspace() {
      return this.run(async() => {
        await setWorkspaceRunning(this.wsName, false);
        await setWorkspaceRunningVia(this.wsName, true, { manual: true }).then(() => this.startAsked(), (e) => this.startRefused(e));
      }, () => {});
    },

    /** D's Stop it: replicas to 0, and this open does not start it again on its own. */
    stopWorkspace() {
      this.heldStopped = true;

      return this.run(() => setWorkspaceRunning(this.wsName, false), () => {});
    },

    /** A stuck dev server's restart, from before leasing: the pod stays. */
    restartDevServer() {
      return this.run(async() => {
        await stopDevServer(this.wsName);
        await startDevServer(this.wsName);
        this.logSince = Date.now();
      }, () => {});
    },

    /** What WorkspaceStart's action asked for. A preview's actions do nothing: it writes nothing. */
    pickStart(id, prompt) {
      if (this.startPreview || this.busy) {
        return;
      }
      if (id === 'ask') {
        // A new drawer conversation with the prompt waiting in its box, unsent (overlay.ts), gated on agent setup.
        promptAgentWith(prompt, 'workspace-start', 'Prompting an agent starts your coding agent.').catch((e) => {
          this.error = e?.message || String(e);
        });
      } else if (id === 'restart') {
        this.restartWorkspace();
      } else if (id === 'stop') {
        this.stopWorkspace();
      } else if (id === 'start' || id === 'retry') {
        this.startStopped();
      } else if (id === 'restart-dev') {
        this.restartDevServer();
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
      :label="`${ wsName } was made on cluster ${ workspace.cluster }, which is not registered in this Rancher any more. It has no pod and cannot get one; its conversations are in the agent pod and still open. Make it again on a cluster that is here, or delete it.`"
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
      what is taking too long, why it can't start and what helps, or that it is stopped. Every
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

    <WorkspaceRail
      v-if="!stopped && !notReady && !preview"
      :workspace="workspace"
      :pr="prNumber"
      :issue="issueNumber"
      :link="linkDismissed ? null : link"
      :embedded="embedded"
      :pr-first="prFirst"
      @rest="restShown = true"
    />

    <!-- A preview: the build, its state and its link. -->
    <Box
      v-if="!stopped && !notReady && preview"
      pad="5"
      fill
    >
      <WorkspacePreview :workspace="workspace" />
    </Box>
  </Stack>
</template>
