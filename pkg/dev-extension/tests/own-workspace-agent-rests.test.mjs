// V77: everybody but the person with the original agent has an agent of their own, which rests after two hours and has not
// run at all when they are new. A workspace's page asked it for the conversations as if it were up, so they read "The
// conversations could not be read" for as long as they looked, New conversation was refused, and so was the first
// sign-in to Claude Code. The page is opened here as that person (own-workspace-rig.mjs), with their agent in each state
// it has, and the person with the original agent beside them, whose page is the one it was.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { pageRigOpener } from './page-rig-wait.mjs';

const open = pageRigOpener(path.join(path.dirname(fileURLToPath(import.meta.url)), 'own-workspace-rig.mjs'));

const ever = (page, re) => page.looks.some((l) => re.test(l.text));
const last = (page) => page.looks.at(-1).text;
const asked = (page, method, route) => page.calls.filter((c) => c.kind === 'dev-api' && c.method === method && (typeof route === 'string' ? c.route === route : route.test(c.route)));
/** What the page asked the agent's pod for, and what of that was refused because it isn't up. */
const ofAgent = (page) => page.calls.filter((c) => c.kind === 'dev-api' && c.via !== 'socket' && (c.route.startsWith('/agents-api/') || /^\/conversations\/[^/]+\//.test(c.route) || (c.route === '/conversations' && c.method === 'POST')));
const refused = (page) => ofAgent(page).filter((c) => c.status >= 400).map((c) => `${ c.method } ${ c.route }`);

const UNREAD = /could not be read|agents-api|is stopped/;
const STARTING = /Starting your agent…This takes about a minute\./;
/** The conversation the workspace has, open in its strip. */
const LISTED = /Reading this conversation…/;
const HERE = { says: LISTED, not: STARTING };

/**
 * The workspace's conversation is open, and came as the agent did. On the page's own beat it would come too, some 10 s
 * later, and a wait for it can't tell the two apart.
 */
function came(page) {
  const after = page.looks.find((l) => LISTED.test(l.text))?.at - page.upAt;

  assert.ok(after < 7000, `drawn ${ after } ms after the agent was up`);
  assert.match(last(page), LISTED);
  assert.doesNotMatch(last(page), STARTING);
}

/** Opens `scenario` and runs `check`, having seen no error line about the agent, no refused request and nothing thrown. */
function opened(name, scenario, check) {
  const loading = open({ runMs: 0, ...scenario });

  loading.catch(() => {});
  test(name, async() => {
    const page = await loading;

    assert.deepEqual(page.errors, []);
    assert.deepEqual(refused(page), [], 'nothing is asked of an agent that isn\'t up');
    assert.equal(ever(page, UNREAD), false, 'and it is never said that something could not be read');
    check(page);
  });
}

for (const as of ['owner', 'collaborator']) {
  opened(`${ as }: an agent at rest is started, which the page says, and the conversations come by themselves`, { agent: 'stopped', as, until: HERE }, (page) => {
    assert.equal(asked(page, 'POST', '/me/agent/start').length, 1);
    assert.equal(ever(page, STARTING), true);
    came(page);
  });
}

opened('one on its way already is waited for, not started again', { agent: 'starting', agentMs: 3000, until: HERE }, (page) => {
  assert.equal(asked(page, 'POST', '/me/agent/start').length, 0);
  assert.equal(ever(page, STARTING), true);
  came(page);
});

opened('one waiting for room says so, and the conversations come once there is some', { agent: 'no-room', agentMs: 4000, until: HERE }, (page) => {
  assert.equal(asked(page, 'POST', '/me/agent/start').length, 0);
  assert.equal(ever(page, /Your agent is waiting for room on this Rancher\./), true);
  came(page);
});

const FAILED = /Your agent didn't startIts image couldn't be downloaded\.Try again/;

opened('one that didn\'t start says why, and is not started again for looking', { agent: 'failed', runMs: 4000, until: { says: FAILED } }, (page) => {
  assert.equal(asked(page, 'POST', '/me/agent/start').length, 0);
  assert.match(last(page), FAILED);
});

opened('its Try again starts it, and the conversations come', { agent: 'failed', press: ['agent-state-face'], until: HERE }, (page) => {
  assert.equal(asked(page, 'POST', '/me/agent/start').length, 1);
  assert.equal(ever(page, STARTING), true);
  came(page);
});

for (const agent of ['stopped', 'starting', 'failed', 'no-room']) {
  opened(`New conversation pressed twice, the agent ${ agent }: one conversation, once it is up`, { agent, agentMs: 2500, press: [{ twice: 'dev-conversation-new' }], until: { asked: 'POST /conversations', not: STARTING } }, (page) => {
    assert.equal(asked(page, 'POST', '/conversations').length, 1);
    assert.equal(asked(page, 'POST', '/me/agent/start').length, ['stopped', 'failed'].includes(agent) ? 1 : 0);
    assert.ok(page.text.length && !STARTING.test(last(page)), 'its state is not drawn any more');
  });
}

const NONE = /You have no conversations here\./;

opened('a viewer\'s page starts no agent of theirs and asks it for nothing', { agent: 'stopped', as: 'viewer', runMs: 4000, until: { says: NONE } }, (page) => {
  assert.equal(asked(page, 'POST', '/me/agent/start').length, 0);
  assert.deepEqual(ofAgent(page), []);
  assert.match(last(page), NONE);
});

opened('the person with the original agent: the requests there were, and nothing waits', { agent: 'original', runMs: 2000, press: ['dev-conversation-new'], until: { asked: 'POST /conversations' } }, (page) => {
  assert.equal(asked(page, 'GET', '/me/agent').length, 1);
  assert.equal(asked(page, 'POST', '/me/agent/start').length, 0);
  assert.equal(asked(page, 'POST', '/conversations').length, 1);
  assert.equal(ever(page, STARTING), false);
  const [read] = asked(page, 'GET', '/agents-api/project-sessions');
  const [state] = asked(page, 'GET', '/me/agent');

  assert.ok(read.at <= state.answeredAt, 'the list does not wait for the state of their agent');
});

const SIGNIN = /Sign in to Claude Code/;
const SIGNIN_PAGE = /Open the sign-in page/;

opened('a new person: Workspaces, Create workspace, and the sign-in starts an agent that has never run', {
  is: 'none', agent: 'stopped', signin: true, textMax: 6000, press: [{ text: 'Create workspace' }], until: { says: SIGNIN_PAGE },
}, (page) => {
  assert.equal(asked(page, 'POST', '/me/agent/start').length, 1);
  assert.equal(ever(page, /Starting your agent…This takes about a minute\. The sign-in carries on by itself\./), true);
  assert.equal(ever(page, /could not start/), false);
  assert.equal(asked(page, 'POST', '/conversations').length, 1);
  assert.match(last(page), SIGNIN_PAGE);
});

opened('a new person in their first workspace: New conversation signs them in the same way', {
  agent: 'stopped', signin: true, textMax: 6000, press: ['dev-conversation-new'], until: { says: SIGNIN_PAGE },
}, (page) => {
  assert.equal(ever(page, SIGNIN), true);
  assert.equal(ever(page, /could not start/), false);
  assert.equal(asked(page, 'POST', '/me/agent/start').length, 1);
  assert.equal(asked(page, 'POST', '/conversations').length, 1);
  assert.match(last(page), SIGNIN_PAGE);
});
