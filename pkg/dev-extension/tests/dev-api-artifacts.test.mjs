// What agents leave for a person to look at, as dev-api lists and serves it. A workspace's tree is its agent's to
// write, and dev-api reads far more than one tree: a link in `artifacts` to dev-api's own token, or to another person's
// home, was served as any file; a review's evidence was looked for in everybody's workspaces and in the first person's
// agent's home, whatever its name; and a recording's frames hid the newest video from the list.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';

import {
  artifactHeaders, artifactKind, artifactOpen, artifactRead, artifactTreesFor,
} from '../dev-api/artifacts.mjs';
import { byteRange } from '../dev-api/ranges.mjs';
import { projectMembersCallerRole } from '../dev-api/project-members.mjs';
import { personIdOf } from '../person-id.mjs';

const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../dev-api/server.mjs'), 'utf8');
const slice = (name) => {
  const at = server.indexOf(`\nfunction ${ name }(`);

  assert.ok(at > 0, name);

  return server.slice(at, server.indexOf('\n}\n', at) + 2);
};

/** A directory of workspaces, a home and a secret beside it, gone when the test is. */
function disk(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dev-api-artifacts-')));
  const root = path.join(base, 'workspaces');
  const put = (file, text = file, at = 1_700_000_000) => {
    const full = path.join(base, file);

    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
    fs.utimesSync(full, at, at);

    return full;
  };
  const link = (to, file) => {
    fs.mkdirSync(path.dirname(path.join(base, file)), { recursive: true });
    fs.symlinkSync(to, path.join(base, file));
  };

  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  return {
    base, root, put, link, trees: artifactTreesFor({ root }),
  };
}

test('a file is served from its own tree alone: no link out of it, by the file, a directory or the artifacts themselves', (t) => {
  const { base, put, link, trees } = disk(t);
  const secret = put('secrets/token', 'FAKE token');
  const shot = put('workspaces/lte-a/artifacts/review/shot.png');

  put('workspaces/lte-b/artifacts/theirs.png');
  put('secrets/site/index.html');
  link(secret, 'workspaces/lte-a/artifacts/t.txt');
  link(path.dirname(secret), 'workspaces/lte-a/artifacts/dir');
  link('../../lte-b/artifacts/theirs.png', 'workspaces/lte-a/artifacts/theirs.png');
  link('review/shot.png', 'workspaces/lte-a/artifacts/same.png');
  link(path.dirname(secret), 'workspaces/lte-c/artifacts');
  link(path.dirname(secret), 'workspaces/lte-c/share');
  put('workspaces/lte-a/share/site/index.html');
  put('workspaces/lte-a/.env');
  put('workspaces/lte-a/dashboard/x');
  link('../.env', 'workspaces/lte-a/artifacts/env.txt');
  link('../dashboard/x', 'workspaces/lte-a/artifacts/shown.txt');
  put('workspaces/lte-a/artifacts/.trace/log.txt');
  put('workspaces/lte-d/.home/token');
  link('.home', 'workspaces/lte-d/artifacts');

  assert.equal(trees.file('lte-a', 'review/shot.png'), shot);
  assert.equal(trees.file('lte-a', 'same.png'), shot, 'a link inside the tree is the file it leads to');
  assert.equal(trees.file('lte-a', 'shown.txt'), path.join(base, 'workspaces/lte-a/dashboard/x'), 'one to a file of the tree is that file');
  assert.equal(trees.file('lte-a', '.trace/log.txt'), path.join(base, 'workspaces/lte-a/artifacts/.trace/log.txt'), 'and a hidden file among the artifacts is one');
  for (const rel of ['../.env', '../dashboard/x', path.join(base, 'workspaces/lte-a/.env'), 'env.txt', '../artifacts-b', 't.txt', 'dir/token', 'theirs.png', '../../../secrets/token', secret, 'review', 'gone.png', '', null]) {
    assert.equal(trees.file('lte-a', rel), '', String(rel));
  }
  assert.equal(trees.file('lte-c', 'token'), '');
  assert.equal(trees.file('lte-d', 'token'), '', 'artifacts that are a link to a hidden part');
  assert.equal(trees.file('../secrets', 'token'), '');
  assert.deepEqual([trees.list('lte-c'), trees.groups('lte-c').total, trees.page('lte-c', '').count], [[], 0, 0]);
  assert.equal(trees.page('lte-a', 'dir').count, 0);
  assert.deepEqual(trees.list('lte-a').map((f) => f.path), ['.trace/log.txt', 'review/shot.png'], 'and no link is listed');
  assert.equal(trees.share('lte-a', 'site'), path.join(base, 'workspaces/lte-a/share/site'));
  assert.equal(trees.share('lte-c', 'site'), '');
});

test('a kept set is read under its workspace\'s name, as the workspace was', (t) => {
  const { put, trees } = disk(t);
  const kept = put('workspaces/.artifacts/lte-old/demo.webm');

  assert.equal(trees.file('set:lte-old', 'demo.webm'), kept);
  assert.equal(trees.list('set:lte-old')[0].type, 'video/webm');
  assert.equal(trees.file('lte-old', 'demo.webm'), '');
  assert.equal(trees.file('set:../lte-old', 'demo.webm'), '');
});

test('the list is the newest files, though a recording\'s frames are more than it holds', (t) => {
  const { put, trees } = disk(t);

  for (let i = 0; i < 320; i++) {
    put(`workspaces/lte-a/artifacts/frames/${ String(i).padStart(4, '0') }.png`, 'x', 1_700_000_000 + i);
  }
  put('workspaces/lte-a/artifacts/zz.webm', 'x', 1_800_000_000);
  put('workspaces/lte-a/artifacts/zz.log', 'x', 1_800_000_001);

  assert.deepEqual(trees.list('lte-a').slice(0, 3).map((f) => f.name), ['zz.log', 'zz.webm', '0319.png']);
  assert.equal(trees.list('lte-a').length, 300);
  assert.equal(trees.list('lte-a', true)[0].name, 'zz.webm');
  const { groups, total } = trees.groups('lte-a', 2);

  assert.equal(total, 322);
  assert.deepEqual(groups.map((g) => [g.dir, g.count, g.files.map((f) => f.name)]), [['', 2, ['zz.log', 'zz.webm']], ['frames', 320, ['0319.png', '0318.png']]]);
  assert.deepEqual(trees.page('lte-a', 'frames', 318, 5).files.map((f) => f.name), ['0001.png', '0000.png']);
});

test('what is opened is what was checked: a directory swapped for a link in between is refused', (t) => {
  const { put, link, base, trees } = disk(t);

  put('workspaces/lte-a/artifacts/d/token', 'FAKE mine');
  put('secrets/token', 'FAKE token');
  const file = trees.file('lte-a', 'd/token');

  assert.equal(artifactRead(file).toString(), 'FAKE mine');
  assert.equal(artifactRead(file, 4).toString(), 'mine', 'the end of it');
  fs.renameSync(path.join(base, 'workspaces/lte-a/artifacts/d'), path.join(base, 'workspaces/lte-a/artifacts/e'));
  link(path.join(base, 'secrets'), 'workspaces/lte-a/artifacts/d');
  assert.equal(fs.readFileSync(file, 'utf8'), 'FAKE token', 'where the path leads now');
  assert.throws(() => artifactRead(file), (e) => e.status === 404);
});

test('an SVG opened in a tab runs in no origin, and a page is read as text', () => {
  assert.match(artifactHeaders('/a/x.svg')['content-security-policy'], /sandbox/);
  assert.equal(artifactHeaders('/a/x.webm')['content-security-policy'], undefined);
  assert.equal(artifactHeaders('/a/x.html')['content-type'], 'text/plain; charset=utf-8');
  assert.equal(artifactHeaders('/a/x.HTML')['x-content-type-options'], 'nosniff');
  assert.deepEqual(['a.PNG', 'a.webm', 'a.log', 'a'].map(artifactKind), ['image', 'video', 'file', 'file']);
});

/** server.mjs's artifactFile over a disk where each of `owners`' workspaces has the same evidence. */
function finder(t, { owners, person, own = null, listed = true }) {
  const d = disk(t);

  for (const name of Object.keys(owners)) {
    d.put(`workspaces/${ name }/artifacts/review/before.png`);
    d.put(`workspaces/${ name }/.env`, 'FAKE_TOKEN=x');
  }
  d.put('agent/artifacts/old.webm');
  d.put('agent/.home/.credentials.json');
  d.put('users/u-b/artifacts/old.webm');
  d.put('users/u-a/artifacts/old.webm');
  const free = {
    artifactTrees:            d.trees,
    partsPerson:              () => person,
    kubeList:                 () => (listed ? { items: Object.entries(owners).filter(([, owner]) => owner).map(([name, owner]) => ({ metadata: { name, labels: { 'dev.rancher.io/owner': owner } } })) } : null),
    LABEL_WORKSPACE:          'dev.rancher.io/workspace',
    workspaceDirs:            () => Object.keys(owners),
    personOwns:               (who, owner) => who.owner === owner,
    projectMembersCallerRole,
    projectMembersState:      { current: { byOwner: new Map([['local---u-c', { members: [{ userId: 'u-b', role: 'viewer' }] }]]) } },
    // Who may reach the original agent's is original-agent-gate.test.mjs's.
    agentGate:                { original: (who) => who?.agentPod === 'dev-agents/agent' },
    agentPodNamespaceOf:      (who) => (who && who.agentPod !== 'dev-agents/agent' ? `dev-u-${ who.userId }` : ''),
    personIdOf,
    AGENT_ROOT:               path.join(d.base, 'agent'),
    PERSON_RECORD_MOUNTS:     { users: path.join(d.base, 'users') },
    reviewWorkspace:          () => own,
    failure:                  (status, message) => Object.assign(new Error(message), { status }),
  };
  const find = new Function(...Object.keys(free), `${ ['workspacesReadable', 'artifactFile', 'listingPodOf', 'agentRootOf'].map(slice).join('\n') }\nreturn artifactFile;`)(...Object.values(free)); // eslint-disable-line no-new-func

  return (given, num = 7) => {
    const at = find(given, num);

    return at && path.relative(d.base, at);
  };
}

const OWNERS = {
  'lte-a': 'local---u-a', 'lte-b': 'local---u-b', 'lte-b-2': 'local---u-b', 'lte-c': 'local---u-c', 'lte-none': '',
};
const ANA = { owner: 'local---u-a', userId: 'u-a', agentPod: 'dev-agents/agent' };
const BO = { owner: 'local---u-b', userId: 'u-b', agentPod: '' };

test('a review\'s evidence is looked for in what its reader may read, and never among a tree\'s hidden files', (t) => {
  const bo = finder(t, { owners: OWNERS, person: BO });

  assert.equal(bo('/workspaces/lte-a/artifacts/review/before.png'), '', 'somebody else\'s workspace');
  assert.equal(bo('/workspaces/lte-c/artifacts/review/before.png'), 'workspaces/lte-c/artifacts/review/before.png', 'one shared with them');
  assert.equal(bo('/workspaces/lte-none/artifacts/review/before.png'), '', 'nobody\'s is the first person\'s');
  assert.equal(bo('artifacts/old.webm'), 'users/u-b/artifacts/old.webm', 'their own agent\'s home');
  for (const given of ['u-a/artifacts/old.webm', '.env', '/workspaces/lte-b/.env', '.home/.credentials.json', '../lte-a/artifacts/review/before.png', '', null]) {
    assert.equal(bo(given), '', String(given));
  }
  const ana = finder(t, { owners: OWNERS, person: ANA });

  assert.equal(ana('/workspace/artifacts/old.webm'), 'agent/artifacts/old.webm');
  assert.equal(ana('/workspaces/lte-none/artifacts/review/before.png'), 'workspaces/lte-none/artifacts/review/before.png');
  assert.equal(finder(t, { owners: OWNERS, person: null })('artifacts/review/before.png'), '', 'nobody');
  assert.throws(() => finder(t, { owners: OWNERS, person: BO, listed: false })('artifacts/review/before.png'), { status: 503 }, 'whose is whose cannot be told, which is not "gone"');
});

test('evidence is there, or gone, or not known yet, and only the first two are said to a reader', () => {
  let answer = () => '/w/a.png';
  const decorate = new Function('artifactKind', 'artifactFile', `${ slice('decorate') }\n${ slice('artifactFound') }\nreturn decorate;`)(artifactKind, () => answer()); // eslint-disable-line no-new-func
  const found = () => decorate({ pr: 7, attachments: [{ path: 'artifacts/a.png' }] }).attachments[0].found;

  assert.equal(found(), true);
  answer = () => '';
  assert.equal(found(), false);
  answer = () => {
    throw Object.assign(new Error('not listed yet'), { status: 503 });
  };
  assert.equal(found(), null);
});

test('evidence is found where its path says, else in the pull request\'s own workspace before any other', (t) => {
  const bo = finder(t, { owners: OWNERS, person: BO, own: 'lte-b-2' });

  assert.equal(bo('/workspaces/lte-b/artifacts/review/before.png'), 'workspaces/lte-b/artifacts/review/before.png', 'as named, though it is not the review\'s');
  assert.equal(bo('/workspaces/lte-gone/artifacts/review/before.png'), '', 'another workspace\'s picture of the same name is not it');
  assert.equal(bo('/workspace/artifacts/review/before.png'), 'workspaces/lte-b-2/artifacts/review/before.png');
  assert.equal(finder(t, { owners: OWNERS, person: BO })('artifacts/review/before.png'), 'workspaces/lte-b/artifacts/review/before.png');
});

test('a player that leaves in the middle, as it does each time it seeks, closes the file', async(t) => {
  const { root, put, trees } = disk(t);

  put('workspaces/lte-a/artifacts/demo.webm', Buffer.alloc(24 * 1024 * 1024));
  const sendFile = new Function('fs', 'byteRange', 'pipeline', 'artifactOpen', `${ slice('sendBytes') }\n${ slice('sendFile') }\nreturn sendFile;`)(fs, byteRange, pipeline, artifactOpen); // eslint-disable-line no-new-func
  const listener = http.createServer((req, res) => sendFile(req, res, {}, trees.file('lte-a', 'demo.webm')));
  const open = () => fs.readdirSync('/proc/self/fd').filter((fd) => {
    try {
      return fs.readlinkSync(`/proc/self/fd/${ fd }`).startsWith(root);
    } catch {
      return false;
    }
  }).length;

  t.after(() => listener.close());
  await once(listener.listen(0, '127.0.0.1'), 'listening');
  for (let i = 0; i < 3; i++) {
    const ask = http.get({ port: listener.address().port, host: '127.0.0.1', agent: false });
    const [answer] = await once(ask, 'response');

    await once(answer, 'readable');
    answer.destroy();
  }
  for (let i = 0; i < 50 && open(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(open(), 0);
});
