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
import {
  Box, Row, Stack, UiBanner, UiButton, UiCode, UiEmptyState, UiLoading, UiModal, UiSplitButton, UiText
} from '../ui';
import WorkspacePreview from '../components/WorkspacePreview.vue';
import WorkspaceRail from '../components/WorkspaceRail.vue';
import PrViewLoading from '../components/pr/PrViewLoading.vue';
import { linkOf } from '../workspace-link.mjs';
import { readKept, writeKept } from '../page-memory.mjs';
import { prTabs, focusTab } from '../components/pr/pr-view.mjs';
import { appsPlusAvailable, workspaceInstance } from '../apps';
import { workspaceLookupRefused } from '../workspace-lookup.mjs';
import { devServerState } from '../workspace-tools';
import {
  getWorkspace, takeRegistrar, setWorkspaceRunning, workspacePod, workspaceLogTail, setCluster, activeCluster, workspaceFromInstance, missingCluster, workspaceIdentity
} from '../api';
import { rememberWorkspace } from '../recent';
import {
  BLANK_CLUSTER, DEV_PRODUCT, LABEL_CLUSTER, LABEL_ROLE, WORKSPACES_ROUTE
} from '../config/constants';
import { identityOf } from '../workspace-identity.mjs';
import { noteRole } from '../workspace-status';
import { sayShowing, setupActive, workspaceSetups } from '../workspace-service';
import { watch } from '../events';
import { everyWhileShown } from '../read-pacing.mjs';
import { pageVisit } from '../visit-gate.mjs'; // ── workspace design ── writes only on a person's visit

const REFRESH_MS = 5000;

/** How often this page tells dev-api it is showing a workspace from before leasing: dev-api believes it for twelve minutes. */
const SHOWING_MS = 5 * 60_000;

export default {
  name: 'DevWorkspaceDetail',

  components: {
    Box, Row, Stack, UiBanner, UiButton, UiCode, UiEmptyState, UiLoading, UiModal, UiSplitButton, UiText, WorkspacePreview, WorkspaceRail, PrViewLoading,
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
      /** Whether its dev server was stopped on purpose, which is not the same as not being up. */
      devPaused:   false,
      devPausedAt: 0,
      workspace:    null,
      pod:          '',
      // The last line the container printed, while it is still starting. See refresh.
      logTail:      '',
      error:        '',
      busy:         false,
      stopRegistrar: null,
      // Whether this open has already spun a stopped workspace back up. Once: the poll re-reads
      // it as `starting`, and a second start would only race the first. See refresh.
      autoStarted:  false,
      /**
       * The quick look while there is no pod yet: every two seconds rather than on the registrar's
       * next change, which is up to twenty seconds after a pod is up. See pollWhileStarting.
       */
      startPoll:    null,
      startPollUntil: 0,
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

    /** Read, and not leased: a workspace from before leasing, the only kind dev-api's idle stop stops. */
    fromBeforeLeasing() {
      return !!this.workspace && !identityOf(this.workspace).leased;
    },

    /** True while there is no pod to talk to yet. */
    starting() {
      return !!this.workspace && this.workspace.state !== 'running' && this.workspace.state !== 'stopped';
    },

    /**
     * Whether the workspace is up enough to be worked in: a pod that reports ready.
     *
     * Until it is, the stages and their buttons are a page of things that cannot be pressed -
     * an agent cannot run a command, a dev server is not serving, and the evidence is whatever
     * the last workspace left behind. So the page shows what state it is in, what its container
     * last said, and the two things that help: look again, or restart it. The conversations are
     * unaffected either way; they run in the agent pod.
     */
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
     */
    notReady() {
      return !!this.workspace && !this.stopped && !this.clusterGone && !this.pod;
    },

    /**
     * Up, but not serving yet: worth a line, not worth hiding the page for. Not while setup is still checking out and
     * starting the agent: "everything else works now" was said over a setup with two minutes to go (W4), and the
     * setup's own steps say what is happening.
     */
    serverComing() {
      // Not behind a pull request view a host opened on its own (prFirst): the page under it is not drawn yet.
      return !this.prFirst && !!this.workspace && !!this.pod && !this.stopped && !(this.workspace.ready > 0) && !this.devPaused && !setupActive(workspaceSetups.byName[this.wsName]);
    },

    /** What to say about a workspace that is not ready yet. */
    notReadyLabel() {
      if (this.restarting) {
        return `${ this.wsName } is restarting: its pod is not answering yet.`;
      }
      // This page started it, having found it stopped: the spin-down stops a workspace nobody has
      // touched in 45 minutes, and the pod is usually back within seconds.
      if (this.autoStarted && (this.workspace?.state === 'starting' || this.starting)) {
        return `${ this.wsName } was stopped while idle and is starting again.`;
      }
      if (this.workspace?.state === 'starting' || this.starting) {
        return `${ this.wsName } is starting up: its pod is not running yet. A first boot pulls the image and lays out the tree.`;
      }

      return `${ this.wsName } has no ready pod right now, so there is nothing to run commands in.`;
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
    /**
     * Held out of the spin-down while this page is shown: the one workspace being watched is the one a
     * stop would be felt on. dev-api stops idle workspaces since step 11 (dev-api/idle-stop.mjs) and is
     * told here, every few minutes while the tab is seen; only a workspace from before leasing is ever
     * stopped, so only one of those is said. Which kind it is is its identity's `leased` (step 17), known
     * once the workspace has been read, rather than whether its name starts with `lte-`.
     */
    fromBeforeLeasing: {
      handler(legacy) {
        if (legacy && !this.stopShowing && !this.gone) {
          const showing = () => sayShowing(this.wsName).catch(() => {});

          // ── workspace design ── presence is a write as the person: said from a visit (visit-gate.mjs), never from a capture.
          this.stopShowing = () => this.stopShowingWait?.();
          this.stopShowingWait = pageVisit().onVisit(() => {
            if (!this.gone) {
              showing();
              this.stopShowing = everyWhileShown(showing, SHOWING_MS);
            }
          });
        }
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
      const row = JSON.stringify((doc?.workspaces || []).find((w) => w.name === this.wsName) || null);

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
    this.stopShowing?.();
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
     * Look again every two seconds while the workspace has no pod, for up to three minutes.
     *
     * The page otherwise re-reads when the registrar changes, and dev-api rewrites that every
     * fifteen seconds: a workspace the spin-down had stopped came back in a second and its page
     * still said "starting up" for most of half a minute, until it was refreshed by hand. One
     * loop at a time; it ends itself once there is a pod, or the page goes.
     */
    pollWhileStarting() {
      if (this.startPoll) {
        return;
      }
      this.startPollUntil = Date.now() + 3 * 60_000;
      const step = async() => {
        this.startPoll = null;
        if (!this.workspace || this.pod || this.stopped || Date.now() > this.startPollUntil || this.gone) {
          return;
        }
        await this.refresh({ quick: true }).catch(() => {});
        if (!this.pod && !this.gone && Date.now() < this.startPollUntil) {
          this.startPoll = setTimeout(step, 2000);
        }
      };

      this.startPoll = setTimeout(step, 2000);
    },

    async refresh({ quick = false } = {}) {
      // Until the workspace is known, BASE may be pointed at the wrong cluster - a downstream
      // workspace is not in `local` - so resolve the cluster from the Installation first, and keep
      // trying each poll until it is known (the first read of the Installation list can miss).
      // Once the workspace is loaded, the setCluster below keeps BASE on its cluster.
      if (!this.workspace?.cluster || this.clusterGone) {
        await this.resolveCluster();
      }

      // Nothing to look up on a cluster that is not registered: resolveCluster has already
      // drawn what there is to draw from the Installation.
      if (this.clusterGone) {
        return;
      }

      const fresh = await getWorkspace(this.wsName);

      if (!fresh) {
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

          return;
        }
        this.workspace = null;
        this.restarting = false;

        return;
      }
      this.restarting = false;
      this.workspace = fresh;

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

      // Opening a stopped workspace starts it: the spin-down (dev-api's idle stop) leaves idle ones
      // stopped, and this is the "spin up" half - a workspace is here because someone came to
      // use it. Once per open; the next poll reads it as `starting`.
      // ── workspace design ── Starting a pod is a write: only once a person is here (visit-gate.mjs).
      if (!this.autoStarted && this.workspace?.state === 'stopped' && !this.startWait) {
        this.startWait = pageVisit().onVisit(() => {
          if (this.gone || this.autoStarted || this.workspace?.state !== 'stopped') {
            return;
          }
          this.autoStarted = true;
          setWorkspaceRunning(this.wsName, true, this.workspace.cluster)
            .then(() => this.refresh())
            .then(() => this.pollWhileStarting())
            .catch(() => {});
        });
      }

      // Only ask for the pod when there could be one: a stopped workspace has none.
      this.pod = this.workspace.replicas > 0 ? await workspacePod(this.wsName) || '' : '';
      // No pod yet on a workspace that is meant to have one: look again soon rather than on the
      // registrar's schedule. A restart, a rollout, a first boot - all of them end the same way.
      if (!this.pod && !this.stopped && this.workspace.replicas > 0) {
        this.pollWhileStarting();
      }
      // The log's last line, only while the workspace is still coming up. It is the difference
      // between "Starting up" and knowing it is four minutes into an install, and once the
      // workspace is running it is the terminal's job rather than this page's.
      this.logTail = this.starting && this.pod ? await workspaceLogTail(this.wsName, this.pod) : '';
      // Only while it looks unready, and not on every poll: one exec answers whether the dev
      // server was stopped on purpose, which is the difference between a workspace that cannot
      // be used and one that simply is not serving a page.
      if (!(this.workspace.ready > 0) && this.pod && document.visibilityState !== 'hidden' && Date.now() - this.devPausedAt > 15000) {
        this.devPausedAt = Date.now();
        this.devPaused = await devServerState(this.wsName).then((d) => d.paused).catch(() => false);
      } else if (this.workspace.ready > 0) {
        this.devPaused = false;
      }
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

    /**
     * The one way to start a workspace from this page.
     *
     * The list is where a workspace is started and stopped, and the banner that stands in for the
     * page while it is stopped offers it here.
     */
    startStopped() {
      return this.run(() => setWorkspaceRunning(this.wsName, true), () => {});
    },

    /**
     * Take the pod down and let the Deployment make a new one.
     *
     * The one action that helps a workspace that is up but not answering - a container that
     * OOMed mid-install, a dev server wedged before the port opened - and it is safe: the
     * checkout, the artifacts and the conversations are all outside the pod.
     */
    /** The one way on from a workspace this person can't open (phase1-design.md 5.1); in the modal, the route change closes it. */
    goToWorkspaces() {
      this.$router.push({ name: WORKSPACES_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } });
    },

    restartWorkspace() {
      return this.run(async() => {
        await setWorkspaceRunning(this.wsName, false);
        await setWorkspaceRunning(this.wsName, true);
      }, () => {});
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
  <Box
    v-else-if="!workspace"
    pad="5"
    fill
  >
    <!-- In place of the page it cannot draw yet, rather than a banner over nothing (the notification rules). -->
    <UiEmptyState
      v-if="restarting"
      icon="icon-refresh"
      :title="`${ wsName } is restarting`"
      description="Its pod is not answering right now, or this Rancher is restarting. Conversations carry on, and this page catches up in a moment."
    />
    <!--
      Not here, refused, or no Installations to see: one state for all three, so the words never say which (S4).
    -->
    <UiEmptyState
      v-else
      icon="icon-folder"
      title="You can't open this workspace"
      description="It isn't here, or it isn't shared with you."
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
      No banner here for a workspace that is restarting.

      The notice below says the same sentence and carries the two things that help - Look again,
      Restart it - and the line about conversations carrying on. This one said it first, in full
      width, with nothing to press, so the page opened with the same fact twice and the useless
      copy on top. `restarting` is also set for a lookup that simply missed a poll while the pod
      is up and fine, and "its pod is not answering right now" is then not even true.
    -->
    <UiBanner
      v-if="error"
      color="error"
      :label="error"
    />

    <!--
      A stopped workspace is one line and the button that fixes it, and nothing else.

      Everything below it needs a pod: one sentence and the button that fixes it is better than a
      page of controls that each say the workspace is stopped in its own way. In place, not a banner.
    -->
    <Box
      v-if="stopped"
      pad="3"
      bordered
      radius="card"
    >
      <Row
        gap="4"
        align="center"
        wrap
      >
        <UiText>This workspace is stopped, so there is nothing to talk to.</UiText>
        <UiButton
          variant="secondary"
          size="small"
          :disabled="busy"
          :busy="busy"
          @click="startStopped"
        >
          Start it
        </UiButton>
      </Row>
    </Box>

    <!--
      Up, but the dev server is not serving yet. A line, not a wall: everything on the page
      works while webpack finishes, which takes one to three minutes after a restart.
    -->
    <!-- In the body's inset, as the rail under it is: flush against a modal's edge it read as a stray line (L4). -->
    <Box
      v-if="serverComing"
      inset
      flush-bottom
    >
      <UiText
        size="sm"
        tone="muted"
        role="status"
      >
        {{ wsName }} is up and its dev server is still compiling, so anything that opens the app in a browser will not answer for a minute or two. Everything else works now.
      </UiText>
    </Box>

    <!--
      Not ready: the state, what the container last said, and the two things that help. The
      stages are not drawn at all - every button on them needs a pod to run in, and a page of
      buttons that do nothing is worse than a sentence that says why.
    -->
    <Box
      v-if="notReady"
      inset
    >
      <Stack gap="2">
        <Row
          gap="4"
          align="center"
          wrap
        >
          <UiText weight="medium">
            {{ notReadyLabel }}
          </UiText>
          <UiButton
            variant="secondary"
            size="small"
            :disabled="busy"
            @click="refresh"
          >
            Look again
          </UiButton>
          <UiButton
            variant="secondary"
            size="small"
            :disabled="busy"
            @click="restartWorkspace"
          >
            Restart it
          </UiButton>
        </Row>
        <UiCode
          v-if="logTail"
          block
        >
          {{ logTail }}
        </UiCode>
        <UiText
          as="p"
          size="sm"
          tone="muted"
        >
          Its conversations are in the agent pod and are not affected by this; they carry on where
          they were once the workspace answers.
        </UiText>
      </Stack>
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
