// The Review tab's deepening under GitHub proof enforce (r1-release-proof.md section 3). The page ran it from its own exec,
// which carries no proof, so a private repository's fetch was refused; dev-api now runs it as a step under a setup proof,
// as wsPrepare's checkout is (POST /workspaces/<name>/review/deepen), and the page never holds one.
//
// Run here as dev-api runs it: workspaceReviewDeepen, inWorkspacePod and wsSetupTicket taken out of server.mjs, the
// real script wrappers and proof mint, and the exec run in a shell against a real shallow clone. Two things stand in:
// the broker at /seed/dev-proof is a script that passes the command on marked as proven, and a private repository is an
// upstream whose upload-pack refuses a fetch that is not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { deepenScript, parseDeepen } from '../review-deepen.mjs';
import { credentialProofScript } from '../workspace-credential.mjs';
import { nodeScript, rootScript, nodeCommand, rootCommand } from '../workspace-provision.mjs';
import {
  proofMint, proofVerify, proofKeyMake, proofKeyParse, PROOF_BROKER, PROOF_TICKET, PROOF_TICKET_ENV,
} from '../workspace-proof.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');

/** One of server.mjs's functions, as text. */
function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

/** A sliced function with each name it uses from server.mjs's scope given in `stubs`. */
function built(stubs, name) {
  const names = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...names, `${ slice(name) }\nreturn ${ name };`)(...names.map((n) => stubs[n]));
}

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });

/**
 * A workspace's tree with a pull request's checkout at `dashboard/`, as one is made: the branch with its history, the
 * upstream's master one commit deep, so the review has to deepen it. `private` gates the upstream's upload-pack.
 */
function workspace({ private: gated }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-deepen-'));
  const src = path.join(root, 'upstream');
  const tree = path.join(root, 'tree');
  const dir = path.join(tree, 'dashboard');
  const shas = [];

  fs.mkdirSync(src);
  git(src, 'init', '-q', '-b', 'master');
  for (let i = 1; i <= 6; i++) {
    fs.writeFileSync(path.join(src, 'f.txt'), `${ i }\n`);
    git(src, 'add', '.');
    git(src, 'commit', '-qm', `c${ i }`);
    shas.push(git(src, 'rev-parse', 'HEAD').trim());
  }
  git(src, 'checkout', '-qb', 'pr-2', shas[2]);
  fs.writeFileSync(path.join(src, 'pr.txt'), 'x\n');
  git(src, 'add', '.');
  git(src, 'commit', '-qm', 'pr');
  git(src, 'checkout', '-q', 'master');
  fs.mkdirSync(tree);
  execFileSync('git', ['clone', '-q', '--single-branch', '--branch', 'pr-2', `file://${ src }`, dir]);
  git(dir, 'remote', 'add', 'upstream', `file://${ src }`);
  git(dir, 'fetch', '-q', '--depth=1', 'upstream', 'master:refs/remotes/upstream/master');
  // origin knows only the branch itself: the default branch to meet is upstream's.
  git(dir, 'remote', 'remove', 'origin');
  if (gated) {
    const gate = path.join(root, 'upload-pack-gate');

    fs.writeFileSync(gate, '#!/bin/sh\n[ "$REVIEW_TEST_PROVEN" = 1 ] || { echo "private repository: no proof" >&2; exit 1; }\nexec git-upload-pack "$@"\n', { mode: 0o755 });
    git(dir, 'config', 'remote.upstream.uploadpack', gate);
  }
  // The broker: what /seed/dev-proof does for a command that carries a ticket, its token's part left out.
  const broker = path.join(root, 'dev-proof');

  fs.writeFileSync(broker, [
    '#!/bin/sh',
    `[ "$1" = run ] && [ "$2" = -- ] && [ -n "$${ PROOF_TICKET_ENV }" ] || exit 64`,
    `echo "$${ PROOF_TICKET_ENV }" > ${ root }/ticket-taken`,
    'shift 2',
    `exec /usr/bin/env -u ${ PROOF_TICKET_ENV } REVIEW_TEST_PROVEN=1 "$@"`,
    '',
  ].join('\n'), { mode: 0o755 });

  return {
    root, tree, dir, broker, ticketTaken: () => (fs.existsSync(path.join(root, 'ticket-taken')) ? fs.readFileSync(path.join(root, 'ticket-taken'), 'utf8').trim() : ''),
    upstreamMaster: () => git(dir, 'rev-parse', 'upstream/master').trim(),
  };
}

const keys = proofKeyParse({ current: proofKeyMake(crypto) });

/**
 * dev-api's step as it runs: `ws` from workspace(), `pod` whether the workspace's pod is up. Answers the route's
 * function, every exec it made and every ticket it minted.
 */
function devApi(ws, { pod = true } = {}) {
  const execs = [];
  const minted = [];
  const failure = (status, message) => Object.assign(new Error(message), { status });
  const wsSetupTicket = built({
    wsProofKeys: keys,
    INSTANCES:   '/apis/apps.plus/v1/namespaces/dev-system/instances',
    k8s:         async(at) => {
      assert.equal(at, '/apis/apps.plus/v1/namespaces/dev-system/instances/lte-pr-9');

      return { metadata: { labels: { 'dev.rancher.io/owner': 'local---u-abc12' } } };
    },
    proofMint:   (args) => {
      const got = proofMint(args);

      minted.push({ ...args, keys: undefined, crypto: undefined, ticket: got.ticket });

      return got;
    },
    crypto,
  }, 'wsSetupTicket');
  const inWorkspacePod = built({
    crypto,
    Buffer,
    workspaceTree:         () => ws.tree,
    // The broker at its own path, here.
    credentialProofScript: (script, ticket) => credentialProofScript(script, ticket).split(PROOF_BROKER).join(ws.broker),
    wsSetupTicket,
    nodeScript,
    rootScript,
    nodeCommand,
    rootCommand,
    podExec: async(namespace, podName, container, argv) => {
      execs.push({ namespace, pod: podName, container, argv });

      return execFileSync(argv[0], argv.slice(1), { encoding: 'utf8', cwd: ws.root });
    },
    WS_EXEC_MS: 180_000,
  }, 'inWorkspacePod');
  const route = built({
    wsPodReady: async(name, say, waitMs, opts) => {
      assert.deepEqual([waitMs, opts], [0, { wake: false }], 'asks, never waits for or wakes the pod');
      if (!pod) {
        throw new Error('Its pod did not start within 0 minutes.');
      }

      return { namespace: `dev-${ name }`, pod: `dev-${ name }-0`, restarts: 0 };
    },
    failure,
    inWorkspacePod,
    deepenScript,
    parseDeepen,
    workspaceTree: () => ws.tree,
  }, 'workspaceReviewDeepen');

  return {
    route, execs, minted, inWorkspacePod,
  };
}

test('a private repository\'s deepening runs in dev-api\'s step under a setup proof, and finds the base', async() => {
  const ws = workspace({ private: true });

  try {
    const api = devApi(ws);
    const before = ws.upstreamMaster();

    assert.deepEqual(await api.route('lte-pr-9'), { name: 'lte-pr-9', outcome: 'found' });
    // One exec, as the pane's user, in the workspace's pod.
    assert.equal(api.execs.length, 1);
    assert.deepEqual([api.execs[0].namespace, api.execs[0].container], ['dev-lte-pr-9', 'workspace']);
    assert.match(api.execs[0].argv[2], /su node -s \/bin\/bash/, 'as node, as the page\'s exec was');
    // Under a setup ticket minted for this workspace's owner, the one the broker was handed.
    assert.equal(api.minted.length, 1);
    assert.deepEqual({ ...api.minted[0], ticket: undefined }, {
      workspace: 'lte-pr-9', person: 'local---u-abc12', origin: 'setup', keys: undefined, crypto: undefined, ticket: undefined,
    });
    assert.equal(ws.ticketTaken(), api.minted[0].ticket);
    assert.deepEqual((({ w, p, o }) => ({ w, p, o }))(proofVerify({
      crypto, keys, proof: api.minted[0].ticket, kind: PROOF_TICKET, workspace: 'lte-pr-9', owner: 'local---u-abc12',
    })), { w: 'lte-pr-9', p: 'local---u-abc12', o: 'setup' });
    assert.equal(ws.upstreamMaster(), before, 'no remote-tracking branch moved');
  } finally {
    fs.rmSync(ws.root, { recursive: true, force: true });
  }
});

test('the same deepening without the proof is refused by a private repository: what the page\'s exec did', async() => {
  const ws = workspace({ private: true });

  try {
    const api = devApi(ws);
    const out = String(await api.inWorkspacePod({ namespace: 'dev-lte-pr-9', pod: 'p' }, 'lte-pr-9', deepenScript({ dir: `${ ws.tree }/dashboard` }), true));

    assert.equal(parseDeepen(out), 'failed');
    assert.equal(ws.ticketTaken(), '');
  } finally {
    fs.rmSync(ws.root, { recursive: true, force: true });
  }
});

test('a public repository\'s deepening still works through the step', async() => {
  const ws = workspace({ private: false });

  try {
    const api = devApi(ws);

    assert.deepEqual(await api.route('lte-pr-9'), { name: 'lte-pr-9', outcome: 'found' });
    assert.equal(api.minted.length, 1, 'proven all the same: the page cannot tell a public repository from a private one');
  } finally {
    fs.rmSync(ws.root, { recursive: true, force: true });
  }
});

test('a workspace whose pod is not up is a 409: never 404 or 405, which a page reads as a dev-api without the route', async() => {
  const ws = workspace({ private: false });

  try {
    const api = devApi(ws, { pod: false });

    await assert.rejects(api.route('lte-pr-9'), (e) => e.status === 409 && /has no pod that is up yet/.test(e.message));
    assert.equal(api.execs.length, 0);
  } finally {
    fs.rmSync(ws.root, { recursive: true, force: true });
  }
});

test('the page asks dev-api for it through the aggregator, and never runs the deepening or holds a proof', () => {
  const review = read('components/WorkspaceReview.vue');
  const service = read('workspace-service.ts');
  const fetchHistory = review.slice(review.indexOf('async function fetchHistory('), review.indexOf('\n}\n', review.indexOf('async function fetchHistory(')));

  assert.match(fetchHistory, /const outcome = await deepenReviewVia\(props\.workspace\.name\);/);
  assert.doesNotMatch(review, /import[^;]*\b(deepenScript|parseDeepen)\b|deepenScript\(|parseDeepen\(|\/proofs/);
  assert.match(service, /export async function deepenReviewVia\(name: string\): Promise<string> \{\n {2}const answer = await call\(`\/workspaces\/\$\{ encodeURIComponent\(name\) \}\/review\/deepen`, \{ method: 'POST', body: '\{\}', timeoutMs: 240_000 \}\);\n\n {2}return String\(answer\?\.outcome \|\| ''\);\n\}/);
  // The aggregator forwards it, and nothing longer; dev-api serves it to a page's person, for that workspace.
  assert.ok(uiAggDevApiAllowed('POST', '/workspaces/lte-pr-9/review/deepen'));
  assert.ok(!uiAggDevApiAllowed('POST', '/workspaces/lte-pr-9/review/deepen/x'));
  assert.ok(!uiAggDevApiAllowed('GET', '/workspaces/lte-pr-9/review/deepen'));
  assert.ok(!uiAggDevApiAllowed('POST', '/workspaces/lte-pr-9/proofs'), 'a page never mints a ticket');
  assert.match(server, /\['POST', \/\^\\\/workspaces\\\/\(\[a-z0-9\]\[a-z0-9-\]\{0,40\}\)\\\/review\\\/deepen\$\/, async\(m\) => workspaceReviewDeepen\(m\[1\]\), 'p:ws1'\],/);
  // The script and its directory are dev-api's own: the route reads no body.
  assert.match(slice('workspaceReviewDeepen'), /deepenScript\(\{ dir: `\$\{ workspaceTree\(workspace\) \}\/dashboard` \}\), true, \{ proof: true \}\)/);
});
