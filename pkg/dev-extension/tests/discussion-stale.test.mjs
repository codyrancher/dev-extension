// An old discussion entry under a reused finding number (2026-12-22). The person's open discussions are kept by
// `<repo>#<pr>:<finding>` (open-discussions.ts). dev-api hands a deleted finding's number to the next one filed. The
// pull request view merged every entry under a finding's number into that finding (mergeShared), so a new #19 that
// was never discussed opened with the deleted #19's conversation, and its Discuss reopened that one. An entry now
// belongs to a finding only when it was written, or its conversation began, no earlier than the finding was made.
// Otherwise the new finding has no discussion and its Discuss starts one. Nothing deletes the entry: the old
// conversation is still reached by its own links, at the top of the Conversation tab.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  entryBelongs, landsInPlace, discussionKeyOf, discussionSpot, awayOf,
} from '../discussion-anchor.mjs';
import { discussionSessionsKnown } from '../discussion-button.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(import.meta.url)('typescript');

const REPO = 'o/r';
const PR = 41;
const CONV = `p-lte-pr-${ PR }_a-vue-l408-7`;
const OTHER = `p-lte-pr-${ PR }_a-vue-l242-5`;

/**
 * The person's, as their preferences held it: #19's discussion opened at 09:45:55 and #14's at 09:28:31, the evening
 * after both findings were filed. Then #19 was deleted and its number went to the next finding filed, at 10:20.
 */
const ENTRIES = {
  19: { session: CONV, at: '2026-12-22T09:45:55.869Z' },
  14: { session: OTHER, at: '2026-12-22T09:28:31.569Z' },
};
const OLD_19 = { id: 19, created_at: '2026-12-21T21:52:58.050Z' };
const NEW_19 = { id: 19, created_at: '2026-12-22T10:20:00.000Z' };
const F14 = { id: 14, created_at: '2026-12-21T21:49:21.208Z' };
const BORN = '2026-12-22T09:45:50.000Z';

// ── The view's own mergeShared, run on what it reads ──
const view = fs.readFileSync(path.join(PKG, 'components/WorkspacePr.vue'), 'utf8');
const at = view.indexOf('function mergeShared(');
const MERGE = ts.transpileModule(view.slice(at, view.indexOf('\n}\n', at) + 2), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

/**
 * mergeShared on `open` (the entries under this pull request, by finding), with `local` the findings and
 * `conversations` the workspace's as the view heard them (null: not read yet). Answers what it opened and attached.
 * Nothing else is in its reach: had it deleted or written an entry, it would have thrown.
 */
function merge(open, { local, conversations = null } = {}) {
  const state = {
    sharedHeard:        {},
    sharedSaving:       new Set(),
    openDiscussions:    new Set(),
    threadDiscussing:   {},
    threadSessions:     {},
    discussionSessions: new Map(),
    discussionMade:     new Map(),
    noteSession:        () => undefined,
    localComments:      { value: local },
    heardDoc:           { value: conversations ? { conversations } : null },
    entryBelongs,
  };
  // eslint-disable-next-line no-new-func
  new Function('state', 'open', `let { sharedHeard } = state;
    const { sharedSaving, openDiscussions, threadDiscussing, threadSessions, discussionSessions, discussionMade, noteSession, localComments, heardDoc, entryBelongs } = state;
    ${ MERGE }
    mergeShared(open);`)(state, open);

  return {
    open:     [...state.openDiscussions].sort(),
    sessions: Object.fromEntries(state.discussionSessions),
    made:     Object.fromEntries(state.discussionMade),
    threads:  { ...state.threadDiscussing },
  };
}

test('the person\'s entry under #19, after its number went to a new finding: the new one has no discussion', () => {
  const heard = [{ id: CONV, bornAt: BORN }, { id: OTHER, bornAt: '2026-12-22T09:28:30.000Z' }];
  const now = merge(ENTRIES, { local: [F14, NEW_19], conversations: heard });

  assert.deepEqual(now.open, [14], '#14 is open as it was; the new #19 is not');
  assert.deepEqual(now.sessions, { 14: OTHER }, 'and has no conversation for its Discuss to reopen');
  assert.deepEqual(now.made, { 14: F14.created_at });
  // Before the conversations are read too: the entry's own time says it.
  assert.deepEqual(merge(ENTRIES, { local: [F14, NEW_19] }).open, [14]);
  // The finding it was written for still has it.
  const then = merge(ENTRIES, { local: [F14, OLD_19], conversations: heard });

  assert.deepEqual([then.open, then.sessions[19], then.made[19]], [[14, 19], CONV, OLD_19.created_at]);
  // A discussion the person opened on the new #19 elsewhere, its entry with no time of its own: its conversation began
  // after the finding was made, so it is the new one's.
  const NEW_CONV = `p-lte-pr-${ PR }_a-vue-l408-26`;
  const opened = merge({ 19: { session: NEW_CONV } }, { local: [NEW_19], conversations: [...heard, { id: NEW_CONV, bornAt: '2026-12-22T10:21:00.000Z' }] });

  assert.deepEqual([opened.open, opened.sessions[19]], [[19], NEW_CONV]);
  // A thread's entry is GitHub's id, never reused: opened whenever it was written.
  assert.deepEqual(merge({ gh601: { session: OTHER, at: '2020-01-01T00:00:00.000Z' } }, { local: [NEW_19] }).threads, { gh601: true });
});

test('a Discuss on the new #19 starts a conversation, and the old one is still reached by its own link', () => {
  // Nor is the old conversation found for it by its title, "Discuss comment #19": it began before the new finding.
  const found = [{ key: '19', kind: 'comment', conversation: CONV }];

  assert.deepEqual(discussionSessionsKnown(found, { [CONV]: { bornAt: BORN } }, [NEW_19]), {});
  assert.deepEqual(discussionSessionsKnown(found, { [CONV]: { bornAt: BORN } }, [OLD_19]), { 19: CONV });
  // The entry is still the person's, and still says which discussion the conversation is: a link to it carries #19 and
  // the conversation, and lands at the top of the Conversation tab, not on the new finding.
  const discussions = Object.fromEntries(Object.entries(ENTRIES).map(([n, d]) => [`${ REPO }#${ PR }:${ n }`, d]));

  assert.equal(discussionKeyOf(CONV, { discussions, repo: REPO, pr: PR }), '19');
  const spot = discussionSpot('19', { local: [F14, NEW_19], cards: [] });

  assert.equal(spot, 'l:19');
  assert.equal(landsInPlace({
    spot, conversation: CONV, session: '', born: Date.parse(BORN), made: Date.parse(NEW_19.created_at),
  }), false);
  assert.equal(awayOf('19', { conversations: [{ id: CONV, title: 'Discuss comment #19' }], conversation: CONV })?.session, CONV);
});

test('when an entry is a finding\'s: written, or its conversation begun, no earlier than the finding was made', () => {
  const made = NEW_19.created_at;
  const cases = [
    [{ at: ENTRIES[19].at, made }, false, 'written before, conversation not known'],
    [{ at: ENTRIES[19].at, born: BORN, made }, false, 'both before'],
    [{ at: made, made }, true, 'written as it was made'],
    [{ at: '2026-12-22T10:21:00.000Z', made }, true, 'written after'],
    [{ at: '', born: '2026-12-22T10:21:00.000Z', made }, true, 'no time of its own, its conversation began after'],
    [{ at: ENTRIES[19].at, born: '2026-12-22T10:21:00.000Z', made }, true, 'its conversation began after'],
    [{ at: Date.parse(made), born: 0, made: Date.parse(made) }, true, 'in milliseconds'],
    [{ at: Date.parse(ENTRIES[19].at), made: Date.parse(made) }, false, 'in milliseconds, before'],
    [{ at: ENTRIES[19].at, made: '' }, true, 'a finding whose making is not known keeps it'],
    [{ at: ENTRIES[19].at, made: 'not a time' }, true, 'nor is an unreadable one'],
    [{ made }, false, 'nothing to go by, against a finding made'],
    [{}, true, 'nothing at all'],
  ];

  for (const [when, belongs, what] of cases) {
    assert.equal(entryBelongs(when), belongs, what);
  }
  assert.equal(entryBelongs(), true);
});
