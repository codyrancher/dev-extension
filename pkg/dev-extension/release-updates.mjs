// Updates, in a person's words (onboarding P5): which state Dev's version is in, what Settings → Dev version and the
// one inbox item about versions say about it, and every message of the thirteen failure paths, each ending in its fix.
//
// One module from cause to message (U4, U28, criterion 16), so a node test reads every sentence a person on a public
// install can be shown and holds it free of internal words (release-notes.mjs's list): no pin, version order,
// UIPlugin, ClusterRepo, runner, hand-off, admin page, script, workstation or kubectl.
//
// The facts come from release-updates.ts (Rancher's index of the chart repository, the installed version, the record
// in dev-release and its tracking keys, release-track.mjs) and the view goes to components/version/. Plain JavaScript
// with no imports but other plain modules; every top-level name starts with `releaseUpdates` or `RELEASE_UPDATES_`.
import { releaseInstallCompare, RELEASE_INSTALL_STALE_MS } from './release-install.mjs';
import { releaseNotesForbiddenIn, RELEASE_NOTES_PERSON_FORBIDDEN } from './release-notes.mjs';
import { RELEASE_TRACK_ROWS as RELEASE_UPDATES_TRACKED } from './release-track.mjs';
import { releasePhase1Floor, releasePhase1Keep } from './release-floor.mjs';
import {
  finishUpdateLeft, finishUpdateFormFrom, finishUpdateUndoable, finishUpdateVersion, finishUpdateNeedsOf,
} from './finish-update.mjs';

/** The four rows a person reads (the design's 2.3): the services release-track.mjs checks, named and linked. */
export const RELEASE_TRACK_ROWS = RELEASE_UPDATES_TRACKED.map((row) => ({
  ...row, ...{
    devApi: { label: 'Workbench\'s API', object: 'deployment/dev-api' },
    extApi: { label: 'External services', object: 'deployment/external-services-api' },
    pageData: { label: 'Page data', object: 'deployment/ui-aggregator-api' },
    agent: { label: 'Agent setup', object: 'deployment/agent' },
  }[row.id],
}));

/** The versions listed, newest first, as a press writes them into dev-release's `listed`. */
export function releaseUpdatesListed(versions) {
  return [...new Set((versions || []).map(String).filter((v) => RELEASE_UPDATES_VERSION_TEST.test(v)))].sort((a, b) => releaseInstallCompare(b, a)).slice(0, 40);
}

const RELEASE_UPDATES_VERSION_TEST = /^\d+\.\d+\.\d+$/;

/**
 * Measured on a fresh Rancher (U18; the P5 test report): from the press to "installed", from the reload to every
 * service rolled, and each row's own time. Stated within 25% of what was measured.
 */
export const RELEASE_UPDATES_TYPICAL = {
  // p5-fresh (t3.xlarge, Rancher v2.15.3), 2026-11-28: the press to "installed" took 21 s; from the first page of the
  // new version to every check passing, 18 s (Dev's API 18 s, external services 3 s, page data 18 s, agent setup at
  // once when its boot did not change).
  installMs: 25_000,
  rollMs:    20_000,
  rows:      {
    devApi: 20_000, extApi: 5_000, pageData: 20_000, agent: 10_000,
  },
};

/** Under "Updates are paused", for whoever can press Resume updates (the PM's grade of the re-grade). */
export const RELEASE_UPDATES_RESUME_NOTE = 'Resume updates installs nothing. It only lets new versions be offered again.';

/** How long Settings says "Running" after the checks passed, before it says "Up to date" again. */
export const RELEASE_UPDATES_RUNNING_MS = 30 * 60_000;

/** The checks' window from the first administrator page of a new version (release-verify.mjs's RELEASE_VERIFY_MS). */
export const RELEASE_UPDATES_CHECK_MS = 10 * 60_000;

/**
 * A service is late past twice its usual time, and never before this: a pod that restarts takes about this long even
 * when nothing is wrong, and "taking longer than usual" from the inbox is not said for a roll that is merely slow.
 */
export const RELEASE_UPDATES_LATE_MIN_MS = 60_000;

/** How long Rancher may report a version installed while still serving the old page code before it is F13. */
export const RELEASE_UPDATES_BUNDLE_MS = 3 * 60_000;

/** How often an open tab reads the chart repository's index (U39). */
export const RELEASE_UPDATES_INDEX_MS = 15 * 60_000;

/** The preview states `?update=<id>` draws (the design's section 7), and the thirteen failures. */
export const RELEASE_UPDATES_FAILURES = [
  'repo-unreachable', 'repo-gone', 'refused', 'install-timeout', 'checks-failed', 'rollback-install-failed', 'rollback-checks-failed',
  'no-earlier-version', 'downgraded-outside', 'waiting-admin', 'too-old-rancher', 'claim-held', 'bundle-missing',
];
export const RELEASE_UPDATES_PREVIEWS = [
  'current', 'available', 'available-agent', 'available-skip', 'installing', 'continuing', 'installed', 'rolling', 'rolling-slow', 'running',
  'going-back', 'went-back', 'paused', 'history', 'member-available', 'member-first', 'member-paused', 'go-back-past-phase1', 'go-back-past-phase1-none',
  // Multi-user phase 2's Finish (P2.13 part 3): the step left, with a newer version waiting, in its setup form, and
  // Settings after Finish with Undo in its caret.
  'finish', 'finish-available', 'finish-setup', 'finished-undo',
  // Multi-user phase 3's form (its design review 6.4): the adopted person's line, and someone else's finishing for them.
  'finish-agent', 'finish-agent-for',
  ...RELEASE_UPDATES_FAILURES,
];

/**
 * States that need a press and count toward the bell (U38, A2): six failures, and since multi-user P2.13 the step left
 * to Finish an update, an administrator's Needs you item.
 */
export const RELEASE_UPDATES_NEEDS = ['install-timeout', 'rollback-install-failed', 'rollback-checks-failed', 'no-earlier-version', 'downgraded-outside', 'bundle-missing', 'finish'];

const RELEASE_UPDATES_VERSION = /^\d+\.\d+\.\d+$/;
const later = (a, b) => RELEASE_UPDATES_VERSION.test(String(a || '')) && RELEASE_UPDATES_VERSION.test(String(b || '')) && releaseInstallCompare(a, b) > 0;

// ── Words ───────────────────────────────────────────────────────────────────────────────────────────────────

/** "38 s", "1 min 48 s", "2 min". */
export function releaseUpdatesDuration(ms) {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));

  if (s < 60) {
    return `${ s } s`;
  }
  const m = Math.floor(s / 60);
  const rest = s % 60;

  return rest && m < 10 ? `${ m } min ${ rest } s` : `${ m } min`;
}

/** "about 40 s", "about a minute", "about 2 min": a measured time as a promise. */
export function releaseUpdatesAbout(ms) {
  const s = Math.round((Number(ms) || 0) / 1000);

  if (s < 50) {
    return `about ${ Math.max(5, Math.round(s / 5) * 5) } s`;
  }
  if (s < 90) {
    return 'about a minute';
  }

  return `about ${ Math.round(s / 60) } min`;
}

/** "just now", "6 minutes ago", "2 hours ago", or "on Nov 28" after a day. */
export function releaseUpdatesAgo(iso, now = Date.now()) {
  const at = Date.parse(iso || '');

  if (!at) {
    return '';
  }
  const minutes = Math.round((now - at) / 60_000);

  if (minutes < 1) {
    return 'just now';
  }
  if (minutes < 90) {
    return `${ minutes } minute${ minutes === 1 ? '' : 's' } ago`;
  }
  const hours = Math.round(minutes / 60);

  if (hours < 24) {
    return `${ hours } hour${ hours === 1 ? '' : 's' } ago`;
  }

  return `on ${ releaseUpdatesDate(iso) }`;
}

/** "Nov 28". */
export function releaseUpdatesDate(iso) {
  const at = new Date(Date.parse(iso || '') || 0);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  return Number.isNaN(at.getTime()) || !Date.parse(iso || '') ? '' : `${ months[at.getUTCMonth()] } ${ at.getUTCDate() }`;
}

/**
 * The plain reason for a service that did not start (the design's section 5): the pod's own reason in a person's
 * words. The raw text is always shown beside it as a quote, never as the sentence (U28).
 */
export function releaseUpdatesPlainReason(reason) {
  const r = String(reason || '');

  if (/NeverReady|Readiness/i.test(r)) {
    return 'it started but never answered';
  }
  if (/CrashLoopBackOff|Error|NotReady|OOMKilled|exit/i.test(r)) {
    return 'it kept stopping';
  }
  if (/ImagePullBackOff|ErrImagePull|InvalidImageName/i.test(r)) {
    return 'its image couldn\'t be downloaded';
  }
  if (/Unschedulable|Pending|Insufficient/i.test(r)) {
    return 'the node had no room for it';
  }
  if (/Running|Started|Readiness/i.test(r)) {
    return 'it started but never answered';
  }

  return 'it didn\'t become ready';
}

/** What still works while one service is not healthy after going back (F7), one sentence per service. */
export const RELEASE_UPDATES_STILL_WORKS = {
  devApi:   'Pages show what they last read, and changes wait until it answers.',
  extApi:   'Everything but GitHub, Jira and Confluence keeps working.',
  pageData: 'Workspaces keep running; pages that list them may wait.',
  agent:    'Pages keep working; starting a conversation may fail.',
};

/** Each row's words for a failed check on `version` (F5). */
export function releaseUpdatesRowFailure(rowId, version, old, reason) {
  const plain = releaseUpdatesPlainReason(reason);

  return {
    devApi:   `Workbench's API didn't start on ${ version }: ${ plain }.`,
    extApi:   `External services didn't start on ${ version }: ${ plain }.`,
    pageData: `Page data still answers as ${ old || 'the earlier version' }.`,
    agent:    `Agent setup didn't take ${ version }.`,
  }[rowId] || `Workbench didn't start properly on ${ version }.`;
}

/** The short form for "Dev went back to N because N+1 didn't start properly: <this>." */
export function releaseUpdatesShortFailure(rowId, reason, old = '') {
  const plain = releaseUpdatesPlainReason(reason);
  const label = RELEASE_TRACK_ROWS.find((r) => r.id === rowId)?.label || 'One of Workbench\'s services';

  if (rowId === 'pageData' && !reason) {
    return `Page data still answered as ${ old || 'the earlier version' }`;
  }
  if (rowId === 'agent' && !reason) {
    return 'Agent setup didn\'t take the new version';
  }

  return plain.startsWith('it ') ? `${ label } ${ plain.slice(3) }` : plain.startsWith('its ') ? `${ label }'s ${ plain.slice(4) }` : `${ label }: ${ plain }`;
}

/**
 * A service past twice its usual time while a new version is checked, said where a person looks without opening
 * Settings (the inbox) and in the section: what is late and why, then the fix, last. `back` is the version Go back
 * offers ('' when there is none), `left` how long the checks still wait before Dev goes back by itself.
 */
export function releaseUpdatesLate(rowId, { version = '', old = '', reason = '', back = '', left = 0 } = {}) {
  const label = RELEASE_TRACK_ROWS.find((r) => r.id === rowId)?.label || 'One of Workbench\'s services';
  const without = {
    devApi:   `Workbench's API is taking longer than usual to start on ${ version }.`,
    extApi:   `External services are taking longer than usual to start on ${ version }.`,
    pageData: `Page data is taking longer than usual: it still answers as ${ old || 'the earlier version' }.`,
    agent:    `Agent setup is taking longer than usual to take ${ version }.`,
  }[rowId] || `${ label } is taking longer than usual.`;
  const text = reason ? `${ label } ${ rowId === 'extApi' ? 'are' : 'is' } taking longer than usual: ${ releaseUpdatesPlainReason(reason) }.` : without;
  const wait = left > 60_000 ? `in ${ releaseUpdatesDuration(Math.ceil(left / 60_000) * 60_000) }` : 'within a minute';

  return {
    text,
    fix: back ? `Press Go back to ${ back } now, or wait: Workbench goes back by itself ${ wait }.` : `Wait: Workbench says what to do next ${ wait } if it still hasn't started.`,
  };
}

/** The notes for an administrator (the design's section 4), with this Rancher's address. */
export function releaseUpdatesNote(kind, { origin = '', version = '', from = '', message = '' } = {}) {
  const page = `${ origin }/dashboard/dev/c/_/settings#dev-version`;

  return {
    available: `Workbench ${ version } is available for this Rancher. Could you open ${ page } and press Update to ${ version }? It takes ${ releaseUpdatesAbout(RELEASE_UPDATES_TYPICAL.installMs) } and needs a Rancher administrator.`,
    'member-first': `Workbench ${ version } is installed on this Rancher, but its services are still on ${ from }. Could you open ${ page }? Opening it as a Rancher administrator finishes the update; there is nothing to press.`,
    'going-back': `Workbench ${ version } didn't start properly on this Rancher and needs to go back to ${ from }. Could you open ${ page }? Opening it as a Rancher administrator finishes going back; there is nothing to press.`,
    refused: `Rancher wouldn't let my account update Workbench to ${ version } (${ message || 'no reason given' }). Could you open ${ page } and press Update to ${ version }?`,
  }[kind] || '';
}

// ── The index ───────────────────────────────────────────────────────────────────────────────────────────────

/** A version range as chart annotations write it (`>= 2.10.0`, `>= 3.0.0 < 5.0.0`): whether `version` is in it. */
export function releaseUpdatesInRange(version, range) {
  const v = String(version || '').replace(/^v/, '').replace(/-.*$/, '');

  if (!range || !RELEASE_UPDATES_VERSION.test(v)) {
    return true;
  }
  for (const m of String(range).matchAll(/(>=|<=|>|<|=)?\s*v?(\d+(?:\.\d+){0,2})/g)) {
    const bound = m[2].split('.').concat(['0', '0']).slice(0, 3).join('.');
    const c = releaseInstallCompare(v, bound);
    const ok = { '>=': c >= 0, '<=': c <= 0, '>': c > 0, '<': c < 0, '=': c === 0 }[m[1] || '='];

    if (!ok) {
      return false;
    }
  }

  return true;
}

/** The least Rancher a range asks for, in words ("2.14"), for F11. */
export function releaseUpdatesRancherFloor(range) {
  const m = /(>=|>)\s*v?(\d+)\.(\d+)/.exec(String(range || ''));

  return m ? `${ m[2] }.${ m[3] }` : '';
}

/**
 * The chart's versions as Rancher's `?link=index` gives them (`entries['dev-extension']`): `[{ version, summary, boot,
 * rancherRange, created }]`, newest first. The summary and the agent boot hash are the chart's annotations
 * (release-notes.mjs).
 */
export function releaseUpdatesFromIndex(index, chart = 'dev-extension') {
  const entries = index?.entries?.[chart] || [];
  const seen = new Set();
  const out = [];

  for (const e of entries) {
    const version = String(e?.version || '');

    if (!RELEASE_UPDATES_VERSION.test(version) || seen.has(version)) {
      continue;
    }
    seen.add(version);
    const a = e.annotations || {};

    out.push({
      version,
      summary:      String(a['dev.rancher.io/summary'] || '').trim(),
      boot:         String(a['dev.rancher.io/agent-boot'] || '').trim(),
      rancherRange: String(a['catalog.cattle.io/rancher-version'] || ''),
      // The migrations it needs applied before it is installed (multi-user P2.13, P2.15): R2 names phase 2's five.
      needs:        finishUpdateNeedsOf(a['dev.rancher.io/needs-migration']),
      created:      String(e.created || ''),
    });
  }

  return out.sort((x, y) => releaseInstallCompare(y.version, x.version));
}

// ── The facts, read ─────────────────────────────────────────────────────────────────────────────────────────

/** Versions the checks rolled back, not resumed since (U26): the inbox does not offer them again. */
export function releaseUpdatesFailed(history) {
  const out = new Set();

  for (const h of history || []) {
    if (h.outcome === 'rolled-back') {
      out.add(h.version);
    } else if (h.outcome === 'resumed' || h.outcome === 'verified') {
      out.delete(h.version);
    }
  }

  return out;
}

/**
 * Go back from Finish's card or its Failed sheet (design review R4-S2): `view` with only the versions that run without
 * Finish, those whose chart names no migration it needs (`needs`, dev.rancher.io/needs-migration). An earlier version
 * that also needs it would restart the services into the same card. A version the chart site does not list cannot say,
 * so it is not offered from there.
 */
export function releaseUpdatesBackWithoutFinish(view, index) {
  const needs = new Map((Array.isArray(index) ? index : []).map((e) => [e?.version, Array.isArray(e?.needs) ? e.needs : []]));
  const ranHere = (view?.ranHere || []).filter((v) => needs.has(v) && !needs.get(v).length);

  return { ...view, ranHere, backTo: ranHere[0] || '' };
}

/** Versions this Rancher ran, newest first: what Go back can offer (U29). */
export function releaseUpdatesRanHere(history, installed) {
  const ran = new Set();
  const lastCheck = new Map();

  for (const h of history || []) {
    // Ran properly here: its checks passed (verified, or returned to), or a later version's update started from it.
    if (['verified', 'returned'].includes(h.outcome)) {
      ran.add(h.version);
    }
    if (h.from && h.outcome === 'verified') {
      ran.add(h.from);
    }
    if (['verified', 'returned', 'rolled-back'].includes(h.outcome)) {
      lastCheck.set(h.version, h.outcome);
    }
  }

  // "Back" is to an earlier version that ran properly here: a later one this Rancher left is an update again, and one
  // whose checks last rolled it back is never a place to go back to, Resume updates or not (the re-grade's cold reader
  // was offered 0.3.973, which had gone back after 10 min). A version left before its checks passed never ran properly.
  return [...ran].filter((v) => RELEASE_UPDATES_VERSION.test(v) && later(installed, v) && lastCheck.get(v) !== 'rolled-back').sort((a, b) => releaseInstallCompare(b, a));
}

/**
 * Version history's marks (U24, the design's 2.6), for each version: `{ mark, tone, box }` from what ran here.
 */
export function releaseUpdatesMark(version, {
  history = [], installed = '', tooNew = false, rancherFloor = '', me = '', checking = '',
} = {}) {
  // The installed version is "Running now" only once its checks passed: while the head says Updating or Going back, the
  // history says the same thing (the cold reader of P5's pass 11 read "Running now" under "Updating" as a contradiction).
  if (version === installed && checking === 'checking') {
    return { mark: 'Being checked', tone: 'working', box: '' };
  }
  if (version === installed && checking === 'failing') {
    return { mark: 'Didn\'t start properly', tone: 'attention', box: '' };
  }
  if (version === installed && checking === 'leaving') {
    return { mark: 'Going back from it', tone: 'muted', box: '' };
  }
  if (version === installed) {
    return { mark: 'Running now', tone: 'done', box: '' };
  }
  const own = (history || []).filter((h) => h.version === version);
  // The newest of what happened to it decides: a version gone back from and later installed again ran here since (the
  // cold reader of P5's re-grade read "went back from it" for a version installed again afterwards).
  const lastEnd = [...own].reverse().find((h) => ['rolled-back', 'left', 'verified', 'returned', 'resumed'].includes(h.outcome));
  const rolled = lastEnd?.outcome === 'rolled-back' ? lastEnd : null;

  if (rolled) {
    const rows = String(rolled.why || '').split(',').filter(Boolean);
    const first = RELEASE_TRACK_ROWS.find((r) => r.id === rows[0]);

    return { mark: 'Went back after 10 min', tone: 'attention', box: `${ first ? first.label : 'One of Workbench\'s services' } didn't start properly, so Workbench went back by itself.` };
  }
  const left = lastEnd?.outcome === 'left' ? lastEnd : null;

  if (left) {
    return { mark: `${ left.by && left.by !== me ? `${ left.by } went` : 'You went' } back from it on ${ releaseUpdatesDate(left.at) }`, tone: 'muted', box: '' };
  }
  const ranAt = [...own].reverse().find((h) => ['verified', 'returned'].includes(h.outcome))?.at || (history || []).find((h) => h.from === version)?.at;

  if (ranAt || (history || []).some((h) => h.from === version)) {
    const after = (history || []).find((h) => h.from === version && Date.parse(h.at) >= Date.parse(ranAt || 0));
    const from = ranAt ? releaseUpdatesDate(ranAt) : '';
    const to = after ? releaseUpdatesDate(after.at) : '';

    return { mark: from && to && from !== to ? `Ran here ${ from } to ${ to }` : to ? `Ran here until ${ to }` : 'Ran here', tone: 'muted', box: '' };
  }
  if (tooNew) {
    return { mark: rancherFloor ? `Needs Rancher ${ rancherFloor } or newer` : 'Needs a newer Rancher', tone: 'muted', box: '' };
  }

  return { mark: 'Not installed here', tone: 'muted', box: '' };
}

/**
 * The releases between two versions, newest first (`from` < v <= `to`), each `{ version, date, summary, body }`, from
 * the bundle's list and the index's annotations, with each release's announcement body when it has one.
 */
export function releaseUpdatesBetween(from, to, { notes = [], index = [], announcements = [] } = {}) {
  const by = new Map();

  for (const n of notes || []) {
    by.set(n.version, { version: n.version, date: n.date, summary: n.summary, body: '', title: '' });
  }
  for (const e of index || []) {
    const had = by.get(e.version);

    by.set(e.version, {
      version: e.version, date: had?.date || String(e.created || '').slice(0, 10), summary: had?.summary || e.summary || '', body: '', title: '',
    });
  }
  for (const a of announcements || []) {
    const had = by.get(a.since);

    if (had) {
      Object.assign(had, { body: a.body || '', title: a.title || '' });
    }
  }

  return [...by.values()]
    .filter((r) => (!from || later(r.version, from)) && (!to || !later(r.version, to)))
    .sort((a, b) => releaseInstallCompare(b.version, a.version))
    .map((r) => ({ ...r, label: releaseUpdatesDate(/T/.test(r.date) ? r.date : `${ r.date }T12:00:00Z`), summary: r.summary || 'No summary was written for this release.' }));
}

// ── The view ────────────────────────────────────────────────────────────────────────────────────────────────

function face(id, label, variant = 'secondary') {
  return { id, label, variant };
}

const DIVIDER = { divider: true };

/** A caret's rows with dividers only between groups that have rows. */
function caretOf(...groups) {
  const out = [];

  for (const g of groups.map((x) => (x || []).filter(Boolean)).filter((x) => x.length)) {
    if (out.length) {
      out.push(DIVIDER);
    }
    out.push(...g);
  }

  return out;
}

/** Under Go back's versions when release-floor.mjs held some back (phase1-design.md, section 7). */
export function releaseUpdatesFloorLine(floor) {
  return `Versions older than ${ floor } aren't offered. Some of your workspaces, Ranchers and previews would stop working on them.`;
}

/**
 * Everything Settings → Dev version and the inbox say, from the facts (release-updates.ts):
 *   role          'admin' or 'member'
 *   owner         the release runner is on (the owner's cluster): its hand-off installs, so nothing is offered
 *   ours          this tab's version; installed: Rancher's (the UIPlugin's), '' unread
 *   pluginSpec    the version the UIPlugin object asks for (administrators), for F13
 *   rancher       Rancher's version, '' unread
 *   repo          `{ read, gone, checkedAt, error, name }`; index: releaseUpdatesFromIndex(), null unread
 *   notes         the bundle's release notes; boot: this bundle's agent boot hash; announcements
 *   record        the install record (release-install.mjs); track: release-track.mjs's keys; pin: the pin's keys
 *   services      the version Dev's services answer as ('' unread), for F9
 *   conversations running conversations on this Rancher, null when unread
 *   tab           this tab's claim id; lastRan: the version this person last ran in this browser
 *   refused       Rancher's answer to this person's press when it said no (F3), or ''
 *   phase         installState.phase; now; origin
 *   migrations    GET /system/migrations' entries (multi-user P2.13), null unread; meRecord: GET /me's answer, null unread
 *   adopted       whose person-adopt's record is, `{ userId, name }`, read once only phase 3's steps are left; null unread
 *   finishSeen    the Finish sheet has been opened once in this browser, so its face stops pulsing
 * Answers `{ state, name, statusText, tone, second, face, caret, blocks, inbox, target, ... }`.
 */
export function releaseUpdatesView(facts) {
  const f = facts || {};
  const now = f.now || Date.now();
  const admin = f.role === 'admin';
  const ours = String(f.ours || '');
  const installed = String(f.installed || '') || ours;
  const index = f.index || null;
  const track = f.track || {
    verify: null, good: '', history: [], listed: [], hold: '', holdBy: '',
  };
  const record = f.record || null;
  const pin = f.pin?.pin ? f.pin : null;
  const verify = track.verify || null;
  const history = track.history || [];
  const failed = releaseUpdatesFailed(history);
  const fits = (e) => releaseUpdatesInRange(f.rancher, e.rancherRange);
  const newer = (index || []).filter((e) => later(e.version, installed));
  const fitting = newer.filter(fits);
  const tooNew = newer.filter((e) => !fits(e));
  const offerable = fitting.filter((e) => !failed.has(e.version));
  const newest = fitting[0] || null;
  const notesFor = (from, to) => releaseUpdatesBetween(from, to, { notes: f.notes, index: index || [], announcements: f.announcements });
  const bootOf = (v) => (index || []).find((e) => e.version === v)?.boot || (v === ours ? f.boot : '');
  const restarts = (to) => {
    const a = bootOf(installed);
    const b = bootOf(to);

    return !a || !b ? null : a !== b;
  };
  // The version an update left ran here, even when nothing before it was recorded (the first install was Rancher's own):
  // it is where Go back goes while the new one is still being checked.
  const leftFrom = !f.owner && record && record.purpose === 'release' && record.version === installed && RELEASE_UPDATES_VERSION.test(String(record.from || '')) ? String(record.from) : '';
  const ranAll = [...new Set([...releaseUpdatesRanHere(history, installed), ...(leftFrom && later(installed, leftFrom) && !failed.has(leftFrom) ? [leftFrom] : [])])]
    .sort((a, b) => releaseInstallCompare(b, a));
  const ranListed = ranAll.filter((v) => !index || index.some((e) => e.version === v));
  // Past phase 1 (release-floor.mjs): once a version this Rancher ran is R1 or later, nothing older than R1 is offered.
  const phase1 = releasePhase1Floor([installed, ...(record?.state === 'installed' ? [record.version] : []), ...history.flatMap((h) => [h.version, h.from])]);
  const ranHere = releasePhase1Keep(ranListed, phase1);
  const floored = ranHere.length < ranListed.length ? releaseUpdatesFloorLine(phase1) : '';
  const oldestListed = index && index.length ? index[index.length - 1].version : '';
  const dropped = index && ranAll.some((v) => !index.some((e) => e.version === v)) && oldestListed ? `Versions older than ${ oldestListed } are no longer on the chart site.` : '';
  const droppedBelow = index && index.length ? index[index.length - 1].version : '';
  const backTo = ranHere[0] || '';
  const who = (by) => (by ? `${ by } paused them` : 'You paused them');
  const view = {
    state:      'current',
    role:       admin ? 'admin' : 'member',
    installed,
    ours,
    name:       `Workbench ${ installed }`,
    statusText: 'Up to date',
    tone:       'done',
    second:     [],
    face:       null,
    caret:      [],
    blocks:     [],
    problem:    null,
    inbox:      null,
    target:     newest ? newest.version : '',
    backTo,
    ranHere,
    droppedBelow,
    dropped,
    floored,
    restarts:   newest ? restarts(newest.version) : null,
  };
  const checked = f.repo?.checkedAt ? `Rancher last checked ${ releaseUpdatesAgo(f.repo.checkedAt, now) }` : '';
  const history_ = { id: 'history', label: 'Version history' };
  const check = { id: 'check', label: 'Check for updates' };
  const goBack = backTo ? { id: 'go-back', label: `Go back to ${ backTo }…`, version: backTo } : null;
  const agentLine = (to, count = f.conversations) => {
    const r = restarts(to);

    if (r === false) {
      return null;
    }
    if (count === null || count === undefined || r === null) {
      return { kind: 'agent', tone: 'attention', icon: 'icon-warning', text: 'This update may restart the agent. Any running conversations will stop; they can be resumed afterwards.' };
    }
    if (!count) {
      return { kind: 'agent', tone: 'muted', icon: 'icon-info', text: 'This update restarts the agent. No conversations are running now.' };
    }

    return {
      kind: 'agent', tone: 'attention', icon: 'icon-warning', text: `This update restarts the agent. ${ count === 1 ? '1 conversation is running now and will stop; it can be resumed afterwards.' : `${ count } conversations are running now and will stop; they can be resumed afterwards.` }`,
    };
  };

  // ── which state ─────────────────────────────────────────────────────────────────────────────────────────
  const claim = record && record.state === 'installing' ? record : null;
  const claimFresh = claim && now - (Date.parse(claim.at) || 0) < RELEASE_INSTALL_STALE_MS;
  const cycleOf = (r) => (r ? r.startedAt : '');
  const vNow = verify && record && (verify.cycle === cycleOf(record) || verify.rollbackCycle === cycleOf(record)) ? verify : (f.owner ? verify : null);
  const vState = vNow ? vNow.state : '';
  const rollbackTo = vNow?.rollback?.to || '';
  const chosen = !!vNow?.rollback?.chosen;
  // "Running" is for the visit that went through the update (the design's 2.2): a page opened after it says "Up to date",
  // with Check for updates as its face (the cold reader of P5's pass 11 looked for it behind What changed).
  const finished = Date.parse(vNow?.finishedAt || '') || 0;
  const recentlyVerified = vState === 'verified' && vNow.version === installed && now - finished < RELEASE_UPDATES_RUNNING_MS && (!f.visitStart || finished >= f.visitStart - 30_000);
  const bundleMissing = admin && record?.state === 'installed' && record.purpose === 'release' && f.pluginSpec === record.version && installed !== record.version && later(record.version, installed) && now - (Date.parse(record.at) || now) > RELEASE_UPDATES_BUNDLE_MS;
  // F9: the pages are older than the services and nothing Dev did explains it (the record names another version); a
  // services version read before a go-back finished is not one (found on p5-fresh right after Resume updates).
  const downgraded = admin && !pin && f.services && later(f.services, installed) && !claim && !['verifying', 'installing', 'rolling-back'].includes(vState)
    && !(record && record.version === installed && record.state === 'installed');
  let state = 'current';

  if (f.refused && admin) {
    state = 'refused';
  } else if (claim && claim.purpose === 'release') {
    state = claim.by === f.tab ? 'installing' : (claimFresh ? 'claim-held' : 'continuing');
  } else if (claim && claim.purpose === 'rollback') {
    state = 'going-back';
  } else if (vState === 'rolling-back') {
    state = admin ? 'going-back' : (claim ? 'going-back' : 'waiting-admin');
  } else if (vState === 'install-failed' && !later(installed, vNow.version) && installed !== vNow.version) {
    state = 'install-timeout';
  } else if (vState === 'rollback-failed') {
    state = record?.purpose === 'rollback' && record.state === 'failed' ? 'rollback-install-failed' : 'rollback-checks-failed';
  } else if (vState === 'unverified') {
    state = 'no-earlier-version';
  } else if (bundleMissing) {
    state = 'bundle-missing';
  } else if (later(installed, ours)) {
    state = 'installed';
  } else if (later(ours, installed)) {
    state = vState === 'rolled-back' || pin ? 'went-back' : 'installed';
  } else if (vState === 'verifying' || (record?.state === 'installed' && record.purpose === 'release' && record.version === installed && !vNow && !f.owner && now - (Date.parse(record.at) || 0) < 2 * 60_000)
    // Services rolling after a go-back are that go-back's, not an update: "Updating to" there flipped to "paused" a
    // moment later in front of the re-grade's cold reader.
    || (f.phase === 'upgrading' && record?.purpose !== 'rollback')) {
    state = !admin && record?.state === 'installed' && !record.loadedAt ? 'member-first' : 'rolling';
  } else if (recentlyVerified && !offerable.length) {
    // "Running" for the rest of the visit, until a newer version is listed: then that is the news.
    state = 'running';
  } else if (downgraded) {
    state = 'downgraded-outside';
  } else if (track.hold === 'choice' && pin) {
    state = admin ? 'paused' : 'member-paused';
  } else if (pin || (vState === 'rolled-back' && !chosen)) {
    state = admin ? 'went-back' : (pin ? 'member-paused' : 'current');
  } else if (fitting.length && !f.owner) {
    state = admin ? 'available' : 'member-available';
  } else if (fitting.length && f.owner) {
    state = admin ? 'available' : 'member-available';
  }
  // Multi-user P2.13 part 3: a step of an update that is not applied, any phase's, is the news in place of being up to
  // date or an update offered, for administrators. It never interrupts an install, a roll or a go-back (design review R2-S8).
  const finishLeft = admin && finishUpdateLeft(f.migrations);

  if (finishLeft && ['current', 'running', 'available'].includes(state)) {
    state = 'finish';
  }
  if (!admin && ['claim-held', 'continuing', 'installing', 'refused', 'install-timeout', 'rollback-install-failed', 'rollback-checks-failed', 'no-earlier-version', 'bundle-missing', 'downgraded-outside'].includes(state)) {
    state = 'current';
  }
  view.state = state;

  // ── the head row and the blocks ─────────────────────────────────────────────────────────────────────────
  const caretUsual = (...extra) => caretOf(extra, [check, history_], [goBack]);
  const failingRows = Object.entries(vNow?.failedRows || vNow?.rows || {}).filter(([, r]) => !r.ok);
  const plainRows = (version, old) => failingRows.map(([id, r]) => ({
    id, what: releaseUpdatesRowFailure(id, version, old, r.reason || r.message), quote: r.message || r.said || '',
  }));
  const firstFailure = () => {
    const [first] = failingRows;

    return first ? releaseUpdatesShortFailure(first[0], first[1].reason || first[1].message, rollbackTo) : 'one of Workbench\'s services didn\'t start';
  };

  view.second = [checked].filter(Boolean);
  // After an update's Finish, in R1: its Undo, which opens the Finish sheet in its Undo state (design 2.1). Offered until
  // the next version is installed (M7), so with one available too, after Version history as when there is none.
  const undoFinish = admin && finishUpdateUndoable(f.migrations) ? { id: 'finish-undo', label: 'Undo finishing the update…' } : null;

  switch (state) {
  case 'current': {
    view.statusText = tooNew.length && !fitting.length ? 'Up to date for this Rancher' : 'Up to date';
    view.tone = 'done';
    if (admin) {
      view.face = face('check', 'Check for updates');
      view.caret = caretOf([history_, undoFinish], [goBack]);
    }
    break;
  }
  case 'finish': {
    view.form = finishUpdateFormFrom(f.migrations, f.meRecord);
    // Phase 3's form names whose agent it is (its design review 6.4): the viewer's own when GET /me says they are the
    // adopted person and the record is unread.
    const words = finishUpdateVersion(view.form, installed, {
      person: f.adopted || null, mine: f.adopted ? f.adopted.userId === String(f.meRecord?.userId || '') : f.meRecord?.adopted === true,
    });

    view.statusText = words.status;
    view.tone = 'attention';
    view.blocks.push({
      kind: 'status', state: 'warn', text: words.text, fix: words.fix, id: 'finish',
    });
    if (fitting.length) {
      view.blocks.push({ kind: 'note', text: words.newer });
    }
    view.face = face('finish', words.face.label, 'primary');
    view.pulse = !f.finishSeen;
    view.caret = caretUsual();
    break;
  }
  case 'available':
  case 'member-available': {
    const range = notesFor(installed, newest.version);

    view.statusText = `${ newest.version } is available`;
    view.tone = 'working';
    view.blocks.push({ kind: 'releases', label: range.length > 1 ? `What ${ range.length } releases change` : `What ${ newest.version } changes`, releases: range });
    if (admin) {
      view.blocks.push({ kind: 'note', text: `Installs in ${ releaseUpdatesAbout(RELEASE_UPDATES_TYPICAL.installMs) }; pages keep working.` });
      const agent = agentLine(newest.version);

      if (agent) {
        view.blocks.push(agent);
      }
      view.face = face('update', `Update to ${ newest.version }`, 'primary');
      view.caret = caretOf([{ id: 'not-now', label: 'Not now' }, check, history_, undoFinish], [goBack]);
    } else {
      view.blocks.push({ kind: 'note', text: 'A Rancher administrator can install it.' });
      view.face = face('copy-available', 'Copy a note for your administrator');
    }
    break;
  }
  case 'installing':
  case 'continuing':
  case 'claim-held': {
    const target = claim.version;
    const since = Date.parse(claim.startedAt) || now;

    view.statusText = `Installing ${ target }`;
    view.tone = 'working';
    if (state === 'claim-held') {
      view.blocks.push({
        kind: 'status', state: 'running', text: `Another administrator's page is installing ${ target } (started ${ releaseUpdatesDuration(now - since) } ago).`, fix: 'There is nothing to press. This page follows along.', id: 'claim-held',
      });
    } else {
      view.blocks.push({
        kind: 'status', state: 'running', text: state === 'continuing' ? 'Continuing an install another page started.' : `Installing Workbench ${ target }…`, sub: `${ releaseUpdatesDuration(now - since) }, usually ${ releaseUpdatesAbout(RELEASE_UPDATES_TYPICAL.installMs) }`,
      });
      view.blocks.push({ kind: 'note', text: 'You can leave this page.' });
      view.face = face('update', `Update to ${ target }`, 'primary');
      view.busy = true;
    }
    break;
  }
  case 'installed': {
    view.statusText = `${ installed } is installed`;
    view.tone = 'working';
    view.blocks.push({
      kind: 'status', state: 'ok', text: `Workbench ${ installed } is installed. Reload this page to use it.`, sub: admin && record?.version === installed && record.state === 'installed' ? `Installed in ${ releaseUpdatesDuration((Date.parse(record.at) || now) - (Date.parse(record.startedAt) || now)) }.` : '',
    });
    view.face = face('reload', 'Reload page', 'primary');
    view.caret = caretOf([{ id: 'changed', label: 'What changed' }]);
    break;
  }
  case 'rolling':
  case 'member-first': {
    const version = installed;

    view.statusText = `Updating to ${ version }`;
    view.tone = 'working';
    if (state === 'member-first') {
      view.blocks.push({ kind: 'status', state: 'info', text: `Workbench ${ version } is installed. Its services finish updating the next time an administrator opens Workbench.`, fix: 'Copy a note for your administrator; it says which page to open.' });
      view.face = face('copy-member-first', 'Copy a note for your administrator');
    } else if (!admin) {
      const slowNow = releaseUpdatesRollBlock({
        verify: vNow, record, version, old: record?.from || '', now, slow: f.preview === 'rolling-slow',
      }).rows.some((r) => r.status === 'slow');

      view.lateMember = slowNow ? 'Workbench\'s services are taking longer than usual to update.' : '';
      view.lateMemberFix = `If they haven't started ten minutes after the update, Workbench goes back to ${ record?.from || 'the earlier version' } by itself.`;
      view.blocks.push(slowNow ? {
        kind: 'status', state: 'warn', text: view.lateMember, fix: view.lateMemberFix,
      } : { kind: 'status', state: 'running', text: 'Workbench is updating its services, so actions may pause for a few seconds.' });
    } else {
      const from = record?.from || vNow?.from || '';
      const unchanged = [
        ...(from && bootOf(from) && bootOf(version) && bootOf(from) === bootOf(version) ? ['agent'] : []),
        ...((f.stampedOnly || []).includes('external-services-api') ? ['extApi'] : []),
      ];
      const roll = releaseUpdatesRollBlock({
        verify: vNow, record, version, old: record?.from || '', now, slow: f.preview === 'rolling-slow', unchanged,
      });
      const lateRow = roll.rows.find((r) => r.status === 'slow');
      const loaded = Date.parse(record?.loadedAt || vNow?.install?.loadedAt || '') || 0;
      const deadline = Date.parse(vNow?.deadline || '') || (loaded ? loaded + RELEASE_UPDATES_CHECK_MS : 0);

      // Past twice its usual time, the late service and the way out come first, above the rows (gap 3 of P5's pass 11).
      if (lateRow) {
        view.late = releaseUpdatesLate(lateRow.id, {
          version, old: record?.from || '', reason: lateRow.reason, back: backTo, left: deadline ? deadline - now : RELEASE_UPDATES_CHECK_MS,
        });
        view.tone = 'attention';
        view.blocks.push({
          kind: 'status', state: 'warn', text: view.late.text, quote: lateRow.message || '', fix: view.late.fix, id: 'late',
        });
        // One instruction: the late line above says what to do, so the row does not add "It may still finish".
        roll.rows = roll.rows.map((r) => (r.status === 'slow' ? { ...r, under: '' } : r));
      }
      view.blocks.push(roll);
    }
    // Going back is one press away once a service is late: a person facing a broken version need not wait the ten
    // minutes the checks allow (gap 1 of P5's pass 11), and the sheet says what it does before anything happens. Not
    // during a roll that is going as usual: the re-grade's cold reader read a red Go back beside "1 of 4 updated" as a
    // sign the update had failed.
    if (admin && backTo && view.late) {
      view.face = { ...face('go-back', `Go back to ${ backTo }…`, 'danger'), version: backTo };
      view.caret = caretOf([history_]);
    }
    break;
  }
  case 'running': {
    view.statusText = 'Running';
    view.tone = 'done';
    const took = (Date.parse(vNow.finishedAt) || now) - (Date.parse(record?.startedAt || vNow.startedAt) || now);

    view.second = [`Updated ${ releaseUpdatesAgo(vNow.finishedAt, now) }, in ${ releaseUpdatesDuration(took) }`, checked].filter(Boolean);
    view.blocks.push({ kind: 'status', state: 'ok', text: `Workbench ${ installed } is running.`, strong: true });
    if (vNow.from && bootOf(vNow.from) && bootOf(installed) && bootOf(vNow.from) !== bootOf(installed)) {
      view.blocks.push({ kind: 'agent', tone: 'muted', icon: 'icon-info', text: 'The agent restarted. Conversations that were running stopped; open one to resume it.' });
    }
    if (admin) {
      view.face = face('changed', 'What changed');
      view.caret = caretUsual(undoFinish);
    } else {
      view.face = face('changed', 'What changed');
    }
    break;
  }
  case 'going-back':
  case 'waiting-admin': {
    const to = rollbackTo || claim?.version || '';
    const left = vNow?.version || claim?.from || ours;

    view.statusText = 'Going back';
    view.tone = 'attention';
    if (state === 'waiting-admin') {
      view.blocks.push({ kind: 'status', state: 'info', text: `Workbench ${ left } didn't start properly. Going back to ${ to } finishes when an administrator opens Workbench.`, fix: 'Copy a note for your administrator; it says which page to open.' });
      view.face = face('copy-going-back', 'Copy a note for your administrator');
    } else if (!admin) {
      view.blocks.push({ kind: 'status', state: 'running', text: `Workbench is going back to ${ to }. Pages may pause for a minute.` });
    } else {
      view.blocks.push(releaseUpdatesBackBlock({
        verify: vNow, record, to, left, chosen: chosen || (!vNow && claim?.purpose === 'rollback'), rows: plainRows(left, to), now, ours,
      }));
    }
    // Installed back, and this tab still runs the version left: its reload is what puts the services back.
    if (record?.purpose === 'rollback' && record.version === to && record.state === 'installed' && ours !== to && later(ours, to)) {
      view.blocks.push({ kind: 'status', state: 'info', text: `Workbench ${ to } is installed again. Reload this page to use it.` });
      view.face = face('reload', 'Reload page', 'primary');
    }
    break;
  }
  case 'went-back': {
    const to = installed;
    const left = vNow?.version || (later(ours, installed) ? ours : '');

    view.statusText = 'Updates are paused';
    view.tone = 'attention';
    view.second = [`Since ${ releaseUpdatesAgo(pin?.at || vNow?.finishedAt, now).replace(/ ago$/, ' ago').replace(/^on /, '') }`, checked].filter(Boolean);
    if (!admin) {
      view.blocks.push({ kind: 'status', state: 'warn', text: `Workbench went back to ${ to }.` });
      if (later(ours, installed)) {
        view.face = face('reload', 'Reload page', 'primary');
      }
      break;
    }
    const why = left ? `Workbench went back to ${ to } because ${ left } didn't start properly: ${ firstFailure() }.` : `Workbench went back to ${ to }.`;
    const [raw] = plainRows(left, to);

    view.blocks.push({
      kind: 'status', state: 'warn', text: why, quote: raw ? raw.quote : '', fix: 'Updates are paused. A newer version will be offered when it is published.', id: 'went-back',
    });
    if (bootOf(left) && bootOf(to) && bootOf(left) !== bootOf(to)) {
      view.blocks.push({ kind: 'agent', tone: 'muted', icon: 'icon-info', text: 'The agent restarted. Conversations that were running stopped; open one to resume it.' });
    }
    // Resume updates is in the caret here: what it does, said where the pause is.
    view.blocks.push({ kind: 'note', text: RELEASE_UPDATES_RESUME_NOTE });
    // A version newer than this one that did not fail is offered as usual; installing it ends the pause (U26).
    const offer = offerable[0];

    if (offer && !later(ours, installed)) {
      const range = notesFor(installed, offer.version);

      view.blocks.push({ kind: 'releases', label: range.length > 1 ? `What ${ range.length } releases change` : `What ${ offer.version } changes`, releases: range });
      view.blocks.push({ kind: 'note', text: `${ offer.version } did not fail here. Installing it ends the pause; if it doesn't start properly, Workbench goes back to ${ installed } by itself.` });
      const agent = agentLine(offer.version);

      if (agent) {
        view.blocks.push(agent);
      }
      view.target = offer.version;
    }
    view.face = later(ours, installed) ? face('reload', 'Reload page', 'primary') : offer ? { ...face('update', `Update to ${ offer.version }`, 'primary'), version: offer.version } : face('check', 'Check for updates');
    view.caret = caretOf([left ? { id: 'try-again', label: `Try ${ left } again`, version: left } : null, { id: 'resume', label: 'Resume updates' }, later(ours, installed) || offer ? check : null, history_, undoFinish], [ranHere.find((v) => v !== to) ? { id: 'go-back', label: `Go back to ${ ranHere.find((v) => v !== to) }…`, version: ranHere.find((v) => v !== to) } : null]);
    break;
  }
  case 'paused':
  case 'member-paused': {
    view.statusText = 'Updates are paused';
    view.tone = 'attention';
    const leftFrom = [...history].reverse().find((h) => h.outcome === 'left');
    const since = releaseUpdatesDate(pin?.at || leftFrom?.at || '');

    view.second = [
      `Since ${ since || 'today' }: ${ track.holdBy && track.holdBy !== f.me ? `${ track.holdBy } went` : 'you went' } back${ leftFrom ? ` from ${ leftFrom.version }` : '' }`,
      newest ? `${ newest.version } is available` : '',
    ].filter(Boolean);
    if (state === 'member-paused') {
      view.second = [`Updates are paused on ${ installed }.`];
      break;
    }
    view.blocks.push({ kind: 'note', text: `Workbench stays on ${ installed } until you press Resume updates.` });
    view.blocks.push({ kind: 'note', text: RELEASE_UPDATES_RESUME_NOTE });
    view.face = face('resume', 'Resume updates', 'primary');
    view.caret = caretOf([newest ? { id: 'update', label: `Update to ${ newest.version }`, version: newest.version } : null, check, history_, undoFinish]);
    view.pausedBy = who(track.holdBy);
    break;
  }
  case 'refused': {
    view.statusText = 'Not updated';
    view.tone = 'error';
    view.problem = releaseUpdatesFailure('refused', { version: f.refusedVersion || (newest ? newest.version : ''), installed, quote: f.refused });
    view.face = face('copy-refused', 'Copy a note for your administrator');
    view.caret = caretOf([{ id: 'update', label: 'Try again', version: f.refusedVersion || (newest ? newest.version : '') }]);
    break;
  }
  default: {
    // F4, F6, F7, F8, F9, F13: the failure is the block, its face the fix.
    const p = releaseUpdatesFailure(state, {
      version: vNow?.version || record?.version || '', installed, to: rollbackTo || (record?.purpose === 'rollback' ? record.version : ''), quote: vNow?.install?.why || record?.why || '', rows: plainRows(vNow?.version || '', rollbackTo), newer: newest && newest.version !== vNow?.version ? newest.version : '', services: f.services, old: installed, failingRow: failingRows[0]?.[0] || '',
    });

    view.statusText = p.status;
    view.tone = p.tone === 'warn' ? 'attention' : 'error';
    view.problem = p;
    view.face = p.face;
    view.caret = p.caret;
  }
  }

  // ── the Settings-only lines: F1, F2, F11 ───────────────────────────────────────────────────────────────────
  if (admin && !view.problem) {
    if (f.repo?.gone) {
      view.problem = releaseUpdatesFailure('repo-gone', { installed });
      if (['current'].includes(state)) {
        view.face = view.problem.face;
        view.caret = view.problem.caret;
      }
    } else if (f.repo?.error) {
      view.problem = releaseUpdatesFailure('repo-unreachable', { installed, quote: f.repo.error, ago: releaseUpdatesAgo(f.repo.failedAt || f.repo.checkedAt, now) });
    } else if (tooNew.length && !fitting.length && state === 'current') {
      view.problem = releaseUpdatesFailure('too-old-rancher', {
        installed, version: tooNew[0].version, floor: releaseUpdatesRancherFloor(tooNew[0].rancherRange), rancher: String(f.rancher || '').replace(/^v/, '').split('.').slice(0, 2).join('.'),
      });
    }
  }

  // Version history (U24, the design's 2.6): the last 30 releases this page knows, each marked by what it did here.
  const floor = tooNew[0] ? releaseUpdatesRancherFloor(tooNew[0].rancherRange) : '';

  const goingFrom = ['going-back', 'waiting-admin'].includes(state) && installed !== (rollbackTo || claim?.version);
  const checking = ['rolling', 'member-first'].includes(state) ? 'checking' : goingFrom ? (chosen || claim?.purpose === 'rollback' && !vNow ? 'leaving' : 'failing') : '';

  view.history = releaseUpdatesBetween('', '', { notes: f.notes, index: index || [], announcements: f.announcements }).slice(0, 30).map((r) => {
    const m = releaseUpdatesMark(r.version, {
      history, installed, tooNew: tooNew.some((e) => e.version === r.version), rancherFloor: floor, me: f.me || '', checking,
    });

    return {
      ...r, mark: [r.label, m.mark].filter(Boolean).join(' · '), markTone: m.tone, box: m.box, body: r.body,
    };
  });

  view.inbox = releaseUpdatesInbox(view, {
    admin, owner: !!f.owner, newest: offerable[0] || null, installed, ours, verify: vNow, track, record, lastRan: f.lastRan || '', notesFor, agentLine, pin, firstFailure, chosen, me: f.me || '',
  });

  return view;
}

/** The service roll (the design's 2.3): four rows, a counter and a bar. */
export function releaseUpdatesRollBlock({
  verify = null, record = null, version, now = Date.now(), slow = false, unchanged = [],
}) {
  const start = Date.parse(record?.loadedAt || verify?.install?.loadedAt || '') || now;
  // Only this version's checks: the rows of the version before it say nothing about this one.
  const own = verify && verify.version === version ? verify : null;
  const rows = RELEASE_TRACK_ROWS.map((row) => {
    const r = own?.rows?.[row.id] || {};
    const typical = RELEASE_UPDATES_TYPICAL.rows[row.id];
    const running = now - start;

    // A service this update did not change (the same agent boot, or the same code under a new version stamp): said
    // so, muted, never a green "Updated · took 0 s" for a restart that did not happen.
    if (r.ok && unchanged.includes(row.id)) {
      return { ...row, status: 'same', words: 'No change needed' };
    }
    if (r.ok) {
      return {
        ...row, status: 'ready', words: `Updated · took ${ releaseUpdatesDuration((Date.parse(r.doneAt) || now) - start) }`,
      };
    }
    if (slow || running > Math.max(typical * 2, RELEASE_UPDATES_LATE_MIN_MS)) {
      return {
        ...row, status: 'slow', words: `Taking longer than usual · ${ releaseUpdatesDuration(running) }, usually ${ releaseUpdatesDuration(typical) }`, under: `It may still finish. Open ${ row.object } to see what it is waiting for.`, reason: r.reason || '', message: r.message || '',
      };
    }

    return {
      ...row, status: 'running', words: `Restarting · ${ releaseUpdatesDuration(running) }, usually ${ releaseUpdatesDuration(typical) }`,
    };
  });
  const done = rows.filter((r) => ['ready', 'same'].includes(r.status)).length;

  return {
    kind:     'rows',
    title:    'Updating Workbench\'s services…',
    counter:  `${ done } of ${ rows.length } updated`,
    elapsed:  `${ releaseUpdatesDuration(now - start) } so far, usually ${ releaseUpdatesAbout(RELEASE_UPDATES_TYPICAL.rollMs) }`,
    progress: done / rows.length,
    rows,
    foot:     'Some actions wait until this finishes.',
  };
}

/** Going back (the design's 2.4): the failed row first, the install back, then each service. */
export function releaseUpdatesBackBlock({
  verify = null, record = null, to, left, chosen = false, rows = [], now = Date.now(), ours = '',
}) {
  const started = Date.parse(verify?.rollback?.at || record?.startedAt || '') || now;
  const installing = record?.purpose === 'rollback' && record.version === to ? record : null;
  const out = [];

  if (!chosen) {
    const first = rows[0];

    out.push({
      id: 'failed', label: first ? first.what.split(':')[0].replace(/ didn't start on .*/, '') : 'Workbench', status: 'failed', words: 'Didn\'t start', failure: { what: first ? first.what : `Workbench ${ left } didn't start properly.`, quote: first ? first.quote : '', fix: installing?.state === 'installed' ? `Workbench ${ to } is installed again: reload this page to finish going back.` : `Workbench is going back to ${ to } by itself. There is nothing to press.` },
    });
  }
  out.push({
    id: 'install-back', label: `Install ${ to } again`, status: installing?.state === 'installed' ? 'ready' : installing ? 'running' : 'pending', words: installing?.state === 'installed' ? `Done · took ${ releaseUpdatesDuration((Date.parse(installing.at) || now) - (Date.parse(installing.startedAt) || now)) }` : installing ? `Installing · ${ releaseUpdatesDuration(now - (Date.parse(installing.startedAt) || now)) }` : 'Waiting',
  });
  const back = verify?.state === 'rolling-back' && installing?.state === 'installed' ? verify?.rows || {} : {};

  for (const row of RELEASE_TRACK_ROWS) {
    const r = back[row.id];

    // Installed back while this page still runs the version left: the reload is what puts a service back, so it waits
    // for that, rather than counting time as if it were under way (the re-grade's cold reader did not know which).
    const waitsForReload = installing?.state === 'installed' && ours && ours !== to;

    out.push({
      ...row, status: r?.ok ? 'ready' : waitsForReload ? 'pending' : installing?.state === 'installed' ? 'running' : 'pending', words: r?.ok ? `Back on ${ to }` : waitsForReload ? 'Goes back when this page reloads' : installing?.state === 'installed' ? `Going back to ${ to } · ${ releaseUpdatesDuration(now - (Date.parse(installing.at) || now)) }` : 'Waiting',
    });
  }
  const done = out.filter((r) => r.status === 'ready').length;

  return {
    kind:     'rows',
    title:    chosen ? `Going back to ${ to }…` : `Workbench ${ left } didn't start properly, so this Rancher is going back to ${ to }.`,
    counter:  `${ done } of ${ out.length - (chosen ? 0 : 1) } done`,
    elapsed:  `${ releaseUpdatesDuration(now - started) } so far`,
    progress: done / Math.max(1, out.length - (chosen ? 0 : 1)),
    rows:     out,
    foot:     '',
  };
}

/**
 * The thirteen failures (the design's section 5), each `{ id, status, tone, text, quote, fix, face, caret }`: the
 * sentence, Rancher's own words as a quote (never the sentence), and the fix, always last.
 */
export function releaseUpdatesFailure(id, p = {}) {
  const v = p.version || 'the new version';
  const old = p.installed || p.old || 'the earlier version';
  const copy = { id: 'copy-details', label: 'Copy the details' };
  const ext = { id: 'open-extensions', label: 'Open Extensions in Rancher' };
  const repos = { id: 'open-repositories', label: 'Open Repositories in Rancher' };
  const history = { id: 'history', label: 'Version history' };
  const row = RELEASE_TRACK_ROWS.find((r) => r.id === p.failingRow) || RELEASE_TRACK_ROWS[0];

  switch (id) {
  case 'repo-unreachable':
    return {
      id, status: 'Up to date', tone: 'warn', text: `Rancher couldn't reach the chart site when it last checked (${ p.ago || 'recently' }).`, quote: p.quote || '', fix: `Workbench keeps running on ${ old }. Press Check for updates to try again.`, face: face('check', 'Check for updates'), caret: caretOf([repos, history]),
    };
  case 'repo-gone':
    return {
      id, status: 'Can\'t check for updates', tone: 'warn', text: 'The chart repository Workbench was installed from is no longer in Rancher, so Workbench can\'t see new versions.', quote: '', fix: `Workbench keeps running on ${ old }. Add it again: Extensions in Rancher, the ⋮ menu at the top right, Manage Repositories, Add Repository.`, face: face('open-repositories', 'Open Repositories in Rancher'), caret: caretOf([{ id: 'check', label: 'Check again' }, history]),
    };
  case 'refused':
    return {
      id, status: 'Not updated', tone: 'error', text: 'Rancher refused the update for your account.', quote: p.quote || '', fix: 'Nothing changed. Ask a Rancher administrator to install it.', face: face('copy-refused', 'Copy a note for your administrator'), caret: caretOf([{ id: 'update', label: 'Try again', version: p.version }]),
    };
  case 'install-timeout':
    return {
      id, status: 'Not updated', tone: 'error', text: `Workbench ${ v } couldn't be installed, so this Rancher stays on ${ old }.`, quote: p.quote || '', fix: 'Nothing changed. Press Try again.', face: face('update', 'Try again', 'primary'), caret: caretOf([ext, copy]), version: p.version,
    };
  case 'checks-failed': {
    const rows = p.rows && p.rows.length ? p.rows : [{ what: releaseUpdatesRowFailure(row.id, v, old, 'CrashLoopBackOff'), quote: p.quote || '' }];

    return {
      id, status: 'Going back', tone: 'error', text: rows[0].what, quote: rows[0].quote, fix: `Workbench is going back to ${ p.to || old } by itself. There is nothing to press.`, face: null, caret: [],
    };
  }
  case 'rollback-install-failed':
    return {
      id, status: 'Couldn\'t go back', tone: 'error', text: `Workbench couldn't go back to ${ p.to || old } by itself.`, quote: p.quote || '', fix: `Workbench's services are on ${ p.to || old } and keep working; the pages are still ${ v }. Press Try again, or open Extensions in Rancher and choose Downgrade from the ⋮ on the Workbench card, then version ${ p.to || old }.`, face: face('retry-back', 'Try again', 'primary'), caret: caretOf([ext, copy]), version: p.to,
    };
  case 'rollback-checks-failed':
    return {
      id, status: 'Needs a look', tone: 'error', text: `Workbench went back to ${ p.to || old }, but ${ row.label } still isn't healthy.`, quote: (p.rows && p.rows[0] && p.rows[0].quote) || p.quote || '', fix: `${ RELEASE_UPDATES_STILL_WORKS[row.id] } Open ${ row.object } in Rancher to see why, then press Check again.`, face: face('recheck', 'Check again', 'primary'), caret: caretOf([{ id: 'open-object', label: `Open ${ row.object } in Rancher`, object: row }, copy]),
    };
  case 'no-earlier-version':
    return {
      id, status: 'Needs a look', tone: 'error', text: `Workbench ${ v } didn't start properly, and there is no earlier version on the chart site to go back to.`, quote: (p.rows && p.rows[0] ? `${ p.rows[0].what.split(':')[0] }: ${ p.rows[0].quote }` : p.quote) || '', fix: p.newer ? `Press Update to ${ p.newer }, which is newer, or Try again from the menu.` : 'Press Try again.', face: p.newer ? face('update', `Update to ${ p.newer }`, 'primary') : face('recheck', 'Try again', 'primary'), caret: caretOf([p.newer ? { id: 'recheck', label: 'Try again' } : null, { id: 'open-object', label: `Open ${ row.object } in Rancher`, object: row }, copy]), version: p.newer || '',
    };
  case 'downgraded-outside':
    return {
      id, status: 'Needs a choice', tone: 'warn', text: `This Rancher's Workbench pages are ${ old } but its services are ${ p.services || v }.`, quote: '', fix: `Nothing changes until you choose. Finish going back to ${ old }, or return to ${ p.services || v } from the menu.`, face: face('finish-back', `Finish going back to ${ old }`, 'danger'), caret: caretOf([{ id: 'update', label: `Return to ${ p.services || v }`, version: p.services || v }]), version: old,
    };
  case 'waiting-admin':
    return {
      id, status: 'Going back', tone: 'info', text: `Workbench ${ v } didn't start properly. Going back to ${ p.to || old } finishes when an administrator opens Workbench.`, quote: '', fix: 'Copy a note for your administrator; it says which page to open.', face: face('copy-going-back', 'Copy a note for your administrator'), caret: [],
    };
  case 'too-old-rancher':
    return {
      id, status: 'Up to date for this Rancher', tone: 'info', text: `Workbench ${ v } needs Rancher ${ p.floor || 'a newer version' } or newer. This is ${ p.rancher || 'an older one' }, so Workbench stays on ${ old }.`, quote: '', fix: 'Upgrade Rancher to get it.', face: face('check', 'Check for updates'), caret: caretOf([history]),
    };
  case 'claim-held':
    return {
      id, status: `Installing ${ v }`, tone: 'info', text: `Another administrator's page is installing ${ v } (started ${ p.ago || 'a moment ago' }).`, quote: '', fix: 'There is nothing to press. This page follows along.', face: null, caret: [],
    };
  case 'bundle-missing':
    return {
      id, status: 'Not loaded', tone: 'error', text: `Workbench ${ v } is installed, but Rancher couldn't download it.`, quote: p.quote || '', fix: `This page still runs ${ old } and Workbench keeps working. Press Go back to ${ old } to clear the mismatch; the update is offered again afterwards.`, face: face('bundle-back', `Go back to ${ old }`), caret: caretOf([{ id: 'update', label: 'Try the download again', version: p.version }, ext, copy]), version: old,
    };
  default:
    return null;
  }
}

/**
 * The one inbox item about versions (U36, the design's 1.1 and 1.2), id `dev-version`, or null: what the person can
 * act on, or must know, now. `group` decides the bell: only F4, F6, F7, F8, F9 and F13 need you (U38).
 */
export function releaseUpdatesInbox(view, ctx) {
  const {
    admin, owner, newest, installed, ours, verify, track, record, lastRan, notesFor, agentLine, firstFailure,
  } = ctx;
  // News about the version pulses the bell but is never counted on it; only a failure that needs a press is (U38).
  const item = (o) => ({
    id: 'dev-version', group: 'fyi', dismissible: true, declineInCaret: true, at: '', details: '', notes: '', menu: [], quiet: true, ...o,
  });
  const fixOf = (p) => `${ p.text } ${ p.fix }`;

  switch (view.state) {
  case 'finish': {
    // Needs you (multi-user P2.13 part 3, design 2.1): the one step an administrator presses, counted on the bell.
    const words = finishUpdateVersion(view.form, installed);

    return item({
      group: 'needs', quiet: false, dismissible: false, declineInCaret: false, title: words.bell, action: { id: 'finish', label: words.face.label }, fp: `finish:${ view.form }:${ installed }`,
    });
  }
  case 'available': {
    if (!admin || owner || !newest) {
      return null;
    }
    const range = notesFor(installed, newest.version);
    const agent = agentLine(newest.version);

    return item({
      title:     range.length > 1 ? `Workbench ${ newest.version } is available. ${ range.length } releases since ${ installed }. The newest: ${ range[0].summary }` : `Workbench ${ newest.version } is available. ${ range[0]?.summary || '' }`.trim(),
      strong:    `Workbench ${ newest.version } is available.`,
      sub:       agent ? agent.text : '',
      subTone:   agent ? agent.tone : '',
      action:    { id: 'update', label: 'Update', version: newest.version },
      menu:      [{ id: 'changed', label: 'What changed' }, DIVIDER, { id: 'dismiss', label: 'Not now' }],
      fp:        `available:${ newest.version }`,
      version:   newest.version,
    });
  }
  case 'installing':
  case 'continuing':
  case 'claim-held':
    return admin ? item({
      title: view.state === 'claim-held' ? view.blocks[0].text : `Installing Workbench ${ record.version }…`, spinner: true, dismissible: false, action: null, fp: `installing:${ record.version }`,
    }) : null;
  case 'installed':
    return item({
      title: `Workbench ${ installed } is installed. Reload this page to use it.`, strong: `Workbench ${ installed } is installed.`, action: { id: 'reload', label: 'Reload page' }, menu: [{ id: 'changed', label: 'What changed' }, DIVIDER, { id: 'dismiss', label: 'Dismiss' }], fp: `reload:${ installed }`,
    });
  case 'rolling':
    // A late service is news of its own: the item says what and why, with the way out as its face, and its new
    // fingerprint pulses the bell again. It is still not counted (U38): the checks go back by themselves.
    if (view.late && admin) {
      // The whole of it, the fix last: the version item wraps rather than cutting at two lines (InboxPanel).
      return item({
        title: `${ view.late.text } ${ view.late.fix }`, strong: view.late.text, icon: 'icon-warning', tone: 'attention', dismissible: false, action: view.face?.id === 'go-back' ? { ...view.face } : { id: 'show-progress', label: 'Show progress' }, menu: view.face?.id === 'go-back' ? [{ id: 'show-progress', label: 'Show progress' }] : [], fp: `rolling-late:${ installed }`,
      });
    }
    if (view.lateMember) {
      return item({
        title: `${ view.lateMember } ${ view.lateMemberFix }`, icon: 'icon-warning', tone: 'attention', dismissible: false, action: null, fp: `rolling-late:${ installed }`,
      });
    }

    return item({
      title: admin ? 'Updating Workbench\'s services…' : 'Workbench is updating its services, so actions may pause for a few seconds.', spinner: true, dismissible: false, action: admin ? { id: 'show-progress', label: 'Show progress' } : null, fp: `rolling:${ installed }`,
    });
  case 'member-first':
    return item({
      title: `Workbench ${ installed } is installed. Its services finish updating the next time an administrator opens Workbench.`, strong: `Workbench ${ installed } is installed.`, action: { id: 'copy-member-first', label: 'Copy a note for your administrator' }, fp: `member-first:${ installed }`,
    });
  case 'running':
  case 'current': {
    // After an update: "Dev X is installed." with What changed, until dismissed (U22, U37).
    if (!lastRan || !later(ours, lastRan) || ours !== installed) {
      return null;
    }
    const range = notesFor(lastRan, ours);

    return item({
      title: `Workbench ${ ours } is installed. ${ range[0]?.summary || '' }`.trim(), strong: `Workbench ${ ours } is installed.`, icon: 'icon-checkmark', action: { id: 'changed', label: 'What changed' }, menu: [{ id: 'dismiss', label: 'Dismiss' }], fp: `installed:${ ours }`, from: lastRan,
    });
  }
  case 'going-back': {
    const to = verify?.rollback?.to || record?.version || installed;
    const back = record?.purpose === 'rollback' && record.version === to && record.state === 'installed' && later(ours, to);

    if (back) {
      return item({
        title: `Workbench ${ to } is installed again. Reload this page to use it.`, strong: `Workbench ${ to } is installed again.`, action: { id: 'reload', label: 'Reload page' }, dismissible: false, fp: `going-back-reload:${ to }`,
      });
    }

    return item({
      title: admin ? `Workbench ${ verify?.version || ours } didn't start properly, so this Rancher is going back to ${ to }.` : `Workbench is going back to ${ to }. Pages may pause for a minute.`, spinner: true, dismissible: false, action: admin ? { id: 'show-progress', label: 'Show progress' } : null, fp: `going-back:${ to }`,
    });
  }
  case 'waiting-admin':
    return item({
      title: `Workbench ${ verify?.version || ours } didn't start properly. Going back to ${ verify?.rollback?.to || installed } finishes when an administrator opens Workbench.`, action: { id: 'copy-going-back', label: 'Copy a note for your administrator' }, fp: `waiting-admin:${ verify?.rollback?.to || '' }`,
    });
  case 'went-back': {
    const left = verify?.version || (later(ours, installed) ? ours : '');
    const reload = later(ours, installed);

    // A newer version that did not fail is offered as any other; the failed one never is (U26).
    if (admin && !owner && !reload && newest) {
      const range = notesFor(installed, newest.version);

      return item({
        title: `Workbench ${ newest.version } is available. ${ range[0]?.summary || '' }`.trim(), strong: `Workbench ${ newest.version } is available.`, action: { id: 'update', label: 'Update', version: newest.version }, menu: [{ id: 'changed', label: 'What changed' }, DIVIDER, { id: 'dismiss', label: 'Not now' }], fp: `available:${ newest.version }`, version: newest.version,
      });
    }

    if (!admin) {
      return reload ? item({
        title: `Workbench went back to ${ installed }.`, strong: `Workbench went back to ${ installed }.`, action: { id: 'reload', label: 'Reload page' }, fp: `went-back:${ installed }:${ left }`,
      }) : null;
    }

    return item({
      title:  left ? `Workbench went back to ${ installed } because ${ left } didn't start properly: ${ firstFailure() }. Updates are paused. A newer version will be offered when it is published.` : `Workbench went back to ${ installed }. Updates are paused.`,
      strong: `Workbench went back to ${ installed }`,
      action: reload ? { id: 'reload', label: 'Reload page' } : { id: 'show-progress', label: 'See what happened' },
      menu:   reload ? [{ id: 'show-progress', label: 'See what happened' }, DIVIDER, { id: 'dismiss', label: 'Dismiss' }] : [{ id: 'dismiss', label: 'Dismiss' }],
      fp:     `went-back:${ installed }:${ left }`,
    });
  }
  case 'paused':
    return admin ? item({
      title: `Updates are paused on ${ installed } since ${ releaseUpdatesDate(ctx.pin?.at) || 'today' }. ${ track.holdBy && track.holdBy !== ctx.me ? `${ track.holdBy } paused them by going back.` : 'You paused them by going back.' }`, action: { id: 'show-progress', label: 'Open Workbench version' }, menu: [{ id: 'dismiss', label: 'Dismiss' }], fp: `paused:${ installed }:${ ctx.pin?.at || '' }`,
    }) : null;
  case 'install-timeout':
  case 'rollback-install-failed':
  case 'rollback-checks-failed':
  case 'no-earlier-version':
  case 'downgraded-outside':
  case 'bundle-missing': {
    if (!admin || !view.problem) {
      return null;
    }

    return item({
      group: 'needs', quiet: false, title: fixOf(view.problem), strong: view.problem.text, action: view.face ? { ...view.face, version: view.problem.version || view.face.version || '' } : null, menu: [...(view.caret || []), ...(view.caret?.length ? [DIVIDER] : []), { id: 'dismiss', label: 'Dismiss' }], fp: `${ view.state }:${ verify?.version || record?.version || installed }:${ verify?.finishedAt || record?.at || '' }`,
    });
  }
  default:
    return null;
  }
}

/** Every sentence a person can be shown about versions, for the node test of U4: one representative of each. */
export function releaseUpdatesAllCopy() {
  const out = [];
  const p = {
    version: '0.3.871', installed: '0.3.870', to: '0.3.870', quote: '', ago: '2 hours ago', floor: '2.14', rancher: '2.12', newer: '0.3.872', services: '0.3.871', failingRow: 'devApi',
  };

  for (const id of RELEASE_UPDATES_FAILURES) {
    const m = releaseUpdatesFailure(id, p);

    out.push(m.text, m.fix, m.status, ...(m.face ? [m.face.label] : []), ...(m.caret || []).map((r) => r.label || ''));
  }
  for (const id of Object.keys(RELEASE_UPDATES_STILL_WORKS)) {
    out.push(RELEASE_UPDATES_STILL_WORKS[id], releaseUpdatesRowFailure(id, '0.3.871', '0.3.870', 'CrashLoopBackOff'));
  }
  for (const id of Object.keys(RELEASE_UPDATES_STILL_WORKS)) {
    for (const reason of ['', 'CrashLoopBackOff']) {
      for (const back of ['', '0.3.870']) {
        const late = releaseUpdatesLate(id, {
          version: '0.3.871', old: '0.3.870', reason, back, left: 7 * 60_000,
        });

        out.push(late.text, late.fix);
      }
    }
  }
  out.push(RELEASE_UPDATES_RESUME_NOTE, 'No change needed', 'Goes back when this page reloads');
  for (const form of ['needed', 'setup', 'agent']) {
    for (const who of [{}, { mine: true }, { person: { userId: 'u-alex', name: 'Alex Chen' } }]) {
      const words = finishUpdateVersion(form, '0.3.871', who);

      out.push(words.status, words.text, words.fix, words.face.label, words.bell, words.newer);
    }
  }
  out.push('Undo finishing the update…');
  for (const kind of ['available', 'member-first', 'going-back', 'refused']) {
    out.push(releaseUpdatesNote(kind, { origin: 'https://rancher.example', version: '0.3.871', from: '0.3.870', message: 'forbidden' }));
  }

  return out.filter(Boolean);
}

/** The forbidden words any of `texts` uses (U4), as `[{ text, words }]`. */
export function releaseUpdatesForbidden(texts) {
  return (texts || []).map((text) => ({ text, words: releaseNotesForbiddenIn(text, RELEASE_NOTES_PERSON_FORBIDDEN) })).filter((x) => x.words.length);
}
