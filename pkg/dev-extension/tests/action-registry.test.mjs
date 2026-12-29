// The one table of action buttons (action-registry.mjs): every action, every context, what is available where, the
// defaults, the face, the placeholders, the person's document and the edits kept before it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  SHIPPED_ACTIONS, ACTION_CONTEXTS, ACTION_PLACEHOLDERS, LEGACY_PROMPT_KEYS, placeholdersIn, fillTemplate, actionToken,
  normalizeActionsDoc, withLegacyPrompts, legacyKeysIn, actionOf, actionNeeds, missingIn, addReason, defaultSelection,
  selectionOf, actionButton, actionPrompt, editedTemplate, legacyPromptsOf, railContextId, whereUsed, scriptPrompt,
} from '../action-registry.mjs';
import { TASKS } from '../next-up.mjs';
import { ANSWER_FEEDBACK_TEMPLATE, reviewPrompt, reviewAgainPrompt, fixPrompt, expandTemplate } from '../review-prompt.mjs';

const PR = {
  repo: 'rancher/dashboard', pr: '#19930', prNumber: '19930', prUrl: 'https://github.com/rancher/dashboard/pull/19930', subject: 'rancher/dashboard PR #19930', title: 'Modals', context: '$CLAUDE_HARNESS_API/my-work/pr/19930', contextClause: ' - its context: $CLAUDE_HARNESS_API/my-work/pr/19930.', workspace: 'lte-issue-12838', stage: 'feedback', issue: '#12838', issueNumber: '12838',
};

test('every action has a kind, a label and either words or what it does, and no prompt starts with a slash command', () => {
  for (const action of Object.values(SHIPPED_ACTIONS)) {
    assert.ok(['prompt', 'script', 'builtin'].includes(action.kind), action.id);
    assert.ok(action.label, action.id);
    if (action.kind === 'builtin') {
      assert.ok(action.does && /\.$/.test(action.does), `${ action.id } says what it does in a sentence`);
    } else {
      assert.ok(action.body, action.id);
      assert.doesNotMatch(action.body, /^\s*\//, `${ action.id } names its skill in prose`);
    }
    for (const name of placeholdersIn(`${ action.label } ${ action.body }`)) {
      assert.ok(ACTION_PLACEHOLDERS[name], `${ action.id } uses {{ ${ name } }}, which is a placeholder`);
    }
  }
});

test('every context names placeholders that exist, and offers only actions that exist and that it can run', () => {
  for (const ctx of Object.values(ACTION_CONTEXTS)) {
    assert.ok(ctx.name && ctx.scope, ctx.id);
    assert.match(ctx.scope, /^every /, `${ ctx.id }: "Saved for <scope>" reads as a sentence`);
    for (const name of ctx.vars) {
      assert.ok(ACTION_PLACEHOLDERS[name], `${ ctx.id } fills {{ ${ name } }}`);
    }
    for (const id of ctx.offers) {
      assert.ok(SHIPPED_ACTIONS[id], `${ ctx.id } offers ${ id }`);
      assert.equal(addReason(actionOf(id), ctx.id), '', `${ ctx.id } can run ${ id }`);
    }
  }
  // Every Next up card's kind, every stage of a fix and a review, and the Jira workspace have a context.
  for (const task of Object.keys(TASKS)) {
    assert.ok(ACTION_CONTEXTS[`next-${ task }`], task);
  }
  for (const stage of ['assess', 'code', 'draft', 'review', 'feedback', 'approved', 'merged']) {
    assert.equal(railContextId('fix', stage), `fix-${ stage }`);
  }
  for (const stage of ['agent', 'findings', 'submitted', 'response', 'approved', 'merged']) {
    assert.equal(railContextId('review', stage), `review-${ stage }`);
  }
  assert.equal(railContextId('jira', 'bug-new'), 'jira-workspace');
  assert.equal(railContextId('fix', 'nowhere'), '');
});

test('placeholders: one syntax, filled where known and left as written where not', () => {
  assert.deepEqual(placeholdersIn('Fix {{ repo }} issue {{issue}} in {{ repo }}'), ['repo', 'issue']);
  assert.equal(fillTemplate('Review {{ pr }} in {{ repo }}: {{ nope }}', PR), 'Review #19930 in rancher/dashboard: {{ nope }}');
  assert.equal(fillTemplate('{{ pr }}', { pr: '' }), '', 'an empty value is still a value');
  assert.equal(actionToken('bug'), '{{ bug }}');
});

test('the shipped prompts are the words their places send today', () => {
  const at = (id, vars) => fillTemplate(SHIPPED_ACTIONS[id].body, vars);

  assert.equal(at('full-review', PR), reviewPrompt(19930, 'rancher/dashboard'));
  assert.equal(at('review-new-commits', PR), reviewAgainPrompt(19930, 'rancher/dashboard'));
  assert.equal(at('fix-issue', PR), fixPrompt(12838, 'rancher/dashboard'));
  assert.equal(at('address-feedback', PR), expandTemplate(ANSWER_FEEDBACK_TEMPLATE, PR));
  assert.equal(at('jira-review', { bug: 'SURE-1', bugContext: '$CLAUDE_HARNESS_API/my-work/jira/SURE-1' }),
    'Use the my-jira-bug-review skill on SURE-1. The ticket, its comments and its attachments: $CLAUDE_HARNESS_API/my-work/jira/SURE-1/detail. File what you conclude for a person to approve with POST $CLAUDE_HARNESS_API/my-work/jira/SURE-1/recommendation, and report where you are with POST $CLAUDE_HARNESS_API/my-work/jira/SURE-1/run/review.');
});

test('what an action needs: its placeholders, and a built-in action\'s own; what a context lacks says why it cannot be added', () => {
  assert.deepEqual(actionNeeds(actionOf('jira-reproduce')), ['bug', 'bugContext']);
  assert.deepEqual(actionNeeds(actionOf('reply')), ['workspace']);
  assert.deepEqual(missingIn(actionOf('jira-reproduce'), 'row-review'), ['bug', 'bugContext']);
  assert.equal(addReason(actionOf('jira-reproduce'), 'row-review'), 'Needs {{ bug }}, {{ bugContext }}');
  assert.equal(addReason(actionOf('full-review'), 'row-review'), '');
  assert.equal(addReason(actionOf('merge'), 'row-issue'), 'Workbench does not do it here', 'a built-in action only where its place performs it');
  // A Discuss button is not an action button (the person, 2026-12-01): no Discuss action, no context for one.
  assert.equal(actionOf('discuss'), null);
  assert.ok(!Object.keys(ACTION_CONTEXTS).some((id) => /^discuss-/.test(id)));
});

test('defaults: everything the place can run, its own presses first in its face order, then the prompts that fit', () => {
  assert.deepEqual(defaultSelection('fix-feedback').slice(0, 2), ['merge', 'merge-commit'], 'a pull request\'s steps, in own-next.mjs\'s order');
  assert.deepEqual(defaultSelection('review-findings').slice(0, 3), ['look-again', 'go-findings', 'go-replies'], 'and somebody else\'s, in review-next.mjs\'s');
  assert.ok(defaultSelection('fix-feedback').includes('fix-ci'), 'fixing checks with the agent fits a fix workspace');
  assert.ok(!defaultSelection('fix-feedback').includes('describe'), 'a prompt kept to its places stays there');
  assert.ok(!defaultSelection('fix-feedback').includes('jira-review'), 'a bug\'s prompt needs a bug');
  assert.deepEqual(defaultSelection('row-jira').slice(0, 2), ['jira-triage', 'open-jira']);
  assert.ok(defaultSelection('jira-workspace').includes('jira-move-need-more'));
  assert.deepEqual(selectionOf('fix-feedback', { contexts: { 'fix-feedback': ['rerun-ci', 'gone'] } }), ['rerun-ci'], 'a saved button, with an id that no longer exists dropped');
});

test('the button now: the place\'s own presses with its words, the prompts that fit by the facts gate, the face its pick', () => {
  const offered = [{ id: 'address-feedback', host: 'answerFeedback' }, { id: 'rerun-ci', host: 'rerunCi', label: 'Re-run failed checks' }];
  const red = actionButton('fix-feedback', {
    vars: PR, facts: { pr: 19930, open: true, ci: 'failing', feedback: 2, own: true, stage: 'feedback' }, offered, face: 'address-feedback',
  });

  assert.equal(red.face.id, 'address-feedback');
  assert.deepEqual(red.items.map((i) => i.id), ['rerun-ci', 'address-feedback', 'fix-ci']);
  assert.deepEqual(red.items.map((i) => i.own), [true, true, false], 'fixing checks is not the rail\'s own press: it is sent as a prompt');
  assert.equal(red.items[0].host, 'rerunCi');

  const green = actionButton('fix-feedback', {
    vars: PR, facts: { pr: 19930, open: true, ci: 'passing', feedback: 2, own: true }, offered: offered.slice(0, 1), face: 'address-feedback',
  });

  assert.deepEqual(green.items.map((i) => i.id), ['address-feedback'], 'no Fix checks over a passing CI');

  // The person's order and their removal hold; the place's pick stays the face when it is there.
  const doc = { contexts: { 'fix-feedback': ['rerun-ci', 'address-feedback'] } };
  const mine = actionButton('fix-feedback', {
    vars: PR, facts: { ci: 'failing', feedback: 1, open: true }, offered, face: 'address-feedback', doc,
  });

  assert.deepEqual(mine.items.map((i) => i.id), ['rerun-ci', 'address-feedback']);
  assert.equal(mine.face.id, 'address-feedback');
  const none = actionButton('fix-feedback', { offered, doc: { contexts: { 'fix-feedback': [] } } });

  assert.equal(none.face, null);
  assert.equal(none.empty, true, 'an emptied button is Edit actions… alone');
  // A prompt whose values are not there now is not offered: a fix at Assess before its pull request.
  const assess = actionButton('fix-assess', { vars: { ...PR, pr: '', prNumber: '' }, facts: { pr: 0, ci: 'failing', open: true }, offered: ['fix-issue'], face: 'fix-issue' });

  assert.deepEqual(assess.items.map((i) => i.id), ['fix-issue']);
});

test('labels: the place\'s own words until the person edits the label, then theirs, filled', () => {
  const doc = normalizeActionsDoc({ edited: { 'jira-review': { label: 'Look at {{ bug }}' } } });
  const plainButton = actionButton('jira-workspace', { vars: { bug: 'SURE-9', bugContext: 'x' }, offered: [{ id: 'jira-review', label: 'Review it' }], face: 'jira-review' });
  const edited = actionButton('jira-workspace', {
    vars: { bug: 'SURE-9', bugContext: 'x' }, offered: [{ id: 'jira-review', label: 'Review it' }], face: 'jira-review', doc,
  });

  assert.equal(plainButton.face.label, 'Review it');
  assert.equal(edited.face.label, 'Look at SURE-9');
});

test('a clone runs as its own prompt; a clone of a built-in action does what the original does, where it is offered', () => {
  const doc = normalizeActionsDoc({
    custom: {
      'address-feedback-copy-1': {
        label: 'Answer {{ pr }} briefly', kind: 'prompt', body: 'Be brief about {{ pr }}.', from: 'address-feedback',
      },
      'merge-copy-1': {
        label: 'Ship {{ pr }}', kind: 'builtin', body: '', from: 'merge',
      },
    },
    contexts: { 'fix-approved': ['merge-copy-1', 'address-feedback-copy-1'] },
  });
  const b = actionButton('fix-approved', {
    vars: PR, facts: { feedback: 1, open: true }, offered: [{ id: 'merge', host: 'merge' }], face: 'merge', doc,
  });

  assert.deepEqual(b.items.map((i) => [i.id, i.label, i.own, i.host]), [['merge-copy-1', 'Ship #19930', true, 'merge'], ['address-feedback-copy-1', 'Answer #19930 briefly', false, '']]);
  assert.equal(b.face.id, 'merge-copy-1', 'the first offered when the place\'s pick is not on the button');
  assert.deepEqual(actionPrompt('address-feedback-copy-1', PR, doc), { kind: 'prompt', text: 'Be brief about #19930.', title: 'Answer #19930 briefly' });
  assert.equal(whereUsed(actionOf('merge-copy-1', doc), doc), 'Your action');
  assert.equal(actionPrompt('merge', PR, doc), null, 'a built-in action sends nothing');
});

test('a script is run by the workspace\'s agent, as written', () => {
  const doc = normalizeActionsDoc({ edited: { 'resolve-conflicts': { kind: 'script', body: 'git rebase origin/{{ repo }}' } } });
  const sent = actionPrompt('resolve-conflicts', PR, doc);

  assert.equal(sent.kind, 'script');
  assert.equal(sent.text, scriptPrompt('git rebase origin/rancher/dashboard'));
  assert.match(sent.text, /```sh\ngit rebase origin\/rancher\/dashboard\n```/);
  assert.equal(editedTemplate('resolve-conflicts', doc), '', 'a change of kind is not the place\'s own press with new words');
});

test('the document: normalized, the old edits read as edits of their actions, and handed back to the rail\'s own presses', () => {
  assert.deepEqual(normalizeActionsDoc(null), {
    v: 3, contexts: {}, edited: {}, custom: {},
  });
  const cleaned = normalizeActionsDoc({
    contexts: { 'fix-code': ['create-pr', 'create-pr', 3] }, edited: { 'merge': { body: 'x', label: 'Squash' }, nope: { label: 'x' }, 'fix-ci': { kind: 'builtin' } }, custom: { merge: { label: 'x', kind: 'prompt' }, mine: { label: 'Mine', kind: 'bogus' } }, other: 1,
  });

  assert.deepEqual(cleaned, {
    v: 3, contexts: { 'fix-code': ['create-pr'] }, edited: { merge: { label: 'Squash', body: 'x' } }, custom: {},
  });
  // Before version 3 the workspace had names of its own for what the pull request's window does.
  const older = normalizeActionsDoc({
    v: 2, contexts: { 'fix-draft': ['mark-ready', 'add-reviewer', 'request-reviewers'], 'review-findings': ['request-changes', 'approve'] }, edited: { 'ship-with-comments': { label: 'Fine by me' } }, custom: { mine: { label: 'Mine', kind: 'builtin', from: 'post-comments' } },
  });

  assert.deepEqual(older.contexts, { 'fix-draft': ['mark-ready', 'request-reviewers'], 'review-findings': ['post-request-changes', 'ship-without'] });
  assert.deepEqual([older.edited['post-approve'].label, older.custom.mine.from], ['Fine by me', 'post-comments-only']);
  const legacy = { answerFeedback: 'Be quick on {{ pr }}', 'my-pr-address-feedback': 'older', startFix: 'Fix {{ issue }} now', unrelated: 'x' };
  const doc = withLegacyPrompts({ edited: { 'fix-issue': { body: 'Mine wins' } } }, legacy);

  assert.equal(doc.edited['address-feedback'].body, 'Be quick on {{ pr }}', 'the first old key of an action wins');
  assert.equal(doc.edited['fix-issue'].body, 'Mine wins', 'the document\'s own edit wins over an old one');
  assert.deepEqual(legacyKeysIn(legacy).sort(), ['answerFeedback', 'my-pr-address-feedback', 'startFix']);
  assert.equal(LEGACY_PROMPT_KEYS.reviewAgain, 'review-new-commits');
  assert.deepEqual(legacyPromptsOf(doc), { startFix: 'Mine wins', answerFeedback: 'Be quick on {{ pr }}', 'my-pr-address-feedback': 'Be quick on {{ pr }}' });
  // The round trip: what a save writes reads back the same.
  assert.deepEqual(normalizeActionsDoc(JSON.parse(JSON.stringify(doc))), doc);
});

test('Delete the workspace is a red row in every caret, and no other row is', () => {
  const button = actionButton('fix-approved', { offered: ['merge', 'open-pr-view', 'delete-workspace'], face: 'merge' });

  assert.deepEqual(button.items.filter((item) => item.danger).map((item) => item.id), ['delete-workspace']);
});

test('a button a person ordered before there were two ways to merge has the other one after it, once', () => {
  const saved = { contexts: { 'fix-approved': ['merge', 'rerun-ci'], 'row-bot': ['bot-review', 'bot-merge'], 'fix-code': ['create-pr'] } };
  const doc = normalizeActionsDoc(saved);

  assert.deepEqual(doc.contexts, { 'fix-approved': ['merge', 'merge-commit', 'rerun-ci'], 'row-bot': ['bot-review', 'bot-merge', 'bot-merge-commit'], 'fix-code': ['create-pr'] });
  // Saved since, one they took out stays out.
  assert.deepEqual(normalizeActionsDoc({ ...doc, contexts: { 'fix-approved': ['merge'] } }).contexts, { 'fix-approved': ['merge'] });
});

test('a row that opens GitHub has the new tab\'s icon in every place, by the action and not by the place', () => {
  const offered = ['merge', 'conflicts-github', 'open-github'].map((id) => ({ id, host: id }));

  for (const context of ['fix-approved', 'pr-view']) {
    const { items } = actionButton(context, { vars: PR, facts: { pr: 19930, open: true, own: true }, offered, face: 'merge' });
    const icon = (id) => items.find((i) => i.id === id)?.icon;

    assert.deepEqual([icon('merge'), icon('conflicts-github'), icon('open-github')], [undefined, 'icon-external-link', 'icon-external-link'], context);
  }
  const button = fs.readFileSync(new URL('../components/actions/ActionButton.vue', import.meta.url), 'utf8');

  assert.match(button, /\.\.\.\(item\.icon \? \{ icon: item\.icon \} : \{\}\),/, 'the caret');
  assert.match(button, /\.\.\.\(row\.icon \? \{ icon: row\.icon \} : \{\}\),/, 'and a phone\'s sheet');
});
