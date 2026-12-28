// The workspace statuses' pass (dev-api's workspaceStatusTick) against what moves, and what fails, while it runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { identityOf, identityRow } from '../workspace-identity.mjs';
import { isFixWorkspace } from '../stage-derive.mjs';

const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../dev-api/server.mjs'), 'utf8');
const from = (head, end = '\n}\n') => {
  const at = server.indexOf(head);

  assert.ok(at > 0, head);

  return server.slice(at, server.indexOf(end, at) + end.length);
};

/** The pass over one review workspace, whose pull request `read` answers; `doc` is the conversations' read. */
function statuses({ read, doc = async() => ({ items: {} }) }) {
  const seen = { stages: [], done: [], reads: 0 };
  const wsStatus = { inputs: {}, statuses: {}, stored: {} };
  const given = {
    wsStatus,
    auto:                 { holder: true },
    singleFlight:         (fn) => fn,
    workspacesForStatus:  async() => ({ list: [{ name: 'lte-pr-7', repo: 'o/r', role: '', gen: 'g', owner: '' }], others: new Set(), failed: false }),
    conversationDoc:      doc,
    workspaceAgents:      () => ({ 'lte-pr-7': 'working' }),
    statusPassDone:       (error) => seen.done.push(error),
    readStagesMap:        async() => '{}',
    watchedGithubItems:   () => new Set(['o/r#7']),
    branchState:          () => ({}),
    WORKSPACES_ROOT:      '/none',
    fs,
    path,
    identityOf,
    identityRow,
    isFixWorkspace,
    BUG_READ_EVERY_MS:       300_000,
    STATUS_GITHUB_EVERY_MS:  900_000,
    STATUS_READS_PER_TICK:   8,
    STATUS_RETRY_MS:         120_000,
    GITHUB_WAIT_RETRY_MS:    10_000,
    personAs:             (owner, fn) => fn(),
    stageInputs:          (d) => d,
    prDetail:             async() => {
      seen.reads++;

      return read(seen.reads);
    },
    extServices:           { waiting: () => false },
    refreshLocalInputs:    async() => {},
    deriveWorkspaceStatus: (w, i, agent) => {
      seen.stages.push([i.detail?.state, agent]);

      return { status: { stage: i.detail?.state }, write: null };
    },
    stampVersion:       (held, next) => next,
    writeDerivedStages: async() => {},
    autoWriteJson() {},
    statusPath:         () => '',
    statusInputsPath:   () => '',
  };
  const code = `${ from('function workspaceMoved(') }\n${ from('async function agentsByWorkspace(') }\n${ from('async function readWorkspaceGithub(') }\n${ from('const workspaceStatusTick = ', '\n});\n') }`;

  return { ...new Function(...Object.keys(given), `${ code }\nreturn { tick: workspaceStatusTick, moved: workspaceMoved };`)(...Object.values(given)), seen, wsStatus };
}

test('a pull request that moves while it is being read is read again by the next pass', async() => {
  const s = statuses({
    read: async(n) => {
      if (n === 1) {
        // Merged just after GitHub answered this read: the store says so before the answer is here.
        s.moved('lte-pr-7');
      }

      return { state: n === 1 ? 'open' : 'merged' };
    },
  });

  await s.tick();
  await s.tick();
  assert.deepEqual(s.seen.stages.map(([stage]) => stage), ['open', 'merged']);
  await s.tick();
  assert.equal(s.seen.reads, 2, 'and once is enough');
});

test('a read that fails is asked again once its wait is over', async() => {
  const s = statuses({
    read: async(n) => {
      if (n === 1) {
        throw new Error('GitHub 502');
      }

      return { state: 'open' };
    },
  });

  await s.tick();
  await s.tick();
  assert.equal(s.seen.reads, 1, 'not before');
  s.wsStatus.inputs['lte-pr-7'].retryAt = 0;
  await s.tick();
  assert.deepEqual([s.seen.reads, s.wsStatus.inputs['lte-pr-7'].error], [2, '']);
});

test('conversations that cannot be read are no pass, not a pass with every agent gone', async() => {
  const s = statuses({
    read: async() => ({ state: 'open' }),
    doc:  async() => {
      throw new Error('503');
    },
  });

  await s.tick();
  assert.deepEqual(s.seen, { stages: [], done: ['the conversations could not be read'], reads: 0 });
});
