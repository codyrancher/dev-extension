// Unit tests for dev-api/ai-skills-store.mjs (pure helpers + snapshot/override resolution).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import {
  SHIPPED_KEY, repoOwnsKey, seedKeyFor, untar, fnv, overrideKey, skillDescription, skillFileNames, aiSkillsUnreadable, aiSkillsStoreFor,
} from '../dev-api/ai-skills-store.mjs';

function makeTarGz(entries) {
  const chunks = [];

  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.from(content, 'utf8');
    const header = Buffer.alloc(512);

    header.write(name, 0, 100, 'utf8');
    header.write(data.length.toString(8).padStart(11, '0'), 124, 12, 'utf8');
    header[156] = '0'.charCodeAt(0);
    header.write('ustar', 257, 5, 'utf8');
    chunks.push(header);
    chunks.push(data);
    const pad = (512 - (data.length % 512)) % 512;

    if (pad) {
      chunks.push(Buffer.alloc(pad));
    }
  }
  chunks.push(Buffer.alloc(1024));

  return zlib.gzipSync(Buffer.concat(chunks));
}

function makeFailure(status, message) {
  return Object.assign(new Error(message), { status });
}

test('ai-skills-store pure helpers: repoOwnsKey, seedKeyFor, fnv, overrideKey, skillDescription, skillFileNames, untar', () => {
  assert.equal(repoOwnsKey(SHIPPED_KEY), false);
  assert.equal(repoOwnsKey('CLAUDE.md'), true);

  assert.equal(seedKeyFor('rancher-dashboard/.claude/skills/foo/SKILL.md'), 'skills/foo/SKILL.md');
  assert.equal(seedKeyFor('rancher-dashboard/.claude/rules/bar.md'), 'rules/bar.md');
  assert.equal(seedKeyFor('rancher-dashboard/seed/layout.mjs'), 'layout.mjs');
  assert.equal(seedKeyFor(`rancher-dashboard/seed/${ SHIPPED_KEY }`), null);
  assert.equal(seedKeyFor('rancher-dashboard/CLAUDE.md'), 'CLAUDE.md');
  assert.equal(seedKeyFor('other-dir/CLAUDE.md'), null);

  assert.equal(fnv('hello'), fnv('hello'));
  assert.notEqual(fnv('hello'), fnv('world'));

  assert.equal(overrideKey('my-skill', 'SKILL.md'), 'skill__my-skill');
  assert.equal(overrideKey('my-skill', 'helper.sh'), 'file__my-skill__helper.sh');

  assert.equal(skillDescription('---\nname: x\ndescription: A concise summary\n---\nbody'), 'A concise summary');
  assert.equal(skillDescription('no frontmatter'), '');

  assert.deepEqual(
    skillFileNames('foo', {
      'skills/foo/SKILL.md':  'x',
      'skills/foo/b.sh':      'y',
      'skills/foo/a.mjs':     'z',
      'skills/bar/other.mjs': 'w',
    }, { 'foo/c.yaml': 'k' }),
    ['a.mjs', 'b.sh', 'c.yaml'],
  );

  const tgz = makeTarGz({
    'org-repo-abc123/rancher-dashboard/seed/layout.mjs':             'export default 1;\n',
    'org-repo-abc123/rancher-dashboard/.claude/skills/demo/SKILL.md': '---\ndescription: Demo\n---\n',
  });
  const unpacked = untar(tgz);

  assert.equal(unpacked['rancher-dashboard/seed/layout.mjs'], 'export default 1;\n');
  assert.match(unpacked['rancher-dashboard/.claude/skills/demo/SKILL.md'], /description: Demo/);

  assert.equal(aiSkillsUnreadable({ github: 404 }), true);
  assert.equal(aiSkillsUnreadable(new Error('No GitHub token for user')), true);
  assert.equal(aiSkillsUnreadable({ github: 500 }), false);
});

test('aiSkillsStoreFor: reads snapshot, merges overrides into agentSeed/listSkills/readSkill', async() => {
  const snapshot = {
    sha:         '1234567890abcdef',
    files:       {
      'layout.mjs':            'export const ok = true;',
      'skills/demo/SKILL.md':  '---\ndescription: Shipped demo\n---\nhello',
      'skills/demo/helper.sh': '#!/bin/sh\necho hi\n',
    },
    automations: { defs: {} },
  };
  const maps = {
    'dev-ai-skills': {
      data: { 'snapshot.json.gz.b64': zlib.gzipSync(Buffer.from(JSON.stringify(snapshot))).toString('base64') },
    },
    'dev-skills': {
      metadata: { resourceVersion: '42' },
      data:     { 'skill__demo': '---\ndescription: Edited demo\n---\noverride' },
    },
  };
  const store = aiSkillsStoreFor({
    k8s:               async(p) => {
      const name = p.split('/').pop();

      if (!maps[name]) {
        throw Object.assign(new Error('404'), { status: 404 });
      }

      return maps[name];
    },
    namespace:         'dev-system',
    failure:           makeFailure,
    githubRaw:         async(p) => {
      if (p.includes('/commits/')) {
        return { text: async() => snapshot.sha };
      }
      throw new Error('unexpected tarball fetch when snapshot matches sha');
    },
    githubOwner:       async() => 'alice',
    ghRest:            async() => ({}),
    bakedSeed:         () => ({ [SHIPPED_KEY]: 'shipped', 'CLAUDE.md': 'should-be-stripped' }),
    skillOverridesFor: () => store.skillOverrides(),
    defaultsPerson:    () => null,
    routeGuardCaller:  async() => ({ class: 'workspace' }),
    peopleAgent:       async() => null,
    devSettingsFn:     () => ({ skillsRepo: 'org/skills' }),
  });

  assert.deepEqual(store.shippedSeed(), { [SHIPPED_KEY]: 'shipped' });
  const list = await store.listSkills();

  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'demo');
  assert.equal(list[0].description, 'Edited demo');
  assert.equal(list[0].overridden, true);
  assert.equal(list[0].files, 1);

  const skill = await store.readSkill('demo');

  assert.equal(skill.content, '---\ndescription: Edited demo\n---\noverride');
  assert.equal(skill.baked, '---\ndescription: Shipped demo\n---\nhello');
  assert.equal(skill.files[0].path, 'helper.sh');

  const ver = await store.seedVersion();

  assert.match(ver, /\+1234567890ab\+42$/);

  // Non-agent caller refused on agentSeedSkills
  await assert.rejects(() => store.agentSeedSkills({}), (e) => e.status === 403);
});

test('a prompt or a skill put back to what ships: nothing saved is done, and one that could not be taken out is said', async() => {
  const writes = [];
  let status = 0;
  const store = aiSkillsStoreFor({
    k8s: async(p, { method = 'GET', body } = {}) => {
      if (status) {
        throw makeFailure(status, `answered ${ status }`);
      }
      writes.push([method, p.split('/').pop(), JSON.parse(body).data]);
    },
    namespace: 'dev-system',
    failure:   makeFailure,
  });
  const both = () => [store.writeConfigValue('prompt__fixIssue', null), store.dropSkillOverride('demo', 'helper.sh')];

  await Promise.all(both());
  assert.deepEqual(writes, [['PATCH', 'dev-skills', { prompt__fixIssue: null }], ['PATCH', 'dev-skills', { 'file__demo__helper.sh': null }]]);
  status = 404;
  await Promise.all(both());
  status = 503;
  for (const wrote of both()) {
    await assert.rejects(wrote, (e) => e.status === 503);
  }
  // The page is told, too: DELETE /prompts/<name> answered ok whatever became of it.
  const server = fs.readFileSync(new URL('../dev-api/server.mjs', import.meta.url), 'utf8');

  assert.ok(server.includes('await writeConfigValue(`prompt__${ m[1] }`, null);\n'));
});
