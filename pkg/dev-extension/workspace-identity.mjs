// Which piece of work a workspace is (step 17 of the data-model refactor, CO-10): its kind, the pull
// request, issue or bug it is for, its repository and whether it is leased, written as labels on its
// Installation when dev-api makes it, and read back from there by everything that asks.
//
// Until this step every reader worked it out of the workspace's name, in at least seven places with
// three different rules: `lte-pr-123-v2` was review #123 to the stage and no review workspace at all to
// the staging of its review document, and a leased workspace whose name was too long for the `lte-`
// prefix was treated as one from before leasing (eligible for the idle stop, pointed at the wrong
// browser). A name says what a person typed; the labels say what dev-api made.
//
// The labels are written once, when the Installation is made (dev-api's wsMakeInstallation), and the
// Installations made before this step are given them by the lease holder (identityBackfillLabels).
// The registrar's rows carry them to the page as `identity`. Reading a name is left for what has no
// Installation at all - a tree whose Installation is gone, a gone workspace's stored stage - whose name
// is the only record left of it. An Installation is what its labels say: step 17 read the name of one
// not labelled yet for a release, and step 21 stopped, after running the backfill once more.
//
// Pure and without imports: the page bundles it and dev-api inlines it at top level, so every name here
// starts with `identity` or `IDENTITY_`.

/**
 * The labels, under the product's prefix. `kind` is the key a Rancher's Installation already carries
 * (`dev.rancher.io/kind=rancher`): one key says what any Installation is, and a workspace is never a
 * Rancher.
 */
export const IDENTITY_LABELS = {
  kind:   'dev.rancher.io/kind',
  pr:     'dev.rancher.io/pr',
  issue:  'dev.rancher.io/issue',
  bug:    'dev.rancher.io/bug',
  repo:   'dev.rancher.io/repo',
  leased: 'dev.rancher.io/leased',
};

/** What a workspace can be for: a review of a pull request, the fix of an issue, a Jira bug, or anything else. */
export const IDENTITY_KINDS = ['review', 'fix', 'bug', 'other'];

/** The nav group a kind is in when its Installation names no role (workspace-roles.mjs). */
export const IDENTITY_ROLES = {
  review: 'reviewer', fix: 'developer', bug: 'jira', other: 'other',
};

/** The App whose workspaces are leased, and the marker their names wear when it fits (config/constants.ts). */
export const IDENTITY_LEASED_APP = 'lte-workspace';
export const IDENTITY_LEASED_PREFIX = 'lte-';

/** The repository of a workspace whose Installation names none: the Apps' own default. */
export const IDENTITY_DEFAULT_REPO = 'rancher/dashboard';

/** The longest workspace name: its namespace, `dev-<name>`, and the names made from it have to fit. */
const IDENTITY_NAME_MAX = 40;

/** A label value: at most 63 of these, starting and ending with a letter or a digit. */
const IDENTITY_LABEL_VALUE = /^[a-z0-9]([a-z0-9._-]{0,61}[a-z0-9])?$/;

/** FNV-1a over a string, as eight hex digits: short, stable on every engine, and nothing secret rides on it. */
export function identityHash(text) {
  let hash = 0x811c9dc5;

  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return hash.toString(16).padStart(8, '0');
}

/**
 * A repository as a label value, which cannot hold `/` and stops at 63 characters.
 *
 * `owner__name`, lower-cased: the key step 14 files review documents under (review-docs.mjs), so the
 * cluster and the disk name a repository the same way. GitHub's names are case-blind and an owner holds
 * neither `_` nor `.`, so the first `__` is where the owner ends. A repository whose key is not a valid
 * value (longer than 63 characters, or ending in `.`, `-` or `_`) is cut to 54 characters and given an
 * eight-digit hash of the whole key, which keeps it one value per repository.
 *
 * The label selects; it never names. The repository's own spelling stays where it always was, the
 * Installation's `spec.values.repo`, which the checkout is cloned from, so there is no second copy of the
 * name to disagree with the first, and the backfill writes labels alone.
 */
export function identityRepoLabel(repo) {
  const key = String(repo || '').trim().toLowerCase().replace('/', '__');

  if (!key) {
    return '';
  }
  if (IDENTITY_LABEL_VALUE.test(key)) {
    return key;
  }
  const cut = key.replace(/[^a-z0-9._-]/g, '-').slice(0, 54).replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');

  return `${ cut || 'repo' }-${ identityHash(key) }`;
}

/** Whether two repositories are one: GitHub's names are case-blind. */
export function identitySameRepo(a, b) {
  return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
}

/**
 * The name a leased App's new workspace is given: `lte-` in front, so every list says which kind it is,
 * unless that would make it longer than a workspace name may be. dev-api's resolveName and the Create
 * Workspace dialog both name by this, so the page never guesses a name dev-api would not make.
 */
export function identityLeasedName(name, app = IDENTITY_LEASED_APP) {
  const asked = String(name || '');

  if (app !== IDENTITY_LEASED_APP || asked.startsWith(IDENTITY_LEASED_PREFIX)) {
    return asked;
  }
  const leased = `${ IDENTITY_LEASED_PREFIX }${ asked }`;

  return leased.length <= IDENTITY_NAME_MAX ? leased : asked;
}

/**
 * What a workspace is called in front of a person, on every page and in what dev-api says: its own title, else its
 * issue's or pull request's (`resolved`), else its name without the leased mark, which says how it is run.
 */
export function identityTitle({ name = '', title = '' } = {}, resolved = '') {
  return title || resolved || (name.startsWith(IDENTITY_LEASED_PREFIX) ? name.slice(IDENTITY_LEASED_PREFIX.length) : name);
}

/** That title inside a sentence, always in quotes: it is often a sentence itself. A row or a heading of its own has it bare. */
export function identityQuoted(title) {
  return `“${ title }”`;
}

/**
 * An identity from its numbers: the kind is the first of a bug, a pull request or an issue, and only
 * that kind's own number is kept. A review of a pull request that closes an issue is a review; the issue
 * is the setup's context, not what the workspace is for.
 */
function identityShape({ pr = 0, issue = 0, bug = '' }, leased, labelled) {
  const kind = bug ? 'bug' : pr ? 'review' : issue ? 'fix' : 'other';

  return {
    kind,
    pr:     kind === 'review' ? pr : 0,
    issue:  kind === 'fix' ? issue : 0,
    bug:    kind === 'bug' ? bug : '',
    leased: !!leased,
    labelled,
  };
}

/**
 * What a name says a workspace is - the one rule every reader followed in its own way before the
 * labels. `pr-<n>`, `issue-<n>` or `sure-<n>` as a whole part of the name (`lte-pr-123` and
 * `lte-pr-123-v2` are both pull request 123; `pr-12x` is nothing), SURE alone for bugs, since `pr-19711`
 * has exactly the shape of a Jira key. Leased when the App says so, else when the name wears the prefix.
 *
 * Read for what has no Installation at all (a tree, a gone workspace's stored stage), when a workspace
 * is made with no context as what its name asks for, and by the backfill, which labels an Installation
 * that has none with what its name asks for. Never for an Installation itself since step 21.
 */
export function identityFromName(name, app = '') {
  const text = String(name || '');

  return identityShape({
    pr:    Number(/(?:^|-)pr-(\d+)(?:-|$)/.exec(text)?.[1]) || 0,
    issue: Number(/(?:^|-)issue-(\d+)(?:-|$)/.exec(text)?.[1]) || 0,
    bug:   (/(?:^|-)(sure-\d+)(?:-|$)/.exec(text)?.[1] || '').toUpperCase(),
  }, app ? app === IDENTITY_LEASED_APP : text.startsWith(IDENTITY_LEASED_PREFIX), false);
}

/**
 * What a request asks for: its `context` (`{ pr, issue, bug }`) when the caller says what the work is -
 * a review, a fix, a bug - and what its name asks for when it does not.
 *
 * @param {string} name
 * @param {{ pr?: number | null, issue?: number | null, bug?: string } | null} [context]
 */
export function identityAsked(name, context = null) {
  const c = context && typeof context === 'object' ? context : {};

  if (Number(c.pr) > 0 || Number(c.issue) > 0 || c.bug) {
    return identityShape({ pr: Number(c.pr) || 0, issue: Number(c.issue) || 0, bug: String(c.bug || '').toUpperCase() }, false, true);
  }

  return identityFromName(name);
}

/**
 * The labels a new workspace is made with: what the request asks for (identityAsked), the repository it
 * is made for (the default when none is asked), and whether its App is the leased one.
 */
export function identityLabels({
  name, app = '', repo = '', context = null,
} = {}) {
  const is = identityAsked(name, context);
  const repoKey = identityRepoLabel(repo || IDENTITY_DEFAULT_REPO);

  return {
    [IDENTITY_LABELS.kind]: is.kind,
    ...(is.pr ? { [IDENTITY_LABELS.pr]: String(is.pr) } : {}),
    ...(is.issue ? { [IDENTITY_LABELS.issue]: String(is.issue) } : {}),
    ...(is.bug ? { [IDENTITY_LABELS.bug]: is.bug } : {}),
    ...(repoKey ? { [IDENTITY_LABELS.repo]: repoKey } : {}),
    [IDENTITY_LABELS.leased]: String(app === IDENTITY_LEASED_APP),
  };
}

/** An identity read from labels, or null when they do not carry one: no workspace kind, or no `leased`. */
export function identityFromLabels(labels) {
  const l = labels || {};
  const kind = l[IDENTITY_LABELS.kind];

  if (!IDENTITY_KINDS.includes(kind) || !Object.hasOwn(l, IDENTITY_LABELS.leased)) {
    return null;
  }

  return {
    kind,
    pr:       Number(l[IDENTITY_LABELS.pr]) || 0,
    issue:    Number(l[IDENTITY_LABELS.issue]) || 0,
    bug:      String(l[IDENTITY_LABELS.bug] || ''),
    leased:   l[IDENTITY_LABELS.leased] === 'true',
    labelled: true,
  };
}

/**
 * What anything that stands for a workspace says it is, as `{ kind, pr, issue, bug, leased, labelled }`:
 * an Installation by its labels; a registrar row (or the page's own workspace object) by the `identity`
 * dev-api put on it; and a bare `{ name }` - a tree, a gone workspace's stage - by its name. `labelled`
 * is false when the name was read, and for an Installation that carries no labels.
 *
 * An Installation with no identity labels - one an older dev-api made during a roll, until the next
 * backfill labels it - is no known piece of work: `other`, leased as its App says. Step 17 read its name
 * instead for a release (TRANSITIONAL); step 21 stopped, after raising the backfill's version so the
 * holder labels any such Installation once more first.
 */
export function identityOf(thing) {
  if (thing?.metadata) {
    return identityFromLabels(thing.metadata.labels) || identityShape({}, thing.spec?.app === IDENTITY_LEASED_APP, false);
  }
  const held = thing?.identity;

  if (held && IDENTITY_KINDS.includes(held.kind)) {
    return {
      kind:     held.kind,
      pr:       Number(held.pr) || 0,
      issue:    Number(held.issue) || 0,
      bug:      String(held.bug || ''),
      leased:   !!held.leased,
      labelled: held.labelled !== false,
    };
  }

  return identityFromName(thing?.name, thing?.app || '');
}

/**
 * An identity as a row carries it to the page: its kind and leased-ness always, a number only when
 * there is one, and `labelled: false` only when it was read off the name.
 */
export function identityRow(identity) {
  return {
    kind:   identity.kind,
    ...(identity.pr ? { pr: identity.pr } : {}),
    ...(identity.issue ? { issue: identity.issue } : {}),
    ...(identity.bug ? { bug: identity.bug } : {}),
    leased: !!identity.leased,
    ...(identity.labelled ? {} : { labelled: false }),
  };
}

/**
 * Whether a workspace is the work asked about: `{ repo, pr }` a review of that pull request, `{ repo,
 * issue }` the fix of that issue, `{ bug }` that bug. A pull request's and an issue's number is only
 * one in its repository (the default when none is asked); a Jira key is one anywhere, so a bug's
 * repository is compared only when it is asked. `repo` is the workspace's own.
 */
export function identityIs(identity, repo, want) {
  const w = want || {};
  const sameRepo = identitySameRepo(repo || IDENTITY_DEFAULT_REPO, w.repo || IDENTITY_DEFAULT_REPO);

  if (w.bug) {
    return identity.kind === 'bug' && identity.bug === String(w.bug).toUpperCase() && (!w.repo || sameRepo);
  }
  if (Number(w.pr) > 0) {
    return identity.kind === 'review' && identity.pr === Number(w.pr) && sameRepo;
  }
  if (Number(w.issue) > 0) {
    return identity.kind === 'fix' && identity.issue === Number(w.issue) && sameRepo;
  }

  return false;
}

/**
 * The labels step 17's backfill adds to one Installation: the ones it would have been made with, less
 * every key it already carries, so a label already there - a person's, or this step's - is never
 * changed. Null when it is not a workspace or nothing is missing. `repo` is read from its spec, which
 * the backfill never writes.
 */
export function identityBackfillLabels(instance, defaultRepo = IDENTITY_DEFAULT_REPO) {
  const labels = instance?.metadata?.labels || {};
  const name = labels['dev.rancher.io/workspace'];

  if (!name) {
    return null;
  }
  const want = identityLabels({ name, app: String(instance.spec?.app || ''), repo: String(instance.spec?.values?.repo || '').trim() || defaultRepo });
  const add = Object.fromEntries(Object.entries(want).filter(([key]) => !Object.hasOwn(labels, key)));

  return Object.keys(add).length ? add : null;
}
