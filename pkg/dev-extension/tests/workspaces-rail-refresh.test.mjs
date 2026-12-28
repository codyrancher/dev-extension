// The rail's reads after an action, run as it runs them: what an action said stays on the page through the reads that
// follow it, a read asked for while another runs is made after it, a section an action took away goes from the column,
// and a slow older push never draws over a newer one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const rail = fs.readFileSync(path.join(here, '../components/WorkspaceRail.vue'), 'utf8');

/** One of the rail's methods, as written. */
function method(name) {
  const at = rail.search(new RegExp(`\\n    (async )?${ name }\\([^\\n]*\\) \\{\\n`));

  assert.ok(at >= 0, name);

  return rail.slice(at + 1, rail.indexOf('\n    },\n', at) + 7);
}

/** The rail with these of its methods, over stubs of what they call and the fields they use. */
function railWith(names, deps, fields) {
  const made = new Function(...Object.keys(deps), `return {\n${ names.map(method).join('\n') }\n};`)(...Object.values(deps));

  return Object.assign(made, { workspace: { name: 'lte-pr-4001' }, errorTone: 'error', error: '', statusReading: null, statusNext: null, loadConversations() {} }, fields);
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
/** Reads answered by hand, in whatever order a test wants. */
function answers() {
  const asked = [];

  return { asked, read: (...args) => new Promise((resolve, reject) => asked.push({ args, resolve, reject })) };
}
const visited = { pageVisit: () => ({ visited: () => true }), statusNote: () => ({ error: '' }) };

test('what an action said is still there after the reads that follow it', async() => {
  const page = railWith(['refreshStatus', 'readStatus', 'noteError'], { ...visited, readStatusNow: async() => {} }, { viewsOnly: () => false });

  page.noteError('Not marked skipped: 502');
  await page.refreshStatus(true);
  assert.equal(page.error, 'Not marked skipped: 502');

  page.noteError(new Error('no endpoints available for service "dev-api"'));
  assert.equal(page.errorTone, 'warning');
  await page.refreshStatus(true);
  assert.equal(page.error, '', 'the API answered again, so the note about its restart goes');
});

test('the note about the API restarting stays while it still does not answer', async() => {
  const page = railWith(['refreshStatus', 'readStatus', 'noteError'], { ...visited, statusNote: () => ({ error: 'dev-api is not answering' }), readStatusNow: async() => {} }, { viewsOnly: () => false });

  page.noteError(new Error('no endpoints available for service "dev-api"'));
  await page.refreshStatus(true);
  assert.match(page.error, /restarting/);
});

test('a read of GitHub asked for while another read runs is made after it, once, and its callers wait for it', async() => {
  const { asked, read } = answers();
  const page = railWith(['refreshStatus', 'readStatus'], { ...visited, readStatusNow: read }, { viewsOnly: () => false });

  page.refreshStatus(false);
  let settled = 0;
  const both = [page.refreshStatus(true), page.refreshStatus(true)].map((p) => p.then(() => {
    settled += 1;
  }));

  assert.equal(asked.length, 1, 'one read at a time');
  asked[0].resolve();
  await tick();
  assert.deepEqual(asked.map((a) => a.args[1]), [false, true], 'GitHub is asked, once for both');
  assert.equal(settled, 0, 'and neither caller goes on before it has answered');
  asked[1].resolve();
  await Promise.all(both);
  assert.equal(asked.length, 2);

  // A tick that finds a read running adds none of its own.
  page.refreshStatus(true);
  page.refreshStatus(false);
  asked[2].resolve();
  await tick();
  assert.equal(asked.length, 3);
});

/** The rail's column over one composed answer. */
function column(sections, failed = {}) {
  return railWith(['refreshEvidence', 'bugChanged'], {
    ...visited, markSeen() {}, gatherEvidence: async(name, status, stage, onUpdate, out) => {
      out.failed = failed;

      return sections;
    },
  }, {
    status: { stage: 'triage' }, shown: 'triage', steps: [], readSeq: 0, evidenceStage: 'triage', evidenceRetry: 5, evidence: [{ id: 'bug-proposal' }, { id: 'bug-report' }], refreshStatus: async() => {}, prPending: null, viewsOnly: () => false,
  });
}

test('a proposal applied to the ticket goes from the column, though the stage is the same', async() => {
  const page = column([{ id: 'bug-report' }]);

  await page.refreshEvidence();
  assert.deepEqual(page.evidence.map((s) => s.id), ['bug-proposal', 'bug-report'], 'a plain refresh never shows less');
  await page.bugChanged();
  assert.deepEqual(page.evidence.map((s) => s.id), ['bug-report']);
});

test('a read that failed is never taken as the section being gone', async() => {
  const page = column([{ id: 'bug-report' }], { proposal: true });

  await page.bugChanged();
  assert.deepEqual(page.evidence.map((s) => s.id), ['bug-proposal', 'bug-report']);
});

test('the read of a bug\'s proposal says when it failed', () => {
  const source = fs.readFileSync(path.join(here, '../workspace-rail.ts'), 'utf8');

  assert.match(source, /tried\('proposal', status\.bug \? jiraProposal\(status\.bug\) : Promise\.resolve\(null\)\)\.then\(\(r\) => \{\n\s+have\.proposal = r\.v;\n\s+have\.failed = \{ \.\.\.have\.failed, proposal: !r\.ok \};/);
});

test('of two pushes of the pull request, the newer is what the column shows', async() => {
  const { asked, read } = answers();
  const page = railWith(['prPushed'], { recomposeEvidence: read }, { reading: false, shown: 'review', evidenceStage: 'review', evidence: [], pushSeq: 0 });

  page.prPushed({ head: 'old' });
  page.prPushed({ head: 'new' });
  asked[1].resolve(['new']);
  await tick();
  asked[0].resolve(['old']);
  await tick();
  assert.deepEqual(page.evidence, ['new']);
});

test('another workspace\'s conversation starting does not read this one\'s list again', async() => {
  const conversationsHeard = { answer: { conversations: [{ id: 'a', workspace: 'lte-pr-4001', alive: true }] } };
  let lists = 0;
  const page = railWith(['refreshLive'], { workspaceAgentStates: async() => ({}), conversationsHeard }, {
    live: {}, resting: {}, liveShown: '', conversations: [], loadConversations: async() => {
      lists += 1;
    },
  });

  await page.refreshLive();
  assert.deepEqual([Object.keys(page.live), lists], [['a'], 1]);
  conversationsHeard.answer = { conversations: [...conversationsHeard.answer.conversations, { id: 'b', workspace: 'lte-pr-4002', alive: true }, { id: 'c', workspace: 'lte-pr-4002', resting: true }] };
  await page.refreshLive();
  assert.deepEqual([Object.keys(page.live), Object.keys(page.resting), lists], [['a'], [], 1]);
});

test('a rename that failed says so, and the tab keeps its name', async() => {
  const page = railWith(['renameLive', 'noteError'], {
    renameConversation: async() => {
      throw new Error('502');
    },
  }, { conversations: [{ id: 'a', title: 'Before' }], refreshLive: async() => {} });

  await page.renameLive({ id: 'a' }, 'After');
  assert.equal(page.error, 'Not renamed: 502');
  assert.equal(page.conversations[0].title, 'Before');
});

test('a commit whose files could not be read is asked for again when it is opened again', async() => {
  const answered = [Promise.reject(new Error('502')), Promise.resolve([{ path: 'a.ts' }])];
  const page = railWith(['toggleCommit'], { commitFiles: () => answered.shift() }, { openCommits: {}, commitFiles: {} });
  const open = () => page.toggleCommit({ sha: 'c1' }, { pr: 1 });

  await open();
  assert.deepEqual(page.commitFiles.c1, []);
  await open();
  await open();
  assert.deepEqual(page.commitFiles.c1, [{ path: 'a.ts' }]);
  await open();
  await open();
  assert.equal(answered.length, 0, 'and one that was read is not asked for again');
});
