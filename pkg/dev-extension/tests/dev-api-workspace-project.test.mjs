// A workspace's namespace, and its tools', are in its owner's Rancher project (V74): what an ordinary person may do in
// their own workspace as themselves (pause it, open a shell in it, open its pages) and what somebody they share with may,
// Rancher gives in the namespaces of that project alone. Only where that is needed, and never against somebody's choice.
//
// project-members.mjs's projectMembersPlace and access-people.mjs's accessPeopleProjectMade as they are, and server.mjs's
// part that calls them sliced out, over an apiserver that refuses a project as Rancher does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { accessPeopleProjectMade } from '../dev-api/access-people.mjs';
import { singleFlight } from '../dev-api/housekeeping.mjs';
import { projectMembersLoadAll, projectMembersPlace } from '../dev-api/project-members.mjs';
import { treeVolumesNamespacePatch } from '../dev-api/tree-volumes.mjs';

const SERVER = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dev-api', 'server.mjs'), 'utf8');
const PROJECT = 'field.cattle.io/projectId';
const NAMESPACES = '/api/v1/namespaces';
const RANCHER = '/apis/management.cattle.io/v3';
const PROJECTS = `${ RANCHER }/namespaces/local/projects`;
const INSTANCES = '/fake/instances';

const fail = (status, message) => Object.assign(new Error(message), { status });
const owned = (name, owner, more = {}) => ({
  metadata: { name, labels: { 'dev.rancher.io/workspace': name, 'dev.rancher.io/owner': owner }, ...more }, spec: { app: 'lte-workspace', namespace: `dev-${ name }` },
});
const placedIn = (project) => (project ? { labels: { [PROJECT]: project.split(':').pop() }, annotations: { [PROJECT]: project } } : { labels: {}, annotations: {} });
const spaceOf = (name, project = '', more = {}) => {
  const { labels, annotations } = placedIn(project);

  return { metadata: { name: `dev-${ name }`, labels: { 'dev.rancher.io/workspace': name, ...labels }, annotations, ...more } };
};
const toolOf = (name, kind) => ({ metadata: { name: `dev-${ name }-${ kind }`, labels: { 'dev.rancher.io/tool': kind, 'dev.rancher.io/tool-of': name } } });
const person = (userId, more = {}) => ({ userId, owner: `local---${ userId }`, state: 'active', projectId: '', ...more });

/** A cluster with a Workbench project for each of `having`, one by hand for each of `chosen`, and what else is given. */
function cluster({
  having = [], chosen = [], spaces = [], instances = [], records = [], admins = [],
}) {
  const it = {
    instances, records, admins: new Set(admins), projects: [], bindings: [], cms: new Map(), spaces: new Map(spaces.map((ns) => [ns.metadata.name, ns])),
    refuse: () => false, isAdmin: async(uid) => it.admins.has(uid),
    // What was said and what was written, in one order.
    log: [],
  };
  const addProject = (name, labels) => {
    const project = { metadata: { name, labels }, spec: {}, status: { backingNamespace: `local-${ name }` } };

    it.projects.push(project);

    return project;
  };
  const ours = (user) => ({ 'dev.rancher.io/kind': 'person-project', 'dev.rancher.io/user': user });

  having.forEach((user) => addProject(`p-${ user }`, ours(user)));
  chosen.forEach((name) => addProject(name, {}));
  for (const r of records) {
    it.cms.set(`${ NAMESPACES }/dev-u-${ r.userId }/configmaps/person`, { data: { 'person.json': JSON.stringify(r) } });
  }
  /** `owner` shares with `who`, a user or anything else Rancher binds, as `role`. */
  it.share = (owner, who = { userName: 'u-friend' }, role = 'workbench-viewer') => it.bindings.push({
    metadata: { name: `b-${ it.bindings.length }`, namespace: `local-p-${ owner }` }, projectName: `local:p-${ owner }`, roleTemplateName: role, ...who,
  });
  it.k8s = async(at, { method = 'GET', body = '' } = {}) => {
    const asked = body ? JSON.parse(body) : null;

    if (at.startsWith(INSTANCES)) {
      return { items: it.instances };
    }
    if (at.startsWith(RANCHER) && at.includes('/projects')) {
      if (method === 'POST') {
        const user = asked.metadata.labels['dev.rancher.io/user'];

        if (it.refuse(`project of ${ user }`)) {
          throw fail(403, 'no more projects');
        }
        // Rancher names it, so two made for one person are two.
        const made = it.projects.filter((p) => p.metadata.labels['dev.rancher.io/user'] === user).length;

        it.log.push(['project', user]);

        return addProject(`p-${ user }${ made ? `-${ made }` : '' }`, ours(user));
      }
      const one = /projects\/([^?]+)$/.exec(at)?.[1];
      const selector = decodeURIComponent(at.split('labelSelector=')[1] || '').split(',').filter(Boolean).map((s) => s.split('='));

      return one ? it.projects.find((p) => p.metadata.name === one) || Promise.reject(fail(404, 'none')) : { items: it.projects.filter((p) => selector.every(([k, v]) => p.metadata.labels[k] === v)) };
    }
    if (at.startsWith(RANCHER) && at.includes('/projectroletemplatebindings')) {
      const ns = /namespaces\/([^/]+)/.exec(at)?.[1];

      return method === 'GET' ? { items: it.bindings.filter((b) => !ns || b.metadata.namespace === ns) } : (it.bindings.push(asked), asked);
    }
    if (it.cms.has(at)) {
      return method === 'PUT' ? (it.cms.set(at, asked), asked) : it.cms.get(at);
    }
    const ns = new RegExp(`^${ NAMESPACES }/([^/]+)$`).exec(at)?.[1];

    if (ns) {
      const had = it.spaces.get(ns) || (/^dev-u-[^-]+-[^-]+$/.test(ns) ? null : Promise.reject(fail(404, 'none')));

      if (method !== 'PATCH') {
        return had;
      }
      const { annotations = {}, labels = {} } = asked.metadata;
      const project = annotations[PROJECT];

      // Rancher's webhook reads the id as `<cluster>:<project>` and refuses any other, the whole patch with it.
      if (project !== undefined && ((project !== null && !/^local:p-/.test(project)) || it.refuse(ns))) {
        throw fail(403, 'admission webhook denied the request');
      }
      const merged = (a = {}, b) => Object.fromEntries(Object.entries({ ...a, ...b }).filter(([, v]) => v !== null));
      const next = { metadata: { ...had.metadata, labels: merged(had.metadata.labels, labels), annotations: merged(had.metadata.annotations, annotations) } };

      it.spaces.set(ns, next);
      if (project !== undefined) {
        it.log.push(['write', ns, project]);
      }

      return next;
    }

    return method === 'GET' ? { items: [] } : {};
  };
  it.projectOf = (name) => it.spaces.get(name).metadata.annotations?.[PROJECT] || '';
  /** What was written since the last time this was asked, and what was said. */
  it.took = () => {
    const log = it.log.splice(0);

    return { writes: log.filter(([k]) => k === 'write').map(([, ...w]) => w), said: log.filter(([k]) => k === 'said').map(([, line]) => line), log };
  };

  return Object.assign(it, parts(it));
}

const NAMES = ['projectMembersState', 'projectMembersPlaceNew', 'projectMembersProjectMade', 'projectMembersSyncFresh', 'projectMembersSyncRun'];

/** server.mjs's part that keeps the namespaces placed, from its state to the minute's sync, over `c`. */
function parts(c) {
  const start = SERVER.indexOf('const projectMembersState = {');
  const source = SERVER.slice(start, SERVER.indexOf('\n});\n', SERVER.indexOf('const projectMembersSyncRun = ')) + 4);
  const free = {
    singleFlight,
    fs,
    path,
    k8s:                           (...a) => c.k8s(...a),
    people:                        { people: async() => c.records },
    INSTANCES,
    LABEL_WORKSPACE:               'dev.rancher.io/workspace',
    installationNamed:             async(name) => c.instances.find((i) => i.metadata.name === name) || null,
    meUsers:                       { get: async() => [] },
    meNameOf:                      async(uid) => uid,
    userIsAdmin:                   (uid) => c.isAdmin(uid),
    accessPeopleOwnerDisplayNames: () => new Map(),
    projectMembersLoadAll,
    projectMembersPlace,
    accessPeopleProjectMade,
    projectMembersSync:            async() => ({ revocations: [] }),
    kubeList:                      () => ({ items: [...c.spaces.values()].filter((ns) => ns.metadata.labels?.['dev.rancher.io/workspace']) }),
    toolNamespacesNow:             async() => [...c.spaces.values()].filter((ns) => ns.metadata.labels?.['dev.rancher.io/tool']),
    hubPublish:                    () => {},
    console:                       { log: (line) => (/ to move: | is (?:in|left) | could not be /.test(line) ? c.log.push(['said', line.replace('[dev-api] project-members: ', '')]) : null), error: () => {} },
  };

  return new Function(...Object.keys(free), `${ source }\nreturn { ${ NAMES.join(', ') } };`)(...Object.values(free)); // eslint-disable-line no-new-func
}

/** server.mjs's function `name`, with `free` in scope. */
function sliced(name, free) {
  const start = SERVER.indexOf(`async function ${ name }(`);

  return new Function(...Object.keys(free), `${ SERVER.slice(start, SERVER.indexOf('\n}\n', start) + 2) }\nreturn ${ name };`)(...Object.values(free)); // eslint-disable-line no-new-func
}

const A = 'local---u-a';
const B = 'local---u-b';

test('the update alone puts an ordinary person\'s workspaces and their tools into their project, says how many first, and writes nothing twice', async() => {
  const c = cluster({
    having:    ['u-a', 'u-b'],
    records:   [person('u-a'), person('u-b')],
    instances: [owned('lte-one', A), owned('lte-two', B), owned('lte-right', A), owned('lte-gone', A), owned('lte-earlier', A)],
    spaces:    [
      spaceOf('lte-one'), toolOf('lte-one', 'dev-server'), toolOf('lte-one', 'rancher'), spaceOf('lte-two'), spaceOf('lte-right', 'local:p-u-a'),
      // One in a project that was deleted since, and one in Workbench's own of somebody else.
      spaceOf('lte-gone', 'local:p-deleted'), spaceOf('lte-earlier', 'local:p-u-b'),
    ],
  });

  await c.projectMembersSyncRun();
  const { writes, said, log } = c.took();

  assert.deepEqual(writes.sort(), [
    ['dev-lte-earlier', 'local:p-u-a'], ['dev-lte-gone', 'local:p-u-a'], ['dev-lte-one', 'local:p-u-a'], ['dev-lte-one-dev-server', 'local:p-u-a'], ['dev-lte-two', 'local:p-u-b'],
  ]);
  assert.equal(c.projectOf('dev-lte-one-rancher'), '', 'a Rancher\'s own namespace is in nobody\'s project (S16)');
  assert.deepEqual(log[0], ['said', '5 namespace(s) to move: 4 into local:p-u-a, 1 into local:p-u-b']);
  assert.equal(said.length, 6, 'and each as it is done');
  await c.projectMembersSyncRun();
  assert.deepEqual(c.took().log, []);
  assert.equal(c.projects.length, 2, 'and no project is made for somebody who has one');
});

test('two people, one of them an administrator with twelve workspaces and nobody to share with: nothing of theirs is touched', async() => {
  const many = Array.from({ length: 12 }, (_, i) => `lte-${ i + 1 }`);
  const c = cluster({
    records:   [person('u-a'), person('u-b')],
    admins:    ['u-a'],
    instances: [...many.map((name) => owned(name, A)), owned('lte-other', B)],
    spaces:    [...many.map((name) => spaceOf(name)), toolOf('lte-1', 'dev-server'), spaceOf('lte-other')],
  });

  await c.projectMembersSyncRun();
  const { writes, log } = c.took();

  assert.deepEqual(writes, [['dev-lte-other', 'local:p-u-b']]);
  assert.deepEqual(log[0], ['said', '1 namespace(s) to move: 1 into a new project for local---u-b']);
  assert.deepEqual(c.projects.map((p) => p.metadata.name), ['p-u-b'], 'nor is a project made for them');
  // The same for a new workspace of theirs, and while Rancher does not say who they are.
  await c.projectMembersPlaceNew('lte-1', 'dev-lte-1');
  c.isAdmin = async() => null;
  c.spaces.set('dev-lte-other', spaceOf('lte-other'));
  await c.projectMembersSyncRun();
  assert.deepEqual(c.took().log, []);
});

test('their first share puts theirs in, in the request that tells of it, though a look was running already', async() => {
  const c = cluster({
    records: [person('u-a')], admins: ['u-a'], instances: [owned('lte-one', A), owned('lte-two', A)], spaces: [spaceOf('lte-one'), spaceOf('lte-two')],
  });

  await c.projectMembersSyncRun();
  assert.equal(await c.projectMembersProjectMade('u-a'), 'p-u-a', 'what the page asks for before it writes the binding');
  await c.projectMembersSyncRun();
  assert.deepEqual(c.took().writes, [], 'a project alone moves nothing');

  // A look that has read the members before the binding is there.
  const { k8s } = c;
  let go;
  const held = new Promise((resolve) => {
    go = resolve;
  });

  c.k8s = async(at, init) => {
    const got = await k8s(at, init);

    if (at.includes('/projectroletemplatebindings')) {
      await held;
    }

    return got;
  };
  const running = c.projectMembersSyncRun();

  await new Promise((resolve) => setTimeout(resolve, 5));
  c.k8s = k8s;
  c.share('u-a');
  const told = c.projectMembersSyncFresh();

  go();
  await running;
  await told;
  assert.deepEqual(c.took().writes, [['dev-lte-one', 'local:p-u-a'], ['dev-lte-two', 'local:p-u-a']]);
  assert.match(SERVER, /\['POST', \/\^\\\/members\\\/notify\$\/, async\(m, url, body, req\) => \{\n {4}const person = await personHere\(req\);\n {4}const synced = await projectMembersSyncFresh\(\);/);
  assert.match(SERVER, /\['POST', \/\^\\\/members\\\/project\$\/, async\(m, url, body, req\) => \{\n {4}return \{ projectId: await projectMembersProjectMade\(\(await personHere\(req\)\)\.userId\) \};\n {2}\}, 'p:me'\],/);
});

test('an invitation and a group are a share; the owner\'s own role and Rancher\'s own roles are none', async() => {
  for (const [who, role, shares] of [
    [{ userPrincipalName: 'github_user://1' }, 'workbench-collaborator', true],
    [{ groupPrincipalName: 'github_team://2' }, 'workbench-viewer', true],
    [{ userName: 'u-a' }, 'workbench-owner', false],
    [{ userName: 'u-friend' }, 'project-member', false],
  ]) {
    const c = cluster({
      having: ['u-a'], records: [person('u-a')], admins: ['u-a'], instances: [owned('lte-one', A)], spaces: [spaceOf('lte-one')],
    });

    c.share('u-a', who, role);
    await c.projectMembersSyncRun();
    assert.equal(c.took().writes.length, shares ? 1 : 0, JSON.stringify([who, role]));
  }
});

test('a project somebody chose for a namespace stays, and is said once', async() => {
  const c = cluster({
    having: ['u-a'], chosen: ['p-mine'], records: [person('u-a')], instances: [owned('lte-one', A), owned('lte-two', A)], spaces: [spaceOf('lte-one', 'local:p-mine'), spaceOf('lte-two', 'local:p-mine')],
  });
  const { k8s } = c;

  // While that project can't be read, nothing is known of it.
  c.k8s = async(at, init) => (at.endsWith('/projects/p-mine') ? Promise.reject(fail(504, 'timed out')) : k8s(at, init));
  await c.projectMembersSyncRun();
  assert.deepEqual(c.took().log, []);
  c.k8s = k8s;
  await c.projectMembersSyncRun();
  assert.deepEqual(c.took().log, ['one', 'two'].map((n) => ['said', `dev-lte-${ n } is left in local:p-mine, the Rancher project somebody chose for it`]));
  await c.projectMembersSyncRun();
  assert.deepEqual(c.took().log, []);
  // It was deleted since, so nobody's choice stands anymore.
  c.projects = c.projects.filter((p) => p.metadata.name !== 'p-mine');
  await c.projectMembersSyncRun();
  assert.equal(c.took().writes.length, 2);
});

test('the first refusal ends a look, and the next comes to that one last', async() => {
  const c = cluster({
    having: ['u-a'], records: [person('u-a')], instances: ['lte-one', 'lte-two', 'lte-three'].map((n) => owned(n, A)), spaces: ['lte-one', 'lte-two', 'lte-three'].map((n) => spaceOf(n)),
  });

  c.refuse = (ns) => ns === 'dev-lte-two';
  await c.projectMembersSyncRun();
  const first = c.took();

  assert.deepEqual(first.writes, [['dev-lte-one', 'local:p-u-a']], 'lte-three is not tried after it');
  assert.match(first.said.at(-1), /dev-lte-two could not be moved, and the rest waits for the next look: admission webhook denied/);
  await c.projectMembersSyncRun();
  assert.deepEqual(c.took().writes, [['dev-lte-three', 'local:p-u-a']]);
  c.refuse = () => false;
  await c.projectMembersSyncRun();
  assert.deepEqual(c.took().writes, [['dev-lte-two', 'local:p-u-a']]);

  // Somebody no project can be made for doesn't keep everybody else waiting.
  const two = cluster({
    records: [person('u-a'), person('u-b')], instances: [owned('lte-one', A), owned('lte-two', A), owned('lte-other', B)], spaces: ['lte-one', 'lte-two', 'lte-other'].map((n) => spaceOf(n)),
  });

  two.refuse = (what) => what === 'project of u-a';
  await two.projectMembersSyncRun();
  assert.deepEqual(two.took().writes, []);
  await two.projectMembersSyncRun();
  assert.deepEqual(two.took().writes, [['dev-lte-other', 'local:p-u-b']]);
});

test('a namespace that is not a person\'s workspace is left alone', async() => {
  const c = cluster({
    having:    ['u-a'],
    records:   [person('u-a')],
    instances: [owned('lte-live', A), owned('lte-one', A), owned('lte-nobody', ''), { ...owned('lte-away', A), spec: { namespace: 'dev-other' } }, owned('lte-going', A, { deletionTimestamp: '2026-01-01T00:00:00Z' })],
    spaces:    [
      spaceOf('lte-live'), spaceOf('lte-nobody'), spaceOf('lte-away'), spaceOf('lte-going'), spaceOf('lte-one', '', { deletionTimestamp: '2026-01-01T00:00:00Z' }),
      // Labels name the workspace, and the namespace's name does not.
      { metadata: { name: 'somebodys', labels: { 'dev.rancher.io/workspace': 'lte-one' } } },
      { metadata: { name: 'dev-lte-one-else', labels: { 'dev.rancher.io/tool': 'dev-server', 'dev.rancher.io/tool-of': 'lte-one' } } },
    ],
  });

  await c.projectMembersSyncRun();
  assert.deepEqual(c.took().log, []);
});

test('a person\'s own tool, and a Rancher, are taken out of Workbench\'s projects, where whoever they share with had a shell in them', async() => {
  const own = (name, project) => ({ metadata: { name, labels: { 'dev.rancher.io/tool': 'u-notes', 'dev.rancher.io/tool-scope': 'personal', ...placedIn(project).labels }, annotations: placedIn(project).annotations } });
  const rancher = toolOf('lte-one', 'rancher');

  Object.assign(rancher.metadata.labels, placedIn('local:p-u-a').labels);
  rancher.metadata.annotations = placedIn('local:p-u-a').annotations;
  // An administrator who works alone too: this is no place for it whoever they are.
  const c = cluster({
    having: ['u-a'], chosen: ['p-mine'], records: [person('u-a')], admins: ['u-a'], instances: [owned('lte-one', A)], spaces: [own('dev-u-u-a-u-notes', 'local:p-u-a'), own('dev-u-u-a-u-other', 'local:p-mine'), own('dev-u-u-a-u-free', ''), rancher],
  });

  await c.projectMembersSyncRun();
  const { writes, said } = c.took();

  assert.deepEqual(writes, [['dev-u-u-a-u-notes', null], ['dev-lte-one-rancher', null]]);
  assert.equal(said[0], '2 namespace(s) to move: 2 out of any project');
  assert.equal(PROJECT in c.spaces.get('dev-u-u-a-u-notes').metadata.labels, false, 'nor is the label left that Rancher copies the project to');
  await c.projectMembersSyncRun();
  assert.deepEqual(c.took().log, []);
});

test('whoever needs a project and has none is given one, named in their record, and only then', async() => {
  const c = cluster({
    records:   [person('u-group'), person('u-out', { state: 'removed' }), person('u-idle')],
    instances: [owned('lte-group', 'local---u-group'), owned('lte-out', 'local---u-out')],
    spaces:    [spaceOf('lte-group'), spaceOf('lte-out')],
  });

  await c.projectMembersSyncRun();
  assert.deepEqual(c.projects.map((p) => p.metadata.name), ['p-u-group'], 'not for somebody removed, nor for somebody with no workspace');
  assert.deepEqual(c.took().writes, [['dev-lte-group', 'local:p-u-group']]);
  assert.equal(JSON.parse(c.cms.get(`${ NAMESPACES }/dev-u-u-group/configmaps/person`).data['person.json']).projectId, 'p-u-group');
  await c.projectMembersSyncRun();
  assert.equal(c.projects.length, 1, 'once');
});

test('while the projects or their people cannot be read, none is made', async() => {
  const c = cluster({ records: [person('u-a')], instances: [owned('lte-one', A)], spaces: [spaceOf('lte-one')] });
  const { k8s } = c;

  c.k8s = async(at, init) => (at.startsWith(PROJECTS) && !init ? Promise.reject(fail(504, 'timed out')) : k8s(at, init));
  await c.projectMembersSyncRun();
  c.k8s = k8s;
  c.records = null;
  await c.projectMembersSyncRun();
  assert.deepEqual([c.projects, c.took().log], [[], []]);
});

test('a new workspace is placed at its setup, its owner\'s project made with it, and keeps its title when Rancher refuses', async() => {
  for (const refused of [false, true]) {
    const c = cluster({ records: [person('u-a')], instances: [owned('lte-new', A)], spaces: [{ metadata: { name: 'dev-lte-new' } }] });

    c.refuse = (ns) => refused && ns === 'dev-lte-new';
    await sliced('wsFinishNamespace', {
      k8s:                    c.k8s,
      create:                 async() => {},
      WS_SA:                  'dev-workspace',
      AGENT_NAMESPACE:        'dev-agents',
      AGENT_SEED_MAP:         'agent',
      WS_TERMINAL_FILES:      [],
      WS_TERMINAL_MAP:        'dev-terminal',
      TITLE_ANNOTATION:       'dev.rancher.io/title',
      treeVolumesNamespacePatch,
      treeVolumesEnsure:      async() => {},
      projectMembersPlaceNew: c.projectMembersPlaceNew,
    })('lte-new', 'Fix the pager', () => {});
    const { annotations, labels } = c.spaces.get('dev-lte-new').metadata;

    assert.deepEqual([annotations['dev.rancher.io/title'], annotations[PROJECT] || ''], ['Fix the pager', refused ? '' : 'local:p-u-a']);
    assert.equal(labels['dev.rancher.io/workspace'], 'lte-new');
  }
});

test('two shares, a look and a setup at the same moment make one project', async() => {
  const c = cluster({ records: [person('u-a')], instances: [owned('lte-new', A)], spaces: [spaceOf('lte-new')] });

  await Promise.all([c.projectMembersProjectMade('u-a'), c.projectMembersProjectMade('u-a'), c.projectMembersSyncRun(), c.projectMembersPlaceNew('lte-new', 'dev-lte-new')]);
  assert.deepEqual(c.projects.map((p) => p.metadata.name), ['p-u-a']);
});

test('a tool is placed as it starts, beside its workspace', async() => {
  const c = cluster({ having: ['u-a'], records: [person('u-a')], instances: [owned('lte-one', A)], spaces: [spaceOf('lte-one', 'local:p-u-a')] });

  await sliced('renderTool', {
    TOOL_APPS:                { storybook: 'lte-storybook' },
    LEASE_ANNOTATION:         'dev.rancher.io/lease-expires',
    LEASE_MINUTES_ANNOTATION: 'dev.rancher.io/lease-minutes',
    toolNs:                   (workspace, kind) => `dev-${ workspace }-${ kind }`,
    leaseUntil:               () => ({ minutes: 90, expires: '' }),
    toolPasswordValues:       (kind, values) => values,
    substitute:               (object) => object,
    toolClusterIp:            (object) => object,
    applyObject:              async(object) => c.spaces.set(object.metadata.name, object),
    podTool:                  async() => ({}),
    projectMembersPlaceNew:   c.projectMembersPlaceNew,
    failure:                  fail,
    console:                  { log: () => {} },
  })('lte-one', 'storybook', { spec: { templates: [{ name: 'namespace.json', content: JSON.stringify({ kind: 'Namespace', ...toolOf('lte-one', 'storybook') }) }] } }, { uid: 'uid-1' }, {});
  assert.deepEqual(c.took().writes, [['dev-lte-one-storybook', 'local:p-u-a']]);
});
