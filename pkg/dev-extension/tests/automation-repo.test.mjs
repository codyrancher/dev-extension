import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  automationRepoSerialize,
  automationRepoEqual,
  automationRepoParse,
  automationRepoPlanSync,
  automationRepoCommit,
} from '../dev-api/automation-repo.mjs';
import { automationWritesFor } from '../dev-api/automation-writes.mjs';

const gitBlobHash = (bytes) => crypto.createHash('sha1').update(`blob ${ bytes.length }\0`).update(bytes).digest('hex');

const SAMPLE_SCRIPT_DEF = {
  name:        'address-feedback',
  description: 'Addresses PR review feedback',
  action:      'script',
  prompt:      '',
  script:      '#!/bin/sh\necho hi\n',
  timeoutSec:  1800,
  enabled:     true,
  tz:          'America/Phoenix',
  triggers:    [{ type: 'manual' }],
  createdAt:   '2026-11-10T00:00:00.000Z',
  updatedAt:   '2026-11-13T00:00:00.000Z',
};

const SAMPLE_AGENT_DEF = {
  name:        'morning-triage',
  description: 'Triage new issues',
  action:      'agent',
  prompt:      '/my-issue-assess\n',
  script:      '',
  enabled:     true,
  tz:          'America/Phoenix',
  triggers:    [{ type: 'manual' }, { type: 'cron', cron: '0 9 * * 1-5' }],
};

test('automationRepoSerialize splits script/prompt into separate files and omits timestamps', () => {
  const scriptFiles = automationRepoSerialize(SAMPLE_SCRIPT_DEF);

  assert.deepEqual(Object.keys(scriptFiles).sort(), ['automation.json', 'script.sh']);
  assert.equal(scriptFiles['script.sh'], '#!/bin/sh\necho hi\n');
  const meta = JSON.parse(scriptFiles['automation.json']);

  assert.equal(meta.name, 'address-feedback');
  assert.equal(meta.action, 'script');
  assert.equal('script' in meta, false);
  assert.equal('prompt' in meta, false);
  assert.equal('createdAt' in meta, false);
  assert.equal('updatedAt' in meta, false);

  const agentFiles = automationRepoSerialize(SAMPLE_AGENT_DEF);

  assert.deepEqual(Object.keys(agentFiles).sort(), ['automation.json', 'prompt.md']);
  assert.equal(agentFiles['prompt.md'], '/my-issue-assess\n');
});

test('automationRepoParse round-trips serialized files and tracks hasDir', () => {
  const empty = automationRepoParse({ 'rancher-dashboard/CLAUDE.md': '# hi' });

  assert.equal(empty.hasDir, false);
  assert.deepEqual(empty.defs, {});

  const tarFiles = {
    'rancher-dashboard/CLAUDE.md': '# hi',
    ...Object.fromEntries(
      Object.entries(automationRepoSerialize(SAMPLE_SCRIPT_DEF)).map(([f, v]) => [`rancher-dashboard/automations/address-feedback/${ f }`, v])
    ),
    ...Object.fromEntries(
      Object.entries(automationRepoSerialize(SAMPLE_AGENT_DEF)).map(([f, v]) => [`rancher-dashboard/automations/morning-triage/${ f }`, v])
    ),
    // Reserved or invalid names are ignored.
    'rancher-dashboard/automations/team/automation.json': '{"name":"team"}',
    'rancher-dashboard/automations/bad/automation.json':  'not-json',
  };
  const parsed = automationRepoParse(tarFiles);

  assert.equal(parsed.hasDir, true);
  assert.deepEqual(Object.keys(parsed.defs).sort(), ['address-feedback', 'morning-triage']);
  assert.equal(automationRepoEqual(parsed.defs['address-feedback'], SAMPLE_SCRIPT_DEF), true);
  assert.equal(automationRepoEqual(parsed.defs['morning-triage'], SAMPLE_AGENT_DEF), true);
  // Different timestamps still compare equal.
  assert.equal(
    automationRepoEqual(SAMPLE_SCRIPT_DEF, { ...SAMPLE_SCRIPT_DEF, updatedAt: '2026-11-22T00:00:00.000Z' }),
    true
  );
  // Script change compares unequal.
  assert.equal(
    automationRepoEqual(SAMPLE_SCRIPT_DEF, { ...SAMPLE_SCRIPT_DEF, script: '#!/bin/sh\necho bye\n' }),
    false
  );
});

test('automationRepoPlanSync computes upserts and removals', () => {
  const repoDefs = {
    'address-feedback': { ...SAMPLE_SCRIPT_DEF, description: 'Updated' },
    'morning-triage':   SAMPLE_AGENT_DEF,
  };
  const clusterDefs = [
    SAMPLE_SCRIPT_DEF,
    { ...SAMPLE_AGENT_DEF, name: 'stale-auto' },
  ];
  const plan = automationRepoPlanSync(repoDefs, clusterDefs);

  assert.deepEqual(plan.upsert.map((u) => u.name).sort(), ['address-feedback', 'morning-triage']);
  assert.deepEqual(plan.remove, ['stale-auto']);

  // No-op when cluster matches repo.
  const synced = automationRepoPlanSync(repoDefs, [repoDefs['address-feedback'], repoDefs['morning-triage']]);

  assert.deepEqual(synced, { upsert: [], remove: [] });

  // Fresh install: omits workspace-costs and disables every synced automation by default.
  const fresh = automationRepoPlanSync({
    ...repoDefs,
    'workspace-costs': { ...SAMPLE_SCRIPT_DEF, name: 'workspace-costs', enabled: true },
  }, [], { freshInstall: true });

  assert.deepEqual(fresh.upsert.map((u) => u.name).sort(), ['address-feedback', 'morning-triage']);
  assert.ok(fresh.upsert.every((u) => u.def.enabled === false), 'fresh install automations must start disabled');
  assert.deepEqual(fresh.remove, []);
});

test('automationRepoCommit uploads changed blobs, deletes stale files, and skips no-ops', async() => {
  const treeBlobs = new Map();
  let headSha = 'head-1';
  let commitSeq = 0;
  const calls = [];

  const gh = async(method, apiPath, body) => {
    calls.push({ method, apiPath, body });
    if (method === 'GET' && apiPath.includes('/git/ref/heads/')) {
      return { object: { sha: headSha } };
    }
    if (method === 'GET' && apiPath.includes('/git/commits/')) {
      return { tree: { sha: `tree-${ headSha }` } };
    }
    if (method === 'GET' && apiPath.includes('/git/trees/')) {
      return {
        tree: [...treeBlobs.entries()].map(([path, sha]) => ({ path, type: 'blob', sha })),
      };
    }
    if (method === 'POST' && apiPath.endsWith('/git/blobs')) {
      const bytes = Buffer.from(body.content, 'base64');

      return { sha: gitBlobHash(bytes) };
    }
    if (method === 'POST' && apiPath.endsWith('/git/trees')) {
      for (const entry of body.tree) {
        if (entry.sha === null) {
          treeBlobs.delete(entry.path);
        } else {
          treeBlobs.set(entry.path, entry.sha);
        }
      }

      return { sha: `new-tree-${ ++commitSeq }` };
    }
    if (method === 'POST' && apiPath.endsWith('/git/commits')) {
      return { sha: `commit-${ commitSeq }` };
    }
    if (method === 'PATCH' && apiPath.includes('/git/refs/heads/')) {
      headSha = body.sha;

      return { object: { sha: headSha } };
    }
    throw new Error(`unexpected ${ method } ${ apiPath }`);
  };

  // 1. Initial save commits automation.json + script.sh.
  const first = await automationRepoCommit({
    gh, hash: gitBlobHash, repo: 'o/r', branch: 'main', name: 'address-feedback', def: SAMPLE_SCRIPT_DEF,
  });

  assert.equal(first.committed, true);
  assert.deepEqual([...treeBlobs.keys()].sort(), [
    'rancher-dashboard/automations/address-feedback/automation.json',
    'rancher-dashboard/automations/address-feedback/script.sh',
  ]);

  // 2. Identical save is a no-op (no commit created).
  const noop = await automationRepoCommit({
    gh, hash: gitBlobHash, repo: 'o/r', branch: 'main', name: 'address-feedback', def: SAMPLE_SCRIPT_DEF,
  });

  assert.equal(noop.committed, false);

  // 3. Switching from script to agent replaces script.sh with prompt.md in one commit.
  const switched = await automationRepoCommit({
    gh,
    hash:   gitBlobHash,
    repo:   'o/r',
    branch: 'main',
    name:   'address-feedback',
    def:    { ...SAMPLE_SCRIPT_DEF, action: 'agent', script: '', prompt: '/my-pr-address-feedback\n' },
  });

  assert.equal(switched.committed, true);
  assert.deepEqual([...treeBlobs.keys()].sort(), [
    'rancher-dashboard/automations/address-feedback/automation.json',
    'rancher-dashboard/automations/address-feedback/prompt.md',
  ]);

  // 4. Delete removes the entire folder.
  const removed = await automationRepoCommit({
    gh, hash: gitBlobHash, repo: 'o/r', branch: 'main', name: 'address-feedback', remove: true,
  });

  assert.equal(removed.committed, true);
  assert.equal(treeBlobs.size, 0);
});

test('automationWritesFor commits before writing ConfigMap and skips commit for localOnly syncs', async() => {
  const events = [];
  const maps = new Map();
  const writes = automationWritesFor({
    k8s: async(p, init) => {
      if (!init) {
        if (!maps.has(p)) {
          throw Object.assign(new Error('404'), { status: 404 });
        }

        return maps.get(p);
      }
      if (init.method === 'POST' || init.method === 'PUT') {
        const body = JSON.parse(init.body);
        const key = init.method === 'POST' ? `${ p }/${ body.metadata.name }` : p;

        events.push(`k8s:${ init.method }:${ body.metadata.name }`);
        maps.set(key, body);

        return body;
      }
      if (init.method === 'DELETE') {
        events.push(`k8s:DELETE:${ p.split('/').pop() }`);
        maps.delete(p);

        return {};
      }
    },
    namespace:    'dev-system',
    failure:      (status, message) => Object.assign(new Error(message), { status }),
    callerName:   () => 'cody',
    forget:       () => events.push('forget'),
    dropRuns:     (n) => events.push(`dropRuns:${ n }`),
    commitSave:   async(name) => {
      events.push(`commitSave:${ name }`);

      return { committed: true, sha: 'abc123' };
    },
    commitRemove: async(name) => {
      events.push(`commitRemove:${ name }`);

      return { committed: true, sha: 'def456' };
    },
  });

  // UI save commits to repo first, then writes ConfigMap.
  const saved = await writes.save('address-feedback', SAMPLE_SCRIPT_DEF, {});

  assert.equal(saved.commit.sha, 'abc123');
  assert.deepEqual(events, ['commitSave:address-feedback', 'k8s:POST:dev-agent-address-feedback', 'forget']);

  // Repo-to-cluster sync uses localOnly: skips commitSave.
  events.length = 0;
  const synced = await writes.save('address-feedback', SAMPLE_SCRIPT_DEF, null, { localOnly: true, who: 'ai-skills' });

  assert.equal(synced.commit, undefined);
  assert.deepEqual(events, ['k8s:PUT:dev-agent-address-feedback', 'forget']);

  // UI delete commits removal first, then deletes ConfigMaps.
  events.length = 0;
  const removed = await writes.remove('address-feedback');

  assert.equal(removed.commit.sha, 'def456');
  assert.equal(events[0], 'commitRemove:address-feedback');
});
