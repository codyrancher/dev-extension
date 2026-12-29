// V74: from 2026-12-11 nobody without the administrator role could open their own workspace, on any Rancher. The page read
// the workspace out of Kubernetes, and admin-hold.mjs held that read for administrators. So the page is opened here as
// each person who may open it (own-workspace-rig.mjs), in each state a workspace has, with every request it makes or
// holds back told apart. A new read that a member's page can't have fails here, whatever it is for.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { pageRigOpener } from './page-rig-wait.mjs';

const run = pageRigOpener(path.join(path.dirname(fileURLToPath(import.meta.url)), 'own-workspace-rig.mjs'));

/**
 * What a member's page has held or refused on every one of Workbench's pages, none of it the workspace's: the
 * administrators' agent, the store's apps and repositories, the release and the layout for everyone, and Apps Plus.
 */
const AROUND = [
  /^\/apis\/apps\/v1\/namespaces\/dev-agents\/deployments\/agent$/, /^\/v1\/catalog\.cattle\.io\.(?:apps|clusterrepos)(?:\/|$)/,
  /^\/v1\/configmaps\/dev-system\/dev-(?:my-work|release)$/, /^\/apis\/apiextensions\.k8s\.io\/v1\/customresourcedefinitions\//,
  /^\/v1\/appsplus\.io\.appinstances?$/,
];

const CANT = /You can't open this workspace/;
const PAGE = /How it works/;
/** Workbench never says this for an answer that was a refusal. */
const NOT_ANSWERING = /dev-api (?:is not|isn't) answering/;

/** Every page runs that long at least: what it holds back or is refused may be asked for after it has drawn. */
const open = (scenario) => run({ runMs: 3500, ...scenario });

const where = (c) => String((c.kind === 'dev-api' && c.route) || c.where || '').replace(/^\/k8s\/clusters\/local/, '').split('?')[0];
const last = (page) => page.looks.at(-1).text;
const ever = (page, re) => page.looks.some((l) => re.test(l.text));
const asked = (page, re) => page.calls.filter((c) => re.test(`${ c.method } ${ where(c) }`));

/** What the page held back or was refused about the workspace. */
function stopped(page) {
  return [
    ...page.held.map((h) => ({ what: 'held', at: where(h) })),
    ...page.calls.filter((c) => [401, 403].includes(c.status)).map((c) => ({ what: 'refused', at: where(c) })),
  ].filter((c) => !AROUND.some((re) => re.test(c.at))).map((c) => `${ c.what } ${ c.at }`);
}

/** Opens `scenario` and runs `check` on it, having seen that nothing was held, refused or thrown. */
function opened(name, scenario, check) {
  const loading = open(scenario);

  loading.catch(() => {});
  test(name, async() => {
    const page = await loading;

    assert.deepEqual(stopped(page), []);
    assert.deepEqual(page.errors, []);
    assert.equal(ever(page, NOT_ANSWERING), false);
    check(page);
  });
}

const STARTING = /Starting “Fix the list's order”/;
const WAITING = /Waiting for “Fix the list's order” to answer/;

opened('their own, running: the workspace\'s page', { is: 'ready', until: { says: PAGE, draws: 'dev-conversation-new' } }, (page) => {
  assert.match(last(page), PAGE);
  assert.equal(ever(page, CANT), false);
  assert.ok(page.buttons.includes('dev-conversation-new'));
  assert.equal(asked(page, /^GET \/v1\/(?:namespaces|apps\.deployments\/dev-lte)/).length, 0, 'its namespace is not read');
});

opened('their own, just made: its setup, though dev-api\'s list hasn\'t got it yet', { is: 'early', listedOnce: STARTING, until: { says: STARTING } }, (page) => {
  assert.match(last(page), STARTING);
  assert.equal(ever(page, CANT), false, 'and it is never said not to be theirs');
});

opened('their own, just made, while dev-api\'s list can\'t be read: it is waited for', { is: 'early', listedOnce: WAITING, quiet: true, until: { says: WAITING } }, (page) => {
  assert.match(last(page), WAITING);
  assert.equal(ever(page, CANT), false);
});

opened('their own, new', { is: 'new', until: { says: STARTING } }, (page) => {
  assert.match(last(page), STARTING);
});

opened('their own, setting up', { is: 'setup', until: { says: STARTING } }, (page) => {
  assert.match(last(page), STARTING);
});

opened('their own, setting up, while dev-api can\'t say how far it is: Kubernetes is not asked instead', { is: 'setup', noStart: true, until: { says: STARTING } }, (page) => {
  assert.match(last(page), STARTING);
});

opened('their own, paused: opening it starts it, and its page comes by itself', { is: 'paused', until: { says: PAGE } }, (page) => {
  assert.equal(ever(page, STARTING), true);
  assert.equal(asked(page, /^\w+ \/workspaces\/lte-issue-101\/running$/).length, 1);
  assert.match(last(page), PAGE);
});

opened('their own, with its dev server on the way: the page, and the server\'s line', { is: 'ready', server: true, until: { says: /Getting its dependencies ready/ } }, (page) => {
  assert.match(last(page), /Getting its dependencies ready/);
  assert.match(last(page), PAGE);
});

opened('a review\'s, with its pull request open', { is: 'pr', open: 'pr', until: { says: /Sort the list by name/ } }, (page) => {
  assert.match(last(page), /Sort the list by name/);
  assert.match(last(page), PAGE);
});

opened('the change', { is: 'ready', open: 'review', until: { says: /list\.js/ } }, (page) => {
  assert.match(last(page), /list\.js/);
});

opened('the tools: Open, but for a Rancher, which says whose it is', { is: 'ready', press: ['dev-for-review-tools'], until: { draws: 'workspace-tools-shut-rancher' } }, (page) => {
  assert.match(last(page), /Rancher ?Running ?Only an administrator can open it for now\./);
  assert.ok(page.buttons.includes('workspace-tools-shut-rancher'));
  assert.equal(page.buttons.includes('workspace-tools-shut-storybook'), false);
});

opened('the shared sites, which only an administrator\'s page can list: never "nothing is shared"', { is: 'ready', press: ['dev-for-review-share'], until: { says: /The shared sites can't be listed/ } }, (page) => {
  assert.match(last(page), /The shared sites can't be listed/);
  assert.doesNotMatch(last(page), /Nothing is shared yet/);
});

opened('missing from one read of the list, then on it again: the page is back', { is: 'ready', gone: { once: PAGE, until: CANT }, until: { said: CANT, says: PAGE } }, (page) => {
  assert.equal(ever(page, CANT), true, 'it was gone for a while');
  assert.match(last(page), PAGE);
});

const WORKS = /You work in it as yourself\./;

opened('shared with them as a collaborator, running', { is: 'ready', as: 'collaborator', until: { says: WORKS, draws: 'dev-conversation-new' } }, (page) => {
  assert.match(last(page), /Alex Chen's workspace\. You work in it as yourself\./);
  assert.ok(page.buttons.includes('dev-conversation-new'));
});

opened('shared with them as a collaborator, paused: they start it', { is: 'paused', as: 'collaborator', until: { says: PAGE } }, (page) => {
  assert.equal(asked(page, /^\w+ \/workspaces\/lte-issue-101\/running$/).length, 1);
  assert.match(last(page), PAGE);
});

/** What dev-api or Rancher would refuse a viewer, and the page therefore never asks. */
const NOT_A_VIEWERS = /\/(?:running|prepare|status\/refresh|exec)$/;

function views(page) {
  assert.deepEqual(asked(page, NOT_A_VIEWERS), []);
  for (const button of ['dev-conversation-new', 'dev-conversation-new-first', 'dev-for-review-tools', 'dev-for-review-share', 'dev-stage-primary']) {
    assert.equal(page.buttons.includes(button), false, button);
  }
}

const FOLLOWS = /You can follow it, but not work in it\./;

opened('shared with them to look at, running', { is: 'ready', as: 'viewer', until: { says: FOLLOWS } }, (page) => {
  assert.match(last(page), /Alex Chen's workspace\. You can follow it, but not work in it\./);
  // V86: the list is of their own agent alone, so the page says nothing of whether Alex has any.
  assert.match(last(page), /You have no conversations here\. To start one, ask Alex to make you a collaborator\./);
  assert.equal(ever(page, /Alex has no conversations|No conversation has been started/), false);
  views(page);
});

opened('shared with them to look at, paused: who can start it, and no Start', { is: 'paused', as: 'viewer', until: { says: /is paused/ } }, (page) => {
  assert.match(last(page), /“Fix the list's order” is paused ?Alex or a collaborator can start it\./);
  assert.doesNotMatch(last(page), /Start it/);
  views(page);
});

opened('shared with them to look at, setting up', { is: 'setup', as: 'viewer', until: { says: STARTING } }, (page) => {
  assert.match(last(page), STARTING);
  views(page);
});

opened('shared with them to look at, with its dev server on the way', { is: 'ready', as: 'viewer', server: true, until: { says: PAGE } }, (page) => {
  assert.match(last(page), PAGE);
  views(page);
});

for (const view of ['review', 'browser', 'share']) {
  opened(`shared with them to look at, by a link to its ${ view }: the page without it`, { is: 'ready', as: 'viewer', open: view, until: { says: PAGE } }, (page) => {
    assert.match(last(page), PAGE);
    views(page);
  });
}

opened('shared to look at, then to work in: the page follows', { is: 'ready', as: 'viewer', turns: { once: FOLLOWS, as: 'collaborator' }, until: { says: WORKS, draws: 'dev-conversation-new' } }, (page) => {
  assert.equal(ever(page, FOLLOWS), true);
  assert.match(last(page), WORKS);
  assert.ok(page.buttons.includes('dev-conversation-new'));
});

/** Opens `scenario`, in which something of the workspace's is refused on purpose. */
function refused(name, scenario, check) {
  const loading = open(scenario);

  loading.catch(() => {});
  test(name, async() => {
    const page = await loading;

    assert.deepEqual(page.held.map(where).filter((at) => !AROUND.some((re) => re.test(at))), []);
    assert.deepEqual(page.errors, []);
    assert.equal(ever(page, NOT_ANSWERING), false);
    check(page);
  });
}

refused('shared, and then not any more: said so', { is: 'ready', as: 'viewer', turns: { once: FOLLOWS, as: '' }, until: { says: CANT } }, (page) => {
  assert.match(last(page), CANT);
});

// Rancher lets the owner into a workspace's namespace up to a minute after it joins their project.
refused('not in the owner\'s project yet: the change says so and comes by itself', {
  is: 'ready', open: 'review', joinsMs: 6000, until: { says: /list\.js/ },
}, (page) => {
  assert.equal(ever(page, /The change can't be read yet\. This page asks again by itself\./), true);
  assert.equal(ever(page, /connection to the pod failed/), false);
  assert.match(last(page), /list\.js/);
});

refused('nor its browser', { is: 'ready', open: 'browser', joinsMs: 4000, until: { said: /It can't be opened yet/, not: /It can't be opened yet/ } }, (page) => {
  assert.equal(ever(page, /It can't be opened yet\. This page asks again by itself\./), true);
  assert.doesNotMatch(last(page), /It can't be opened yet/);
});

// An administrator's page reads the workspace as it always has, its own start and everybody else's.
for (const as of ['owner', 'collaborator']) {
  opened(`an administrator's page stays as it is (${ as })`, { is: 'ready', admin: true, as, until: { says: PAGE, asked: 'POST /workspaces/lte-issue-101/prepare' } }, (page) => {
    assert.match(last(page), PAGE);
    assert.deepEqual(page.held, []);
    assert.ok(asked(page, /^GET \/v1\/namespaces\/dev-lte-issue-101$/).length > 0);
    assert.ok(asked(page, /^GET \/v1\/apps\.deployments\/dev-lte-issue-101$/).length > 0);
    assert.ok(asked(page, /^POST \/workspaces\/lte-issue-101\/prepare$/).length > 0);
  });
}
