// The workspace page's reads (pages/WorkspaceDetail.vue): one that ends late never undoes a later one, and one that ends
// after the page was left never points the session's requests at that workspace's cluster.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '../pages/WorkspaceDetail.vue'), 'utf8');
const tick = () => new Promise((resolve) => setImmediate(resolve));

function method(head) {
  const at = source.indexOf(`\n    ${ head } {\n`);

  assert.ok(at >= 0, head);

  return source.slice(at + 1, source.indexOf('\n    },\n', at) + 7);
}

/** The page, its reads of the workspace answered by hand. */
function page() {
  const asked = [];
  const pointed = [];
  const methods = new Function('adminAnswer', 'getWorkspace', 'workspaceInstance', 'setCluster', 'workspacePod', 'workspaceLogTail', 'missingCluster', 'noteRole', 'LABEL_CLUSTER', 'LABEL_ROLE', 'LABEL_OWNER', `return {\n${ method('async resolveCluster()') }${ method('pointAt(cluster)') }${ method('refresh()') }${ method('async readPage()') }${ method('async podNow()') }};`)(
    async() => true, () => new Promise((resolve) => asked.push(resolve)), async() => ({ metadata: { labels: { cluster: 'c-far' } } }), (id) => pointed.push(id), async() => 'pod', async() => '', async() => false, () => {}, 'cluster', 'role', 'owner',
  );

  return {
    ...methods, asked, pointed, wsName: 'w', $store: {}, workspace: { cluster: 'c-far' }, notYours: false, sharedMeta: null, pollWhileStarting() {}, readStart: async() => {}, gone: false,
  };
}
const ws = (state) => ({ name: 'w', state, replicas: state === 'stopped' ? 0 : 1, ready: 1, cluster: 'c-far' });

test('a read that ends after a later one does not put the workspace back to how it was', async() => {
  const view = page();

  view.startPreview = true;
  view.refresh();
  await tick();
  view.refresh();
  await tick();
  view.asked[1](ws('stopped'));
  await tick();
  view.asked[0](ws('running'));
  await tick();
  assert.equal(view.workspace.state, 'stopped');
});

test('leaving the page while it reads leaves the session\'s requests where they were', async() => {
  const view = page();

  view.refresh();
  await tick();
  view.gone = true;
  view.asked[0](ws('running'));
  await tick();
  assert.deepEqual(view.pointed, []);

  const first = page();

  first.workspace = null;
  first.refresh();
  first.gone = true;
  await tick();
  assert.deepEqual(first.pointed, [], 'nor by the lookup of its cluster, the first read of a visit');

  const open = page();

  open.workspace = null;
  open.refresh();
  await tick();
  assert.deepEqual([open.pointed, open.pointedAtCluster], [['c-far'], 'c-far'], 'and on a page still open it is, and recorded to be put back');
});

test('the list\'s first push replaces the page\'s own first read: the page waits for the one that answers', async() => {
  const view = page();
  const { fetch } = new Function('readMe', `return {\n${ source.slice(source.indexOf('  async fetch() {'), source.indexOf('\n  },\n', source.indexOf('  async fetch() {')) + 5) }};`)(async() => null);
  let done = false;

  view.workspace = null;
  view.startPreview = true;
  const fetched = fetch.call(view).then(() => { done = true; });

  await tick();
  view.refresh();
  await tick();
  assert.equal(view.asked.length, 2);
  view.asked[0](ws('running'));
  await tick();
  assert.deepEqual([done, view.workspace], [false, null], 'the replaced read says nothing, and the page still loads');
  view.asked[1](ws('running'));
  await fetched;
  assert.equal(view.workspace.state, 'running');
});
