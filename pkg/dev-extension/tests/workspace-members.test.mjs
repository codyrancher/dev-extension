// V83: nobody could find sharing. Members opened from the inbox alone, though the design has it in the caret of a
// workspace's stage button, just above Delete the workspace, for its owner (designs/multi-user, 4.1). The page is opened
// here as each person who may (own-workspace-rig.mjs): the owner finds it there, and a link opens it too, whether or not
// the workspace runs. Nobody else has it, by either way.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { linkOf } from '../workspace-link.mjs';
import { pageRigOpener } from './page-rig-wait.mjs';

const run = pageRigOpener(path.join(path.dirname(fileURLToPath(import.meta.url)), 'own-workspace-rig.mjs'));

/** Members is open over the page: its own field is drawn. */
const open = (page) => page.buttons.includes('members-search');
const last = (page) => page.looks.at(-1).text;
const CARET = { label: 'More actions for' };
const TITLE = /Fix the list's order/;
const SHOWN = { draws: 'members-search' };

function opened(name, scenario, check) {
  const loading = run({ runMs: 0, ...scenario });

  loading.catch(() => {});
  test(name, async() => {
    const page = await loading;

    assert.deepEqual(page.errors, []);
    check(page);
  });
}

opened('the owner has Members in the caret, just above Delete the workspace', { press: [CARET], until: { draws: 'action-delete-workspace' } }, (page) => {
  const at = page.menu.indexOf('action-members');

  assert.ok(at >= 0);
  assert.equal(page.menu[at + 1], 'action-delete-workspace');
  assert.equal(open(page), false, 'and it is not open before it is picked');
});

const PAUSED = { is: 'paused', hand: false, until: { says: /is paused/ } };
const CARD = 'dev-workspace-start-action-more';

opened('paused, the owner\'s card has Members and Delete the workspace behind Start it', { ...PAUSED, press: [CARD] }, (page) => {
  assert.match(last(page), /is paused/);
  assert.deepEqual(page.menu, ['action-members', 'action-delete-workspace']);
});

opened('Members picked there opens the sheet', { ...PAUSED, press: [CARD, 'action-members'], until: SHOWN }, (page) => {
  assert.equal(open(page), true);
});

opened('Delete picked there asks first, and says what could not be checked', { ...PAUSED, press: [CARD, 'action-delete-workspace'], until: { says: /could not be checked/ } }, (page) => {
  assert.match(last(page), /Delete the workspace “Fix the list's order”\?/);
  assert.match(last(page), /It could not be checked for work that is not on GitHub, which would be lost\./);
  assert.deepEqual(page.calls.filter((c) => c.method === 'DELETE'), []);
});

opened('confirmed, it is deleted and the page goes to the Workspaces page', { ...PAUSED, press: [CARD, 'action-delete-workspace', { text: 'Delete' }], until: { says: /Create workspace/ } }, (page) => {
  assert.deepEqual(page.calls.filter((c) => c.method === 'DELETE').map((c) => c.where.replace(/^.*\/devapis\/(\w+)\/proxy/, '/$1').split('?')[0]), ['/workspaces/lte-issue-101']);
  assert.match(last(page), /Create workspace/);
});

for (const as of ['collaborator', 'viewer']) {
  opened(`a paused workspace shared with a ${ as } has no caret`, { ...PAUSED, as }, (page) => {
    assert.match(last(page), /is paused/);
    assert.equal(page.buttons.includes(CARD), false);
  });
}

opened('while it starts the card has neither', { is: 'starting', runMs: 3000, until: { says: /Starting “Fix the list's order”/ } }, (page) => {
  assert.equal(page.buttons.includes(CARD), false);
});

opened('picked, it opens over the page and says that it is about every workspace they have', { press: [CARET, 'action-members'], until: SHOWN }, (page) => {
  assert.equal(open(page), true);
  assert.match(last(page), /The people who can see your workspaces\. Viewers follow every workspace you have, now and later:/);
  assert.match(last(page), /Fix the list's order/, 'the page is still there under it');
});

opened('closed, the page is as it was', { press: [CARET, 'action-members', { label: 'Close' }], until: { says: TITLE } }, (page) => {
  assert.equal(open(page), false);
  assert.match(last(page), /Fix the list's order/);
});

opened('on a phone it is in the sheet the caret opens', { size: 'phone', press: [CARET, 'ui-action-sheet-x:members'], until: SHOWN }, (page) => {
  assert.equal(open(page), true);
});

for (const [is, said] of [['ready', TITLE], ['paused', /is paused/]]) {
  opened(`its link opens it for the owner of a workspace that is ${ is }, and is taken off the address`, { is, open: 'members', hand: false, until: { ...SHOWN, says: said } }, (page) => {
    assert.equal(open(page), true);
    assert.match(last(page), said);
    assert.equal(page.address, '');
  });
}

opened('a collaborator\'s caret has neither Members nor Delete', { as: 'collaborator', press: [CARET], until: { draws: 'edit-actions' } }, (page) => {
  assert.ok(page.menu.includes('edit-actions'), 'the caret is open');
  assert.deepEqual(page.menu.filter((id) => /members|delete/.test(id)), []);
});

opened('a viewer has no such button', { as: 'viewer', runMs: 3000, until: { says: TITLE } }, (page) => {
  assert.equal(page.buttons.includes('dev-stage-primary'), false);
});

for (const [who, scenario, says] of [['a collaborator', { as: 'collaborator' }, TITLE], ['a viewer', { as: 'viewer' }, TITLE], ['an administrator whose workspace it isn\'t', { as: 'none', admin: true }, /You can't open this workspace/]]) {
  opened(`its link opens nothing for ${ who }`, { ...scenario, open: 'members', runMs: 3500, until: { says } }, (page) => {
    assert.equal(open(page), false);
    assert.deepEqual(page.calls.filter((c) => c.route === '/members' && c.status), [], 'and nobody\'s members are read for it');
  });
}

test('the link is Members, and not one of the views the rail draws', () => {
  assert.deepEqual(linkOf({ open: 'members' }), { members: true });
});
