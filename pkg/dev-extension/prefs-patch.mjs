// A person's preferences changed by key rather than by whole field (step 13 of the data-model refactor,
// CO-8). One module for the two places that must agree on what a change means: dev-api, which applies
// the operations to what is stored (dev-api/prefs-writes.mjs, `PATCH /prefs/<owner>`), and the page, which
// applies the same operations to its own copy while the write is on its way (prefs.ts), so what a tab
// shows before the answer is what the answer will say.
//
// Why operations on keys. A save used to send a whole field - all 68 seen marks, every snooze - from the
// tab's own copy, so two tabs or two devices undid each other's marks and snoozes (CO-8). An operation
// names the one thing that changed: `seen.<workspace>` set, one key set in `focus.snoozed`. Two of them on different keys commute, and every one is idempotent (a
// set, a delete, an add of what is there, a remove of what is not), so applying one twice, or applying a
// tab's own pending one over an answer that already has it, changes nothing.
//
// Why this shape and not JSON Patch (RFC 6902). It is the same idea with less: four operations, a dotted
// path, and no array indexes, because the lists here are sets of keys and an index is exactly the
// per-tab snapshot that loses updates. The paths are a fixed table, not any dotted string, for two
// reasons: Next up's keys contain dots and colons (`ws:lte-x`, a repository's name), so a key is whatever
// follows a known map's name rather than another split; and a path nobody writes is refused, so a
// typo cannot grow a field the page never reads.
//
// A plain module with no imports: webpack takes it as it is, and scripts/gen-dev-api.mjs inlines it into
// dev-api's scope, which is why every name starts with `prefsPatch`/`PREFS_PATCH_`.

/**
 * Where an operation may write, and what is there: `value` (a string or a number, replaced whole),
 * `list` (a set of strings: add, remove, or set whole), `map` (keys to values: a key set or deleted
 * by `<field>.<key>`, or the whole map set or deleted).
 */
export const PREFS_PATCH_FIELDS = {
  defaultRancher:   'value',
  cli:              'value',
  seenSince:        'value',
  trackedIssues:    'list',
  seen:             'map',
  // Next up's Snooze and Done, by card key (home/next-up-run.ts), under the name they were first kept by.
  'focus.snoozed':  'map',
  'focus.done':     'map',
  // Snooze with a reason (snooze-reasons.mjs, 2026-12-02): the person's reasons by id, `{ name, at }`, and the cards
  // snoozed for one by key, `{ reason, at, was }`, asleep until the card changes from `was`.
  'focus.snoozeReasons': 'map',
  'focus.snoozedFor':    'map',
  // The discussions open under findings and threads, by `<repo>#<pr>:<comment>` (open-discussions.ts).
  discussions:      'map',
  // First-run onboarding state: quick setup completion, preferred GitHub login, and Notes backup opt-in.
  setupDone:        'value',
  githubUser:       'value',
  notesBackup:      'value',
  // Optional integrations put off with "Later" (setup-status.ts).
  setupLater:       'list',
  // The inbox's read and dismissed marks, by item id (inbox.ts): `{ fp, read?, dismissed? }`, so they follow the person.
  inbox:            'map',
  // ── Next up's interrupt duty (My Work, 2026-11-27) ──
  // Whether the person is on interrupt duty: Next up shows Jira bugs only while it is 'on' (home/interrupt-duty.ts).
  interruptDuty:    'value',
  // ── end ──
  // Next up's filter (next-up-filter.mjs, 2026-12-01): the type of work, the repository (`owner/name` or `owner/*`,
  // '' for every one), the repositories and owners the person left out of it, and the milestones.
  'focus.nextUpFilter': 'value',
  'focus.nextUpRepo':   'value',
  'focus.nextUpHidden': 'list',
  // The milestones chosen (`owner/title`, or '~none' for work with no milestone; none chosen keeps every card).
  'focus.nextUpMilestones': 'list',
  // The Workbench's views (workbench-views.mjs, 2026-12-01): the filter in use (GitHub's project syntax, '' for none),
  // the saved view it is (its id, '' for none), and the saved views by id, `{ name, filter, project?, source? }`.
  'focus.nextUpSearch':     'value',
  'focus.nextUpView':       'value',
  'focus.nextUpViews':      'map',
  // First steps (onboarding P4, first-steps.mjs): one record per person, `since`, `fix`, `review`, `ask`, `hidden`, `closed`.
  firstSteps:       'map',
  // A workspace's conversations closed from their tab, by conversation id: when (WorkspaceRail.vue). Reopened, the key goes.
  closedConversations: 'map',
  // The Assistant's feed, by source (`automation:<name>`, `conversation:<id>`, `ref:<owner/repo#n>`): `each`, `day` or
  // `quiet` (assistant-feed.mjs FEED_MODES). A source not here has its default.
  'focus.feedModes':   'map',
  // New conversation runtime: 'structured' (default: ACP for Antigravity, stream-json for Claude Code) or 'tmux' (legacy PTY).
  chatAdapter:      'value',
  // The tours the person has played (tour-play.ts), by id: What's new says New until its tour is one of them.
  playedTours:      'list',
  // Workspaces pinned to the top of the Workspaces page and My Work widget, by row key (`<name>` or `machine:<name>`).
  pinnedWorkspaces: 'list',
};

/** The values a `value` field may be set to, where it is a choice rather than any string (a typo is refused, not kept). */
export const PREFS_PATCH_CHOICES = {
  interruptDuty:        ['on', 'off'],
  'focus.nextUpFilter': ['all', 'review', 'development', 'new', 'documentation', 'newdoc'],
  chatAdapter:          ['structured', 'tmux'],
};

/** The operations, in the order a reader meets them. */
export const PREFS_PATCH_OPS = ['set', 'delete', 'add', 'remove'];

/** At most this many operations in one request: a save is a handful; this bounds a bug. */
export const PREFS_PATCH_MAX = 500;

/** A map's key may be this long: a queue key is a repository and a number, well under it. */
const PREFS_PATCH_KEY_MAX = 300;

/** The field and the key a path names (`key` '' for the field itself), or null for a path not in the table. */
export function prefsPatchPath(path) {
  const text = String(path ?? '');

  if (Object.prototype.hasOwnProperty.call(PREFS_PATCH_FIELDS, text)) {
    return { field: text, key: '' };
  }
  for (const [field, kind] of Object.entries(PREFS_PATCH_FIELDS)) {
    if (kind === 'map' && text.startsWith(`${ field }.`)) {
      const key = text.slice(field.length + 1);

      // `__proto__` as a key would set an object's prototype rather than a member of it.
      return key && key.length <= PREFS_PATCH_KEY_MAX && key !== '__proto__' ? { field, key } : null;
    }
  }

  return null;
}

/** A plain object, or null: what `typeof` alone would also let through as one is an array or null. */
function prefsPatchObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/** What is wrong with a request's operations, in a sentence, or '' when this can apply every one. */
export function prefsPatchCheck(ops) {
  if (!Array.isArray(ops) || !ops.length) {
    return 'the body is { ops: [{ op, path, value? }, ...] }, with at least one operation';
  }
  if (ops.length > PREFS_PATCH_MAX) {
    return `at most ${ PREFS_PATCH_MAX } operations in one request`;
  }
  for (const [i, o] of ops.entries()) {
    const at = prefsPatchPath(o?.path);
    const kind = at && (at.key ? 'member' : PREFS_PATCH_FIELDS[at.field]);

    if (!PREFS_PATCH_OPS.includes(o?.op)) {
      return `ops[${ i }]: op is one of ${ PREFS_PATCH_OPS.join(', ') }`;
    }
    if (!at) {
      return `ops[${ i }]: ${ JSON.stringify(String(o.path ?? '')) } is not a preference: one of ${ Object.keys(PREFS_PATCH_FIELDS).join(', ') }, or a map's <field>.<key>`;
    }
    if ((o.op === 'add' || o.op === 'remove') && (kind !== 'list' || typeof o.value !== 'string')) {
      return `ops[${ i }]: ${ o.op } takes a string, and only on a list (${ Object.keys(PREFS_PATCH_FIELDS).filter((f) => PREFS_PATCH_FIELDS[f] === 'list').join(', ') })`;
    }
    if (o.op === 'set' && (o.value === undefined ||
      (kind === 'value' && !['string', 'number'].includes(typeof o.value)) ||
      (kind === 'list' && !(Array.isArray(o.value) && o.value.every((v) => typeof v === 'string'))) ||
      (kind === 'map' && !prefsPatchObject(o.value)))) {
      return `ops[${ i }]: set ${ o.path } takes ${ { value: 'a string or a number', list: 'a list of strings', map: 'an object', member: 'a value' }[kind] }`;
    }
    if (o.op === 'set' && !at.key && PREFS_PATCH_CHOICES[at.field] && !PREFS_PATCH_CHOICES[at.field].includes(o.value)) {
      return `ops[${ i }]: set ${ o.path } takes one of ${ PREFS_PATCH_CHOICES[at.field].join(', ') }`;
    }
  }

  return '';
}

/**
 * `prefs` with `ops` applied in order, as a new object: the argument is never changed, and what a value
 * was given as is copied, so neither side holds the other's object. Checked operations only
 * (prefsPatchCheck); a path not in the table is skipped rather than guessed at.
 */
export function prefsPatchApply(prefs, ops) {
  const out = JSON.parse(JSON.stringify(prefsPatchObject(prefs) || {}));

  for (const o of ops || []) {
    const at = prefsPatchPath(o?.path);

    if (!at) {
      continue;
    }
    const [top, sub] = at.field.split('.');
    // `focus.snoozed` lives in `focus`; the rest are top-level fields.
    const parent = sub ? (out[top] = prefsPatchObject(out[top]) || {}) : out;
    const name = sub || top;
    const value = o.value === undefined ? undefined : JSON.parse(JSON.stringify(o.value));

    if (at.key) {
      const map = prefsPatchObject(parent[name]);

      if (o.op === 'set') {
        parent[name] = { ...(map || {}), [at.key]: value };
      } else if (o.op === 'delete' && map) {
        delete map[at.key];
      }
    } else if (o.op === 'set') {
      parent[name] = value;
    } else if (o.op === 'delete') {
      delete parent[name];
    } else {
      const list = Array.isArray(parent[name]) ? parent[name] : [];

      // An add keeps a member where it is, so the rail's order of pins does not shuffle on a repeat.
      parent[name] = o.op === 'add' ? (list.includes(value) ? list : [...list, value]) : list.filter((v) => v !== value);
    }
  }

  return out;
}

/** The value at a path in `prefs`, or undefined: what a check reads without the whole document. */
export function prefsPatchGet(prefs, path) {
  const at = prefsPatchPath(path);

  if (!at) {
    return undefined;
  }
  const [top, sub] = at.field.split('.');
  const field = sub ? prefsPatchObject(prefsPatchObject(prefs)?.[top])?.[sub] : prefsPatchObject(prefs)?.[top];

  return at.key ? prefsPatchObject(field)?.[at.key] : field;
}
