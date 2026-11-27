// Announcements are short files in the repository, `announcements/<yyyy-mm-dd>-<slug>.md`, shipped with the release
// that makes them true and shown only as items in the inbox (the notifications spec, 3.3 and A5). This reads one
// file's front matter and body and checks it, for the generator (scripts/gen-announcements.mjs) and its tests.
//
//   ---
//   id: my-work-landing          a word that never changes: what a dismissal is kept against
//   title: Dev now opens on My Work.
//   since: 0.3.870               the release that ships it
//   until: 2026-12-31            optional: after this date it shows nowhere
//   audience: everyone           optional: everyone or admins; ignored while Dev has one person
//   action: Keep opening my last workspace -> dev-c-cluster-my-work
//   ---
//   At most three short paragraphs.

/** What is wrong with a file, as sentences; none when it can ship. */
export function announcementProblems(a, file) {
  const out = [];

  if (!/^\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.md$/.test(file)) {
    out.push(`${ file }: name it <yyyy-mm-dd>-<slug>.md`);
  }
  if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(a.id || '')) {
    out.push(`${ file }: id is a lowercase word with dashes`);
  }
  if (!a.title || a.title.length > 120) {
    out.push(`${ file }: title is one sentence, at most 120 characters`);
  }
  if (!/^\d+\.\d+\.\d+$/.test(a.since || '')) {
    out.push(`${ file }: since is the release that ships it, like 0.3.870`);
  }
  if (a.until && Number.isNaN(Date.parse(a.until))) {
    out.push(`${ file }: until is a date`);
  }
  if (a.audience && !['everyone', 'admins'].includes(a.audience)) {
    out.push(`${ file }: audience is everyone or admins`);
  }
  if (!a.body || a.body.split(/\n\s*\n/).length > 3) {
    out.push(`${ file }: the body is one to three short paragraphs`);
  }
  if (/!/.test(`${ a.title } ${ a.body }`) || /successfully/i.test(`${ a.title } ${ a.body }`)) {
    out.push(`${ file }: no exclamation marks, and no "successfully"`);
  }

  return out;
}

/** One file's text as an announcement: `{ id, title, since, until, audience, action, body, date }`. */
export function announcementParse(text, file = '') {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(String(text || '').replace(/\r\n/g, '\n'));
  const fields = {};

  for (const line of (match ? match[1] : '').split('\n')) {
    const at = line.indexOf(':');

    if (at > 0) {
      fields[line.slice(0, at).trim()] = line.slice(at + 1).replace(/\s+#.*$/, '').trim();
    }
  }
  const action = /^(.+?)\s*->\s*(\S+)$/.exec(fields.action || '');

  return {
    id:       fields.id || '',
    title:    fields.title || '',
    since:    fields.since || '',
    until:    fields.until || '',
    audience: fields.audience || 'everyone',
    action:   action ? { label: action[1], route: action[2] } : null,
    body:     (match ? match[2] : '').trim(),
    date:     /^(\d{4}-\d{2}-\d{2})-/.exec(file)?.[1] || '',
  };
}

/** Problems across files: an id used twice, or more than one announcement shipped by one release. */
export function announcementSetProblems(list) {
  const out = [];
  const ids = new Set();
  const perRelease = new Map();

  for (const a of list) {
    if (ids.has(a.id)) {
      out.push(`${ a.id }: used by two files`);
    }
    ids.add(a.id);
    perRelease.set(a.since, (perRelease.get(a.since) || 0) + 1);
  }
  for (const [since, count] of perRelease) {
    if (count > 1) {
      out.push(`${ since }: ships ${ count } announcements; a release ships at most one`);
    }
  }

  return out;
}
