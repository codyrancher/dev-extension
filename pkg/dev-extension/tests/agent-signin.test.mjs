// Claude Code's sign-in, asked for in place (the fresh-install test of 2026-12-01, B4 and C8): the sheet's flow over
// every screen the CLI's /login draws, the guard that never starts a login where Claude Code is signed in, the gate
// in front of every action that starts an agent, every "Sign in" opening the sheet, and the chat's plain words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SIGNIN_COPY, SIGNIN_CHAT, SIGNIN_STEPS, SIGNIN_TITLE, SIGNIN_TRUST_MS, SIGNIN_SAY_MS,
  agentSigninRow, isAuthExpiredText, signinCopy, signinScreen, signinNeeded, signinHealth, chatSignedOut, signinStart, signinSubmit,
} from '../agent-signin.mjs';
import { CONNECTIONS } from '../connections.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { compile } from './sfc-mount-rig.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

// What claude 2.1.333 draws, as the screen read gives it (tmux capture-pane of an 80-column pane).
const RULE = '─'.repeat(78);
const SIGNED_OUT = [
  ' ▐▛███▜▌   Claude Code v2.1.333',
  '▝▜█████▛▘  Opus 5.5 · API Usage Billing',
  '  ▘▘ ▝▝    /workspace/conversations',
  '',
  RULE,
  '❯ ',
  RULE,
  '  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← for agents       Not logged in · run /login',
].join('\n');
const SIGNED_IN = SIGNED_OUT.replace('Not logged in · run /login', '◐ medium · /effort');
const METHOD = [
  '❯ /login',
  RULE,
  ' Login',
  '',
  ' Claude Code can be used with your Claude subscription or billed based on API usage through your Console account.',
  '',
  ' Select login method:',
  '',
  ' ❯ 1. Claude account with subscription · Individual, Team, or Enterprise',
  '   2. Anthropic Console account · API usage billing',
  '   3. 3rd-party platform · Bedrock, Microsoft Foundry, Google Vertex AI',
  '',
  ' Esc to cancel',
].join('\n');
const URL_FULL = 'https://claude.ai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fconsole.anthropic.com%2Foauth%2Fcode%2Fcallback&scope=user%3Aprofile&code_challenge=abc&state=xyz';
const PAGE = [
  ' Browser didn\'t open? Use the URL below to sign in (c to copy)',
  '',
  ...URL_FULL.match(/.{1,80}/g),
  '',
  '',
  ' Paste code here if prompted > ',
].join('\n');
const SUCCESS = `${ PAGE }\n\n Login successful. Press Enter to continue…`;
const REFUSED = `${ PAGE }\n\n OAuth error: Invalid code`;

/** A fake agent pod: each conversation's screens in turn, what was typed and pressed, and what was ended. */
function fakeIo({ health = { cli: { claude: { state: 'signed-out' } } }, screens = [], afterLogin = [], afterCode = [], typed = 'SENT' } = {}) {
  const log = { created: 0, typed: [], keys: [], ended: [] };
  let clock = 0;
  let queue = [...screens];
  const io = {
    log,
    health:  async() => health,
    create:  async() => {
      log.created++;

      return { id: 'agent-41' };
    },
    ready:   async() => true,
    screen:  async() => (queue.length > 1 ? queue.shift() : queue[0] || ''),
    type:    async(id, text) => {
      log.typed.push([id, text]);
      queue = text === '/login' ? [...afterLogin] : [...afterCode];

      return typed;
    },
    keys:    async(id, keys, literal) => {
      log.keys.push([id, keys, !!literal]);
      if (keys[0] === '1' && afterLogin.length) {
        queue = [PAGE];
      }
    },
    end:     async(id) => {
      log.ended.push(id);
    },
    sleep:   async(ms) => {
      clock += ms;
    },
    now:     () => clock,
  };

  return io;
}

test('the screens of /login, read in the order they matter', () => {
  assert.deepEqual(signinScreen(SIGNED_OUT), { step: 'signed-out' }, 'the footer\'s "Not logged in"');
  assert.deepEqual(signinScreen(SIGNED_IN), { step: 'prompt' }, 'a prompt that says nothing about a login');
  assert.deepEqual(signinScreen(METHOD), { step: 'method' });
  assert.deepEqual(signinScreen(PAGE), { step: 'url', url: URL_FULL }, 'the page, its wrapped address joined');
  assert.deepEqual(signinScreen(SUCCESS), { step: 'done' }, 'success outranks the page still above it');
  assert.deepEqual(signinScreen(REFUSED), { step: 'refused' });
  assert.deepEqual(signinScreen(`${ PAGE }\n That code wasn't accepted. It may be incomplete, expired, already used.`), { step: 'refused' });
  assert.deepEqual(signinScreen(''), { step: '' });
});

test('the gate asks only for Claude Code read signed out, and not again just after this browser signed it in', () => {
  const out = { cli: { claude: { state: 'signed-out' } } };
  const now = 10 * SIGNIN_TRUST_MS;

  assert.equal(signinNeeded(out, { now }), true);
  assert.equal(signinNeeded({ cli: { claude: { state: 'signed-in' } } }, { now }), false);
  assert.equal(signinNeeded({ cli: { claude: { state: 'unknown' } } }, { now }), false, 'a guess never stops an action');
  assert.equal(signinNeeded(null, { now }), false);
  assert.equal(signinNeeded(out, { cli: 'agy', now }), false, 'Antigravity is asked about its own sign-in (agy-signin.test.mjs)');
  assert.equal(signinNeeded(out, { signedInAt: now - 60_000, now }), false, 'signed in here a minute ago');
  assert.equal(signinNeeded(out, { signedInAt: now - SIGNIN_TRUST_MS, now }), true, 'past the five-minute read');

  const health = { cli: { claude: { state: 'signed-out', detail: 'Claude is signed out.' }, agy: { state: 'signed-in' } }, attention: 2 };
  const read = signinHealth(health, { signedInAt: now - 1000, now });

  assert.equal(read.cli.claude.state, 'signed-in', 'the setup step, the inbox and Settings clear at once');
  assert.equal(read.attention, 1);
  assert.equal(read.cli.agy.state, 'signed-in');
  assert.equal(signinHealth(health, { now }), health, 'without a sign-in here, as read');
});

test('a sign-in: started only where it is signed out, /login typed, a Claude account chosen, its page brought back', async() => {
  const io = fakeIo({ screens: ['', SIGNED_OUT], afterLogin: [METHOD] });
  const started = await signinStart(io);

  assert.deepEqual(started, { step: 'url', id: 'agent-41', url: URL_FULL });
  assert.equal(io.log.created, 1);
  assert.deepEqual(io.log.typed, [['agent-41', '/login']]);
  assert.deepEqual(io.log.keys, [['agent-41', ['1'], false]], 'the first method, a Claude account, chosen once');
  assert.deepEqual(io.log.ended, [], 'kept for the code');
});

test('the guard: nothing is started where dev-api reads it signed in, and /login is never typed into a claude that does not say "Not logged in"', async() => {
  const signedIn = fakeIo({ health: { cli: { claude: { state: 'signed-in' } } } });

  assert.deepEqual(await signinStart(signedIn), { step: 'already' });
  assert.equal(signedIn.log.created, 0, 'no conversation is even made');

  // A stale health says signed out; the CLI itself does not.
  const stale = fakeIo({ screens: [SIGNED_IN] });

  assert.deepEqual(await signinStart(stale), { step: 'already' });
  assert.deepEqual(stale.log.typed, [], 'no /login');
  assert.deepEqual(stale.log.keys, []);
  assert.deepEqual(stale.log.ended, ['agent-41'], 'its conversation goes');
  assert.ok(SIGNIN_SAY_MS >= 10_000, 'a claude gets time to draw its footer');
});

test('a sign-in that cannot bring up its page says so and leaves nothing behind', async() => {
  const io = fakeIo({ screens: [SIGNED_OUT], afterLogin: [SIGNED_OUT] });

  await assert.rejects(signinStart(io), /Claude Code did not show its sign-in page\./);
  assert.deepEqual(io.log.ended, ['agent-41']);
  const refused = fakeIo({ screens: [SIGNED_OUT], typed: 'NOAGENT' });

  await assert.rejects(signinStart(refused), /Claude Code did not take \/login \(NOAGENT\)\./);
  assert.deepEqual(refused.log.ended, ['agent-41']);
});

test('the code: typed into the sign-in\'s claude only, Enter past its success, and its conversation ended', async() => {
  const io = fakeIo({ screens: [PAGE], afterCode: [PAGE, SUCCESS] });

  assert.deepEqual(await signinSubmit(io, 'agent-41', '  abc#xyz  '), { step: 'done' });
  assert.deepEqual(io.log.typed, [['agent-41', 'abc#xyz']]);
  assert.deepEqual(io.log.keys, [['agent-41', ['Enter'], false]]);
  assert.deepEqual(io.log.ended, ['agent-41']);

  const no = fakeIo({ screens: [PAGE], afterCode: [REFUSED] });

  assert.deepEqual(await signinSubmit(no, 'agent-41', 'bad'), { step: 'refused' });
  assert.deepEqual(no.log.ended, [], 'kept for Start over to end');

  const dialog = fakeIo({ screens: [PAGE], afterCode: [SUCCESS], typed: 'DIALOG' });

  assert.deepEqual(await signinSubmit(dialog, 'agent-41', 'abc'), { step: 'done' });
  assert.deepEqual(dialog.log.keys.slice(0, 2), [['agent-41', ['abc'], true], ['agent-41', ['Enter'], false]], 'typed as keys when the paste prompt reads as a dialog');

  const gone = fakeIo({ typed: 'NOPANE' });

  assert.equal((await signinSubmit(gone, 'agent-41', 'abc')).step, 'failed');
  assert.deepEqual((await signinSubmit(gone, 'agent-41', '   ')).step, 'refused', 'nothing to send');
});

test('the sheet: what it is and what it is for, the CLI\'s page, a masked box, one button; drawn over every Dev page', () => {
  const sheet = read('components/AgentSignin.vue');

  assert.equal(SIGNIN_COPY.title, 'Sign in to Claude Code');
  assert.equal(SIGNIN_COPY.what, CONNECTIONS.agent.what, 'Settings\' words, shared');
  assert.equal(SIGNIN_COPY.why, CONNECTIONS.agent.why);
  assert.match(sheet, /<UiModal\n\s+:title="copy\.title"\n\s+width="sm"/);
  assert.match(sheet, /<UiSecretInput\n\s+v-model="code"\n\s+connection="agent"/, 'the code is masked');
  assert.match(sheet, /<UiSplitButton\n\s+variant="primary"/, 'one button, the library\'s');
  assert.doesNotMatch(sheet, /<(div|span|button|a|input)\b|\bstyle=|\bclass=|<style/, 'ui primitives only');
  assert.doesNotMatch(sheet, /\stitle="/, 'no native tooltips');
  assert.doesNotMatch(JSON.stringify(SIGNIN_COPY), /\bDev\b/, 'the product is Workbench');
  // `expired`: a sign-in that stopped waiting for its code while the sheet showed it (2026-12-01b, N4). `installing`: the
  // agent pod still installing Claude Code, waited out with its progress (lap 6, T1).
  assert.deepEqual(SIGNIN_STEPS, ['starting', 'installing', 'url', 'checking', 'done', 'already', 'refused', 'failed', 'expired']);

  const shell = read('pages/DevShell.vue');

  assert.match(shell, /<AgentSignin\n\s+v-if="signinAsk\.open"\n\s+:key="`agent-signin-\$\{ signinAsk\.seq \}`"/);
  const page = read('agent-signin.ts');

  assert.match(page, /new URLSearchParams\(window\.location\.search\)\.get\('signin-preview'\)/, 'a preview of each step, for captures');
  assert.match(page, /title: cli === 'agy' \? SIGNIN_TITLE_AGY : SIGNIN_TITLE, cli, by: 'panel', start: false,/, 'its own conversation, its pane started on its own (lap 6, T1), listed in the drawer while it lives (U1\'s dry run)');
  assert.match(page, /if \(!askHosted\(\)\) \{\n\s+return Promise\.resolve\(false\);/, 'nobody to ask, nothing started');
  assert.equal(SIGNIN_TITLE, 'Claude Code sign-in');
});

test('every "Sign in" for Claude Code opens the sheet, and every action that starts an agent asks first', () => {
  const gate = read('setup-status.ts');

  assert.match(gate, /if \(need === 'agent'\) \{\n\s+if \(!await requireAgentSignin\(sources\.health, ctx\.cli \|\| await newCliNow\(\)\)\) \{\n\s+return false;/);
  assert.match(gate, /agent: +\(\) => askAgentSignin\(null, \{ cli: sources\.prefs\?\.cli \|\| 'claude' \}\),/, 'the setup step\'s own start');
  assert.match(gate, /health: +signinHealth\(sources\.health, \{ signedInAt: agentSignedInAt\(\), agySignedInAt: agentSignedInAt\('agy'\) \}\),/);

  const inbox = read('inbox.ts');

  assert.match(inbox, /case 'signin': \{\n\s+await closeInbox\(\);\n\n\s+return \(await import\('\.\/agent-signin'\)\)\.askAgentSignin\(null, \{ cli: \/Antigravity\/\.test\(String\(item\?\.title \|\| ''\)\) \? 'agy' : 'claude' \}\);/, 'the bell\'s item');
  assert.match(inbox, /if \(action\.service === 'agent'\) \{\n\s+return \(await import\('\.\/agent-signin'\)\)\.askAgentSignin\(\);/, 'an expired sign-in\'s item');
  assert.match(read('components/connect/ConnectionsSection.vue'), /if \(id === 'agent'\) \{\n[^\n]*\n\s+await askAgentSignin\(\);/, 'Settings → Connections');
  assert.match(read('chat-conversation.ts'), /async function login\(\): Promise<void> \{\n\s+error\.value = '';\n\s+await askAgentSignin\(null, \{ force: true, cli: cli\.value \}\)/, 'the chat\'s Sign in');
  assert.match(read('components/chat/ChatQuestion.vue'), /await askAgentSignin\(\{/, 'a pane already at the sign-in prompt');
  // The actions that start an agent all pass through the gate with 'agent' (the tests of each pin their calls).
  for (const [file, needs] of [
    ['home/run-action.ts', /requireSetup\(\['github', 'agent'\]/],
    ['components/WorkspaceRail.vue', /requireSetup\(\['github', 'agent', 'author'\]/],
    ['components/WorkspacePr.vue', /requireSetup\(\['github', 'agent'\]/],
    ['components/AgentPanel.vue', /requireSetup\(\['agent'\]/],
  ]) {
    assert.match(read(file), needs, file);
  }
});

test('the chat says Claude Code is not signed in, in those words, with Sign in (C8)', () => {
  assert.equal(chatSignedOut({ screen: SIGNED_OUT }), true, 'the footer');
  assert.equal(chatSignedOut({ screen: SIGNED_IN }), false);
  assert.equal(chatSignedOut({ cli: 'agy', screen: SIGNED_OUT }), false, 'not by Claude\'s words (agy-signin.test.mjs)');
  const said = [{ role: 'user', text: 'Fix it' }, { role: 'note', tone: 'error', text: 'Not logged in · Please run /login' }];

  assert.equal(chatSignedOut({ messages: said }), true, 'the CLI\'s own error, last');
  assert.equal(chatSignedOut({ messages: [...said, { role: 'assistant', text: 'On it.' }] }), false, 'answered since');
  // Since multi-user phase 3 the person's own (design review of phase 3, 6.2).
  assert.deepEqual(SIGNIN_CHAT, { line: 'You\'re not signed in to Claude Code', action: 'Sign in' });

  const chat = read('chat-conversation.ts');
  const words = chat.slice(chat.indexOf('const SAY_FAILURE'), chat.indexOf('};', chat.indexOf('const SAY_FAILURE')));
  const rail = read('conversations.ts');
  const railWords = rail.slice(rail.indexOf('const SEND_FAILURE'), rail.indexOf('};', rail.indexOf('const SEND_FAILURE')));
  const server = read('dev-api/server.mjs');
  const serverWords = server.slice(server.indexOf('const PANE_SEND_FAILURE'), server.indexOf('};', server.indexOf('const PANE_SEND_FAILURE')));

  for (const [name, text] of [['chat', words], ['rail', railWords], ['dev-api', serverWords]]) {
    assert.ok(text.length > 100, name);
    assert.doesNotMatch(text, /\bpane\b|\bshell\b|\btmux\b|\bbuffer\b|prompt box/i, `${ name }: no agent-pod words`);
  }
  assert.match(words, /NOAGENT: +'The agent isn\\'t running in this conversation, so your message wasn\\'t sent\./);
  assert.doesNotMatch(read('chat-state.mjs'), /'Claude is not running in this pane'/);
  assert.match(read('chat-state.mjs'), /\.replace\(\/,\? \*Ctrl-C for a shell\/i, ''\)/);
});

test('the preview of the chat line, and the page writes the sheet makes are all ones the aggregator already forwards', () => {
  assert.match(read('chat-conversation.ts'), /const signedOut = computed\(\(\) => SIGNIN_PREVIEW === 'chat' \|\| chatSignedOut\(/);
  for (const [method, url] of [['POST', '/conversations'], ['POST', '/conversations/agent-41/type'], ['POST', '/conversations/agent-41/keys'], ['DELETE', '/conversations/agent-41']]) {
    assert.ok(uiAggDevApiAllowed(method, url), `${ method } ${ url }`);
  }
});

test('AC-1 to AC-5: forced re-authentication bypasses cached health and prompt, keeps already sheet open with Sign in again, detects expired OAuth, and adds Settings caret', async() => {
  // AC-1: force: false still blocks on health: 'signed-in' and on a prompt screen.
  const cachedHealth = fakeIo({ health: { cli: { claude: { state: 'signed-in' } } }, screens: [SIGNED_IN], afterLogin: [METHOD, PAGE] });

  assert.deepEqual(await signinStart(cachedHealth), { step: 'already' });
  assert.equal(cachedHealth.log.created, 0, 'force: false never creates a pane when health is signed-in');

  // AC-1: force: true skips cached health, accepts prompt screen, types /login, picks method 1, and returns the URL.
  const forced = fakeIo({ health: { cli: { claude: { state: 'signed-in' } } }, screens: [SIGNED_IN], afterLogin: [METHOD, PAGE] });

  assert.deepEqual(await signinStart(forced, { force: true }), { step: 'url', id: 'agent-41', url: URL_FULL });
  assert.equal(forced.log.created, 1, 'force: true creates a pane despite cached signed-in health');
  assert.deepEqual(forced.log.typed, [['agent-41', '/login']], 'force: true types /login at a normal prompt');
  assert.deepEqual(forced.log.keys, [['agent-41', ['1'], false]]);

  // AC-2: agent-signin.ts does not auto-close on 'already', and threads { force } through begin, restartAgentSignin, askAgentSignin.
  const tsSrc = read('agent-signin.ts');

  assert.match(tsSrc, /function signedIn\(step: 'done' \| 'already'\): void \{[\s\S]*?if \(step !== 'done'\) \{\s*return;\s*\}\s*const mine = run;\s*setTimeout\(/);
  assert.match(tsSrc, /const started = await signinStart\(io, \{ force, again \}\);/);
  assert.match(tsSrc, /export async function restartAgentSignin\(\{ force = false \}: \{ force\?: boolean \} = \{\}\)/);
  assert.match(tsSrc, /export function askAgentSignin\(attach: SigninAttach \| null = null, \{ force = false, cli = 'claude' \}: \{ force\?: boolean; cli\?: string \} = \{\}\)/);

  // AC-3: AgentSignin.vue renders enabled "Sign in again" on step === 'already' and calls restartAgentSignin({ force: true }).
  const restarts = [];
  const names = [...read('components/AgentSignin.vue').matchAll(/^import ([\s\S]*?) from '[^']+';$/gm)].flatMap((m) => m[1].match(/\w+/g));
  const Sheet = compile('components/AgentSignin.vue', {
    ...Object.fromEntries(names.map((name) => [name, {}])),
    NarrowMixin:        {},
    signinCopy,
    agentStartView:     () => null,
    restartAgentSignin: (opts) => restarts.push(opts),
  });
  const ctxAlready = {
    agentLine: null, step: 'already', copy: SIGNIN_COPY, code: '',
  };

  ctxAlready.face = Sheet.computed.face.call(ctxAlready);
  assert.deepEqual(ctxAlready.face, { id: 'force', label: 'Sign in again' });
  assert.equal(Sheet.computed.disabled.call(ctxAlready), false, 'Sign in again button is enabled');
  Sheet.methods.pick.call(ctxAlready, 'force');
  assert.deepEqual(restarts, [{ force: true }]);

  const sheetSrc = read('components/AgentSignin.vue');

  assert.match(sheetSrc, /:done="step === 'done'"/);
  assert.doesNotMatch(sheetSrc, /:done="step === 'done' \|\| step === 'already'"/);

  // AC-4: chatSignedOut detects expired OAuth 401 on assistant and error note messages, but not on agy or normal replies.
  const expiredErr = 'Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue.';

  assert.equal(chatSignedOut({ messages: [{ role: 'user', text: 'hi' }, { role: 'assistant', text: expiredErr }] }), true, 'assistant expired OAuth error');
  assert.equal(chatSignedOut({ messages: [{ role: 'note', tone: 'error', text: expiredErr }] }), true, 'error note expired OAuth error');
  assert.equal(chatSignedOut({ cli: 'agy', messages: [{ role: 'assistant', text: expiredErr }] }), false, 'agy unaffected');
  assert.equal(chatSignedOut({ messages: [{ role: 'assistant', text: expiredErr }, { role: 'assistant', text: 'Back online.' }] }), false, 'cleared by newer reply');

  // AC-5: agentSigninRow exposes Sign in again in the caret when signed-in.
  const row = agentSigninRow({ cli: { claude: { state: 'signed-in', account: 'dev@example.com', plan: 'Max' } } });

  assert.deepEqual(row.face, { id: 'open', label: 'Open the agent' });
  assert.deepEqual(row.caret, [{ id: 'signin', label: 'Sign in again' }]);
});

test('chat-conversation.ts forces login on click and auto-opens forced sign-in once when a live chat flips to signedOut (401 OAuth expired)', async() => {
  const Vue = await import('vue');
  const src = read('chat-conversation.ts');

  assert.match(src, /async function login\(\): Promise<void> \{\n\s+error\.value = '';\n\s+await askAgentSignin\(null, \{ force: true, cli: cli\.value \}\)\.catch\(\(\) => false\);/);

  // Extract the real watch(signedOut, ...) statement from chat-conversation.ts and drive it with Vue reactivity.
  const watchMatch = /watch\(signedOut,\s*\(nowOut,\s*wasOut\)\s*=>\s*\{[\s\S]*?\n  \}\);/.exec(src);

  assert.ok(watchMatch, 'chat-conversation.ts watches signedOut');
  const runWatcher = ({
    initialMessages = [], typedByVal = '', preview = '', sheetOpen = false, visited = true,
  } = {}) => {
    const calls = [];
    const cli = Vue.ref('claude');
    const cliKnown = Vue.ref(true);
    const paneText = Vue.ref('');
    const messages = Vue.ref(initialMessages);
    const typedBy = Vue.ref(typedByVal);
    const signinAsk = { open: sheetOpen };
    const signedOut = Vue.computed(() => (preview === 'chat' && cli.value !== 'agy') || chatSignedOut({ cli: cliKnown.value ? cli.value : '', screen: paneText.value, messages: messages.value }));
    const askAgentSignin = async(...args) => {
      calls.push(args);

      return true;
    };
    const pageVisit = () => ({ visited: () => visited });

    // eslint-disable-next-line no-new-func
    new Function('watch', 'signedOut', 'SIGNIN_PREVIEW', 'typedBy', 'signinAsk', 'pageVisit', 'askAgentSignin', 'cli', watchMatch[0])(
      Vue.watch, signedOut, preview, typedBy, signinAsk, pageVisit, askAgentSignin, cli,
    );

    return { messages, calls, signinAsk };
  };

  const expiredMsg = { role: 'assistant', text: 'Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue.' };

  // Non-immediate: opening a historical chat that is already signed out does NOT pop the sheet on mount.
  const hist = runWatcher({ initialMessages: [expiredMsg] });

  await Vue.nextTick();
  assert.deepEqual(hist.calls, [], 'does not trigger on initial mount for already-signed-out chat');

  // Live 401 flip (false -> true) triggers askAgentSignin(null, { force: true }) once.
  const live = runWatcher({ initialMessages: [{ role: 'user', text: 'hi' }] });

  await Vue.nextTick();
  assert.deepEqual(live.calls, []);
  live.messages.value = [...live.messages.value, expiredMsg];
  await Vue.nextTick();
  assert.deepEqual(live.calls, [[null, { force: true, cli: 'claude' }]], 'triggers forced sign-in once on false -> true');
  // Staying signedOut on another update does not re-trigger.
  live.messages.value = [...live.messages.value, { role: 'assistant', text: 'OAuth access token has expired' }];
  await Vue.nextTick();
  assert.equal(live.calls.length, 1, 'fires at most once per signedOut episode');

  // Guarded when typedBy is set (another person's chat), in preview mode, when sheet is already open, or unvisited tab.
  for (const [label, opts] of [
    ['read-only / other person chat', { typedByVal: 'Alex' }],
    ['signin preview', { preview: 'chat' }],
    ['sheet already open', { sheetOpen: true }],
    ['unvisited / automated tab', { visited: false }],
  ]) {
    const g = runWatcher({ initialMessages: [{ role: 'user', text: 'hi' }], ...opts });

    g.messages.value = [...g.messages.value, expiredMsg];
    await Vue.nextTick();
    assert.deepEqual(g.calls, [], `does not trigger for ${ label }`);
  }
});

test('signing in immediately clears both signedOut and stale 401 error line, while a newer 401 after sign-in still shows signedOut', async() => {
  const Vue = await import('vue');
  const expiredText = 'Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue.';
  const T0 = Date.parse('2026-12-30T17:20:00.000Z');
  const oldMsg = { role: 'assistant', text: expiredText, at: new Date(T0).toISOString() };
  const newMsg = { role: 'assistant', text: expiredText, at: new Date(T0 + 60_000).toISOString() };
  const noTsMsg = { role: 'assistant', text: expiredText };

  // Pure chatSignedOut timestamp comparison.
  assert.equal(chatSignedOut({ messages: [oldMsg], signedInAt: 0 }), true);
  assert.equal(chatSignedOut({ messages: [oldMsg], signedInAt: T0 }), false, 'cleared when signedInAt === msgAt');
  assert.equal(chatSignedOut({ messages: [oldMsg], signedInAt: T0 + 1000 }), false, 'cleared when signedInAt > msgAt');
  assert.equal(chatSignedOut({ messages: [noTsMsg], signedInAt: T0 + 1000 }), false, 'cleared when pre-signin message has no timestamp');
  assert.equal(chatSignedOut({ messages: [newMsg], signedInAt: T0 + 1000 }), true, 'newer 401 after sign-in still shows signedOut');

  // agent-signin.ts exposes reactive signedInAtRef through agentSignedInAt().
  const tsSrc = read('agent-signin.ts');

  assert.match(tsSrc, /const signedInAtRef = ref<Record<SigninCli, number>>/);
  assert.match(tsSrc, /signedInAtRef\.value = \{ \.\.\.signedInAtRef\.value, \[cli\]: at \};/);
  assert.match(tsSrc, /Math\.max\(signedInAtRef\.value\[of\], kept\)/);

  // Drive the real clear-on-signin watcher from chat-conversation.ts with Vue reactivity.
  const convSrc = read('chat-conversation.ts');
  const clearWatch = /watch\(\(\) => agentSignedInAt\(cli\.value\), \(at\) => \{[\s\S]*?\n  \}\);/.exec(convSrc);

  assert.ok(clearWatch, 'chat-conversation.ts watches agentSignedInAt() to clear stale auth error');
  assert.match(convSrc, /signedInAt: agentSignedInAt\(cli\.value\)/, 'signedOut passes reactive agentSignedInAt()');

  const signedInAtRef = Vue.ref(0);
  const agentSignedInAt = () => signedInAtRef.value;
  const messages = Vue.ref([oldMsg]);
  const error = Vue.ref(expiredText);
  const signedOut = Vue.computed(() => chatSignedOut({ cli: 'claude', screen: '', messages: messages.value, signedInAt: agentSignedInAt() }));

  // eslint-disable-next-line no-new-func
  new Function('watch', 'agentSignedInAt', 'isAuthExpiredText', 'error', 'cli', clearWatch[0])(
    Vue.watch, agentSignedInAt, isAuthExpiredText, error, { value: 'claude' },
  );

  assert.equal(signedOut.value, true);
  assert.equal(error.value, expiredText);

  // Sign-in completes: both lines clear immediately without needing another chat message.
  signedInAtRef.value = T0 + 5_000;
  await Vue.nextTick();
  assert.equal(signedOut.value, false, 'signedOut clears immediately on sign-in');
  assert.equal(error.value, '', 'stale 401 error line clears immediately on sign-in');

  // Non-auth error is NOT cleared by a subsequent sign-in.
  error.value = 'Network timeout';
  signedInAtRef.value = T0 + 10_000;
  await Vue.nextTick();
  assert.equal(error.value, 'Network timeout', 'non-auth error stays');

  // A brand-new 401 after sign-in still sets signedOut back to true.
  messages.value = [...messages.value, newMsg];
  await Vue.nextTick();
  assert.equal(signedOut.value, true, 'newer 401 after sign-in re-triggers signedOut');
});
