// The sign-in waits out the agent pod's install of Claude Code (lap 6 of the fresh-install test, T1): it read the pane's
// start failing at 50 s as the sign-in failing, and each Try again began the 428 MB download again. Now an install that
// is running is waited out with its progress on the sheet, a start refused as still installing is tried again on the
// same conversation once the install is done, and nothing is made while it waits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SIGNIN_COPY, SIGNIN_STEPS, SIGNIN_INSTALL_MS, SIGNIN_TOOLS_LOOK_MS, SIGNIN_PREVIEW_TOOLS,
  signinStart, signinInstalling, signinInstallLine, signinInstallShare,
} from '../agent-signin.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

const RULE = '─'.repeat(78);
const SIGNED_OUT = [RULE, '❯ ', RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← for agents       Not logged in · run /login'].join('\n');
const METHOD = [' Select login method:', '', ' ❯ 1. Claude account with subscription · Individual, Team, or Enterprise', '', ' Esc to cancel'].join('\n');
const URL_FULL = 'https://claude.ai/oauth/authorize?code=true&client_id=9d1c250a&state=xyz';
const PAGE = [' Browser didn\'t open? Use the URL below to sign in (c to copy)', '', URL_FULL, '', ' Paste code here if prompted > '].join('\n');
const STILL = 'p-x was made, but its pane did not start: The pane\'s tools are still being installed in this pod (Claude Code, 52 of 150 MB so far). The install carries on by itself; start the pane again when it has finished.';

const INSTALLING = {
  ready: false, installing: true, step: 'claude', bytes: 52_000_000, total: 150_951_829, compressed: true, attempt: 1, error: '',
};
const READY = {
  ready: true, installing: false, step: 'done', bytes: -1, total: 0, compressed: false, attempt: 1, error: '',
};

/** A fake agent pod whose install answers `tools` in turn (the last one standing), and whose starts answer `starts` in turn. */
function fakeIo({ tools = [READY], starts = ['ok'], gone = () => false } = {}) {
  const log = {
    created: 0, started: 0, toolReads: 0, ended: [], installing: [], installed: 0, typed: [],
  };
  let clock = 0;
  let screens = [SIGNED_OUT];
  const toolQueue = [...tools];
  const startQueue = [...starts];

  return {
    log,
    health:     async() => ({ cli: { claude: { state: 'signed-out' } } }),
    tools:      async() => {
      log.toolReads++;
      const next = toolQueue.length > 1 ? toolQueue.shift() : toolQueue[0];

      if (next instanceof Error) {
        throw next;
      }

      return next;
    },
    create:     async() => {
      log.created++;

      return { id: 'agent-9' };
    },
    start:      async() => {
      log.started++;
      const next = startQueue.length > 1 ? startQueue.shift() : startQueue[0];

      if (next !== 'ok') {
        throw new Error(next);
      }
    },
    installing: (t) => log.installing.push(t),
    installed:  () => log.installed++,
    gone,
    ready:      async() => true,
    screen:     async() => (screens.length > 1 ? screens.shift() : screens[0]),
    type:       async(id, text) => {
      log.typed.push(text);
      screens = [METHOD];

      return 'SENT';
    },
    keys:       async(id, keys) => {
      if (keys[0] === '1') {
        screens = [PAGE];
      }
    },
    end:        async(id) => {
      log.ended.push(id);
    },
    sleep:      async(ms) => {
      clock += ms;
    },
    now:        () => clock,
  };
}

test('an install already running is waited out, with its progress, before anything is made', async() => {
  const io = fakeIo({ tools: [INSTALLING, { ...INSTALLING, bytes: 120_000_000 }, READY] });
  const started = await signinStart(io);

  assert.deepEqual(started, { step: 'url', id: 'agent-9', url: URL_FULL });
  assert.equal(io.log.created, 1);
  assert.equal(io.log.started, 1, 'started once, when there was a claude to start');
  assert.deepEqual(io.log.installing.map((t) => t.bytes), [52_000_000, 120_000_000]);
  assert.equal(io.log.installed, 1);
  assert.deepEqual(io.log.typed, ['/login']);
});

test('a start refused as still installing is tried again on the same conversation once the install is done', async() => {
  // Nothing installing when asked (the install the start begins), then the start says so, then the install, then done.
  const io = fakeIo({ tools: [{ ...READY, ready: false, step: '' }, INSTALLING, INSTALLING, READY], starts: [STILL, 'ok'] });
  const started = await signinStart(io);

  assert.equal(started.step, 'url');
  assert.equal(io.log.created, 1, 'one conversation, not one per try');
  assert.equal(io.log.started, 2);
  assert.deepEqual(io.log.ended, []);
  assert.equal(io.log.installing[0], null, 'the sheet says installing as soon as the start does');
  assert.ok(io.log.installing.filter(Boolean).length >= 1);
});

test('an install that failed after a start began it is the answer, with its reason, and the conversation is ended', async() => {
  const failed = {
    ...READY, ready: false, step: 'failed', error: 'npm: npm ERR! network ETIMEDOUT',
  };
  const io = fakeIo({ tools: [failed], starts: [STILL] });

  await assert.rejects(signinStart(io), /^Error: Claude Code could not be installed in the agent pod: npm: npm ERR! network ETIMEDOUT$/);
  assert.equal(io.log.created, 1, 'before the start, a failed install is begun again by the start rather than reported');
  assert.equal(io.log.started, 1);
  assert.deepEqual(io.log.ended, ['agent-9']);
});

test('the sheet closed while it waits: the wait stops, and nothing was made', async() => {
  let reads = 0;
  const io = fakeIo({ tools: [INSTALLING], gone: () => ++reads > 3 });

  await assert.rejects(signinStart(io), /closed/);
  assert.equal(io.log.created, 0);
});

test('an install that outlasts the wait says to try again later, and the install is left to carry on', async() => {
  const io = fakeIo({ tools: [INSTALLING] });

  await assert.rejects(signinStart(io), new RegExp(SIGNIN_COPY.installSlow.replace(/[.]/g, '\\.')));
  assert.equal(io.log.created, 0);
  assert.ok(io.log.toolReads >= SIGNIN_INSTALL_MS / SIGNIN_TOOLS_LOOK_MS, 'read every few seconds for the whole wait');
});

test('a start refused for any other reason fails as before, at once', async() => {
  const io = fakeIo({ starts: ['p-x was made, but its pane did not start: shell.sh start exited 1'] });

  await assert.rejects(signinStart(io), /exited 1/);
  assert.equal(io.log.started, 1);
  assert.deepEqual(io.log.ended, ['agent-9']);
});

test('no install read (an older dev-api): the start is what finds out, paced, and still one conversation', async() => {
  const io = fakeIo({ tools: [new Error('No such path.')], starts: [STILL, STILL, 'ok'] });
  const started = await signinStart(io);

  assert.equal(started.step, 'url');
  assert.equal(io.log.created, 1);
  assert.equal(io.log.started, 3);
});

test('an io without start() (create started the pane) is driven as before', async() => {
  const io = fakeIo();

  delete io.start;
  delete io.tools;
  assert.equal((await signinStart(io)).step, 'url');
  assert.equal(io.log.created, 1);
});

test('the words: still installing is told from any other refusal, and the progress is said in MB', () => {
  assert.equal(signinInstalling(new Error(STILL)), true);
  assert.equal(signinInstalling(new Error('shell.sh start did not finish in 50s.')), false);
  assert.equal(signinInstallShare(INSTALLING).toFixed(3), '0.344');
  assert.equal(signinInstallShare({ ...INSTALLING, step: 'apt' }), null);
  assert.equal(signinInstallShare({ ...INSTALLING, bytes: -1 }), null);
  assert.equal(signinInstallLine(INSTALLING), 'Downloading Claude Code: 52 of 151 MB.');
  assert.equal(signinInstallLine({ ...INSTALLING, attempt: 2 }), 'Downloading Claude Code again: 52 of 151 MB.');
  assert.equal(signinInstallLine({ ...INSTALLING, bytes: -1 }), 'Starting Claude Code\'s download.');
  assert.equal(signinInstallLine({ step: 'apt' }), 'Installing what the agent pod needs before Claude Code.');
  assert.equal(signinInstallLine({ step: 'npm' }), 'Installing Claude Code from npm, since its download did not finish.');
  assert.equal(signinInstallLine({ step: 'kubectl' }), 'Claude Code is installed. Finishing the agent pod\'s other tools.');
  assert.equal(signinInstallLine(null), 'Starting the install.');
  assert.ok(SIGNIN_STEPS.includes('installing'));
  assert.equal(SIGNIN_PREVIEW_TOOLS.step, 'claude');
});

test('the page makes the conversation, then starts its pane on its own, and reads the install from dev-api', () => {
  const ts = read('agent-signin.ts');
  const vue = read('components/AgentSignin.vue');

  assert.match(ts, /title: cli === 'agy' \? SIGNIN_TITLE_AGY : SIGNIN_TITLE, cli, by: 'panel', start: false,/);
  assert.match(ts, /start: {2}\(id: string\) => c\.startConversationPane\(id, \{ cli \}\),/);
  assert.match(ts, /tools: {2}\(\) => devFetch\(`\$\{ DEV_API \}\/system\/agent-tools`/);
  assert.match(ts, /gone: \(\) => mine !== run,/);
  assert.match(vue, /case 'installing': return \{ tone: 'secondary', busy: true, text: this\.copy\.installing \};/);
  assert.match(vue, /data-testid="agent-signin-install"/);
});

test('dev-api answers a start refused as still installing with 503, and serves the install read', () => {
  const server = read('dev-api/server.mjs');

  assert.match(server, /function paneStartStatus\(e\) \{\n {2}return e\?\.upstream === 503 && \/still being installed\/\.test\(String\(e\?\.message \|\| ''\)\) \? 503 : 502;\n\}/);
  assert.equal((server.match(/throw failure\(paneStartStatus\(e\), /g) || []).length, 3, 'create, start and fork');
  assert.match(server, /\['GET', \/\^\\\/system\\\/agent-tools\$\/, async\(\) => \{\n {4}const \{ version, \.\.\.tools \} = \(await agentsApi\('\/tools'\)\) \|\| \{\};/);
});
