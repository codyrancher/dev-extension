// Which Deployment and pods are a workspace itself (workspace-own.mjs), wherever Workbench picks one: a collaborator's
// commands run in a Deployment of theirs in the same namespace, with the workspace's label on it and on its pod (V96).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { workspaceOwnDeployment, workspaceOwnPods, workspaceOwnRunning } from '../workspace-own.mjs';
import { workspacePausedBy } from '../workspace-paused.mjs';
import { collabExecDeployment } from '../dev-api/collab-exec.mjs';
import { moduleOf } from './module-of.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api/server.mjs'), 'utf8');
const WS = 'dev.rancher.io/workspace';
const ITS = 'dev-lte-a';

/** A pod as its Deployment, or its Job, makes it. */
const podOf = (name, app, { at = 1, node = 'node-1', phase = 'Running', gone = false, namespace = ITS } = {}) => ({
  metadata: {
    name, namespace, creationTimestamp: new Date(at * 60_000).toISOString(), labels: { [WS]: 'lte-a', ...(app ? { app } : {}) }, ...(gone ? { deletionTimestamp: 'x' } : {}),
  },
  spec:   { nodeName: node, containers: [{ name: 'workspace' }] },
  status: { phase, containerStatuses: [{ name: 'workspace', ready: true, restartCount: 0, state: {} }] },
});
const theirs = { ...collabExecDeployment({ workspace: 'lte-a', userId: 'u-b' }), status: { readyReplicas: 1 } };
const theirPod = podOf('lte-a-u-1', theirs.spec.template.metadata.labels.app, { at: 9, node: 'node-9' });
const release = podOf('dev-release-1', 'dev-release', { at: 8, node: 'node-8' });
const build = podOf('share-1', '', { at: 7, node: 'node-7' });
const itsOwn = (replicas) => ({ metadata: { name: ITS, namespace: ITS, labels: { [WS]: 'lte-a', app: ITS } }, spec: { replicas }, status: { readyReplicas: replicas } });
const space = { metadata: { name: ITS, namespace: '', labels: { [WS]: 'lte-a' }, annotations: {}, creationTimestamp: '2026-12-29T00:00:00Z' } };
const both = (list) => [list, [...list].reverse()];

/** `fn` of server.mjs by its head, with its body. */
const fnOf = (head) => server.slice(server.indexOf(head), server.indexOf('\n}\n', server.indexOf(head)) + 2);

test('a workspace\'s own are the ones its App named, whatever else has its label and in whatever order they come', () => {
  const old = podOf('own-1', ITS, { at: 1 });
  const now = podOf('own-2', ITS, { at: 2 });
  // As a change that was taken back leaves it: the newest is the one that goes.
  const back = podOf('own-3', ITS, { at: 3, gone: true });

  assert.equal(theirs.metadata.labels[WS], 'lte-a', 'the label alone would take theirs too');
  for (const pods of both([old, theirPod, back, now, release, build, podOf('x', ITS, { namespace: 'dev-lte-b' }), podOf('y', 'dev-lte-b', { namespace: 'dev-lte-b' })])) {
    assert.deepEqual(workspaceOwnPods('lte-a', pods).map((p) => p.metadata.name), ['own-2', 'own-1', 'own-3']);
    assert.equal(workspaceOwnRunning('lte-a', pods), now);
  }
  for (const pods of both([podOf('going', ITS, { gone: true }), podOf('coming', ITS, { phase: 'Pending' })])) {
    assert.deepEqual(workspaceOwnPods('lte-a', pods).map((p) => p.metadata.name), ['coming', 'going'], 'made in the same second');
    assert.equal(workspaceOwnRunning('lte-a', pods), null);
  }
  for (const list of both([theirs, itsOwn(0), { metadata: { name: ITS, namespace: 'elsewhere' } }])) {
    assert.deepEqual(workspaceOwnDeployment('lte-a', list), itsOwn(0));
  }
  assert.equal(workspaceOwnDeployment('lte-a', [theirs]), null);
  assert.deepEqual([workspaceOwnDeployment('lte-a', null), workspaceOwnPods('lte-a', undefined), workspaceOwnRunning('lte-a', undefined)], [null, [], null]);
});

/** dev-api's registrar over one namespace's Deployments and pods: the workspace's row. */
async function row(deployments, pods) {
  let rows;
  const scope = {
    workspaceOwnDeployment,
    workspaceOwnPods,
    workspacePausedBy,
    kubeList:               (kind) => ({ items: { wsDeployments: deployments, wsPods: pods, wsNamespaces: [space] }[kind] }),
    repairTerminals:        async() => {},
    fitPodSecurity:         async() => {},
    downstreamState:        async() => ({}),
    workspaceDirs:          () => ['lte-a'],
    wsDeletingNames:        () => new Set(),
    wsSetup:                { records: new Map() },
    identityRow:            () => ({}),
    identityOf:             () => ({}),
    treeRepo:               () => '',
    keepRegistrar:          async(list) => {
      rows = list;
    },
    LABEL_WORKSPACE: WS, LABEL_CLUSTER: 'cluster', LABEL_APP: 'app', LABEL_ROLE: 'role', PREVIEW_APP: 'preview', PORT_ANNOTATION: 'port', SCHEME_ANNOTATION: 'scheme',
    TITLE_ANNOTATION: 'title', PREVIEW_ANNOTATION: 'preview', DEFAULT_WORKSPACE_PORT: 8005, DEFAULT_WORKSPACE_SCHEME: 'http', FAILED_REASONS: [],
  };
  const fns = ['function podDetail(', 'function replicaFailure(', 'function stateOf(', 'function workspaceFromLocal(', 'async function reconcileRegistrar('].map(fnOf).join('\n');

  await new Function(...Object.keys(scope), `${ fns }\nreturn reconcileRegistrar;`)(...Object.values(scope))({ items: [{ metadata: { name: 'lte-a', labels: { [WS]: 'lte-a' } }, spec: {} }] });

  return { state: rows[0].state, replicas: rows[0].replicas, ready: rows[0].ready, detail: rows[0].detail };
}

test('dev-api\'s list says of a paused workspace that it is paused, while a collaborator\'s pod runs in it', async() => {
  const waiting = podOf('own', ITS, { phase: 'Pending' });

  for (const deployments of both([itsOwn(0), theirs])) {
    assert.deepEqual(await row(deployments, [theirPod]), {
      state: 'stopped', replicas: 0, ready: 0, detail: '',
    });
  }
  for (const pods of both([waiting, theirPod, release])) {
    assert.deepEqual(await row([{ ...itsOwn(1), status: {} }, theirs], pods), {
      state: 'starting', replicas: 1, ready: 0, detail: 'Waiting to be scheduled',
    }, 'and of one that starts, what its own pod waits for');
  }
  assert.equal((await row([itsOwn(1), theirs], [theirPod])).state, 'running');
});

/** dev-api's own picks of a pod, over what `pods` answers: `ready` is wsPodReady as one look, `image` a Job's node for the pre-pull. */
function picks(pods) {
  const asked = [];
  const scope = {
    workspaceOwnPods,
    workspaceOwnRunning,
    k8s: async(at) => {
      asked.push(at);
      if (at === `/api/v1/namespaces/${ ITS }/pods`) {
        return pods();
      }

      return at.includes('/nodes/') ? { status: { images: [{ names: ['image:1'] }] } } : itsOwn(1);
    },
    WS_POD_WAIT_MS: 0,
  };
  const fns = [fnOf('async function wsPodReady('), fnOf('async function treeLinksImageReady(')].join('\n');

  return { asked, ...new Function(...Object.keys(scope), `${ fns }\nreturn { ready: (name) => wsPodReady(name, () => {}, 0), image: treeLinksImageReady };`)(...Object.values(scope)) };
}

test('the setup, which is handed the owner\'s token, runs in the workspace\'s own pod or in none', async() => {
  const own = podOf('own', ITS);

  for (const pods of both([theirPod, own, release, build])) {
    assert.equal((await picks(async() => ({ items: pods })).ready('lte-a')).pod, 'own');
  }
  // While the owner's starts, or is gone, or cannot be told from the others.
  for (const pods of [[theirPod], [theirPod, podOf('own', ITS, { phase: 'Pending' })], [theirPod, podOf('own', ITS, { gone: true })], [podOf('own', '')], []]) {
    await assert.rejects(picks(async() => ({ items: pods })).ready('lte-a'), /Its pod did not start/);
  }
  await assert.rejects(picks(() => Promise.reject(new Error('timed out'))).ready('lte-a'), /Its pod did not start/);
});

test('an image is pulled onto the node the workspace\'s own pod is on', async() => {
  for (const pods of both([theirPod, podOf('own', ITS, { node: 'node-2' }), release])) {
    const c = picks(async() => ({ items: pods }));

    assert.equal(await c.image('lte-a', 'image:1'), true);
    assert.deepEqual(c.asked.filter((at) => at.includes('/nodes/')), ['/api/v1/nodes/node-2']);
  }
});

/** The page's readers of one workspace over what Rancher answers for its namespace. */
function page(deployments, pods, refused = 0) {
  const answer = (url) => (refused ? Promise.reject(Object.assign(new Error('no'), { status: refused })) : { data: /deployments/.test(url) ? deployments : /pods/.test(url) ? pods : [space] });

  return moduleOf('api-workspaces.ts', {
    devFetch:    async(url) => (/\/v1\/namespaces\/dev-lte-a$/.test(url) ? space : /appinstance/.test(url) ? null : /\/events/.test(url) ? { items: [] } : answer(url)),
    activeBase:  () => '/k8s/clusters/local',
    clusterBase: () => '/k8s/clusters/local',
    activeCluster:   () => 'local',
    adminAnswer:     async() => true,
    runningPods:     { lookup: async(key, namespace, find) => find() },
    reactive:        (o) => o,
    workspaceOwnDeployment,
    workspaceOwnPods,
    workspaceOwnRunning,
    workspacePausedBy,
    identityOf:      () => ({}),
    identityRow:     () => ({}),
    LABEL_WORKSPACE: WS,
    LABEL_CLUSTER: 'cluster', LABEL_APP: 'app', LABEL_ROLE: 'role', APP_INSTANCE: 'appinstance', DEFAULT_CLUSTER: 'local', WORKSPACE_CONTAINER: 'workspace',
    DEV_API: '', DEV_SYSTEM_NAMESPACE: 'dev-system', DEFAULT_WORKSPACE_PORT: 8005, DEFAULT_WORKSPACE_SCHEME: 'http',
  }, ['listWorkspaces', 'getWorkspace', 'workspacePod', 'workspaceStartPieces']);
}

test('the page reads a workspace the same way: its row, its own page, the pod a terminal opens in and the pod of its start', async() => {
  for (const deployments of both([itsOwn(0), theirs])) {
    const paused = page(deployments, [theirPod]);

    assert.deepEqual((await paused.listWorkspaces()).map(({ state, replicas }) => [state, replicas]), [['stopped', 0]]);
    assert.equal((await paused.getWorkspace('lte-a')).state, 'stopped');
    assert.equal(await paused.workspacePod('lte-a'), null);
    assert.equal((await paused.workspaceStartPieces('lte-a')).pod, null);
  }
  for (const pods of both([podOf('own', ITS), theirPod, release])) {
    const up = page([itsOwn(1), theirs], pods);

    assert.equal(await up.workspacePod('lte-a'), 'own');
    assert.equal((await up.workspaceStartPieces('lte-a')).pod.metadata.name, 'own');
  }
  // Nobody may read them, or nobody answered: only the first is said.
  await assert.rejects(page([], [], 403).workspacePod('lte-a'), { status: 403 });
  assert.equal(await page([], [], 500).workspacePod('lte-a'), null);
  const waits = page([{ ...itsOwn(1), status: {} }], [theirPod, podOf('own', ITS, { phase: 'Pending' })]);

  assert.deepEqual((await waits.listWorkspaces())[0].detail, 'Waiting to be scheduled');
  assert.deepEqual((await waits.getWorkspace('lte-a')).detail, 'Waiting to be scheduled');
});

/** Every place that lists pods or Deployments a workspace's may be among: [file, the function it is in, its text]. */
function listings() {
  const out = [];
  const files = (dir) => fs.readdirSync(path.join(PKG, dir), { withFileTypes: true }).flatMap((e) => {
    const at = path.join(dir, e.name);

    return e.isDirectory() ? (/^(?:node_modules|tests|e2e|dist)$/.test(e.name) ? [] : files(at)) : (/\.(?:mjs|js|ts|vue|sh)$/.test(e.name) && !/generated/.test(e.name) ? [at] : []);
  });
  const LISTS = [
    // By the workspace's label, from Kubernetes, through the informer, or with kubectl.
    /\/(?:pods|deployments)\?labelSelector=.*(?:LABEL_WORKSPACE|dev\.rancher\.io\/workspace)|(?:LABEL_WORKSPACE|dev\.rancher\.io\/workspace).*\/(?:pods|deployments)\?labelSelector=/,
    /(?:kubeList|kube\.list)\('ws(?:Pods|Deployments)'\)/,
    /get\s+(?:pods?|deploy\S*)\b.*dev\.rancher\.io\/workspace/,
    // All of a namespace's, or of a filter's, to pick from here: not one of the namespaces Workbench itself runs in.
    /(?:k8s|devFetch)\(`[^`]*\/v1\/(?:pods|apps\.deployments)(?:\?|\/\$\{ (?![A-Z_]+ \}))[^`/]*`/,
    /(?:k8s|devFetch)\(`[^`]*\/namespaces\/(?:dev-)?\$\{ (?![A-Z_]+ \})[^}]*\}\/(?:pods|deployments)`(?!, \{ method: 'POST')/,
  ];

  for (const file of files('.')) {
    const lines = fs.readFileSync(path.join(PKG, file), 'utf8').split('\n');

    lines.forEach((line, i) => {
      if (!LISTS.some((one) => one.test(line))) {
        return;
      }
      let from = i;

      while (from > 0 && !/^ {0,2}(?:export )?(?:async )?function |^(?:export )?const \w+ = /.test(lines[from])) {
        from -= 1;
      }
      const to = lines.findIndex((l, n) => n > i && l === `${ /^ */.exec(lines[from])[0] }}`);

      out.push([file, /(?:function|const) (\w+)/.exec(lines[from])?.[1] || '', lines.slice(from, to < 0 ? lines.length : to).join('\n')]);
    });
  }

  return out;
}

/** The ones that pick no workspace's own, and why. A place that does goes through workspace-own.mjs. */
const ELSE = {
  'agent-now.ts resolveAgentPodName':    'an agent\'s namespace, by its own label',
  'api-workspaces.ts podIn':             'the one its caller picks with workspace-own.mjs, for the owner or for a collaborator',
  'dev-api/capacity.mjs containersOn':   'every workspace\'s and tool\'s, by the name its Deployment gives a pod',
  'dev-api/server.mjs callerClass':      'the pod that has one address',
  'dev-api/server.mjs podTool':          'a tool\'s namespace',
  'dev-api/server.mjs toolLogTail':      'a tool\'s namespace',
  'dev-api/server.mjs wsTeardown':       'waits until every pod of a deleted workspace is gone, its collaborators\' too',
  'previews.ts previewState':            'a share\'s namespace',
  'previews.ts rebuildPreview':          'a share\'s namespace',
};

test('no place picks a workspace\'s Deployment or pod by the label alone', () => {
  const found = listings();
  const left = [...new Set(found.filter(([, , text]) => !/\bworkspaceOwn(?:Deployment|Pods|Running)\(/.test(text)).map(([file, name]) => `${ file } ${ name }`))].sort();

  assert.deepEqual([...new Set(found.filter(([, , text]) => /\bworkspaceOwn/.test(text)).map(([file, name]) => `${ file } ${ name }`))].sort(), [
    'api-workspaces.ts getWorkspace', 'api-workspaces.ts listWorkspaces', 'api-workspaces.ts workspaceStartPieces',
    'dev-api/server.mjs reconcileRegistrar', 'dev-api/server.mjs treeLinksImageReady', 'dev-api/server.mjs wsPodReady', 'dev-api/server.mjs wsStartRead',
  ]);
  assert.deepEqual(left, Object.keys(ELSE).sort());
});
