/**
 * The install hand-off in the page (agents/docs/live-dev/plan.md §8, "Install, as the current user", and "Phase 5c, as
 * built"): install-local.sh's loop, ported, run by an open admin tab as the person (decisions 5 and 9). dev-api's
 * release runner publishes; this installs; dev-api never makes a catalog call and gains no catalog rights.
 *
 * live-feed.ts hands every `/live` push an admin's stable tab hears to releaseHandOff. When the runner's release is
 * `ready` (published, and dev-extension-repo lists it), or the runner has pinned a rollback (`rolling-back`):
 *   1. read ConfigMap `dev-system/dev-release` and take its `install` claim with the resourceVersion it read, so of two
 *      open admin tabs exactly one upgrades: the other is told 409 and writes nothing more (release-install.mjs has
 *      the rules);
 *   2. patch the `dev-extension` ClusterRepo's `spec.forceUpdate`, wait eight seconds, and POST
 *      `/v1/catalog.cattle.io.clusterrepos/dev-extension?action=upgrade` with install-local.sh's body;
 *   3. read `uiplugin/dev-extension` every ten seconds for five minutes until it reports the version, six attempts in
 *      all, keeping the claim fresh as it goes; then record `installed` (or `failed`), and say "<v> installed: reload".
 * No admin tab open: the release waits ("needs an admin page"), and the next admin page load finishes it. A claim
 * whose tab closed mid-install is taken over once it has been quiet for three minutes.
 *
 * And two small things around it: the first page of the installed release says so (`loadedAt`, when its installers
 * have run, which starts the runner's ten minutes of checks), and every admin tab is told what happened, once.
 *
 * Page code that Chrome runs: every browser function is called on its own object or bare, never kept as a property of
 * something else.
 */
import { CHANNEL } from './channel';
import { clusterBase, devFetch, OUR_VERSION, DEV_API } from './api';
import { finishUpdateHeld, finishUpdateNeedsOf } from './finish-update.mjs';
import { goBackAgentsStopList } from './go-back-agents.mjs';
import { log } from './dev-log.mjs';
import { setReleaseInstallProbe } from './page-calls';
import {
  RELEASE_PIN_NAMESPACE, RELEASE_PIN_NAME, noteReleaseRecordAbsent, releaseRecordRecentlyAbsent,
} from './release-pin.mjs';

export { releaseRecordRecentlyAbsent };
import {
  RELEASE_INSTALL_REPO, RELEASE_INSTALL_CHART, RELEASE_INSTALL_NAMESPACE, RELEASE_INSTALL_ATTEMPTS, RELEASE_INSTALL_REFRESH_WAIT_MS,
  RELEASE_INSTALL_POLL_MS, RELEASE_INSTALL_POLLS, RELEASE_INSTALL_PAUSE_MS, RELEASE_INSTALL_BEAT_MS, RELEASE_INSTALL_STALE_MS,
  releaseInstallCompare, releaseInstallUpgradeBody, releaseInstallOf, releaseInstallWanted, releaseInstallDecide, releaseInstallClaim,
  releaseInstallData, releaseInstallLoadDue, releaseInstallNews, releaseInstallRerunDue,
} from './release-install.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** Where the record is, and what is installed: on `local`, as the person, through Steve. */
const RECORD = `${ clusterBase('local') }/v1/configmaps/${ RELEASE_PIN_NAMESPACE }/${ RELEASE_PIN_NAME }`;
const REPO = `${ clusterBase('local') }/v1/catalog.cattle.io.clusterrepos/${ RELEASE_INSTALL_REPO }`;
const PLUGIN = `${ clusterBase('local') }/v1/catalog.cattle.io.uiplugins/${ RELEASE_INSTALL_NAMESPACE }/${ RELEASE_INSTALL_CHART }`;
/** The catalog's action on Rancher's own Steve, where install-local.sh and the shell's Extensions page ask for it. */
const UPGRADE = `/v1/catalog.cattle.io.clusterrepos/${ RELEASE_INSTALL_REPO }?action=upgrade`;

/**
 * The ClusterRepo this release came from when it is not named `dev-extension` (P2's R3): a person who added the chart
 * repository from Rancher's UI may have called it anything. Asked only after the usual name answered 404, so a cluster
 * whose repository has that name makes exactly the calls it always did.
 */
async function installedRepo(): Promise<string> {
  const { findChartRepo } = await import('./release-repo');

  return findChartRepo().catch(() => RELEASE_INSTALL_REPO);
}

const repoPath = (path: string, repo: string) => path.replace(`/catalog.cattle.io.clusterrepos/${ RELEASE_INSTALL_REPO }`, `/catalog.cattle.io.clusterrepos/${ repo }`);

/**
 * On a Rancher with no release runner (onboarding P5) the repository is read first and asked for by its name, so a
 * press makes exactly one catalog call (criterion 5); the owner's cluster keeps install-local.sh's calls as they were.
 */
let knownRepo = '';

export function useChartRepo(name: string): void {
  knownRepo = name || '';
}

/** This page load, as the record names whoever holds a claim: its release, and something no other load shares. */
export const RELEASE_INSTALL_TAB = `${ OUR_VERSION }/${ Date.now().toString(36) }-${ Math.random().toString(36).slice(2, 8) }`;

/** What this tab has done, for `window.__devCalls.install()`: the steps, newest last, and what it told the person. */
const steps: Json[] = [];
const told: Json[] = [];
const toldKeys = new Set<string>();
/** One hand-off at a time in a tab; what it is for, and the last /live release it was handed. */
let running: Promise<void> | null = null;
let runningFor = '';
let lastRelease: Json = null;
/** A claim this tab lost or found held: not looked at again before it could have gone stale. */
const quietUntil = new Map<string, number>();
/** What this tab finished with (installed, lost for good, failed): not asked again this page load. */
const settled = new Set<string>();
let looking: ReturnType<typeof setTimeout> | null = null;
const loadsSaid = new Set<string>();

function step(what: string, detail = ''): void {
  steps.push({ at: new Date().toISOString(), what, detail: String(detail).slice(0, 300) });
  if (steps.length > 60) {
    steps.shift();
  }
  log.record({
    source: 'release install', key: what, ms: 0, outcome: 'step', detail: String(detail).slice(0, 300),
  });
}

setReleaseInstallProbe(() => ({
  tab: RELEASE_INSTALL_TAB, release: OUR_VERSION, running: runningFor, steps: steps.slice(), told: told.slice(),
}));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The record as it is now: the ConfigMap (null when there is none) and the `install` record in it. */
export async function readReleaseRecord(): Promise<{ configMap: Json; record: Json; pin: string; reason: string; at: string }> {
  const configMap = await devFetch(RECORD).catch((e: Json) => {
    if (Number(e?.status) === 404) {
      return null;
    }
    throw e;
  });

  noteReleaseRecordAbsent(!configMap);
  const data = configMap?.data || {};

  return {
    configMap, record: releaseInstallOf(configMap), pin: String(data.pin || '').trim(), reason: String(data.reason || ''), at: String(data.at || ''),
  };
}

/**
 * Write dev-release's data with the resourceVersion `configMap` was read at, or create it when there was none: true when
 * it was taken, false when somebody wrote it in between (409), which is how a second tab loses. Install in step C4's
 * table: a live build never writes it.
 */
export async function writeReleaseRecord(configMap: Json, data: Record<string, string>): Promise<boolean> {
  if (CHANNEL === 'live') {
    return false;
  }
  try {
    if (configMap) {
      await devFetch(RECORD, { method: 'PUT', body: JSON.stringify({ ...configMap, data }) });
    } else {
      await devFetch(`${ clusterBase('local') }/v1/configmaps`, {
        method: 'POST',
        body:   JSON.stringify({
          apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: RELEASE_PIN_NAMESPACE, name: RELEASE_PIN_NAME }, data,
        }),
      });
    }

    noteReleaseRecordAbsent(false);

    return true;
  } catch (e) {
    if (Number((e as Json)?.status) === 409) {
      return false;
    }
    throw e;
  }
}

/**
 * install-local.sh's refresh: the ClusterRepo told to read its index again, so the upgrade can find the version. Also
 * P5's Check for updates, the one forced refresh a person presses for (U2).
 */
export async function refreshChartRepo(): Promise<void> {
  if (CHANNEL === 'live') {
    return;
  }
  const patch = (path: string) => devFetch(path, {
    method:  'PATCH',
    headers: { 'Content-Type': 'application/merge-patch+json' },
    body:    JSON.stringify({ spec: { forceUpdate: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') } }),
  });

  if (knownRepo) {
    await patch(repoPath(REPO, knownRepo));

    return;
  }
  await patch(REPO).catch(async(e: Json) => {
    if (Number(e?.status) !== 404) {
      throw e;
    }
    await patch(repoPath(REPO, await installedRepo()));
  });
}

/** install-local.sh's upgrade, with its body: the HTTP status, or the error's. */
async function askUpgrade(version: string): Promise<{ status: number; said: string }> {
  if (CHANNEL === 'live') {
    return { status: 0, said: 'a live build installs nothing' };
  }
  try {
    if (knownRepo) {
      await devFetch(repoPath(UPGRADE, knownRepo), { method: 'POST', body: releaseInstallUpgradeBody(version, knownRepo), timeoutMs: 60_000 });

      return { status: 201, said: '' };
    }
    await devFetch(UPGRADE, { method: 'POST', body: releaseInstallUpgradeBody(version), timeoutMs: 60_000 }).catch(async(e: Json) => {
      if (Number(e?.status) !== 404) {
        throw e;
      }
      const repo = await installedRepo();

      await devFetch(repoPath(UPGRADE, repo), { method: 'POST', body: releaseInstallUpgradeBody(version, repo), timeoutMs: 60_000 });
    });

    return { status: 201, said: '' };
  } catch (e) {
    return { status: Number((e as Json)?.status) || 0, said: String((e as Json)?.message || e).slice(0, 300) };
  }
}

/** The version `uiplugin/dev-extension` reports, or '' when it cannot be read. */
async function pluginVersion(): Promise<string> {
  const plugin = await devFetch(PLUGIN).catch(() => null);

  return String(plugin?.spec?.plugin?.version || '');
}

/**
 * The claim's next word, written only while it is still this tab's: a 409 is read again, and the claim goes on only
 * if the record still names this tab (somebody wrote the pin beside it, say). Answers whether it is still ours.
 */
async function keepClaim(change: Json): Promise<boolean> {
  for (let i = 0; i < 3; i++) {
    const now = await readReleaseRecord();

    if (!now.record || now.record.by !== RELEASE_INSTALL_TAB || now.record.version !== change.version || now.record.purpose !== change.purpose) {
      step('claim lost', now.record ? `${ now.record.by } holds ${ now.record.purpose } ${ now.record.version }` : 'the record is gone');

      return false;
    }
    const record = { ...now.record, ...change, at: new Date().toISOString() };

    if (await writeReleaseRecord(now.configMap, releaseInstallData(now.configMap?.data, record))) {
      noteReleaseRecordAbsent(false);

    return true;
    }
  }

  return false;
}

/** Who hears the hand-off's news: the inbox (inbox.ts), which lists it. No growl since the notifications work. */
const newsListeners = new Set<(news: Json) => void>();

/** Hear each piece of news once, as it happens; answers the stop. */
export function onReleaseNews(listener: (news: Json) => void): () => void {
  newsListeners.add(listener);
  for (const news of told) {
    listener(news);
  }

  return () => {
    newsListeners.delete(listener);
  };
}

/** Say something to the person in this tab, once per key: the inbox, and the probe. */
function tell(news: Json): void {
  if (!news || toldKeys.has(news.key)) {
    return;
  }
  toldKeys.add(news.key);
  const said = { at: new Date().toISOString(), ...news };

  told.push(said);
  for (const listener of [...newsListeners]) {
    try {
      listener(said);
    } catch {
      // A listener's own failure is its business.
    }
  }
}

/**
 * Going back (multi-user P3.12): every pod phase 3 started that the version gone back to does not know is scaled to 0 by
 * its Deployment's name first, from GET /system/agent-pods, since nothing there would place or stop it after. Nothing is
 * deleted; their Deployments and everything of theirs stay for the next update. Answers what was stopped; one that
 * cannot be is said in the log, and the install goes on.
 */
async function stopAgentsBefore(target: string): Promise<string[]> {
  if (CHANNEL === 'live') {
    return [];
  }
  const pods = await devFetch(`${ DEV_API }/system/agent-pods`, { timeoutMs: 15_000 }).catch(() => null);
  const stopped: string[] = [];

  for (const { namespace, name } of goBackAgentsStopList(Array.isArray(pods) ? pods : pods?.pods, target)) {
    try {
      await devFetch(`${ clusterBase('local') }/apis/apps/v1/namespaces/${ namespace }/deployments/${ name }/scale`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/merge-patch+json' }, body: JSON.stringify({ spec: { replicas: 0 } }),
      });
      stopped.push(`${ namespace }/${ name }`);
    } catch (e) {
      step('agent not stopped', `${ namespace }/${ name }: ${ String((e as Json)?.message || e).slice(0, 200) }`);
    }
  }
  if (stopped.length) {
    step('agents stopped', stopped.join(', '));
  }

  return stopped;
}

/**
 * The loop, once this tab holds the claim: install-local.sh's, step for step. Answers the record's last word.
 */
async function installAs(wanted: Json): Promise<Json> {
  if (wanted.purpose === 'rollback') {
    await stopAgentsBefore(String(wanted.version));
  }
  // A release (not a rollback) the UIPlugin already runs, or is past: nothing to upgrade, and the record says so.
  if (wanted.purpose === 'release') {
    const running = await pluginVersion();

    if (running && releaseInstallCompare(running, wanted.version) >= 0) {
      const same = running === wanted.version;

      step(same ? 'already installed' : 'skipped', `the UIPlugin runs ${ running }`);

      return { state: same ? 'installed' : 'skipped', why: same ? `the UIPlugin already ran ${ running }` : `the UIPlugin runs ${ running }, later than ${ wanted.version }` };
    }
  }
  for (let attempt = 1; attempt <= RELEASE_INSTALL_ATTEMPTS; attempt++) {
    if (!await keepClaim({ ...wanted, attempt, state: 'installing' })) {
      return null;
    }
    try {
      await refreshChartRepo();
    } catch (e) {
      step('refresh failed', String((e as Json)?.message || e));

      return { state: 'failed', why: `the dev-extension ClusterRepo could not be refreshed: ${ String((e as Json)?.message || e).slice(0, 200) }` };
    }
    await sleep(RELEASE_INSTALL_REFRESH_WAIT_MS);
    const asked = await askUpgrade(wanted.version);

    step(`upgrade attempt ${ attempt }`, `HTTP ${ asked.status || 'none' }${ asked.said ? `: ${ asked.said }` : '' }`);
    // A person's press that Rancher refuses for their account (P5's F3) is said at once: five more tries would be
    // refused the same way.
    if (wanted.press && (asked.status === 401 || asked.status === 403)) {
      return { state: 'failed', why: `refused: ${ asked.said || `HTTP ${ asked.status }` }`, refused: asked.said || `HTTP ${ asked.status }` };
    }
    if (asked.status === 200 || asked.status === 201) {
      for (let poll = 1; poll <= RELEASE_INSTALL_POLLS; poll++) {
        const got = await pluginVersion();

        if (got === wanted.version) {
          step('installed', `the UIPlugin reports ${ got }`);

          return { state: 'installed', why: '' };
        }
        if (poll % Math.max(1, Math.round(RELEASE_INSTALL_BEAT_MS / RELEASE_INSTALL_POLL_MS)) === 0 && !await keepClaim({ ...wanted, attempt, state: 'installing' })) {
          return null;
        }
        await sleep(RELEASE_INSTALL_POLL_MS);
      }
      step('not yet', `no ${ wanted.version } after five minutes; asking again`);
    }
    await sleep(RELEASE_INSTALL_PAUSE_MS);
  }

  return { state: 'failed', why: `the UIPlugin did not report ${ wanted.version } after ${ RELEASE_INSTALL_ATTEMPTS } upgrades` };
}

/** How long a release held for Finish waits before its hand-off looks again (the index and the migrations, read again). */
const HOLD_LOOK_MS = 5 * 60_000;

/** The chart repository's index (`?link=index`, Rancher's own), as the refresh and the upgrade find the repository; null unread. */
async function readChartIndex(): Promise<Json> {
  const index = (path: string) => devFetch(`${ path }?link=index`, { timeoutMs: 20_000 });

  if (knownRepo) {
    return index(repoPath(REPO, knownRepo)).catch(() => null);
  }

  return index(REPO).catch(async(e: Json) => (Number(e?.status) === 404 ? index(repoPath(REPO, await installedRepo())) : null)).catch(() => null);
}

/** The migrations `version`'s chart names in `dev.rancher.io/needs-migration`, from the index; null when it is not listed. */
async function chartNeeds(version: string): Promise<string[] | null> {
  const entry = ((await readChartIndex())?.entries?.[RELEASE_INSTALL_CHART] || []).find((e: Json) => String(e?.version || '') === version);

  return entry ? finishUpdateNeedsOf(entry.annotations?.['dev.rancher.io/needs-migration']) : null;
}

/**
 * Whether `wanted` may be installed yet (multi-user P2.13, P2.15; the plan's 2.8): a release whose chart names migrations
 * (`dev.rancher.io/needs-migration`) waits until GET /system/migrations answers each one applied, and one whose chart the
 * repository's index does not list, after one refresh, waits too, since what it needs is not known. A rollback never
 * waits. The one gate every road to an install asks before it claims: the runner's hand-off (handOff, and a carry-on
 * through it) and a person's press (installByPress). Answers what holds it (`held`: migration names, or the chart) and
 * the words for the person; nothing when it may go.
 */
export async function releaseHeld(wanted: { version: string; purpose: string }): Promise<{ held: string[]; why: string }> {
  if (wanted?.purpose !== 'release') {
    return { held: [], why: '' };
  }
  let needs = await chartNeeds(wanted.version);

  if (!needs) {
    await refreshChartRepo().catch(() => undefined);
    await sleep(RELEASE_INSTALL_REFRESH_WAIT_MS);
    needs = await chartNeeds(wanted.version);
  }
  if (!needs) {
    return { held: ['its chart'], why: `The chart repository does not list ${ wanted.version } yet.` };
  }
  if (!needs.length) {
    return { held: [], why: '' };
  }
  const answer = await devFetch(`${ DEV_API }/system/migrations`, { timeoutMs: 15_000 }).catch(() => null);
  const held = finishUpdateHeld(Array.isArray(answer?.migrations) ? answer.migrations : null, needs);

  return { held, why: held.length ? 'Finish this update before installing the next one.' : '' };
}

/** One hand-off: the hold, the claim, then the loop, then the record's last word. */
async function handOff(wanted: Json, key: string): Promise<void> {
  // Before anything is claimed: a release Finish has not readied is left as it is, and looked at again later.
  const hold = await releaseHeld(wanted);

  if (hold.held.length) {
    step('held', `${ wanted.version } needs ${ hold.held.join(', ') } first`);
    quietUntil.set(key, Date.now() + HOLD_LOOK_MS);
    lookAgainAt(Date.now() + HOLD_LOOK_MS + 1_000);

    return;
  }
  const read = await readReleaseRecord();
  // The rules are plain JavaScript, whose answers TypeScript reads one shape at a time; `until` is there when it is held.
  const decision: Json = releaseInstallDecide({ record: read.record, wanted, now: Date.now() });

  if (decision.act === 'held') {
    step('held', decision.why);
    quietUntil.set(key, decision.until);
    lookAgainAt(decision.until + 1_000);

    return;
  }
  if (decision.act !== 'claim') {
    step(decision.act, decision.why);
    settled.add(key);

    return;
  }
  const claim = releaseInstallClaim({
    wanted, tab: RELEASE_INSTALL_TAB, from: OUR_VERSION, took: decision.took,
  });

  if (!await writeReleaseRecord(read.configMap, releaseInstallData(read.configMap?.data, claim))) {
    // Another tab wrote first: that tab installs; this one writes nothing more, and looks again only once that claim could have gone quiet.
    step('lost', 'another page took the claim first');
    quietUntil.set(key, Date.now() + RELEASE_INSTALL_BEAT_MS * 6);
    lookAgainAt(Date.now() + RELEASE_INSTALL_BEAT_MS * 6 + 1_000);

    return;
  }
  step('claimed', `${ wanted.purpose } ${ wanted.version }${ decision.took ? `, taken over from ${ decision.took }` : '' }`);
  const outcome = await installAs(wanted);

  settled.add(key);
  if (!outcome) {
    return;
  }
  for (let i = 0; i < 3; i++) {
    const now = await readReleaseRecord();

    if (!now.record || now.record.by !== RELEASE_INSTALL_TAB) {
      return;
    }
    const record = {
      ...now.record, state: outcome.state, why: outcome.why, at: new Date().toISOString(),
    };

    if (await writeReleaseRecord(now.configMap, releaseInstallData(now.configMap?.data, record))) {
      step(`recorded ${ outcome.state }`, outcome.why);
      break;
    }
  }
  if (outcome.state === 'installed') {
    tell(wanted.purpose === 'rollback' ? {
      key: `rolled-back ${ lastRelease?.version || '' } ${ wanted.version }`, kind: 'warning', title: `Rolled back to ${ wanted.version }`, message: `${ wanted.version } is installed again: reload this page to run it.`,
    } : {
      key: `installed ${ wanted.version }`, kind: 'success', title: `${ wanted.version } installed`, message: `${ wanted.version } is installed: reload this page to run it.`,
    });
  } else if (outcome.state === 'failed') {
    tell({
      key: `failed ${ wanted.purpose } ${ wanted.version }`, kind: 'error', title: `${ wanted.version } was not installed`, message: `${ outcome.why }. This Rancher stays on ${ OUR_VERSION }; an administrator's next Workbench page tries again, or update Workbench from Rancher's Extensions page.`,
    });
  }
}

/**
 * A person's press (onboarding P5): Update, Try again, Go back. The same claim and the same loop as the hand-off, with
 * `extra` written into dev-release with the claim (the versions listed, a hold), so two pages pressing together make
 * one catalog call: the second is told the claim is held. Answers what happened: `installed`, `failed` (with why and,
 * when Rancher refused the person, `refused`), `held` (another page has it) or `lost`.
 */
export async function installByPress(wanted: { version: string; purpose: 'release' | 'rollback' }, extra: Record<string, string> = {}): Promise<{ outcome: string; why: string; refused?: string }> {
  if (CHANNEL === 'live') {
    return { outcome: 'lost', why: 'a live build installs nothing' };
  }
  // The same gate as the hand-off's (releaseHeld): Finish the update first. Going back is never held.
  const hold = await releaseHeld(wanted);

  if (hold.held.length) {
    step('held', `${ wanted.version } needs ${ hold.held.join(', ') } first`);

    return { outcome: 'held', why: hold.why };
  }
  const read = await readReleaseRecord();
  const decision: Json = releaseInstallDecide({ record: read.record, wanted: wanted as Json, now: Date.now() });

  if (decision.act === 'held') {
    return { outcome: 'held', why: decision.why };
  }
  // Another page's fresh claim holds whatever version it names: a press here never replaces it (U6, F12). Found on
  // p5-fresh: a second tab whose index was a few seconds behind pressed an older version over the first tab's claim,
  // and both tabs asked Rancher to upgrade.
  const other = read.record;

  if (other?.state === 'installing' && other.by !== RELEASE_INSTALL_TAB && Date.now() - (Date.parse(other.at) || 0) < RELEASE_INSTALL_STALE_MS) {
    return { outcome: 'held', why: `${ other.by || 'another page' } is installing ${ other.version }` };
  }
  // A press is a new install, even of the version a failed record names: its claim replaces that record.
  const claim = releaseInstallClaim({
    wanted, tab: RELEASE_INSTALL_TAB, from: OUR_VERSION, took: decision.act === 'claim' ? decision.took : '',
  });

  if (!await writeReleaseRecord(read.configMap, { ...releaseInstallData(read.configMap?.data, claim), ...extra })) {
    return { outcome: 'held', why: 'another page took the claim first' };
  }
  step('pressed', `${ wanted.purpose } ${ wanted.version }`);
  const key = `${ wanted.purpose } ${ wanted.version }`;

  runningFor = key;
  try {
    const outcome = await installAs({ ...wanted, press: true });

    if (!outcome) {
      return { outcome: 'lost', why: 'another page took the claim over' };
    }
    for (let i = 0; i < 3; i++) {
      const now = await readReleaseRecord();

      if (!now.record || now.record.by !== RELEASE_INSTALL_TAB) {
        break;
      }
      const record = {
        ...now.record, state: outcome.state === 'skipped' ? 'installed' : outcome.state, why: outcome.why, at: new Date().toISOString(),
      };

      if (await writeReleaseRecord(now.configMap, releaseInstallData(now.configMap?.data, record))) {
        step(`recorded ${ record.state }`, outcome.why);
        break;
      }
    }

    return { outcome: outcome.state === 'skipped' ? 'installed' : outcome.state, why: outcome.why, refused: outcome.refused };
  } finally {
    runningFor = '';
  }
}

/**
 * Continue a claim whose page closed mid-install (P5: "Continuing an install another page started"), or the install
 * back a rollback asks for, on a Rancher with no runner: the hand-off's own road, from dev-release's tracking keys in
 * /live's shape (release-track.mjs). A press is never made here: this only carries on what was pressed, or what the
 * checks asked for.
 */
export function releaseCarryOn(release: Json): void {
  releaseHandOff(release);
}

/** The installs this page ran its installers again for (sayLoaded), once each. */
const rerunsMade = new Set<string>();

/** The first page of the release just installed: say so, once, so the runner's checks have their ten minutes from here. */
async function sayLoaded(release: Json): Promise<void> {
  const key = `${ release.state } ${ release.version } ${ release.rollback?.to || '' }`;

  if (CHANNEL === 'live' || loadsSaid.has(key)) {
    return;
  }
  const now = await readReleaseRecord();
  const record = now.record;

  if (!record || record.version !== OUR_VERSION || record.state !== 'installed') {
    return;
  }
  if (record.loadedAt) {
    loadsSaid.add(key);

    return;
  }
  // This page was open before the release was installed (the tab that installed a rollback to the release it already
  // runs): its installers ran then, under the pin it read then, so it runs them again before the checks' ten minutes
  // start. Without it the rollback to 0.3.888 left 0.3.889's external-services-api and seed in place until another page
  // loaded, after the checks had given up (2026-12-07). The agent pod last, as on a load (main.ts).
  const rerun = `${ record.version } ${ record.purpose } ${ record.at }`;

  if (!rerunsMade.has(rerun) && releaseInstallRerunDue(record, performance.timeOrigin)) {
    rerunsMade.add(rerun);
    loadsSaid.add(key);
    step('rerun', `${ OUR_VERSION } was installed after this page loaded: its installers run again`);
    await import('./install-rerun').then(({ rerunInstallers }) => rerunInstallers(), () => undefined);
    loadsSaid.delete(key);

    return sayLoaded(release);
  }
  if (await writeReleaseRecord(now.configMap, releaseInstallData(now.configMap?.data, { ...record, loadedAt: new Date().toISOString(), loadedBy: RELEASE_INSTALL_TAB }))) {
    loadsSaid.add(key);
    step('loaded', `the first page of ${ OUR_VERSION } since it was installed`);
  }
}

function lookAgainAt(when: number): void {
  if (looking !== null) {
    clearTimeout(looking);
  }
  looking = setTimeout(() => {
    looking = null;
    releaseHandOff(lastRelease);
  }, Math.max(1_000, when - Date.now()));
}

/**
 * What an admin's stable tab does with each `/live` push (live-feed.ts): tell the person what happened, say this page
 * loaded when it is the first of a release just installed, and hand off an install the runner is waiting on.
 */
export function releaseHandOff(release: Json): void {
  if (CHANNEL === 'live' || !release || typeof release !== 'object') {
    return;
  }
  lastRelease = release;
  tell(releaseInstallNews(release, OUR_VERSION));
  if (releaseInstallLoadDue(release, OUR_VERSION)) {
    sayLoaded(release).catch((e: Json) => step('loaded not said', String(e?.message || e)));
  }
  const wanted = releaseInstallWanted(release);

  if (!wanted || running || runningFor) {
    return;
  }
  const key = `${ wanted.purpose } ${ wanted.version }`;

  if (settled.has(key) || (quietUntil.get(key) || 0) > Date.now()) {
    return;
  }
  runningFor = key;
  running = handOff(wanted, key)
    .catch((e: Json) => {
      step('stopped', String(e?.message || e));
      // Something it could not read or write: tried again on a later push, not at once.
      quietUntil.set(key, Date.now() + RELEASE_INSTALL_BEAT_MS);
    })
    .finally(() => {
      running = null;
      runningFor = '';
    });
}

/**
 * The owner's Clear from the Ship view: the pin taken off, as the person, with the resourceVersion read, and why. The
 * install record beside it is kept.
 */
export async function clearReleasePin(): Promise<string> {
  const now = await readReleaseRecord();

  if (!now.pin) {
    return 'There is no pin to clear.';
  }
  const data = {
    ...(now.configMap?.data || {}), pin: '', reason: `cleared from the Ship view (it pinned ${ now.pin })`, at: new Date().toISOString(),
  };

  if (!await writeReleaseRecord(now.configMap, data)) {
    throw new Error('dev-release moved while it was being cleared: read it again and clear it again.');
  }

  return `The pin to ${ now.pin } is cleared: installs follow the version order from the next page load.`;
}
