<script>
/**
 * The tools agents work with, one card each: what an agent uses it for, and only what the person can act on - a
 * status when it is down, signed out, failed or starting (or a count when it is capped), the one action they can
 * take, and a line saying what to do when something has failed (the person, 2026-12-05).
 *
 * It reads `allTools()`, which is the same dev-api call the workspace page and the agent's `tools` command use - so
 * what this shows and what an agent sees cannot drift apart.
 */
import LabeledSelect from '@shell/components/form/LabeledSelect';
import {
  Divider, Page, Row, Section, Stack, UiBadge, UiBanner, UiButton, UiDialog, UiFacts, UiLink, UiSkeleton, UiSpinner, UiSplitButton, UiStatusLine, UiTab, UiTable, UiTabs, UiText
} from '../ui';
import HooksPage from './HooksPage.vue';
import { readKept, writeKept } from '../page-memory.mjs';
import { inject } from 'vue';
import {
  TOOLS, TOOL_ORDER, WORKSPACE_TOOL, toolComing, toolHref, toolShut, toolLogsHref, startTool, renewTool, isUserToolKind,
} from '../tools';
import { knownStatus, workspaceTitle } from '../workspace-status';
import { identityQuoted } from '../workspace-identity.mjs';
import { lineLeft, lineNow, startAnswered, watchRoom } from '../room';
import { roomInLine } from '../room-words.mjs';
import RoomAction from '../components/room/RoomAction.vue';
import { promptAgentWith } from '../overlay';
import { hookPromptHelp } from '../hooks/prompt-help.mjs';
import { DEV_SOURCES, restSources } from '../ioc';
import { toolLimit, leaseLeft } from '../tool-limits.mjs';
import { ago } from '../workspace-rail';
import { listRanchers } from '../ranchers';
import {
  currentUserId, listAllWorkspaces, registrarState, meNow, readMe
} from '../api';
import { devApi } from '../http';
import { hooksState, refreshMyHooks, toggleSingleHook } from '../hooks/loader';
import {
  DEFAULT_TOOL_IMAGES,
  DEFAULT_TOOL_LIMITS,
  checkToolImageAllowed,
  checkUserToolsAccess,
  formatYourToolsSummary,
} from '../hooks/tool-yaml.mjs';
import { hookDisplayTitle, personalToolStopCopy } from '../hooks/ui-state.mjs';
import { settingsSource } from '../settings-source';
import HookPromptHelp from '../components/hooks/HookPromptHelp.vue';
import ToolStartModal from '../components/hooks/ToolStartModal.vue';
import { meRecordKeeps, meRecordAgentOwn, meRecordAdopted } from '../me-record.mjs';
import { installState, sharedBrowserRow } from '../install-state';
import { ask as askConnect } from '../connect';
import { startPersonBrowser } from '../browser-start';
import { CONNECTIONS } from '../connections.mjs';
import { browserSessionLine, browserSessionPreview, BROWSER_SESSION_PATH } from '../browser-session.mjs';
import VpnLogin from '../components/VpnLogin.vue';
import SharedBrowserState from '../components/setup/SharedBrowserState.vue';
import {
  installBrowserComing, installBrowserPhase, installBrowserArrived, installBrowserReading, INSTALL_BROWSER_ASK_EVERY_MS, INSTALL_BROWSER_ROW_WAIT_MS,
} from '../install-messages.mjs';
import { BROWSER_CONTEXTS_PATH } from '../browser-contexts';
import { watch as watchApi, nudge } from '../events';
import {
  VPN_PATH, vpnLogout, vpnPhaseWord
} from '../vpn';
import {
  readRancherMaster, installRancherMaster, removeRancherMaster, moveRancherMaster, controlRancherMaster, masterCommitUrl
} from '../rancher-master';

/** A tool's running instances, one row per workspace holding one: who, when its lease ends, and Open and Stop. */
const LEASE_HEADERS = [
  { name: 'workspace', label: 'Workspace', value: 'workspace' },
  { name: 'lease', label: 'Lease ends', value: 'expires' },
  {
    name: 'actions', label: '', align: 'right', width: 150
  },
];

/** The VPN phases that need the person, drawn as a warning: every other phase but connected is only on its way. */
const VPN_NEEDS_YOU = ['need-login', 'failed', 'down'];

/**
 * How long the page waits for its first reads (what is running, the VPN, rancher-master) before it draws without them.
 * Drawn sooner, the VPN's section arrived over the others and a spinner's line went from under the header (2026-12-06).
 */
const SETTLE_WAIT_MS = 4000;

/** Whether the last visit had a VPN section (page-memory.mjs): its place is held while the page reads. */
const VPN_KEPT = 'tools.vpn';

/** Plural labels for cluster-ceiling waiting copy (design review §2.3). */
const TOOL_LIMIT_PLURALS = { 'dev-server': 'dev servers', 'extension-live': 'live builds', e2e: 'e2e runners' };

/** Default per-person limits under the cluster ceiling (F23.3). */
const DEFAULT_PER_PERSON_LIMITS = { 'dev-server': 2, e2e: 1 };

export default {
  name: 'DevTools',

  components: {
    Divider, HooksPage, LabeledSelect, Page, Row, Section, Stack, UiBadge, UiBanner, UiButton, UiDialog, UiFacts, UiLink, UiSkeleton, UiSpinner, UiSplitButton, UiStatusLine, UiTab, UiTable, UiTabs, UiText, VpnLogin, SharedBrowserState, HookPromptHelp, ToolStartModal, RoomAction
  },

  /**
   * Where this page's data comes from, asked for rather than imported.
   *
   * `restSources()` as the default is the whole of it: with no provider above it, this page
   * talks to dev-api exactly as it did when it imported the functions. With one, it talks to
   * whatever the host gave it - a fixture, a second Rancher - without a line changing here.
   * See ioc.ts.
   */
  setup() {
    return { sources: inject(DEV_SOURCES, restSources()) };
  },

  data() {
    return {
      /** The shared VPN, watched: dev-api's /vpn. */
      vpn:          null,
      vpnLoginOpen: false,
      stopVpn:      null,
      /** What agents use the VPN for: Settings' words for it, so the two never differ. */
      vpnWhat:      CONNECTIONS.vpn.why,
      /**
       * The shared browser's contexts, watched: dev-api's /browser/contexts, and when the answer arrived. They are not
       * drawn (the person, 2026-12-05); the answer is how this page knows whether the browser answers at all.
       */
      browserContexts:     null,
      browserContextsAt:   0,
      stopBrowserContexts: null,
      /** Its github.com session, watched: dev-api's /github/signin, which Settings' row reads too (W5). */
      browserSession:      null,
      browserSessionAt:    0,
      stopBrowserSession:  null,
      /** When this page saw setup's row say the browser is there (lap 5's R2): nothing read before it is drawn. */
      browserUpAt:         0,
      /** The clock its reads are judged on, and the timer that moves it and reads again while it is starting. */
      browserNow:          Date.now(),
      browserTimer:        null,
      /** When this page opened: until setup's row is read, or a minute from this, a browser that does not answer is not yet a fault (lap 6's T2). */
      browserOpenedAt:     Date.now(),
      browserCheckTimer:   null,
      /** Open browser was pressed and dev-api is being asked where the person's own is, and what the press came to: `{ state, text }`. */
      browserAsked:        false,
      browserSaid:         null,
      gone:                false,
      leaseHeaders:        LEASE_HEADERS,
      install:  installState,
      running:  [],
      toolLimits: null,
      clusterFull: {},
      loading:  true,
      error:    '',
      /** The first reads have answered (or failed): what is running, the VPN, rancher-master. Until all three, skeletons. */
      toolsRead:  false,
      vpnHeard:   false,
      masterRead: false,
      waited:     false,
      /** The VPN had a section on the last visit: its skeleton is drawn first while the page reads. */
      vpnWas:     readKept(VPN_KEPT) === '1',
      busy:     '',
      /** The personal tool whose Stop waits on its confirm: stopping clears its disk and signs it out. */
      stopHook: null,
      /*
       * rancher-master, which is not a row per workspace like the rest: one Installation, read
       * from dev-api, with what a person can do to it - install it on a Rancher, hold it, move it
       * back, let it follow master again. `pick` is the Rancher chosen to install on and `back`
       * the kept build chosen to go back to.
       */
      master:       null,
      masterError:  '',
      ranchers:     [],
      pick:         '',
      back:         '',
      /** Said after a change, until the pod has had its 15 seconds to act on it. */
      masterNote:   '',
      /** Choosing a different Rancher to put it in front of, and which. */
      moving:       false,
      moveTo:       '',
      /** Choosing an earlier build to serve, from its action's menu. */
      choosingBuild: false,
      /** Live Hooks Phase 5: user-defined tool hooks & start modal (`LH5.3`). */
      hooksState,
      settingsSource,
      userId:          '',
      ownWorkspaces:   [],
      startModalHook:  null,
      activeTab:       String(this.$route?.hash || '').replace(/^#/, '') === 'hooks' ? 'hooks' : 'workspace-tools',
    };
  },

  computed: {
    /** The words of the Stop confirm for a personal tool (hooks/ui-state.mjs personalToolStopCopy). */
    stopCopy() {
      return personalToolStopCopy(this.stopHook);
    },

    /** The page's first reads are in: draw its sections, once, with the VPN where it goes. */
    settled() {
      return (this.toolsRead && this.vpnHeard && this.masterRead) || this.waited;
    },

    /** Whether the viewer is a Rancher administrator. */
    isAdmin() {
      return this.install.admin === true;
    },

    hooksEnabledOnCluster() {
      return this.settingsSource.settings?.hooksEnabled !== false;
    },

    userToolsAccess() {
      return checkUserToolsAccess(this.settingsSource.settings, {
        admin:  this.isAdmin,
        userId: this.userId,
        owner:  this.hooksState.lastOwner,
      });
    },

    allowedUserToolImages() {
      const list = this.settingsSource.settings?.hooksToolsImages;

      return Array.isArray(list) && list.length > 0 ? list : [...DEFAULT_TOOL_IMAGES];
    },

    userToolMaxRunning() {
      return Number(this.settingsSource.settings?.hooksToolsLimits?.maxRunning || DEFAULT_TOOL_LIMITS.maxRunning);
    },

    userToolHooks() {
      return (this.hooksState.hooks || []).filter((h) => h && h.kind === 'tool');
    },

    runningUserTools() {
      return (this.running || []).filter((t) => t && t.running && !t.memberOpenOnly && (t.userTool || isUserToolKind(t.kind)));
    },

    /** How many of the tools listed have left the line since they were read. */
    lineOver() {
      return (this.running || []).filter((t) => t?.line && lineLeft(t.line)).length;
    },

    atUserToolCeiling() {
      return this.runningUserTools.length >= this.userToolMaxRunning;
    },

    yourToolsSummary() {
      return formatYourToolsSummary({
        runningCount: this.runningUserTools.length,
        maxRunning:   this.userToolMaxRunning,
        clusterOff:   this.userToolsAccess.clusterOff,
        allowed:      this.userToolsAccess.allowed,
      });
    },

    userToolHeaders() {
      return [
        { name: 'workspace', label: 'Workspace', value: 'workspace' },
        { name: 'state', label: 'State', value: 'ready' },
        { name: 'lease', label: 'Runs until', value: 'expires' },
        { name: 'actions', label: '', align: 'right', width: 170 },
      ];
    },

    /**
     * Whether the person has an agent of their own (true once GET /me has said): in phase 4 every person with an agent
     * gets their own GitHub browser, so the Browser card's status, lines and actions are shown for all of them.
     */
    agentOwn() {
      return meRecordAgentOwn(meNow.record, meNow.known) === true;
    },

    /** Whether the person's browser pod is the adopted `dev-system/github-browser` deployment. */
    browserAdopted() {
      return meRecordAdopted(meNow.record, meNow.known) === true;
    },

    /** The browser card's status for its github.com session, and whether to offer Sign in (browser-session.mjs). */
    sessionLine() {
      return browserSessionLine(['up', 'down', 'none'].includes(this.sessionReading) ? this.browserSession : null);
    },

    /** Where setup's row has the browser: `downloading`, `coming` or `there` (install-messages.mjs). */
    browserPhase() {
      return installBrowserPhase(sharedBrowserRow());
    },

    /** What may be said from each read of the browser beside its row: coming, reading, starting, up, down or none. */
    contextsReading() {
      return installBrowserReading(sharedBrowserRow(), { value: this.browserContexts, at: this.browserContextsAt }, { upAt: this.browserUpAt, openedAt: this.browserOpenedAt, now: this.browserNow });
    },

    sessionReading() {
      return installBrowserReading(sharedBrowserRow(), { value: this.browserSession, at: this.browserSessionAt }, { upAt: this.browserUpAt, openedAt: this.browserOpenedAt, now: this.browserNow });
    },

    /** Its row is Ready and it has not answered yet: said as starting, not as "not answering" beside Sign in (lap 5's R2). */
    browserStarting() {
      return this.browserSaid?.state === 'running' || this.contextsReading === 'starting' || this.sessionReading === 'starting';
    },

    /**
     * The shared browser is still downloading, starting or failed (setup's own row), or not answering yet since it came
     * up: SharedBrowserState says so, and the card does not also say "not answering", or offer a sign-in, before it is
     * there (lap 3b's P4).
     */
    browserComing() {
      return installBrowserComing(sharedBrowserRow()) || this.browserStarting;
    },

    /**
     * Nothing can be said of it yet (lap 6's T2): it was read not answering before setup's row was read, so it may be
     * downloading, or it has not been read since the page opened. The card says Checking and offers nothing, rather than
     * "not answering: redeploy" or an Open browser that may not work. A minute at most, then the reads speak.
     */
    browserChecking() {
      if (this.browserComing) {
        return false;
      }
      if (this.contextsReading === 'checking' || this.sessionReading === 'checking') {
        return true;
      }

      return this.contextsReading === 'reading' && this.browserNow - this.browserOpenedAt < INSTALL_BROWSER_ROW_WAIT_MS;
    },

    /** It has had its time to start and still does not answer: the one "not answering" the card says, unless Open browser said more. */
    browserDown() {
      return !this.browserSaid && this.contextsReading === 'down';
    },

    /**
     * The browser card's one status (the person, 2026-12-05): failed or starting while setup's row says so, then not
     * answering, then its GitHub session. Never "not answering" beside a browser still on its way (lap 5's R2).
     */
    browserBadge() {
      if (sharedBrowserRow()?.status === 'failed') {
        return { label: 'Failed', tone: 'attention' };
      }
      if (this.browserComing) {
        return { label: 'Starting', tone: 'muted' };
      }
      if (this.browserDown) {
        return { label: 'Not answering', tone: 'attention' };
      }
      if (this.browserChecking) {
        return { label: 'Checking', tone: 'muted' };
      }

      return this.sessionLine.label ? { label: this.sessionLine.label, title: this.sessionLine.title, tone: this.sessionLine.state === 'signed-out' ? 'attention' : 'muted' } : null;
    },

    /**
     * The browser card's one control (the person, 2026-12-05): signed out, the face is Sign in and Open browser waits
     * behind the caret; otherwise the face is Open browser. None while it is starting, failed or not answering: there
     * is nothing to open yet, and Retry is under its line.
     */
    browserFace() {
      if (this.browserComing || this.browserDown) {
        return null;
      }
      if (this.browserChecking) {
        return null;
      }

      return this.sessionLine.state === 'signed-out' ? { id: 'sign-in', label: 'Sign in' } : { id: 'open', label: 'Open browser' };
    },

    browserMenu() {
      return this.browserFace?.id === 'sign-in' ? [{ id: 'open', label: 'Open browser' }] : [];
    },

    /**
     * The VPN card's one control (the person, 2026-12-05): Log out while it is connected, its only action then and one
     * press as before; Log in in every other phase, which opens VpnLogin.
     */
    vpnFace() {
      return this.vpn?.phase === 'connected' ? { id: 'logout', label: 'Log out' } : { id: 'login', label: 'Log in' };
    },

    /** Where the person sees why it does not answer: its Deployment in Rancher, from setup's row. */
    browserDeployment() {
      return sharedBrowserRow()?.href || '';
    },

    /** The VPN's status, only when it is not connected: `{ label, tone }`, or null. */
    vpnBadge() {
      const v = this.vpn;

      if (!v || v.phase === 'connected') {
        return null;
      }

      return { label: vpnPhaseWord(v.phase), tone: VPN_NEEDS_YOU.includes(v.phase) || (v.asks || []).length ? 'attention' : 'muted' };
    },

    /**
     * One sentence when the VPN needs the person, saying what to do: a refused login says why, and a workspace waiting
     * for it says who; '' otherwise, since the status and Log in say the rest.
     */
    vpnTrouble() {
      const v = this.vpn;

      if (!v || v.phase === 'connected') {
        return '';
      }
      if (v.phase === 'failed') {
        return v.note || 'The VPN refused the login: press Log in and try again.';
      }
      const asks = v.asks || [];

      return asks.length ? `${ asks.map((a) => `${ a.who } asked for it ${ ago(a.at) }`).join('; ') }: press Log in.` : '';
    },

    /**
     * Where it stands, in one phrase and a tone, only when that is news: following master is what it is for and says
     * nothing. Held and paused are the two a person did and has to undo, so they are drawn as a warning.
     */
    masterState() {
      const m = this.master;

      if (!m) {
        return { label: '', tone: '' };
      }
      if (!m.installed) {
        return { label: 'Not installed', tone: 'muted' };
      }
      if (!m.status) {
        return { label: 'Starting', tone: 'muted' };
      }
      if (m.status.pin) {
        return { label: `Held on ${ m.status.pin }`, tone: 'attention' };
      }
      if (m.status.paused) {
        return { label: 'Updates paused', tone: 'attention' };
      }

      return { label: '', tone: '' };
    },

    /** A hold is everybody's: what agents compare against while it lasts, and how to end it. */
    masterHeld() {
      const st = this.master?.status;

      if (st?.pin) {
        return `Agents compare against ${ st.pin }, not master, until you press Follow master again.`;
      }

      return st?.paused ? 'Agents compare against this build, not the newest master, until you press Resume updates.' : '';
    },

    /** Its one action: putting a hold back to master when there is one, opening it otherwise. */
    masterFace() {
      const st = this.master?.status;

      if (st?.pin || st?.paused) {
        return { id: 'follow', label: st.pin ? 'Follow master again' : 'Resume updates' };
      }

      return this.master?.url ? { id: 'open', label: 'Open master' } : null;
    },

    /** The rest of what a person can do to it, behind the action's caret. */
    masterMenu() {
      const st = this.master?.status;

      return [
        this.masterFace?.id !== 'open' && this.master?.url ? { id: 'open', label: 'Open master' } : null,
        st && !st.paused ? { id: 'pause', label: 'Pause updates' } : null,
        (st?.builds || []).length > 1 ? { id: 'back', label: 'Serve an earlier build' } : null,
        { id: 'move', label: 'Put it in front of another Rancher' },
        { divider: true },
        { id: 'remove', label: 'Remove' },
      ].filter(Boolean);
    },

    /** The served build's own entry, for its message. */
    masterServing() {
      const st = this.master?.status;

      return (st?.builds || []).find((b) => b.sha === st.current) || null;
    },

    /** Whether master has moved past what is served, which is the one thing worth saying about master. */
    masterBehind() {
      const st = this.master?.status;

      return !!(st?.head && st.current && !st.head.startsWith(st.current));
    },

    /** The Ranchers it could move to: every one it could be installed on, less the one it is on. */
    moveChoices() {
      return this.ranchers.filter((r) => r.name !== this.master?.rancher);
    },

    WORKSPACE_TOOL() {
      return WORKSPACE_TOOL;
    },

    /**
     * Every tool kind, with what is running of it.
     *
     * The list is the kinds rather than the instances, because a tool with nothing running is
     * still a tool - and a page that only showed the running ones would be a page that is empty
     * exactly when somebody is looking for what they could start.
     */
    tools() {
      return TOOL_ORDER
        .filter((kind) => kind !== 'rancher-master' || this.isAdmin || (this.master && this.master.installed))
        .map((kind) => {
          const meta = TOOLS[kind];
          const held = this.running.filter((tool) => tool.kind === kind && tool.running);
          const instances = held
            .filter((inst) => meRecordKeeps(meNow.record, this.workspaceOwners.get(inst.workspace)))
            .map((inst) => ({ ...inst, key: `${ inst.workspace }/${ inst.kind }` }));
          const perPersonLimit = Number(this.toolLimits?.perPerson?.[kind]) || DEFAULT_PER_PERSON_LIMITS[kind] || 0;
          const clusterLimit = Number(this.toolLimits?.cluster?.[kind]) || toolLimit(kind);
          const clusterFull = Boolean(this.clusterFull?.[kind]);
          const limitLabel = TOOL_LIMIT_PLURALS[kind] || `${ kind } tools`;

          return {
            kind,
            label:           meta.label,
            icon:            meta.icon,
            what:            meta.what,
            multitenant:     meta.multitenant,
            instances,
            perPersonLimit,
            clusterLimit,
            clusterFull,
            limitTitle:      perPersonLimit === 1
              ? 'You can run 1 at a time. Another start waits until you stop it or its lease ends.'
              : perPersonLimit > 1
                ? `You can run up to ${ perPersonLimit } at a time. Another start waits until you stop one or its lease ends.`
                : '',
            clusterFullText: `All ${ clusterLimit } ${ limitLabel } on this Rancher are in use right now. Another can start once one stops or its lease ends.`,
            inUse:           instances.filter((inst) => !inst.removing).length,
          };
        });
    },

    /** Each workspace's owner, by name, from the list dev-api last gave this tab: whose a running tool is. */
    workspaceOwners() {
      return new Map((registrarState.list?.workspaces || []).map((w) => [w.name, w.owner || '']));
    },

    /** Scannable key/value rows for the Rancher (master) status block. */
    masterFactRows() {
      const rows = [{ k: 'Serving' }];

      if (this.masterBehind) {
        rows.push({ k: 'Master' });
      }

      return rows;
    },
  },

  watch: {
    /** One that waited has started, or was taken out somewhere else: the list is read once, not watched. */
    lineOver(over) {
      if (over) {
        this.refresh();
      }
    },

    /**
     * The browser arriving (lap 5's R2): its row stopped downloading, or says it is there. What was read of it before
     * stays in the watch, and the hub sends a path again only when its answer changes, so both are read now, forced so
     * that an answer the same as before still arrives, and stamped after this moment.
     */
    browserPhase(next, prev) {
      if (!installBrowserArrived(prev, next)) {
        return;
      }
      this.browserNow = Date.now();
      if (next === 'there') {
        this.browserUpAt = this.browserNow;
      }
      nudge(BROWSER_CONTEXTS_PATH, { force: true });
      nudge(BROWSER_SESSION_PATH, { force: true });
    },

    /** While it starts, read it every few seconds, so the card turns as soon as it answers, or says it does not. */
    browserStarting(on) {
      clearInterval(this.browserTimer);
      this.browserTimer = on ? setInterval(() => {
        this.browserNow = Date.now();
        nudge(BROWSER_CONTEXTS_PATH);
        nudge(BROWSER_SESSION_PATH);
      }, INSTALL_BROWSER_ASK_EVERY_MS) : null;
    },

    /**
     * While it is being checked, the same: read again, and move the clock its minute is measured on. From the start, since
     * a page opens checking, and a read that says the same again changes nothing that would move the clock.
     */
    browserChecking: {
      immediate: true,
      handler(on) {
        clearInterval(this.browserCheckTimer);
        this.browserCheckTimer = on ? setInterval(() => {
          this.browserNow = Date.now();
          nudge(BROWSER_CONTEXTS_PATH);
          nudge(BROWSER_SESSION_PATH);
        }, INSTALL_BROWSER_ASK_EVERY_MS) : null;
      },
    },
  },

  mounted() {
    this.stopRoom = watchRoom();
    this.refresh();
    if (!this.hooksState.ready && !this.hooksState.loading) {
      void refreshMyHooks(false);
    }
    currentUserId().then((id) => {
      this.userId = id || '';
    }).catch(() => undefined);
    this.stopVpn = watchApi(VPN_PATH, (value) => {
      this.vpn = value || null;
      this.vpnHeard = true;
      if (this.isAdmin) {
        writeKept(VPN_KEPT, this.vpnKnown() ? '1' : '');
      }
    }, { every: 5000 });
    this.settleTimer = setTimeout(() => {
      this.waited = true;
    }, SETTLE_WAIT_MS);
    this.stopBrowserContexts = watchApi(BROWSER_CONTEXTS_PATH, (value) => {
      this.browserContexts = value || null;
      this.browserContextsAt = this.browserNow = Date.now();
    }, { every: 15000 });
    this.stopBrowserSession = watchApi(BROWSER_SESSION_PATH, (value) => {
      this.browserSession = browserSessionPreview(window.location.search, value || null);
      this.browserSessionAt = this.browserNow = Date.now();
    }, { every: 30000 });
  },

  beforeUnmount() {
    this.stopRoom?.();
    clearTimeout(this.masterTimer);
    clearInterval(this.browserTimer);
    clearInterval(this.browserCheckTimer);
    clearTimeout(this.settleTimer);
    this.stopVpn?.();
    this.stopBrowserContexts?.();
    this.stopBrowserSession?.();
    this.gone = true;
  },

  methods: {
    toolHref,
    toolShut,

    /** Whether there is a VPN to speak of: administrator-only until F22.4, and hidden when vpn.adminOnly is true. */
    vpnKnown() {
      const v = this.vpn;

      if (!this.isAdmin || !v || v.adminOnly) {
        return false;
      }
      const none = ['VPN_REMOTE', 'VPN_USERNAME', 'VPN_PASSWORD'].every((k) => (v.missing || []).includes(k));

      return !(v.configured === false && none && !(v.asks || []).length);
    },

    /** Sign in: the same ask as Settings' row and every page's, which makes the session in the shared browser. */
    async signInBrowser() {
      if (await askConnect('browser')) {
        const askedAt = Date.now();
        const session = await devApi(BROWSER_SESSION_PATH).catch(() => null);

        if (session) {
          this.browserSession = session;
          this.browserSessionAt = askedAt;
        }
      }
    },

    vpnPick(id) {
      if (id === 'logout') {
        this.logoutVpn();
      } else {
        this.vpnLoginOpen = true;
      }
    },

    browserPick(id) {
      if (id === 'sign-in') {
        this.signInBrowser();
      } else {
        this.openBrowser();
      }
    },

    /**
     * The person's own agents' browser in a tab of its own, where dev-api says it is, started first when it rests. After a
     * wait it takes a second press: a browser blocks a tab that opens by itself so long after the first.
     */
    async openBrowser() {
      this.browserAsked = true;
      this.browserSaid = null;
      const { why, desktopUrl } = await startPersonBrowser({
        onWait: () => {
          this.browserSaid = { state: 'running', text: 'Your agents\' browser is starting. This takes about a minute.' };
        },
        gone: () => this.gone,
      }).catch((e) => ({ why: e?.message || String(e), desktopUrl: '' }));

      if (this.gone) {
        return;
      }
      this.browserAsked = false;
      if (why) {
        this.browserSaid = { state: 'warn', text: why };
      } else if (this.browserSaid) {
        this.browserSaid = { state: 'ok', text: 'Your agents\' browser is ready. Press Open browser.' };
      } else {
        window.open(desktopUrl, '_blank', 'noopener');
      }
    },

    async logoutVpn() {
      this.error = '';
      try {
        await vpnLogout();
      } catch (e) {
        this.error = e?.message || String(e);
      }
    },

    /** What a tool waits in line as, at its place now, or null once it is not in line (it says `running` either way). */
    toolLine(row) {
      return row?.line && !lineLeft(row.line) ? lineNow(row.line) : null;
    },

    roomInLine,
    toolComing,
    identityQuoted,

    /** What a workspace is called, as the sidebar calls it. */
    workspaceTitleOf(name) {
      return workspaceTitle({ name }, knownStatus(name)?.title || '');
    },

    /** A running instance's state, only when it is not simply ready. */
    instanceState(row) {
      if (row.removing) {
        return 'Stopping…';
      }

      return row.ready ? '' : toolComing(row);
    },

    /** When its lease ends, as `in 42 min`. */
    leaseEnds(row) {
      return row.expires ? leaseLeft(row.expires) : '';
    },

    userToolTitle(hook) {
      return hookDisplayTitle(hook);
    },

    userToolKind(hook) {
      return String(hook?.toolKind || (hook?.id ? `u-${ hook.id }` : ''));
    },

    isPersonalTool(hook) {
      return hook?.scope === 'personal';
    },

    userToolInstances(hook) {
      const tk = this.userToolKind(hook);

      return this.runningUserTools.filter((t) => t.kind === tk);
    },

    personalToolInstance(hook) {
      return this.userToolInstances(hook).find((t) => (
        t.personal || t.scope === 'personal' || !t.workspace || t.workspace === 'me'
      )) || null;
    },

    personalToolRuntimeBadge(hook) {
      if (!this.isPersonalTool(hook) || this.userToolBadge(hook)) {
        return null;
      }
      const inst = this.personalToolInstance(hook);

      if (!inst) {
        return { label: 'Stopped', tone: 'idle' };
      }
      if (this.toolLine(inst)) {
        return { label: roomInLine(this.toolLine(inst)), tone: 'waiting' };
      }
      if (inst.removing) {
        return { label: 'Stopping', tone: 'muted' };
      }
      if (inst.ready) {
        return { label: 'Running', tone: 'done' };
      }
      if (inst.noRoom) {
        return {
          label: 'Waiting for room', tone: 'waiting', lineState: 'waiting', why: 'There is no room for it right now. It starts by itself when there is.',
        };
      }
      if (inst.problem) {
        return {
          label: 'Failing', tone: 'error', lineState: 'error', why: toolComing(inst),
        };
      }

      return { label: 'Starting', tone: 'muted' };
    },

    userToolBadge(hook) {
      if (hook.adminDisabled || this.hooksState.adminOffBy || hook.enabled === false) {
        return { label: 'Off', tone: 'idle' };
      }
      if (!this.userToolsAccess.allowed) {
        return { label: 'Not allowed for you', tone: 'idle' };
      }
      if (hook.image && !checkToolImageAllowed(hook.image, this.allowedUserToolImages).allowed) {
        return { label: 'Image not allowed', tone: 'error' };
      }

      return null;
    },

    userToolSectionFace(hook) {
      const off = hook.enabled === false && !hook.adminDisabled && !this.hooksState.adminOffBy;

      if (off) {
        return { id: 'turn-on', label: 'Turn on', disabled: false };
      }
      const blocked = hook.adminDisabled
        || Boolean(this.hooksState.adminOffBy)
        || !this.userToolsAccess.allowed
        || (hook.image && !checkToolImageAllowed(hook.image, this.allowedUserToolImages).allowed);

      if (blocked) {
        return { id: 'edit', label: 'Edit', disabled: false };
      }
      if (this.isPersonalTool(hook)) {
        const inst = this.personalToolInstance(hook);
        const busyKey = `me/${ this.userToolKind(hook) }`;

        if (inst) {
          if (!inst.ready && !inst.removing && !inst.noRoom && inst.problem) {
            return String(inst.problem).startsWith('It keeps stopping')
              ? { id: 'logs', label: 'Logs', disabled: false }
              : { id: 'edit', label: 'Edit', disabled: false };
          }

          return { id: 'stop', label: 'Stop', disabled: this.busy === busyKey || Boolean(inst.removing) };
        }

        return { id: 'start', label: 'Start', disabled: this.atUserToolCeiling || this.busy === busyKey };
      }

      return { id: 'start', label: 'Start', disabled: this.atUserToolCeiling };
    },

    userToolSectionOptions(hook) {
      const face = this.userToolSectionFace(hook);

      if (face.id === 'turn-on') {
        return [
          { id: 'turn-on', label: 'Turn on' },
          { id: 'edit', label: 'Edit' },
        ];
      }
      const blocked = hook.adminDisabled
        || Boolean(this.hooksState.adminOffBy)
        || !this.userToolsAccess.allowed
        || (hook.image && !checkToolImageAllowed(hook.image, this.allowedUserToolImages).allowed);

      if (blocked && face.id === 'edit') {
        return [{ id: 'edit', label: 'Edit' }];
      }
      if (this.isPersonalTool(hook) && this.personalToolInstance(hook) && ['stop', 'logs', 'edit'].includes(face.id)) {
        const inst = this.personalToolInstance(hook);
        const all = [
          { id: 'stop', label: 'Stop' },
          ...(inst?.ready && toolHref(inst) ? [{ id: 'open', label: 'Open' }] : []),
          { id: 'logs', label: 'Logs' },
          { id: 'edit', label: 'Edit' },
          { id: 'turn-off', label: 'Turn off' },
        ];
        const primary = all.find((o) => o.id === face.id);

        return primary ? [primary, ...all.filter((o) => o.id !== face.id)] : all;
      }

      return [
        { id: 'start', label: 'Start' },
        { id: 'edit', label: 'Edit' },
        { id: 'turn-off', label: 'Turn off' },
      ];
    },

    latestAdminStopFor(hook) {
      const tk = this.userToolKind(hook);
      const runningWs = new Set(this.userToolInstances(hook).map((t) => t.workspace));
      const notices = Array.isArray(this.hooksState.adminNotices) ? this.hooksState.adminNotices : [];

      return notices.find((n) => n && n.action === 'stop-tool' && n.toolKind === tk && (!n.workspace || !runningWs.has(n.workspace))) || null;
    },

    formatStopTime(iso) {
      if (!iso) {
        return '';
      }
      const d = new Date(iso);

      if (Number.isNaN(d.getTime())) {
        return '';
      }

      return ` at ${ d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) }`;
    },

    isLeaseEndingSoon(row) {
      const left = Date.parse(row?.expires || '') - Date.now();

      return Number.isFinite(left) && left > 0 && left <= 10 * 60_000;
    },

    /** What can be done to a running tool, the likeliest first (its button's face), Stop set apart at the end. */
    userToolRowOptions(row) {
      const open = { id: 'open', label: 'Open' };
      const renew = { id: 'renew', label: 'Add 90 minutes' };
      const logs = { id: 'logs', label: 'Logs' };
      const presses = !row.ready ? [logs] : this.isLeaseEndingSoon(row) ? [renew, open, logs] : [open, renew, logs];

      return [...presses, { divider: true }, { id: 'stop', label: 'Stop' }];
    },

    async onUserToolSectionPick(hook, actionId) {
      const tk = this.userToolKind(hook);

      if (actionId === 'start') {
        if (this.isPersonalTool(hook)) {
          this.busy = `me/${ tk }`;
          this.error = '';
          try {
            startAnswered(await startTool('me', tk));
            await this.refresh();
          } catch (e) {
            this.error = e?.message || String(e);
          } finally {
            this.busy = '';
          }

          return;
        }
        this.startModalHook = hook;

        return;
      }
      if (actionId === 'stop') {
        this.stopHook = hook;

        return;
      }
      if (actionId === 'open') {
        const inst = this.personalToolInstance(hook);
        const href = inst ? toolHref(inst) : '';

        if (href) {
          window.open(href, '_blank', 'noopener');
        }

        return;
      }
      if (actionId === 'logs') {
        window.open(toolLogsHref('me', tk), '_blank', 'noopener');

        return;
      }
      if (actionId === 'edit') {
        const spec = hookPromptHelp({ kind: 'tool', mode: 'edit', hookId: hook.id });

        await promptAgentWith(spec.prompt, `hooks-edit-${ hook.id }`, 'Prompting an agent starts your coding agent.').catch(() => undefined);

        return;
      }
      if (actionId === 'turn-on' || actionId === 'turn-off') {
        await toggleSingleHook(hook.id, actionId === 'turn-on').catch((e) => {
          this.error = e?.message || String(e);
        });
      }
    },

    /** Stop the personal tool the confirm asked about, once the person said so. */
    async stopPersonal() {
      const tk = this.userToolKind(this.stopHook);

      this.busy = `me/${ tk }`;
      this.error = '';
      try {
        await this.sources.stopTool('me', tk);
        this.stopHook = null;
        await this.refresh();
      } catch (e) {
        this.error = e?.message || String(e);
        this.stopHook = null;
      } finally {
        this.busy = '';
      }
    },

    async onUserToolRowPick(row, actionId) {
      if (actionId === 'open') {
        const href = toolHref(row);

        if (href) {
          window.open(href, '_blank', 'noopener');
        }

        return;
      }
      if (actionId === 'logs') {
        window.open(toolLogsHref(row.workspace, row.kind), '_blank', 'noopener');

        return;
      }
      if (actionId === 'renew') {
        this.busy = `${ row.workspace }/${ row.kind }`;
        try {
          await renewTool(row.workspace, row.kind, 90);
          await this.refresh();
        } catch (e) {
          this.error = e?.message || String(e);
        } finally {
          this.busy = '';
        }

        return;
      }
      if (actionId === 'stop') {
        await this.stop(row);
      }
    },

    async refresh() {
      this.error = '';
      this.loading = true;
      this.readMaster();

      try {
        // With the workspaces and GET /me, so a tool is drawn already knowing whose it is, plus per-person limits and clusterFull.
        const [tools, rawTools, workspaces] = await Promise.all([
          this.sources.allTools(),
          devApi('/tools').catch(() => null),
          listAllWorkspaces().catch(() => []),
          readMe().catch(() => null),
        ]);

        this.running = tools;
        this.ownWorkspaces = (Array.isArray(workspaces) ? workspaces : [])
          .filter((w) => w && w.name && (!w.role || w.role === 'owner'));
        if (rawTools && typeof rawTools === 'object') {
          this.toolLimits = rawTools.limits || null;
          this.clusterFull = rawTools.clusterFull || {};
        }
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.loading = false;
        this.toolsRead = true;
      }
    },

    masterCommitUrl,

    /** rancher-master's state, and the Ranchers it could go on when it is on none. */
    async readMaster() {
      try {
        this.master = await readRancherMaster();
        this.masterError = '';
        const builds = this.master?.status?.builds || [];

        if (!builds.some((b) => b.sha === this.back)) {
          this.back = (builds.find((b) => b.sha !== this.master.status.current) || builds[0] || {}).sha || '';
        }
        if (!this.master.installed && !this.ranchers.length) {
          await this.readRanchers();
        }
      } catch (e) {
        this.masterError = e.message || String(e);
      } finally {
        this.masterRead = true;
      }
    },

    /** The Ranchers Apps Plus made that are up with a public node (EC2 ones have no cluster here): what it can be put in front of. */
    async readRanchers() {
      this.ranchers = (await listRanchers(this.$store).catch(() => []))
        .filter((r) => r.kind === 'instance' && r.phase === 'ready' && r.clusterId && r.nodeIp);
      this.pick = this.pick || this.ranchers[0]?.name || '';
    },

    /** The master card's action and its caret's rows. */
    masterPick(id) {
      if (id === 'open') {
        window.open(this.master.url, '_blank', 'noopener');
      } else if (id === 'follow') {
        this.followMaster();
      } else if (id === 'pause') {
        this.pauseMaster();
      } else if (id === 'back') {
        this.moving = false;
        this.choosingBuild = true;
      } else if (id === 'move') {
        this.choosingBuild = false;
        this.startMove();
      } else if (id === 'remove') {
        this.removeMaster();
      }
    },

    /** Open the backend picker, with the list read fresh: a Rancher made since the page loaded counts. */
    async startMove() {
      this.moving = true;
      await this.readRanchers();
      this.moveTo = this.moveChoices.some((r) => r.name === this.moveTo) ? this.moveTo : (this.moveChoices[0]?.name || '');
    },

    moveMaster() {
      const rancher = this.ranchers.find((r) => r.name === this.moveTo);

      if (!rancher) {
        return;
      }

      return this.masterDo('move', async() => {
        await moveRancherMaster(this.$store, rancher, (step) => {
          this.masterNote = `${ step }…`;
        });
        this.moving = false;
      }, `Moved in front of ${ rancher.name }. Its first build is fetched as the pod starts, which takes a minute or two; the link has changed with it.`);
    },

    async masterDo(what, fn, note = '') {
      this.busy = `master/${ what }`;
      this.masterError = '';
      try {
        await fn();
        this.masterNote = note;
        await this.readMaster();
        if (note) {
          // The pod reads its control every 15 seconds; look again once it has.
          clearTimeout(this.masterTimer);
          this.masterTimer = setTimeout(() => {
            this.masterNote = '';
            this.readMaster();
          }, 17000);
        }
      } catch (e) {
        this.masterError = e.message || String(e);
      } finally {
        this.busy = '';
      }
    },

    installMaster() {
      const rancher = this.ranchers.find((r) => r.name === this.pick);

      return this.masterDo('install', () => installRancherMaster(this.$store, rancher), 'Installing. Its first build is fetched as the pod starts, which takes a minute or two.');
    },

    removeMaster() {
      return this.masterDo('remove', () => removeRancherMaster());
    },

    /** Hold it where it is: no more fetching, and whatever is served stays. */
    pauseMaster() {
      return this.masterDo('pause', () => controlRancherMaster(this.master.cluster, { paused: true, pin: this.master.status?.pin || '' }), 'Pausing: takes effect within 15 seconds.');
    },

    /** Back to following master: the newest kept build, and fetching each new one. */
    followMaster() {
      return this.masterDo('follow', () => controlRancherMaster(this.master.cluster, { paused: false, pin: '' }), 'Following master again: the newest build is served within 15 seconds.');
    },

    /**
     * Serve a kept build. Fetching goes on - a held build is still a reason to have the next one
     * ready - unless updates were already paused, which stays as it was.
     */
    serveBuild() {
      return this.masterDo('back', async() => {
        await controlRancherMaster(this.master.cluster, { paused: !!this.master.status?.paused, pin: this.back });
        this.choosingBuild = false;
      }, `Serving ${ this.back } within 15 seconds.`);
    },

    buildLabel(b) {
      const when = b.date ? ago(b.date) : (b.fetched ? `fetched ${ ago(b.fetched) }` : '');

      return `${ b.sha }${ b.message ? ` — ${ b.message.slice(0, 70) }` : '' }${ when ? ` (${ when })` : '' }`;
    },

    async stop(tool) {
      this.busy = `${ tool.workspace }/${ tool.kind }`;

      try {
        await this.sources.stopTool(tool.workspace, tool.kind);
        await this.refresh();
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.busy = '';
      }
    },
  },
};
</script>

<template>
  <Page
    title="Tools"
    lede="The tools your agents use to reproduce, verify and record their work."
  >
    <template #actions>
      <UiButton
        variant="link"
        size="small"
        :disabled="loading"
        @click="refresh"
      >
        Refresh
      </UiButton>
    </template>

    <UiTabs
      :default-tab="activeTab"
      responsive-tables
      @changed="(t) => { activeTab = t?.selectedName || t; }"
    >
      <UiTab
        name="workspace-tools"
        label="Workspace tools"
        :weight="2"
      >
        <UiBanner
          v-if="error"
          color="warning"
        >
          {{ error }}
        </UiBanner>

    <!--
      While the first reads come: each section's frame, title and words where they will be, the VPN's first when the
      last visit had one, so the page is drawn once rather than a spinner's line and then a VPN arriving over the rest.
    -->
    <Stack
      v-if="!settled"
      gap="4"
      aria-busy="true"
      data-testid="tools-loading"
    >
      <Section
        v-if="isAdmin && vpnWas"
        boxed
        title="VPN"
        icon="icon-lock"
      >
        <UiSkeleton width="70%" />
      </Section>
      <Section
        v-for="tool in tools"
        :key="tool.kind"
        boxed
        :title="tool.label"
        :icon="tool.icon"
      >
        <UiText
          as="p"
          tone="muted"
        >
          {{ tool.what }}
        </UiText>
      </Section>
    </Stack>

    <!--
      The shared VPN into a lab. Not one of the leased tools: one connection for everybody,
      logged into by the person once a day, and asked for by a workspace with `tools vpn`.
    -->
    <!-- Not drawn before a VPN profile exists (onboarding P3, 3.9): a person who never connected one never reads the word. -->
    <Stack
      v-else
      gap="4"
    >
      <UiText
        as="p"
        size="sm"
        tone="muted"
        data-testid="tools-agent-blurb"
      >
        Ask your agent in any workspace to use these for you — for example, “Start the dev server and reproduce the bug in the browser” or “Run Storybook for this branch.”
      </UiText>
      <Section
        v-if="vpnKnown()"
        boxed
        title="VPN"
        icon="icon-lock"
        data-testid="tools-vpn"
      >
        <template #badges>
          <UiBadge
            v-if="vpnBadge"
            :tone="vpnBadge.tone"
            data-testid="tools-vpn-state"
          >
            {{ vpnBadge.label }}
          </UiBadge>
        </template>
        <template #actions>
          <UiSplitButton
            variant="secondary"
            small
            :options="[vpnFace]"
            :value="vpnFace.id"
            :label="vpnFace.label"
            testid="tools-vpn-action"
            @pick="vpnPick"
          >
            {{ vpnFace.label }}
          </UiSplitButton>
        </template>
        <UiText
          as="p"
          tone="muted"
        >
          {{ vpnWhat }}
        </UiText>
        <UiStatusLine
          v-if="vpnTrouble"
          state="warn"
          data-testid="tools-vpn-facts"
        >
          {{ vpnTrouble }}
        </UiStatusLine>
      </Section>
      <VpnLogin
        v-if="isAdmin && vpnLoginOpen"
        :status="vpn || {}"
        @close="vpnLoginOpen = false"
      />

      <!--
        Name, a status only when it is news, the one action on the right, then what agents use it
        for. Nothing about how it works inside (the person, 2026-12-05).
      -->
      <Section
        v-for="tool in tools"
        :key="tool.kind"
        boxed
        :title="tool.label"
        :icon="tool.icon"
      >
        <template #badges>
          <UiBadge
            v-if="tool.perPersonLimit"
            :tone="tool.inUse >= tool.perPersonLimit ? 'attention' : 'muted'"
            :title="tool.limitTitle"
            data-testid="dev-tools-limit"
          >
            {{ tool.inUse }} of {{ tool.perPersonLimit }} in use
          </UiBadge>
          <UiBadge
            v-if="tool.kind === 'browser' && agentOwn && browserBadge"
            :tone="browserBadge.tone"
            :title="browserBadge.title || ''"
            data-testid="tools-browser-state"
          >
            {{ browserBadge.label }}
          </UiBadge>
          <UiBadge
            v-if="tool.kind === 'rancher-master' && masterState.label"
            :tone="masterState.tone"
          >
            {{ masterState.label }}
          </UiBadge>
        </template>
        <template #actions>
          <UiSplitButton
            v-if="tool.kind === 'browser' && agentOwn && browserFace"
            variant="secondary"
            small
            :options="[browserFace]"
            :value="browserFace.id"
            :menu="browserMenu"
            :label="browserFace.label"
            :busy="browserAsked"
            more-label="More for the browser"
            testid="tools-browser-action"
            @pick="browserPick"
          >
            {{ browserFace.label }}
          </UiSplitButton>
          <UiSplitButton
            v-if="isAdmin && tool.kind === 'rancher-master' && master && master.installed && masterFace"
            variant="secondary"
            small
            :options="[masterFace]"
            :value="masterFace.id"
            :menu="masterMenu"
            :label="masterFace.label"
            more-label="More for Rancher (master)"
            :busy="busy.startsWith('master/')"
            testid="tools-master-action"
            @pick="masterPick"
          >
            {{ masterFace.label }}
          </UiSplitButton>
        </template>

        <UiText
          v-if="tool.kind === 'rancher-master' && !isAdmin"
          as="p"
          tone="muted"
          data-testid="tools-master-readonly"
        >
          Rancher master · everyone can use it
        </UiText>
        <UiText
          v-else
          as="p"
          tone="muted"
        >
          {{ tool.what }}
        </UiText>
        <UiText
          v-if="toolShut(tool)"
          as="p"
          tone="muted"
          data-testid="dev-tools-shut"
        >
          {{ toolShut(tool) }}
        </UiText>

        <UiStatusLine
          v-if="tool.perPersonLimit && tool.clusterFull && tool.inUse < tool.perPersonLimit"
          state="waiting"
          data-testid="dev-tools-cluster-full"
        >
          {{ tool.clusterFullText }}
        </UiStatusLine>

        <!-- The person's agents' browser: P2's A3 says a browser that did not start during setup here, with Retry. -->
        <Stack
          v-if="tool.kind === 'browser' && agentOwn && (browserComing || browserDown || sessionLine.text)"
          gap="2"
        >
          <SharedBrowserState
            v-if="browserAdopted"
            :starting="browserStarting"
          />
          <template v-if="browserDown">
            <UiStatusLine
              state="warn"
              data-testid="tools-browser-down"
            >
              Your agents' browser is not answering.<template v-if="isAdmin && browserAdopted && browserDeployment"> Redeploy <UiLink
                :href="browserDeployment"
              >
                github-browser
              </UiLink> in Rancher.</template>
            </UiStatusLine>
            <Row
              v-if="!browserAdopted"
              justify="end"
            >
              <UiSplitButton
                variant="secondary"
                small
                :options="[{ id: 'start', label: 'Start browser' }]"
                value="start"
                label="Start browser"
                testid="tools-browser-start"
                @pick="signInBrowser"
              >
                Start browser
              </UiSplitButton>
            </Row>
          </template>
          <UiStatusLine
            v-else-if="!browserComing && sessionLine.text"
            state="warn"
          >
            {{ sessionLine.text }}
          </UiStatusLine>
        </Stack>

        <UiStatusLine
          v-if="tool.kind === 'browser' && browserSaid"
          :state="browserSaid.state"
          data-testid="tools-browser-said"
        >
          {{ browserSaid.text }}
        </UiStatusLine>

        <!--
          rancher-master: one for everybody, so not a table of workspaces. What it serves, and the
          things a person does to it behind its action: hold it, move it back, let it follow master again.
        -->
        <Stack
          v-if="tool.kind === 'rancher-master'"
          gap="3"
        >
          <UiBanner
            v-if="masterError"
            color="error"
          >
            {{ masterError }}
          </UiBanner>

          <template v-if="master && master.installed">
            <UiText
              v-if="!master.status && master.detail"
              as="p"
              size="sm"
              tone="muted"
            >
              {{ master.detail }}
            </UiText>
            <!-- What it serves; master's own head is only news when it is ahead of that. -->
            <UiFacts
              v-if="master.status"
              :rows="masterFactRows"
            >
              <template #value:Serving>
                <UiText
                  v-if="!master.status.current"
                  tone="muted"
                >
                  Waiting for the first build…
                </UiText>
                <Stack
                  v-else
                  gap="1"
                >
                  <Row
                    gap="2"
                    wrap
                    align="center"
                  >
                    <UiLink
                      :href="masterCommitUrl(master.status.current)"
                      external
                    >
                      <UiText
                        size="sm"
                        mono
                      >
                        {{ master.status.current }}
                      </UiText>
                    </UiLink>
                    <UiText
                      v-if="masterServing && masterServing.message"
                      size="sm"
                    >
                      {{ masterServing.message }}
                    </UiText>
                  </Row>
                </Stack>
              </template>
              <template #value:Master>
                <Row
                  gap="2"
                  wrap
                  align="center"
                >
                  <UiLink
                    :href="masterCommitUrl(master.status.head)"
                    external
                  >
                    <UiText
                      size="sm"
                      mono
                    >
                      {{ master.status.head.slice(0, 7) }}
                    </UiText>
                  </UiLink>
                  <UiText
                    size="sm"
                    tone="muted"
                  >
                    {{ master.status.paused || master.status.pin ? 'ahead (held)' : 'ahead · build lands ~15 min after push' }}
                  </UiText>
                </Row>
              </template>
            </UiFacts>

            <UiStatusLine
              v-if="master.status && master.status.error"
              state="error"
            >
              {{ master.status.error }}
            </UiStatusLine>

            <UiStatusLine
              v-if="masterHeld"
              state="warn"
            >
              {{ masterHeld }}
            </UiStatusLine>

            <!-- Serve an earlier build, from the action's menu: one kept build is the one served, so there is something to go back to. -->
            <Stack
              v-if="isAdmin && choosingBuild && master.status && (master.status.builds || []).length > 1"
              gap="2"
            >
              <LabeledSelect
                v-model:value="back"
                label="An earlier build to serve"
                :options="(master.status.builds || []).map((b) => ({ value: b.sha, label: `${ buildLabel(b) }${ b.sha === master.status.current ? ' · serving' : '' }` }))"
                option-label="label"
                option-key="value"
                :reduce="(entry) => entry.value"
                :clearable="false"
                :disabled="!!busy"
              />
              <Row
                gap="2"
                align="center"
              >
                <UiButton
                  size="small"
                  variant="secondary"
                  :disabled="!!busy || !back || back === master.status.current"
                  @click="serveBuild"
                >
                  Serve this build
                </UiButton>
                <UiButton
                  variant="secondary"
                  size="small"
                  :disabled="!!busy"
                  @click="choosingBuild = false"
                >
                  Cancel
                </UiButton>
              </Row>
            </Stack>

            <!-- Put it in front of another Rancher, from the action's menu. -->
            <Stack
              v-if="isAdmin && moving"
              gap="2"
            >
              <template v-if="moveChoices.length">
                <LabeledSelect
                  v-model:value="moveTo"
                  label="The Rancher to put master in front of instead"
                  :options="moveChoices.map((r) => r.name)"
                  :clearable="false"
                  :disabled="!!busy"
                />
                <UiText
                  size="xs"
                  tone="muted"
                >
                  It is reinstalled on that Rancher's cluster, so the link changes, kept builds stay behind and it goes back to following master.
                </UiText>
              </template>
              <UiText
                v-else
                size="sm"
                tone="muted"
              >
                No other Rancher that Apps Plus made is up with a public node.
              </UiText>
              <Row
                gap="2"
                align="center"
              >
                <UiButton
                  v-if="moveChoices.length"
                  size="small"
                  variant="secondary"
                  :disabled="!!busy || !moveTo"
                  @click="moveMaster"
                >
                  <UiSpinner
                    v-if="busy === 'master/move'"
                    size="sm"
                  />
                  Move it there
                </UiButton>
                <UiButton
                  variant="secondary"
                  size="small"
                  :disabled="!!busy"
                  @click="moving = false"
                >
                  Cancel
                </UiButton>
              </Row>
            </Stack>
          </template>

          <template v-else-if="isAdmin && master">
            <UiText
              as="p"
              size="sm"
              tone="muted"
            >
              It runs in front of a Rancher that Apps Plus made, one with a public node, so its link opens from anywhere.
            </UiText>
            <Stack
              v-if="ranchers.length"
              gap="2"
            >
              <LabeledSelect
                v-model:value="pick"
                label="The Rancher to put master in front of"
                :options="ranchers.map((r) => r.name)"
                :clearable="false"
              />
              <Row
                gap="2"
                align="center"
              >
                <UiButton
                  size="small"
                  variant="secondary"
                  :disabled="!!busy || !pick"
                  @click="installMaster"
                >
                  Install
                </UiButton>
              </Row>
            </Stack>
            <UiText
              v-else
              as="p"
              size="sm"
              tone="muted"
            >
              None is up yet. Make one in Apps Plus from its rancher-single App, then pick it here.
            </UiText>
          </template>

          <UiText
            v-if="masterNote"
            as="p"
            size="sm"
            tone="muted"
          >
            {{ masterNote }}
          </UiText>
        </Stack>

        <!-- Who holds one now, when its lease ends, and the person's two ways in: open it, or stop it to free its place. -->
        <UiTable
          v-if="tool.multitenant && tool.instances.length"
          :headers="leaseHeaders"
          :rows="tool.instances"
        >
          <template #cell:workspace="{ row }">
            <Row
              gap="2"
              align="center"
              wrap
            >
              <UiText weight="semibold">
                {{ workspaceTitleOf(row.workspace) }}
              </UiText>
              <UiText
                v-if="toolLine(row)"
                tone="waiting"
                data-testid="dev-tools-line"
              >
                {{ roomInLine(toolLine(row)) }}
              </UiText>
              <UiText
                v-else-if="instanceState(row)"
                :tone="(row.noRoom || row.problem) && !row.removing ? 'attention' : 'muted'"
                :title="row.problem ? row.detail : undefined"
              >
                {{ instanceState(row) }}
              </UiText>
              <UiLink
                v-if="toolHref(row) && !toolLine(row)"
                :href="toolHref(row)"
                external
              >
                Open
              </UiLink>
            </Row>
          </template>
          <template #cell:lease="{ row }">
            <UiText
              v-if="leaseEnds(row)"
              :title="row.expires"
            >
              {{ leaseEnds(row) }}
            </UiText>
            <UiText
              v-else
              tone="muted"
            >
              &mdash;
            </UiText>
          </template>
          <template #cell:actions="{ row }">
            <RoomAction
              v-if="toolLine(row)"
              :line="row.line"
              @done="refresh"
              @failed="error = $event"
            />
            <UiButton
              v-else-if="!row.shared"
              variant="secondary"
              size="small"
              :disabled="busy === row.workspace + '/' + row.kind"
              @click="stop(row)"
            >
              Stop
            </UiButton>
          </template>
        </UiTable>
      </Section>

      <!-- Live Hooks Phase 5: Your tools (`design.md` §6.3, hidden when user has 0 tool hooks). -->
      <Stack
        v-if="userToolHooks.length > 0"
        gap="4"
        data-testid="dev-tools-your-tools"
      >
        <Divider label="Your tools" />
        <Row
          gap="2"
          align="center"
        >
          <UiText
            size="sm"
            :tone="yourToolsSummary.tone"
            data-testid="dev-tools-your-summary"
          >
            {{ yourToolsSummary.text }}
          </UiText>
          <HookPromptHelp
            v-if="userToolsAccess.allowed"
            kind="tool"
            mode="create"
            testid="dev-tools-your-help"
          />
        </Row>

        <Section
          v-for="hook in userToolHooks"
          :key="hook.id"
          boxed
          :title="userToolTitle(hook)"
          icon="icon-extension"
          :data-testid="`dev-tools-user-${ hook.id }`"
        >
          <template
            v-if="isPersonalTool(hook) || userToolBadge(hook)"
            #badges
          >
            <UiBadge
              v-if="isPersonalTool(hook)"
              tone="muted"
            >
              Personal
            </UiBadge>
            <UiBadge
              v-if="userToolBadge(hook)"
              :tone="userToolBadge(hook).tone"
            >
              {{ userToolBadge(hook).label }}
            </UiBadge>
            <UiBadge
              v-else-if="isPersonalTool(hook) && personalToolRuntimeBadge(hook)"
              :tone="personalToolRuntimeBadge(hook).tone"
            >
              {{ personalToolRuntimeBadge(hook).label }}
            </UiBadge>
          </template>

          <template #actions>
            <RoomAction
              v-if="isPersonalTool(hook) && toolLine(personalToolInstance(hook))"
              :line="personalToolInstance(hook).line"
              @done="refresh"
              @failed="error = $event"
            />
            <UiSplitButton
              v-else
              variant="secondary"
              small
              fit
              :options="userToolSectionOptions(hook)"
              :face-disabled="userToolSectionFace(hook).disabled"
              :label="userToolSectionFace(hook).label"
              :testid="`dev-tools-user-action-${ hook.id }`"
              @pick="(id) => onUserToolSectionPick(hook, id)"
            >
              {{ userToolSectionFace(hook).label }}
            </UiSplitButton>
          </template>

          <Stack gap="3">
            <UiText
              v-if="hook.what"
              size="sm"
              tone="muted"
            >
              {{ hook.what }}
            </UiText>

            <UiStatusLine
              v-if="personalToolRuntimeBadge(hook)?.why"
              :state="personalToolRuntimeBadge(hook).lineState || 'error'"
              :data-testid="`dev-tools-trouble-${ hook.id }`"
            >
              {{ personalToolRuntimeBadge(hook).why }}
            </UiStatusLine>

            <UiStatusLine
              v-if="latestAdminStopFor(hook)"
              state="info"
              :data-testid="`dev-tools-admin-stop-${ hook.id }`"
            >
              <template v-if="isPersonalTool(hook)">
                {{ latestAdminStopFor(hook).by }} stopped it{{ formatStopTime(latestAdminStopFor(hook).at) }}: “{{ latestAdminStopFor(hook).reason }}”
              </template>
              <template v-else>
                {{ latestAdminStopFor(hook).by }} stopped the one running for {{ identityQuoted(workspaceTitleOf(latestAdminStopFor(hook).workspace)) }}{{ formatStopTime(latestAdminStopFor(hook).at) }}: “{{ latestAdminStopFor(hook).reason }}”
              </template>
            </UiStatusLine>

            <UiTable
              v-if="!isPersonalTool(hook) && userToolInstances(hook).length > 0"
              :headers="userToolHeaders"
              :rows="userToolInstances(hook)"
            >
              <template #cell:workspace="{ row }">
                <UiText weight="semibold">
                  {{ workspaceTitleOf(row.workspace) }}
                </UiText>
              </template>
              <template #cell:state="{ row }">
                <UiText
                  v-if="toolLine(row)"
                  tone="waiting"
                >
                  {{ roomInLine(toolLine(row)) }}
                </UiText>
                <UiText
                  v-else-if="row.noRoom || row.problem"
                  tone="attention"
                  :title="row.problem ? row.detail : undefined"
                >
                  {{ toolComing(row) }}
                </UiText>
                <UiBadge
                  v-else
                  :tone="row.ready ? 'done' : 'muted'"
                >
                  {{ row.ready ? 'Running' : toolComing(row) }}
                </UiBadge>
              </template>
              <template #cell:lease="{ row }">
                <UiText
                  v-if="leaseEnds(row)"
                  :tone="isLeaseEndingSoon(row) ? 'attention' : undefined"
                >
                  {{ leaseEnds(row) }}
                </UiText>
                <UiText
                  v-else
                  tone="muted"
                >
                  &mdash;
                </UiText>
              </template>
              <template #cell:actions="{ row }">
                <RoomAction
                  v-if="toolLine(row)"
                  :line="row.line"
                  @done="refresh"
                  @failed="error = $event"
                />
                <UiSplitButton
                  v-else
                  variant="secondary"
                  small
                  fit
                  :options="userToolRowOptions(row)"
                  :disabled="busy === `${ row.workspace }/${ row.kind }`"
                  :label="userToolRowOptions(row)[0].label"
                  :testid="`dev-tools-user-row-${ row.workspace }-${ row.kind }`"
                  @pick="(id) => onUserToolRowPick(row, id)"
                >
                  {{ userToolRowOptions(row)[0].label }}
                </UiSplitButton>
              </template>
            </UiTable>
          </Stack>
        </Section>
      </Stack>

      <!--
        The workspace, which is what the tools above attach to rather than one of them. Listed so
        that somebody reading this page to find out what agents work with does not have to know
        that one of the answers lives somewhere else.
      -->
      <Section
        boxed
        :title="WORKSPACE_TOOL.label"
        icon="icon-folder"
      >
        <UiText
          as="p"
          tone="muted"
        >
          {{ WORKSPACE_TOOL.what }}
        </UiText>
      </Section>
    </Stack>
      </UiTab>
      <UiTab
        v-if="hooksEnabledOnCluster"
        name="hooks"
        label="Hooks"
        :weight="1"
      >
        <HooksPage embedded />
      </UiTab>
    </UiTabs>

    <ToolStartModal
      v-if="startModalHook"
      :tool="startModalHook"
      :workspaces="ownWorkspaces"
      :running-workspaces="userToolInstances(startModalHook).map((t) => t.workspace)"
      :running-total="runningUserTools.length"
      :max-running="userToolMaxRunning"
      @close="startModalHook = null"
      @started="refresh"
    />

    <UiDialog
      v-if="stopHook"
      :title="stopCopy.title"
      :message="stopCopy.message"
      :confirm-label="stopCopy.confirmLabel"
      danger
      :busy="busy === `me/${ userToolKind(stopHook) }`"
      @confirm="stopPersonal"
      @cancel="stopHook = null"
    />
  </Page>
</template>
