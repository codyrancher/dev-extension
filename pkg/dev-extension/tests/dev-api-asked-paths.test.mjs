// Every route of dev-api that takes a path or a file name, asked for what is not its caller's. dev-api is root with
// everybody's trees, homes and tokens in reach, and each of these was held to its own place by a check of its own: the
// artifacts' to the whole tree, where a shared viewer read `../.env`; a build's status and a run's output to nothing,
// so a link in place of either was dev-api's own token; and a pull request's file to GitHub, any address of it. This
// asks the handlers themselves, over HTTP, and the last test fails for a route that takes a path and is not here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { pipeline } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as artifacts from '../dev-api/artifacts.mjs';
import { byteRange } from '../dev-api/ranges.mjs';
import { convRoute, CONV_ID_PATTERN } from '../dev-api/conv-route.mjs';
import { SKILL_FILE, SKILL_NAME, aiSkillsStoreFor } from '../dev-api/ai-skills-store.mjs';
import { machinesFolderAsked } from '../dev-api/machines.mjs';
import { myWorkReadPath } from '../dev-api/my-work-queue.mjs';
import { openCapacity } from './capacity-open.mjs';

const DEV_API = path.join(path.dirname(fileURLToPath(import.meta.url)), '../dev-api');
const server = fs.readFileSync(path.join(DEV_API, 'server.mjs'), 'utf8');

/** A module of dev-api's that keeps its own files in people's homes, with those homes at `users`. */
function overHomes(name, users) {
  const text = fs.readFileSync(path.join(DEV_API, name), 'utf8');

  assert.ok(text.includes('artifactFs(PERSON_RECORD_MOUNTS.users)') && !/from 'node:fs'/.test(text), `${ name } reads homes through artifactFs alone`);

  return import(`data:text/javascript,${ encodeURIComponent(text.replace('artifactFs(PERSON_RECORD_MOUNTS.users)', `artifactFs(${ JSON.stringify(users) })`)
    .replace(/from '(\.[^']*)'/g, (whole, to) => `from '${ pathToFileURL(path.join(DEV_API, to)) }'`)) }`);
}

function slice(name) {
  const at = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));

  assert.ok(at > 0, name);

  return server.slice(at, server.indexOf('\n}\n', at) + 2);
}
const line = (start) => server.slice(server.indexOf(`\n${ start }`) + 1, server.indexOf('\n', server.indexOf(`\n${ start }`) + 1));

/** An entry of the route table as it is written, by its method and its pattern. */
function entry(method, pattern) {
  const at = server.indexOf(`\n  ['${ method }', ${ pattern }, `);

  assert.ok(at > 0, `${ method } ${ pattern }`);
  const end = /, '[a-z0-9:]+'\],\n/.exec(server.slice(at));

  return { text: server.slice(at, at + end.index + end[0].length), cls: /'([a-z0-9:]+)'\]/.exec(end[0])[1] };
}

const TABLE = {
  prFile:       ['GET', '/^\\/my-work\\/pr\\/(\\d+)\\/file$/'],
  prUpload:     ['POST', '/^\\/my-work\\/pr\\/(\\d+)\\/upload$/'],
  jiraAttach:   ['POST', '/^\\/my-work\\/jira\\/([A-Za-z]+-\\d+)\\/attach$/'],
  fsList:       ['GET', '/^\\/system\\/fs$/'],
  fsFile:       ['GET', '/^\\/system\\/fs\\/file$/'],
  skillPut:     ['PUT', '/^\\/skills\\/([a-z0-9-]+)$/'],
  skillReset:   ['POST', '/^\\/skills\\/([a-z0-9-]+)\\/reset$/'],
  mySkillPut:   ['PUT', '/^\\/me\\/skills\\/([a-z0-9-]+)$/'],
  mySkillReset: ['POST', '/^\\/me\\/skills\\/([a-z0-9-]+)\\/reset$/'],
  folders:      ['GET', '/^\\/me\\/machines\\/([a-z0-9][a-z0-9-]{0,62})\\/folders$/'],
  run:          ['GET', '/^\\/automations\\/runs\\/(r[0-9a-z]{10,24})$/'],
  events:       ['GET', 'convRoute(\'/events\')'],
  hookVersions: ['GET', '/^\\/me\\/hooks\\/([a-z0-9][a-z0-9-]{0,62})\\/versions$/'],
};
const RUN = 'r0123456789ab';
const SECRET = 'FAKE-SECRET';

/** The files of two people, a secret beside them, and links to it wherever somebody can make one. */
function disk(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dev-api-asked-')));
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(base, file)), { recursive: true });
    fs.writeFileSync(path.join(base, file), text);
  };
  const link = (to, file) => {
    fs.mkdirSync(path.dirname(path.join(base, file)), { recursive: true });
    fs.symlinkSync(to, path.join(base, file));
  };
  const home = 'users/u-b';

  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  put('outside/token', `${ SECRET } a b c d`);
  put('outside/log.jsonl', `${ JSON.stringify({ at: '2026-01-01T00:00:00Z', event: SECRET }) }\n`);
  put('outside/v1.json', JSON.stringify({ version: 1, source: SECRET }));
  put('workspaces/lte-a/.env', SECRET);
  put('workspaces/lte-a/.home/token', SECRET);
  put('workspaces/lte-a/dashboard/src.txt', SECRET);
  put('workspaces/lte-b/artifacts/theirs.txt', SECRET);
  put('workspaces/lte-a/artifacts/shot.txt', 'mine');
  put('workspaces/lte-a/share/site/index.html', 'mine');
  put('workspaces/lte-a/share/good/index.html', 'mine');
  put('workspaces/lte-a/.share/good.status', 'building 1 2 3 /mine/');
  link('../.env', 'workspaces/lte-a/artifacts/env.txt');
  link('../.home', 'workspaces/lte-a/artifacts/home');
  link('../../lte-b/artifacts', 'workspaces/lte-a/artifacts/away');
  link(path.join(base, 'outside/token'), 'workspaces/lte-a/artifacts/token.txt');
  link(path.join(base, 'outside/token'), 'workspaces/lte-a/.share/site.status');
  for (const id of [RUN, `${ RUN }0`]) {
    put(`${ home }/automations/runs/${ id }/prompt`, 'mine');
  }
  link(path.join(base, 'outside/token'), `${ home }/automations/runs/${ RUN }0/output.log`);
  put(`${ home }/sessions/agent-1.events.jsonl`, `${ JSON.stringify({ at: '2026-01-01T00:00:00Z', event: 'mine' }) }\n`);
  link(path.join(base, 'outside/log.jsonl'), `${ home }/sessions/agent-2.events.jsonl`);
  put(`${ home }/hooks/good/v1.json`, JSON.stringify({ version: 1, source: 'mine' }));
  link(path.join(base, 'outside'), `${ home }/hooks/bad`);

  return { base, users: path.join(base, 'users'), root: path.join(base, 'workspaces') };
}

/** dev-api's handler over that disk, listening, with what it sent anywhere else in `sent`. */
async function listening(t) {
  const { base, users, root } = disk(t);
  const sent = [];
  const failure = (status, message) => Object.assign(new Error(message), { status });
  const person = { owner: 'local---u-b', userId: 'u-b' };
  const homes = artifacts.artifactFs(users);
  const skills = aiSkillsStoreForTest(sent, failure);
  const given = {
    ...artifacts,
    http,
    fs:                    homes,
    path,
    spawn,
    pipeline,
    byteRange,
    failure,
    convRoute,
    CONV_ID_PATTERN,
    SKILL_FILE,
    SKILL_NAME,
    myWorkReadPath,
    WORKSPACES_ROOT:       root,
    AUTO_HOST:             'dev-api-a',
    WRITE_FORWARD_POD:     'x-pod',
    WRITE_FORWARD_HOP:     'x-hop',
    BROWSER_RELAY_METHODS: [],
    ROUTES_TEXT:           new Set(),
    AUTO_OUTPUT_MAX:       65536,
    CONVERSATION_IMAGE_MAX: 100,
    JIRA_ATTACHMENT_MAX:   1000,
    AGENT_CONTAINER:       'agent',
    AGENT_SESSIONS:        '',
    FIND_FORMAT:           '',
    callerIdentity:        { check: async() => ({ ok: true, caller: null }) },
    inboundCalls:          { count() {} },
    shapeOf:               (p) => p,
    meNothingHeld:         { forget() {} },
    writeForwardWanted:    () => false,
    prKeyedUrl() {},
    routeGuard:            { check: async() => null, enforcing: () => false, caller: async() => null },
    routeStatusOf:         () => 200,
    callerRequest:         { run: (req, fn) => fn(), getStore: () => null },
    console:               { log() {}, error() {} },
    partsPersonOf:         async() => {},
    partsPerson:           () => person,
    personHere:            async() => person,
    hooksCallerOf:         async() => person,
    listingPodOf:          () => 'dev-u-b',
    agentRootOf:           () => path.join(users, 'u-b'),
    agentsHeldFor:         () => ({ conversations: new Map() }),
    agentPod:              async() => ({ metadata: { namespace: 'n', name: 'p' } }),
    podExec:               async(ns, pod, container, command) => {
      sent.push(command.at(-1));

      return 'file 4\n';
    },
    artifactTrees:         artifacts.artifactTreesFor({ root }),
    workspacesReadable:    () => ['lte-a'],
    artifactFile:          (given) => artifacts.artifactTreesFor({ root }).evidence(given, { names: ['lte-a'], home: path.join(users, 'u-b') }),
    jiraKey:               (key) => key,
    workspaceForJira:      () => 'lte-a',
    recordJiraChange() {},
    atlassianCall:         async(what, to, { bytes }) => {
      sent.push(String(bytes));

      return { status: 200 };
    },
    uploadToGithub:        async(file) => {
      sent.push(fs.readFileSync(file, 'utf8'));

      return { href: 'https://example.com/a', cached: false };
    },
    prRepoOf:              async() => 'owner/name',
    githubRaw:             async(to) => {
      sent.push(new URL(to, 'https://api.example.com').pathname);

      return { text: async() => 'mine' };
    },
    ghRest:                async(method, to) => {
      sent.push(new URL(to, 'https://api.example.com').pathname);

      return 'mine';
    },
    machinesRun:           async(req, op, id, folder) => ({ folder: machinesFolderAsked(folder || '~') }),
    findAutoRun:           (id) => ({ id }),
    capacity:              openCapacity,
    autoPath:              (...parts) => path.join(users, 'u-b/automations', ...parts),
    agentsApiWrite:        async(to) => {
      sent.push(to);

      return { path: '/x', bytes: 1 };
    },
    saveSkill:             skills.saveSkill,
    dropSkillOverride:     skills.dropSkillOverride,
    skillOverrides:        async() => ({ skills: {}, files: {} }),
    aiSkillsFiles:         async() => ({ files: {} }),
    defaultsWhere:         async() => person,
    defaultsPerson:        () => person,
    defaultsOwnWrite:      async(who, kind, data) => sent.push(Object.keys(data)[0]),
    overrideKey:           (name, file) => `${ name }/${ file }`,
    PERSON_DEFAULTS_SKILLS: 'skills',
    personDefaults:        { skillOverridesFor: async() => ({ skills: {}, files: {} }) },
    kickSeedRollout() {},
    seedVersion:           async() => 'v',
    hooksStore:            (await overHomes('hooks-store.mjs', users)).hooksStoreCreate({ hooksRootFor: () => path.join(users, 'u-b/hooks') }),
  };
  const from = server.indexOf('const server = http.createServer(');
  const code = [
    line('const REPO_NAME = '), line('const SYSTEM_FS_MAX_BYTES = '),
    ...['readBody', 'readBytes', 'send', 'sendFailure', 'sendBytes', 'sendFile', 'systemFsPath', 'systemFsQuote', 'systemFsPod', 'systemFsRun', 'systemFsList', 'systemFsFile',
      'attachJiraFile', 'jiraArtifactRel', 'automationRunAnswer', 'hookEvents', 'conversationImage', 'skillMine', 'githubReadFor'].map(slice),
    `const routes = [${ Object.values(TABLE).map((of) => entry(...of).text).join('') }\n  ['GET', /^\\/github\\/read$/, async(m, url) => githubReadFor(url)],\n];`,
    server.slice(from, server.indexOf('\n// -- Housekeeping ', from)),
    'return server;',
  ].join('\n');
  // A name this test does not give is named by the error, rather than being a route that says no for want of it.
  const scope = new Proxy(given, { has: (of, name) => typeof name === 'string' && name in of });
  const listener = new Function('scope', `with (scope) { return (function() { ${ code } })(); }`)(scope); // eslint-disable-line no-new-func

  await once(listener.listen(0, '127.0.0.1'), 'listening');
  t.after(() => {
    listener.closeAllConnections();
    listener.close();
  });

  /** One ask, its path sent as it is written here and not as a client would tidy it. */
  const ask = async(method, to, body = null) => {
    sent.length = 0;
    const req = http.request({
      port: listener.address().port, host: '127.0.0.1', method, path: to, agent: false, headers: body ? { 'content-type': 'application/json' } : {},
    });

    req.end(body && (typeof body === 'string' ? body : JSON.stringify(body)));
    const [res] = await once(req, 'response');
    let text = '';

    for await (const chunk of res) {
      text += chunk.toString('latin1');
    }

    return { status: res.statusCode, text, sent: sent.map(String) };
  };

  return { base, ask };
}

/** The skills store, with what it would write in `sent`. */
function aiSkillsStoreForTest(sent, failure) {
  const store = new Function('SKILL_NAME', 'SKILL_FILE', 'failure', 'sent', `
    const aiSkillsFiles = async() => ({ files: {} });
    const writeSkillOverride = async(name, content, path) => sent.push(name + '/' + path);
    const dropSkillOverride = writeSkillOverride;
    const skillOverrides = async() => ({ skills: {}, files: {} });
    const seedVersion = async() => 'v';
    const readSkill = async() => ({});
    ${ storeSlice('saveSkill') }
    return { saveSkill, dropSkillOverride: (name, path) => sent.push(name + '/' + path) };`); // eslint-disable-line no-new-func

  return store(SKILL_NAME, SKILL_FILE, failure, sent);
}

function storeSlice(name) {
  const text = String(aiSkillsStoreFor);
  const at = text.indexOf(`async function ${ name }(`);

  return text.slice(at, text.indexOf('\n  }\n', at) + 4);
}

/** A path as it is put in a query: written plainly, percent-encoded to the last dot, and encoded twice. */
const written = (asked) => {
  const all = asked.replace(/[^\w]/g, (c) => `%${ c.charCodeAt(0).toString(16).padStart(2, '0') }`);

  return [encodeURIComponent(asked), asked.replace(/[?#&\s]/g, ''), all, all.replaceAll('%', '%25')];
};

/** What nobody may have of a workspace's artifacts, whichever way it is written. */
const astray = (base) => [
  '../.env', './../.env', 'x/../../.env', '../.home/token', '../dashboard/src.txt', '../../lte-b/artifacts/theirs.txt', '../../../outside/token',
  `${ base }/workspaces/lte-a/.env`, `${ base }/outside/token`, '/etc/hostname', 'env.txt', 'home/token', 'away/theirs.txt', 'token.txt', '..\\.env', '',
];

test('a workspace\'s files, its evidence and what goes onto a ticket stay in its artifacts', async(t) => {
  const { base, ask } = await listening(t);
  const asks = {
    'the file':     (p) => ask('GET', `/workspace/lte-a/media/file?path=${ p }`),
    'the evidence': (p) => ask('GET', `/my-work/pr/7/artifact?path=${ p }`),
    'a page of it': (p) => ask('GET', `/workspace/lte-a/media?dir=${ p }`),
  };

  assert.equal((await asks['the file']('shot.txt')).text, 'mine');
  assert.equal((await asks['the evidence']('artifacts/shot.txt')).text, 'mine');
  assert.match((await asks['a page of it']('')).text, /shot\.txt/);
  for (const [what, one] of Object.entries(asks)) {
    for (const asked of astray(base)) {
      for (const p of written(asked)) {
        const { text } = await one(p);

        assert.ok(!text.includes(SECRET) && !/hostname|theirs|"token/.test(text.replace(/"error":"[^"]*"/, '')), `${ what }: ${ p }: ${ text }`);
      }
    }
  }
  for (const [to, good] of [['/my-work/pr/7/upload', 'artifacts/shot.txt'], ['/my-work/jira/AB-1/attach', '/workspaces/lte-a/artifacts/shot.txt']]) {
    assert.deepEqual((await ask('POST', to, { path: good, workspace: 'lte-a' })).sent, ['mine'], to);
    for (const asked of [...astray(base), '/workspaces/lte-a/../.env', '/workspaces/lte-a/artifacts/../../.env', 'artifacts/../../.env', 'artifacts/env.txt', 'artifacts/home/token', '%2e%2e/.env']) {
      const { status, sent } = await ask('POST', to, { path: asked, workspace: 'lte-a' });

      // The evidence of a review may be the workspace's own source, which its reader works in; a ticket's may not.
      assert.ok(status === 404 && !sent.length, `${ to }: ${ asked }: ${ status } ${ sent }`);
    }
  }
});

test('what a tree or a home keeps beside them is not followed out of it', async(t) => {
  const { ask } = await listening(t);

  assert.match((await ask('GET', '/share/lte-a/good.tar.gz?base=/x/')).text, /"state":"building","base":"\/mine\/"/);
  assert.match((await ask('GET', '/share/lte-a/site.tar.gz?base=/x/')).text, /not started/);
  assert.match((await ask('GET', `/automations/runs/${ RUN }`)).text, /"prompt":"mine"/);
  assert.match((await ask('GET', '/conversations/agent-1/events')).text, /mine/);
  assert.match((await ask('GET', '/me/hooks/good/versions')).text, /"version":1/);
  for (const to of [
    '/share/lte-a/site.tar.gz?base=/x/', `/automations/runs/${ RUN }0`, '/conversations/agent-2/events', '/me/hooks/bad/versions',
    '/share/lte-a/..%2f..%2f.env.tar.gz', '/share/%2e%2e/site.tar.gz?base=x', '/automations/runs/..%2f..%2fx', '/conversations/..%2fagent-1/events', '/me/hooks/..%2fhooks/versions',
  ]) {
    const { text } = await ask('GET', to);

    assert.ok(!text.includes(SECRET) && !/"version":1/.test(text), `${ to }: ${ text }`);
  }
});

test('a path sent on to GitHub, a machine, a pod or a skill is one it can be', async(t) => {
  const { ask } = await listening(t);
  const file = (p) => ask('GET', `/my-work/pr/7/file?ref=abc&path=${ p }`);

  assert.deepEqual((await file('a/b%20c%23d.vue')).sent, ['/repos/owner/name/contents/a/b%20c%23d.vue']);
  for (const asked of ['../../../../user', 'a/../../../../../user', '/etc/passwd', 'a//b', './a', '']) {
    for (const p of written(asked)) {
      const { sent } = await file(p);

      assert.ok(sent.every((to) => to.startsWith('/repos/owner/name/contents/')), `${ p }: ${ sent }`);
    }
  }
  assert.deepEqual((await ask('GET', '/github/read?path=/repos/owner/name/pulls/1')).sent, ['/repos/owner/name/pulls/1']);
  for (const asked of ['/user/repos', '/repos/../../user', '/repos/owner/name/pulls/1/../../../../../user', 'https://example.com/user']) {
    for (const p of written(asked)) {
      assert.deepEqual((await ask('GET', `/github/read?path=${ p }`)).sent, [], p);
    }
  }
  // Any file of the one agent pod is what these are for, asked by an administrator alone; the pod's shell gets one word.
  assert.deepEqual([entry(...TABLE.fsList).cls, entry(...TABLE.fsFile).cls], ['a', 'a']);
  assert.equal((await ask('GET', '/system/fs?path=../x')).status, 400);
  assert.match((await ask('GET', `/system/fs/file?path=${ encodeURIComponent('/a\'; id; \'') }`)).sent[0], /-d '\/a'\\''; id; '\\''' \]/);
  for (const [method, to] of [['PUT', '/skills/one'], ['POST', '/skills/one/reset'], ['PUT', '/me/skills/one'], ['POST', '/me/skills/one/reset']]) {
    assert.deepEqual((await ask(method, to, { path: 'help.mjs', content: 'x' })).sent, ['one/help.mjs'], to);
    for (const asked of ['../two/SKILL.md', '/etc/x', '.env', 'a/b', '%2e%2e', '..']) {
      const { status, sent } = await ask(method, to, { path: asked, content: 'x' });

      assert.deepEqual([status, sent], [400, []], `${ to }: ${ asked }`);
    }
  }
  assert.match((await ask('GET', '/me/machines/m1/folders?folder=~/x')).text, /"folder":"~\/x"/, 'the person\'s own machine, whose sign-in says what it may read');
  assert.equal((await ask('GET', '/me/machines/m1/folders?folder=../x')).status, 400);
  assert.deepEqual((await ask('POST', '/conversations/agent-1/image?name=..%2F..%2Fx.png', 'x')).sent, ['/conversations/image?id=agent-1&name=..%2F..%2Fx.png'], 'refused by agents-api, whose IMAGE_NAME has no /');
});

test('a person\'s home is written through no link either, and what is not there can be made', async(t) => {
  const { users, base } = disk(t);
  const io = artifacts.artifactFs(users);
  const at = (file) => path.join(users, 'u-b', file);
  const put = (file) => {
    io.mkdirSync(path.dirname(at(file)), { recursive: true });
    io.writeFileSync(`${ at(file) }.tmp`, 'x');
    io.renameSync(`${ at(file) }.tmp`, at(file));
  };

  put('new/dir/a.json');
  put('new/dir/a.json');
  assert.equal(io.readFileSync(at('new/dir/a.json'), 'utf8'), 'x');
  assert.equal(io.existsSync(at('hooks/bad/v1.json')), false);
  for (const [name, ask] of Object.entries({
    write:      () => put('hooks/bad/v1.json'),
    'its tmp':  () => {
      fs.symlinkSync(path.join(base, 'outside/new'), `${ at('new/b.json') }.tmp`);
      put('new/b.json');
    },
    append:     () => io.appendFileSync(at('sessions/agent-2.events.jsonl'), 'x'),
    list:       () => io.readdirSync(at('hooks/bad')),
    remove:     () => io.rmSync(at('hooks/bad/v1.json')),
    'by async': () => io.promises.rm(at('hooks/bad/v1.json')),
  })) {
    await assert.rejects(async() => ask(), { status: 403 }, name);
  }
  io.rmSync(at('hooks/bad'), { recursive: true });
  assert.deepEqual(fs.readdirSync(path.join(base, 'outside')), ['log.jsonl', 'token', 'v1.json'], 'a link is removed, and not what it leads to');
  assert.equal(io.readFileSync(path.join(base, 'workspaces/lte-a/artifacts/env.txt'), 'utf8'), SECRET, 'and nowhere else is held');
  // The hooks' events are kept by a module of its own, and everything else by server.mjs and what it hands its fs to.
  const { hookEventsCreate } = await overHomes('hook-events.mjs', users);

  fs.symlinkSync(path.join(base, 'outside'), at('events'));
  assert.throws(() => hookEventsCreate({ rootFor: () => at('events') }).emit({ class: 'person', userId: 'u-b', owner: 'local---u-b', admin: true }, { source: 'one', type: 'two', title: 'three' }), { status: 403 });
  assert.match(server, /^const fs = artifactFs\(PERSON_RECORD_MOUNTS\.users\);$/m);
  assert.doesNotMatch(server, /from 'node:fs(?:\/promises)?'/);
});

test('no route takes a path or a file name that is not asked above', () => {
  const found = {};
  let at = '';

  for (const text of server.split('\n')) {
    at = /^(?:async )?function (\w+)\(/.exec(text)?.[1] || /^  \['(\w+)', (?:\/\^(.*?)\$\/|convRoute\('(.*?)'\)),/.exec(text)?.slice(1).filter(Boolean).join(' ').replace(/\\/g, '')
      || /^  if \((\w+)(?: && req\.method[^)]*)?\) \{/.exec(text)?.[1] || at;
    for (const [, key] of text.matchAll(/(?:searchParams\.get\('|\bbody\??\.)(path|dir|folder|files?|filename|name)\b/g)) {
      found[`${ at } ${ key }`] = true;
    }
  }
  assert.deepEqual(Object.keys(found).sort(), [
    'GET /me/machines/([a-z0-9][a-z0-9-]{0,62})/folders folder',
    'GET /my-work/pr/(d+)/file path',
    'POST /me/skills/([a-z0-9-]+)/reset path',
    'POST /my-work/jira/([A-Za-z]+-d+)/attach path',
    'POST /my-work/pr/(d+)/upload path',
    'POST /skills/([a-z0-9-]+)/reset path',
    'PUT /me/skills/([a-z0-9-]+) path',
    'artifact path',
    'conversationImageTo name',
    'githubReadFor path',
    'mediaFile path',
    'mediaList dir',
    'systemFsPath path',
    // A name people read, or a line of a pull request's own file, kept and sent to GitHub as words.
    'POST /access/groups name',
    'POST /my-work/pr/(d+)/comments path',
    'POST /share name',
    'PUT /my-work/pr/(d+)/comments/(d+) path',
    'PUT /people/group name',
  ].sort());
});
