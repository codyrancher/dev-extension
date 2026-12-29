// Edit actions' draft (edit-actions.mjs): what the modal draws, and every change a person makes before Save.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  editDraft, draftDoc, draftRows, draftFace, libraryRows, moveIn, removeFrom, addTo, cloneIn, editIn, resetIn, chipsOf,
  insertToken, editorOf,
} from '../edit-actions.mjs';
import { normalizeActionsDoc, defaultSelection, actionButton } from '../action-registry.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const VARS = {
  repo: 'rancher/dashboard', pr: '#19930', prNumber: '19930', subject: 'rancher/dashboard PR #19930', workspace: 'lte-issue-12838', issue: '#12838', context: 'ctx',
};

test('a draft starts from the button as it is: the default, or what the person saved', () => {
  assert.deepEqual(editDraft(null, 'fix-feedback').sel, defaultSelection('fix-feedback'));
  assert.deepEqual(editDraft({ contexts: { 'fix-feedback': ['rerun-ci'] } }, 'fix-feedback').sel, ['rerun-ci']);
});

test('"On this button": in menu order, the face marked, each with its note', () => {
  const draft = editDraft({ edited: { 'rerun-ci': { label: 'Run them again' } } }, 'fix-feedback');
  const rows = draftRows(draft, VARS, ['address-feedback']);

  const row = (id) => rows.find((r) => r.id === id);

  assert.equal(rows[0].id, 'merge');
  assert.equal(row('address-feedback').isFace, true);
  assert.equal(row('address-feedback').note, 'prompt');
  assert.equal(row('rerun-ci').note, 'edited');
  assert.equal(row('rerun-ci').label, 'Run them again');
  assert.equal(rows.find((r) => r.id === 'fix-issue').note, 'prompt');
  const jira = draftRows(editDraft(null, 'jira-workspace'), {}, []);

  assert.match(jira.find((r) => r.id === 'jira-panel').note, /^built in · Opens the triage panel/);
  assert.equal(draftFace({ ...draft, sel: ['rerun-ci', 'fix-ci'] }, ['fix-ci']), 'fix-ci');
});

test('reorder, remove and add, and Add only for what can run here', () => {
  let draft = editDraft(null, 'fix-feedback');

  draft = moveIn(draft, 0, 1);
  assert.deepEqual(draft.sel.slice(0, 2), ['merge-commit', 'merge']);
  assert.equal(moveIn(draft, 0, -1), draft, 'the top does not move up');
  draft = removeFrom(draft, 'rerun-ci');
  assert.ok(!draft.sel.includes('rerun-ci'));
  draft = addTo(draft, 'rerun-ci');
  assert.equal(draft.sel.at(-1), 'rerun-ci');
  assert.equal(addTo(draft, 'jira-review'), draft, 'a bug\'s prompt cannot go on a fix\'s button');
  const lib = libraryRows(draft);
  const jira = lib.find((r) => r.id === 'jira-review');

  assert.equal(jira.canAdd, false);
  assert.equal(jira.reason, 'Needs {{ bug }}, {{ bugContext }}');
  assert.equal(lib.find((r) => r.id === 'rerun-ci').added, true);
  assert.deepEqual(libraryRows(draft, 'my-ci-triage').map((r) => r.id), ['fix-ci'], 'searched by the words of the prompt');
  assert.ok(libraryRows(draft, 'built in').every((r) => r.kind === 'builtin'), 'and by kind');
});

test('Clone: the person\'s own copy, on this button, open in the editor; Edit of a shipped one changes it everywhere', () => {
  const start = editDraft(null, 'fix-feedback');
  const { draft, id } = cloneIn(start, 'address-feedback');

  assert.equal(id, 'address-feedback-copy-1');
  assert.equal(draft.custom[id].label, 'Address the feedback (copy)');
  assert.equal(draft.sel.at(-1), id);
  assert.equal(cloneIn(draft, id).id, 'address-feedback-copy-2', 'a copy of a copy is numbered from the original');
  const ed = editorOf(draft, id, VARS);

  assert.equal(ed.shipped, false);
  assert.equal(ed.scope, 'Your own action.');
  const shipped = editorOf(start, 'address-feedback', VARS);

  assert.equal(shipped.scope, 'Changes it everywhere it is used. Clone it to change it only here.');
  assert.match(shipped.previewBody, /rancher\/dashboard PR #19930/);
});

test('Edit keeps only what differs from what shipped; Reset puts it back; a built-in action\'s label alone', () => {
  let draft = editDraft(null, 'fix-feedback');

  draft = editIn(draft, 'address-feedback', { body: 'Be brief about {{ pr }}.' });
  assert.deepEqual(draft.edited['address-feedback'], { body: 'Be brief about {{ pr }}.' });
  assert.equal(editorOf(draft, 'address-feedback', VARS).canReset, true);
  assert.equal(editorOf(draft, 'address-feedback', VARS).previewBody, 'Be brief about #19930.');
  draft = editIn(draft, 'address-feedback', { kind: 'script' });
  assert.equal(editorOf(draft, 'address-feedback', VARS).bodyLabel, 'Script');
  draft = resetIn(draft, 'address-feedback');
  assert.equal(draft.edited['address-feedback'], undefined);
  draft = editIn(draft, 'rerun-ci', { label: 'Again', body: 'ignored', kind: 'prompt' });
  assert.deepEqual(draft.edited['rerun-ci'], { label: 'Again' });
  draft = editIn(draft, 'rerun-ci', { label: 'Re-run failed checks' });
  assert.equal(draft.edited['rerun-ci'], undefined, 'put back by hand, it is no edit');
  const builtin = editorOf(draft, 'rerun-ci', VARS);

  assert.equal(builtin.builtin, true);
  assert.equal(builtin.does, 'Runs the failed jobs behind every failing check again.');
});

test('a placeholder the place cannot fill is said in the editor, and the action is not offered there', () => {
  let draft = editDraft(null, 'fix-feedback');

  draft = editIn(draft, 'address-feedback', { label: 'Answer {{ bug }}' });
  assert.match(editorOf(draft, 'address-feedback', VARS).missing, /^\{\{ bug \}\} is not available here/);
  assert.match(draftRows(draft, VARS).find((r) => r.id === 'address-feedback').note, /uses \{\{ bug \}\}, which is not here/);
});

test('chips: this place\'s placeholders with their values now; a click puts one at the caret', () => {
  const chips = chipsOf('fix-feedback', VARS);

  assert.deepEqual(chips.find((c) => c.name === 'pr'), {
    name: 'pr', token: '{{ pr }}', value: '#19930', about: 'The pull request, as #n',
  });
  assert.ok(!chips.some((c) => c.name === 'bug'));
  assert.deepEqual(insertToken('Fix now', 'pr', 3), { text: 'Fix {{ pr }} now', at: 12 });
  assert.deepEqual(insertToken('Fix', 'pr'), { text: 'Fix {{ pr }}', at: 12 });
  assert.deepEqual(insertToken('', 'pr'), { text: '{{ pr }}', at: 8 });
});

test('Save writes the whole document, and the button follows it from then on', () => {
  let draft = editDraft(null, 'fix-feedback');

  draft = cloneIn(draft, 'address-feedback').draft;
  draft = removeFrom(draft, 'rerun-ci');
  for (let i = draft.sel.length - 1; i > 0; i--) {
    draft = moveIn(draft, i, -1);
  }
  const doc = draftDoc(draft);

  assert.deepEqual(doc, normalizeActionsDoc(JSON.parse(JSON.stringify(doc))), 'the document round-trips');
  assert.equal(doc.contexts['fix-feedback'][0], 'address-feedback-copy-1');
  const b = actionButton('fix-feedback', {
    vars: VARS, facts: { feedback: 1, open: true, own: true }, offered: [{ id: 'address-feedback', host: 'answerFeedback' }, { id: 'rerun-ci', host: 'rerunCi' }], face: 'address-feedback', doc,
  });

  assert.deepEqual(b.items.slice(0, 2).map((i) => i.id), ['address-feedback-copy-1', 'address-feedback']);
  assert.ok(!b.items.some((i) => i.id === 'rerun-ci'), 'removed, it is not offered');
  assert.equal(b.face.id, 'address-feedback');
});

test('the modal is ui/ primitives, its copy is the rule\'s, and it saves only on Save', () => {
  const src = fs.readFileSync(path.join(here, '../components/actions/EditActionsModal.vue'), 'utf8');

  assert.match(src, /title="Edit actions"/);
  assert.match(src, /On this button/);
  assert.match(src, /Placeholders here/);
  assert.match(src, /All actions/);
  assert.match(src, /Search by name, skill, prompt or place/);
  assert.match(src, /Saved for \$\{ ctx\.scope \}, from now on\./);
  assert.match(src, /Reset to shipped/);
  assert.match(src, /What it does is part of Workbench; the label is yours to change\./);
  assert.equal((src.match(/saveActions\(/g) || []).length, 1, 'one write, on Save');
  assert.doesNotMatch(src, /<style/);
});
