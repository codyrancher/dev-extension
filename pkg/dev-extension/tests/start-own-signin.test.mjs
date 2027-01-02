// A press that starts a conversation asks for the sign-in of the assistant it starts, and of no other (V105): Antigravity
// picked while Claude Code is signed out opened Claude's sheet and started nothing, and Claude Code picked by somebody
// whose default is Antigravity was not asked for at all and stopped at "Not logged in".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

import { signinNeeded } from '../agent-signin.mjs';
import { isDiscussion, pickConversation } from '../conversation-pick.mjs';
import { isProjectConversationId } from '../conversation-id.mjs';
import { launchFor } from '../launch-options.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const ref = (value) => ({ value });

/** Top-level functions of a TypeScript source, as they are, their outer names given in `deps`. The first is answered. */
function functions(file, heads, deps) {
  const src = read(file);
  const bodies = heads.map((head) => {
    const at = src.indexOf(`\n${ head }`);

    assert.ok(at >= 0, `${ file }: ${ head }`);

    return src.slice(at + 1, src.indexOf('\n}\n', at) + 2).replace(/^export /, '');
  });

  return new Function(...Object.keys(deps), `${ stripTypeScriptTypes(bodies.join('\n')) }\nreturn ${ /function (\w+)/.exec(heads[0])[1] };`)(...Object.values(deps));
}

/** A component's method by its head, to call on a stand-in `this`. */
function method(file, head, deps) {
  const src = read(file);
  const at = src.indexOf(`\n    ${ head } {\n`);

  assert.ok(at >= 0, `${ file }: ${ head }`);

  return new Function(...Object.keys(deps), `return ({ ${ src.slice(at + 5, src.indexOf('\n    },\n', at) + 6) } })["${ /(\w+)\(/.exec(head)[1] }"];`)(...Object.values(deps));
}

const OUT = { cli: { claude: { state: 'signed-out' }, agy: { state: 'signed-in' } } };

/**
 * The real gate, for somebody who has an agent. `defaults` is dev-api's answer for a new conversation (null: not read),
 * `prefs` the person's preferences, and `asked` says whose sheet opened, in order, which `answer` closes.
 */
function gate({ health = OUT, defaults = { cli: '' }, prefs = {}, answer = false } = {}) {
  const asked = [];
  const requireAgentSignin = functions('agent-signin.ts', ['export async function requireAgentSignin('], {
    signinNeeded, agentSignedInAt: () => 0, signinHealthRead: async() => health, askAgentSignin: async(attach, { cli }) => (asked.push(cli), answer),
  });
  const requireSetup = functions('setup-status.ts', ['export async function requireSetup(', 'async function newCliNow('], {
    start: () => {}, agentOwnNow: async() => true, setupPromptHosted: () => true, current: { checked: true, steps: [] }, sources: { keys: [], health, prefs }, refreshSetupStatus: async() => {},
    DEV_API: '', readPrefs: async() => prefs, requireAgentSignin,
    devFetch: async(url) => {
      assert.equal(url, '/me/agent-defaults');
      if (!defaults) {
        throw new Error('not read');
      }

      return defaults;
    },
  });

  return { asked, requireSetup: (ctx) => requireSetup(['agent'], 'why', ctx) };
}

test('Antigravity picked: Claude Code\'s sign-in is never asked for, whatever the default is', async() => {
  for (const defaults of [{ cli: 'claude' }, { cli: '' }, { cli: 'agy' }, null]) {
    const g = gate({ defaults });

    assert.equal(await g.requireSetup({ cli: 'agy' }), true, JSON.stringify(defaults));
    assert.deepEqual(g.asked, []);
  }
  // Signed out itself, it is its own sign-in that is asked for (2027-01-02).
  const health = { cli: { claude: { state: 'signed-out' }, agy: { state: 'signed-out' } } };
  const neither = gate({ health });

  assert.equal(await neither.requireSetup({ cli: 'agy' }), false, 'Not now starts nothing');
  assert.deepEqual(neither.asked, ['agy']);
  assert.equal(await gate({ health, answer: true }).requireSetup({ cli: 'agy' }), true, 'signed in, the press goes on');
});

test('Claude Code picked while it is signed out: asked for, though the default is Antigravity', async() => {
  const no = gate({ defaults: { cli: 'agy' }, prefs: { cli: 'agy' } });

  assert.equal(await no.requireSetup({ cli: 'claude' }), false, 'Not now starts nothing');
  assert.deepEqual(no.asked, ['claude']);
  assert.equal(await gate({ defaults: { cli: 'agy' }, answer: true }).requireSetup({ cli: 'claude' }), true, 'signed in, the press goes on');

  const signedIn = gate({ health: { cli: { claude: { state: 'signed-in' } } } });

  assert.equal(await signedIn.requireSetup({ cli: 'claude' }), true);
  assert.deepEqual(signedIn.asked, []);
});

test('nothing picked, as from a card: what is asked for is what dev-api starts', async() => {
  for (const [defaults, prefs] of [[{ cli: 'agy' }, {}], [{ cli: 'claude' }, {}], [{ cli: '' }, {}], [{ cli: '' }, { cli: 'agy' }], [{ cli: 'claude' }, { cli: 'agy' }]]) {
    const g = gate({ defaults, prefs });
    const starts = launchFor(defaults).cli;

    assert.equal(await g.requireSetup(), starts === 'agy', JSON.stringify([defaults, prefs]));
    assert.deepEqual(g.asked, starts === 'agy' ? [] : ['claude'], `${ starts } starts`);
  }
  // The defaults not read, the person's preference is the best word there is.
  assert.equal(await gate({ defaults: null, prefs: { cli: 'agy' } }).requireSetup(), true);
  assert.equal(await gate({ defaults: null }).requireSetup(), false);
});

test('New conversation, in a workspace, the panel and the phone\'s list: the assistant picked is the one asked for and made', async() => {
  for (const cli of ['agy', 'claude', '']) {
    const seen = [];
    const requireSetup = async(needs, why, ctx) => (seen.push(['asked', ctx.cli]), true);
    const made = async(launch) => (seen.push(['made', launch.cli]), 'agent-1');
    const shared = { requireSetup, whileHeld: (run) => run(), updateWords: () => '', conversationLabel: () => '', focusConversation() {}, agentNoteDownstream: () => false };
    const page = {
      sessions: [], workspace: { name: 'w' }, open() {}, show() {}, addTab() {}, unmarkMade() {}, async loadConversations() {}, showConversation() {}, async refreshLive() {}, noteError(e) { throw e; },
    };

    await method('components/WorkspaceRail.vue', 'async newConversation(cli = \'\', launch = {})', { ...shared, createConversation: async(ask) => ({ id: await made(ask) }) }).call({ ...page }, cli);
    for (const file of ['components/AgentPanel.vue', 'components/GlobalConversations.vue']) {
      const it = { ...page };

      await method(file, 'async startNew(cli = \'\', launch = {})', { ...shared, startAgentSession: (by, from, launch) => made(launch) }).call(it, cli);
      assert.ok(!it.error, `${ file }: ${ it.error }`);
    }
    assert.deepEqual(seen, [1, 2, 3].flatMap(() => [['asked', cli], ['made', cli]]), cli || 'the default');
  }
});

test('Suggested work is always Claude Code\'s, so it is what an Ask asks for', async() => {
  const seen = [];
  const ask = method('components/AgentPanel.vue', 'async askAssistant(ask)', {
    requireSetup: async(needs, why, ctx) => (seen.push(ctx?.cli), true), createConversation: async(body) => (seen.push(body.cli), { id: 'agent-1' }),
    workbenchSnapshot: () => null, depthLaunch: () => ({}), askTitle: () => '', askContext: () => '', rememberAsk() {},
  });

  await ask.call({ $refs: {}, addTab() {}, watchPending() {} }, { text: 'What next?' });
  assert.deepEqual(seen, ['claude', 'claude']);
});

/** A workspace's page with these conversations, the real choice of where a prompt goes, and what each press asked for. */
function rail(conversations, state = {}) {
  const asked = [];
  const sendTarget = functions('stage-actions.ts', ['export function sendTarget('], { pickConversation, isDiscussion, isProjectConversationId });
  const deps = {
    sendTarget, requireSetup: async(needs, why, ctx) => (asked.push(ctx?.cli), false), docsWorkPressPrompt: () => '',
  };
  const of = (head) => method('components/WorkspaceRail.vue', head, deps);

  return {
    asked, workspace: { name: 'w' }, conversations, liveShown: '', currentConversation: '', status: {}, issue: 5, pr: 7, prompts: {}, reviewWorthStarting: async() => true, noteError(e) { throw e; },
    sendsTo: of('sendsTo(title = \'\')'), sendPrompt: of('async sendPrompt(key, sent)'), startFix: of('async startFix()'), startReview: of('async startReview()'), ...state,
  };
}

const CLAUDES = { id: 'p-w-1', title: 'Fix #5', cli: 'claude' };
const AGYS = { id: 'p-w-2', title: 'Look around', cli: 'agy' };

test('Ask the agent, from a tool or a prompt of the person\'s: the assistant of the conversation it goes to', async() => {
  const sent = { title: 'Make one', text: 'x' };

  for (const [conversations, state, expected, why] of [
    [[CLAUDES, AGYS], { liveShown: 'p-w-2' }, 'agy', 'the one on show'],
    [[CLAUDES, AGYS], { liveShown: 'p-w-1' }, 'claude', 'the other one on show'],
    [[AGYS, { id: 'p-w-3', title: 'Discuss a.ts:4', cli: 'claude' }], {}, 'agy', 'never a discussion\'s'],
    [[], {}, '', 'a new one: the default'],
  ]) {
    const page = rail(conversations, state);

    await page.sendPrompt('prompt', sent);
    assert.deepEqual(page.asked, [expected], why);
  }
});

test('Fix it and Review: the assistant of the one they continue, else the default', async() => {
  const fix = async(conversations, state) => {
    const page = rail(conversations, state);

    await page.startFix();

    return page.asked;
  };

  assert.deepEqual(await fix([{ ...CLAUDES, cli: 'agy' }, { ...AGYS, cli: 'claude' }]), ['agy'], 'found by its title, as dev-api finds it');
  assert.deepEqual(await fix([AGYS]), [''], 'a new one');
  assert.deepEqual(await fix([AGYS], { prompts: { startFix: 'My words' } }), ['agy'], 'the person\'s own words go to the conversation there is');

  const review = rail([{ id: 'p-w-4', title: 'Review #7', cli: 'agy' }, { ...CLAUDES, title: 'More' }]);

  await review.startReview();
  assert.deepEqual(review.asked, ['agy']);

  for (const [conversations, expected] of [[[{ title: 'Review #7', cli: 'agy' }], 'agy'], [[AGYS], '']]) {
    const asked = [];

    await functions('components/WorkspacePr.vue', ['async function startReview('], {
      startingReview: ref(false), reviewLive: ref(false), number: ref(7), conversations: ref(conversations), requireSetup: async(needs, why, ctx) => (asked.push(ctx?.cli), false),
    })();
    assert.deepEqual(asked, [expected], 'the pull request view\'s');
  }
});
