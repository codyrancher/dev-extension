import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import { chatSignedOut } from '../agent-signin.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const ts = createRequire(import.meta.url)('typescript');
let loads = 0;

/** Transpile and load a browser TS module in node with stubbed imports, matching multiuser-p3-agent-credential.test.mjs. */
async function loadCredentialModule({ devFetch, kept, visited = true }) {
  const stubs = {
    './pod':                        { AGENT_NS: 'dev-agents', AGENT_BASE: '/k8s/clusters/local', AGENT_OBJECT: 'agent' },
    './api':                        { DEV_API: '/dev-api', devFetch, meNow: { known: true, record: { owner: 'u-1', agentPod: 'dev-agents/agent' } }, readMe: async() => undefined },
    './me-record.mjs':              { meRecordAgentOwn: () => true },
    './page-calls':                 { notePageWrite: () => {} },
    './ui-aggregator-write.mjs':    { uiAggKubePath: () => '/agg', uiAggKubeWriteOr: async({ viaAggregator }) => viaAggregator() },
    './ui-aggregator-api/names.mjs': { UI_AGG_AGENT_CREDENTIALS: 'agentcredentials' },
    './page-memory.mjs':            {
      readKept:  (k) => kept.get(k) || '',
      writeKept: (k, v) => {
        if (v) {
          kept.set(k, v);
        } else {
          kept.delete(k);
        }
      },
    },
    './visit-gate.mjs': { pageVisit: () => ({ visited: () => visited, onVisit: () => () => {} }) },
  };
  const key = `__uiFixesStubs_${ ++loads }`;

  globalThis[key] = stubs;
  try {
    const js = ts.transpileModule(read('credential.ts'), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText.replace(/^import\s*\{([^}]*)\}\s*from\s*'([^']+)';[^\n]*$/gm, (whole, names, from) => {
      assert.ok(from in stubs, `unexpected import ${ from }`);

      return `const {${ names }} = globalThis[${ JSON.stringify(key) }][${ JSON.stringify(from) }];`;
    });

    return await import(`data:text/javascript;base64,${ Buffer.from(js).toString('base64') }`);
  } finally {
    delete globalThis[key];
  }
}

test('ensureAgentCredential retries once on transient network error and succeeds', async() => {
  const kept = new Map();
  let tokenCalls = 0;
  let secretCalls = 0;

  const mod = await loadCredentialModule({
    kept,
    devFetch: async(url, opts = {}) => {
      if (url === '/v3/token' && opts.method === 'POST') {
        tokenCalls += 1;
        if (tokenCalls === 1) {
          throw new TypeError('Failed to fetch');
        }

        return { id: 'tok-1', token: 'tok-1:sec', userId: 'u-1', createdTS: Date.now() };
      }
      if (url === '/dev-api/me/agent-credential' && opts.method === 'PUT') {
        secretCalls += 1;
        if (secretCalls === 1) {
          throw new TypeError('Failed to fetch');
        }

        return {};
      }
      if (url === '/v3/tokens') {
        return { data: [] };
      }

      return null;
    },
  });

  const user = await mod.ensureAgentCredential({ force: false, retryDelayMs: 0 });

  assert.equal(user, 'u-1');
  assert.equal(tokenCalls, 2, 'mintToken retried once after transient network error');
  assert.equal(secretCalls, 2, 'writeSecret retried once after transient network error without re-minting');
  const stamped = JSON.parse(kept.get('agent-credential-minted') || 'null');

  assert.equal(stamped?.userId, 'u-1');
});

test('ensureAgentCredential rolls back MINTED_KEY on failure so subsequent non-forced mints are not suppressed', async() => {
  const kept = new Map();
  const stale = { at: Date.now() - 60 * 60 * 1000, userId: 'u-old' };

  kept.set('agent-credential-minted', JSON.stringify(stale));

  let attempts = 0;
  const mod = await loadCredentialModule({
    kept,
    devFetch: async(url, opts = {}) => {
      if (url === '/v3/token' && opts.method === 'POST') {
        attempts += 1;
        if (attempts <= 2) {
          throw new TypeError('Failed to fetch');
        }

        return { id: 'tok-2', token: 'tok-2:sec', userId: 'u-1', createdTS: Date.now() };
      }
      if (url === '/dev-api/me/agent-credential' && opts.method === 'PUT') {
        return {};
      }
      if (url === '/v3/tokens') {
        return { data: [] };
      }

      return null;
    },
  });

  await assert.rejects(() => mod.ensureAgentCredential({ force: false, retryDelayMs: 0 }), /Failed to fetch/);
  assert.equal(attempts, 2, 'tried once plus one retry');
  assert.deepEqual(JSON.parse(kept.get('agent-credential-minted') || 'null'), stale, 'previous MINTED_KEY restored after failure');

  // A subsequent non-forced call must not be suppressed by the failed attempt's optimistic timestamp.
  const recovered = await mod.ensureAgentCredential({ force: false, retryDelayMs: 0 });

  assert.equal(recovered, 'u-1');
  assert.equal(attempts, 3);
});

test('ensureAgentCredential does not retry HTTP status errors and clears MINTED_KEY when none existed', async() => {
  const kept = new Map();
  let attempts = 0;

  const mod = await loadCredentialModule({
    kept,
    devFetch: async(url, opts = {}) => {
      if (url === '/v3/token' && opts.method === 'POST') {
        attempts += 1;
        const err = new Error('Internal Server Error');

        err.status = 500;
        throw err;
      }

      return null;
    },
  });

  await assert.rejects(() => mod.ensureAgentCredential({ force: false, retryDelayMs: 0 }), /Internal Server Error/);
  assert.equal(attempts, 1, 'HTTP error with status is not retried');
  assert.equal(kept.has('agent-credential-minted'), false, 'MINTED_KEY cleared when no previous mint existed');
});

test('GlobalConversations and AgentPanel quietly retry credential and clear identity error on recovery', () => {
  for (const file of ['components/GlobalConversations.vue', 'components/AgentPanel.vue']) {
    const src = read(file);

    assert.match(src, /recoverIdentity\(\)/, `${ file } defines recoverIdentity`);
    assert.match(src, /this\.error\.startsWith\('The agent has no Rancher identity:'\)/, `${ file } checks identity error prefix`);
    assert.match(src, /ensureAgentCredential\(\{ force: false \}\)/, `${ file } retries non-forced credential on recovery`);
  }
});

test('agy chats and unknown/unpolled CLIs never trigger Claude signed-out or not-running flashes', () => {
  const SIGNED_OUT = 'Not logged in · Please run /login';

  assert.equal(chatSignedOut({ cli: '', screen: SIGNED_OUT }), false, 'unknown CLI is not Claude signed out');
  assert.equal(chatSignedOut({ cli: 'agy', screen: SIGNED_OUT }), false, 'agy CLI is not Claude signed out');
  assert.equal(chatSignedOut({ cli: 'claude', screen: SIGNED_OUT }), true, 'claude CLI still detects signed out');

  const conv = read('chat-conversation.ts');

  assert.match(conv, /const heardList = ref<any>\(conversationsHeard\.answer \|\| null\);/, 'heardList seeded synchronously');
  assert.match(conv, /const cliKnown = computed<boolean>\(/, 'cliKnown tracks whether CLI is settled');
  assert.match(conv, /chatSignedOut\(\{ cli: cliKnown\.value \? cli\.value : '',/, 'unpolled/unknown CLI not treated as Claude signedOut');

  const pane = read('components/ChatPane.vue');

  assert.match(pane, /mode:\s*\{\s*type:\s*String,\s*default:\s*''\s*\}/, 'ChatPane mode defaults to empty');
  assert.match(pane, /v-if="signedOut && isClaude"\n\s+size="sm"\n\s+tone="error"\n\s+data-testid="chat-signed-out"/, 'signed-out text gated by isClaude');
  assert.match(pane, /goneShown\(\)\s*\{\n\s+return !!\(this\.polledAt && this\.cliKnown && this\.pane\.gone\)/, 'goneShown waits for polledAt and cliKnown');

  const term = read('components/PodTerminal.vue');

  assert.match(term, /:mode="chatMode"/, 'PodTerminal passes unresolved chatMode to ChatPane');

  const studio = read('components/StudioTerminal.vue');

  assert.match(studio, /mode:\s*\{\n\s+type:\s+String,\n\s+default:\s+''/, 'StudioTerminal mode defaults to empty');

  const panel = read('components/AgentPanel.vue');

  assert.match(panel, /prefsLoaded:\s*false/, 'AgentPanel tracks prefsLoaded');
  assert.match(panel, /if \(!this\.prefsLoaded && DRAWER_PREVIEW !== 'empty'\)/, 'AgentPanel signedOut waits for prefsLoaded');

  const rail = read('components/WorkspaceRail.vue');

  assert.match(rail, /:mode="c\.cli \|\| ''"/, 'WorkspaceRail passes c.cli to StudioTerminal');
  assert.match(rail, /:mode="phoneChatConversation\.cli \|\| ''"/, 'WorkspaceRail passes phoneChatConversation.cli to StudioTerminal');
});

// The person, 2026-12-22: "We don't need to have the action duplicated down at the bottom, it's sufficient to just have it
// at the top." A desktop page has the stage action once, at the top; the bottom keeps it only where the top is out of
// reach: a phone, whose bar is where its actions live, and the popped conversation, a dialog over the page.
test('WorkspaceRail has the stage action once on a desktop page, and at the bottom only on a phone and when popped', () => {
  const rail = read('components/WorkspaceRail.vue');

  assert.equal(rail.indexOf('data-testid="dev-conversation-stage-actions"'), -1, 'no copy under the desktop Conversation tab');
  assert.equal(rail.indexOf('data-testid="dev-conversation-stage-primary"'), -1);
  assert.equal(rail.split(':button="railButton"').length - 1, 4, 'the top, the phone bar, the popped dialog, the phone conversation');

  // The top, the page's own under the stage steps, and the phone's bar: the two that say dev-stage-primary.
  const tops = [...rail.matchAll(/data-testid="dev-stage-primary"/g)].map((m) => m.index);
  const bar = rail.indexOf('data-testid="dev-stage-phone-bar"');

  assert.equal(tops.length, 2, 'the top and the phone bar');
  assert.ok(tops[0] < bar && bar < tops[1], 'one before the phone bar, one in it');
  assert.match(rail.slice(tops[0] - 400, tops[0]), /:button="railButton"/);

  // Phone Conversation modal footer: full-width ActionButton with sheet wired to railButton + runRailAction.
  const phoneIdx = rail.indexOf('data-testid="dev-conversation-stage-actions-phone"');

  assert.ok(phoneIdx > 0, 'phone Conversation modal has stage actions container');
  const phoneBlock = rail.slice(phoneIdx, phoneIdx + 900);

  assert.match(phoneBlock, /\bblock\b/, 'phone stage action is full width');
  assert.match(phoneBlock, /\bsheet\b/, 'phone stage action uses sheet');
  assert.match(phoneBlock, /:button="railButton"/, 'phone uses railButton');
  assert.match(phoneBlock, /@run="runRailAction"/, 'phone wires runRailAction');

  // Popped-out Conversation modal footer.
  const poppedIdx = rail.indexOf('data-testid="dev-conversation-stage-actions-popped"');

  assert.ok(poppedIdx > 0, 'popped Conversation modal has stage actions container');
  const poppedBlock = rail.slice(poppedIdx, poppedIdx + 900);

  assert.match(poppedBlock, /:button="railButton"/, 'popped uses railButton');
  assert.match(poppedBlock, /@run="runRailAction"/, 'popped wires runRailAction');
});
