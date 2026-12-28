// The install hand-off (agents/docs/live-dev/plan.md §8, "Install, as the current user", and "Phase 5c, as built"): what an
// open admin tab does once dev-api's release runner has published a release and dev-extension-repo lists it. The tab
// installs it as the person (decision 5) with install-local.sh's loop ported to the page (decision 9: installation
// stays in the browser), and dev-api gains no catalog rights. The same road takes a pin rollback back to the pinned
// release.
//
// The record of who installs what is the `install` key of ConfigMap `dev-system/dev-release`, beside the pin
// (release-pin.mjs), written as the person through Steve with the resourceVersion it read:
//   - **one tab wins**: a claim is a write with the resourceVersion the tab read (or a create, for no ConfigMap), so of
//     two open admin tabs exactly one is accepted and the other is told 409, and writes nothing more;
//   - **a claim is kept fresh** while its tab works (`at`, every RELEASE_INSTALL_BEAT_MS), and one that has gone quiet
//     for RELEASE_INSTALL_STALE_MS (its tab closed mid-install) is taken over by the next admin page that looks;
//   - **the outcome is said there**: `installed` once the UIPlugin reports the version, `failed` after install-local's
//     six attempts, `skipped` when the UIPlugin already runs a later release; and `loadedAt` when the first page of
//     the installed release has loaded (its installers have run), which starts the runner's ten minutes of checks.
//
// Shared by the page (release-install.ts) and dev-api's runner (release-runner.mjs reads the record), so plain
// JavaScript with no imports, and every top-level name starts with `releaseInstall` or `RELEASE_INSTALL_`.

/** The ConfigMap key the record is kept under, beside the pin's `pin`, `reason` and `at`. */
export const RELEASE_INSTALL_KEY = 'install';

/** What is installed: the ClusterRepo, the chart and the UIPlugin it makes, as install-local.sh names them. */
export const RELEASE_INSTALL_REPO = 'dev-extension';
export const RELEASE_INSTALL_CHART = 'dev-extension';
export const RELEASE_INSTALL_NAMESPACE = 'cattle-ui-plugin-system';

/** install-local.sh's loop: six attempts, each a refresh, eight seconds, the upgrade, then the UIPlugin read every ten seconds for five minutes. */
export const RELEASE_INSTALL_ATTEMPTS = 6;
export const RELEASE_INSTALL_REFRESH_WAIT_MS = 8_000;
export const RELEASE_INSTALL_POLL_MS = 10_000;
export const RELEASE_INSTALL_POLLS = 30;
export const RELEASE_INSTALL_PAUSE_MS = 10_000;

/** How often the claiming tab says it is still at it, and how long a silent claim is believed. */
export const RELEASE_INSTALL_BEAT_MS = 30_000;
export const RELEASE_INSTALL_STALE_MS = 3 * 60_000;

/** Why a tab installs: a release the runner published, or the rollback to the release the pin names. */
export const RELEASE_INSTALL_PURPOSES = ['release', 'rollback'];

/** The record's words for where an install is. */
export const RELEASE_INSTALL_STATES = ['installing', 'installed', 'failed', 'skipped'];

const RELEASE_INSTALL_VERSION = /^\d+\.\d+\.\d+$/;

/** Two releases in order: above zero when `a` is the later. */
export function releaseInstallCompare(a, b) {
  const left = String(a || '').split('.').map((n) => Number(n) || 0);
  const right = String(b || '').split('.').map((n) => Number(n) || 0);

  for (let i = 0; i < 3; i++) {
    if ((left[i] || 0) !== (right[i] || 0)) {
      return (left[i] || 0) - (right[i] || 0);
    }
  }

  return 0;
}

/**
 * The body install-local.sh POSTs to `/v1/catalog.cattle.io.clusterrepos/dev-extension?action=upgrade`, byte for byte:
 * the tab asks Rancher for exactly what the workstation asked for. `repo` is the ClusterRepo the release came from
 * (release-repo.ts, P2's R3); install-local.sh's own `dev-extension` when it is not known.
 */
export function releaseInstallUpgradeBody(version, repo = RELEASE_INSTALL_REPO) {
  return JSON.stringify({
    charts: [{
      chartName: RELEASE_INSTALL_CHART, version: String(version), releaseName: RELEASE_INSTALL_CHART, namespace: RELEASE_INSTALL_NAMESPACE, annotations: { 'catalog.cattle.io/ui-source-repo': repo || RELEASE_INSTALL_REPO, 'catalog.cattle.io/ui-source-repo-type': 'cluster' }, values: {},
    }],
    namespace: RELEASE_INSTALL_NAMESPACE,
    projectId: '',
    wait:      true,
    timeout:   '600s',
  });
}

/**
 * The record in a read of dev-release: `{ version, purpose, state, by, from, startedAt, at, attempt, loadedAt,
 * loadedBy, why, took }`, and `ranAt` once a page of the release has said it loaded: '' until its installers have
 * finished, then when they did, which is what the checks' ten minutes count from, with `why` naming any that did not do
 * its work. A record without it is an older page's, judged from `loadedAt`. Null when there is none or it is not one (words in place of JSON, a version that is
 * not one): such a record is no claim, and the next claim replaces it.
 */
export function releaseInstallOf(configMap) {
  const text = configMap?.data?.[RELEASE_INSTALL_KEY];

  if (!text) {
    return null;
  }
  let record = null;

  try {
    record = JSON.parse(String(text));
  } catch {
    return null;
  }
  if (!record || typeof record !== 'object' || !RELEASE_INSTALL_VERSION.test(String(record.version || '')) || !RELEASE_INSTALL_PURPOSES.includes(record.purpose) || !RELEASE_INSTALL_STATES.includes(record.state)) {
    return null;
  }

  return {
    version:   String(record.version),
    purpose:   record.purpose,
    state:     record.state,
    by:        String(record.by || ''),
    from:      RELEASE_INSTALL_VERSION.test(String(record.from || '')) ? String(record.from) : '',
    startedAt: String(record.startedAt || ''),
    at:        String(record.at || ''),
    attempt:   Number(record.attempt) || 0,
    loadedAt:  String(record.loadedAt || ''),
    loadedBy:  String(record.loadedBy || ''),
    why:       String(record.why || '').slice(0, 400),
    took:      String(record.took || ''),
    ...(typeof record.ranAt === 'string' ? { ranAt: record.ranAt } : {}),
  };
}

/**
 * What /live's `release` asks of an admin page now, as `{ version, purpose }`, or null: a release the runner has
 * published and dev-extension-repo lists (`ready`, or `installing` while a claim may have gone stale), or the rollback
 * to the release the runner pinned (`rolling-back`) until its upgrade is recorded. Only the runner's releases come here
 * (decision E): a workstation publish is install-local.sh's, and /live never names one.
 */
export function releaseInstallWanted(release) {
  const r = release && typeof release === 'object' ? release : {};
  const version = String(r.version || '');

  if ((r.state === 'ready' || r.state === 'installing') && RELEASE_INSTALL_VERSION.test(version)) {
    return { version, purpose: 'release' };
  }
  const to = String(r.rollback?.to || '');

  if (r.state === 'rolling-back' && RELEASE_INSTALL_VERSION.test(to) && !(r.install?.purpose === 'rollback' && r.install?.version === to && ['installed', 'failed'].includes(r.install?.state))) {
    return { version: to, purpose: 'rollback' };
  }

  return null;
}

/**
 * What a tab does about `wanted`, from the record as it read it: `{ act, why }`.
 *   claim   nobody has it (or another release's record is there), or its claim went quiet: take it;
 *   held    another tab's claim, fresh: leave it, and look again once it would be stale (`until`);
 *   done    it is installed, or was skipped: nothing to do;
 *   failed  its tab gave up after install-local's attempts: said, not tried again by a page on its own.
 */
export function releaseInstallDecide({ record = null, wanted = null, now = Date.now() } = {}) {
  if (!wanted) {
    return { act: 'none', why: 'nothing to install' };
  }
  if (!record || record.version !== wanted.version || record.purpose !== wanted.purpose) {
    return { act: 'claim', why: record ? `the record names ${ record.purpose } ${ record.version }, not ${ wanted.purpose } ${ wanted.version }` : 'nobody has claimed it' };
  }
  if (record.state === 'installed' || record.state === 'skipped') {
    return { act: 'done', why: record.state === 'installed' ? `${ record.by || 'a page' } installed it` : record.why || 'skipped' };
  }
  if (record.state === 'failed') {
    return { act: 'failed', why: record.why || 'its install failed' };
  }
  const quiet = now - (Date.parse(record.at) || 0);

  if (quiet < RELEASE_INSTALL_STALE_MS) {
    return { act: 'held', why: `${ record.by || 'another page' } is installing it`, until: (Date.parse(record.at) || now) + RELEASE_INSTALL_STALE_MS };
  }

  return { act: 'claim', why: `${ record.by || 'another page' }'s claim went quiet ${ Math.round(quiet / 1000) } s ago: its page closed mid-install`, took: record.by };
}

/** The record of a claim this tab makes: `from` is the release the tab runs, the one it installs over. */
export function releaseInstallClaim({
  wanted, tab, from, now = Date.now(), took = '',
}) {
  const at = new Date(now).toISOString();

  return {
    version: wanted.version, purpose: wanted.purpose, state: 'installing', by: tab, from, startedAt: at, at, attempt: 0, loadedAt: '', loadedBy: '', why: '', took: took || '',
  };
}

/**
 * The ConfigMap's data with `record` written in, and the pin as it goes: a release installed that is later than the
 * pin clears it in the same write (its own installers would otherwise write nothing, and it could never pass its
 * checks: plan §9's "the next successful release clears it"); a rollback never touches the pin it was made for.
 */
export function releaseInstallData(data, record, now = Date.now()) {
  const next = { ...(data && typeof data === 'object' ? data : {}), [RELEASE_INSTALL_KEY]: JSON.stringify(record) };
  const pin = String(next.pin || '').trim();

  if (record.purpose === 'release' && record.state === 'installed' && pin && releaseInstallCompare(record.version, pin) > 0) {
    Object.assign(next, { pin: '', reason: `cleared: ${ record.version } was installed after the pin to ${ pin }`, at: new Date(now).toISOString() });
  }

  return next;
}

/** Whether the release this tab runs (`ours`) is the one just installed and no page of it has said it loaded and run its installers: this one does. */
export function releaseInstallLoadDue(release, ours) {
  const r = release && typeof release === 'object' ? release : {};
  const install = r.install || {};
  const target = r.state === 'rolling-back' ? String(r.rollback?.to || '') : String(r.version || '');

  if (!ours || target !== String(ours) || install.version !== target || install.state !== 'installed' || (install.loadedAt && install.ranAt !== '')) {
    return false;
  }

  return (r.state === 'verifying' && install.purpose === 'release') || (r.state === 'rolling-back' && install.purpose === 'rollback');
}

/**
 * Whether the page saying a rollback loaded was open before the rollback was installed (`pageLoadedAt`, epoch ms): the
 * tab that upgrades back already runs the pinned release, so its installers ran before the pin, and run again before it
 * says so. A page loaded after the install has just run them. A release is not judged: a tab running it before its
 * record says installed is one Rancher's Extensions page loaded, which wrote the record after its installers ran.
 */
export function releaseInstallRerunDue(record, pageLoadedAt) {
  const installedAt = Date.parse(String(record?.at || ''));

  return record?.purpose === 'rollback' && Number.isFinite(installedAt) && Number(pageLoadedAt) > 0 && Number(pageLoadedAt) < installedAt;
}

/**
 * What every admin tab is told about the release, once each (`key`), from /live's `release`, or null: "0.3.816
 * installed: reload", the rollback starting and done. A tab already running the release it names is told nothing.
 */
export function releaseInstallNews(release, ours) {
  const r = release && typeof release === 'object' ? release : {};
  const install = r.install || {};
  const to = String(r.rollback?.to || '');

  if (r.state === 'rolling-back' && install.purpose === 'rollback' && install.version === to && install.state === 'installed') {
    return to === String(ours) ? null : {
      key: `rolled-back ${ r.version } ${ to }`, kind: 'warning', title: `Rolled back to ${ to }`, message: `${ r.version } failed its checks (${ r.rollback?.reason || 'see the Live tab' }). ${ to } is installed again: reload this page to run it.`,
    };
  }
  if (r.state === 'rolling-back' && to) {
    return {
      key: `rolling-back ${ r.version } ${ to }`, kind: 'warning', title: `${ r.version } failed its checks`, message: `Rolling back to ${ to }: ${ r.rollback?.reason || 'see the Live tab' }.`,
    };
  }
  if (['verifying', 'verified'].includes(r.state) && install.purpose === 'release' && install.version === r.version && install.state === 'installed') {
    return String(r.version) === String(ours) ? null : {
      key: `installed ${ r.version }`, kind: 'success', title: `${ r.version } installed`, message: `${ r.version } is installed: reload this page to run it.`,
    };
  }

  return null;
}
