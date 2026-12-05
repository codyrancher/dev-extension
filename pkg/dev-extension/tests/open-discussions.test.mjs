// The discussions under findings and threads, on a phone and across devices (2026-11-19): which ones were open lived
// in one browser's localStorage, so one started on the phone was nowhere on the desk; and on a phone a discussion was
// a 320px box under its comment. They are the person's preferences now (open-discussions.ts), and on a phone a
// discussion opens as a sheet over the page (CommentDiscussion.vue).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PREFS_PATCH_FIELDS, prefsPatchCheck, prefsPatchApply } from '../prefs-patch.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('a discussion is a preference, by repo, pull request and comment, set and deleted one at a time', () => {
  assert.equal(PREFS_PATCH_FIELDS.discussions, 'map');
  const key = 'discussions.rancher/dashboard#19892:shell-a-1';
  const value = { session: 'p-lte-pr-19892_x-1', at: '2026-11-19T03:00:00Z' };

  assert.equal(prefsPatchCheck([{ op: 'set', path: key, value }]), '');
  const set = prefsPatchApply({ discussions: { 'rancher/dashboard#1:2': { session: 's', at: '' } } }, [{ op: 'set', path: key, value }]);

  assert.deepEqual(Object.keys(set.discussions).sort(), ['rancher/dashboard#19892:shell-a-1', 'rancher/dashboard#1:2']);
  assert.deepEqual(Object.keys(prefsPatchApply(set, [{ op: 'delete', path: key }]).discussions), ['rancher/dashboard#1:2']);
});

test('the store: one pull request\'s by comment, the old browser list moved over once, every change heard', () => {
  const store = read('open-discussions.ts');

  assert.match(store, /function keyOf\(repo: string, pr: number, comment: string \| number\): string \{\n\s+return `\$\{ repo \}#\$\{ pr \}:\$\{ comment \}`;/);
  assert.match(store, /const prefix = `\$\{ repo \}#\$\{ pr \}:`;/);
  assert.match(store, /const LEGACY_KEY = 'dev-extension\.open-discussions';/);
  assert.match(store, /return onPrefs\(\(prefs\) => listener\(prefs\.discussions \|\| \{\}\)\);/);
  assert.doesNotMatch(read('recent.ts'), /export function (openDiscussions|rememberDiscussion|forgetDiscussion)/, 'not a browser\'s any more');
});

test('the rail and the PR panel both keep them there, and follow another device\'s opens and closes', () => {
  const rail = read('components/WorkspaceRail.vue');

  assert.match(rail, /from '\.\.\/open-discussions';/);
  assert.match(rail, /this\.stopDiscussions = onDiscussions\(\(all\) => \{\n\s+if \(this\.status\?\.pr\) \{\n\s+this\.applyDiscussions\(discussionsOf\(all, this\.repo, this\.status\.pr\)\);/);
  assert.match(rail, /const shut = Object\.keys\(this\.discussionsHeard\)\.filter\(\(id\) => !open\[id\] && !this\.discussSaving\[id\]\);/, 'only one heard open, and not being saved, is shut by its absence');
  // A save that fails (a dev-api without the field, a lost write) keeps it open here: it is no longer heard.
  assert.match(rail, /if \(!kept\) \{\n\s+const \{ \[key\]: lost, \.\.\.heard \} = this\.discussionsHeard;\n\n\s+this\.discussionsHeard = heard;/);
  assert.match(read('open-discussions.ts'), /\.then\(\(\) => true, \(\) => false\);/);
  assert.doesNotMatch(rail, /rememberOpenDiscussion\(this\.status\?\.pr/, 'every call names the repository');

  const panel = read('components/WorkspacePr.vue');

  assert.match(panel, /mergeShared\(await sharedDiscussions\(repo\.value, number\.value\)\.catch\(\(\) => \(\{\}\)\)\);/);
  assert.match(panel, /unshareDiscussion\(repo\.value, number\.value, id\);/);
  assert.match(panel, /stopShared\(\);/);
});

test('on a phone a discussion is the conversation dialog: up when Discuss was pressed, folded when it opened by itself', () => {
  // The comment's discussion decides whether it was pressed for; the sheet is the one discussion panel's (CodeDiscussion).
  const cd = read('components/pr/CommentDiscussion.vue');
  const panel = read('components/code/CodeDiscussion.vue');

  // Guessed from the last press unless the parent says (`raise`): the press that opened a whole view of
  // discussions is not each one's own press.
  assert.match(cd, /pressed: this\.raise === null \? Date\.now\(\) - lastPress < 1500 : this\.raise/);
  assert.match(cd, /:sheet-on-mount="pressed && !collapsed"/);
  assert.match(panel, /if \(narrow\.value && props\.sheetOnMount\) \{\n\s+nextTick\(openSheet\);/);
  assert.match(panel, /<ConversationModal\n\s+v-if="narrow && sheet"/);
  // Its history entry is the conversation dialog's (ConversationModal), as every conversation's is.
  assert.doesNotMatch(panel, /history\.pushState/);
});
