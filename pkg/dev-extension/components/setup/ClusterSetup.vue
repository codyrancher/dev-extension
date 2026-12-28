<script>
// Dev on this cluster (P2's design 1.2 to 2.5): the consent card that checks this Rancher before it offers setup and
// lists what setup creates; the rows while it comes up, each saying what to do when it stalls; "Dev is installed." with
// Continue; the removal's rows and its end screen; and for somebody who is not an administrator, which of three things
// is in the way.
//
// Drawn by DevShell's full-page gate while Dev cannot be used yet, and at the top of the setup page. `?setup-gate=`
// draws any state from install-previews.mjs and install-checks.mjs's previews, and changes nothing else.
import {
  Card, Divider, Row, Stack, UiHeading, UiLink, UiProgressBar, UiStatusLine, UiText,
} from '../../ui';
import SetupAction from './SetupAction.vue';
import SetupRows from './SetupRows.vue';
import RemoveDevSheet from './RemoveDevSheet.vue';
import InstallNotice from './InstallNotice.vue';
import { installState, retryClusterInstall, settingUpNow } from '../../install-state';
import { probeDevApiHealth, OUR_VERSION } from '../../api';
import { releaseNotice, watchReleaseNotice } from '../../release-notice';
import { releaseInstallCompare } from '../../release-install.mjs';
import { consentToInstall, recheckBeforeConsent, whenAdminKnown } from '../../install-gate';
import { answerKept } from '../../install-setup';
import { checksState, runInstallChecks, setAgentTlsModeSystemStore } from '../../install-checks';
import { FLEET_TLS_SETTING_PAGE } from '../../fleet-tls.mjs';
import {
  installChecksFrom, installCheckPreview, installChecksSummary, installCheckedWhen, installMeasuredWords,
} from '../../install-checks.mjs';
import { installCreates, installObjectLine, installCreatesText } from '../../install-objects.mjs';
import {
  INSTALL_KEPT, INSTALL_WHOSE, installRowIsSlow, installRowRetrying, installRetryMain, installHeading, installCounter, installDuration, installBrowserLine, installKeptLine,
} from '../../install-messages.mjs';
import { previewSetupRows, previewRemovalRows, PREVIEW_REMOVAL_LEFT } from '../../install-previews.mjs';
import { removalEnd, removalStays, removalUnfinished } from '../../install-removal.mjs';
import { removalState, retryRemoval, finishKeepingFolders } from '../../install-remove';
import { DEV_PRODUCT, BLANK_CLUSTER, MY_WORK_ROUTE } from '../../config/constants';
import { refreshSetupStatus } from '../../setup-status';
import { watch as watchApi } from '../../events';
import { sharedBrowserRow } from '../../shared-browser-status.mjs';
import { subscribeNow } from '../../now';
import { gateView } from '../../gate-view.mjs';

const ORIGIN = () => window.location.origin;

/** P3's Connect GitHub button on My Work's first card (SetupWidget.vue), which Continue hands the keyboard to. */
const CONNECT_GITHUB = '[data-testid="home-setup-github"]';

/** Focus `selector` once it is drawn, for up to `ms`: the page it is on mounts after the route changes. */
function focusWhenDrawn(selector, ms = 8_000) {
  const until = Date.now() + ms;
  const look = () => {
    const el = document.querySelector(selector);

    if (el) {
      el.focus();
    } else if (Date.now() < until) {
      setTimeout(look, 100);
    }
  };

  look();
}

export default {
  name: 'ClusterSetup',

  components: {
    Card, Divider, Row, Stack, UiHeading, UiLink, UiProgressBar, UiStatusLine, UiText, SetupAction, SetupRows, RemoveDevSheet, InstallNotice,
  },

  props: {
    /** On the setup page rather than the full-page gate: a ready cluster is one line, not a card. */
    page: { type: Boolean, default: false },
    /** `?setup-gate=`: a state to draw for a visual check (install-previews.mjs's SETUP_PREVIEWS). */
    preview: { type: String, default: '' },
  },

  data() {
    return {
      install: installState, checks: checksState, removal: removalState, now: Date.now(), timer: null, copied: '', showNames: false, removeSheet: false, removeReinstall: false, removeFrom: '', continuing: false, starting: false, answering: false, answerLost: false, notice: releaseNotice, fleetError: '', health: null, stopHealth: null,
    };
  },

  computed: {
    creates() {
      return installCreates();
    },

    /** Which card: blocked (dev-api not answering), consent, progress, ready, removing, removed (gate-view.mjs, DevShell's rule too). */
    view() {
      return gateView({
        preview: this.preview, noAccess: this.install.noAccess, phase: this.install.phase, admin: this.install.admin, checked: this.install.checked, readyCard: this.install.readyCard, setupStartedAt: this.install.setupStartedAt, setupDoneAt: this.install.setupDoneAt, removalActive: this.removal.active, removalDone: this.removal.done, page: this.page,
      });
    },

    /** Rancher has installed a newer Dev than this page runs (P5, U8). */
    newerInstalled() {
      return !!this.notice.installed && releaseInstallCompare(this.notice.installed, OUR_VERSION) > 0;
    },

    /** An administrator says first whose the notes and conversations an earlier Workbench kept are (V64). */
    whose() {
      return this.preview ? /-whose\b/.test(this.preview) : this.install.finish === 'whose';
    },

    /** That question, in place of the setup's heading and Retry setup. An answer that was refused has its row and Retry setup. */
    asking() {
      return this.whose && !this.rows.some((r) => r.id === 'kept' && r.status === 'failed');
    },

    /** The question stands without the rows, which say nothing about it, unless one of them is why an answer would not get through. */
    rowsShown() {
      return !this.asking || (!!this.trouble && this.trouble.id !== 'kept');
    },

    /** What the question says after an answer that did not get through, '' otherwise. */
    lostLine() {
      return this.asking && !this.answering && (this.answerLost || this.preview === 'progress-whose-lost') ? INSTALL_WHOSE.lost : '';
    },

    /**
     * Not an administrator, and dev-api is not answering at all (1.6), or an administrator has a question to answer
     * first. Dev is for a Rancher whose one user is an administrator (the person, 2026-11-30): a refusal or a Rancher
     * without Dev gets no card of its own.
     */
    blocked() {
      const phase = this.preview.startsWith('down') ? 'needs-admin' : this.install.phase;
      const link = `${ ORIGIN() }/dashboard/dev/c/_/my-work`;

      if (phase === 'needs-admin' && this.whose) {
        return {
          title: 'Workbench is almost set up', text: ['An administrator has one question to answer first. This page opens Workbench then.'], face: { id: 'retry', label: 'Try again' }, menu: [{ id: 'copy', label: 'Copy a note for your administrator' }, { id: 'back', label: 'Back to Rancher' }], note: `Workbench on this Rancher has a question for an administrator. Could you open ${ link } and answer it?`,
        };
      }
      if (phase === 'needs-admin') {
        return {
          title: 'Workbench\'s services aren\'t answering', text: ['Workbench is installed, but its services are not answering right now. A Rancher administrator can see why by opening Workbench.'], face: { id: 'retry', label: 'Try again' }, menu: [{ id: 'copy', label: 'Copy a note for your administrator' }, { id: 'back', label: 'Back to Rancher' }], note: `Workbench's services on this Rancher aren't answering. Could you open ${ link }? It shows which one is stuck and how to fix it.`,
        };
      }

      return null;
    },

    /** The ready card's line before Continue. */
    readyLine() {
      return 'Next, connect GitHub so My Work can list your pull requests and issues.';
    },

    // ── Consent (1.2, 1.3, 1.7) ──────────────────────────────────────────────────────────────────────────

    previewChecks() {
      const id = this.preview.startsWith('checks-') ? this.preview.slice(7) : '';

      return id || this.preview === 'consent' ? installCheckPreview(id || 'none') : null;
    },

    leftover() {
      return this.previewChecks ? this.previewChecks.leftover : this.install.leftover;
    },

    /** Dev was here before (1.7): the card offers its choice instead of the ordinary list. */
    reinstall() {
      return ['services', 'newer', 'terminating'].includes(this.leftover?.kind);
    },

    lines() {
      if (this.previewChecks) {
        return installChecksFrom(this.previewChecks.reads, { leftover: this.leftover, sizeWarnOnly: this.reinstall });
      }

      return this.checks.lines;
    },

    summary() {
      return installChecksSummary(this.lines);
    },

    checkedWhen() {
      if (this.previewChecks) {
        return this.preview === 'checks-running' ? 'Checking this Rancher…' : 'Checked just now';
      }

      return this.checks.running ? 'Checking this Rancher…' : installCheckedWhen(this.checks.at, this.now);
    },

    /** Whether the fleet check blocks (agent-tls-mode Strict with no cacerts), and whether it is the only check that does. */
    fleetBlocks() {
      return this.lines.some((l) => l.id === 'fleet' && l.blocks && l.state === 'error');
    },

    fleetOnly() {
      return this.fleetBlocks && this.lines.filter((l) => l.blocks && l.state === 'error').every((l) => l.id === 'fleet');
    },

    consentFace() {
      if (this.leftover?.kind === 'terminating') {
        return { id: 'remove-first', label: 'Remove everything first…' };
      }
      // Fleet's trust is a setting Workbench can change as the administrator: the face does it when it is the one block.
      if (this.summary.blocking && this.fleetOnly) {
        return { id: 'fix-fleet', label: 'Set it for me' };
      }
      if (this.summary.blocking) {
        return { id: 'check', label: 'Check again' };
      }
      if (this.reinstall) {
        return { id: 'use-here', label: 'Use what\'s here' };
      }

      return { id: 'set-up', label: 'Set up Workbench' };
    },

    consentMenu() {
      const names = { id: 'names', label: this.showNames ? 'Hide the object names' : 'Show the object names' };
      const copy = { id: 'copy-list', label: 'Copy the list of what\'s created' };
      const notNow = { id: 'not-now', label: 'Not now' };

      if (this.leftover?.kind === 'terminating') {
        return [{ id: 'check', label: 'Check again' }, { id: 'd1', divider: true }, notNow];
      }
      if (this.reinstall) {
        return [{ id: 'remove-first', label: 'Remove everything first…' }, { id: 'check', label: 'Check again' }, { id: 'd1', divider: true }, notNow];
      }
      if (this.summary.running) {
        return [names, notNow];
      }
      if (this.summary.blocking && this.fleetBlocks) {
        const fleet = [{ id: 'open-fleet-setting', label: 'Open the agent-tls-mode setting' }, ...(this.fleetOnly ? [{ id: 'check', label: 'Check again' }] : [])];

        return [...fleet, { id: 'd0', divider: true }, names, copy, { id: 'd1', divider: true }, notNow];
      }
      if (this.summary.blocking) {
        return [names, copy, { id: 'd1', divider: true }, notNow];
      }

      return [names, copy, { id: 'check', label: 'Check again' }, ...(this.leftover?.kind === 'folders' ? [{ id: 'remove-first', label: 'Remove everything first…' }] : []), { id: 'd1', divider: true }, notNow];
    },

    // ── Progress (1.4) ───────────────────────────────────────────────────────────────────────────────────

    rows() {
      if (this.preview.startsWith('progress') || this.preview.startsWith('ready')) {
        const phase = this.preview === 'progress' || this.preview === 'progress-interrupted' ? 'progress' : this.preview.replace(/^progress-/, '').replace(/^ready-setup$/, 'ready');

        return previewSetupRows(phase, this.now);
      }

      return this.install.steps;
    },

    /** The rows as drawn: the shared browser's says whether its Chromium answers, which its pod cannot. */
    shownRows() {
      return this.rows.map((row) => sharedBrowserRow(row, this.preview ? null : this.health));
    },

    tally() {
      const failed = this.shownRows.filter((r) => r.status === 'failed').length;
      const slow = this.shownRows.filter((r) => installRowIsSlow(r, this.now)).length;
      const done = this.shownRows.filter((r) => r.status === 'ready').length;
      // What is downloading is said as such, not as slow (lap 3b's P3); one cut off and waiting to try again is not.
      const downloading = this.rows.filter((r) => r.status === 'running' && r.downloading?.pulling).length;

      return {
        failed, slow, done, downloading, total: this.rows.length,
      };
    },

    heading() {
      if (this.asking) {
        return INSTALL_WHOSE;
      }
      // The setup page on a cluster that is set up (no setup under way): the rows are a report, not a setup.
      if (this.page && !this.preview && !settingUpNow() && !this.blocking.failed) {
        return { title: 'Workbench\'s services', text: 'What runs on this cluster for your workspaces and agents.' };
      }

      return installHeading({ failed: this.blocking.failed, slow: this.blocking.slow });
    },

    /**
     * The rows that hold setup (not the shared browser's): what the heading and the Retry setup face follow, so a
     * browser that failed while a blocking row still starts does not say "Setup needs a fix" (the P2 PM's run).
     */
    blocking() {
      const rows = this.rows.filter((r) => !r.optional);

      return {
        failed: rows.filter((r) => r.status === 'failed').length,
        slow:   rows.filter((r) => installRowIsSlow(r, this.now)).length,
      };
    },

    counter() {
      return installCounter(this.tally);
    },

    percent() {
      return Math.round((this.tally.done / (this.tally.total || 1)) * 100);
    },

    started() {
      return this.preview ? this.now - 130_000 : (this.install.setupStartedAt || 0);
    },

    clock() {
      return '';
    },

    interrupted() {
      return this.preview === 'progress-interrupted' || this.install.interrupted;
    },

    /** The row Retry setup is offered for: failed, slow, or a download cut off and waiting to try again. Never one downloading. */
    trouble() {
      const rows = this.rows.filter((r) => !r.optional);

      return rows.find((r) => r.status === 'failed') || rows.find((r) => installRowIsSlow(r, this.now)) || rows.find((r) => installRowRetrying(r));
    },

    /** Retry setup is the main button for a failure, or a row still going after a few minutes; until then, beside it (lap 6's T4). */
    retryMain() {
      return installRetryMain(this.trouble, this.now);
    },

    /** The rows' one control: the answers to whose the kept notes are, else Retry setup for a row in trouble. */
    progressAction() {
      if (this.asking) {
        // Its rows are drawn when another one is in trouble, and that one says to press Retry setup.
        const retry = this.rowsShown ? [{ id: 'd1', divider: true }, { id: 'retry', label: 'Retry setup' }] : [];

        return {
          face: { id: 'mine', label: 'They\'re mine' }, menu: [{ id: 'not-mine', label: 'They\'re not mine' }, ...retry], variant: 'primary', busy: this.answering, pulse: !this.answering, about: INSTALL_KEPT.label, testid: 'dev-setup-whose',
        };
      }

      return this.trouble && this.install.admin !== false ? {
        face: { id: 'retry', label: 'Retry setup' }, menu: this.progressMenu, variant: this.retryMain ? 'primary' : 'secondary', busy: this.install.retrying, about: 'setup', testid: 'dev-setup-retry',
      } : null;
    },

    progressMenu() {
      const menu = [];

      if (this.trouble?.href && this.trouble.href !== '#') {
        menu.push({ id: 'open-object', label: `Open ${ this.trouble.resourceLabel } in Rancher` });
      }
      menu.push({ id: 'copy-details', label: 'Copy the details' }, { id: 'd1', divider: true }, { id: 'remove-created', label: 'Remove what was created…' });

      return menu;
    },

    // ── Ready (1.5) ──────────────────────────────────────────────────────────────────────────────────────

    browserRow() {
      return this.rows.find((r) => r.id === 'browser');
    },

    /** "Workbench is ready." and how the shared browser stands: a time left only within its usual time (P2). */
    browserLine() {
      return installBrowserLine(this.browserRow, this.now);
    },

    /** What became of the notes and conversations an earlier Workbench kept, and whose they are. */
    kept() {
      return this.preview ? { how: this.preview.replace('ready-kept-', ''), name: 'Dana Shah' } : this.install.kept;
    },

    /** That in a sentence, '' for nothing to say. */
    keptLine() {
      return installKeptLine(this.kept);
    },

    held() {
      return this.rows.filter((r) => !r.optional);
    },

    took() {
      if (this.preview) {
        return '1 min 10 s';
      }

      return installDuration((this.install.setupDoneAt || this.now) - (this.install.setupStartedAt || this.now));
    },

    // ── Removal (2.3 to 2.5) ─────────────────────────────────────────────────────────────────────────────

    removalRows() {
      if (this.preview.startsWith('removing') || this.preview.startsWith('removed')) {
        return previewRemovalRows(this.preview.startsWith('removed') ? 'removed' : this.preview, this.now);
      }

      return this.removal.rows;
    },

    removalTally() {
      const failed = this.removalRows.filter((r) => r.status === 'failed').length;
      const slow = this.removalRows.filter((r) => installRowIsSlow(r, this.now)).length;

      return {
        failed, slow, done: this.removalRows.filter((r) => r.status === 'ready').length, total: this.removalRows.length, removal: true,
      };
    },

    removalHeading() {
      return installHeading({ ...this.removalTally, removal: true });
    },

    removalFailed() {
      return this.removalRows.find((r) => r.status === 'failed');
    },

    removalMenu() {
      const menu = [{ id: 'copy-details', label: 'Copy the details' }];

      if (this.removalFailed?.id === 'folders') {
        menu.push({ id: 'keep-folders', label: 'Finish without deleting the folders' });
      }

      return menu;
    },

    end() {
      const reinstall = this.preview === 'removed-reinstall' || !!this.removal.choices.reinstall;
      const stays = this.preview ? removalStays({ repo: 'dev', keepFolders: false }) : this.removal.stays;

      return removalEnd({
        tookMs: this.preview ? 150_000 : this.removal.finishedAt - this.removal.startedAt, reinstall, stays, from: this.removal.choices.from || '',
      });
    },

    /** What the removal could not delete or end. */
    unfinished() {
      return removalUnfinished(this.preview === 'removed-left' ? PREVIEW_REMOVAL_LEFT : this.removal.facts);
    },
  },

  watch: {
    view: {
      immediate: true,
      handler(view) {
        if (view === 'consent' && !this.preview) {
          recheckBeforeConsent().catch(() => undefined);
          this.check();
        }
        // It says that it opens Workbench by itself, and nothing else asks on a page that is not an administrator's.
        this.stopAsking?.();
        this.stopAsking = view === 'blocked' && !this.preview ? subscribeNow(30_000, () => {
          probeDevApiHealth().catch(() => undefined);
        }) : null;
      },
    },

  },

  mounted() {
    this.stopClock = subscribeNow(1000, (t) => {
      this.now = t;
    });
    // P5 (U8): a page a person cannot use Dev from still says when a newer Dev is installed, from what Rancher tells
    // every signed-in person (/v1/uiplugins), and offers the reload; it reads nothing else and writes nothing.
    watchReleaseNotice();
    // The shared browser's row says whether its Chromium answers, from GET /system/health: an administrator's read.
    if (this.page) {
      whenAdminKnown().then((admin) => {
        if (admin && !this.gone) {
          this.stopHealth = watchApi('/system/health', (seen) => {
            this.health = seen || null;
          }, { every: 30000 });
        }
      }).catch(() => undefined);
    }
  },

  beforeUnmount() {
    this.gone = true;
    this.stopHealth?.();
    this.stopClock?.();
    this.stopAsking?.();
  },

  methods: {
    installObjectLine,
    installDuration,

    /** The shared browser's own retry, on its row: runs the installers again, which make again only what is missing. */
    retryBrowser() {
      if (!this.preview) {
        retryClusterInstall();
      }
    },

    /** Resolves once no check is running, or after 30 s. */
    afterChecks() {
      const until = Date.now() + 30_000;

      return new Promise((resolve) => {
        const look = () => ((!this.checks.running && !this.summary.running) || Date.now() > until ? resolve() : setTimeout(look, 200));

        look();
      });
    },

    check() {
      if (!this.preview) {
        runInstallChecks({ leftover: this.leftover, sizeWarnOnly: this.reinstall });
      }
    },

    /**
     * Set it for me (C4): agent-tls-mode to System Store as this administrator, then the checks again. A refusal is said
     * under the card's button; the setting's own page is in its menu.
     */
    async fixFleet() {
      if (this.starting) {
        return;
      }
      this.starting = true;
      this.fleetError = '';
      try {
        await setAgentTlsModeSystemStore();
        this.check();
      } catch (e) {
        this.fleetError = `Rancher did not change agent-tls-mode: ${ e?.message || e }. Open the setting from the menu to change it there.`;
      } finally {
        this.starting = false;
      }
    },

    async copy(text, what) {
      try {
        await navigator.clipboard.writeText(text);
        this.copied = what;
        setTimeout(() => {
          this.copied = '';
        }, 1500);
      } catch {
        this.copied = '';
      }
    },

    back() {
      window.location.assign(`${ ORIGIN() }/dashboard/home`);
    },

    pickBlocked(id) {
      if (id === 'reload') {
        window.location.reload();
      } else if (id === 'copy') {
        this.copy(this.blocked.note, 'note');
      } else if (id === 'back') {
        this.back();
      } else if (id === 'retry' && !this.preview) {
        probeDevApiHealth();
      }
    },

    pickConsent(id) {
      if (this.preview) {
        if (id === 'names') {
          this.showNames = !this.showNames;
        }

        return;
      }
      if (id === 'set-up' || id === 'use-here') {
        // Asked again first: another tab may have started setup since this card was drawn (R12). The face is busy
        // while it asks, so a second press is not needed (the P2 cold reader pressed twice when it said nothing). A
        // press while the checks still run is kept, not dropped: it goes on once they answer, unless one blocks.
        if (this.starting) {
          return;
        }
        this.starting = true;
        this.afterChecks().then(() => (this.summary.blocking ? false : recheckBeforeConsent())).then((stands) => {
          if (stands) {
            consentToInstall(id);
          }
        }).finally(() => {
          this.starting = false;
        });
      } else if (id === 'fix-fleet') {
        this.fixFleet();
      } else if (id === 'open-fleet-setting') {
        window.open(FLEET_TLS_SETTING_PAGE, '_blank', 'noopener');
      } else if (id === 'check') {
        this.check();
      } else if (id === 'names') {
        this.showNames = !this.showNames;
      } else if (id === 'copy-list') {
        this.copy(installCreatesText(this.creates), 'list');
      } else if (id === 'remove-first') {
        this.removeReinstall = true;
        this.removeFrom = '';
        this.removeSheet = true;
      } else if (id === 'not-now') {
        try {
          window.localStorage.setItem('dev.installed-notice', 'dismissed');
        } catch {}
        this.back();
      }
    },

    async pickProgress(id) {
      if (this.preview) {
        return;
      }
      if (id === 'mine' || id === 'not-mine') {
        // The button is busy until dev-api answers, and Workbench opens.
        if (!this.answering) {
          this.answering = true;
          this.answerLost = !(await answerKept(id === 'mine').finally(() => {
            this.answering = false;
          }));
        }
      } else if (id === 'retry') {
        await retryClusterInstall();
        await probeDevApiHealth();
      } else if (id === 'open-object' && this.trouble?.href) {
        window.open(this.trouble.href, '_blank', 'noopener');
      } else if (id === 'copy-details') {
        this.copy(this.details(this.rows, 'setup'), 'details');
      } else if (id === 'remove-created') {
        this.removeReinstall = true;
        this.removeFrom = 'failed';
        this.removeSheet = true;
      }
    },

    async pickReady(id) {
      if (this.preview) {
        return;
      }
      if (id === 'continue') {
        // What My Work's first card says (P3's "Get set up") is read again now that Dev's services answer, so it
        // lands on Connect GitHub rather than on what the page read while setup was running.
        this.continuing = true;
        await refreshSetupStatus(true).catch(() => undefined);
        this.continuing = false;
        this.install.readyCard = false;
        this.$router.push({ name: MY_WORK_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } })
          .then(() => focusWhenDrawn(CONNECT_GITHUB))
          .catch(() => undefined);
      } else if (id === 'retry-browser') {
        retryClusterInstall();
      }
    },

    async pickRemoval(id) {
      if (this.preview) {
        return;
      }
      if (id === 'retry') {
        await retryRemoval();
      } else if (id === 'keep-folders') {
        await finishKeepingFolders();
      } else if (id === 'copy-details') {
        this.copy(this.details(this.removalRows, 'removal'), 'details');
      }
    },

    pickEnd(id) {
      if (this.preview) {
        return;
      }
      if (id === 'reload') {
        window.location.assign(`${ ORIGIN() }/dashboard/home`);
      } else if (id === 'set-up') {
        window.location.reload();
      } else if (id === 'repos') {
        window.location.assign(`${ ORIGIN() }/dashboard/c/local/apps/catalog.cattle.io.clusterrepo`);
      } else if (id === 'copy-summary') {
        const unfinished = this.unfinished.map((u) => `- ${ u.what } ${ u.fix }`);

        this.copy([this.end.title, this.end.text, '', ...(unfinished.length ? [...unfinished, ''] : []), 'Left on purpose:', ...this.end.stays.map((s) => `- ${ s }`)].join('\n'), 'summary');
      }
    },

    /** "Copy the details": every slow or failed row, its words, the quoted reason, and Dev's version. */
    details(rows, what) {
      const version = require('../../package.json').version;
      const bad = rows.filter((r) => r.status === 'failed' || installRowIsSlow(r, this.now) || installRowRetrying(r));

      return [`Workbench ${ version }, ${ what } on ${ window.location.host }`, ...bad.map((r) => `- ${ r.label }: ${ r.failure?.what || 'taking longer than usual' }${ r.failure?.quote || r.reason ? `\n  ${ r.failure?.quote || r.reason }` : '' }${ r.failure?.fix ? `\n  ${ r.failure.fix }` : '' }`)].join('\n');
    },
  },
};
</script>

<template>
  <Stack
    gap="4"
    data-testid="dev-cluster-setup"
    :data-view="view"
  >
    <!-- The gate hides Rancher's own header and side menu: the way back, which leaves Dev as it is (a cold reader did
         not know where they were or how to return). -->
    <Row v-if="['consent', 'progress', 'ready', 'blocked'].includes(view)">
      <UiLink
        href="/dashboard/home"
        data-testid="dev-setup-back"
      >
        Back to Rancher
      </UiLink>
    </Row>
    <!-- Not an administrator: which of three things is in the way (1.6). The bundle writes nothing for them. -->
    <Card
      v-if="view === 'blocked'"
      pad="5"
      gap="3"
      tone="raised"
      data-testid="dev-setup-blocked"
    >
      <UiHeading :level="2">
        {{ blocked.title }}
      </UiHeading>
      <UiText
        v-for="t in blocked.text"
        :key="t"
        as="p"
        tone="muted"
      >
        {{ t }}
      </UiText>
      <UiStatusLine
        v-if="newerInstalled"
        state="info"
        data-testid="dev-setup-blocked-newer"
      >
        Workbench {{ notice.installed }} is installed. Reload this page to use it.
      </UiStatusLine>
      <SetupAction
        :face="blocked.face"
        :menu="newerInstalled ? [...blocked.menu, { divider: true }, { id: 'reload', label: 'Reload page' }] : blocked.menu"
        variant="secondary"
        :done="copied === 'note'"
        done-label="Copied"
        about="Workbench on this Rancher"
        testid="dev-setup-blocked-face"
        @pick="pickBlocked"
      />
    </Card>

    <!-- An administrator, before anything is created: the checks, what setup creates, and the one control (1.2, 1.7). -->
    <Card
      v-else-if="view === 'consent'"
      pad="5"
      gap="4"
      tone="raised"
      data-testid="dev-setup-consent"
    >
      <UiHeading :level="2">
        Set up Workbench on this Rancher
      </UiHeading>
      <UiText
        as="p"
        tone="muted"
      >
        {{ reinstall ? 'Your workspaces and coding agents run on a few services in this Rancher\'s own cluster. An earlier install left them here; nothing new has been created.' : 'Your workspaces and coding agents run on a few services in this Rancher\'s own cluster. Nothing has been created yet.' }}
      </UiText>
      <Stack gap="2">
        <Row
          justify="between"
          align="baseline"
          gap="2"
        >
          <UiText
            size="sm"
            weight="semibold"
            tone="muted"
          >
            Checks
          </UiText>
          <UiText
            size="sm"
            tone="muted"
            data-testid="dev-setup-checked"
          >
            {{ checkedWhen }}
          </UiText>
        </Row>
        <Stack
          gap="2"
          data-testid="dev-setup-checks"
        >
          <UiStatusLine
            v-for="line in lines"
            :key="line.id"
            :state="line.state"
            :data-check="line.id"
          >
            {{ line.text }}
            <template
              v-if="line.quote"
              #quote
            >
              {{ line.quote }}
            </template>
            <template
              v-if="line.fix"
              #fix
            >
              {{ line.fix }}
            </template>
          </UiStatusLine>
        </Stack>
      </Stack>
      <Divider />
      <Stack gap="3">
        <UiText
          size="sm"
          weight="semibold"
          tone="muted"
        >
          {{ reinstall ? 'Your choice' : 'What setup creates' }}
        </UiText>
        <template v-if="reinstall">
          <Stack
            v-if="leftover.kind !== 'terminating'"
            gap="1"
          >
            <UiText weight="semibold">
              Use what's here
            </UiText>
            <UiText
              size="sm"
              tone="muted"
            >
              Keeps your workspaces, conversations, settings and saved connections, and brings the services to this version. Nothing new is asked.
            </UiText>
          </Stack>
          <Stack gap="1">
            <UiText weight="semibold">
              Remove everything first
            </UiText>
            <UiText
              size="sm"
              tone="muted"
            >
              Deletes all of it, then sets Workbench up as new. You see the full list and confirm before anything is deleted.
            </UiText>
          </Stack>
        </template>
        <template v-else>
          <Stack
            v-for="item in creates"
            :key="item.id"
            gap="1"
            :data-create="item.id"
          >
            <UiText weight="semibold">
              {{ item.title }}
            </UiText>
            <UiText
              size="sm"
              tone="muted"
            >
              {{ item.text }}
            </UiText>
            <UiText
              v-if="showNames"
              size="xs"
              mono
              data-testid="dev-setup-object-names"
            >
              {{ installObjectLine(item) }}
            </UiText>
          </Stack>
        </template>
      </Stack>
      <UiText
        size="sm"
        tone="muted"
      >
        You can remove all of it later from Settings → Remove Workbench. Uninstalling the extension alone leaves these services running.
      </UiText>
      <SetupAction
        :face="consentFace"
        :menu="consentMenu"
        :variant="summary.blocking && !fleetOnly ? 'secondary' : 'primary'"
        :busy="starting"
        :done="copied === 'list'"
        done-label="Copied"
        :hint="fleetError || summary.text"
        :hint-tone="fleetError ? 'error' : 'muted'"
        about="Workbench on this Rancher"
        testid="dev-setup-now"
        @pick="pickConsent"
      />
    </Card>

    <!-- Coming up (1.4): read from the cluster, so a reload, a second tab or another administrator sees these rows. -->
    <Card
      v-else-if="view === 'progress'"
      pad="5"
      gap="4"
      tone="raised"
      data-testid="dev-bootstrap-gate"
    >
      <UiHeading :level="2">
        {{ heading.title }}
      </UiHeading>
      <UiText
        as="p"
        tone="muted"
      >
        {{ heading.text }}
      </UiText>
      <UiStatusLine
        v-if="interrupted && !tally.failed && !asking"
        state="info"
        data-testid="dev-setup-interrupted"
      >
        Setup was interrupted. It is continuing now.
      </UiStatusLine>
      <UiStatusLine
        v-else-if="install.following && !asking"
        state="info"
      >
        Another tab is setting Workbench up. This one follows it.
      </UiStatusLine>
      <UiStatusLine
        v-if="lostLine"
        state="warn"
        data-testid="dev-setup-answer-lost"
      >
        {{ lostLine }}
      </UiStatusLine>
      <Stack
        v-if="rowsShown"
        gap="2"
      >
        <Row
          justify="between"
          align="center"
          gap="2"
          wrap
        >
          <UiText
            size="sm"
            tone="muted"
            data-testid="dev-setup-counter"
          >
            {{ counter }}
          </UiText>
          <UiText
            size="sm"
            tone="muted"
          >
            {{ clock }}
          </UiText>
        </Row>
        <UiProgressBar :value="percent" />
      </Stack>
      <SetupRows
        v-if="rowsShown"
        :rows="shownRows"
        :now="now"
        :retrying="install.retrying"
        @retry="retryBrowser"
      />
      <SetupAction
        v-if="progressAction"
        v-bind="progressAction"
        :done="copied === 'details'"
        done-label="Copied"
        @pick="pickProgress"
      />
    </Card>

    <!-- Ready (1.5): in this tab, with no reload and no press. -->
    <Card
      v-else-if="view === 'ready'"
      pad="5"
      gap="4"
      tone="raised"
      data-testid="dev-setup-ready"
    >
      <UiHeading :level="2">
        Workbench is installed.
      </UiHeading>
      <UiText
        v-if="preview || install.setupStartedAt"
        as="p"
        tone="muted"
      >
        Set up in {{ took }}.
      </UiText>
      <Stack gap="2">
        <!-- "Everything" only once the shared browser is up too: while it downloads, Dev is ready and says how long the rest
             takes, or once past its usual time how long it has taken (the final cold reader read "Everything Dev needs is
             running" beside a browser still downloading; lap 3b read "about 1 min" after 22 minutes of it). -->
        <UiStatusLine
          v-if="browserRow && !['ready', 'failed'].includes(browserRow.status)"
          state="ok"
          strong
          data-testid="dev-setup-browser"
        >
          {{ browserLine }}
        </UiStatusLine>
        <UiStatusLine
          v-else
          state="ok"
          strong
        >
          {{ browserRow && browserRow.status === 'failed' ? 'Workbench is ready.' : 'Everything Workbench needs is running.' }}
        </UiStatusLine>
        <UiStatusLine
          v-if="browserRow && browserRow.status === 'failed'"
          state="warn"
          data-testid="dev-setup-browser"
        >
          The shared browser did not start. Only attaching recordings to GitHub needs it.
          <template #fix>
            Retry it from the menu here, or later on Tools, under the shared browser.
          </template>
        </UiStatusLine>
        <UiStatusLine
          v-if="keptLine"
          :state="kept.how === 'said' ? 'info' : 'ok'"
          data-testid="dev-setup-kept"
        >
          {{ keptLine }}
        </UiStatusLine>
      </Stack>
      <SetupRows
        v-if="showNames"
        :rows="rows"
        :now="now"
      />
      <UiText
        as="p"
        data-testid="dev-setup-ready-next"
      >
        {{ readyLine }}
      </UiText>
      <SetupAction
        :face="{ id: 'continue', label: 'Continue' }"
        :menu="[{ id: 'names', label: showNames ? 'Hide what was set up' : 'Show what was set up' }, ...(browserRow && browserRow.status === 'failed' ? [{ id: 'retry-browser', label: 'Retry the shared browser' }] : [])]"
        variant="primary"
        :busy="continuing"
        about="Workbench"
        testid="dev-setup-continue"
        @pick="(id) => id === 'names' ? (showNames = !showNames) : pickReady(id)"
      />
    </Card>

    <!-- Removing (2.3, 2.4): the same rows, read from the cluster; the state is on the extension's UIPlugin (A2). -->
    <Card
      v-else-if="view === 'removing'"
      pad="5"
      gap="4"
      tone="raised"
      data-testid="dev-removal"
    >
      <UiHeading :level="2">
        {{ removalHeading.title }}
      </UiHeading>
      <UiText
        as="p"
        tone="muted"
      >
        {{ removalHeading.text }}
      </UiText>
      <Stack gap="2">
        <Row
          justify="between"
          align="center"
        >
          <UiText
            size="sm"
            tone="muted"
          >
            {{ removalTally.done }} of {{ removalTally.total }} removed{{ removalTally.failed ? ` · ${ removalTally.failed } failed` : '' }}
          </UiText>
          <UiText
            size="sm"
            tone="muted"
          >
            {{ removal.startedAt || preview ? `${ preview ? '1 min 5 s' : installDuration(now - removal.startedAt) } so far` : '' }}
          </UiText>
        </Row>
        <UiProgressBar :value="Math.round((removalTally.done / (removalTally.total || 1)) * 100)" />
      </Stack>
      <SetupRows
        :rows="removalRows"
        :now="now"
        removal
      />
      <SetupAction
        v-if="removalFailed"
        :face="{ id: 'retry', label: 'Retry removal' }"
        :menu="removalMenu"
        variant="primary"
        :busy="removal.retrying"
        :done="copied === 'details'"
        done-label="Copied"
        about="removal"
        testid="dev-removal-retry"
        @pick="pickRemoval"
      />
    </Card>

    <!-- Removed (2.5): drawn by the page code in memory, with no call to any Dev service. -->
    <Card
      v-else-if="view === 'removed'"
      pad="5"
      gap="4"
      tone="raised"
      data-testid="dev-removed"
    >
      <UiHeading :level="2">
        {{ end.title }}
      </UiHeading>
      <UiText
        as="p"
        tone="muted"
      >
        {{ end.text }}
      </UiText>
      <Stack
        v-if="unfinished.length"
        gap="2"
        data-testid="dev-removed-unfinished"
      >
        <UiStatusLine
          v-for="u in unfinished"
          :key="u.what"
          state="warn"
        >
          {{ u.what }}
          <template #fix>
            {{ u.fix }}
          </template>
        </UiStatusLine>
      </Stack>
      <Stack gap="2">
        <UiText
          size="sm"
          weight="semibold"
          tone="muted"
        >
          Left on purpose
        </UiText>
        <UiStatusLine
          v-for="s in end.stays"
          :key="s"
          state="info"
        >
          {{ s }}
        </UiStatusLine>
      </Stack>
      <SetupAction
        :face="end.face === 'Reload' ? { id: 'reload', label: 'Reload' } : { id: 'set-up', label: 'Set up Workbench' }"
        :menu="[{ id: 'repos', label: 'Open Repositories' }, { id: 'copy-summary', label: 'Copy this summary' }]"
        variant="primary"
        :done="copied === 'summary'"
        done-label="Copied"
        about="Workbench"
        testid="dev-removed-face"
        @pick="pickEnd"
      />
    </Card>

    <RemoveDevSheet
      v-if="removeSheet"
      :reinstall="removeReinstall"
      :from="removeFrom"
      @close="removeSheet = false"
    />
    <RemoveDevSheet
      v-if="view === 'remove-review'"
      :preview-facts="{ workspaces: 3, previews: 1, shares: 2, unpushed: [{ name: 'lte-issue-14202', what: 'uncommitted changes' }, { name: 'lte-pr-15001', what: '2 unpushed commits' }], people: 2, roles: 19, tokens: 7, keepTypes: true, repo: 'dev', clouds: [{ name: 'demo', type: 't3.xlarge', region: 'us-west-2' }, { name: 'scratch', type: 't3.large', region: 'us-west-2' }] }"
    />
    <InstallNotice
      v-if="view === 'notice'"
      preview
    />
  </Stack>
</template>
