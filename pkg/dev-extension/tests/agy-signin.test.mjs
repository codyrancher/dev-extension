// Antigravity's sign-in, asked for in place as Claude Code's is (2027-01-02). Its saved sign-in was taken back by Google
// and a chat could only say "Authentication required" under a message that was not sent: nothing recognized a signed-out
// Antigravity, a structured chat had no way to sign one in, and the terminal's card no longer read agy 1.6.7's screens.
// Here: those screens, the one sheet's flow over them, what the chat service and dev-api say, and what each place draws.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  SIGNIN_TITLE, SIGNIN_TITLE_AGY, SIGNIN_TRUST_MS, SIGNIN_COPY,
  agyConnectionRow, agySigninRow, chatSignedOut, signinAlive, signinChat, signinCopy, signinDrawer, signinHealth, signinInstallLine, signinNeeded, signinPreviewHealth, signinResume, signinScreen, signinStart, signinSubmit,
} from '../agent-signin.mjs';
import { agyDialog, agyScreen, agyState } from '../agy-state.mjs';
import { systemHealthCli } from '../dev-api/system-health.mjs';
import { AgyAcpAdapter, agyTurnSignedOut } from '../seed/agent/agy-acp-adapter.mjs';
import { setupStatusOf } from '../setup-status.mjs';
import { openChat, rig, settle } from './chat-whole-rig.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

// What agy 1.6.7 draws, as the screen read gives it (tmux capture-pane of a 120-column pane), its ids made up.
const LOGO = ['     ▄▀▀▄', '    ▀▀▀▀▀▀', '   ▀▀▀▀▀▀▀▀', '  ▄▀▀    ▀▀▄', ' ▄▀▀      ▀▀▄', ''];
const HELLO = [...LOGO, ' Welcome to the Antigravity CLI. You are currently not signed in.', ''];
const METHOD = [...HELLO, ' Select login method:', '', ' > 1. Continue with Google', '   2. Use enterprise SSO', '', '   ↑/↓ navigate · enter select'].join('\n');
const URL_FULL = `https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=000000000000-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com&code_challenge=${ 'c'.repeat(43) }&code_challenge_method=S256&prompt=consent&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fflexible-api&state=${ 's'.repeat(43) }`;
const RULE = ` ${ '─'.repeat(60) }`;
const page = (code = 'authorization code...') => [
  ...HELLO, ' Your browser should open automatically. If not:', '', ...URL_FULL.match(/.{1,120}/g), '', ' Copy and paste the URL or click on the link below:', RULE, ' → Click here to authenticate', RULE, '',
  ' If you aren\'t automatically redirected, paste the authorization code below:', ` ${ code }`, '', '  shift+up/down navigate',
].join('\n');
const PAGE = page();
const REFUSED = [...HELLO, ' Got an error: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."', '', ' Press any key to go back.'].join('\n');
const WIDE = '─'.repeat(118);
const prompt = (above = []) => [...LOGO, '  Antigravity CLI 1.6.7', '  someone@example.com', ...above, WIDE, '>', WIDE, '? for shortcuts'].join('\n');
const PROMPT = prompt();
const TRUST = ['Accessing workspace:', '/workspace/conversations', '', 'Do you trust the contents of this project?', 'Antigravity CLI requires permission to read, edit, and execute files here.', '', '> Yes, I trust this folder', '  No, exit', '', '  ↑/↓ navigate · enter confirm'].join('\n');
const COLORS = [...LOGO, 'Welcome to Antigravity CLI!', '', 'Choose your color scheme:', '', '  > terminal', '    light', '    dark', '', '  ↑/↓ navigate · enter select'].join('\n');

/* ── The screens ─────────────────────────────────────────────────────────── */

test('agy 1.6.7\'s screens, each for what it is', () => {
  const at = (screen) => signinScreen(screen, 'agy');

  assert.deepEqual(at(METHOD), { step: 'method' });
  assert.deepEqual(at(PAGE), { step: 'url', url: URL_FULL }, 'the page, its wrapped address joined');
  assert.deepEqual(at(page('4/0Aabc')), { step: 'url', url: URL_FULL }, 'a code typed and not yet taken');
  assert.deepEqual(at(REFUSED), { step: 'refused' });
  assert.deepEqual(at(PROMPT), { step: 'prompt', idle: true });
  assert.deepEqual(at(TRUST), { step: 'prompt' }, 'asked only of somebody signed in');
  assert.deepEqual(at(COLORS), { step: 'prompt' }, 'a first run\'s, asked only once signed in');
  assert.deepEqual(at('[installing the antigravity cli - a minute, once for this pod]'), { step: 'installing' });
  assert.deepEqual(at('[agy could not be installed - the installer\'s output is above, and /workspace/.terminal-tools.log]\n[dropping to a shell]\n$'), { step: 'failed' });
  assert.deepEqual(at(''), { step: '' });
  assert.deepEqual(signinScreen(METHOD).step, 'method', 'Claude\'s own reading is its own');
});

test('the terminal\'s card reads the same screens: the page with its box, and a refused code as no page', () => {
  assert.deepEqual(agyScreen(PAGE).login, { kind: 'code', url: URL_FULL }, 'on 0.3.1079 this was null, so the chat said nothing');
  assert.deepEqual(agyScreen(METHOD).login, { kind: 'login', url: '' });
  assert.equal(agyScreen(REFUSED).login.refused, true);
  assert.equal(agyScreen(PROMPT).login, null);
  const state = agyState({}, { entries: [], paneText: PAGE });
  const card = agyDialog(state.question, PAGE);

  assert.deepEqual([card.cli, card.kind, card.url], ['agy', 'code', URL_FULL]);
});

/* ── The flow ────────────────────────────────────────────────────────────── */

/** A fake agent pod: its screens in turn, the ones after each thing pressed or typed, and what was done. */
function fakeIo({ state = 'signed-out', screens = [], on = {} } = {}) {
  const log = { created: 0, ready: 0, typed: [], keys: [], ended: [], installing: 0, installed: 0 };
  let clock = 0;
  let queue = [...screens];
  const after = (what) => {
    queue = on[what] ? [...on[what]] : queue;
  };

  return {
    cli: 'agy', log,
    health: async() => ({ cli: { agy: { state }, claude: { state: 'signed-in' } } }),
    create: async() => {
      log.created++;

      return { id: 'agent-41' };
    },
    start: async() => 'tmux',
    ready: async() => {
      log.ready++;
    },
    installing: () => {
      log.installing++;
    },
    installed: () => {
      log.installed++;
    },
    screen: async() => (queue.length > 1 ? queue.shift() : queue[0] || ''),
    type:   async(id, text) => {
      log.typed.push([id, text]);
      after(text);

      return 'SENT';
    },
    keys: async(id, keys, literal) => {
      log.keys.push([id, keys, !!literal]);
      after(keys[0]);
    },
    end:   async(id) => log.ended.push(id),
    sleep: async(ms) => {
      clock += ms;
    },
    now: () => clock,
  };
}

test('a sign-in: its own conversation, the Google account chosen by Enter, its page brought back; nothing typed', async() => {
  const io = fakeIo({ screens: ['', METHOD], on: { Enter: [METHOD, PAGE] } });

  assert.deepEqual(await signinStart(io), { step: 'url', id: 'agent-41', url: URL_FULL });
  assert.deepEqual(io.log.typed, [], 'agy shows its login by itself');
  assert.deepEqual(io.log.keys, [['agent-41', ['Enter'], false]], 'once, though the select was drawn a moment longer');
  assert.equal(io.log.ready, 0, 'not waited for a prompt it does not draw, which is a minute');
  assert.deepEqual(io.log.ended, [], 'kept for the code');
});

test('signed in after all: nothing is asked of it, and its conversation goes', async() => {
  const read = fakeIo({ state: 'signed-in' });

  assert.deepEqual(await signinStart(read), { step: 'already' });
  assert.equal(read.log.created, 0, 'by dev-api\'s word, nothing is made');

  for (const screen of [PROMPT, TRUST]) {
    // `force` is the chat's Sign in, where dev-api's word is minutes old. It never signs a working sign-in out.
    const io = fakeIo({ state: 'signed-in', screens: ['', screen] });

    assert.deepEqual(await signinStart(io, { force: true }), { step: 'already' });
    assert.deepEqual([io.log.typed, io.log.keys, io.log.ended], [[], [], ['agent-41']]);
  }
});

test('Sign in again signs it out first, and only then', async() => {
  const io = fakeIo({ state: 'signed-in', screens: [PROMPT], on: { '/logout': [METHOD], Enter: [PAGE] } });

  assert.deepEqual(await signinStart(io, { force: true, again: true }), { step: 'url', id: 'agent-41', url: URL_FULL });
  assert.deepEqual(io.log.typed, [['agent-41', '/logout']]);
  assert.match(signinCopy('agy').already, /Signing in again signs it out first\.$/, 'said before the press');

  const asks = fakeIo({ state: 'signed-in', screens: [TRUST] });

  await assert.rejects(signinStart(asks, { force: true, again: true }), /Antigravity asks something first\./);
  assert.deepEqual([asks.log.typed, asks.log.ended], [[], ['agent-41']]);
});

test('an agy its own pane installs is waited for, with the sheet told; one that cannot be says so', async() => {
  const installing = '[installing the antigravity cli - a minute, once for this pod]';
  const io = fakeIo({ screens: [...Array(90).fill(installing), METHOD], on: { Enter: [PAGE] } });

  assert.equal((await signinStart(io)).step, 'url', 'a minute and a half on, past the wait for a first screen');
  assert.equal(io.log.installing, 1);
  assert.ok(io.log.installed, 'and told when it is there');
  assert.equal(signinInstallLine(null, 'agy'), 'Installing Antigravity. It takes about a minute.');
  assert.match(signinInstallLine({ step: 'claude' }, 'agy'), /Claude Code/, 'what comes before it is said as it is');

  const failed = fakeIo({ screens: [installing, '[agy could not be installed - see above]'] });

  await assert.rejects(signinStart(failed), /Antigravity could not be installed/);
  assert.deepEqual(failed.log.ended, ['agent-41']);
  await assert.rejects(signinStart(fakeIo({ screens: [METHOD] })), /Antigravity did not show its sign-in page\./);
});

test('the code: as keys in agy\'s own field, in pieces the service takes, and its conversation ended once signed in', async() => {
  for (const screen of [PROMPT, TRUST, COLORS]) {
    const io = fakeIo({ screens: [PAGE], on: { Enter: [PAGE, '', screen] } });

    assert.deepEqual(await signinSubmit(io, 'agent-41', ' 4/0Aabc '), { step: 'done' });
    assert.deepEqual(io.log.keys, [['agent-41', ['4/0Aabc'], true], ['agent-41', ['Enter'], false]]);
    assert.deepEqual([io.log.typed, io.log.ended], [[], ['agent-41']], 'never a message');
  }
  // The address of the page the code came on, which agy takes as well.
  const address = `https://antigravity.google/oauth-callback?state=${ 's'.repeat(43) }&code=4/0A${ 'c'.repeat(600) }`;
  const long = fakeIo({ screens: [PAGE], on: { Enter: [PROMPT] } });

  await signinSubmit(long, 'agent-41', address);
  const [[, pieces]] = long.log.keys;

  assert.equal(pieces.join(''), address);
  assert.ok(pieces.length > 1 && pieces.length <= 16 && pieces.every((p) => p.length <= 256), 'agents-api\'s KEYS_MAX and KEY_MAX');
  assert.match(read('seed/agent/state-api.mjs'), /const KEYS_MAX = 16;\nconst KEY_MAX = 256;/);
  const huge = fakeIo({ screens: [PAGE] });

  assert.deepEqual(await signinSubmit(huge, 'agent-41', 'x'.repeat(5000)), { step: 'refused' });
  assert.deepEqual(huge.log.keys, [], 'never half of it');
});

test('a code not taken, an agy that asks for more, and a pane that went', async() => {
  const no = fakeIo({ screens: [PAGE], on: { Enter: [PAGE, REFUSED] } });

  assert.deepEqual(await signinSubmit(no, 'agent-41', 'bad'), { step: 'refused' });
  assert.deepEqual(no.log.ended, [], 'kept for Start over to end');
  assert.deepEqual(await signinSubmit(fakeIo({ screens: [PAGE] }), 'agent-41', 'bad'), { step: 'refused' }, 'the page still there after the wait');

  const more = await signinSubmit(fakeIo({ screens: [PAGE], on: { Enter: ['Choose a region\n> 1. one\n  2. two'] } }), 'agent-41', '4/0Aabc');

  assert.deepEqual([more.step, more.more], ['failed', true], 'past the code: not "was not accepted"');
  assert.ok(more.error.includes(`“${ SIGNIN_TITLE_AGY }”`), 'where to answer it, by its name in the drawer');

  const gone = fakeIo({ screens: [PAGE] });

  gone.keys = async() => {
    throw new Error('no such pane');
  };
  assert.equal((await signinSubmit(gone, 'agent-41', '4/0Aabc')).step, 'failed');
});

test('a page kept waiting is shown again while agy still waits for its code', async() => {
  const kept = { id: 'agent-41', url: URL_FULL, at: 5 };

  assert.deepEqual(await signinResume(fakeIo({ screens: [PAGE] }), kept), { step: 'url', ...kept });
  assert.equal(await signinResume(fakeIo({ screens: [METHOD] }), kept), null);
  assert.deepEqual(await signinResume(fakeIo({ state: 'signed-in' }), kept), { step: 'already' });
  assert.equal(await signinAlive(fakeIo({ screens: [PAGE] }), 'agent-41'), true);
  assert.equal(await signinAlive(fakeIo({ screens: [REFUSED] }), 'agent-41'), false);
});

/* ── The page's own state ────────────────────────────────────────────────── */

const dirs = [];

afterEach(() => {
  dirs.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
});

/** agent-signin.ts as it ships, over a browser's storage and the calls it makes. */
async function sheet(world) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-signin-'));

  dirs.push(dir);
  globalThis.agySigninWorld = Object.assign(world, { calls: [], kept: world.kept || {} });
  fs.writeFileSync(path.join(dir, 'stubs.mjs'), `
const it = globalThis.agySigninWorld;
export const reactive = (o) => o;
export const ref = (v) => ({ value: v });
export const agentNow = { agent: { state: 'ready' } };
export const DEV_API = '';
export async function devFetch(url) { return url === '/me/usage' ? { cli: it.cli } : {}; }
export const installState = { admin: false };
export const askHosted = () => true;
export const readKept = (k) => it.kept[k] || ''; export const writeKept = (k, v) => { it.kept[k] = v; };
export const refreshSetupStatus = () => Promise.resolve();
export const agentReady = async() => {};
export const createConversation = async(ask) => { it.calls.push(['create', ask]); return { id: 'agent-' + ask.cli }; };
export const startConversationPane = async(id, how) => { it.calls.push(['start', id, how]); };
export const conversationReady = async() => true;
export const readConversationPlace = async(id) => ({ text: it.screen(id) });
export const pressConversationKeys = async(id, keys, how) => { it.calls.push(['keys', id, keys, how]); it.pressed?.(keys); };
export const typeIntoConversation = async(id, text) => { it.calls.push(['type', id, text]); return 'SENT'; };
export const endConversation = async(at, id) => { it.calls.push(['end', id]); };
`);
  fs.writeFileSync(path.join(dir, 'agent-signin.ts'), read('agent-signin.ts')
    .replace(/from '(?:vue|\.\/agent-now|\.\/api|\.\/install-state|\.\/connect|\.\/page-memory\.mjs)'/g, "from './stubs.mjs'")
    .replace("from './agent-signin.mjs'", `from '${ pathToFileURL(path.join(PKG, 'agent-signin.mjs')).href }'`)
    .replace(/import\('\.\/(?:conversations|setup-status)'\)/g, "import('./stubs.mjs')"));

  return import(pathToFileURL(path.join(dir, 'agent-signin.ts')).href);
}

const until = async(want, words) => {
  for (let i = 0; i < 400 && !want(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.ok(want(), words);
};

test('the sheet signs Antigravity in beside Claude Code: its own conversation, its own memory in the browser', async() => {
  const world = { cli: { agy: { state: 'signed-out' }, claude: { state: 'signed-out' } }, now: PAGE, kept: { 'agent-signin.link': 'claude\'s, waiting', 'agent-signin.at': '7' } };

  world.screen = () => world.now;
  world.pressed = (keys) => {
    world.now = keys[0] === 'Enter' ? PROMPT : world.now;
  };
  const signin = await sheet(world);
  const answer = signin.askAgentSignin(null, { cli: 'agy' });

  await until(() => signin.signinAsk.step === 'url', 'its page');
  assert.equal(signin.signinAsk.cli, 'agy');
  assert.deepEqual(world.calls.find(([c]) => c === 'create')[1], {
    title: SIGNIN_TITLE_AGY, cli: 'agy', by: 'panel', start: false, adapter: 'tmux',
  });
  assert.deepEqual(world.calls.find(([c]) => c === 'start').slice(1), ['agent-agy', { cli: 'agy' }]);
  assert.notEqual(SIGNIN_TITLE_AGY, SIGNIN_TITLE, 'the seed starts a conversation of that title on the Claude login');
  await signin.sendAgentSigninCode('4/0Aabc');
  assert.equal(await answer, true);
  assert.ok(signin.agentSignedInAt('agy') > 7);
  assert.equal(signin.agentSignedInAt(), 7, 'Claude Code\'s own time');
  assert.equal(world.kept['agent-signin.link'], 'claude\'s, waiting', 'nor is its page lost');
  assert.ok(!JSON.stringify(world.kept).includes('4/0Aabc'), 'the code is kept nowhere');
});

test('the gate: an Antigravity read signed out is asked for, a page that has not heard reads it, and a guess stops nothing', async() => {
  const world = { cli: { agy: { state: 'signed-out' } }, screen: () => PAGE };
  const signin = await sheet(world);
  const go = signin.requireAgentSignin(null, 'agy');

  await until(() => signin.signinAsk.open, 'the sheet');
  assert.equal(signin.signinAsk.cli, 'agy');
  signin.closeAgentSignin();
  assert.equal(await go, false, 'Not now starts nothing');
  assert.equal(await signin.requireAgentSignin({ cli: { agy: { state: 'unknown' } } }, 'agy'), true);
  assert.equal(await signin.requireAgentSignin({ cli: { agy: { state: 'signed-out' } } }, 'claude'), true, 'Claude\'s is another');
});

test('asked for both at once: one sheet, then the other', async() => {
  const world = { cli: { agy: { state: 'signed-out' }, claude: { state: 'signed-out' } }, screen: (id) => (id === 'agent-agy' ? PAGE : 'https://claude.ai/oauth/authorize?code=true&client_id=abc\nPaste code here') };
  const signin = await sheet(world);
  const first = signin.askAgentSignin();

  await until(() => signin.signinAsk.step === 'url', 'Claude\'s page');
  const second = signin.askAgentSignin(null, { cli: 'agy' });

  assert.equal(signin.signinAsk.cli, 'claude');
  signin.closeAgentSignin(true);
  assert.equal(await first, true);
  await until(() => signin.signinAsk.open && signin.signinAsk.cli === 'agy', 'Claude Code signed in is no answer for Antigravity');
  await until(() => signin.signinAsk.step === 'url', 'its page');
  signin.closeAgentSignin(false);
  assert.equal(await second, false);
});

/* ── What each place says ────────────────────────────────────────────────── */

test('the rules and words by CLI', () => {
  const now = 10 * SIGNIN_TRUST_MS;
  const health = { cli: { agy: { state: 'signed-out', detail: 'Antigravity\'s login has expired.' }, claude: { state: 'signed-in' } }, attention: 2 };

  assert.equal(signinNeeded(health, { cli: 'agy', now }), true);
  assert.equal(signinNeeded(health, { cli: 'agy', signedInAt: now - 1000, now }), false, 'signed in here just now');
  assert.equal(signinNeeded(health, { now }), false, 'Claude Code is');
  const fresh = signinHealth(health, { agySignedInAt: now - 1000, now });

  assert.deepEqual([fresh.cli.agy.state, fresh.attention], ['signed-in', 2], 'dev-api counts only Claude Code');
  assert.equal(signinHealth(health, { signedInAt: now - 1000, now }), health, 'Claude Code\'s sign-in says nothing of it');

  for (const words of [signinCopy('agy'), signinChat('agy'), signinDrawer('agy')]) {
    assert.doesNotMatch(JSON.stringify(words), /Claude/);
    assert.match(JSON.stringify(words), /Antigravity/);
  }
  assert.deepEqual(Object.keys(signinCopy('agy')), Object.keys(SIGNIN_COPY), 'every word the sheet draws');
  assert.equal(signinCopy('claude'), SIGNIN_COPY);
  assert.equal(signinPreviewHealth(health, '?cli-preview=agy-signed-out').cli.claude.state, 'signed-in');
});

test('Settings\' row: a sign-in that ended says what it stops; one never made only offers it', () => {
  const row = (agy, how) => agySigninRow({ cli: { agy } }, how);
  const ended = row({ state: 'signed-out', detail: 'Antigravity\'s login has expired.' });

  assert.deepEqual([ended.statusText, ended.tone, ended.face.id, ended.note], ['Not signed in', 'attention', 'signin', 'Your Antigravity conversations can\'t start until you sign in to it.']);
  const never = row({ state: 'signed-out', detail: 'Antigravity is signed out.' });

  assert.deepEqual([never.statusText, never.tone, never.face.label, never.note], ['Not signed in', 'secondary', 'Sign in', '']);
  assert.equal(row({ state: 'signed-out', detail: 'Antigravity is signed out.' }, { cli: 'agy' }).tone, 'attention', 'new conversations start with it');
  assert.deepEqual(row({ state: 'signed-in' }).caret, [{ id: 'signin', label: 'Sign in again' }]);
  assert.equal(row({ state: 'not-installed' }).statusText, 'Not installed yet');
  assert.equal(row(undefined).statusText, 'Not checked yet');

  // Settings → Connections draws it under Claude Code, in that list's words, with a button whatever its state.
  const listed = (agy) => agyConnectionRow({ cli: { agy } });

  assert.deepEqual([listed({ state: 'signed-in' }).statusText, listed({ state: 'signed-in' }).face, listed({ state: 'signed-in' }).caret], ['Connected', { id: 'signin', label: 'Sign in again' }, []]);
  assert.deepEqual([listed({ state: 'signed-out', detail: 'Antigravity\'s login has expired.' }).note, listed({ state: 'signed-out', detail: 'Antigravity\'s login has expired.' }).use], [ended.note, '']);
  assert.deepEqual([listed(undefined).id, listed(undefined).face.label, listed(undefined).use], ['agy', 'Sign in', 'Your Antigravity conversations run on it.']);
  const section = read('components/connect/ConnectionsSection.vue');

  assert.match(section, /group\.id === 'agent' \? \{ \.\.\.group, rows: \[\.\.\.group\.rows, this\.agyRow\] \} : group/);
  assert.match(section, /if \(id === 'agy'\) \{\n\s*await askAgentSignin\(null, \{ cli: 'agy' \}\);/);
  const step = setupStatusOf({ install: {}, keys: [], prefs: { cli: 'agy' }, health: { cli: { agy: { state: 'signed-out', detail: 'Antigravity is signed out.' } } } }).steps.find((s) => s.id === 'agent');

  assert.match(step.why, /^Your agents run on your Google account\./);
});

test('dev-api reads agy\'s own words for it, whatever the agent pod\'s script made of them', () => {
  const agy = (error) => systemHealthCli({ agy: { error } }).agy;

  assert.equal(agy('agy usage failed: Command failed: agy -p /usage --print-timeout 15s\nError: authentication required. Run \'agy l').state, 'signed-out', 'an agent pod from before this release');
  assert.equal(agy('not signed in').detail, 'Antigravity is signed out.');
  assert.equal(agy('login has expired').detail, 'Antigravity\'s login has expired.');
  assert.equal(agy('agy usage failed: the network is down').state, 'unknown');
  assert.equal(systemHealthCli({ agy: { week: { percent: 3 }, staleSince: '2027-01-02T05:40:00Z', error: 'login has expired' } }).agy.state, 'signed-out', 'over the last numbers read');
});

test('the usage read says which it is: a sign-in taken back leaves its file', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-usage-'));

  dirs.push(home);
  fs.mkdirSync(path.join(home, '.local/bin'), { recursive: true });
  const ask = (says) => {
    fs.writeFileSync(path.join(home, '.local/bin/agy'), `#!/bin/sh\necho "${ says }" >&2\nexit 1\n`, { mode: 0o755 });

    return JSON.parse(execFileSync(process.execPath, [path.join(PKG, 'seed/agent/plan-usage.mjs')], { env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 20_000 })).agy.error;
  };
  const words = 'Error: authentication required. Run \'agy login\' or \'agy\' to log in, then retry.';

  assert.equal(ask(words), 'not signed in');
  fs.mkdirSync(path.join(home, '.gemini/antigravity-cli'), { recursive: true });
  fs.writeFileSync(path.join(home, '.gemini/antigravity-cli/antigravity-oauth-token'), '{}');
  assert.equal(ask(words), 'login has expired');
  assert.match(ask('Error: no network'), /^agy usage failed: /);
});

/* ── The chat service ────────────────────────────────────────────────────── */

const AUTH = { code: -32000, message: 'Authentication required' };

/** An agy over ACP that answers each method as the test says; the rest as a signed-in one does. */
function agyOf(answers = {}) {
  const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 1 });
  const asked = [];
  const say = (o) => proc.stdout.write(`${ JSON.stringify({ jsonrpc: '2.0', ...o }) }\n`);
  let gone = false;
  const exit = () => {
    if (!gone) {
      gone = true;
      ['exit', 'close'].forEach((event) => proc.emit(event, 0, null));
    }
  };

  proc.kill = exit;
  proc.stdin.on('end', exit);
  proc.stdin.on('data', (chunk) => String(chunk).split('\n').filter(Boolean).map((l) => JSON.parse(l)).forEach((msg) => {
    asked.push(msg.method);
    const answer = answers[msg.method]?.(msg, say) ?? { result: msg.method === 'initialize' ? { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, load: {} } } } : { sessionId: 'sess-1', stopReason: 'end_turn' } };

    setImmediate(() => say({ id: msg.id, ...answer }));
  }));

  return { asked, gone: () => gone, spawn: () => proc };
}

test('a start agy refuses for want of a sign-in is said by that name, and when', async() => {
  for (const sessionId of ['', 'sess-old']) {
    const agy = agyOf({ 'session/new': () => ({ error: AUTH }), 'session/resume': () => ({ error: AUTH }), 'session/load': () => ({ error: AUTH }) });
    const adapter = new AgyAcpAdapter({ id: 'conv-1', spawn: agy.spawn, isLockHeld: () => false, ...(sessionId ? { sessionId } : {}) });
    const before = Date.now();

    await assert.rejects(adapter.startSession(), (e) => e.code === 'signed-out' && /Authentication required/.test(e.message));
    assert.deepEqual([adapter.state.phase, adapter.state.errorCode, adapter.state.closedReason], ['gone', 'signed-out', undefined], 'not a session that could not be reopened');
    assert.ok(adapter.state.erroredAt >= before);
    if (sessionId) {
      assert.ok(!agy.asked.includes('session/new'), 'its conversation is not given up for a new one');
    }
    await adapter.close();
  }
  assert.match(read('seed/agent/state-api.mjs'), /const FAILURE_CODES = new Set\(\[[^\]]*'signed-out'\]\);/, 'passed on to the page');
});

test('a sign-in taken back while agy runs: the turn says so and agy goes, so that the next one starts on the new sign-in', async() => {
  const warns = '\n⚠ Eligibility check failed: Post "https://example.com/v1": oauth2: "invalid_grant" "Bad Request"\n';
  const say = (text) => (msg, out) => {
    out({ method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
  };

  for (const answer of [say(warns), () => ({ error: AUTH })]) {
    const agy = agyOf({ 'session/prompt': answer });
    const adapter = new AgyAcpAdapter({ id: 'conv-1', spawn: agy.spawn, isLockHeld: () => false });

    await adapter.startSession();
    await assert.rejects(adapter.sendTurn('hello'), { code: 'signed-out' });
    assert.deepEqual([adapter.state.phase, adapter.state.errorCode, agy.gone()], ['gone', 'signed-out', true]);
    await adapter.close();
  }
  // An answer about such a thing is an answer.
  const talk = agyOf({ 'session/prompt': say('The log says "invalid_grant": authentication required. Sign in again.') });
  const fine = new AgyAcpAdapter({ id: 'conv-1', spawn: talk.spawn, isLockHeld: () => false });

  await fine.startSession();
  await fine.sendTurn('what does the log say?');
  assert.deepEqual([fine.state.phase, fine.state.errorCode, talk.gone()], ['idle', undefined, false]);
  await fine.close();
  assert.equal(agyTurnSignedOut('⚠ The model is overloaded'), false);
});

/* ── The chat ────────────────────────────────────────────────────────────── */

let open = null;

// Somebody is at the page: the sheet opens by itself for nobody else (visit-gate.mjs).
Object.defineProperty(window.navigator, 'userActivation', { configurable: true, value: { hasBeenActive: true } });
document.hasFocus = () => true;

afterEach(async() => {
  await open?.done();
  open = null;
});

/** Antigravity's structured chat, whose service refuses a message as `refuses()` says. */
async function agyChat({ signedInAt = () => 0, command }) {
  const asked = [];

  open = await openChat({
    source: { mode: 'agy', adapter: 'acp' },
    list:   { conversations: [{ id: 'conv-fake-1', owner: 'fake-owner', adapter: 'acp' }] },
    on:     {
      command, agentSignedInAt: signedInAt, pageVisit: () => ({ visited: () => true }), askAgentSignin: async(...args) => {
        asked.push(args);

        return false;
      },
    },
  });
  await settle();
  const [socket] = rig.sockets;

  socket.open();
  socket.say({ kind: 'adapter_state', id: 'conv-fake-1', state: { adapter: 'acp', phase: 'idle', turns: [] } });
  await settle();

  return { chat: open.chat, socket, asked };
}

test('the picture\'s chat: a message refused for want of a sign-in, the chat says so and asks; signed in, it goes again', async() => {
  let refuse = true;
  let at = 0;
  const { chat, socket, asked } = await agyChat({
    signedInAt: (cli) => (cli === 'agy' ? at : 0),
    command:    () => (refuse ? { ok: false, code: 'signed-out', error: 'Authentication required' } : { ok: true }),
  });

  assert.equal(chat.signedOut.value, false);
  chat.draft.value = 'start the tests';
  await chat.send();
  await settle();
  const [copy] = chat.pending.value;

  assert.deepEqual([copy.failed, copy.code, copy.refused], [true, 'signed-out', ''], 'not sent, with its words kept and no raw error under it');
  assert.equal(chat.signedOut.value, true);
  assert.deepEqual(asked, [[null, { force: true, cli: 'agy' }]], 'the sheet, by itself, once');
  assert.equal(chat.error.value, '', 'nothing said twice');

  at = Date.now() + 1000;
  chat.pending.value = [...chat.pending.value];
  assert.equal(chat.signedOut.value, false, 'signed in since');
  refuse = false;
  await chat.resend(chat.pending.value[0]);
  await settle();
  assert.deepEqual(socket.sent.filter((m) => m.cmd === 'send_turn').map((m) => m.text), ['start the tests', 'start the tests']);
  assert.deepEqual(chat.pending.value, []);
});

test('the same from the chat\'s state, with no message refused: shown, asked for once, and gone with a newer sign-in', async() => {
  const gone = { adapter: 'acp', phase: 'gone', turns: [], error: 'Authentication required', errorCode: 'signed-out', erroredAt: Date.now() - 60_000 };
  let at = 0;
  const { chat, socket, asked } = await agyChat({ signedInAt: () => at, command: () => ({ ok: true }) });

  socket.say({ kind: 'adapter_state', id: 'conv-fake-1', state: gone });
  await settle();
  assert.equal(chat.signedOut.value, true);
  assert.equal(asked.length, 1);
  at = Date.now();
  socket.say({ kind: 'adapter_state', id: 'conv-fake-1', state: { ...gone } });
  await settle();
  assert.equal(chat.signedOut.value, false, 'a failure from before the sign-in');
  assert.equal(chatSignedOut({ cli: 'agy', messages: [{ role: 'assistant', text: 'Not logged in · Please run /login' }] }), false, 'never by words in the conversation');
});

test('a chat whose agy is refused as it opens, or at the first keystroke, asks for the sign-in, with no general error beside it', async() => {
  const opened = await agyChat({ command: () => ({ ok: true }) });
  const live = (state) => ({ kind: 'adapter_state', id: 'conv-fake-1', state: { adapter: 'acp', phase: 'idle', turns: [], ...state } });

  opened.socket.say({ kind: 'error', error: 'Authentication required', code: 'signed-out', asked: 0 });
  await settle();
  assert.deepEqual([opened.chat.signedOut.value, opened.chat.error.value, opened.asked.length], [true, '', 1]);
  opened.socket.say(live());
  await settle();
  assert.equal(opened.chat.signedOut.value, false, 'it runs: signed in, here or anywhere');
  opened.socket.say({ kind: 'adapter_event', id: 'conv-fake-1', event: { type: 'error', error: 'Authentication required', code: 'signed-out' } });
  await settle();
  assert.equal(opened.chat.error.value, '', 'an event\'s words, before the state that says it');
  await open.done();

  const resting = await agyChat({ command: (msg) => (msg.cmd === 'warm' ? { ok: false, code: 'signed-out', error: 'Authentication required' } : { ok: true }) });

  resting.socket.say({ ...live({ phase: 'gone', resting: true, closedReason: 'rest' }), features: ['warm'] });
  await settle();
  resting.chat.composerPress();
  await settle();
  assert.ok(resting.socket.sent.some((m) => m.cmd === 'warm'), 'a press in the box starts it');
  assert.deepEqual([resting.chat.signedOut.value, resting.chat.error.value, resting.asked.length], [true, '', 1]);
});
