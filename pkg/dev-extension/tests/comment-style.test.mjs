// How a comment reads on GitHub, as one stored profile (2026-11-20): the person's corrections ("1-2 sentences",
// "no commit IDs, class names", "don't say you agree", "remove the suggested command") were a rule file and a
// lint script in the skills, and nothing where findings and replies are marked good. dev-api keeps the profile
// (Settings edits it), checks a body for the skills, and the review panel notes each unsent one's problems.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { COMMENT_STYLE_DEFAULT, commentStyleOf, commentStyleProblems } from '../comment-style.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('the checks comment-lint.mjs makes, against the profile', () => {
  assert.deepEqual(commentStyleProblems('The row reads Running now.'), []);
  const said = commentStyleProblems('Good catch, I agree. Fixed in `abc1234`. The `.badge-state` class is gone. And one more — sentence here.');

  assert.ok(said.some((p) => /^4 sentences: keep it to 1-2/.test(p)));
  assert.ok(said.some((p) => p.startsWith('agreeing instead of stating')));
  assert.ok(said.some((p) => p.startsWith('commit ID')));
  assert.ok(said.some((p) => p.startsWith('class or selector name')));
  assert.ok(said.some((p) => p.startsWith('em dash')));
  assert.deepEqual(commentStyleProblems('See https://github.com/r/d/blob/0a1b2c3d4e5f/x.vue#L3 for where it is.'), [], 'a permalink\'s sha is a link, not prose');
  assert.ok(commentStyleProblems('Recording: https://github.com/user-attachments/assets/0a1b-2c3d').some((p) => p.startsWith('video link not on a line of its own')));
  assert.deepEqual(commentStyleProblems('```suggestion\nx\n```', COMMENT_STYLE_DEFAULT, { review: true }), [], 'a review finding may suggest');
});

test('the profile: switches off what the person turned off, limits kept in range, 0 for none', () => {
  const loose = commentStyleOf({ maxSentences: 0, noAgreeing: false, maxChars: 999999, noShas: 'yes' });

  assert.equal(loose.maxSentences, 0);
  assert.equal(loose.maxChars, 5000);
  assert.equal(loose.noAgreeing, false);
  assert.equal(loose.noShas, true, 'only a boolean changes a switch');
  assert.deepEqual(commentStyleProblems('One. Two. Three. I agree.', loose), []);
  assert.deepEqual(commentStyleOf(null), COMMENT_STYLE_DEFAULT);
});

test('dev-api keeps it and checks a body; the panel notes unsent findings and replies', () => {
  const server = read('dev-api/server.mjs');

  // Since multi-user P2.11 the caller's own profile, else everyone's (tests/multiuser-p2-defaults-routes.test.mjs).
  assert.match(server, /\['POST', \/\^\\\/comment-style\\\/check\$\/, async\(m, url, body\) => \(\{ problems: commentStyleProblems\(String\(body\?\.body \|\| ''\), await defaultsOf\('comment-style'\), \{ review: !!body\?\.review \}\) \}\), 'p'\],/);
  assert.ok(uiAggDevApiAllowed('PUT', '/comment-style'));
  assert.doesNotMatch(read('pages/Settings.vue'), /data-testid="settings-comment-style"/);
  // The thread card, which the rail and the pull request view both draw, notes them; the rail hands it the profile.
  const card = read('components/pr/ThreadCard.vue');

  assert.match(card, /if \(t\.rd\) \{\n\s+return commentStyleProblems\(t\.rd\.body, props\.commentStyle\);/);
  assert.match(card, /if \(c\.value\.local && !c\.value\.answered && t\.id === c\.value\.thread\?\.\[0\]\?\.id\) \{\n\s+return commentStyleProblems\(t\.body, props\.commentStyle, \{ review: true \}\);/);
  assert.match(card, /data-testid="dev-comment-style"/);
  // The pull request view hands the profile to its walk (FindingsSection), which hands it to each card; a host
  // without one has the section read it. The rail draws no findings since their sheet went (2026-12-06).
  assert.match(read('components/WorkspacePr.vue'), /<FindingsSection[\s\S]{0,1600}:comment-style="commentStyle"/);
  assert.doesNotMatch(read('components/WorkspaceRail.vue'), /FindingsSection|readCommentStyle/);
  const section = read('components/review/FindingsSection.vue');

  assert.match(section, /<ThreadCard[\s\S]{0,400}:comment-style="styleNow"/);
  assert.match(section, /readCommentStyle\(\)\.then\(\(s\) => \{\n\s+this\.style = s;/);
});
