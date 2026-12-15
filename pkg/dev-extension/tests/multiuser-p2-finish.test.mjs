// Multi-user phase 2, P2.13 part 3: Finish the update (design B1, design review 2.1 and R3-B1). Every sentence the sheet,
// the version section and its bell item say, in both forms, held to the person's words; the state `finish` and its
// carets; the run itself (finish-update.ts) over a fake dev-api, from plan to done, a source changed under it, a step
// that fails, Undo, and a setup's Finish; and release-install's hold on a chart that needs a step applied first.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  finishUpdateSheet, finishUpdatePreview, finishUpdateTiles, finishUpdateTilesLine, finishUpdateChoice, finishUpdateAdopted, finishUpdateCountsDiffer, FINISH_UPDATE_UNDO_TITLE,
  finishUpdateLeft, finishUpdateHeld, finishUpdateNeedsOf, finishUpdateUndoable, finishUpdateFormFrom, finishUpdateVersion, finishUpdatePanel,
  finishUpdateCard, finishUpdateReadyLine, finishUpdateFinishedBy, FINISH_UPDATE_STATES, FINISH_UPDATE_SETUP_STATES,
  finishUpdateWhole, finishUpdateOrdered, FINISH_UPDATE_PREVIEW_VARIANTS, FINISH_UPDATE_UNDO,
} from '../finish-update.mjs';
import { releaseUpdatesView, releaseUpdatesFromIndex, releaseUpdatesAllCopy, RELEASE_UPDATES_PREVIEWS } from '../release-updates.mjs';
import { releaseUpdatesPreviewFacts } from '../release-updates-previews.mjs';
import { releaseNotesForbiddenIn, RELEASE_NOTES_PERSON_FORBIDDEN } from '../release-notes.mjs';
import { LIVE_SLOT_WAIT_SETUP } from '../dev-api/live-slot.mjs';
import { MIGRATE_P2_PERSON } from '../dev-api/migrate-p2-person.mjs';
import { personIdCanonical } from '../person-id.mjs';
import {
  apiserver, MOUNTS, node, READER, reviews, runner, seedStore, sha, user,
} from './multiuser-p2-migrate-rig.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

/** Words the person is never shown about Finish (P2.13 part 3's copy test), beside release-notes.mjs's. */
const FINISH_FORBIDDEN = [...RELEASE_NOTES_PERSON_FORBIDDEN, 'migration', 'migrations', 'phase', 'ConfigMap', 'namespace', 'secret store', 'hash'];
const HEX = /\b[0-9a-f]{16,64}\b/i;

/** Every sentence a sheet shows: its title, each block's words, the face and every caret row. */
function sheetWords(sheet) {
  return [
    sheet.title, sheet.face.label, sheet.doneLabel, ...sheet.caret.map((r) => r.label),
    ...sheet.blocks.flatMap((b) => [b.text, b.quote, b.fix, b.label, b.hint, ...(b.options || []).map((o) => o.label), ...(b.rows || []).flatMap((r) => [r.k, r.v])]),
  ].filter(Boolean);
}

/** Every state of a form, as the previews draw it. */
/** Each state's sheet; `undo` as the run would say it, which the sheet takes only where the release has Undo (R2-F2). */
function everyState(form, { undo } = {}) {
  return (form === 'setup' ? FINISH_UPDATE_SETUP_STATES : FINISH_UPDATE_STATES).map((state) => {
    const run = finishUpdatePreview(form === 'setup' ? `setup-${ state }` : state);

    assert.ok(run, `${ form } ${ state } has a preview`);

    return { state, run, sheet: finishUpdateSheet(undo === undefined ? run : { ...run, undo }) };
  });
}

/** Every module's label, phase 1's and phase 2's: the sheet names a failed step by it. */
function everyLabel() {
  const labels = [];

  for (const file of fs.readdirSync(path.join(PKG, 'dev-api')).filter((f) => /^migrate-p[12].*\.mjs$/.test(f))) {
    for (const m of read(`dev-api/${ file }`).matchAll(/\blabel:\s+'((?:[^'\\]|\\.)+)'/g)) {
      labels.push(m[1].replace(/\\'/g, '\''));
    }
  }

  return labels;
}

test('each state of the sheet says design 2.1\'s words, in its update form', () => {
  // R1's words, Undo's included, where the release has Undo: the test is mu/phase2's too. R2's are 'R2 has no Undo' below.
  const by = Object.fromEntries(everyState('needed', { undo: true }).map(({ state, sheet }) => [state, sheet]));
  const words = (state) => sheetWords(by[state]).join('\n');

  assert.equal(by.planned.title, 'Finish the update');
  assert.match(words('loading'), /Checking what is on this Rancher…/);
  assert.equal(by.loading.faceOff, true, 'the face is off while it plans');
  assert.match(words('could-not-plan'), /Workbench could not check what is on this Rancher\.[\s\S]*Nothing has changed\./);
  assert.equal(by['could-not-plan'].face.label, 'Try again');
  assert.match(words('planned'), /This step says whose the work on this Rancher is\./);
  // As A sees it (design 2.1's drawing): it becomes theirs, but for the two other people's own (design review R5-M1).
  assert.match(words('planned'), /From now on, each person who uses Workbench here sees only their own work\. The 2 other people who used Workbench here keep their own work\. Everything else here becomes yours\./);
  assert.match(words('planned'), /What becomes yours/);
  // As D sees it: it becomes A's, by name.
  assert.match(sheetWords(finishUpdateSheet({ ...finishUpdatePreview('planned'), me: 'u-dana' })).join('\n'), /Everything else here becomes Alex Chen's\.\nWhat becomes Alex Chen's/);
  assert.doesNotMatch(words('planned'), /keep what is theirs/, 'one sentence says it: no line under the tiles');
  assert.deepEqual(by.planned.blocks.find((b) => b.kind === 'facts').rows, [
    { k: 'workspaces', v: '26' }, { k: 'conversations', v: '59' }, { k: 'notes', v: '214' }, { k: 'automations', v: '5' }, { k: 'connections', v: '9' },
  ]);
  // Choose: two candidates and nobody named, so the face waits for a pick, and the words name nobody yet.
  assert.equal(by.choose.faceOff, true);
  assert.equal(by.choose.blocks.find((b) => b.kind === 'chooser').label, 'Whose is the work here today?');
  assert.deepEqual(by.choose.blocks.find((b) => b.kind === 'chooser').options.map((o) => o.label), ['Alex Chen (achen)', 'Dana Shah (dshah)']);
  assert.match(words('choose'), /What becomes theirs/);
  const picked = finishUpdateSheet({ ...finishUpdatePreview('choose'), picked: 'u-dana' });

  assert.equal(picked.faceOff, false);
  assert.match(sheetWords(picked).join('\n'), /Everything else here becomes yours\.[\s\S]*What becomes yours/, 'the presser picked is "yours"');
  assert.match(words('changed'), /Something changed while this was open\. The numbers are new\./);
  // After the sheet's two lines, which say what it is, and before what it shows (the designer's captures review, M4).
  const changed = by.changed.blocks.map((b) => b.text || b.kind);

  assert.deepEqual(changed.slice(0, 3), ['This step says whose the work on this Rancher is.', by.changed.blocks[1].text, 'Something changed while this was open. The numbers are new.']);
  assert.ok(changed.indexOf('Something changed while this was open. The numbers are new.') < changed.indexOf('facts'), 'before the tiles');
  assert.match(words('running'), /Finishing the update…[\s\S]*Step 2 of 5\. Keep this page open until it's done\./);
  assert.deepEqual(by.running.blocks.find((b) => b.kind === 'progress'), { kind: 'progress', value: 1, max: 5 });
  assert.equal(by.running.busy, true);
  assert.equal(by.running.face.label, 'Finishing…');
  assert.match(words('done'), /The update is finished\.[\s\S]*Everything is where it was: 26 workspaces, 59 conversations, 214 notes, 5 automations and 9 connections\./);
  assert.equal(by.done.doneLabel, 'Finished');
  assert.match(words('failed'), /The update stopped at step 3 of 5\.[\s\S]*Nothing was lost\. Try again carries on from step 3\./);
  assert.equal(by.failed.face.label, 'Try again');
  if (FINISH_UPDATE_UNDO) {
    assert.deepEqual(by.done.caret, [{ id: 'undo', label: 'Undo this step' }]);
    assert.match(words('counts-differ'), /Something is not where it was\.[\s\S]*214 notes before, 213 now\. Workbench still has everything from before this step\. If something looks wrong, Undo puts it all back\./);
    assert.equal(by['counts-differ'].face.label, 'Undo');
    assert.deepEqual(by['counts-differ'].caret, [], '× keeps it as it is');
    assert.deepEqual(by.failed.caret, [{ id: 'undo', label: 'Undo the steps that finished' }]);
    assert.deepEqual(finishUpdateSheet({ ...finishUpdatePreview('failed'), failedAt: 1, undo: true }).caret, by.failed.caret, 'at any step');
  }
  // The Undo states are a sheet of their own (the designer's captures review, M3).
  for (const state of ['undo', 'undoing', 'undone', 'undo-failed']) {
    assert.equal(by[state].title, FINISH_UPDATE_UNDO_TITLE, state);
    assert.equal(by[state].title, 'Undo finishing the update');
  }
  for (const state of ['undo', 'undoing']) {
    assert.deepEqual(by[state].blocks, [
      { kind: 'text', text: 'This undoes the update\'s last step.' },
      { kind: 'secondary', text: 'Until someone finishes it again, Workbench works as it did before. Nothing is deleted.' },
    ], state);
  }
  assert.equal(by.undo.face.label, 'Undo');
  assert.equal(by.undoing.face.label, 'Undoing…');
  assert.equal(by.undoing.busy, true);
  assert.deepEqual(by.undone.blocks, [{
    kind: 'status', state: 'ok', strong: true, text: 'The last step is undone.', fix: 'Workbench works as it did before. You can finish the update again at any time.',
  }], 'a green line, no warning about what is already done');
  assert.equal(by.undone.doneLabel, 'Undone');
  assert.match(words('undo-failed'), /^Undo finishing the update[\s\S]*Undo didn't finish\.\nNothing was deleted\. Try again carries on\.$/m);
  assert.equal(by['undo-failed'].face.label, 'Try again');
  assert.equal(by.done.title, 'Finish the update', 'the other states keep the sheet\'s own title');
  assert.match(words('someone-finished'), /Someone finished this while it was open\./);
});

test('the plan\'s first line says who keeps their own once a person is named: everything with nobody else, everything else with one or more (design review R5-M1)', () => {
  const FIRST = 'From now on, each person who uses Workbench here sees only their own work.';
  const line = (sheet) => sheet.blocks.find((b) => b.kind === 'secondary').text;
  const muted = (sheet) => sheet.blocks.filter((b) => b.kind === 'muted').map((b) => b.text);
  const plan = (others, me = 'u-dana') => finishUpdateSheet({ ...finishUpdatePreview('planned'), choice: { ...finishUpdatePreview('planned').choice, others }, me });

  // Nobody else: unchanged, and true.
  assert.equal(line(plan(0)), `${ FIRST } Everything here today becomes Alex Chen's.`);
  assert.deepEqual(muted(plan(0)), []);
  // One other person, and four: one sentence carries both facts, and the line under the tiles goes.
  assert.equal(line(plan(1)), `${ FIRST } The 1 other person who used Workbench here keeps their own work. Everything else here becomes Alex Chen's.`);
  assert.equal(line(plan(4)), `${ FIRST } The 4 other people who used Workbench here keep their own work. Everything else here becomes Alex Chen's.`);
  assert.deepEqual(muted(plan(1)), []);
  assert.deepEqual(muted(plan(4)), []);
  // The person adopted reads "yours", as before.
  assert.equal(line(plan(4, 'u-alex')), `${ FIRST } The 4 other people who used Workbench here keep their own work. Everything else here becomes yours.`);
  assert.equal(line(plan(0, 'u-alex')), `${ FIRST } Everything here today becomes yours.`);
  // The heading and the tiles do not change.
  assert.equal(plan(4).blocks.find((b) => b.kind === 'heading').text, 'What becomes Alex Chen\'s');
  assert.equal(plan(4).blocks.find((b) => b.kind === 'facts').rows.length, 5);
  assert.deepEqual(plan(4).blocks.map((b) => b.kind), ['text', 'secondary', 'heading', 'facts']);

  // The chooser before a pick: nobody is named, so nothing changes. The first sentence alone, and the muted line under
  // the tiles with every other person.
  const four = { ...finishUpdatePreview('choose'), choice: { ...finishUpdatePreview('choose').choice, others: 4, otherIds: ['u-b', 'u-c', 'u-d', 'u-e'] } };

  assert.equal(line(finishUpdateSheet(four)), FIRST);
  assert.deepEqual(muted(finishUpdateSheet(four)), ['4 other people who used Workbench here keep what is theirs.']);
  assert.deepEqual(finishUpdateSheet(four).blocks.map((b) => b.kind), ['text', 'secondary', 'chooser', 'heading', 'facts', 'muted']);
  assert.deepEqual(muted(finishUpdateSheet({ ...four, choice: { ...four.choice, others: 1, otherIds: ['u-b'] } })), ['1 other person who used Workbench here keeps what is theirs.']);
  // Once picked, the sentence says it and the muted line goes.
  assert.equal(line(finishUpdateSheet({ ...four, picked: 'u-alex' })), `${ FIRST } The 4 other people who used Workbench here keep their own work. Everything else here becomes Alex Chen's.`);
  assert.deepEqual(muted(finishUpdateSheet({ ...four, picked: 'u-alex' })), []);
  // A pick who is one of the plan's other people is not one of the others: with nobody preselected, everyone with work
  // of their own is one.
  const mixed = { ...four, choice: { ...four.choice, otherIds: ['u-alex', 'u-c', 'u-d', 'u-e'] } };

  assert.equal(line(finishUpdateSheet({ ...mixed, picked: 'u-alex' })), `${ FIRST } The 3 other people who used Workbench here keep their own work. Everything else here becomes Alex Chen's.`);
  assert.equal(line(finishUpdateSheet({ ...mixed, choice: { ...mixed.choice, others: 1, otherIds: ['u-alex'] }, picked: 'u-alex' })), `${ FIRST } Everything here today becomes Alex Chen's.`);
  assert.equal(line(finishUpdateSheet({ ...mixed, picked: 'u-dana' })), `${ FIRST } The 4 other people who used Workbench here keep their own work. Everything else here becomes yours.`, 'a pick not among them leaves the count');

  // The setup form names no other people, as before (in phase 3's words, its design review 6.4).
  assert.equal(line(finishUpdateSheet({ ...finishUpdatePreview('setup-planned'), choice: { ...finishUpdatePreview('setup-planned').choice, others: 3 } })), 'It acts as you, with your access. Everyone else gets an agent of their own when they first use one.');

  // The previews draw both forms for a capture: `planned-alone` and `planned-one`, from the same fixtures.
  assert.equal(line(finishUpdateSheet(finishUpdatePreview('planned-alone'))), `${ FIRST } Everything here today becomes yours.`);
  assert.equal(line(finishUpdateSheet(finishUpdatePreview('planned-one'))), `${ FIRST } The 1 other person who used Workbench here keeps their own work. Everything else here becomes yours.`);
  assert.equal(line(finishUpdateSheet(finishUpdatePreview('planned'))), `${ FIRST } The 2 other people who used Workbench here keep their own work. Everything else here becomes yours.`);
  assert.equal(finishUpdatePreview('setup-planned-alone'), null, 'an update\'s variants only');
  assert.equal(finishUpdatePreview('toString'), null);
});

test('a Finish carried on after a stop counts the whole Finish: "Step 4 of 5", then "Step 5 of 5", and a stop names its place in it (design review R5-S1)', () => {
  const running = (run) => finishUpdateSheet({ ...run, state: 'running' });
  const fix = (sheet) => sheet.blocks.find((b) => b.kind === 'status').fix;
  const bar = (sheet) => sheet.blocks.find((b) => b.kind === 'progress');
  const carried = finishUpdatePreview('running-carried');

  assert.deepEqual(carried.steps.map((x) => [x.name, x.at]), [['person-docs', 4], ['automation-defs', 5]]);
  assert.equal(fix(finishUpdateSheet(carried)), 'Step 4 of 5. Keep this page open until it\'s done.');
  assert.deepEqual(bar(finishUpdateSheet(carried)), { kind: 'progress', value: 3, max: 5 }, 'three of five done');
  assert.equal(fix(running({ ...carried, done: 1 })), 'Step 5 of 5. Keep this page open until it\'s done.');
  assert.deepEqual(bar(running({ ...carried, done: 1 })), { kind: 'progress', value: 4, max: 5 });
  // Both applied, the checks after it: the last step, the bar full.
  assert.equal(fix(running({ ...carried, done: 2 })), 'Step 5 of 5. Keep this page open until it\'s done.');
  assert.deepEqual(bar(running({ ...carried, done: 2 })), { kind: 'progress', value: 5, max: 5 });
  // Stopped again: at its place in the whole Finish, and Try again carries on from it.
  const stopped = finishUpdateSheet({ ...carried, state: 'failed', done: 1, failedAt: 2 });

  assert.equal(stopped.blocks[0].text, 'The update stopped at step 5 of 5.');
  assert.equal(stopped.blocks[0].fix, 'Nothing was lost. Try again carries on from step 5.');
  // A step applied when it was planned (nothing to do) keeps its place: the steps left go on past it.
  const gap = { ...carried, steps: [{ name: 'owners', at: 2 }, { name: 'person-docs', at: 4 }], done: 1 };

  assert.equal(fix(running(gap)), 'Step 4 of 5. Keep this page open until it\'s done.');
  assert.deepEqual(bar(running(gap)), { kind: 'progress', value: 3, max: 5 });
  // The first run, and a run with no places (a preview, or a run planned before this release): counted as before.
  assert.equal(fix(finishUpdateSheet(finishUpdatePreview('running'))), 'Step 2 of 5. Keep this page open until it\'s done.');
  assert.equal(fix(running({ steps: [{ name: 'a' }, { name: 'b' }], done: 0 })), 'Step 1 of 2. Keep this page open until it\'s done.');
  assert.equal(finishUpdateSheet({ ...finishUpdatePreview('failed'), total: 0 }).blocks[0].text, 'The update stopped at step 3 of 5.');
  // The whole Finish: phase 2's steps applied or not, and anything else left, in registry order.
  const PHASE2 = ['person-adopt', 'owners', 'secret-store', 'person-docs', 'automation-defs'];
  const list = [{ name: 'grants', applied: true }, { name: 'tree-relink', applied: false }, ...PHASE2.map((name, i) => ({ name, applied: i < 3 }))];

  assert.deepEqual(finishUpdateWhole(list, PHASE2), ['tree-relink', ...PHASE2]);
  assert.deepEqual(finishUpdateWhole(list.map((e) => ({ ...e, applied: true })), PHASE2), PHASE2, 'all applied: still the whole');
  assert.deepEqual(finishUpdateWhole(null, PHASE2), []);
  // Phase 3, phase 4 and phase 5 add their forms' (multiuser-p3-finish.test.mjs, multiuser-p4-w23-b.test.mjs, multiuser-p5-w2-b.test.mjs).
  assert.deepEqual(Object.keys(FINISH_UPDATE_PREVIEW_VARIANTS), ['planned-alone', 'planned-one', 'running-carried', 'agent-planned-for', 'browser-planned-for', 'project-planned-for']);
});

test('the setup form says design review R3-B1\'s words: no tiles, no other people, no progress bar and no Undo', () => {
  const by = Object.fromEntries(everyState('setup').map(({ state, sheet }) => [state, sheet]));
  const words = (state) => sheetWords(by[state]).join('\n');

  assert.equal(by.planned.title, 'Finish setting up');
  assert.equal(by.planned.face.label, 'Finish setting up');
  // Phase 3's words (its design review 6.4): each person gets an agent of their own.
  assert.match(words('planned'), /This step says whose the agent Workbench set up is\.\nIt acts as you, with your access\. Everyone else gets an agent of their own when they first use one\./);
  const chooser = by.choose.blocks.find((b) => b.kind === 'chooser');

  assert.equal(chooser.label, 'Whose is the agent here?');
  assert.equal(chooser.hint, 'It acts as them, with their access.');
  assert.equal(chooser.value, 'u-dana', 'the presser is preselected (decision 15)');
  assert.match(sheetWords(finishUpdateSheet({ ...finishUpdatePreview('setup-choose'), picked: 'u-alex' })).join('\n'), /It acts as Alex Chen, with their access\. Everyone else gets an agent of their own when they first use one\./);
  assert.match(words('running'), /Finishing setup…/);
  assert.match(words('done'), /Workbench is set up\.\nThe agent here acts as you\./);
  assert.match(words('failed'), /Setup didn't finish\.[\s\S]*Nothing was changed\. Try again\./);
  assert.match(words('someone-finished'), /Someone finished this while it was open\./);
  for (const [state, sheet] of Object.entries(by)) {
    assert.ok(!sheet.blocks.some((b) => ['facts', 'progress', 'muted', 'heading'].includes(b.kind)), `${ state }: no tiles, other people or progress`);
    assert.deepEqual(sheet.caret, [], `${ state }: no Undo, no caret`);
  }
});

test('no sentence Finish shows uses an internal word, a hash or a forbidden word: the sheet, the version section, the bell, the card, the panel, the FYI item and every step\'s label', () => {
  const texts = [
    ...['needed', 'setup'].flatMap((form) => everyState(form).flatMap(({ sheet }) => sheetWords(sheet))),
    ...['needed', 'setup'].flatMap((form) => {
      const v = finishUpdateVersion(form, '0.3.900');
      const p = finishUpdatePanel(form);

      return [v.status, v.text, v.fix, v.face.label, v.bell, v.newer, p.text, p.fix, p.face.label, finishUpdateReadyLine(form),
        ...[true, false].flatMap((admin) => {
          const c = finishUpdateCard({
            form, admin, backTo: '0.3.899', link: 'https://rancher.example/dashboard/dev/c/_/my-work',
          });

          return [c.heading, c.text, c.face.label, c.note, ...c.menu.map((r) => r.label)];
        })];
    }),
    finishUpdateFinishedBy({ name: 'Dana Shah' }), finishUpdateFinishedBy({ name: 'Dana Shah', setup: true }),
    ...releaseUpdatesAllCopy(),
    ...everyLabel(),
  ].filter(Boolean);

  assert.ok(everyLabel().includes('Say whose work and agent this is'), 'the labels are read');
  for (const text of texts) {
    assert.deepEqual(releaseNotesForbiddenIn(text, FINISH_FORBIDDEN), [], text);
    assert.doesNotMatch(text, HEX, text);
  }
});

test('no reason is ever quoted: what stopped it stays in the run record, and no hash or internal name reaches the sheet', () => {
  // The designer's captures review, M2: the reasons named stores, namespaces and the apiserver. What is needed to act
  // is on screen already: what stopped, that nothing was lost, and Try again.
  const hash = 'a3f9c2e1b4d5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1';
  const reason = `The store dev-u-u-alex/secrets could not be written: the apiserver answered 409 (plan ${ hash }; person-adopt)`;

  for (const id of ['could-not-plan', 'failed', 'undo-failed', 'setup-failed', 'setup-could-not-plan']) {
    const run = { ...finishUpdatePreview(id), reason, steps: [{ name: 'owners', hash }, { name: 'secret-store', hash }] };
    const sheet = finishUpdateSheet(run);
    const shown = sheetWords(sheet);

    assert.ok(sheet.blocks.every((b) => b.quote === undefined), `${ id }: no quote`);
    assert.ok(shown.every((t) => !/could not be written|apiserver|dev-u-|secrets|person-adopt|409/.test(t)), `${ id }: ${ shown.join(' | ') }`);
    assert.ok(shown.every((t) => !t.includes(hash) && !HEX.test(t)), shown.join('\n'));
  }
  assert.doesNotMatch(read('components/version/FinishUpdateSheet.vue'), /#quote|block\.quote/, 'and the sheet has no place to draw one');
  // Mutation: put the quote back, and the words above carry the reason.
  assert.ok([{ ...finishUpdateSheet({ ...finishUpdatePreview('failed'), reason }), blocks: [{ kind: 'status', text: 'x', quote: reason }] }].map(sheetWords)[0].some((t) => /apiserver/.test(t)));
});

test('the version section: `finish` replaces up to date, running and an update offered, for administrators only, and keeps Go back in its caret', () => {
  const view = releaseUpdatesView(releaseUpdatesPreviewFacts('finish', {}));

  assert.equal(view.state, 'finish');
  assert.equal(view.statusText, 'One step left');
  assert.equal(view.tone, 'attention');
  assert.deepEqual(view.face, { id: 'finish', label: 'Finish the update', variant: 'primary' });
  assert.equal(view.pulse, true, 'it pulses until the sheet has been opened once');
  assert.equal(releaseUpdatesView({ ...releaseUpdatesPreviewFacts('finish', {}), finishSeen: true }).pulse, false);
  assert.ok(view.backTo, 'the preview has an earlier version');
  // pm round 2 B2: Go back stays on the page before Finish. Mutation: build the caret without goBack, and this fails.
  assert.ok(view.caret.some((r) => r.id === 'go-back' && r.version === view.backTo), JSON.stringify(view.caret));
  assert.deepEqual(view.caret.filter((r) => r.id).map((r) => r.id), ['check', 'history', 'go-back']);
  assert.deepEqual(view.blocks.find((b) => b.id === 'finish'), {
    kind: 'status', state: 'warn', text: 'One more step says whose the work on this Rancher is.', fix: 'Until then Workbench works as it did.', id: 'finish',
  });
  assert.ok(!view.blocks.some((b) => b.kind === 'note'), 'no newer version, no note');
  // A newer version waits: it is not offered until Finish.
  const newer = releaseUpdatesView(releaseUpdatesPreviewFacts('finish-available', {}));

  assert.equal(newer.state, 'finish');
  assert.ok(newer.blocks.some((b) => b.kind === 'note' && b.text === 'Finish this update before installing the next one.'));
  // A member sees the version as before.
  assert.notEqual(releaseUpdatesView({ ...releaseUpdatesPreviewFacts('finish', {}), role: 'member' }).state, 'finish');
  // It never interrupts an install.
  assert.equal(releaseUpdatesView({ ...releaseUpdatesPreviewFacts('installing', {}), migrations: releaseUpdatesPreviewFacts('finish', {}).migrations }).state, 'installing');
  // A dev-api from before phase 2 answers no `applied` and nothing is left.
  assert.equal(releaseUpdatesView({ ...releaseUpdatesPreviewFacts('current', {}), migrations: [{ name: 'grants', state: 'applied' }] }).state, 'current');
  // Each preview id is one the page lists.
  for (const id of ['finish', 'finish-available', 'finish-setup', 'finished-undo']) {
    assert.ok(RELEASE_UPDATES_PREVIEWS.includes(id), id);
  }
});

test('the bell: one Needs you item with the update\'s words, or the setup form\'s', () => {
  const update = releaseUpdatesView(releaseUpdatesPreviewFacts('finish', {})).inbox;

  assert.equal(update.group, 'needs');
  assert.equal(update.title, 'Workbench 0.3.870 needs one more step to finish its update.');
  assert.deepEqual(update.action, { id: 'finish', label: 'Finish the update' });
  const setup = releaseUpdatesView(releaseUpdatesPreviewFacts('finish-setup', {}));

  assert.equal(setup.inbox.title, 'Workbench needs one more step to finish setting up.');
  assert.deepEqual(setup.inbox.action, { id: 'finish', label: 'Finish setting up' });
  assert.equal(setup.face.label, 'Finish setting up');
});

test('after an update\'s Finish, Undo is offered in the version section\'s caret only when the release has it; after a setup\'s, nothing does, and the section is up to date', () => {
  const after = releaseUpdatesView(releaseUpdatesPreviewFacts('finished-undo', {}));

  assert.equal(after.state, 'current');
  assert.equal(after.caret.some((r) => r.id === 'finish-undo' && r.label === 'Undo finishing the update…'), FINISH_UPDATE_UNDO);
  assert.ok(after.caret.some((r) => r.id === 'go-back'), 'Go back stays after Finish too');
  // A setup's Finish (person-adopt's report says `setup`): every step applied, the section is `current`, and no Undo.
  const migrations = releaseUpdatesPreviewFacts('finished-undo', {}).migrations.map((e) => (e.name === 'person-adopt' ? { ...e, setup: true } : e));
  const setup = releaseUpdatesView({ ...releaseUpdatesPreviewFacts('finished-undo', {}), migrations });

  assert.ok(migrations.every((e) => e.applied === true));
  assert.equal(setup.state, 'current');
  assert.ok(!setup.caret.some((r) => /undo/.test(r.id || '')), JSON.stringify(setup.caret));
  assert.equal(finishUpdateUndoable(migrations), false);
  assert.equal(finishUpdateFormFrom(migrations, null), 'setup');
});

test('after an update\'s Finish, Undo stays in the caret while the next version is offered only when the release has it (M7, N=19; R2-F2)', () => {
  const applied = releaseUpdatesPreviewFacts('finished-undo', {}).migrations;
  const labels = (view) => view.caret.map((r) => r.label || '|');
  const none = releaseUpdatesView({ ...releaseUpdatesPreviewFacts('finished-undo', {}), migrations: applied });
  const offered = releaseUpdatesView({ ...releaseUpdatesPreviewFacts('finish-available', {}), migrations: applied });

  assert.equal(offered.state, 'available');
  assert.equal(offered.face.label, 'Update to 0.3.871');
  assert.deepEqual(labels(offered), FINISH_UPDATE_UNDO
    ? ['Not now', 'Check for updates', 'Version history', 'Undo finishing the update…', '|', 'Go back to 0.3.869…']
    : ['Not now', 'Check for updates', 'Version history', '|', 'Go back to 0.3.869…']);
  assert.equal(labels(none).includes('Undo finishing the update…'), FINISH_UPDATE_UNDO);
  assert.equal(labels(releaseUpdatesView({ ...releaseUpdatesPreviewFacts('paused', {}), migrations: applied })).includes('Undo finishing the update…'), FINISH_UPDATE_UNDO);
  // Before Finish, after a setup's Finish, and for a member: no Undo with an offer either.
  const before = releaseUpdatesView({ ...releaseUpdatesPreviewFacts('finish-available', {}), migrations: releaseUpdatesPreviewFacts('finish-available', {}).migrations });
  const setup = releaseUpdatesView({ ...releaseUpdatesPreviewFacts('finish-available', {}), migrations: applied.map((e) => (e.name === 'person-adopt' ? { ...e, setup: true } : e)) });
  const member = releaseUpdatesView({ ...releaseUpdatesPreviewFacts('finish-available', {}), migrations: applied, role: 'member' });

  for (const [what, view] of [['before Finish', before], ['a setup\'s Finish', setup], ['a member', member]]) {
    assert.ok(!(view.caret || []).some((r) => r.id === 'finish-undo'), what);
  }
  // Mutation: the available caret without undoFinish, and the offered asserts fail.
});

test('R2 has no Undo: its Failed state offers Go back in its place when there is an earlier version, and nothing when there is not', () => {
  // Phase 4 R2 (P4.11) flips FINISH_UPDATE_UNDO back to false now that browser-adopt fallbacks are removed.
  assert.equal(FINISH_UPDATE_UNDO, false);
  assert.equal(finishUpdateUndoable(releaseUpdatesPreviewFacts('finished-undo', {}).migrations), FINISH_UPDATE_UNDO);
  // No state of R2's sheet offers Undo, as its face or in its caret; Undo's own states are never reached.
  for (const { state, sheet } of everyState('needed', { undo: false }).filter((s) => !s.state.startsWith('undo'))) {
    assert.ok(![sheet.face, ...sheet.caret].some((r) => /^undo/.test(r?.id || '')), state);
  }
  // Done: "Finished" with no caret.
  const done = finishUpdateSheet({ ...finishUpdatePreview('done'), undo: false });

  assert.deepEqual(done.caret, []);
  assert.equal(done.doneLabel, 'Finished');
  // Counts differ, with an earlier version: go back there and undo the step; its face opens Go back, with no caret.
  const differ = finishUpdateSheet({ ...finishUpdatePreview('counts-differ'), undo: false, backTo: '0.3.10028' });

  assert.deepEqual(differ.blocks, [{
    kind: 'status', state: 'warn', strong: true, text: 'Something is not where it was.', fix: '214 notes before, 213 now. Workbench still has everything from before this step. If something looks wrong, go back to 0.3.10028 and undo this step there.',
  }]);
  assert.deepEqual(differ.face, { id: 'go-back', label: 'Go back to 0.3.10028…', version: '0.3.10028' });
  assert.deepEqual(differ.caret, []);
  // With none: no face at all, × is the way out.
  const alone = finishUpdateSheet({ ...finishUpdatePreview('counts-differ'), undo: false, backTo: '' });

  assert.equal(alone.blocks[0].fix, '214 notes before, 213 now. Workbench still has everything from before this step.');
  assert.equal(alone.face, null);
  // Never "Nothing has been deleted" (the designer's phase2-captures-r2 review), in any form: with or without an earlier
  // version, and in the Undo form, which R2 never reaches, so its source is read too.
  for (const form of [{ undo: true }, { undo: false, backTo: '0.3.10028' }, { undo: false, backTo: '' }]) {
    const said = finishUpdateSheet({ ...finishUpdatePreview('counts-differ'), ...form }).blocks.map((b) => `${ b.text } ${ b.fix || '' }`).join('\n');

    assert.doesNotMatch(said, /Nothing has been deleted/, JSON.stringify(form));
    assert.match(said, /Workbench still has everything from before this step\./, JSON.stringify(form));
  }
  const differCase = /case 'counts-differ': \{[\s\S]*?\n {4}break;\n {2}\}/.exec(fs.readFileSync(path.join(here, '..', 'finish-update.mjs'), 'utf8'))?.[0] || '';

  assert.match(differCase, /If something looks wrong, Undo puts it all back\./);
  assert.doesNotMatch(differCase, /Nothing has been deleted/);
  const vue = fs.readFileSync(path.join(here, '..', 'components/version/FinishUpdateSheet.vue'), 'utf8');

  assert.match(vue, /<template\n\s+v-if="sheet\.face"\n\s+#footer\n\s+>/);
  assert.match(vue, /this\.\$emit\('go-back', \[this\.sheet\.face, \.\.\.this\.sheet\.caret\]\.find\(\(row\) => row\?\.id === 'go-back'\)\);/);
  const failed = finishUpdateSheet({ ...finishUpdatePreview('failed'), undo: false });

  assert.deepEqual(failed.caret, [{ id: 'go-back', label: 'Go back to 0.3.899…', version: '0.3.899' }]);
  assert.ok(!failed.caret.some((r) => r.id === 'undo'));
  assert.deepEqual(finishUpdateSheet({ ...finishUpdatePreview('failed'), undo: false, backTo: '' }).caret, []);
  assert.deepEqual(finishUpdateSheet({ ...finishUpdatePreview('done'), undo: false }).caret, []);
  assert.match(sheetWords(finishUpdateSheet({ ...finishUpdatePreview('counts-differ'), undo: false })).join('\n'), /214 notes before, 213 now\. Workbench still has everything from before this step\./);
});

test('with `setup`, no sentence the card, the sheet, the ready card, the panel, the bell, the FYI item or /live shows says "update" about itself, and none offers Undo', () => {
  const setupTexts = [
    ...everyState('setup').flatMap(({ sheet }) => sheetWords(sheet)),
    ...[true, false].flatMap((admin) => {
      const c = finishUpdateCard({ form: 'setup', admin, link: 'https://rancher.example/x' });

      return [c.heading, c.text, c.face.label, c.note, ...c.menu.map((r) => r.label)];
    }),
    finishUpdateReadyLine('setup'),
    finishUpdatePanel('setup').text, finishUpdatePanel('setup').fix, finishUpdatePanel('setup').face.label,
    finishUpdateVersion('setup', '0.3.900').bell, finishUpdateVersion('setup', '0.3.900').face.label, finishUpdateVersion('setup', '0.3.900').text,
    finishUpdateFinishedBy({ name: 'Dana Shah', setup: true }),
    LIVE_SLOT_WAIT_SETUP,
  ];

  for (const text of setupTexts) {
    assert.doesNotMatch(text, /\bupdate\b/i, text);
    assert.doesNotMatch(text, /\bundo\b/i, text);
  }
  // Mutation: draw the update form for `setup`, and the words above say "update".
  assert.ok(sheetWords(finishUpdateSheet({ ...finishUpdatePreview('setup-planned'), form: 'needed' })).some((t) => /\bupdate\b/i.test(t)));
  for (const state of FINISH_UPDATE_SETUP_STATES) {
    assert.ok(!finishUpdateSheet(finishUpdatePreview(`setup-${ state }`)).caret.some((r) => /undo/i.test(r.id || '')));
  }
});

test('N=24: once person-adopt counts, its kinds are its alone; the owners and automation steps count every person\'s records', () => {
  const steps = [
    { name: 'person-adopt', count: { notes: 18, conversations: 4, automations: 2 } },
    { name: 'owners', count: { appinstances: 4, conversations: 6, automations: 2 } },
    { name: 'automation-defs', count: { automations: 3 } },
    { name: 'person-docs', count: { notes: 44 } },
    { name: 'secret-store', count: { connections: 9 } },
  ];

  assert.deepEqual(finishUpdateTiles(steps), { conversations: 4, notes: 18, automations: 2, connections: 9 }, 'no workspaces: person-adopt counted none');
  // Carried on after a stop: person-adopt applied, its kept count is still the one shown.
  assert.deepEqual(finishUpdateTiles([{ ...steps[0], applied: true }, ...steps.slice(1)]), finishUpdateTiles(steps));
  // A dev-api from before person-adopt counted (no entry, or a null count): the other steps' as before.
  assert.deepEqual(finishUpdateTiles([{ name: 'person-adopt', count: null }, ...steps.slice(1)]), { workspaces: 4, conversations: 6, notes: 44, automations: 3, connections: 9 });
});

test('the tiles, the chooser and the counts: the largest of each kind, zeros left out; candidates only from two; the first kind that differs', () => {
  const tiles = finishUpdateTiles([
    { name: 'owners', count: { workspaces: 26, conversations: 59 } }, { name: 'person-docs', count: { notes: 214, workspaces: 3 } }, { name: 'secret-store', count: { connections: 0 } }, { name: 'automation-defs', count: null },
  ]);

  assert.deepEqual(tiles, { workspaces: 26, conversations: 59, notes: 214 });
  // The owners step's kinds are its objects': `appinstances` are the workspaces tile; a kind with no tile is left out.
  assert.deepEqual(finishUpdateTiles([{ name: 'owners', count: { appinstances: 26, conversations: 59, triage: 4, reviews: 7 } }, { name: 'automation-defs', count: { automations: 5 } }]), { workspaces: 26, conversations: 59, automations: 5 });
  assert.equal(finishUpdateTilesLine({ workspaces: 1, notes: 2 }), '1 workspace and 2 notes');
  assert.equal(finishUpdateTilesLine({}), '');
  const one = finishUpdateChoice({ items: [{ id: 'a', kind: 'adopt', userId: 'u-a', name: 'A' }, { id: 'b', kind: 'new', userId: 'u-b' }], candidates: [{ userId: 'u-a', name: 'A', preselected: true }] });

  assert.deepEqual(one, {
    adopt: { userId: 'u-a', name: 'A' }, candidates: [], picked: '', hint: '', others: 1, otherIds: ['u-b'],
  });
  const two = finishUpdateChoice({ items: [], candidates: [{ userId: 'u-a', name: 'A' }, { userId: 'u-d', name: 'D', preselected: true }], hint: 'Only administrators can be chosen for now.' });

  assert.equal(two.picked, 'u-d');
  assert.equal(finishUpdateSheet({
    form: 'needed', state: 'choose', steps: [], choice: { ...two, picked: '' }, picked: '',
  }).blocks.find((b) => b.kind === 'chooser').hint, 'Only administrators can be chosen for now.');
  assert.deepEqual(finishUpdateCountsDiffer({ counts: { workspaces: 3, notes: 214 } }, { counts: { workspaces: 3, notes: 213 } }), { kind: 'notes', before: 214, after: 213 });
  assert.equal(finishUpdateCountsDiffer({ counts: { notes: null } }, { counts: { notes: 3 } }), null, 'a kind that could not be read decides nothing');
  assert.equal(finishUpdateCountsDiffer({ counts: { secretStores: { a: { K: 'x' } } } }, { counts: { secretStores: { a: { K: 'x' } } } }), null);
});

test('a chart that needs steps applied is held until GET /system/migrations answers each applied; going back never is', () => {
  const index = releaseUpdatesFromIndex({ entries: { 'dev-extension': [{ version: '0.4.0', annotations: { 'dev.rancher.io/needs-migration': 'person-adopt, owners' } }, { version: '0.3.900', annotations: {} }] } });

  assert.deepEqual(index.map((e) => e.needs), [['person-adopt', 'owners'], []]);
  assert.deepEqual(finishUpdateNeedsOf(''), []);
  const migrations = [{ name: 'person-adopt', applied: true }, { name: 'owners', applied: false }];

  assert.deepEqual(finishUpdateHeld(migrations, ['person-adopt', 'owners']), ['owners']);
  assert.deepEqual(finishUpdateHeld(null, ['owners']), ['owners'], 'an unread list holds');
  assert.deepEqual(finishUpdateHeld(migrations, []), []);
  assert.equal(finishUpdateLeft(migrations), true);
  assert.equal(finishUpdateLeft([{ name: 'a', applied: true }]), false);
  assert.equal(finishUpdateLeft([{ name: 'a' }]), false, 'a dev-api from before phase 2 says nothing is left');
  const install = read('release-install.ts');
  const press = install.slice(install.indexOf('export async function installByPress('), install.indexOf('\n}\n', install.indexOf('export async function installByPress(')));

  // Since the pm's R1 verification (B2) the hold is release-install's own (releaseHeld), asked by every road to an
  // install before it claims: multiuser-p2-install-hold runs each.
  assert.ok(press.indexOf('await releaseHeld(wanted)') > 0 && press.indexOf('await releaseHeld(wanted)') < press.indexOf('writeReleaseRecord('), 'held before any claim is written');
  assert.match(read('release-updates.ts'), /const out = await installByPress\(\{ version, purpose: 'release' \}, \{ listed: JSON\.stringify\(listed\) \}\);/);
});

// ── The run, over a fake dev-api ──────────────────────────────────────────────────────────────────────────

/**
 * finish-update.ts with its imports replaced: a dev-api that keeps each entry, answers plans with a hash and a report,
 * runs an apply or a restore for one read, and counts; GET /me; and the gate's markFinish.
 */
async function runRig({
  setup = false, failAt = '', conflictOnce = '', candidates = [], countsAfter = null, phase1 = [],
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finish-'));
  // `phase1`: phase 1's steps still left, as on a Rancher updated from before multi-user phase 1.
  const names = ['grants', ...phase1, 'person-adopt', 'owners', 'secret-store', 'person-docs', 'automation-defs'];
  const it = {
    calls: [], marked: [], conflicted: false, failAt,
    // A step's reads that fail through the proxy, in order (N=27): `error` a 502, `empty` a 200 whose body is not JSON
    // (devFetch reads it as `{}`), `other` some other object, `wrong` another step's state, and `ok` a read that goes
    // through. `runningReads`: how many reads that go through still find the step running. And a press whose answer
    // is lost, after it reached dev-api (`after`) or before (`before`).
    flaky: {}, runningReads: {}, pressFails: {},
    entries: Object.fromEntries(names.map((name) => [name, {
      name, label: `${ name } label`, applied: name === 'grants', running: null, setup: false, count: null, results: {}, empty: setup && name !== 'person-adopt',
    }])),
  };
  // Each step's one item, by the id the runner keys its result by: person-adopt's is `adopt`, naming whom it adopted.
  const itemId = (name) => (name === 'person-adopt' ? 'adopt' : `${ name }-1`);
  const entryOut = (e) => ({
    name: e.name, label: e.label, applied: e.applied, running: e.running, setup: e.setup, count: e.count, report: { hash: `h-${ e.name }`, results: e.results, ...(e.planned ? { report: e.planned } : {}) },
    // The runner's `restorable` (C's runner change): what a restore would still put back.
    restorable: Object.values(e.results).filter((r) => r.state === 'applied').map((r) => r.id), restoreFailed: {},
  });

  globalThis.finishRig = it;
  it.fetch = async(url, init = {}) => {
    const method = init.method || 'GET';
    const p = url.replace(/^\/api/, '');

    it.calls.push(`${ method } ${ p }`);
    if (p === '/me') {
      return { owner: 'local---u-dana', userId: 'u-dana', name: 'Dana', ...(it.finished ? {} : { finish: setup ? 'setup' : 'needed' }) };
    }
    if (p === '/system/counts') {
      // `countsAfter`: what every read after the plan's first finds (counts-differ).
      const later = it.countsRead && countsAfter;

      it.countsRead = true;

      return later || { counts: { workspaces: 3, notes: 9 } };
    }
    if (p === '/system/migrations') {
      return { migrations: names.map((n) => entryOut(it.entries[n])) };
    }
    const m = /^\/system\/migrations\/([a-z-]+)(\/(plan|apply|restore))?(\?verify=1)?$/.exec(p);
    const e = it.entries[m[1]];
    const flaky = !m[2] && !m[4] ? it.flaky[e.name]?.shift() : '';

    if (flaky === 'error') {
      throw Object.assign(new Error('Bad Gateway'), { status: 502 });
    }
    if (flaky === 'empty') {
      return {};
    }
    if (flaky === 'other') {
      return { name: e.name, kind: 'Status' };
    }
    if (flaky === 'wrong') {
      return entryOut({ ...it.entries.grants, applied: false });
    }
    if (!m[2]) {
      if (e.running && it.runningReads[e.name] > 0) {
        it.runningReads[e.name]--;
      } else if (e.running) {
        e.running = null;
        const id = itemId(e.name);

        if (e.pending === 'apply') {
          e.applied = it.failAt !== e.name;
          e.results = {
            [id]: {
              id, state: it.failAt === e.name ? 'failed' : 'applied', why: it.failAt === e.name ? 'the apiserver answered 409' : undefined, ...(e.applied && e.person ? { userId: e.person } : {}),
            },
          };
        } else {
          e.applied = false;
          e.results = { [id]: { id, state: 'restored' } };
        }
        if (!names.some((n) => !it.entries[n].applied)) {
          it.finished = true;
        }
        if (names.some((n) => it.entries[n].results[itemId(n)]?.state === 'restored')) {
          it.finished = false;
        }
      }

      return { ...entryOut(e), ...(m[4] ? { verify: { ok: true, items: [] } } : {}) };
    }
    if (m[3] === 'plan') {
      e.count = { workspaces: 3 };
      if (e.empty) {
        e.applied = true;
      }
      if (e.name === 'person-adopt') {
        e.setup = setup;
      }

      const report = e.name === 'person-adopt' ? { items: [{ id: 'adopt', kind: 'adopt', userId: 'u-dana', name: 'Dana' }, { id: 'new:1', kind: 'new', userId: 'u-alex' }], candidates } : { items: [] };

      e.planned = report;

      return { name: e.name, hash: `h-${ e.name }`, report };
    }
    if (m[3] === 'apply') {
      const body = JSON.parse(init.body);
      const lost = it.pressFails[e.name];

      delete it.pressFails[e.name];
      if (lost === 'before') {
        throw Object.assign(new Error('Bad Gateway'), { status: 502 });
      }
      it.applied = [...(it.applied || []), { name: e.name, ...body }];
      // As the runner's apply does: the pick, else the person the plan's item names.
      e.person = e.name === 'person-adopt' ? body.person || e.planned?.items?.[0]?.userId || '' : '';
      if (conflictOnce === e.name && !it.conflicted) {
        it.conflicted = true;
        throw Object.assign(new Error('the source changed'), { status: 409 });
      }
      e.running = { kind: 'apply' };
      e.pending = 'apply';
      if (lost === 'after') {
        throw Object.assign(new Error('Gateway Timeout'), { status: 504 });
      }

      return { name: e.name, hash: body.hash, started: true };
    }
    const body = JSON.parse(init.body);

    it.restored = [...(it.restored || []), { name: e.name, ids: body.ids }];
    e.running = { kind: 'restore' };
    e.pending = 'restore';

    return {};
  };
  fs.writeFileSync(path.join(dir, 'api-stub.mjs'), `
export const DEV_API = '/api';
export const devFetch = (url, init) => globalThis.finishRig.fetch(url, init);
export async function readMe() { return globalThis.finishRig.fetch('/api/me'); }
export const meNow = { record: null, known: false, finish: '' };
`);
  fs.writeFileSync(path.join(dir, 'state-stub.mjs'), 'export const markFinish = (form) => globalThis.finishRig.marked.push(form);\n');
  fs.writeFileSync(path.join(dir, 'memory-stub.mjs'), 'export const readKept = () => \'\';\nexport const writeKept = () => {};\n');
  fs.writeFileSync(path.join(dir, 'calls-stub.mjs'), 'export const setFinishProbe = (probe) => { globalThis.finishRig.finishProbe = probe; };\n');
  for (const file of ['finish-update.mjs', 'me-record.mjs']) {
    fs.copyFileSync(path.join(PKG, file), path.join(dir, file));
  }
  const source = read('finish-update.ts')
    .replace("import { reactive } from 'vue';", 'const reactive = <T>(o: T): T => o;')
    .replace("from './api'", "from './api-stub.mjs'").replace("from './install-state'", "from './state-stub.mjs'").replace("from './page-memory.mjs'", "from './memory-stub.mjs'").replace("from './page-calls'", "from './calls-stub.mjs'")
    .replace('const FINISH_POLL_MS = 1500;', 'const FINISH_POLL_MS = 1;')
    .replace('const FINISH_UNCLEAR_PAUSE_MS = [500, 1000, 2000, 4000, 8000, 15_000];', 'const FINISH_UNCLEAR_PAUSE_MS = [1, 1, 1, 1, 1, 1];');

  fs.writeFileSync(path.join(dir, 'finish-update.ts'), source);
  const run = await import(pathToFileURL(path.join(dir, 'finish-update.ts')).href);

  return { it, run, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('updated from before phase 1: the gate\'s five go first, so a phase 1 step that stops (a stopped workspace) leaves the gate lifted', async() => {
  const list = [{ name: 'grants' }, { name: 'rancher-tokens' }, { name: 'person-adopt' }, { name: 'owners' }, { name: 'agent-login', phase: 3 }, { name: 'automation-defs' }];

  assert.deepEqual(finishUpdateOrdered(list).map((e) => e.name), ['person-adopt', 'owners', 'automation-defs', 'grants', 'rancher-tokens', 'agent-login']);
  assert.deepEqual(finishUpdateOrdered(null), []);
  assert.match(read('finish-update.ts'), /const list = finishUpdateOrdered\(await readMigrations\(\) \|\| first\);/);
  const { it, run, done } = await runRig({ phase1: ['rancher-tokens', 'tree-relink'], failAt: 'rancher-tokens' });

  try {
    run.openFinish({ form: 'needed' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(run.finishRun.steps.map((s) => [s.name, s.at]), [
      ['person-adopt', 1], ['owners', 2], ['secret-store', 3], ['person-docs', 4], ['automation-defs', 5], ['rancher-tokens', 6], ['tree-relink', 7],
    ]);
    await run.pressFinish();
    assert.deepEqual(it.applied.map((a) => a.name), ['person-adopt', 'owners', 'secret-store', 'person-docs', 'automation-defs', 'rancher-tokens']);
    assert.equal(run.finishRun.state, 'failed');
    assert.equal(run.finishRun.failedAt, 6, 'stopped at rancher-tokens, after the gate\'s five');
    assert.ok(['person-adopt', 'owners', 'secret-store', 'person-docs', 'automation-defs'].every((name) => it.entries[name].applied));
    assert.ok(it.calls.slice(it.calls.lastIndexOf('POST /system/migrations/rancher-tokens/apply')).includes('GET /me'), 'GET /me read again, so the card lifts');
  } finally {
    done();
  }
});

test('the run: plans each step left, applies each in order with its hash, checks the counts and each step, and reads GET /me again so the gate lifts', async() => {
  const { it, run, done } = await runRig();

  try {
    run.openFinish({ form: 'needed' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(run.finishRun.state, 'planned');
    assert.deepEqual(run.finishRun.steps.map((s) => s.name), ['person-adopt', 'owners', 'secret-store', 'person-docs', 'automation-defs'], 'grants was applied already');
    assert.ok(run.finishRun.steps.every((s) => s.hash === `h-${ s.name }`));
    assert.deepEqual(run.finishRun.tiles, { workspaces: 3 });
    await run.pressFinish();
    assert.equal(run.finishRun.state, 'done');
    assert.deepEqual(it.applied.map((a) => a.name), ['person-adopt', 'owners', 'secret-store', 'person-docs', 'automation-defs']);
    assert.ok(it.applied.every((a) => !('person' in a)), 'one candidate: nobody is sent');
    assert.ok(it.calls.includes('GET /system/migrations/automation-defs?verify=1'));
    assert.deepEqual(it.marked, [''], 'GET /me read again: the gate lifts');
    // Undo restores phase 2's steps, last first, each with the ids it applied.
    await run.pressUndo();
    assert.equal(run.finishRun.state, 'undone');
    assert.deepEqual(it.restored.map((r) => r.name), ['automation-defs', 'person-docs', 'secret-store', 'owners', 'person-adopt']);
    assert.deepEqual(it.restored[0].ids, ['automation-defs-1']);
    assert.equal(it.marked.at(-1), 'needed', 'and the gate comes back for whoever waits on it');
  } finally {
    done();
  }
});

test('R2-F2: the run carries the release\'s Undo from its first value through a stop, and the sheet offers Undo only with it', async() => {
  const offered = (sheet) => [sheet.face, ...(sheet.caret || [])].map((row) => row?.id || '').filter((id) => /^undo/.test(id));
  const until = async(ok) => {
    for (let i = 0; i < 200 && !ok(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.ok(ok());
  };
  // D's N=32 on R2: a card's Finish, opened with a version to go back to, stopped at person-docs.
  const failing = await runRig({ failAt: 'person-docs' });

  try {
    assert.equal(failing.run.finishRun.undo, FINISH_UPDATE_UNDO, 'its first value is the release\'s');
    failing.run.openFinish({ form: 'needed', backTo: '0.3.10032' });
    await until(() => failing.run.finishRun.state === 'planned');
    await failing.run.pressFinish();
    assert.equal(failing.run.finishRun.state, 'failed');
    assert.equal(failing.run.finishRun.undo, FINISH_UPDATE_UNDO, 'and through a stop');
    const failed = finishUpdateSheet(failing.run.finishRun);

    if (FINISH_UPDATE_UNDO) {
      assert.deepEqual(offered(failed), ['undo'], 'R1 still offers it');
    } else {
      assert.deepEqual(offered(failed), []);
      assert.deepEqual(failed.caret, [{ id: 'go-back', label: 'Go back to 0.3.10032…', version: '0.3.10032' }]);
    }
    // Whatever a run says, the release decides.
    assert.deepEqual(offered(finishUpdateSheet({ ...failing.run.finishRun, undo: true })), FINISH_UPDATE_UNDO ? ['undo'] : []);
    // Try again, to Done.
    failing.it.failAt = '';
    await failing.run.pressFinish();
    assert.equal(failing.run.finishRun.state, 'done');
    assert.deepEqual(offered(finishUpdateSheet(failing.run.finishRun)), FINISH_UPDATE_UNDO ? ['undo'] : [], 'Done');
  } finally {
    failing.done();
  }
  // Counts that differ after the last step.
  const differing = await runRig({ countsAfter: { counts: { workspaces: 3, notes: 8 } } });

  try {
    differing.run.openFinish({ form: 'needed', backTo: '0.3.10032' });
    await until(() => differing.run.finishRun.state === 'planned');
    await differing.run.pressFinish();
    assert.equal(differing.run.finishRun.state, 'counts-differ');
    const differ = finishUpdateSheet(differing.run.finishRun);

    assert.deepEqual(offered(differ), FINISH_UPDATE_UNDO ? ['undo-confirmed'] : [], 'counts-differ');
    if (!FINISH_UPDATE_UNDO) {
      assert.deepEqual(differ.face, { id: 'go-back', label: 'Go back to 0.3.10032…', version: '0.3.10032' });
    }
  } finally {
    differing.done();
  }
  // Mutation: `undo: true` as the run's first value again - fails on R2.
  // Mutation: the sheet taking `r.undo` alone again - fails on R2.
});

test('the run: a source changed under the press is planned again and said; a step that fails stops there and Try again carries on from it', async() => {
  const changed = await runRig({ conflictOnce: 'owners' });

  try {
    await changed.run.planFinish();
    await changed.run.pressFinish();
    assert.equal(changed.run.finishRun.state, 'changed');
    assert.equal(changed.run.finishRun.changed, true);
    await changed.run.pressFinish();
    assert.equal(changed.run.finishRun.state, 'done');
  } finally {
    changed.done();
  }
  const failing = await runRig({ failAt: 'secret-store' });

  try {
    await failing.run.planFinish();
    await failing.run.pressFinish();
    assert.equal(failing.run.finishRun.state, 'failed');
    assert.equal(failing.run.finishRun.failedAt, 3);
    assert.equal(failing.run.finishRun.reason, 'secret-store label: the apiserver answered 409');
    assert.match(sheetWords(finishUpdateSheet(failing.run.finishRun)).join('\n'), /The update stopped at step 3 of 5\./);
    // Try again, once the cause is gone: from step 3, not from the start.
    failing.it.failAt = '';
    await failing.run.pressFinish();
    assert.equal(failing.run.finishRun.state, 'done');
    assert.deepEqual(failing.it.applied.map((x) => x.name), ['person-adopt', 'owners', 'secret-store', 'secret-store', 'person-docs', 'automation-defs']);
  } finally {
    failing.done();
  }
});

test('the run: a setup\'s Finish is one write, sends the chooser\'s pick, and leaves every step applied; someone else\'s Finish while it was open is said', async() => {
  const { it, run, done } = await runRig({ setup: true, candidates: [{ userId: 'u-dana', name: 'Dana', preselected: true }, { userId: 'u-alex', name: 'Alex' }] });

  try {
    await run.planFinish();
    assert.equal(run.finishRun.form, 'setup');
    assert.equal(run.finishRun.state, 'choose');
    assert.equal(run.finishRun.picked, 'u-dana', 'the presser, preselected');
    assert.deepEqual(run.finishRun.steps.map((s) => s.name), ['person-adopt'], 'the other steps had nothing to do');
    run.pickFinishPerson('u-alex');
    await run.pressFinish();
    assert.equal(run.finishRun.state, 'done');
    assert.deepEqual(it.applied, [{ name: 'person-adopt', hash: 'h-person-adopt', person: 'u-alex' }]);
    const after = (await it.fetch('/api/system/migrations')).migrations;

    assert.ok(after.every((e) => e.applied === true), 'every entry applied');
    assert.equal(releaseUpdatesView({ ...releaseUpdatesPreviewFacts('current', {}), migrations: after }).state, 'current');
    // Pressed again with nothing left: someone finished it.
    await run.pressFinish();
    assert.equal(run.finishRun.state, 'someone-finished');
  } finally {
    done();
  }
});

test('a Finish stopped after step 1 and carried on names the person step 1 adopted, as before the stop (design review R4-M4)', async() => {
  const words = (run) => sheetWords(finishUpdateSheet(run.finishRun)).join('\n');
  const two = [{ userId: 'u-dana', name: 'Dana', preselected: true }, { userId: 'u-alex', name: 'Alex' }];
  const { it, run, done } = await runRig({ failAt: 'owners', candidates: two });

  try {
    await run.planFinish();
    run.pickFinishPerson('u-alex');
    const before = words(run);

    assert.match(before, /Everything here today becomes Alex's\./);
    await run.pressFinish();
    assert.equal(run.finishRun.state, 'failed');
    assert.equal(run.finishRun.failedAt, 2, 'stopped after person-adopt');

    // Opened again: person-adopt is applied, so it is not planned again, and the sheet names whom it adopted, not the
    // plan's own pick (Dana) and not a fresh chooser.
    await run.planFinish();
    assert.equal(run.finishRun.state, 'planned');
    assert.deepEqual(run.finishRun.steps.map((x) => x.name), ['owners', 'secret-store', 'person-docs', 'automation-defs']);
    assert.equal(it.calls.filter((c) => c === 'POST /system/migrations/person-adopt/plan').length, 1, 'planned once, before the stop');
    const after = words(run);

    assert.match(after, /Everything here today becomes Alex's\./);
    assert.match(after, /What becomes Alex's/);
    assert.doesNotMatch(after, /What becomes theirs/);
    assert.ok(!finishUpdateSheet(run.finishRun).blocks.some((b) => b.kind === 'chooser'), 'nobody to choose');
    assert.ok(!finishUpdateSheet(run.finishRun).faceOff, 'and the face is on');
    it.failAt = '';
    await run.pressFinish();
    assert.equal(run.finishRun.state, 'done');
    assert.deepEqual(it.applied.filter((a) => a.name === 'person-adopt').map((a) => a.person), ['u-alex'], 'person-adopt applied once, with the pick');
  } finally {
    done();
  }

  // The presser adopted: "yours", as before the stop.
  const mine = await runRig({ failAt: 'owners' });

  try {
    await mine.run.planFinish();
    await mine.run.pressFinish();
    await mine.run.planFinish();
    assert.match(words(mine.run), /The 1 other person who used Workbench here keeps their own work\. Everything else here becomes yours\./);
    assert.match(words(mine.run), /What becomes yours/);
  } finally {
    mine.done();
  }
});

test('the run: stopped at step 4 and opened again, it plans the two steps left and runs "Step 4 of 5" and "Step 5 of 5" (design review R5-S1)', async() => {
  const { it, run, done } = await runRig({ failAt: 'person-docs' });
  const sheet = () => finishUpdateSheet(run.finishRun);
  const status = () => sheet().blocks.find((b) => b.kind === 'status');
  // What the sheet says as each step is pressed: read at its apply, while the run is on it.
  const said = [];
  const fetch = it.fetch;

  it.fetch = async(url, init) => {
    if (/\/apply$/.test(url)) {
      said.push([status().fix, sheet().blocks.find((b) => b.kind === 'progress')?.value]);
    }

    return fetch(url, init);
  };
  try {
    await run.planFinish();
    assert.equal(run.finishRun.total, 5);
    assert.deepEqual(run.finishRun.steps.map((x) => x.at), [1, 2, 3, 4, 5]);
    await run.pressFinish();
    assert.equal(run.finishRun.state, 'failed');
    assert.equal(status().text, 'The update stopped at step 4 of 5.');
    assert.deepEqual(said.map(([line]) => line.slice(0, 11)), ['Step 1 of 5', 'Step 2 of 5', 'Step 3 of 5', 'Step 4 of 5']);

    // Opened again (another page, or after a reload): only the two left are planned, each at its place in the whole.
    said.length = 0;
    await run.planFinish();
    assert.deepEqual(run.finishRun.steps.map((x) => [x.name, x.at]), [['person-docs', 4], ['automation-defs', 5]]);
    assert.equal(run.finishRun.total, 5);
    it.failAt = 'automation-defs';
    await run.pressFinish();
    assert.deepEqual(said, [['Step 4 of 5. Keep this page open until it\'s done.', 3], ['Step 5 of 5. Keep this page open until it\'s done.', 4]]);
    assert.equal(status().text, 'The update stopped at step 5 of 5.', 'and a stop after it is named in the whole, too');
    assert.equal(status().fix, 'Nothing was lost. Try again carries on from step 5.');
    // Try again on the same sheet carries on from there, as before.
    said.length = 0;
    it.failAt = '';
    await run.pressFinish();
    assert.deepEqual(said.map(([line]) => line.slice(0, 11)), ['Step 5 of 5']);
    assert.equal(run.finishRun.state, 'done');
  } finally {
    done();
  }
});

test('N=27: a read of step 5 that fails through the proxy, or answers something that is not its state, is read again, and a Finish the server finished finishes', async() => {
  const { it, run, done } = await runRig();
  const words = () => sheetWords(finishUpdateSheet(run.finishRun)).join('\n');

  try {
    await run.planFinish();
    // Step 5's first reads after its press: a 502, a body that is not JSON, and an object that is not its state.
    it.flaky['automation-defs'] = ['error', 'empty', 'other', 'wrong', 'wrong'];
    await run.pressFinish();
    assert.equal(run.finishRun.state, 'done', words());
    assert.match(words(), /The update is finished\./);
    assert.doesNotMatch(words(), /stopped/);
    assert.deepEqual(it.applied.map((a) => a.name), ['person-adopt', 'owners', 'secret-store', 'person-docs', 'automation-defs'], 'each pressed once');
    assert.deepEqual(it.marked, [''], 'and the gate lifts');
    // window.__devCalls.finish() names each call that failed, and no stop.
    const seen = it.finishProbe();

    assert.equal(seen.state, 'done');
    assert.deepEqual(seen.notes.map((n) => [n.step, n.what, n.why]), [
      ['automation-defs', 'read', 'HTTP 502: Bad Gateway'],
      ['automation-defs', 'read', 'the answer was not automation-defs\'s state'],
      ['automation-defs', 'read', 'the answer was not automation-defs\'s state'],
      ['automation-defs', 'read', 'the answer was not automation-defs\'s state'],
      ['automation-defs', 'read', 'the answer was not automation-defs\'s state'],
    ]);
    assert.ok(seen.notes.every((n) => !Number.isNaN(Date.parse(n.at))));
  } finally {
    done();
  }

  // A long step: reads that fail between reads that find it running. Each read that finds it counts the retries
  // again, so eight failed reads in all are not a stop when no more than four come in a row.
  const long = await runRig();

  try {
    await long.run.planFinish();
    long.it.runningReads.owners = 1;
    long.it.flaky.owners = ['error', 'error', 'error', 'error', 'ok', 'error', 'error', 'error', 'error'];
    await long.run.pressFinish();
    assert.equal(long.run.finishRun.state, 'done');
    assert.equal(long.it.finishProbe().notes.length, 8);
  } finally {
    long.done();
  }

  // A press whose answer was lost after it reached dev-api: the step is applied, so the run goes on.
  const lost = await runRig();

  try {
    await lost.run.planFinish();
    lost.it.pressFails['automation-defs'] = 'after';
    lost.it.pressFails.owners = 'after';
    await lost.run.pressFinish();
    assert.equal(lost.run.finishRun.state, 'done');
    assert.deepEqual(lost.it.finishProbe().notes.map((n) => [n.step, n.what, n.why]), [['owners', 'apply', 'HTTP 504: Gateway Timeout'], ['automation-defs', 'apply', 'HTTP 504: Gateway Timeout']]);
  } finally {
    lost.done();
  }

  // One that never reached it: the step says it is not applied, twice, so that is a stop, naming the press.
  const never = await runRig();

  try {
    await never.run.planFinish();
    never.it.pressFails['automation-defs'] = 'before';
    await never.run.pressFinish();
    assert.equal(never.run.finishRun.state, 'failed');
    assert.equal(never.run.finishRun.failedAt, 5);
    assert.match(sheetWords(finishUpdateSheet(never.run.finishRun)).join('\n'), /The update stopped at step 5 of 5\.\nNothing was lost\. Try again carries on from step 5\./);
    assert.equal(never.run.finishRun.reason, 'automation-defs label: HTTP 502: Bad Gateway');
    assert.deepEqual(never.it.finishProbe().notes.map((n) => [n.step, n.what]), [['automation-defs', 'apply'], ['automation-defs', 'stopped']]);
    assert.equal(never.it.calls.filter((c) => c === 'GET /system/migrations/automation-defs').length, 2, 'read twice before it is a stop');
    await never.run.pressFinish();
    assert.equal(never.run.finishRun.state, 'done', 'Try again presses it again');
    assert.equal(never.it.finishProbe().failedAt, 0, 'and a finished run carries no stop');
  } finally {
    never.done();
  }
});

test('N=27: a read of a step that keeps failing stops the run after its retries, says so, and names what failed; Try again finds it finished', async() => {
  const { it, run, done } = await runRig();

  try {
    await run.planFinish();
    it.flaky['automation-defs'] = Array(7).fill('error');
    await run.pressFinish();
    assert.equal(run.finishRun.state, 'failed');
    assert.equal(run.finishRun.failedAt, 5);
    assert.match(sheetWords(finishUpdateSheet(run.finishRun)).join('\n'), /The update stopped at step 5 of 5\./);
    assert.equal(run.finishRun.reason, 'automation-defs could not be read: HTTP 502: Bad Gateway');
    assert.equal(it.calls.filter((c) => c === 'GET /system/migrations/automation-defs').length, 7, 'the first read and one after each of six pauses');
    const seen = it.finishProbe();

    assert.equal(seen.state, 'failed');
    assert.equal(seen.notes.filter((n) => n.what === 'read').length, 7);
    assert.deepEqual(seen.notes.at(-1), { at: seen.notes.at(-1).at, step: 'automation-defs', what: 'stopped', why: 'automation-defs could not be read: HTTP 502: Bad Gateway' });
    // Meanwhile the server finished it. Try again finds nothing left, and this sheet's own run is finished and checked,
    // not "someone finished this".
    Object.assign(it.entries['automation-defs'], {
      running: null, applied: true, results: { 'automation-defs-1': { id: 'automation-defs-1', state: 'applied' } },
    });
    it.finished = true;
    await run.pressFinish();
    assert.equal(run.finishRun.state, 'done');
    assert.ok(it.calls.includes('GET /system/migrations/automation-defs?verify=1'), 'checked as any Finish is');
    assert.equal(it.applied.filter((a) => a.name === 'automation-defs').length, 1, 'not pressed again');
    assert.deepEqual(it.marked, ['']);
  } finally {
    done();
  }
  // Someone else's Finish while a sheet that never stopped was open is still said as before.
  const other = await runRig();

  try {
    await other.run.planFinish();
    for (const e of Object.values(other.it.entries)) {
      e.applied = true;
    }
    await other.run.pressFinish();
    assert.equal(other.run.finishRun.state, 'someone-finished');
  } finally {
    other.done();
  }
  // The notes are the page's: window.__devCalls.finish() answers finish-update.ts's probe.
  assert.match(read('page-calls.ts'), /w\.__devCalls\.finish = \(\) => finishProbe\?\.\(\) \?\? null;/);
  assert.match(read('finish-update.ts'), /import \{ setFinishProbe \} from '\.\/page-calls';/);
  // About half a minute of pauses before a read is called failed: longer than dev-api takes to come back.
  const pauses = JSON.parse(/const FINISH_UNCLEAR_PAUSE_MS = (\[[^\]]+\]);/.exec(read('finish-update.ts'))[1].replace(/_/g, ''));

  assert.ok(pauses.length >= 5 && pauses.reduce((a, b) => a + b, 0) >= 20_000, String(pauses));
});

test('finishUpdateAdopted reads the runner\'s kept report: the person the apply adopted, with the others who keep theirs', async() => {
  // The real runner and person-adopt, two administrators with stores and nobody preselected, C picked.
  const [A, C] = ['u-4xw7c', 'u-hfxl7'];
  const api = apiserver();
  const sar = reviews([A, C]);

  seedStore(api, personIdCanonical(A), { GH_TOKEN: 'FAKE-a' });
  seedStore(api, personIdCanonical(C), { GH_TOKEN: 'FAKE-c' });
  const deps = () => ({
    k8s:       api.k8s,
    hash:      sha,
    users:     async() => ({ items: [user(A, 'mu-a', 'Test A'), user(C, 'mu-c', 'Test C')] }),
    review:    sar.review,
    instances: async() => ({ items: [] }),
    namespace: 'dev-system',
    nothing:   async() => false,
    counts:    async() => null,
    mounts:    async() => MOUNTS,
    fs:        node(),
    reader:    READER,
    by:        personIdCanonical(A),
  });
  const { runs } = runner([{ ...MIGRATE_P2_PERSON, deps }]);
  const planned = await runs.plan('person-adopt');

  assert.deepEqual(finishUpdateChoice(planned.body.report).candidates.map((c) => [c.userId, c.preselected]), [[A, false], [C, false]], 'nobody preselected before the pick');
  await runs.apply('person-adopt', { hash: planned.body.hash, person: C });
  await runs.idle();
  const entry = (await runs.get('person-adopt')).body;

  assert.equal(entry.applied, true);
  assert.deepEqual(finishUpdateAdopted(entry.report), {
    adopt: { userId: C, name: 'Test C' }, candidates: [], picked: '', hint: '', others: 1,
  });
  // A plan made after it was applied names the adopted person too; a report with nobody adopted names nobody.
  const again = await runs.plan('person-adopt');

  assert.deepEqual(finishUpdateAdopted({ report: again.body.report, results: {} }).adopt, { userId: C, name: 'Test C' });
  assert.equal(finishUpdateAdopted(null).adopt, null);
  assert.equal(finishUpdateAdopted({ report: planned.body.report, results: {} }).adopt, null, 'before the pick, nobody');
});

test('the sheet is a ui/ sheet mounted with the version sheets, and every press of the version section and the bell reaches it', () => {
  const sheet = read('components/version/FinishUpdateSheet.vue');

  assert.match(sheet, /<UiModal\n\s+:title="sheet\.title"\n\s+width="md"/);
  assert.doesNotMatch(sheet, /<style|style="/);
  assert.match(read('components/version/VersionSheets.vue'), /<FinishUpdateSheet\n\s+v-else-if="finish\.open"/);
  const updates = read('release-updates.ts');

  assert.match(updates, /case 'finish':\n\s+case 'finish-undo':\n\s+versionSheet\.open = '';\n\s+openFinish\(\{ form: view\?\.form \|\| 'needed', undo: id === 'finish-undo', backTo: view\?\.backTo \|\| '' \}\);/);
  assert.match(updates, /migrations: {4}finishRun\.migrations,/);
  assert.match(read('components/setup/SetupAction.vue'), /:pulse="pulse"\n\s+:face-disabled="faceDisabled"/);
});

test('both version sheets end in ConnectSheet\'s footer: one split button, full width on a phone, never a card\'s raised bar', () => {
  // The designer's captures review, M1: SetupAction is a card's foot; in a sheet's footer its raised bar drew a box
  // around the face and kept it as wide as its label on a phone.
  for (const file of ['components/version/FinishUpdateSheet.vue', 'components/version/GoBackSheet.vue', 'components/connect/ConnectSheet.vue']) {
    // Finish's footer is drawn only with a face (R2-F2: R2's counts-differ with nowhere to go back has none).
    const footer = read(file).match(/<template(?:\n\s+v-if="sheet\.face"\n\s+)? ?#footer\n?\s*>([\s\S]*?)<\/template>/)[1];

    assert.doesNotMatch(footer, /SetupAction|StickyBar/, file);
    assert.match(footer, /<Row\n\s+justify="end"\n\s+fill\n\s+>\n\s+(<!--[^\n]*-->\n\s+)?<UiSplitButton\n/, file);
    assert.match(footer, /:block="narrow"/, file);
  }
  const finish = read('components/version/FinishUpdateSheet.vue');

  assert.doesNotMatch(finish, /import SetupAction|<SetupAction/);
  assert.match(finish, /mixins: \[NarrowMixin\]/);
  assert.match(finish, /:more-sheet="narrow"/);
  assert.match(finish, /<UiActionSheet\n\s+v-if="moreSheet && sheet\.caret\.length"\n\s+:title="sheet\.title"\n\s+:items="sheet\.caret"/, 'a phone\'s caret is an action sheet titled as the sheet is');
  assert.doesNotMatch(read('components/version/GoBackSheet.vue'), /import SetupAction|<SetupAction/);
  // Go back's sheet has a preview (a test Rancher has no earlier release to open it for), and its press only closes it.
  const sheets = read('components/version/VersionSheets.vue');

  assert.match(sheets, /const back = GO_BACK_PREVIEWS\[this\.\$route\?\.query\?\.\['goback-preview'\]\];/);
  assert.match(sheets, /if \(pick\.id !== 'go-back' \|\| this\.goBackPreview\) \{\n\s+this\.close\(\);\n\n\s+return;/);
  assert.match(sheets, /choose: \[\n(\s+\{ version: [^\n]+\n){3}/, 'three to choose from, so the radio group shows');
});

test('UiRadioGroup draws its circle in the theme\'s color and gives each choice a 44px row on a phone', () => {
  // The designer's captures review, S1: the browser's blue beside the theme's primary, and 19px rows where a mis-tap
  // gives one person's work to another.
  const radio = read('ui/base/UiRadioGroup.vue');

  assert.match(radio, /accent-color: var\(--primary\);/);
  assert.match(radio, /&:focus-visible \{\n\s+outline: {8}var\(--dev-focus-ring\);/);
  const phone = radio.match(/@media \(max-width: 760px\) \{([\s\S]*?)\n {2}\}/)[1];

  assert.match(phone, /&__option,\n\s+&--row &__option \{ min-height: 44px; \}/, 'both directions, after the row\'s 28px');
  assert.ok(radio.indexOf('@media (max-width: 760px)') > radio.indexOf('&--row &__option { min-height: var(--dev-control-sm); }'));
  assert.equal((read('components/version/DevVersionSection.vue').match(/:pulse="!!view\.pulse"/g) || []).length, 2, 'desktop and phone');
});

test('"Finished" and "Undone" are the soft green: UiSplitButton\'s done look is --status-done on a tint of itself, on both halves, as UiButton\'s (design review phase 2, S2)', () => {
  const split = read('components/SplitButton.vue');
  const style = split.slice(split.indexOf('<style'));
  const done = style.slice(style.indexOf('.split-btn .split-btn__done:not(.split-btn__plain) {'));

  // The face and either caret (the menu's and the phone's sheet's) carry it while done, and not while the work runs.
  assert.equal((split.match(/'split-btn__done': done && !spinning/g) || []).length, 3);
  assert.match(done, /^\.split-btn \.split-btn__done:not\(\.split-btn__plain\) \{\n\s+border-color: var\(--status-done, var\(--success\)\);\n\s+background: +color-mix\(in srgb, var\(--status-done, var\(--success\)\) 12%, transparent\);\n\s+color: +var\(--status-done, var\(--success\)\);/);
  assert.match(read('ui/base/UiButton.vue'), /color-mix\(in srgb, var\(--status-done\) 12%, transparent\)/, 'the same tint UiButton\'s done draws');
  // After every look and the block divider it has to outrank, so none shows through: no raw green, no primary fill.
  for (const look of ['.split-btn__primary {', '.split-btn__secondary {', '.split-btn__secondary.split-btn__danger {', '.split-btn__more.split-btn__primary { border-left']) {
    assert.ok(style.indexOf(look) >= 0 && style.indexOf(look) < style.indexOf(done.slice(0, 40)), look);
  }
  assert.doesNotMatch(done.slice(0, done.indexOf('\n}\n')), /#[0-9a-f]{3,6}\b|var\(--primary|green/i);
  // The two faces that show it.
  assert.match(read('components/version/FinishUpdateSheet.vue'), /:done="[^"]+"/);
});
