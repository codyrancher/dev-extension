// Every release says something (onboarding P5, U9, U10, U23, U25): one or two plain sentences per release, kept in
// pkg/dev-extension/release-notes.txt, checked here, packed into the bundle (release-notes.generated.ts, the last 30,
// so "What changed" works offline and covers releases a Rancher skipped) and into the chart as annotations
// (scripts/release-notes.generated.tsv, which scripts/release-site.sh reads), so Dev can say what a newer version
// changes before it is installed, from Rancher's own copy of the index.
//
// A line of release-notes.txt is `<version> <yyyy-mm-dd> <summary>`, newest first; `#` starts a comment line. The
// summary is what a person will notice, in their words ("My Work reads every pull request again."), or, honestly,
// "Fixes under the hood; nothing looks different." It is the release commit's subject after
// `dev-extension <version>: `.
//
// Plain JavaScript with no imports, for the generator, the tests and the page; every top-level name starts with
// `releaseNotes` or `RELEASE_NOTES_`.

/** How many releases the bundle carries. */
export const RELEASE_NOTES_KEEP = 30;

/** The longest a summary may be. */
export const RELEASE_NOTES_MAX = 200;

/** The chart annotations a release carries (U10, U17): its summary, and the hash of what the agent pod boots. */
export const RELEASE_NOTES_SUMMARY_ANNOTATION = 'dev.rancher.io/summary';
export const RELEASE_NOTES_BOOT_ANNOTATION = 'dev.rancher.io/agent-boot';

/**
 * Words a person on a public install never reads (U4, and the design's section 0): internal vocabulary. Matched as
 * whole words, case-insensitively, except the prefixes, which match at a word's start.
 */
export const RELEASE_NOTES_FORBIDDEN = [
  'pin', 'pinned', 'version order', 'UIPlugin', 'ClusterRepo', 'runner', 'hand-off', 'handoff', 'an admin page', 'admin page',
  'script', 'workstation', 'kubectl', 'ConfigMap', 'reconciler', 'Deployment', 'CRD', 'APIService', 'dev-api',
  'ui-aggregator-api', 'external-services-api', 'agents-api', 'webpack', 'agy',
];
export const RELEASE_NOTES_FORBIDDEN_PREFIXES = ['lte-'];

/**
 * The words no message about updates uses (U4 and the design's section 0), whatever else it names: object names such
 * as `deployment/dev-api` are links a message may carry, so this list is the person-facing one.
 */
export const RELEASE_NOTES_PERSON_FORBIDDEN = ['pin', 'pinned', 'version order', 'UIPlugin', 'ClusterRepo', 'runner', 'hand-off', 'handoff', 'an admin page', 'admin page', 'script', 'workstation', 'kubectl'];

const RELEASE_NOTES_VERSION = /^\d+\.\d+\.\d+$/;
const RELEASE_NOTES_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Two versions in order: above zero when `a` is the later. */
export function releaseNotesCompare(a, b) {
  const left = String(a || '').split('.').map((n) => Number(n) || 0);
  const right = String(b || '').split('.').map((n) => Number(n) || 0);

  for (let i = 0; i < 3; i++) {
    if ((left[i] || 0) !== (right[i] || 0)) {
      return (left[i] || 0) - (right[i] || 0);
    }
  }

  return 0;
}

/** The words of `words` (RELEASE_NOTES_FORBIDDEN, and its prefixes) that `text` uses, as found. */
export function releaseNotesForbiddenIn(text, words = RELEASE_NOTES_FORBIDDEN) {
  const t = String(text || '');
  const found = [];

  for (const word of words) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');

    if (new RegExp(`(^|[^A-Za-z0-9-])${ escaped }($|[^A-Za-z0-9-])`, 'i').test(t)) {
      found.push(word);
    }
  }
  for (const prefix of words === RELEASE_NOTES_FORBIDDEN ? RELEASE_NOTES_FORBIDDEN_PREFIXES : []) {
    if (new RegExp(`(^|[^A-Za-z0-9])${ prefix.replace(/-/g, '\\-') }`, 'i').test(t)) {
      found.push(prefix);
    }
  }

  return found;
}

/** What is wrong with a summary, as sentences; none when it may ship. */
export function releaseNotesLint(summary) {
  const s = String(summary || '').trim();
  const problems = [];

  if (!s) {
    return ['it has no summary'];
  }
  if (s.length > RELEASE_NOTES_MAX) {
    problems.push(`its summary is ${ s.length } characters, more than ${ RELEASE_NOTES_MAX }`);
  }
  if (/!/.test(s)) {
    problems.push('its summary has an exclamation mark');
  }
  if (/\bsuccessfully\b/i.test(s)) {
    problems.push('its summary says "successfully"');
  }
  if (/\b(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/.test(s)) {
    problems.push('its summary names a commit');
  }
  if (/(^|[\s(])[\w./-]+\.(mjs|js|ts|vue|sh|md|json|yaml|yml|txt|py)\b/i.test(s)) {
    problems.push('its summary names a file');
  }
  const words = releaseNotesForbiddenIn(s);

  if (words.length) {
    problems.push(`its summary uses ${ words.map((w) => `"${ w }"`).join(', ') }, which a person does not read`);
  }
  if (!/[.?]$/.test(s)) {
    problems.push('its summary does not end with a full stop');
  }

  return problems;
}

/** The lines of release-notes.txt: `[{ version, date, summary, line }]`, and what is malformed, by line number. */
export function releaseNotesParse(text) {
  const notes = [];
  const problems = [];

  String(text || '').split('\n').forEach((raw, n) => {
    const line = raw.trim();

    if (!line || line.startsWith('#')) {
      return;
    }
    const m = /^(\S+)\s+(\S+)\s+(.*)$/.exec(line);

    if (!m || !RELEASE_NOTES_VERSION.test(m[1]) || !RELEASE_NOTES_DATE.test(m[2])) {
      problems.push(`line ${ n + 1 }: not "<version> <yyyy-mm-dd> <summary>"`);

      return;
    }
    notes.push({
      version: m[1], date: m[2], summary: m[3].trim(), line: n + 1,
    });
  });

  return { notes, problems };
}

/**
 * Everything wrong with the file for a tree whose package.json names `current`: each summary linted, no version
 * twice, newest first, and `current` present (U25: a release without a summary is not shipped).
 */
export function releaseNotesProblems(notes, current) {
  const problems = [];
  const seen = new Set();

  notes.forEach((note, i) => {
    for (const p of releaseNotesLint(note.summary)) {
      problems.push(`${ note.version } (line ${ note.line }): ${ p }`);
    }
    if (seen.has(note.version)) {
      problems.push(`${ note.version } (line ${ note.line }): listed twice`);
    }
    seen.add(note.version);
    if (i > 0 && releaseNotesCompare(notes[i - 1].version, note.version) <= 0) {
      problems.push(`${ note.version } (line ${ note.line }): not newest first`);
    }
  });
  if (current && !seen.has(current)) {
    problems.push(`${ current } has no summary: add "${ current } <yyyy-mm-dd> <one or two plain sentences>" at the top of pkg/dev-extension/release-notes.txt`);
  }
  if (current && notes.length && releaseNotesCompare(notes[0].version, current) > 0) {
    problems.push(`${ notes[0].version } is listed, later than this tree's ${ current }`);
  }

  return problems;
}

/** What the bundle carries: the newest RELEASE_NOTES_KEEP up to `current`, as `{ version, date, summary }`. */
export function releaseNotesShipped(notes, current) {
  return notes
    .filter((n) => !current || releaseNotesCompare(n.version, current) <= 0)
    .slice(0, RELEASE_NOTES_KEEP)
    .map(({ version, date, summary }) => ({ version, date, summary }));
}

/** The chart's line for `version` in the tsv release-site.sh reads: `<version>\t<agent boot hash>\t<summary>`. */
export function releaseNotesTsvLine(note, boot) {
  return `${ note.version }\t${ boot }\t${ String(note.summary).replace(/[\t\n\r]+/g, ' ') }`;
}

/** The annotations of one chart in Rancher's `?link=index` answer: `{ summary, boot }`, '' for each that is not there. */
export function releaseNotesOfChart(entry) {
  const annotations = entry?.annotations || {};

  return {
    summary: String(annotations[RELEASE_NOTES_SUMMARY_ANNOTATION] || '').trim(),
    boot:    String(annotations[RELEASE_NOTES_BOOT_ANNOTATION] || '').trim(),
  };
}
