// V74: from 2026-12-11 nobody without the administrator role could open their own workspace, on any Rancher. The page read
// the workspace out of Kubernetes, and admin-hold.mjs held that read for administrators. So the page is opened here as
// each person who may open it (own-workspace-rig.mjs), in each state a workspace has, with every request it makes or
// holds back told apart. A new read that a member's page can't have fails here, whatever it is for.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const RIG = path.join(path.dirname(fileURLToPath(import.meta.url)), 'own-workspace-rig.mjs');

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

/** How long a page runs after it opened, unless a scenario needs longer. */
const RUN_MS = 3500;
/** Three pages at a time: each is a whole page's code, loaded and run. */
const slots = [Promise.resolve(), Promise.resolve(), Promise.resolve()];
let next = 0;

function load(scenario) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', RIG, JSON.stringify({ runMs: RUN_MS, ...scenario })], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (d) => {
      stdout += d;
    });
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      const line = stdout.split('\n').find((l) => l.startsWith('PAGE-RIG '));

      return line ? resolve({ ...JSON.parse(line.slice('PAGE-RIG '.length)), stderr }) : reject(new Error(`the rig printed nothing (exit ${ code }): ${ stderr.slice(-2000) }`));
    });
  });
}

function open(scenario) {
  const at = next++ % slots.length;
  const page = slots[at].then(() => load(scenario));

  slots[at] = page.catch(() => {});

  return page;
}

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
    assert.doesNotMatch(page.stderr, /nothing to press/);
    check(page);
  });
}

const STARTING = /Starting “Fix the list's order”/;

opened('their own, running: the workspace\'s page', { is: 'ready' }, (page) => {
  assert.match(last(page), PAGE);
  assert.equal(ever(page, CANT), false);
  assert.ok(page.buttons.includes('dev-conversation-new'));
  assert.equal(asked(page, /^GET \/v1\/(?:namespaces|apps\.deployments\/dev-lte)/).length, 0, 'its namespace is not read');
});

opened('their own, just made: its setup, though dev-api\'s list hasn\'t got it yet', { is: 'early', runMs: 6000 }, (page) => {
  assert.match(last(page), STARTING);
  assert.equal(ever(page, CANT), false, 'and it is never said not to be theirs');
});

opened('their own, just made, while dev-api\'s list can\'t be read: it is waited for', { is: 'early', quiet: true }, (page) => {
  assert.match(last(page), /Waiting for “Fix the list's order” to answer/);
  assert.equal(ever(page, CANT), false);
});

opened('their own, new', { is: 'new' }, (page) => {
  assert.match(last(page), STARTING);
});

opened('their own, setting up', { is: 'setup' }, (page) => {
  assert.match(last(page), STARTING);
});

opened('their own, setting up, while dev-api can\'t say how far it is: Kubernetes is not asked instead', { is: 'setup', noStart: true }, (page) => {
  assert.match(last(page), STARTING);
});

opened('their own, paused: opening it starts it, and its page comes by itself', { is: 'paused', runMs: 7000 }, (page) => {
  assert.equal(ever(page, STARTING), true);
  assert.equal(asked(page, /^\w+ \/workspaces\/lte-issue-101\/running$/).length, 1);
  assert.match(last(page), PAGE);
});

opened('their own, with its dev server on the way: the page, and the server\'s line', { is: 'ready', server: true }, (page) => {
  assert.match(last(page), /Getting its dependencies ready/);
  assert.match(last(page), PAGE);
});

opened('a review\'s, with its pull request open', { is: 'pr', open: 'pr' }, (page) => {
  assert.match(last(page), /Sort the list by name/);
  assert.match(last(page), PAGE);
});

opened('the change', { is: 'ready', open: 'review', runMs: 7000 }, (page) => {
  assert.match(last(page), /list\.js/);
});

opened('the tools: Open, but for a Rancher, which says whose it is', { is: 'ready', press: ['dev-for-review-tools'] }, (page) => {
  assert.match(last(page), /Rancher ?Running ?Only an administrator can open it for now\./);
  assert.ok(page.buttons.includes('workspace-tools-shut-rancher'));
  assert.equal(page.buttons.includes('workspace-tools-shut-storybook'), false);
});

opened('the shared sites, which only an administrator\'s page can list: never "nothing is shared"', { is: 'ready', press: ['dev-for-review-share'] }, (page) => {
  assert.match(last(page), /The shared sites can't be listed/);
  assert.doesNotMatch(last(page), /Nothing is shared yet/);
});

opened('missing from one read of the list, then on it again: the page is back', { is: 'ready', goneMs: [2500, 4500], runMs: 7000 }, (page) => {
  assert.equal(ever(page, CANT), true, 'it was gone for a while');
  assert.match(last(page), PAGE);
});

opened('shared with them as a collaborator, running', { is: 'ready', as: 'collaborator' }, (page) => {
  assert.match(last(page), /Alex Chen's workspace\. You work in it as yourself\./);
  assert.ok(page.buttons.includes('dev-conversation-new'));
});

opened('shared with them as a collaborator, paused: they start it', { is: 'paused', as: 'collaborator', runMs: 7000 }, (page) => {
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

opened('shared with them to look at, running', { is: 'ready', as: 'viewer' }, (page) => {
  assert.match(last(page), /Alex Chen's workspace\. You can read it\./);
  views(page);
});

opened('shared with them to look at, paused: who can start it, and no Start', { is: 'paused', as: 'viewer' }, (page) => {
  assert.match(last(page), /“Fix the list's order” is paused ?Alex or a collaborator can start it\./);
  assert.doesNotMatch(last(page), /Start it/);
  views(page);
});

opened('shared with them to look at, setting up', { is: 'setup', as: 'viewer' }, (page) => {
  assert.match(last(page), STARTING);
  views(page);
});

opened('shared with them to look at, with its dev server on the way', { is: 'ready', as: 'viewer', server: true }, (page) => {
  assert.match(last(page), PAGE);
  views(page);
});

for (const view of ['review', 'browser', 'share']) {
  opened(`shared with them to look at, by a link to its ${ view }: the page without it`, { is: 'ready', as: 'viewer', open: view }, (page) => {
    assert.match(last(page), PAGE);
    views(page);
  });
}

opened('shared to look at, then to work in: the page follows', { is: 'ready', as: 'viewer', turns: { afterMs: 3500, as: 'collaborator' }, runMs: 7000 }, (page) => {
  assert.equal(ever(page, /You can read it\./), true);
  assert.match(last(page), /You work in it as yourself\./);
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

refused('shared, and then not any more: said so', { is: 'ready', as: 'viewer', turns: { afterMs: 3500, as: '' }, runMs: 7000 }, (page) => {
  assert.match(last(page), CANT);
});

// Rancher lets the owner into a workspace's namespace up to a minute after it joins their project.
refused('not in the owner\'s project yet: the change says so and comes by itself', {
  is: 'ready', open: 'review', joinsMs: 6000, runMs: 20_000,
}, (page) => {
  assert.equal(ever(page, /The change can't be read yet\. This page asks again by itself\./), true);
  assert.equal(ever(page, /connection to the pod failed/), false);
  assert.match(last(page), /list\.js/);
});

refused('nor its browser', { is: 'ready', open: 'browser', joinsMs: 4000, runMs: 14_000 }, (page) => {
  assert.equal(ever(page, /It can't be opened yet\. This page asks again by itself\./), true);
  assert.doesNotMatch(last(page), /It can't be opened yet/);
});

// An administrator's page reads the workspace as it always has, its own start and everybody else's.
for (const as of ['owner', 'collaborator']) {
  opened(`an administrator's page stays as it is (${ as })`, { is: 'ready', admin: true, as }, (page) => {
    assert.match(last(page), PAGE);
    assert.deepEqual(page.held, []);
    assert.ok(asked(page, /^GET \/v1\/namespaces\/dev-lte-issue-101$/).length > 0);
    assert.ok(asked(page, /^GET \/v1\/apps\.deployments\/dev-lte-issue-101$/).length > 0);
    assert.ok(asked(page, /^POST \/workspaces\/lte-issue-101\/prepare$/).length > 0);
  });
}
