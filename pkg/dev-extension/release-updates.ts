/**
 * Updates in the page (onboarding P5): what it reads to know Dev's version state, and what a person's press does.
 * The words are release-updates.mjs's; the checks and the rollback on a Rancher with no release runner are dev-api's
 * (release-track.mjs); the install itself is release-install.ts's claim and loop, as the person.
 *
 * Reads only, through Rancher, as the person (U1, U2, U39), and nothing while the tab is hidden:
 *   - the installed version, `/v1/uiplugins`, every 30 s (release-notice.ts, as before);
 *   - an administrator's page: the chart repository the release came from and its index (`?link=index`, Rancher's own
 *     copy, so neither the browser nor dev-api ever calls the chart site), at most every 15 minutes and on Check for
 *     updates; ConfigMap dev-system/dev-release every 2 minutes, every 10 s while an update is under way; Rancher's
 *     version and the services' version once a load. On the owner's cluster `/live` stands for dev-release.
 * A member's page reads only what release-notice.ts reads, and the record when Rancher lets them: it makes no write
 * and no catalog call (U33).
 *
 * Page code that Chrome runs: every browser function is called bare or on its own object.
 */
import { reactive } from 'vue';
import {
  devFetch, clusterBase, DEV_API, OUR_VERSION, currentOwner, forgetReleasePin, pinnedInstalls, stampedOnlySources, meNow, readMe,
} from './api';
import { finishRun, readMigrations, openFinish } from './finish-update';
import { installState, retryClusterInstall } from './install-state';
import { whenAdminKnown } from './install-gate';
import { releaseNotice, watchReleaseNotice } from './release-notice';
import { settingsSource, startDevSettings } from './settings-source';
import {
  RELEASE_INSTALL_TAB, readReleaseRecord, installByPress, releaseCarryOn, useChartRepo, writeReleaseRecord, refreshChartRepo, releaseRecordRecentlyAbsent,
} from './release-install';
import { whenSetupReleased } from './setup-hold.mjs';
import { findChartRepo } from './release-repo';
import { subscribeNow } from './now';
import { releaseInstallOf, RELEASE_INSTALL_NAMESPACE, RELEASE_INSTALL_CHART } from './release-install.mjs';
import {
  releaseTrackOf, releaseTrackHistoryAdd, releaseTrackActive, RELEASE_TRACK_HISTORY,
} from './release-track.mjs';
import {
  releaseUpdatesView, releaseUpdatesFromIndex, releaseUpdatesNote, releaseUpdatesFailed, releaseUpdatesListed, RELEASE_UPDATES_INDEX_MS,
  releaseUpdatesBackWithoutFinish,
} from './release-updates.mjs';
import { releaseUpdatesPreviewFacts } from './release-updates-previews.mjs';
import { releasePhase1Floor, releasePhase1Keep } from './release-floor.mjs';
import { RELEASE_NOTES, RELEASE_AGENT_BOOT } from './release-notes.generated';
import { ANNOUNCEMENTS } from './announcements.generated';
import { readKept, writeKept } from './page-memory.mjs';
import { watch as watchApi } from './events';
import { dashboardApp } from './dashboard-app';
import { SETTINGS_ROUTE, DEV_PRODUCT, BLANK_CLUSTER } from './config/constants';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/**
 * A quiet tab looks once a minute: the chart repository's own object (small), so a version Rancher has just listed is
 * offered within the minute (criterion 2); its index only when Rancher has downloaded it again, and at most every 15
 * minutes otherwise (U39). dev-release every other look; every 10 s while an update is under way.
 */
const QUIET_MS = 60_000;
/** When this page loaded: "Running" is said only to the visit that went through the update. */
const VISIT_START = Date.now();
const BUSY_MS = 10_000;
let looks = 0;

/** What the page knows; every field a read, a press's own state, or the clock. */
export const updates = reactive<{
  started: boolean;
  role: '' | 'admin' | 'member';
  repo: { read: boolean; gone: boolean; checkedAt: string; error: string; name: string; failedAt?: string };
  index: Json[] | null;
  indexAt: number;
  /** The download of Rancher's the index was read after: a new one is read again at once. */
  indexFrom: string;
  rancher: string;
  pluginSpec: string;
  services: string;
  configMap: Json;
  recordUnreadable: boolean;
  live: Json;
  conversations: number | null;
  /** GET /system/agent-pods (multi-user phase 3, P3.12): every person's agent pod, for Go back's lines; null unread. */
  agentPods: Json[] | null;
  refused: string;
  refusedVersion: string;
  lastRan: string;
  me: string;
  busy: string;
  done: string;
  error: string;
  now: number;
}>({
  started:          false,
  role:             '',
  repo:             {
    read: false, gone: false, checkedAt: '', error: '', name: '',
  },
  index:            null,
  indexAt:          0,
  indexFrom:        '',
  rancher:          '',
  pluginSpec:       '',
  services:         '',
  configMap:        undefined,
  recordUnreadable: false,
  live:             null,
  conversations:    null,
  agentPods:        null,
  refused:          '',
  refusedVersion:   '',
  lastRan:          '',
  me:               '',
  busy:             '',
  done:             '',
  error:            '',
  now:              Date.now(),
});

/** Whether the owner's release runner is on here: its hand-off installs, and /live says where a release is. */
export function runnerOn(): boolean {
  return !!settingsSource.settings?.extensionRepo;
}

const hidden = () => typeof document !== 'undefined' && document.hidden;

/** The person's own key for this browser's memory of which version they last ran (What changed starts after it). */
async function lastRanKey(): Promise<string> {
  return `version.lastRan.${ await currentOwner().catch(() => '') || 'anyone' }`;
}

// ── Reads ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The chart repository Dev came from: its last download and its message, and its index. */
async function readRepo({ withIndex = false } = {}): Promise<void> {
  let name = '';

  try {
    name = await findChartRepo();
  } catch {
    name = '';
  }
  const repo = name ? await devFetch(`${ clusterBase('local') }/v1/catalog.cattle.io.clusterrepos/${ name }`, { timeoutMs: 10_000 }).catch((e: Json) => (Number(e?.status) === 404 ? null : undefined)) : null;

  if (repo === undefined) {
    return;
  }
  if (!repo) {
    updates.repo = {
      read: true, gone: true, checkedAt: '', error: '', name, failedAt: '',
    };
    updates.index = null;

    return;
  }
  const downloaded = (repo.status?.conditions || []).find((c: Json) => c.type === 'Downloaded');

  updates.repo = {
    read:      true,
    gone:      false,
    name,
    checkedAt: String(repo.status?.downloadTime || downloaded?.lastUpdateTime || ''),
    error:     downloaded && String(downloaded.status) === 'False' ? String(downloaded.message || downloaded.reason || 'it could not download the index').slice(0, 400) : '',
    failedAt:  downloaded && String(downloaded.status) === 'False' ? String(downloaded.lastUpdateTime || '') : '',
  };
  useChartRepo(name);
  const downloaded_ = String(repo.status?.downloadTime || downloaded?.lastUpdateTime || '');
  const fresh = downloaded_ && downloaded_ !== updates.indexFrom;

  if (withIndex || fresh || !updates.index || Date.now() - updates.indexAt > RELEASE_UPDATES_INDEX_MS) {
    const index = await devFetch(`${ clusterBase('local') }/v1/catalog.cattle.io.clusterrepos/${ name }?link=index`, { timeoutMs: 20_000 }).catch(() => null);

    if (index) {
      updates.index = releaseUpdatesFromIndex(index, RELEASE_INSTALL_CHART);
      updates.indexAt = Date.now();
      updates.indexFrom = downloaded_;
    }
  }
}

/** Whether this load already saw a 404 for the release record, so background ticks do not repeat 404s. */
let recordMissing = false;

/**
 * The release record, as the person, through release-install.ts's own reader (the one place the page reads it): the
 * install record, its tracking keys and the pin. A member Rancher refuses stops asking; a missing record is not
 * re-polled on background ticks until an update writes it or a forced check runs.
 */
async function readRecord(force = false): Promise<void> {
  if (updates.recordUnreadable || (!force && (recordMissing || releaseRecordRecentlyAbsent()))) {
    return;
  }
  try {
    updates.configMap = (await readReleaseRecord()).configMap;
    recordMissing = !updates.configMap;
  } catch (e) {
    const status = Number((e as Json)?.status) || 0;

    if (status === 403 || status === 401) {
      updates.recordUnreadable = true;
      updates.configMap = null;
    }
  }
}

/** The pin's keys as the record has them (release-pin.mjs's shape), or null with none. */
function pinFrom(data: Json): Json {
  const pin = String(data?.pin || '').trim();

  return pin ? { pin, reason: String(data?.reason || ''), at: String(data?.at || '') } : null;
}

/** Once a load: Rancher's version (U3) and the version Dev's services answer as (F9). */
async function readOnce(): Promise<void> {
  const version = await devFetch('/rancherversion', { timeoutMs: 8_000 }).catch(() => null);

  updates.rancher = String(version?.Version || '');
  const api = await devFetch(`${ DEV_API }/`, { timeoutMs: 8_000 }).catch(() => null);

  updates.services = String(api?.release || '');
}

/** What the UIPlugin object asks for: Rancher may report it while still serving the old page code (F13). */
async function readPluginSpec(): Promise<void> {
  const plugin = await devFetch(`${ clusterBase('local') }/v1/catalog.cattle.io.uiplugins/${ RELEASE_INSTALL_NAMESPACE }/${ RELEASE_INSTALL_CHART }`, { timeoutMs: 8_000 }).catch(() => null);

  updates.pluginSpec = String(plugin?.spec?.plugin?.version || '');
}

/** Running conversations on this whole Rancher, for the agent line (U17); null when dev-api cannot say. */
export async function countRunningConversations(): Promise<number | null> {
  const answer = await devFetch(`${ DEV_API }/conversations`, { timeoutMs: 8_000 }).catch(() => null);

  updates.conversations = Array.isArray(answer?.conversations) ? answer.conversations.filter((c: Json) => c?.alive).length : null;

  return updates.conversations;
}

/**
 * Every person's agent pod, for Go back's lines (go-back-agents.mjs): null when dev-api cannot say, as one from before
 * multi-user phase 3, which answers 404 and has only the one agent.
 */
export async function readAgentPods(): Promise<Json[] | null> {
  const answer = await devFetch(`${ DEV_API }/system/agent-pods`, { timeoutMs: 8_000 }).catch(() => null);

  updates.agentPods = Array.isArray(answer) ? answer : Array.isArray(answer?.pods) ? answer.pods : null;

  return updates.agentPods;
}

/** The facts release-updates.mjs draws from, as read now. */
function facts(): Json {
  const configMap = updates.configMap || null;
  const owner = runnerOn();
  const live = updates.live || null;
  const record = owner ? (live?.install || releaseInstallOf(configMap)) : releaseInstallOf(configMap);
  const track = releaseTrackOf(configMap);
  // The owner's runner says its pin on /live; elsewhere the record carries it.
  const pin = owner ? (live?.pin?.pin ? live.pin : null) : pinFrom(configMap?.data);

  if (owner && live) {
    // The owner's runner says where a release is on /live (A4): drawn in the same words, its checks as the rows.
    const checks = Object.fromEntries((live.checks || []).map((c: Json) => [c.name, c]));
    const row = (c: Json) => ({
      ok: !!c?.ok, said: String(c?.said || ''), reason: '', message: c?.ok ? '' : String(c?.said || ''), doneAt: '',
    });

    track.verify = {
      ...live,
      rows: live.checks?.length ? {
        devApi: row(checks['dev-api']), extApi: row(checks.labels), pageData: row(checks.aggregator), agent: row(checks.seed),
      } : undefined,
    };
  }

  // The record says an install finished before Rancher's plugin list is read again (every 30 s): believe the record.
  const listedInstall = releaseNotice.installed || '';
  const installed = record?.state === 'installed' && record.purpose === 'release' && releaseUpdatesLater(record.version, listedInstall)
    && Date.now() - (Date.parse(record.at) || 0) < 60_000 ? record.version : listedInstall;

  return {
    role:          updates.role === 'admin' ? 'admin' : 'member',
    owner,
    ours:          OUR_VERSION,
    installed,
    pluginSpec:    updates.pluginSpec,
    rancher:       updates.rancher,
    repo:          updates.repo,
    index:         updates.index,
    notes:         RELEASE_NOTES,
    boot:          RELEASE_AGENT_BOOT,
    announcements: ANNOUNCEMENTS,
    record,
    track,
    pin,
    services:      updates.services,
    conversations: updates.conversations,
    refused:       updates.refused,
    refusedVersion: updates.refusedVersion,
    tab:           RELEASE_INSTALL_TAB,
    me:            updates.me,
    visitStart:    VISIT_START,
    lastRan:       updates.lastRan,
    phase:         installState.phase,
    // Multi-user P2.13 part 3: the steps Finish applies, whose they are, and whether its face still asks to be pressed.
    migrations:    finishRun.migrations,
    adopted:       finishRun.adopted,
    meRecord:      meNow.record,
    finishSeen:    finishRun.seen,
    stampedOnly:   stampedOnlySources(),
    origin:        typeof window !== 'undefined' ? window.location.origin : '',
    now:           updates.now,
  };
}

/** The view now, or a preview's (`?update=<id>`). */
export function updatesView(preview = ''): Json {
  const base = facts();
  const shown = preview ? releaseUpdatesPreviewFacts(preview, { ...base, now: updates.now }) : null;

  return releaseUpdatesView(shown || base);
}

/** The view Go back is offered from while Finish waits (the card, its Failed sheet): only versions that run without it. */
export function updatesViewBeforeFinish(preview = ''): Json {
  const base = facts();

  return releaseUpdatesBackWithoutFinish(updatesView(preview), preview ? releaseUpdatesPreviewFacts(preview, { ...base, now: updates.now })?.index : base.index);
}

/**
 * An update made on Rancher's Extensions page (U5, criterion 8) writes no record, and the checks start from one: the
 * first administrator's page of the new version writes it as a press would have, `installed` and from the version this
 * Rancher last verified, once a load. Dev then checks it and rolls it back the same way. A fresh install, with nothing
 * run before it, has nothing to compare and is left alone.
 */
let adopted = false;

async function adoptOutsideUpdate(): Promise<void> {
  if (adopted || runnerOn() || updates.role !== 'admin' || updates.configMap === undefined) {
    return;
  }
  const installed = releaseNotice.installed || '';
  const record = releaseInstallOf(updates.configMap);
  const track = releaseTrackOf(updates.configMap);
  const before = record?.version || track.good;

  if (!installed || installed !== OUR_VERSION || !before || before === OUR_VERSION || !releaseUpdatesLater(OUR_VERSION, before)
    || track.verify?.version === OUR_VERSION || record?.state === 'installing') {
    return;
  }
  adopted = true;
  const at = new Date().toISOString();
  const listed = (updates.index || []).length ? listedNow(OUR_VERSION) : [];

  let cleared = false;

  await rewrite((data) => {
    // An update made on Rancher's page while updates were paused ends the pause, as Dev's own Update does
    // (release-install.mjs, releaseInstallData): a pin to an earlier version would keep this version's installers from
    // writing, and it could never pass its checks (P5's re-grade: 0.3.974 installed on Rancher's page after a rollback).
    const pin = String(data.pin || '').trim();

    cleared = !!pin && releaseUpdatesLater(OUR_VERSION, pin);

    return {
      ...data,
      install: JSON.stringify({
        version: OUR_VERSION, purpose: 'release', state: 'installed', by: RELEASE_INSTALL_TAB, from: track.good || before, startedAt: at, at, attempt: 0, loadedAt: '', loadedBy: '', why: 'installed from Rancher\'s Extensions page', took: '',
      }),
      ...((updates.index || []).length ? { listed: JSON.stringify(listed) } : {}),
      ...(cleared ? {
        pin: '', reason: `cleared: ${ OUR_VERSION } was installed from Rancher's Extensions page after the pin to ${ pin }`, at, hold: '', holdBy: '',
      } : {}),
    };
  });
  await readRecord(true);
  // This load's installers read the pin before it was cleared and wrote nothing: they run again, now with no pin.
  if (cleared && pinnedInstalls().length) {
    forgetReleasePin();
    await retryClusterInstall().catch(() => undefined);
  }
}

/**
 * The versions a press writes into dev-release's `listed`, which is all the automatic rollback may go back to: once
 * this Rancher runs, or is about to run, R1 or later, none older than R1 (release-floor.mjs), as Go back offers.
 */
function listedNow(target = ''): string[] {
  const history = releaseTrackOf(updates.configMap).history || [];
  const ran = [target, OUR_VERSION, releaseNotice.installed || '', ...history.flatMap((h: Json) => [h.version, h.from])];

  return releasePhase1Keep(releaseUpdatesListed((updates.index || []).map((e: Json) => e.version)), releasePhase1Floor(ran));
}

/** Above zero when `a` is the later version. */
function releaseUpdatesLater(a: string, b: string): boolean {
  const x = String(a).split('.').map(Number);
  const y = String(b).split('.').map(Number);

  for (let i = 0; i < 3; i++) {
    if ((x[i] || 0) !== (y[i] || 0)) {
      return (x[i] || 0) > (y[i] || 0);
    }
  }

  return false;
}

// ── The clock ─────────────────────────────────────────────────────────────────────────────────────────────

let timer: ReturnType<typeof setTimeout> | null = null;

/** Whether an update is under way: the record or its checks are moving, or the services roll. */
function busyNow(): boolean {
  const configMap = updates.configMap;

  return installState.phase === 'upgrading' || !!updates.busy || (!!configMap && releaseTrackActive(configMap)) || releaseInstallOf(configMap)?.state === 'installing';
}

async function tick(): Promise<void> {
  updates.now = Date.now();
  if (hidden()) {
    return;
  }
  const busy = busyNow();

  looks++;
  if (updates.role === 'admin') {
    if (!runnerOn() && (busy || looks % 2 === 0)) {
      await readRecord();
      // Carry on what a press or the checks asked for: a claim whose page closed, the install back of a rollback, and
      // the first page of a new version saying it loaded (release-install.ts's own road and rules).
      const configMap = updates.configMap;
      const track = releaseTrackOf(configMap);
      const record = releaseInstallOf(configMap);

      if (track.verify && record) {
        releaseCarryOn({ ...track.verify, install: record });
      }
      await adoptOutsideUpdate().catch(() => undefined);
      // Whether Rancher serves the version it installed (F13): asked only in the minutes after an install.
      if (record?.state === 'installed' && record.purpose === 'release' && Date.now() - (Date.parse(record.at) || 0) < 10 * 60_000) {
        await readPluginSpec();
      }
    }
    await readRepo();
    await readMigrations();
  } else if (updates.role === 'member' && installState.devApiReachable && (busy || looks % 2 === 0)) {
    // A member Dev answers (one Dev lets in) reads the record as Rancher allows; one Dev is closed to reads nothing.
    await readRecord();
    // And the chart repository, which Rancher lets every user read: Settings tells a member a newer version exists and
    // when Rancher last checked, as it tells an administrator (criterion 3), with the index at the same 15-minute pace.
    await readRepo();
  }
}

function schedule(): void {
  if (timer !== null) {
    clearTimeout(timer);
  }
  timer = setTimeout(() => {
    timer = null;
    tick().catch(() => undefined).finally(schedule);
  }, busyNow() ? BUSY_MS : QUIET_MS);
}

/** Start reading, once per page. */
export function watchUpdates(): void {
  if (updates.started) {
    return;
  }
  updates.started = true;
  watchReleaseNotice();
  startDevSettings();
  lastRanKey().then((key) => {
    const kept = readKept(key) || '';

    updates.lastRan = kept || OUR_VERSION;
    if (!kept) {
      writeKept(key, OUR_VERSION);
    }
  }).catch(() => undefined);
  whenAdminKnown().then(async(admin) => {
    await new Promise<void>((resolve) => {
      whenSetupReleased(resolve);
    });
    // Whether the owner's runner is on is the cluster's settings' word: read before anything acts on it.
    for (let i = 0; i < 50 && !settingsSource.read; i++) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    updates.role = admin ? 'admin' : 'member';
    if (admin) {
      myName().then((name) => {
        updates.me = name;
      }).catch(() => undefined);
      // The owner's cluster reads dev-release as it always did (api.ts, once a load); /live says the rest, its pin too.
      await Promise.all([readRepo({ withIndex: true }), runnerOn() ? Promise.resolve() : readRecord(), readOnce()]).catch(() => undefined);
      // A first page of this version after an update: What changed starts at the version it replaced.
      const record = releaseInstallOf(updates.configMap);

      if (record?.version === OUR_VERSION && record.from && updates.lastRan === OUR_VERSION && record.state === 'installed' && !record.loadedAt) {
        updates.lastRan = record.from;
        writeKept(await lastRanKey(), record.from);
      }
      // An update made on Rancher's own page is taken up on this first look, not a minute later.
      await adoptOutsideUpdate().catch(() => undefined);
      // Whether a step of the update is left to finish (P2.13 part 3), on the first look as after.
      await Promise.all([readMigrations(), readMe()]).catch(() => undefined);
      if (runnerOn()) {
        watchApi('/live', (value: Json) => {
          updates.live = value?.release || null;
        }, { every: 2 * 60_000 });
      }
      tick().catch(() => undefined);
    } else if (installState.devApiReachable) {
      await Promise.all([readRecord(), readRepo({ withIndex: true })]).catch(() => undefined);
    }
    schedule();
  }).catch(() => undefined);
  try {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        tick().catch(() => undefined);
      }
    });
  } catch {
    // No document: nothing to follow.
  }
  subscribeNow(1000, (t) => {
    updates.now = t;
  });
}

/** The person has seen what changed up to this version: the "is installed" item is gone for good (U37). */
export async function markRan(): Promise<void> {
  updates.lastRan = OUR_VERSION;
  writeKept(await lastRanKey(), OUR_VERSION);
}

// ── Presses ───────────────────────────────────────────────────────────────────────────────────────────────

/** The person's name as Rancher has it, for "Leila paused them". */
async function myName(): Promise<string> {
  const me = await devFetch('/v3/users?me=true', { timeoutMs: 8_000 }).catch(() => null);

  return String(me?.data?.[0]?.name || me?.data?.[0]?.username || '').slice(0, 60);
}

/** A press: busy while it runs, its failure said on the section. */
async function pressing(id: string, work: () => Promise<void>): Promise<void> {
  if (updates.busy) {
    return;
  }
  updates.busy = id;
  updates.error = '';
  // The claim and each step the press writes are read back while it runs, so this page draws "Installing…" as
  // every other administrator's page does.
  const following = setInterval(() => {
    readRecord(true).catch(() => undefined);
  }, 3000);

  try {
    await work();
  } catch (e) {
    updates.error = String((e as Json)?.message || e).slice(0, 300);
  } finally {
    clearInterval(following);
    updates.busy = '';
    await readRecord(true).catch(() => undefined);
    schedule();
  }
}

/** Update to `version`: one claim, one catalog call, as the person (U5, U6). */
export function pressUpdate(version: string): Promise<void> {
  return pressing('update', async() => {
    updates.refused = '';
    await readRepo().catch(() => undefined);
    const listed = listedNow(version);
    // What the version's chart says it needs finished first (P2.13, P2.15) is release-install's to read and hold on
    // (releaseHeld), as for every install.
    const out = await installByPress({ version, purpose: 'release' }, { listed: JSON.stringify(listed) });

    if (out.refused) {
      updates.refused = out.refused;
      updates.refusedVersion = version;
    }
  });
}

/** Ask Rancher to read the chart repository again (the one forced refresh, U2), then read its index. */
export function checkForUpdates(): Promise<void> {
  return pressing('check', async() => {
    await readRepo();
    const name = updates.repo.name;

    if (!name || updates.repo.gone) {
      return;
    }
    const before = updates.repo.checkedAt;

    useChartRepo(name);
    await refreshChartRepo();
    for (let i = 0; i < 15; i++) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      await readRepo();
      if (updates.repo.checkedAt !== before || updates.repo.error) {
        break;
      }
    }
    await readRepo({ withIndex: true });
    updates.done = 'check';
    setTimeout(() => {
      updates.done = '';
    }, 2000);
  });
}

/** Go back to `version` by choice (U29, U30): the hold and the install back, in one claim. */
export function pressGoBack(version: string): Promise<void> {
  return pressing('go-back', async() => {
    const listed = listedNow(version);
    const name = await myName();

    await installByPress({ version, purpose: 'rollback' }, {
      listed: JSON.stringify(listed), pin: version, reason: `${ name || 'An administrator' } went back from ${ releaseNotice.installed || OUR_VERSION }`, at: new Date().toISOString(), hold: 'choice', holdBy: name,
    });
  });
}

/** Write dev-release's data as read now, once more on a conflict. */
async function rewrite(change: (data: Record<string, string>) => Record<string, string>): Promise<void> {
  for (let i = 0; i < 3; i++) {
    const now = await readReleaseRecord();

    if (await writeReleaseRecord(now.configMap, change({ ...(now.configMap?.data || {}) }))) {
      return;
    }
  }
  throw new Error('Another page changed Workbench\'s version record at the same moment. Press it again.');
}

/** Resume updates (U14, U31): the hold ends, and a version the checks rolled back is an ordinary offer again (U26). */
export function pressResume(): Promise<void> {
  return pressing('resume', async() => {
    const name = await myName();

    await rewrite((data) => {
      const track = releaseTrackOf({ data });
      let history = track.history;

      for (const version of releaseUpdatesFailed(history)) {
        history = releaseTrackHistoryAdd(history, {
          version, outcome: 'resumed', at: new Date().toISOString(), from: '', why: '', by: name,
        });
      }

      return {
        ...data, pin: '', reason: `${ name || 'An administrator' } resumed updates`, at: new Date().toISOString(), hold: '', holdBy: '', [RELEASE_TRACK_HISTORY]: JSON.stringify(history),
      };
    });
    updates.done = 'resume';
    setTimeout(() => {
      updates.done = '';
    }, 2000);
  });
}

/**
 * F9's "Finish going back to <version>": the pages already run it, so only the hold is written; the reload that
 * follows runs this version's own installers, which put the services back under the hold (api.ts pinnedHere).
 */
export function pressFinishBack(version: string): Promise<void> {
  return pressing('finish-back', async() => {
    const name = await myName();

    await rewrite((data) => ({
      ...data, pin: version, reason: `${ name || 'An administrator' } went back to ${ version } from Rancher's Extensions page`, at: new Date().toISOString(), hold: 'choice', holdBy: name,
    }));
    window.location.reload();
  });
}

/** F6's Try again: the install back to `version`, under the hold the checks wrote. */
export function pressRetryBack(version: string): Promise<void> {
  return pressing('retry-back', async() => {
    await installByPress({ version, purpose: 'rollback' });
  });
}

/** F13's Go back: install the version this page runs again, so Rancher's record and its pages agree; nothing is held. */
export function pressBundleBack(version: string): Promise<void> {
  return pressing('bundle-back', async() => {
    await installByPress({ version, purpose: 'rollback' });
  });
}

/** F7 and F8's Check again: the checks start over, with ten more minutes from now. */
export function pressRecheck(): Promise<void> {
  return pressing('recheck', async() => {
    await rewrite((data) => {
      const track = releaseTrackOf({ data });
      const record = releaseInstallOf({ data });

      if (!track.verify || !record) {
        return data;
      }
      const at = new Date().toISOString();

      return {
        ...data,
        install: JSON.stringify({ ...record, loadedAt: at, loadedBy: RELEASE_INSTALL_TAB }),
        verify:  JSON.stringify({
          ...track.verify, state: track.verify.rollback ? 'rolling-back' : 'verifying', deadline: '', finishedAt: '', checkedAt: '',
        }),
      };
    });
  });
}

/** What a Copy a note press copies (the design's section 4). */
export function noteFor(kind: string, view: Json): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const installed = view?.installed || OUR_VERSION;

  return releaseUpdatesNote(kind, {
    origin, version: kind === 'available' ? view?.target : installed, from: view?.backTo || installed, message: updates.refused,
  });
}

/** Copy the details of a failure (F4, F6, F7, F8, F13): the sentence, the quote, both versions and the time; nothing else. */
export function detailsFor(view: Json): string {
  const p = view?.problem || {};

  return [p.text, p.quote, p.fix, `Installed: ${ view?.installed || '' }. This page: ${ view?.ours || '' }.`, `At ${ new Date().toISOString() }.`].filter(Boolean).join('\n');
}

/** Copy text to the clipboard; a browser that will not is said. */
export async function copyText(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
}

/** Rancher's own pages the failures name (U21: only as a fallback). */
export const RANCHER_PAGES = {
  extensions:   '/dashboard/c/local/uiplugins',
  repositories: '/dashboard/c/local/apps/catalog.cattle.io.clusterrepo',
  object:       (row: Json) => `/dashboard/c/local/explorer/apps.deployment/${ row?.namespace || 'dev-system' }/${ String(row?.object || '').replace(/^deployment\//, '') }`,
};

// ── One action road, for Settings → Dev version and the inbox item ──────────────────────────────────────────

/** The sheet open over the page, wherever it was asked for: What changed, Go back, or the stop-conversations one. */
export const versionSheet = reactive<{ open: '' | 'changed' | 'go-back' | 'stop'; props: Json; historyOpen: boolean }>({
  open: '', props: {}, historyOpen: false,
});

function router(): Json {
  return dashboardApp()?.config?.globalProperties?.$router;
}

/** Settings → Dev version, scrolled into view (the target of every inbox action that does not act in place). */
export async function openDevVersion(hash = '#dev-version'): Promise<void> {
  const r = router();

  if (!r) {
    window.location.hash = hash;

    return;
  }
  await r.push({ name: SETTINGS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER }, hash }).catch(() => undefined);
}

/** Whether putting the services back on the pages' version (F9) restarts the agent: the two versions' boot hashes. */
function finishRestarts(view: Json): boolean | null {
  const bootOf = (v: string) => (updates.index || []).find((e: Json) => e.version === v)?.boot || '';
  const a = bootOf(view?.problem?.version || view?.installed);
  const b = bootOf(updates.services);

  return a && b ? a !== b : null;
}

/** The versions Go back can offer, with when each ran here and whether going back restarts the agent. */
export function goBackChoices(view: Json): Json[] {
  const history = releaseTrackOf(updates.configMap).history;
  const bootOf = (v: string) => (updates.index || []).find((e: Json) => e.version === v)?.boot || '';
  const here = bootOf(view?.installed);

  return (view?.ranHere || []).map((version: string) => {
    const ran = history.filter((h: Json) => h.version === version || h.from === version).map((h: Json) => h.at).sort();
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const day = (iso: string) => {
      const d = new Date(iso);

      return Number.isNaN(d.getTime()) ? '' : `${ months[d.getUTCMonth()] } ${ d.getUTCDate() }`;
    };

    return {
      version,
      ran:      ran.length ? `ran here ${ day(ran[0]) }${ ran.length > 1 && day(ran[ran.length - 1]) !== day(ran[0]) ? ` to ${ day(ran[ran.length - 1]) }` : '' }` : '',
      restarts: here && bootOf(version) ? here !== bootOf(version) : null,
    };
  });
}

/**
 * What a face or a caret row does, by id, wherever it was pressed. Answers a word for the control to show for two
 * seconds ('Copied', 'Resumed'), or ''.
 */
export async function runVersionAction(id: string, view: Json, row: Json = {}): Promise<string> {
  const version = String(row?.version || view?.face?.version || view?.target || '');

  switch (id) {
  case 'update':
  case 'try-again': {
    const to = String(row?.version || (id === 'try-again' ? '' : view?.target) || view?.problem?.version || version);
    const restarts = view?.restarts;

    if (restarts !== false) {
      const count = await countRunningConversations();

      if (count === null || count > 0) {
        versionSheet.open = 'stop';
        versionSheet.props = { version: to, count };

        return '';
      }
    }
    await pressUpdate(to);

    return '';
  }
  case 'update-confirmed':
    versionSheet.open = '';
    await pressUpdate(version);

    return '';
  // Multi-user P2.13 part 3: Finish the update, and its Undo after (R1), in the Finish sheet over the page.
  case 'finish':
  case 'finish-undo':
    versionSheet.open = '';
    openFinish({ form: view?.form || 'needed', undo: id === 'finish-undo', backTo: view?.backTo || '' });

    return '';
  case 'check':
    await checkForUpdates();

    return '';
  case 'not-now':
  case 'dismiss': {
    const { dismissInboxItem } = await import('./inbox');

    if (view?.inbox) {
      dismissInboxItem(view.inbox);
      if (String(view.inbox.fp || '').startsWith('installed:')) {
        await markRan();
      }
    }

    return '';
  }
  case 'changed': {
    const before = ['available', 'member-available'].includes(view?.state);
    const from = before ? view.installed : (view?.inbox?.from || updates.lastRan || view?.installed);
    const to = before ? view.target : view?.installed;
    const { releaseUpdatesBetween } = await import('./release-updates.mjs');

    versionSheet.open = 'changed';
    versionSheet.props = {
      form: before ? (view.role === 'admin' ? 'before' : 'member') : 'after', from, to, releases: releaseUpdatesBetween(from, to, { notes: RELEASE_NOTES, index: updates.index || [], announcements: ANNOUNCEMENTS } as Json), view,
    };

    return '';
  }
  case 'history':
    versionSheet.open = '';
    versionSheet.historyOpen = true;
    await openDevVersion('#dev-version-history');

    return '';
  case 'go-back':
  case 'finish-back':
  case 'bundle-back-sheet':
    countRunningConversations().catch(() => undefined);
    readAgentPods().catch(() => undefined);
    versionSheet.open = 'go-back';
    versionSheet.props = {
      installed:    view?.installed,
      choices:      id === 'finish-back' ? [{ version: view?.problem?.version || view?.installed, ran: '', restarts: finishRestarts(view) }] : goBackChoices(view).filter((c: Json) => !row?.version || c.version === row.version).concat(goBackChoices(view).filter((c: Json) => row?.version && c.version !== row.version)),
      servicesOnly: id === 'finish-back',
      dropped:      view?.dropped || '',
      // Finishing a go-back puts the services on the pages' own version: nothing was held back from that choice.
      floored:      id === 'finish-back' ? '' : view?.floored || '',
    };

    return '';
  case 'go-back-confirmed':
    versionSheet.open = '';
    if (row?.servicesOnly) {
      await pressFinishBack(version);
    } else {
      await pressGoBack(version);
    }

    return '';
  case 'resume':
    await pressResume();

    return 'Resumed';
  case 'reload':
    // Back where it was: on Settings, at Dev version (its hash scrolls there on load).
    if (document.getElementById('dev-version') && window.location.hash !== '#dev-version') {
      window.history.replaceState(window.history.state, '', `${ window.location.pathname }${ window.location.search }#dev-version`);
    }
    window.location.reload();

    return '';
  case 'show-progress':
    await openDevVersion();

    return '';
  case 'retry-back':
    await pressRetryBack(String(view?.problem?.version || version));

    return '';
  case 'recheck':
    await pressRecheck();

    return '';
  case 'bundle-back':
    await pressBundleBack(String(view?.problem?.version || view?.ours || version));

    return '';
  case 'copy-available':
  case 'copy-member-first':
  case 'copy-going-back':
  case 'copy-refused':
    await copyText(noteFor(id.slice(5), view));

    return 'Copied';
  case 'copy-details':
    await copyText(detailsFor(view));

    return 'Copied';
  case 'open-extensions':
    window.open(RANCHER_PAGES.extensions, '_blank', 'noopener');

    return '';
  case 'open-repositories':
    window.open(RANCHER_PAGES.repositories, '_blank', 'noopener');

    return '';
  case 'open-object':
    window.open(RANCHER_PAGES.object(row?.object || {}), '_blank', 'noopener');

    return '';
  case 'done':
  case 'stay':
    versionSheet.open = '';

    return '';
  default:
    return '';
  }
}
