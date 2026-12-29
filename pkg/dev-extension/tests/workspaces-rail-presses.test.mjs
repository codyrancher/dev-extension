// What a stage's bright button does and says (review pass 4): never Done for a press that was called off, never one
// dev-api can only refuse, and the same press on the rail, the pull request view and My Work's card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';

import { read } from './sfc-mount-rig.mjs';
import { prFace, prMenu, reviewerStates } from '../components/pr/pr-view.mjs';
import { mergeQuestion, mergeNotice } from '../merge-ways.mjs';
import { actionApplies } from '../action-applies.mjs';

const rail = read('components/WorkspaceRail.vue');
const findings = read('components/review/FindingsSection.vue');

function method(source, name) {
  const at = source.search(new RegExp(`\\n    (async )?${ name }\\([^\\n]*\\) \\{\\n`));

  assert.ok(at >= 0, name);

  return source.slice(at + 1, source.indexOf('\n    },\n', at) + 7);
}
const over = (source, names, deps, fields) => Object.assign(new Function(...Object.keys(deps), `return {\n${ names.map((name) => method(source, name)).join('\n') }\n};`)(...Object.values(deps)), fields);

test('a question answered no leaves the button as it was; one answered yes says Done', async() => {
  let yes = false;
  const merged = [];
  const page = over(rail, ['run', 'merge', 'submitFindings'], {
    mergePr: async(...sent) => merged.push(sent), mergeQuestion, mergeNotice, uploadBlocker: async() => '', postFindings: async() => 'posted', REVIEW_NOTE_LINE: '', REVIEW_NOTE_BOX: {},
  }, {
    busy: '', error: '', notice: '', done: null, status: { pr: 7 }, repo: 'acme/app', prMeta: { headSha: 'abc', title: 'Menu stays open' }, draftedReplies: null, shownComments: [], findingCount: 1, evidenceToUpload: () => [], taskFinished() {}, settle: async() => {}, noteError(e) { this.error = String(e); },
    finished(key) { this.done = key; }, askQuestion: async() => yes, askText: async() => (yes ? '' : null),
  });

  for (const [run, arg] of [['merge', 'merge-commit'], ['submitFindings']]) {
    yes = false;
    await page.run({ run, arg });
    assert.equal(page.done, null, run);
    yes = true;
    await page.run({ run, arg });
    assert.equal(page.done, run);
  }
  assert.deepEqual(merged, [[7, 'acme/app', 'merge-commit', 'abc']], 'once, the way that was pressed, at the head that was on show');
});

test('findings still to go through are shown rather than posted, before the box for the review is asked for', async() => {
  const opened = [];
  const page = over(rail, ['submitFindings'], { uploadBlocker: async() => assert.fail('not yet') }, {
    status: { pr: 7 }, shownComments: [{ local: true, status: 'approved' }, { local: true, status: 'pending' }], showPullRequest: (at) => opened.push(at),
  });

  assert.equal(await page.submitFindings('REQUEST_CHANGES'), false);
  assert.deepEqual(opened, ['tab:conversation']);
});

test('commits pushed since the review are read before they are approved', async() => {
  const js = ts.transpileModule(read('stage-actions.ts'), { compilerOptions: { module: 'commonjs', target: 'es2022' } }).outputText;
  const exports = {};

  new Function('require', 'exports', js)((name) => (name === './action-applies.mjs' ? { actionApplies } : {}), exports);
  const at = (pushedSince) => exports.stageAction({ kind: 'review', pr: 7, pushedSince }, 'submitted');

  assert.deepEqual([at(true).primary.run, at(true).tools.map((t) => t.run)], ['reviewAgain', ['openApprove']]);
  assert.deepEqual([at(false).primary.run, at(false).tools], ['openApprove', []]);
});

test('approved, green and one reviewer who only commented: the view merges, as the rail does', () => {
  const meta = { author: 'me', state: 'OPEN', url: 'https://github.com/acme/app/pull/7', mergeableState: 'clean', approvedBy: ['reviewer-one'], ci: { failing: 0, total: 1, passing: 1, state: 'success' } };
  const reviewers = reviewerStates(meta, [{ author: 'reviewer-one', state: 'APPROVED', submittedAt: '2026-11-01T00:00:00Z' }, { author: 'reviewer-two', state: 'COMMENTED', submittedAt: '2026-11-01T00:00:00Z' }]);
  const state = { own: true, hosted: true, viewer: 'me', meta, reviewers, eligible: [{ login: 'reviewer-two' }], everReviewed: true };

  assert.equal(prFace(state).id, 'merge');
  const blocked = { ...state, meta: { ...meta, mergeableState: 'blocked' } };

  assert.equal(prFace(blocked).id, 'open-github', 'while GitHub will not merge it, nothing is the person\'s to do');
  assert.ok(prMenu(blocked).some((row) => row.id === 'rerequest'), 'asking again is one press away');
});

test('a save that ends late leaves the editor opened since; a post waits for the writes still queued', async() => {
  let landed;
  const order = [];
  const page = over(findings, ['saveEdit', 'cancelEdit', 'post'], {
    updateComment: () => {}, postFindings: async() => order.push('post'), FINDING_VERDICTS: [{ id: 'comment', event: 'COMMENT' }], POST_PREVIEW: '',
  }, {
    editingId: 1, editDraft: 'new words', prNumber: 7, repo: 'acme/app', posting: '', $emit() {},
    change() { this.writes = new Promise((resolve) => { landed = () => { order.push('edit'); resolve(true); }; }); return this.writes; },
  });
  const saved = page.saveEdit({ id: 1 });

  page.editingId = 2;
  page.editDraft = 'half a sentence';
  const posted = page.post('comment');

  await new Promise((resolve) => setImmediate(resolve));
  landed();
  await Promise.all([saved, posted]);
  assert.deepEqual([page.editingId, page.editDraft, order], [2, 'half a sentence', ['edit', 'post']]);
});
